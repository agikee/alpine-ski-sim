import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { feedbackMiddleware, receiveReport } from '../server/feedback-api.mjs';
import { googleReportAuth } from '../server/report-auth.mjs';
import { betaReportHandler } from '../server/heavenly-beta-http.mjs';
import { generateKeyPair, SignJWT } from 'jose';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { matchedReports, trainCalibration } from '../server/train-feedback.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { saveForecast } from '../server/capture-forecasts.mjs';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { FORECAST_ENGINE_VERSION } from '../src/sim/forecastTrust.ts';
import { activeCalibration } from '../src/sim/surfaceCalibration.ts';

let db;
beforeEach(() => { db = openFeedbackStore(':memory:'); });
afterEach(() => db.close());
const base = { resortId: 'heavenly-tahoe', trail: 'heavenly-tahoe-tr-0', date: '2025-01-01', hour: 9, surface: 'groomed' };

it('accepts each earlier Niseko trail key and keeps the new multi-trail lap distinct', async () => {
  const resortId = 'niseko-jp', current = 'lap-niseko-ace-super-sennoki';
  for (const trail of [...Array.from({ length: 10 }, (_, i) => 'niseko-jp-tr-' + i), current]) {
    expect((await receiveReport(db, { ...base, resortId, trail, id: randomUUID() })).status).toBe(201);
    expect(db.prepare('SELECT trail FROM reports WHERE resort=? AND trail=?').get(resortId, trail).trail).toBe(trail);
  }
  const originalSuper = 'niseko-jp-tr-2';
  db.prepare('INSERT INTO forecasts VALUES (?, ?, ?, ?, ?, ?)').run(resortId, originalSuper, base.date,
    base.hour, '2024-12-31T18:00:00Z', JSON.stringify({ inputs: {}, surface: 'Corduroy' }));
  expect(await matchedReports(db)).toMatchObject({
    received: 11, unmatched: 10, examples: [{ trail: originalSuper, issuedSurface: 'Corduroy' }],
  });
  for (const [resort, trail] of [[resortId, 'niseko-jp-tr-10'], [base.resortId, 'niseko-jp-tr-2'], [resortId, ['niseko-jp-tr-2']]]) {
    expect((await receiveReport(db, { ...base, resortId: resort, trail, id: randomUUID() })).status).toBe(400);
  }
});

it('scores only forecasts issued before their trail-hour and evaluates observed softening intervals', async () => {
  const forecast = db.prepare('INSERT INTO forecasts VALUES (?, ?, ?, ?, ?, ?)');
  const report = db.prepare('INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?)');
  for (const [hour, label, predicted, baseline, issued] of [
    [9, 'firm', 'Corduroy', 'firm', '2025-01-01T15:00:00Z'],
    [10, 'soft', 'Spring Corn', 'firm', '2025-01-01T15:00:00Z'],
    [11, 'wet', 'Heavy Slush', 'wet', '2025-01-01T19:15:00Z'],
  ]) {
    report.run(randomUUID(), base.resortId, base.trail, base.date, hour, label);
    forecast.run(base.resortId, base.trail, base.date, hour, issued, JSON.stringify({ surface: predicted, baseline, inputs: {} }));
  }
  const result = await trailAccuracyReport(db, base.resortId);
  expect(result).toMatchObject({ received: 3, rejectedPairs: 1,
    all: { model: { scored: 2, correct: 1, missedFirm: 1 }, baseline: { scored: 2, correct: 1, missedFirm: 0 } },
    timeToSoftening: { observedTransitions: 1, predictedTransitions: 1, meanMinutesOutsideBracket: 0 } });
  expect(result.unseenResort.model.scored).toBe(2);
});

it('requires a verified Google account and counts retries from that account only once', async () => {
  const env = { GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-client-secret',
    ALPINE_SESSION_SECRET: randomUUID(), ALPINE_APP_ORIGIN: 'https://ski.example' };
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const otherKey = (await generateKeyPair('RS256')).privateKey;
  let expected, claims, signingKey, exchanges = 0;
  const auth = googleReportAuth({ env, keys: publicKey, request: async (endpoint, options) => {
    exchanges++;
    expect(endpoint).toBe('https://oauth2.googleapis.com/token');
    expect(options.body.get('client_secret')).toBe(env.GOOGLE_CLIENT_SECRET);
    expect(options.body.get('redirect_uri')).toBe(env.ALPINE_APP_ORIGIN + '/api/auth/google/callback');
    expect(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url')).toBe(expected.get('code_challenge'));
    const token = await new SignJWT({ iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID,
      sub: 'rider-1', email: 'rider@example.com', email_verified: true, nonce: expected.get('nonce'),
      exp: Math.floor(Date.now() / 1000) + 3600, ...claims }).setIssuedAt().setProtectedHeader({ alg: 'RS256' }).sign(signingKey);
    return Response.json({ id_token: token });
  } });
  const handler = feedbackMiddleware(() => db, auth);
  const server = createServer((req, res) => req.url === '/beta-report'
    ? betaReportHandler(req, res, auth, run => run(db)) : handler(req, res, () => res.end()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const url = baseUrl + '/api/trail-reports', authUrl = baseUrl + '/api/report-auth';
  const visit = (path, cookie = '') => fetch(baseUrl + path, { redirect: 'manual', headers: { Cookie: cookie } });
  async function login(extra = {}, key = privateKey, badState = false) {
    claims = extra; signingKey = key;
    const start = await visit('/api/auth/google/start?query=%3Fresort%3Dikon-bri');
    expect(start.status).toBe(303);
    const target = new URL(start.headers.get('location'));
    expect(target.origin).toBe('https://accounts.google.com');
    expected = target.searchParams;
    expect(expected.get('response_type')).toBe('code');
    const flow = start.headers.getSetCookie()[0];
    expect(flow).toContain('HttpOnly; SameSite=Lax');
    const callback = await visit('/api/auth/google/callback?code=demo&state=' +
      (badState ? 'expired-state' : expected.get('state')), flow.split(';')[0]);
    const session = callback.headers.getSetCookie().find(v => v.startsWith('__Host-alpine-reporter='));
    expect(callback.headers.get('location')).toBe(env.ALPINE_APP_ORIGIN + '/?resort=ikon-bri' +
      (session ? '#trail-report' : '#report-signin-failed'));
    if (session) expect(session).toContain('; Secure');
    return session?.split(';')[0] || '';
  }
  let valid;
  const send = (body, cookie = valid, origin = env.ALPINE_APP_ORIGIN) => fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }, body: JSON.stringify(body) });
  const report = { ...base, id: randomUUID() };
  try {
    expect((await send(report, '')).status).toBe(401);
    expect(await (await fetch(authUrl)).json()).toMatchObject({ enabled: true, authenticated: false });
    expect(await login({}, privateKey, true)).toBe('');
    expect(exchanges).toBe(0);
    for (const invalid of [{ aud: 'another-client' }, { iss: 'another-issuer' }, { exp: 0 }, { nonce: 'wrong' }, { email_verified: false }]) {
      expect(await login(invalid)).toBe('');
    }
    expect(await login({}, otherKey)).toBe('');
    expect((await matchedReports(db)).received).toBe(0);
    valid = await login();
    expect(valid).toBeTruthy();
    expect(await (await visit('/api/report-auth', valid)).json()).toMatchObject({ authenticated: true, expiresAt: expect.any(Number) });
    expect((await send(report, valid, 'https://elsewhere.example')).status).toBe(403);
    // Public beta endpoint now accepts verified Google-signed-in reports across all resorts without an invite code,
    // keyed on the Google account rather than an invite code.
    const brightonTrail = (await loadResortSectorTerrain('ikon-bri')).trailSummaries[0].id;
    const publicNoInvite = await fetch(baseUrl + '/beta-report', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: valid, Origin: env.ALPINE_APP_ORIGIN },
      body: JSON.stringify({ ...report, resortId: 'ikon-bri', trail: brightonTrail, surface: 'icy' }) });
    expect(publicNoInvite.status).toBe(201);
    const publicConflict = await fetch(baseUrl + '/beta-report', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: valid, Origin: env.ALPINE_APP_ORIGIN },
      body: JSON.stringify({ ...report, resortId: 'ikon-bri', trail: brightonTrail, surface: 'firm' }) });
    expect(publicConflict.status).toBe(409);
    expect((await send(report)).status).toBe(201);
    expect((await send({ ...report, id: randomUUID() })).status).toBe(200);
    expect((await send({ ...report, surface: 'firm' })).status).toBe(409);
    for (const extra of [{ resortId: 'bogus' }, { trail: 'bogus' }, { date: '2025-02-30' },
      { date: '2099-01-01' }, { hour: 16 }, { surface: 'simulated' }]) {
      expect((await send({ ...report, ...extra })).status).toBe(400);
    }
    expect((await send({ note: 'x'.repeat(4096) })).status).toBe(413);
    expect((await fetch(url)).status).toBe(405);
    expect(await matchedReports(db)).toMatchObject({ received: 2, unmatched: 2, examples: [] });
    expect((await send(report, await login({ sub: 'rider-2' }))).status).toBe(201);
    const logout = await fetch(authUrl, { method: 'POST', headers: { Cookie: valid, Origin: env.ALPINE_APP_ORIGIN } });
    expect(logout.status).toBe(200);
    expect(logout.headers.getSetCookie()[0]).toContain('Max-Age=0');
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

it('requires Google sign-in on the Heavenly beta even when an invitation is supplied', async () => {
  const server = createServer(betaReportHandler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/trail-reports', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Heavenly-Invite': 'test-invite-code' },
      body: JSON.stringify(base),
    });
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('sign_in_required');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

it('joins real local trail-hours to earlier immutable forecast inputs, skips missing pairs and splits conflicting votes', async () => {
  const archive = JSON.parse(gunzipSync(readFileSync('tests/fixtures/heavenlyConditionsValidation.json.gz')));
  const day = archive.days[0];
  const resort = RESORT_LIST.find((item) => item.id === base.resortId);
  const sector = await loadResortSectorTerrain(resort.id);
  const instant = new Date(day.date + 'T16:30:00Z'); // 08:30 local in December.
  const feed = { ...parseOpenMeteoResortPayload(resort, day.archivePair), fetchedAtMs: instant.getTime() };
  expect(await saveForecast(db, resort, sector, { ...feed, isStaleFallback: true }, instant)).toBe(0);
  expect(await saveForecast(db, resort, sector, feed, instant)).toBe(sector.trailSummaries.length * 7);
  expect(await saveForecast(db, resort, sector, feed, instant)).toBe(0);
  const report = (hour, surface) => receiveReport(db, { ...base, date: day.date, hour, surface, id: randomUUID() });
  await report(8, 'firm');
  await report(9, 'soft');
  await report(9, 'firm');
  expect(await matchedReports(db)).toMatchObject({ unmatched: 1, disagreements: 1, examples: [] });
  await report(9, 'firm');
  expect(await matchedReports(db)).toMatchObject({ received: 4, unmatched: 1, disagreements: 0, asIssuedByVersion: { [`${FORECAST_ENGINE_VERSION}/${activeCalibration.version}`]: { total: 1 } },
    examples: [{ hour: 9, date: day.date, surface: 'firm', inputs: { wetness: expect.any(Number) } }] });
  expect(resortClock('hokkaido', instant).date).not.toEqual(resortClock('lake_tahoe', instant).date);
});

it('learns a shared correction only from older days, and requires improvement on unseen dates', () => {
  const examples = [];
  for (let day = 1; day <= 8; day++) {
    for (let hour = 8; hour < 13; hour++) {
      const dry = hour === 8;
      examples.push({ resort: 'heavenly-tahoe', date: '2025-02-0' + day, hour,
        surface: dry ? 'groomed' : 'soft',
        inputs: { temp: -2, wetness: dry ? 0 : 0.075, powder: 0, ice: 0, crust: 0, corduroy: 0.7, mogulM: 0 } });
    }
  }
  expect(trainCalibration([]).eligible).toBe(false);
  const active = { version: 1, validatedThrough: '', scales: { wetness: 1, powder: 1 } };
  const trained = trainCalibration(examples, active);
  expect(trained).toMatchObject({ eligible: true, model: { version: 2, scales: { wetness: 1.08, powder: 1 } },
    trainingWindows: 30, holdoutWindows: 10, current: { correct: 2 }, candidate: { correct: 10 } });
  expect(trainCalibration(examples, trained.model).eligible).toBe(false);
  const reversed = examples.map((row) => row.date < trained.firstHoldoutDate || row.hour === 8 ? row : { ...row, surface: 'firm' });
  expect(trainCalibration(reversed, active).eligible).toBe(false);

  // Ice scale calibration + auto holdout without Furano
  const iceExamples = [];
  for (let day = 1; day <= 8; day++) {
    for (let hour = 8; hour < 13; hour++) {
      const groomed = hour === 8;
      iceExamples.push({ resort: 'epic-vail-co', date: '2025-03-0' + day, hour,
        surface: groomed ? 'groomed' : 'icy',
        inputs: { temp: -4, wetness: 0, powder: 0, ice: groomed ? 0.1 : 0.30, crust: 0, corduroy: groomed ? 0.7 : 0.2, mogulM: 0 } });
    }
  }
  const iceTrained = trainCalibration(iceExamples, { version: 1, validatedThrough: '', scales: { wetness: 1, powder: 1, ice: 1 } }, 'auto');
  expect(iceTrained).toMatchObject({ eligible: true, holdoutResort: null, model: { version: 2, scales: { wetness: 1, powder: 1, ice: 1.08 } } });
});

it('rejects connection URLs in openFeedbackStore so a Postgres URL can never create a local directory', () => {
  expect(() => openFeedbackStore('postgresql://user:secret@host.example/db')).toThrow(/connection URL/i);
  expect(() => openFeedbackStore('postgres://user:secret@host.example/db')).toThrow(/connection URL/i);
  expect(() => openFeedbackStore('')).toThrow(/Invalid SQLite/i);
});

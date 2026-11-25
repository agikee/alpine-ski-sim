import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { feedbackMiddleware, receiveReport } from '../server/feedback-api.mjs';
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

it('persists an anonymous report once, accepts a retry, and rejects changed or invalid observations', async () => {
  const handler = feedbackMiddleware(() => db);
  const server = createServer((req, res) => handler(req, res, () => res.end()));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/trail-reports';
  const send = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const report = { ...base, id: randomUUID() };
  try {
    expect((await send(report)).status).toBe(201);
    expect(await (await send(report)).json()).toEqual({ received: true });
    expect((await send({ ...report, surface: 'firm' })).status).toBe(409);
    for (const extra of [{ resortId: 'bogus' }, { trail: 'bogus' }, { date: '2025-02-30' },
      { date: '2099-01-01' }, { hour: 16 }, { surface: 'simulated' }]) {
      expect((await send({ ...report, ...extra })).status).toBe(400);
    }
    expect((await send({ note: 'x'.repeat(4096) })).status).toBe(413);
    expect((await fetch(url)).status).toBe(405);
    expect(await matchedReports(db)).toMatchObject({ received: 1, unmatched: 1, examples: [] });
  } finally { await new Promise((resolve) => server.close(resolve)); }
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
  expect(trained).toMatchObject({ eligible: true, model: { version: 2, scales: { wetness: 1.2, powder: 1 } },
    trainingWindows: 30, holdoutWindows: 10, current: { correct: 2 }, candidate: { correct: 10 } });
  expect(trainCalibration(examples, trained.model).eligible).toBe(false);
  const reversed = examples.map((row) => row.date < trained.firstHoldoutDate || row.hour === 8 ? row : { ...row, surface: 'firm' });
  expect(trainCalibration(reversed, active).eligible).toBe(false);
});

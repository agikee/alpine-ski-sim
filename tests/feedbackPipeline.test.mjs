// This rehearsal uses an in-memory database, a loopback HTTP server and a temporary calibration.
import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { feedbackMiddleware } from '../server/feedback-api.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { evaluateFeedback } from '../server/feedback-maintenance.mjs';
import { replayCandidate } from '../server/feedback-candidate.mjs';
import { trainCalibration } from '../server/train-feedback.mjs';
import { predictTrailSurface } from '../src/sim/surfaceCalibration.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';

const homeResort = 'heavenly-tahoe', heldOut = 'furano-jp';
const original = { version: 1, validatedThrough: '', scales: { wetness: 1, powder: 1 } };
const features = hour => ({ temp: -2, wetness: hour === 8 ? 0 : 0.075, powder: 0, crust: 0, ice: 0, mogulM: 0, corduroy: 0.7 });

it('takes reports through matching, fitting, private candidate review and explicit shared-model application', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ski-feedback-rehearsal-'));
  const db = openFeedbackStore(':memory:');
  const modelFile = pathToFileURL(join(root, 'surface-calibration.json'));
  const candidateDir = join(root, 'candidates');
  const runtimeModel = new URL('../src/sim/surface-calibration.json', import.meta.url);
  const realModelBefore = await readFile(runtimeModel, 'utf8');
  let now = new Date('2025-02-01T08:15:00Z');
  const run = options => evaluateFeedback(db, { modelFile, candidateDir, now, ...options });
  // Only this isolated intake substitutes a signed-in identity. The OAuth suite verifies the real adapter.
  const auth = { identity: async req => req.headers['x-rehearsal-rider']
    ? { status: 200, subject: req.headers['x-rehearsal-rider'] } : { status: 401 } };
  const handler = feedbackMiddleware(() => db, auth);
  const server = createServer((req, res) => handler(req, res, () => res.end()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/trail-reports';
  const post = async (report, rider = 'fixture-rider') => (await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-rehearsal-rider': rider }, body: JSON.stringify(report) })).status;
  const resorts = Object.fromEntries(await Promise.all([homeResort, heldOut].map(async id =>
    [id, (await loadBakedSectorSpec(id)).trails[0].id])));
  const record = (resortId, day, hour) => ({ resortId, trail: resorts[resortId], date: '2025-02-' + String(day).padStart(2, '0'),
    hour, surface: hour === 8 ? 'groomed' : 'soft' });
  const issue = (r, body, capturedAt) => db.prepare('INSERT INTO forecasts VALUES (?,?,?,?,?,?)')
    .run(r.resortId, r.trail, r.date, r.hour, capturedAt ?? new Date(Date.parse(r.date) - 86400000).toISOString(), body);
  const forecast = r => JSON.stringify({ inputs: features(r.hour), surface: 'Corduroy', baseline: 'firm',
    modelVersion: 'rehearsal/1', publicationRevision: 'rehearsal-edition' });
  async function observations(resort, firstDay, lastDay) {
    for (let day = firstDay; day <= lastDay; day++) {
      for (let hour = 8; hour < 13; hour++) {
        const r = record(resort, day, hour);
        const legacy = resort === homeResort && day === 1 && hour === 8;
        issue(r, legacy ? JSON.stringify(features(hour)) : forecast(r));
        expect(await post(r)).toBe(201);
      }
    }
  }
  try {
    await writeFile(modelFile, JSON.stringify(original));
    const empty = JSON.parse((await run({ persist: true })).report);
    expect(empty).toMatchObject({ received: 0, status: 'waiting-for-evidence', activeVersion: 1, candidateId: null });
    now = new Date('2025-02-07T08:15:00Z');
    const first = record(homeResort, 1, 8);
    expect(await post(first, '')).toBe(401);
    await observations(homeResort, 1, 6);
    expect(await post(first)).toBe(200);
    expect(await post({ ...first, surface: 'firm' })).toBe(409);
    const partial = JSON.parse((await run({})).report);
    expect(partial).toMatchObject({ usableTrailHours: 30, status: 'waiting-for-evidence',
      splits: { fit: { hours: 20, dates: 4 }, laterDates: { hours: 10, dates: 2 }, heldOutResort: { hours: 0 } } });
    await observations(heldOut, 5, 6);
    const missing = record(homeResort, 1, 13), tied = record(homeResort, 1, 14);
    expect(await post(missing)).toBe(201);
    issue(tied, forecast(tied));
    expect(await post(tied)).toBe(201);
    expect(await post({ ...tied, surface: 'wet' }, 'fixture-other')).toBe(201);
    const late = record(homeResort, 2, 13), broken = record(homeResort, 3, 13);
    issue(late, forecast(late), late.date + 'T22:00:00Z');
    issue(broken, '{');
    expect(await post(late)).toBe(201);
    expect(await post(broken)).toBe(201);

    const staged = await run({ persist: true });
    expect(staged.applied).toBe(false);
    const result = JSON.parse(staged.report);
    expect(result).toMatchObject({ status: 'candidate-ready', eligible: true, received: 45, unmatched: 1,
      disagreements: 1, rejectedPairs: 1, invalidInputs: 1, usableTrailHours: 40,
      current: { correct: 2, total: 10 }, candidate: { correct: 10, total: 10 },
      unseenResort: { resort: heldOut, candidate: { correct: 10, total: 10 } },
      baselineComparison: { weather: { correct: 0, total: 10 } }, model: { version: 2, validatedThrough: '2025-02-06' } });
    expect(JSON.parse(await readFile(modelFile, 'utf8'))).toEqual(original);
    expect(JSON.parse(db.prepare('SELECT result FROM evaluation WHERE id=1').get().result).candidateId).toBe(result.candidateId);
    const artifact = join(candidateDir, result.candidateId + '.json');
    const bytes = await readFile(artifact, 'utf8');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(result.candidateId);
    expect(bytes).not.toContain('fixture-rider');
    const bundle = JSON.parse(bytes);
    expect(bundle.evidence).toHaveLength(40);
    expect(await replayCandidate(candidateDir, result.candidateId)).toMatchObject({ eligible: true, trailHours: 40, parentVersion: 1 });
    expect(trainCalibration(bundle.evidence, bundle.parent, bundle.evaluation.holdoutResort)).toEqual(bundle.evaluation);
    expect(JSON.parse((await run({ persist: true })).report).candidateId).toBe(result.candidateId);
    expect(await readdir(candidateDir)).toEqual([result.candidateId + '.json']);

    await writeFile(artifact, bytes + '\n');
    await expect(replayCandidate(candidateDir, result.candidateId)).rejects.toThrow('integrity');
    await expect(run({ apply: true, expectedCandidate: result.candidateId })).rejects.toThrow('integrity');
    expect(JSON.parse(await readFile(modelFile, 'utf8'))).toEqual(original);
    await writeFile(artifact, bytes);

    // Late votes enter the next daily batch. Repeated runs reuse the frozen result.
    expect(await post(first, 'fixture-other')).toBe(201);
    expect(JSON.parse((await run({ persist: true })).report)).toEqual(result);
    now = new Date('2025-02-08T08:15:00Z');
    const updated = JSON.parse((await run({ persist: true })).report);
    expect(updated.batch.newReports).toBe(1);
    await expect(run({ apply: true, expectedCandidate: result.candidateId })).rejects.toThrow('no longer matches');
    expect(JSON.parse(await readFile(modelFile, 'utf8'))).toEqual(original);
    expect(await post(first, 'another-late-rider')).toBe(201);
    const applied = await run({ apply: true, expectedCandidate: updated.candidateId });
    expect(applied.applied).toBe(true);
    const promoted = JSON.parse(await readFile(modelFile, 'utf8'));
    expect(promoted.feedbackCandidateId).toBe(updated.candidateId);
    const retry = await run({ apply: true, expectedCandidate: updated.candidateId });
    expect(retry.applied).toBe(false);
    expect(JSON.parse(retry.report).status).toBe('already-applied');
    expect(predictTrailSurface(features(9), original.scales).surface).toBe('Corduroy');
    // Cold-load the shipping predictor beside the promoted copy, just as a new publisher loads its bundle.
    const predictor = pathToFileURL(join(root, 'surfaceCalibration.ts'));
    await copyFile(new URL('../src/sim/surfaceCalibration.ts', import.meta.url), predictor);
    const output = execFileSync(process.execPath, ['--input-type=module', '-e',
      'const m = await import(process.argv[1]); console.log(m.predictTrailSurface(JSON.parse(process.argv[2])).surface);',
      predictor.href, JSON.stringify(features(9))], { encoding: 'utf8' });
    expect(output.trim()).toBe('Spring Corn');
    expect(JSON.parse((await run({})).report).eligible).toBe(false);
    expect(await readFile(runtimeModel, 'utf8')).toBe(realModelBefore);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects a pooled accuracy gain when another resort loses firm conditions', () => {
  const rows = [];
  for (let day = 1; day <= 6; day++) {
    for (let hour = 8; hour < 13; hour++) {
      const date = '2025-03-0' + day;
      const powderCase = hour === 12;
      const inputs = powderCase ? { ...features(8), powder: 0.39, corduroy: 0 } : features(hour);
      rows.push({ resort: homeResort, date, surface: powderCase ? 'firm' : hour === 8 ? 'groomed' : 'soft', inputs });
      if (day >= 5) rows.push({ resort: heldOut, date, inputs: features(hour), surface: hour === 8 ? 'groomed' : 'soft' });
    }
    if (day >= 5) {
      const date = '2025-03-0' + day;
      rows.push({ resort: 'cypress-bc', date, surface: 'firm', inputs: { ...features(9), ice: 0.9 } },
        { resort: 'cypress-bc', date, surface: 'soft', inputs: features(9) });
    }
  }
  const result = trainCalibration(rows, original, heldOut);
  expect(result.candidate.correct).toBeGreaterThan(result.current.correct);
  expect(result.candidate.missedFirm).toBe(result.current.missedFirm);
  expect(result.candidate.byResort['cypress-bc'].correct).toBe(result.current.byResort['cypress-bc'].correct);
  expect(result.failedChecks).toEqual([{ split: 'laterDates', resort: 'cypress-bc', metric: 'missedFirm', current: 0, candidate: 2 }]);
  expect(result).toMatchObject({ status: 'candidate-rejected', eligible: false,
    candidate: { byResort: { 'cypress-bc': { missedFirm: 2 } } } });
});

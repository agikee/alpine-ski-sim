import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { openPostgresFeedbackStore, neonConnectionString } from '../server/feedback-postgres.mjs';
import { postgresFeedbackFile } from '../server/feedback-store.mjs';
import { betaSchema, hashInvite, readBetaForecast, receiveBetaReport, refreshHeavenlyBeta } from '../server/heavenly-beta.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { heavenlyBetaTrialReport, trialWindow } from '../server/heavenly-beta-trial.mjs';
import { SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';

const connectionString = neonConnectionString((await readFile(postgresFeedbackFile, 'utf8')).trim());
const admin = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
const schema = 'heavenly_beta_test_' + randomUUID().replaceAll('-', '');
let db, created;
try {
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  created = true;
  db = await openPostgresFeedbackStore(connectionString, { schema });
  await db.query(betaSchema);
  const resort = getResortProfile('heavenly-tahoe');
  const date = '2026-02-14';
  const now = new Date(date + 'T14:30:00Z');
  const time = ['2026-02-13', date].flatMap(day => Array.from({ length: 24 }, (_, hour) =>
    day + 'T' + String(hour).padStart(2, '0') + ':00'));
  const pair = [0, 1].map(elevation => ({ current: { time: date + 'T06:30' }, hourly: {
    time, temperature_2m: time.map(() => -4 - elevation * 2), rain: time.map(() => 0),
    snowfall: time.map(() => 0), snow_depth: time.map(() => 1), wind_speed_10m: time.map(() => 12),
  } }));
  const feed = { ...parseOpenMeteoResortPayload(resort, pair, null, date), fetchedAtMs: +now };
  const refresh = (input, at = now) => refreshHeavenlyBeta(db, async () => input, () => at);
  const first = await refresh(feed);
  assert.equal(first.newEdition, true);
  assert.ok(first.trailHours > 0);
  assert.equal((await refresh(feed)).newEdition, false);
  const initial = await readBetaForecast(db, first.revision);
  assert.deepEqual(await readBetaForecast(db), initial);
  await assert.rejects(refresh({ ...feed, forecastDate: '2026-02-13' }), /stale/);
  assert.deepEqual(await readBetaForecast(db), initial);
  const later = new Date(+now + 60_000);
  assert.equal((await refresh({ ...feed, fetchedAtMs: +later }, later)).newEdition, true);
  assert.deepEqual(await readBetaForecast(db, first.revision), initial);
  const vote = { resortId: resort.id, trail: 'heavenly-tahoe-tr-0', date, hour: 9, surface: 'firm' };
  const invite = 'example_invite12';
  const submit = (payload, code = invite) => receiveBetaReport(db, payload, code, [hashInvite(invite)], new Date(date + 'T22:00:00Z'));
  assert.equal((await submit(vote, 'bad')).status, 403);
  assert.equal((await submit({ ...vote, date: '2026-02-13' })).status, 422);
  assert.equal((await submit(vote)).status, 201);
  assert.equal((await submit(vote)).status, 200);
  assert.equal((await submit({ ...vote, surface: 'soft' })).status, 409);
  const audit = await trailAccuracyReport(db);
  assert.equal(audit.received, 1);
  assert.equal(audit.all.model.scored, 1);
  assert.equal(audit.rejectedPairs, 0);
  const window = trialWindow(date, 1, new Date(date + 'T22:00:00Z'));
  const summary = await heavenlyBetaTrialReport(db, window);
  assert.equal(Object.hasOwn(summary, 'trailComparisons'), false);
  const trial = await heavenlyBetaTrialReport(db, window, { includeComparisons: true });
  const { rows: [issued] } = await db.query('SELECT inputs FROM forecasts WHERE resort=$1 AND trail=$2 AND date=$3 AND hour=$4',
    [vote.resortId, vote.trail, vote.date, vote.hour]);
  const saved = JSON.parse(issued.inputs);
  assert.equal(saved.publicationRevision, first.revision);
  assert.equal(trial.firsthandReports, 1);
  assert.equal(trial.matches.pairedModel.scored, 1);
  assert.equal(trial.matches.baseline.scored, 1);
  assert.equal(trial.trailComparisons.length, 1);
  assert.deepEqual(trial.trailComparisons[0], {
    date, hour: vote.hour, trail: vote.trail, trailName: 'Ridge Run',
    issuedAt: now.toISOString(), forecast: SURFACE_CATEGORY[saved.surface], baseline: saved.baseline, observed: vote.surface,
  });
  console.log(JSON.stringify({ trailHours: first.trailHours, archivedRevisionPreserved: true, invites: 'verified',
    testReports: audit.received, matchedTrailHours: audit.all.model.scored, pairedTrialComparisons: trial.trailComparisons.length }));
} catch (error) {
  console.error('Heavenly beta check failed', error.code ?? error.name, error.message.replaceAll(connectionString, '[connection]'));
  process.exitCode = 1;
} finally {
  try {
    await db?.close();
    if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally { await admin.end(); }
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Client } from 'pg';
import { feedbackSchema, openFeedbackStore, queryFeedback } from '../server/feedback-store.mjs';
import { neonConnectionString } from '../server/feedback-postgres.mjs';
import { receiveReport } from '../server/feedback-api.mjs';
import { engineValidationReport, scoringStation } from '../server/engine-validation.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

const resortId = 'heavenly-tahoe';
const trail = 'heavenly-tahoe-tr-0';
const date = '2025-01-01';
const issuedAt = date + 'T15:00:00.000Z';
const now = new Date(date + 'T23:00Z');
const station = scoringStation(RESORT_REGISTRY[resortId]);
const model = 'neon-pilot-fixture';

async function verifyWorkflow(db) {
  for (const [hour, surface, baseline, capturedAt] of [
    [9, 'Corduroy', 'firm', issuedAt],
    [10, 'Spring Corn', 'firm', issuedAt],
    [11, 'Heavy Slush', 'wet', date + 'T19:15:00.000Z'],
    [12, 'Blue Ice', 'firm', issuedAt],
  ]) {
    const inputs = JSON.stringify({ surface, baseline, modelVersion: model, inputs: {} });
    await queryFeedback(db, 'INSERT INTO forecasts VALUES (?, ?, ?, ?, ?, ?)', resortId, trail, date, hour, capturedAt, inputs);
  }
  await queryFeedback(db, `INSERT INTO forecasts VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (resort, trail, date, hour) DO NOTHING`, resortId, trail, date, 9, now.toISOString(),
  JSON.stringify({ surface: 'Blue Ice', baseline: 'firm', modelVersion: model, inputs: {} }));

  for (const [hour, observedAt, observed] of [
    [9, date + 'T17:00:00.000Z', 53],
    [10, issuedAt, 99],
  ]) {
    await queryFeedback(db, 'INSERT INTO station_forecasts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      resortId, station.id, date, hour, 'depthCm', issuedAt, model, null, station.elevationM, 50, 40);
    await queryFeedback(db, 'INSERT INTO station_observations VALUES (?, ?, ?, ?, ?, ?, ?)',
      resortId, station.id, date, hour, 'depthCm', observedAt, observed);
  }

  const report = (hour, surface) => ({ id: randomUUID(), resortId, trail, date, hour, surface });
  const first = report(9, 'firm');
  const statuses = [];
  for (const payload of [first, first, { ...first, surface: 'wet' }, { ...first, trail: 'unmapped' },
    report(8, 'fresh'), report(10, 'soft'), report(11, 'wet'), report(12, 'firm'), report(12, 'soft')]) {
    statuses.push((await receiveReport(db, payload, now)).status);
  }

  const stationReport = await engineValidationReport(db);
  const trailReport = await trailAccuracyReport(db, resortId);
  assert.deepEqual(statuses, [201, 200, 409, 400, 201, 201, 201, 201, 201]);
  const [score] = stationReport.find(result => result.resort === resortId).stationScores;
  assert.deepEqual([score.issued, score.matched, score.matchedDays, score.mae, score.bias, score.weatherMae], [2, 1, 1, 3, -3, 13]);
  assert.deepEqual([trailReport.received, trailReport.unmatched, trailReport.disagreements, trailReport.rejectedPairs], [6, 1, 1, 1]);
  assert.deepEqual(trailReport.all.model, { scored: 2, correct: 1, accuracy: 0.5, firm: 1, missedFirm: 1, missedFirmRate: 1 });
  assert.equal(trailReport.timeToSoftening.observedTransitions, 1);
  assert.equal(trailReport.timeToSoftening.meanMinutesOutsideBracket, 0);
  return { statuses, stationReport, trailReport };
}

async function verifyNeon(sqlite, connectionString) {
  const client = new Client({ connectionString: neonConnectionString(connectionString),
    connectionTimeoutMillis: 15_000, statement_timeout: 10_000 });
  const schema = 'pilot_' + randomUUID().replaceAll('-', '');
  try {
    await client.connect();
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET LOCAL search_path TO ${schema}, pg_catalog`);
      await client.query(feedbackSchema);
      const postgres = await verifyWorkflow(client);
      assert.deepEqual(JSON.parse(JSON.stringify(postgres)), JSON.parse(JSON.stringify(sqlite)));
    } finally {
      await client.query('ROLLBACK');
    }
    const { rows } = await client.query('SELECT to_regnamespace($1) IS NULL AS rolled_back', [schema]);
    assert.equal(rows[0].rolled_back, true);
  } finally {
    await client.end();
  }
}

const { values } = parseArgs({ options: { 'sqlite-only': { type: 'boolean' } } });
const connectionString = values['sqlite-only'] ? undefined : process.env.ALPINE_NEON_PILOT_URL;
const db = openFeedbackStore(':memory:');
try {
  if (!values['sqlite-only'] && !connectionString) throw new Error('Set ALPINE_NEON_PILOT_URL or run with --sqlite-only.');
  const sqlite = await verifyWorkflow(db);
  if (connectionString) await verifyNeon(sqlite, connectionString);
  const { statuses, stationReport, trailReport } = sqlite;
  console.log(JSON.stringify({ sqlite: 'passed', neon: connectionString ? 'matched SQLite and rolled back fixtures' : 'skipped',
    reportStatuses: statuses, trailReports: trailReport.received, scoredTrailHours: trailReport.all.model.scored,
    matchedStationHours: stationReport.flatMap(result => result.stationScores).reduce((sum, score) => sum + score.matched, 0),
    rejectedLateTrailPairs: trailReport.rejectedPairs, softeningWindows: trailReport.timeToSoftening.observedTransitions }, null, 2));
} catch (error) {
  const message = connectionString ? error.message.replaceAll(connectionString, '[connection string]') : error.message;
  console.error(message);
  process.exitCode = 1;
} finally {
  db.close();
}

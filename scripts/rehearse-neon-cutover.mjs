import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Client } from 'pg';
import { captureForecasts, saveForecast } from '../server/capture-forecasts.mjs';
import { engineValidationReport } from '../server/engine-validation.mjs';
import { receiveReport } from '../server/feedback-api.mjs';
import { evaluateFeedback } from '../server/feedback-maintenance.mjs';
import { neonConnectionString, openPostgresFeedbackStore } from '../server/feedback-postgres.mjs';
import { fingerprintFeedback, readFeedbackSnapshot, restoreFeedbackSnapshot } from '../server/feedback-snapshot.mjs';
import { openFeedbackStore, writeFeedbackBatches } from '../server/feedback-store.mjs';
import { capturePilot, pilotReport, savePilotForecast } from '../server/forecast-pilot.mjs';
import { parseOperations } from '../server/heavenly-operations.mjs';
import { publishResort } from '../server/publish-forecasts.mjs';
import { collectStationObservations, validationStation } from '../server/station-observations.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

const resort = RESORT_REGISTRY['heavenly-tahoe'];
const day = '2026-02-14';
const evening = new Date(day + 'T03:00Z');
const morning = new Date(day + 'T14:30Z');
const revised = new Date(day + 'T14:45Z');
const afterSkiing = new Date('2026-02-15T00:30Z');
const beforeSwitchReport = { id: randomUUID(), resortId: resort.id, trail: 'heavenly-tahoe-tr-0', date: day, hour: 9, surface: 'firm' };
const afterSwitchReport = { ...beforeSwitchReport, id: randomUUID(), hour: 10, surface: 'soft' };

function weatherFeed(now, current, baseTemp) {
  const time = ['2026-02-13', day].flatMap(date => Array.from({ length: 24 }, (_, hour) =>
    date + 'T' + String(hour).padStart(2, '0') + ':00'));
  const pair = [0, 1].map(index => ({ current: { time: current }, hourly: {
    time, temperature_2m: time.map(() => baseTemp - index * 2), rain: time.map(() => 0),
    snowfall: time.map(() => 0), snow_depth: time.map(() => 1), wind_speed_10m: time.map(() => 12),
  } }));
  return { ...parseOpenMeteoResortPayload(resort, pair, null, day), fetchedAtMs: +now };
}

async function fixtureForecasts(root, sector) {
  const status = {
    Date: morning.toISOString(), IsSuccessful: true,
    Lifts: [{ Name: 'Canyon', Status: 'Open', OpenTime: '09:00', CloseTime: '15:00' }],
    GroomingAreas: [{ Name: 'California', Trails: [
      { Name: 'Ridge Run Upper', IsOpen: true, IsGroomed: true },
      { Name: 'Ridge Run Lower', IsOpen: true, IsGroomed: true },
    ] }],
  };
  const operations = parseOperations(`<script>FR.TerrainStatusFeed = ${JSON.stringify(status)};\n</script>`, sector, morning);
  assert.equal(operations.lift, 'open');
  const dir = join(root, 'publications');
  const night = await publishResort(dir, resort, weatherFeed(evening, '2026-02-13T19:00', -4));
  const first = await publishResort(dir, resort, { ...weatherFeed(morning, day + 'T06:30', -4), operations });
  const later = await publishResort(dir, resort, { ...weatherFeed(revised, day + 'T06:45', -1), operations });
  assert.notEqual(first.publication.revision, later.publication.revision);
  return { night, first, later };
}

function stationFixture(input) {
  const url = new URL(input);
  const heavenly = validationStation(resort);
  const june = validationStation(RESORT_REGISTRY['june-ca']);
  const cypress = validationStation(RESORT_REGISTRY['cypress-bc']);
  const furano = validationStation(RESORT_REGISTRY['furano-jp']);
  if (url.hostname === 'wcc.sc.egov.usda.gov') {
    const data = [['SNWD', 'in', 40], ['TOBS', 'degF', 24]].map(([elementCode, storedUnitCode, value]) => ({
      stationElement: { elementCode, storedUnitCode, ordinal: 1, durationName: 'HOURLY' },
      values: [{ date: day + ' 09:00', value, qcFlag: 'V' }],
    }));
    const triplets = (url.searchParams.get('stationTriplets') ?? '').split(',');
    return Response.json(triplets.includes(heavenly.id) ? [{ stationTriplet: heavenly.id, data }] : []);
  }
  if (url.hostname === 'cdec.water.ca.gov') {
    return Response.json(url.searchParams.get('Stations') === june.id ? [{
      stationId: june.id, obsDate: day + ' 9:00', durCode: 'H', SENSOR_NUM: 4, value: 24, units: 'DEG F',
    }] : []);
  }
  if (url.hostname === 'www.env.gov.bc.ca') {
    const header = 'Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD';
    const rows = url.pathname.endsWith('/' + cypress.id + '.csv')
      ? [`${cypress.id},${cypress.elevationM},${day}T17:00:00+00:00,90,cm,Good`] : [];
    return new Response([header, ...rows].join('\n'));
  }
  if (url.hostname === 'www.jma.go.jp') {
    if (!url.pathname.endsWith('/' + furano.id + '/20260214_09.json')) return new Response(null, { status: 404 });
    return Response.json({ '20260214090000': {
      prefNumber: Number(furano.id.slice(0, 2)), observationNumber: Number(furano.id.slice(2)), temp: [-8, 0],
    } });
  }
  throw new Error('Unexpected station provider during fixture replay.');
}

async function runCycle(db, sector, { night, first, later }) {
  const feed = value => ({ [resort.id]: value });
  const capture = async (value, now) => {
    const nightRows = await capturePilot(db, evening, feed(night));
    const [trailRows, morningRows] = await Promise.all([
      captureForecasts(db, feed(value), () => now), capturePilot(db, now, feed(value)),
    ]);
    return { nightRows, trailRows, morningRows };
  };
  const firstCapture = await capture(first, morning);
  assert.ok(Object.values(firstCapture).every(value => value > 0));
  assert.equal((await receiveReport(db, beforeSwitchReport, afterSkiing)).status, 201);
  const stations = () => collectStationObservations(db, afterSkiing, stationFixture);
  const stationChanges = await stations();
  assert.equal(stationChanges, 5);
  const batch = () => evaluateFeedback(db, { now: new Date(+afterSkiing + 86400000), persist: true });
  assert.equal((await batch()).applied, false);
  const snapshot = await readFeedbackSnapshot(db);
  const hashes = fingerprintFeedback(snapshot);
  assert.ok(Object.values(hashes).every(table => table.rows > 0));
  const retry = await capture(later, revised);
  assert.deepEqual(retry, { nightRows: 0, trailRows: 0, morningRows: 0 });
  // Exercise the database constraints as well as the fast path for existing captures.
  assert.equal(await saveForecast(db, resort, sector, later, revised), 0);
  assert.equal(await savePilotForecast(db, sector, later, revised), 0);
  assert.equal(await stations(), 0);
  assert.equal((await batch()).reused, true);
  await assert.rejects(writeFeedbackBatches(db, [
    { table: 'reports', rows: [[randomUUID(), resort.id, beforeSwitchReport.trail, day, 11, 'wet']] },
    { table: 'station_observations', rows: [[resort.id, null, day, 11, 'depthCm', afterSkiing.toISOString(), 50]] },
  ]));
  assert.deepEqual(fingerprintFeedback(await readFeedbackSnapshot(db)), hashes);
  return { snapshot, firstCapture, stationChanges };
}

async function validations(db) {
  return JSON.parse(JSON.stringify({
    station: await engineValidationReport(db), trail: await trailAccuracyReport(db, 'furano-jp'), operations: await pilotReport(db),
  }));
}

async function rehearsal(root, connectionString) {
  const sector = await loadResortSectorTerrain(resort.id);
  const fixtures = await fixtureForecasts(root, sector);
  const source = openFeedbackStore(join(root, 'before.sqlite'));
  const rollback = openFeedbackStore(join(root, 'rollback.sqlite'));
  const schemaBase = 'ski_rehearsal_' + randomUUID().replaceAll('-', '');
  const schemas = [schemaBase + '_capture', schemaBase + '_migration'];
  const admin = connectionString ? new Client({ connectionString: neonConnectionString(connectionString), connectionTimeoutMillis: 15_000 }) : null;
  const created = [];
  let captureDb, migrationDb;
  try {
    const { snapshot, firstCapture, stationChanges } = await runCycle(source, sector, fixtures);
    const initialHashes = fingerprintFeedback(snapshot);
    if (admin) {
      await admin.connect();
      for (const schema of schemas) {
        await admin.query(`CREATE SCHEMA ${schema}`);
        created.push(schema);
      }
      captureDb = await openPostgresFeedbackStore(connectionString, { schema: schemas[0] });
      const postgres = await runCycle(captureDb, sector, fixtures);
      assert.deepEqual(fingerprintFeedback(postgres.snapshot), initialHashes);
      assert.deepEqual(await validations(captureDb), await validations(source));
      migrationDb = await openPostgresFeedbackStore(connectionString, { schema: schemas[1] });
    } else {
      migrationDb = openFeedbackStore(join(root, 'migration.sqlite'));
    }
    await restoreFeedbackSnapshot(migrationDb, snapshot);
    await migrationDb.close();
    migrationDb = undefined;
    migrationDb = admin ? await openPostgresFeedbackStore(connectionString, { schema: schemas[1] })
      : openFeedbackStore(join(root, 'migration.sqlite'));
    assert.deepEqual(fingerprintFeedback(await readFeedbackSnapshot(migrationDb)), initialHashes);
    assert.deepEqual(await validations(migrationDb), await validations(source));
    await assert.rejects(restoreFeedbackSnapshot(migrationDb, snapshot), /already contains feedback data/);
    assert.equal((await receiveReport(migrationDb, afterSwitchReport, afterSkiing)).status, 201);
    assert.equal((await receiveReport(migrationDb, afterSwitchReport, afterSkiing)).status, 200);
    const finalSnapshot = await readFeedbackSnapshot(migrationDb);
    await restoreFeedbackSnapshot(rollback, finalSnapshot);
    const restoredHashes = fingerprintFeedback(await readFeedbackSnapshot(rollback));
    assert.deepEqual(restoredHashes, fingerprintFeedback(finalSnapshot));
    const restoredValidation = await validations(rollback);
    assert.deepEqual(restoredValidation, await validations(migrationDb));
    assert.equal(restoredValidation.trail.received, 2);
    assert.equal((await receiveReport(rollback, afterSwitchReport, afterSkiing)).status, 200);
    assert.deepEqual(fingerprintFeedback(await readFeedbackSnapshot(source)), initialHashes);
    return { backend: admin ? 'Neon' : 'SQLite only', firstCapture, stationChanges,
      initialRows: Object.fromEntries(Object.entries(initialHashes).map(([table, item]) => [table, item.rows])),
      retryNewForecasts: 0, retryStationChanges: 0, tablesVerified: Object.keys(restoredHashes).length,
      reportsRestored: restoredHashes.reports.rows, postSwitchReportsRestored: restoredHashes.reports.rows - initialHashes.reports.rows,
      reportsLost: finalSnapshot.reports.length - restoredHashes.reports.rows, validationOutputs: 'identical' };
  } finally {
    const closed = await Promise.allSettled([source, rollback, captureDb, migrationDb].filter(Boolean).map(async db => db.close()));
    if (admin) {
      try {
        for (const schema of created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally { await admin.end(); }
    }
    const failed = closed.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

const { values } = parseArgs({ options: { 'sqlite-only': { type: 'boolean' } } });
const connection = values['sqlite-only'] ? undefined : process.env.ALPINE_NEON_PILOT_URL;
const root = await mkdtemp(join(tmpdir(), 'alpine-feedback-rehearsal-'));
try {
  if (!values['sqlite-only'] && !connection) throw new Error('Set ALPINE_NEON_PILOT_URL or pass --sqlite-only.');
  console.log(JSON.stringify(await rehearsal(root, connection), null, 2));
} catch (error) {
  console.error(connection ? error.message.replaceAll(connection, '[connection string]') : error.message);
  process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
}

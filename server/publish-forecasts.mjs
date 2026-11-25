import { join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import destinations from '../src/sim/resorts/destinations.mjs';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { buildOpenMeteoBatchUrl, parseOpenMeteoResortPayload, fetchStationForWeather } from '../src/sim/liveResortFeed.ts';
import { FORECAST_ENGINE_VERSION, isOpeningGrooming } from '../src/sim/forecastTrust.ts';
import { activeCalibration } from '../src/sim/surfaceCalibration.ts';
import { pointForecast, buildPointForecastUrl } from '../src/sim/resorts/pointWeather.mjs';
export { pointForecast } from '../src/sim/resorts/pointWeather.mjs';
import { weatherJson } from './weather-provider.mjs';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { captureForecasts } from './capture-forecasts.mjs';
import { capturePilot, pilotReport } from './forecast-pilot.mjs';
import { fetchResortOperations } from './resort-operations.mjs';
import { digest, writeJson, forecastDirectory } from './published-files.mjs';

const modeled = new Set(RESORT_LIST.map(r => r.id));
const maxWeatherLocations = 20;

function* batches(rows, size) {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}

export async function buildResortPublication(resort, feed, prior, sector) {
  if (!feed.completeForecast || feed.isStaleFallback || feed.resortId !== resort.id) throw new Error('Incomplete weather inputs');
  sector ??= await loadResortSectorTerrain(resort.id);
  if (sector.spec.resortId !== resort.id) throw new Error('Missing mapped sector for ' + resort.id);
  const model = `${FORECAST_ENGINE_VERSION}/${activeCalibration.version}`;
  const { fetchedAtMs } = feed;
  let forecast;
  if (prior?.fetchedAtMs > fetchedAtMs) return prior;
  const opening = [feed.operations, prior?.openingGrooming, prior?.operations]
    .find(ops => isOpeningGrooming(ops, resort.id, sector.id, feed.forecastDate));
  if (opening) feed = { ...feed, openingGrooming: opening };
  const { fetchedAtMs: timestamp, ...weather } = feed;
  const inputHash = digest([weather, model, resort, sector.spec]);
  if (prior?.publication?.inputHash === inputHash) {
    const { revision: priorRevision, ...unchanged } = prior.publication;
    forecast = unchanged;
  }
  if (!forecast) {
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
    const snap = engine.setLiveFeed(feed, 8);
    forecast = { model, inputHash, terrain: sector.id, solveKey: engine.buildSolveCacheKey(),
      trails: sector.compiledTrails.map(t => t.spec.id), hourly: snap.hourly };
  }
  const revision = digest([feed, forecast]);
  return { ...weather, fetchedAtMs: timestamp, publication: { ...forecast, revision } };
}

export async function publishResort(root, resort, feed) {
  const dir = join(root, resort.id);
  let prior;
  try { prior = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  const output = await buildResortPublication(resort, feed, prior);
  if (output === prior) return prior;
  await writeJson(dir, output.publication.revision + '.json', output);
  await writeJson(dir, 'latest.json', output);
  return output;
}

async function publishDirectoryWeather(root) {
  const pending = [];
  for (const row of destinations.filter(r => !modeled.has(r.id))) {
    try {
      const file = JSON.parse(await readFile(join(root, 'weather', row.id + '.json'), 'utf8'));
      if (Number.isFinite(file.sourceTimeMs) && Date.now() - file.fetchedAtMs < 3 * 3_600_000) continue;
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    pending.push(row);
  }
  const errors = [];
  for (const batch of batches(pending, maxWeatherLocations)) {
    const url = buildPointForecastUrl(batch);
    try {
      const raw = await weatherJson(url);
      const rows = Array.isArray(raw) ? raw : [raw];
      if (rows.length !== batch.length) throw new Error('Unmatched weather locations');
      for (const [i, entry] of batch.entries()) {
        try { await writeJson(join(root, 'weather'), entry.id + '.json', pointForecast(entry, rows[i], Date.now())); }
        catch (error) { errors.push(`${entry.id}: ${error.message}`); }
      }
    } catch (error) { errors.push(`${batch[0].id} batch: ${error.message}`); }
  }
  return errors;
}

export async function refreshPublications(root = forecastDirectory()) {
  await mkdir(root, { recursive: true });
  // A separate SQLite lock serializes publishers on this volume and is released on process exit.
  const lock = new DatabaseSync(join(root, '.publisher.sqlite'));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) { if (error.errcode === 5) return; throw error; }
    const published = {};
    const errors = [];
    // Each mapped resort requests two elevations.
    const regions = [...new Set(RESORT_LIST.map(r => r.regionId))];
    const groups = regions.flatMap(region => [...batches(RESORT_LIST.filter(r => r.regionId === region), maxWeatherLocations / 2)]);
    for (const group of groups) {
      try {
        const raw = await weatherJson(new URL(buildOpenMeteoBatchUrl(group)));
        if (!Array.isArray(raw) || raw.length !== 2 * group.length) throw new Error('Unmatched resort elevations');
        const results = await Promise.allSettled(group.map(async (resort, i) => {
          const pair = raw.slice(i * 2, i * 2 + 2);
          const [station, operations] = await Promise.all([
            fetchStationForWeather(resort, pair[0]),
            fetchResortOperations(resort).catch(() => null),
          ]);
          const feed = parseOpenMeteoResortPayload(resort, pair, station);
          if (operations && operations.date === feed.forecastDate) feed.operations = operations;
          published[resort.id] = await publishResort(root, resort, feed);
        }));
        results.forEach((result, i) => { if (result.status === 'rejected') errors.push(`${group[i].id}: ${result.reason.message}`); });
      } catch (error) { errors.push(`${group[0].id} batch: ${error.message}`); }
    }
    const db = await openConfiguredFeedbackStore();
    try {
      const results = await Promise.allSettled([capturePilot(db, new Date(), published), captureForecasts(db, published)]);
      for (const result of results) if (result.status === 'rejected') errors.push(result.reason.message);
      await writeJson(root, 'pilot.json', await pilotReport(db));
    } finally { await db.close(); }
    errors.push(...await publishDirectoryWeather(root));
    if (errors.length) throw new Error(errors.join('\n'));
  } finally { lock.close(); }
}

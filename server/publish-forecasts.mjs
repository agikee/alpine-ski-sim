import { join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import destinations from '../src/sim/resorts/destinations.mjs';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { buildOpenMeteoBatchUrl, parseOpenMeteoResortPayload, openingStationCutoff } from '../src/sim/liveResortFeed.ts';
import { cachedOpeningDepthReading, fetchRegionalDepthReading, fetchSnotelBatchReadings } from './station-observations.mjs';
import { captureDepthShadow } from './station-depth-shadow.mjs';
import { recordMorningEdition } from './morning-depth.mjs';
import { FORECAST_ENGINE_VERSION, isOpeningGrooming, PILOT_RESORT } from '../src/sim/forecastTrust.ts';
import { isPublisherAfterHoursLocalHour } from '../src/sim/publicForecastCadence.ts';
import { activeCalibration } from '../src/sim/surfaceCalibration.ts';
import { pointForecast, buildPointForecastUrl } from '../src/sim/resorts/pointWeather.mjs';
export { pointForecast } from '../src/sim/resorts/pointWeather.mjs';
import { checkWeatherPoint } from './weather-grid.mjs';
import { publicationWeather } from './publication-weather.mjs';
import { resortClock } from '../src/sim/trailReports.ts';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { captureForecasts } from './capture-forecasts.mjs';
import { capturePilot, pilotReport } from './forecast-pilot.mjs';
import { fetchResortOperations } from './resort-operations.mjs';
import { digest, writeJson, forecastDirectory } from './published-files.mjs';
import { datedSolarTerms } from '../src/sim/datedSolarTerms.ts';

import { failureLabel, publicationEvidence, recordOperationsStatus, recordPoll } from './opening-journal.mjs';

const modeled = new Set(RESORT_LIST.map(r => r.id));
const maxWeatherLocations = 20;
export const DIRECTORY_WEATHER_REFRESH_HOURS = 24;

function* batches(rows, size) {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}

export async function buildResortPublication(resort, feed, prior, sector) {
  if (feed.elevationWeather) throw new Error('Experimental elevation weather is for private replay.');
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
  const solarOffset = datedSolarTerms(feed.forecastDate, resort.regionId)?.utcOffsetHours;
  const { hourlyFetchedAtMs, ...modelInputs } = weather;
  const inputHash = digest([modelInputs, model, resort, sector.spec, solarOffset]);
  if (prior?.publication?.inputHash === inputHash) {
    const { revision: priorRevision, ...unchanged } = prior.publication;
    forecast = unchanged;
  }
  if (!forecast) {
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 });
    const snap = engine.snapshot;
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
  if (output.publication.revision === prior?.publication.revision) return prior;
  await writeJson(dir, output.publication.revision + '.json.br', output);
  await writeJson(dir, 'latest.json', output);
  return output;
}

async function publishDirectoryWeather(root, request) {
  const pending = [];
  for (const row of destinations.filter(r => !modeled.has(r.id))) {
    try {
      const file = JSON.parse(await readFile(join(root, 'weather', row.id + '.json'), 'utf8'));
      if (Number.isFinite(file.sourceTimeMs) && Date.now() - file.fetchedAtMs < DIRECTORY_WEATHER_REFRESH_HOURS * 3_600_000) continue;
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    pending.push(row);
  }
  const errors = [];
  for (const batch of batches(pending, maxWeatherLocations)) {
    const url = buildPointForecastUrl(batch);
    try {
      const raw = await request(url);
      const rows = Array.isArray(raw) ? raw : [raw];
      if (rows.length !== batch.length) throw new Error('Unmatched weather locations');
      for (const [i, entry] of batch.entries()) {
        try {
          checkWeatherPoint(rows[i], entry);
          await writeJson(join(root, 'weather'), entry.id + '.json', pointForecast(entry, rows[i], Date.now()));
        }
        catch (error) { errors.push(`${entry.id}: ${error.message}`); }
      }
    } catch (error) { errors.push(`${batch[0].id} batch: ${error.message}`); }
  }
  return errors;
}

async function groupHasEditions(root, group, received) {
  for (const resort of group) {
    try {
      const feed = JSON.parse(await readFile(join(root, resort.id, 'latest.json'), 'utf8'));
      if (!feed.completeForecast || feed.resortId !== resort.id || feed.forecastDate !== resortClock(resort.regionId).date || feed.hourlyFetchedAtMs !== received || !(feed.fetchedAtMs >= received)) return false;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
      throw error;
    }
  }
  return true;
}

export async function refreshPublications(root = forecastDirectory(), journal) {
  await mkdir(root, { recursive: true });
  // A separate SQLite lock serializes publishers on this volume and is released on process exit.
  const lock = new DatabaseSync(join(root, '.publisher.sqlite'));
  let weather;
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) { if (error.errcode === 5) return; throw error; }
    weather = publicationWeather(root, { retryShortRateLimitMs: 90_000 });
    const published = {};
    const errors = [];
    function observe(resort, outcome, at, details) {
      if (!journal) return;
      try { recordPoll(journal, resort, 'publication', outcome, at, details); }
      catch (error) { errors.push('Could not record opening evidence: ' + error.message); }
    }
    // Each mapped resort requests two elevations.
    const sharedBoards = new Map();
    const regions = [...new Set(RESORT_LIST.map(r => r.regionId))];
    const groups = [[RESORT_LIST.find(r => r.id === PILOT_RESORT)], ...regions.flatMap(region =>
      [...batches(RESORT_LIST.filter(r => r.regionId === region && r.id !== PILOT_RESORT), maxWeatherLocations / 2)])];
    const runGroup = async (group) => {
      const { hour } = resortClock(group[0].regionId);
      const result = await weather.alpine(group[0].id, buildOpenMeteoBatchUrl(group), group.length * 2, {
        pilot: group[0].id === PILOT_RESORT, afterHours: isPublisherAfterHoursLocalHour(hour),
        alreadyPublished: received => groupHasEditions(root, group, received),
      });
      if (!result) return;
      const { raw, hourlyFetchedAtMs } = result;
      const blocksByResortId = new Map(group.map((resort, i) => [resort.id, raw[i * 2]]));
      const snotelBatch = await fetchSnotelBatchReadings(group, blocksByResortId);
      const sharedRegionalDepths = new Map();
      const results = await Promise.allSettled(group.map(async (resort, i) => {
        const pair = raw.slice(i * 2, i * 2 + 2);
        const [liveStation, operations] = await Promise.all([
          resort.snotelTriplet
            ? Promise.resolve(snotelBatch.get(resort.id) ?? null)
            : fetchRegionalDepthReading(resort, pair[0], fetch, Date.now(), { cache: sharedRegionalDepths }),
          fetchResortOperations(resort, new Date(), fetch, sharedBoards).catch(() => null),
        ]);
        const station = liveStation ?? cachedOpeningDepthReading(journal, resort, pair[0]);
        const feed = parseOpenMeteoResortPayload(resort, pair, station);
        feed.hourlyFetchedAtMs = hourlyFetchedAtMs;
        if (operations && operations.date === feed.forecastDate) feed.operations = operations;
        const edition = await publishResort(root, resort, feed);
        published[resort.id] = edition;
        const at = new Date();
        const offset = pair[0].utc_offset_seconds;
        const sourceMs = Number.isFinite(offset) && edition.localTimeIso === pair[0].current?.time
          ? Date.parse(edition.localTimeIso + 'Z') - offset * 1000 : NaN;
        const [outcome, details] = publicationEvidence(resort, edition, at, sourceMs);
        observe(resort, outcome, at, details);
        if (journal) {
          try { recordOperationsStatus(journal, resort, operations, at); }
          catch (error) { errors.push(resort.id + ' operations status audit: ' + error.message); }
        }
        if (journal && outcome === 'saved') {
          try { recordMorningEdition(journal, resort, edition, at); }
          catch (error) { errors.push(resort.id + ' morning depth audit: ' + error.message); }
          try { await captureDepthShadow(journal, resort, edition, sourceMs, openingStationCutoff(pair[0], resort, feed.localTimeIso)); }
          catch (error) { errors.push(resort.id + ' depth shadow: ' + error.message); }
        }
      }));
      results.forEach((result, i) => {
        if (result.status !== 'rejected') return;
        observe(group[i], failureLabel('publication', result.reason), new Date());
        errors.push(`${group[i].id}: ${result.reason.message}`);
      });
    };
    const retryGroups = [];
    for (const group of groups) {
      try {
        await runGroup(group);
      } catch (error) {
        if (error?.retryAtMs && error.retryAtMs - Date.now() > 90_000) {
          for (const resort of group) observe(resort, failureLabel('weather', error), new Date());
          errors.push(`${group[0].id} batch: ${error.message}`);
        } else {
          retryGroups.push(group);
        }
      }
    }
    for (const group of retryGroups) {
      try {
        await runGroup(group);
      } catch (error) {
        for (const resort of group) observe(resort, failureLabel('weather', error), new Date());
        errors.push(`${group[0].id} batch: ${error.message}`);
      }
    }
    let db;
    try {
      db = await openConfiguredFeedbackStore();
      const results = await Promise.allSettled([capturePilot(db, new Date(), published, weather.get), captureForecasts(db, published)]);
      for (const result of results) if (result.status === 'rejected') errors.push(result.reason.message);
      await writeJson(root, 'pilot.json', await pilotReport(db));
    } catch (error) {
      errors.push('feedback db: ' + error.message);
    } finally { await db?.close(); }
    errors.push(...await publishDirectoryWeather(root, weather.get));
    if (errors.length) throw new Error(errors.join('\n'));
  } finally { weather?.close(); lock.close(); }
}

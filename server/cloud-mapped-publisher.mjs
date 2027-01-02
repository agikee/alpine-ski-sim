import publicResorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import {
  buildOpenMeteoBatchUrl,
  buildOpenMeteoResortUrl,
  parseOpenMeteoResortPayload,
} from '../src/sim/liveResortFeed.ts';
import { applyRuntimeCalibration } from '../src/sim/surfaceCalibration.ts';
import { applyRuntimeStationBiases } from '../src/sim/stationBiasCalibration.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { forecastCaptureBatches } from './capture-forecasts.mjs';
import { readActiveCloudCalibration } from './cloud-calibration.mjs';
import { readActiveStationBiasCalibration } from './station-bias-calibration.mjs';
import { DEFAULT_CLOUD_BATCH_SIZE, inspectPublicMappedFleet, selectCloudRefreshBatch } from './fleet-health.mjs';
import { insertFeedbackBatches } from './feedback-store.mjs';
import { cachePublicEdition } from './public-mapped-forecasts.mjs';
import { buildResortPublication } from './publish-forecasts.mjs';
import { fetchResortOperations } from './resort-operations.mjs';
import { fetchRegionalDepthReading, fetchSnotelBatchReadings } from './station-observations.mjs';
import { weatherJson } from './weather-provider.mjs';

export { DEFAULT_CLOUD_BATCH_SIZE, inspectPublicMappedFleet, selectCloudRefreshBatch };

async function withSoftTimeout(promise, ms, fallback = null) {
  let timer;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function refreshCloudMappedBatch(
  db,
  {
    now = new Date(),
    batchSize = DEFAULT_CLOUD_BATCH_SIZE,
    resortIds = publicResorts,
    requestWeather = weatherJson,
    fetchSnotel = fetchSnotelBatchReadings,
    fetchRegionalDepth = fetchRegionalDepthReading,
    fetchOperations = fetchResortOperations,
    loadSector = loadResortSectorTerrain,
    cacheEdition = cachePublicEdition,
    captureValidation = true,
  } = {},
) {
  const [activeCal, stationBias] = await Promise.all([
    readActiveCloudCalibration(db),
    readActiveStationBiasCalibration(db),
  ]);
  applyRuntimeCalibration(activeCal);
  if (stationBias) applyRuntimeStationBiases(stationBias);

  const statuses = await inspectPublicMappedFleet(db, now, resortIds);
  const selected = selectCloudRefreshBatch(statuses, batchSize);
  if (!selected.length) {
    return {
      attempted: 0,
      refreshed: 0,
      skippedFresh: statuses.length,
      failed: 0,
      activeCalibrationVersion: activeCal.version,
      details: [],
    };
  }

  const profiles = selected.map((item) => item.profile);
  const pairsByResort = new Map();

  // Single batched Open-Meteo call for the selected resorts; gracefully falls back per-resort if batch fails.
  try {
    const raw = await requestWeather(buildOpenMeteoBatchUrl(profiles));
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length !== profiles.length * 2) {
      throw new Error(`Expected ${profiles.length * 2} Open-Meteo blocks, received ${list.length}`);
    }
    profiles.forEach((profile, index) => {
      pairsByResort.set(profile.id, list.slice(index * 2, index * 2 + 2));
    });
  } catch {
    await Promise.allSettled(
      profiles.map(async (profile) => {
        const pair = await requestWeather(buildOpenMeteoResortUrl(profile));
        if (Array.isArray(pair) && pair.length === 2) {
          pairsByResort.set(profile.id, pair);
        }
      }),
    );
  }

  const availableProfiles = profiles.filter((profile) => pairsByResort.has(profile.id));
  const blocksByResortId = new Map(availableProfiles.map((profile) => [profile.id, pairsByResort.get(profile.id)[0]]));
  const snotelBatch = availableProfiles.length
    ? await withSoftTimeout(fetchSnotel(availableProfiles, blocksByResortId), 7_000, new Map())
    : new Map();
  const sharedRegionalDepths = new Map();
  const sharedBoards = new Map();

  const details = [];
  let refreshed = 0;
  let failed = 0;

  for (const item of selected) {
    const { profile, prior } = item;
    const pair = pairsByResort.get(profile.id);
    if (!pair) {
      failed++;
      details.push({ resort: profile.id, status: 'failed', reason: 'weather-unavailable' });
      continue;
    }
    try {
      const [station, operations, sector] = await Promise.all([
        profile.snotelTriplet
          ? Promise.resolve(snotelBatch.get(profile.id) ?? null)
          : withSoftTimeout(
              fetchRegionalDepth(profile, pair[0], fetch, now.getTime(), { cache: sharedRegionalDepths }),
              6_000,
              null,
            ),
        withSoftTimeout(fetchOperations(profile, now, fetch, sharedBoards), 6_000, null),
        loadSector(profile.id),
      ]);

      const feed = parseOpenMeteoResortPayload(profile, pair, station);
      if (operations?.date === feed.forecastDate) feed.operations = operations;
      const output = await buildResortPublication(profile, feed, prior, sector);
      const bytes = Buffer.from(JSON.stringify(output), 'utf8');
      const edition = { revision: output.publication.revision, fetchedAtMs: output.fetchedAtMs };
      const cached = await cacheEdition(db, profile.id, edition, bytes);

      let capturedTrailHours = 0;
      if (captureValidation) {
        const local = resortClock(profile.regionId, now);
        if (local.hour >= 5 && local.hour < 16) {
          try {
            const batches = forecastCaptureBatches(profile, sector, output, now);
            const [inserted = 0] = await insertFeedbackBatches(db, batches);
            capturedTrailHours = inserted;
          } catch (captureErr) {
            console.warn(`Cloud validation capture skipped for ${profile.id}:`, captureErr.code ?? captureErr.message);
          }
        }
      }

      refreshed++;
      details.push({
        resort: profile.id,
        status: cached ? 'refreshed' : 'unchanged',
        previousState: item.state,
        revision: edition.revision,
        hasTomorrow: Boolean(output.tomorrow?.hourlySlots?.length),
        capturedTrailHours,
      });
    } catch (error) {
      failed++;
      details.push({ resort: profile.id, status: 'failed', reason: error?.message ?? 'unknown-error' });
    }
  }

  return {
    attempted: selected.length,
    refreshed,
    skippedFresh: statuses.length - selected.length,
    failed,
    activeCalibrationVersion: activeCal.version,
    details,
  };
}

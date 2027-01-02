import { gunzipSync } from 'node:zlib';
import publicResorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { PILOT_RESORT } from '../src/sim/forecastTrust.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { buildModelStatusReport } from './cloud-calibration.mjs';
import { openPostgresFeedbackStore } from './feedback-postgres.mjs';
import { queryFeedback } from './feedback-store.mjs';
import { inspectPublicMappedFleet } from './fleet-health.mjs';
import { detectStationAnomalies } from './station-bias-calibration.mjs';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const RESORT_NAME_BY_ID = new Map(RESORT_LIST.map((r) => [r.id, r.name]));

function decorateStationBiasResorts(stationBiasCalibration) {
  if (!stationBiasCalibration?.resorts) return stationBiasCalibration;
  const resorts = {};
  for (const [id, entry] of Object.entries(stationBiasCalibration.resorts)) {
    resorts[id] = {
      ...entry,
      name: RESORT_NAME_BY_ID.get(id) ?? id,
    };
  }
  return { ...stationBiasCalibration, resorts };
}
const HEALTH_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';
const MODEL_STATUS_CACHE_CONTROL = 'public, max-age=60, s-maxage=120, stale-while-revalidate=300';
const NO_STORE = 'no-store';

function replyJson(res, status, body, cacheControl = NO_STORE, extra = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...JSON_HEADERS, 'Cache-Control': cacheControl, ...extra });
  res.end(payload);
}

let pooledHealthDbPromise;
let pooledHealthDbUrl;

async function getPooledHealthDb() {
  const url = process.env.ALPINE_BETA_DATABASE_URL;
  if (!url) return null;
  if (!pooledHealthDbPromise || pooledHealthDbUrl !== url) {
    pooledHealthDbUrl = url;
    pooledHealthDbPromise = openPostgresFeedbackStore(url, { initialize: false }).catch((err) => {
      pooledHealthDbPromise = undefined;
      throw err;
    });
  }
  return pooledHealthDbPromise;
}

export async function inspectHeavenlyStatus(db, now = new Date()) {
  if (!db) {
    return { resort: PILOT_RESORT, available: false, fresh: false, ageMin: null, hasTomorrow: false, forecastDate: null, revision: null, hasOperations: false };
  }
  try {
    const [row] = await queryFeedback(db, 'SELECT revision, payload FROM heavenly_beta_editions ORDER BY fetched_at DESC LIMIT 1');
    if (!row?.payload) {
      return { resort: PILOT_RESORT, available: false, fresh: false, ageMin: null, hasTomorrow: false, forecastDate: null, revision: null, hasOperations: false };
    }
    const buf = Buffer.isBuffer(row.payload) ? row.payload : Buffer.from(row.payload);
    const parsed = JSON.parse(gunzipSync(buf).toString('utf8'));
    const ageMs = Math.max(0, now.getTime() - Number(parsed.fetchedAtMs ?? 0));
    const ageMin = Math.round(ageMs / 60_000);
    return {
      resort: PILOT_RESORT,
      available: true,
      fresh: ageMin <= 45,
      ageMin,
      hasTomorrow: Boolean(parsed.tomorrow?.hourlySlots?.length),
      forecastDate: parsed.forecastDate ?? null,
      revision: row.revision,
      model: parsed.publication?.model ?? null,
      hasOperations: Boolean(parsed.operations),
    };
  } catch (error) {
    const msg = String(error?.message ?? '');
    if (error?.code === '42P01' || msg.includes('no such table') || msg.includes('does not exist')) {
      return { resort: PILOT_RESORT, available: false, fresh: false, ageMin: null, hasTomorrow: false, forecastDate: null, revision: null, hasOperations: false };
    }
    throw error;
  }
}

export function summarizeFleet(mappedStatuses, heavenlyStatus) {
  let freshCount = heavenlyStatus?.fresh ? 1 : 0;
  let staleCount = heavenlyStatus?.available && !heavenlyStatus.fresh ? 1 : 0;
  let missingCount = heavenlyStatus?.available ? 0 : 1;
  let tomorrowReadyCount = heavenlyStatus?.hasTomorrow ? 1 : 0;
  let oldestAgeMin = heavenlyStatus?.ageMin ?? 0;

  for (const s of mappedStatuses) {
    if (s.state === 'missing') missingCount++;
    else if (s.state === 'stale') staleCount++;
    else freshCount++;
    if (s.hasTomorrow) tomorrowReadyCount++;
    if (typeof s.ageMin === 'number' && s.ageMin > oldestAgeMin) oldestAgeMin = s.ageMin;
  }

  const worstStale = mappedStatuses
    .filter((s) => s.state !== 'fresh')
    .sort((a, b) => a.priorityTier - b.priorityTier || b.overdueRatio - a.overdueRatio)
    .slice(0, 6)
    .map((s) => ({
      resort: s.id,
      state: s.state,
      ageMin: s.ageMin,
      hasTomorrow: s.hasTomorrow,
    }));

  const totalResorts = mappedStatuses.length + 1;
  return {
    totalResorts,
    freshCount,
    staleCount,
    missingCount,
    tomorrowReadyCount,
    oldestAgeMin,
    heavenlyAgeMin: heavenlyStatus?.ageMin ?? null,
    heavenlyHasTomorrow: Boolean(heavenlyStatus?.hasTomorrow),
    worstStale,
  };
}

export async function buildSystemHealthReport(db, now = new Date(), resortIds = publicResorts) {
  const [heavenly, mappedStatuses, stationAnomalies] = await Promise.all([
    inspectHeavenlyStatus(db, now),
    inspectPublicMappedFleet(db, now, resortIds),
    detectStationAnomalies(db, now),
  ]);
  const fleet = summarizeFleet(mappedStatuses, heavenly);
  const modelStatus = await buildModelStatusReport(db, { now, fleet });

  const alerts = [];
  if (!db) alerts.push('feedback-store-unconfigured');
  if (db && !heavenly.available) alerts.push('heavenly-edition-missing');
  else if (db && !heavenly.fresh) alerts.push(`heavenly-edition-stale:${heavenly.ageMin}m`);
  if (db && !heavenly.hasTomorrow) alerts.push('heavenly-missing-tomorrow');
  const staleRatio = fleet.totalResorts > 0 ? (fleet.staleCount + fleet.missingCount) / fleet.totalResorts : 0;
  if (db && staleRatio > 0.25) {
    alerts.push(`mapped-fleet-degraded:${fleet.staleCount + fleet.missingCount}/${fleet.totalResorts}`);
  }

  const status = !db ? 'local-standalone' : alerts.length === 0 ? 'healthy' : 'degraded';
  return {
    status,
    generatedAt: now.toISOString(),
    alerts,
    heavenly,
    fleet,
    engineVersion: modelStatus.engineVersion,
    activeCalibration: modelStatus.activeCalibration,
    stationValidation: modelStatus.stationValidation,
    stationBiasCalibration: modelStatus.stationBiasCalibration
      ? {
          version: modelStatus.stationBiasCalibration.version,
          generatedAt: modelStatus.stationBiasCalibration.generatedAt,
          summary: modelStatus.stationBiasCalibration.summary,
        }
      : null,
    stationAnomalies: (stationAnomalies ?? []).map((a) => ({
      ...a,
      resortName: RESORT_NAME_BY_ID.get(a.resort) ?? a.resort,
    })),
    learning: {
      status: modelStatus.learning.status,
      receivedReports: modelStatus.learning.receivedReports,
      archivedTrailHours: modelStatus.learning.archivedTrailHours,
      usableTrailHours: modelStatus.learning.usableTrailHours,
      lastAssessedAt: modelStatus.learning.lastAssessedAt,
      throughSkiDate: modelStatus.learning.throughSkiDate,
    },
  };
}

export async function healthHandler(req, res, getDb = getPooledHealthDb) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    return replyJson(res, 405, { error: 'Use GET or HEAD.' }, NO_STORE, { Allow: 'GET, HEAD' });
  }
  try {
    const db = await getDb();
    const report = await buildSystemHealthReport(db);
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...JSON_HEADERS, 'Cache-Control': HEALTH_CACHE_CONTROL });
      res.end();
      return;
    }
    replyJson(res, 200, report, HEALTH_CACHE_CONTROL);
  } catch (error) {
    console.error('System health check failed', error.code ?? error.message);
    replyJson(res, 503, { status: 'unavailable', error: 'Health check failed.' }, NO_STORE);
  }
}

export async function modelStatusHandler(req, res, getDb = getPooledHealthDb) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    return replyJson(res, 405, { error: 'Use GET or HEAD.' }, NO_STORE, { Allow: 'GET, HEAD' });
  }
  try {
    const db = await getDb();
    const [heavenly, mappedStatuses] = await Promise.all([
      inspectHeavenlyStatus(db),
      inspectPublicMappedFleet(db),
    ]);
    const fleet = summarizeFleet(mappedStatuses, heavenly);
    const rawReport = await buildModelStatusReport(db, { fleet });
    const report = {
      ...rawReport,
      stationBiasCalibration: decorateStationBiasResorts(rawReport.stationBiasCalibration),
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...JSON_HEADERS, 'Cache-Control': MODEL_STATUS_CACHE_CONTROL });
      res.end();
      return;
    }
    replyJson(res, 200, report, MODEL_STATUS_CACHE_CONTROL);
  } catch (error) {
    console.error('Model status read failed', error.code ?? error.message);
    replyJson(res, 503, { error: 'Model status unavailable.' }, NO_STORE);
  }
}

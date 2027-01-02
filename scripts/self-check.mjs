import { execFileSync } from 'node:child_process';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CALIBRATION_SCALE_MAX,
  CALIBRATION_SCALE_MIN,
  isValidCalibrationModel,
  predictTrailSurface,
} from '../src/sim/surfaceCalibration.ts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CALIBRATION_PATH = join(ROOT, 'src', 'sim', 'surface-calibration.json');
const DEFAULT_PROD_ORIGIN = process.env.ALPINE_PROD_ORIGIN || 'https://snow-on-the-slopes.vercel.app';
const DEFAULT_API_ORIGIN = process.env.ALPINE_REPORT_BACKEND_ORIGIN || 'https://snow-on-the-slopes-api.vercel.app';

const argv = process.argv.slice(2);
const checkProd = argv.includes('--prod');
const syncCalibration = argv.includes('--sync-calibration');
const skipAlignment = argv.includes('--skip-alignment');
const urlArgIdx = argv.indexOf('--url');
const prodOrigin = (urlArgIdx >= 0 && argv[urlArgIdx + 1] ? argv[urlArgIdx + 1] : DEFAULT_PROD_ORIGIN).replace(/\/$/, '');

const checks = [];
const failures = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failures.push({ name, detail });
}

async function runLocalInvariants() {
  // 1. Calibration schema & physical bounds
  const cal = JSON.parse(await readFile(CALIBRATION_PATH, 'utf8'));
  const validCal = isValidCalibrationModel(cal);
  record('calibration-bounds', validCal, {
    version: cal.version,
    scales: cal.scales,
    bounds: [CALIBRATION_SCALE_MIN, CALIBRATION_SCALE_MAX],
  });

  // 2. Surface physics sanity invariants
  const surfaceCases = [
    ['slush', { temp: 4, wetness: 0.45, powder: 0, crust: 0, ice: 0, mogulM: 0, corduroy: 0.6 }, 'Heavy Slush'],
    ['corn', { temp: 1, wetness: 0.14, powder: 0, crust: 0, ice: 0, mogulM: 0, corduroy: 0.6 }, 'Spring Corn'],
    ['ice', { temp: -5, wetness: 0, powder: 0, crust: 0, ice: 0.5, mogulM: 0, corduroy: 0.2 }, 'Blue Ice'],
    ['powder', { temp: -8, wetness: 0, powder: 0.55, crust: 0, ice: 0, mogulM: 0, corduroy: 0 }, 'Fresh Powder'],
    ['corduroy', { temp: -4, wetness: 0, powder: 0.05, crust: 0, ice: 0.05, mogulM: 0.02, corduroy: 0.8 }, 'Corduroy'],
  ];
  const mismatched = [];
  for (const [label, inputs, expected] of surfaceCases) {
    const got = predictTrailSurface(inputs, cal.scales).surface;
    if (got !== expected) mismatched.push({ label, expected, got });
  }
  record('surface-physics-invariants', mismatched.length === 0, { cases: surfaceCases.length, mismatched });

  // 3. OG image & metadata presence
  const ogInfo = await stat(join(ROOT, 'public', 'og-preview.png')).catch(() => null);
  record('public-og-preview', Boolean(ogInfo && ogInfo.size > 10_000), { bytes: ogInfo?.size ?? 0 });

  // 4. Map alignment across all 264 resorts
  if (!skipAlignment) {
    const out = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--experimental-transform-types', join(ROOT, 'scripts', 'validate-map-alignment.mjs')],
      { cwd: ROOT, encoding: 'utf8' },
    ).trim();
    const parsed = JSON.parse(out);
    record('map-alignment', parsed.failed === 0 && parsed.resorts >= 260, parsed);
  }
}

async function fetchJson(url, timeoutMs = 15_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, ok: res.ok, json, bytes: text.length };
}

async function runProdProbes() {
  // 1. /api/health
  const health = await fetchJson(`${prodOrigin}/api/health`);
  const healthOk = Boolean(
    health.ok &&
    health.json &&
    health.json.status !== 'unavailable' &&
    health.json.heavenly?.available &&
    health.json.heavenly?.hasTomorrow &&
    typeof health.json.heavenly?.ageMin === 'number' &&
    health.json.heavenly.ageMin <= 60,
  );
  record('prod-api-health', healthOk, {
    httpStatus: health.status,
    status: health.json?.status ?? null,
    alerts: health.json?.alerts ?? [],
    heavenlyAgeMin: health.json?.heavenly?.ageMin ?? null,
    heavenlyHasTomorrow: health.json?.heavenly?.hasTomorrow ?? null,
    fleet: health.json?.fleet
      ? {
          total: health.json.fleet.totalResorts,
          fresh: health.json.fleet.freshCount,
          stale: health.json.fleet.staleCount,
          missing: health.json.fleet.missingCount,
          tomorrowReady: health.json.fleet.tomorrowReadyCount,
        }
      : null,
  });

  // 2. /api/model-status
  const modelStatus = await fetchJson(`${prodOrigin}/api/model-status`);
  const modelOk = Boolean(
    modelStatus.ok &&
    modelStatus.json &&
    isValidCalibrationModel(modelStatus.json.activeCalibration),
  );
  record('prod-api-model-status', modelOk, {
    httpStatus: modelStatus.status,
    activeVersion: modelStatus.json?.activeCalibration?.version ?? null,
    source: modelStatus.json?.activeCalibration?.source ?? null,
    receivedReports: modelStatus.json?.learning?.receivedReports ?? null,
    archivedTrailHours: modelStatus.json?.learning?.archivedTrailHours ?? null,
  });

  // 3. Heavenly live forecast endpoint
  const heavenly = await fetchJson(`${prodOrigin}/forecasts/heavenly-tahoe/latest.json`);
  const ageMin = heavenly.json?.fetchedAtMs ? Math.round((Date.now() - heavenly.json.fetchedAtMs) / 60_000) : null;
  const heavenlyOk = Boolean(
    heavenly.ok &&
    heavenly.json?.completeForecast &&
    Boolean(heavenly.json?.tomorrow?.hourlySlots?.length) &&
    ageMin !== null &&
    ageMin <= 60,
  );
  record('prod-heavenly-forecast', heavenlyOk, {
    httpStatus: heavenly.status,
    ageMin,
    hasTomorrow: Boolean(heavenly.json?.tomorrow?.hourlySlots?.length),
    revision: heavenly.json?.publication?.revision?.slice(0, 8) ?? null,
  });

  // 4. OG social preview image & live /status dashboard
  const og = await fetch(`${prodOrigin}/og-preview.png`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
  record('prod-og-image', og.ok && (og.headers.get('content-type') ?? '').includes('image/png'), {
    httpStatus: og.status,
    contentType: og.headers.get('content-type'),
  });
  const statusPage = await fetch(`${prodOrigin}/status`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
  record('prod-status-page', statusPage.ok && (statusPage.headers.get('content-type') ?? '').includes('text/html'), {
    httpStatus: statusPage.status,
    contentType: statusPage.headers.get('content-type'),
  });

  // 5. Reporting API auth health
  const auth = await fetchJson(`${DEFAULT_API_ORIGIN}/api/report-auth`);
  record('prod-report-auth', auth.ok && auth.json !== null, {
    httpStatus: auth.status,
    enabled: Boolean(auth.json?.enabled),
  });

  return modelStatus.json;
}

async function runCalibrationSync(preFetchedStatus) {
  const status = preFetchedStatus ?? (await fetchJson(`${prodOrigin}/api/model-status`)).json;
  const localCal = JSON.parse(await readFile(CALIBRATION_PATH, 'utf8'));
  const remote = status?.activeCalibration;
  if (!remote || remote.source !== 'cloud-promoted' || !isValidCalibrationModel(remote)) {
    record('sync-calibration', true, { synced: false, reason: 'no-cloud-promotion', localVersion: localCal.version });
    return;
  }
  if (remote.version <= localCal.version) {
    record('sync-calibration', true, {
      synced: false,
      reason: 'already-up-to-date',
      localVersion: localCal.version,
      remoteVersion: remote.version,
    });
    return;
  }
  const nextModel = {
    version: remote.version,
    validatedThrough: remote.validatedThrough,
    scales: {
      wetness: remote.scales.wetness,
      powder: remote.scales.powder,
      ice: remote.scales.ice ?? 1,
    },
    ...(remote.candidateId ? { feedbackCandidateId: remote.candidateId } : {}),
  };
  const tmpPath = join(ROOT, 'src', 'sim', `surface-calibration.${randomUUID()}.tmp`);
  try {
    await writeFile(tmpPath, JSON.stringify(nextModel, null, 2) + '\n', { flag: 'wx' });
    await rename(tmpPath, CALIBRATION_PATH);
  } finally {
    await rm(tmpPath, { force: true });
  }
  record('sync-calibration', true, {
    synced: true,
    fromVersion: localCal.version,
    toVersion: nextModel.version,
    candidateId: remote.candidateId ?? null,
    scales: nextModel.scales,
  });
}

await runLocalInvariants();
let remoteModelStatus = null;
if (checkProd) remoteModelStatus = await runProdProbes();
if (syncCalibration) await runCalibrationSync(remoteModelStatus);

const summary = {
  ok: failures.length === 0,
  checkedAt: new Date().toISOString(),
  prodOrigin: checkProd || syncCalibration ? prodOrigin : null,
  checks,
  failures,
};
console.log(JSON.stringify(summary, null, 2));
if (failures.length > 0) process.exitCode = 1;

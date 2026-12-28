import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';
import { validationStation } from './station-observations.mjs';

export const NWS_USER_AGENT = 'snow-on-the-slopes/1.0 (https://snow-on-the-slopes.vercel.app)';
export const NWS_HEADERS = Object.freeze({
  'User-Agent': NWS_USER_AGENT,
  Accept: 'application/geo+json',
});
export const NWS_GRID_CACHE_TTL_MS = 30 * 24 * 3_600_000;
export const NWS_MIN_POLL_INTERVAL_MS = 60 * 60_000;
export const NWS_FORECAST_HORIZON_MS = 48 * 3_600_000;
export const NWS_TIMEOUT_MS = 10_000;
export const NWS_RETRY_DELAY_MS = 500;
export const NWS_PACING_DELAY_MS = 150;
export const DEFAULT_LAPSE_RATE_C_PER_KM = 6.5;

const HOUR_MS = 3_600_000;
const US_STATION_PROVIDERS = new Set(['SNOTEL', 'CDEC']);
const ISO_DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

function waitMs(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

export function usStationResorts(resorts = RESORT_LIST) {
  const list = [];
  for (const resort of resorts) {
    const station = validationStation(resort);
    if (!station || !US_STATION_PROVIDERS.has(station.provider)) continue;
    if (!Number.isFinite(resort.latitudeDeg) || !Number.isFinite(resort.longitudeDeg)) continue;
    list.push({ resort, station });
  }
  return list;
}

export function parseIsoDurationHours(duration) {
  if (typeof duration !== 'string' || duration === 'P' || duration === 'PT') return null;
  const match = ISO_DURATION_RE.exec(duration.trim());
  if (!match) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = match[3] ? Number(match[3]) : 0;
  const seconds = match[4] ? Number(match[4]) : 0;
  const totalHours = days * 24 + hours + minutes / 60 + seconds / 3600;
  return Number.isFinite(totalHours) && totalHours > 0 ? totalHours : null;
}

export function convertNwsUnit(value, uom, targetKind) {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) return null;
  const unit = String(uom ?? '').trim();
  if (targetKind === 'tempC') {
    let out = null;
    if (unit === 'wmoUnit:degC') out = value;
    else if (unit === 'wmoUnit:degF') out = (value - 32) * 5 / 9;
    else if (unit === 'wmoUnit:K') out = value - 273.15;
    return out !== null && out >= -80 && out <= 60 ? out : null;
  }
  if (targetKind === 'snowfallCm') {
    let out = null;
    if (unit === 'wmoUnit:mm') out = value / 10;
    else if (unit === 'wmoUnit:cm') out = value;
    else if (unit === 'wmoUnit:m') out = value * 100;
    else if (unit === 'wmoUnit:in') out = value * 2.54;
    return out !== null && out >= 0 && out < 5000 ? out : null;
  }
  if (targetKind === 'precipMm') {
    let out = null;
    if (unit === 'wmoUnit:mm') out = value;
    else if (unit === 'wmoUnit:cm') out = value * 10;
    else if (unit === 'wmoUnit:m') out = value * 1000;
    else if (unit === 'wmoUnit:in') out = value * 25.4;
    return out !== null && out >= 0 && out < 5000 ? out : null;
  }
  if (targetKind === 'windKmh') {
    let out = null;
    if (unit === 'wmoUnit:km_h-1') out = value;
    else if (unit === 'wmoUnit:m_s-1') out = value * 3.6;
    else if (unit === 'wmoUnit:kt') out = value * 1.852;
    else if (unit === 'wmoUnit:mi_h-1' || unit === 'wmoUnit:mph') out = value * 1.609344;
    return out !== null && out >= 0 && out <= 400 ? out : null;
  }
  if (targetKind === 'elevationM') {
    if (unit === 'wmoUnit:m') return value;
    if (unit === 'wmoUnit:ft') return value * 0.3048;
    return null;
  }
  return null;
}

export function normalizeNwsPrecipPhase(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 'none';
  let freezingRain = false;
  let sleet = false;
  let snow = false;
  let rain = false;
  for (const item of entries) {
    const weather = typeof item?.weather === 'string' ? item.weather.toLowerCase().trim() : '';
    if (!weather) continue;
    if (weather === 'freezing_rain' || weather === 'freezing_drizzle') freezingRain = true;
    else if (weather === 'sleet' || weather === 'ice_pellets') sleet = true;
    else if (weather.includes('snow')) snow = true;
    else if (weather.includes('rain') || weather.includes('drizzle')) rain = true;
  }
  if (freezingRain) return 'freezing_rain';
  if (sleet) return 'sleet';
  if (snow && rain) return 'mixed';
  if (snow) return 'snow';
  if (rain) return 'rain';
  return 'none';
}

export function lapseAdjustTempC(
  tempC,
  gridElevationM,
  stationElevationM,
  lapseRateCPerKm = DEFAULT_LAPSE_RATE_C_PER_KM,
) {
  if (!Number.isFinite(tempC) || !Number.isFinite(gridElevationM) || !Number.isFinite(stationElevationM)) {
    return null;
  }
  const lapse = Number.isFinite(lapseRateCPerKm) ? lapseRateCPerKm : DEFAULT_LAPSE_RATE_C_PER_KM;
  return tempC - (stationElevationM - gridElevationM) * (lapse / 1000);
}

export function expandNwsSeries(series, { mode = 'intensive', targetKind, minTargetAt = -Infinity, maxTargetAt = Infinity } = {}) {
  const out = new Map();
  const values = series?.values;
  if (!Array.isArray(values)) return out;
  for (const entry of values) {
    if (!entry || typeof entry.validTime !== 'string') continue;
    const slash = entry.validTime.indexOf('/');
    if (slash < 1) continue;
    const startMs = Date.parse(entry.validTime.slice(0, slash));
    const durationHours = parseIsoDurationHours(entry.validTime.slice(slash + 1));
    if (!Number.isFinite(startMs) || !durationHours) continue;
    const endMs = startMs + Math.round(durationHours * HOUR_MS);
    if (endMs <= minTargetAt || startMs > maxTargetAt) continue;

    let hourlyValue = null;
    if (mode === 'phase') {
      hourlyValue = normalizeNwsPrecipPhase(entry.value);
    } else if (mode === 'intensive') {
      hourlyValue = convertNwsUnit(entry.value, series.uom, targetKind);
    } else if (mode === 'extensive') {
      const total = convertNwsUnit(entry.value, series.uom, targetKind);
      if (total !== null) {
        const rate = total / durationHours;
        if (Number.isFinite(rate) && rate >= 0 && rate < 500) hourlyValue = rate;
      }
    }
    if (hourlyValue === null) continue;

    const clampedStart = Math.max(startMs, Number.isFinite(minTargetAt) ? minTargetAt : startMs);
    const firstHour = Math.ceil(clampedStart / HOUR_MS) * HOUR_MS;
    const lastExclusive = Math.min(endMs, Number.isFinite(maxTargetAt) ? maxTargetAt + 1 : endMs);
    for (let t = firstHour; t < lastExclusive; t += HOUR_MS) {
      out.set(t, hourlyValue);
    }
  }
  return out;
}

export function parseNwsGridData(payload, { receivedAt, maxHorizonMs = NWS_FORECAST_HORIZON_MS } = {}) {
  const props = payload?.properties;
  if (!props || typeof props !== 'object') throw new Error('Invalid NWS grid payload');
  const issuedAt = Date.parse(props.updateTime);
  if (!Number.isFinite(issuedAt)) throw new Error('NWS grid payload missing updateTime');
  const receivedMs = Number.isFinite(receivedAt) ? receivedAt : Date.now();
  const gridElevationM = convertNwsUnit(
    props.elevation?.value,
    props.elevation?.unitCode ?? 'wmoUnit:m',
    'elevationM',
  );
  // Strict causality: target hour must be strictly later than both issuance and receipt.
  const minTargetAt = Math.max(issuedAt, receivedMs) + 1;
  const maxTargetAt = receivedMs + maxHorizonMs;
  const bounds = { minTargetAt, maxTargetAt };

  const tempMap = expandNwsSeries(props.temperature, { mode: 'intensive', targetKind: 'tempC', ...bounds });
  const snowMap = expandNwsSeries(props.snowfallAmount, { mode: 'extensive', targetKind: 'snowfallCm', ...bounds });
  const precipMap = expandNwsSeries(props.quantitativePrecipitation, { mode: 'extensive', targetKind: 'precipMm', ...bounds });
  const phaseMap = expandNwsSeries(props.weather, { mode: 'phase', ...bounds });
  const windMap = expandNwsSeries(props.windSpeed, { mode: 'intensive', targetKind: 'windKmh', ...bounds });

  const timestamps = new Set([
    ...tempMap.keys(),
    ...snowMap.keys(),
    ...precipMap.keys(),
    ...phaseMap.keys(),
    ...windMap.keys(),
  ]);
  const hours = [...timestamps]
    .filter(t => Number.isSafeInteger(t) && t % HOUR_MS === 0 && t > issuedAt && t > receivedMs && t <= maxTargetAt)
    .sort((a, b) => a - b)
    .map(targetAt => ({
      targetAt,
      tempC: tempMap.get(targetAt) ?? null,
      snowfallCm: snowMap.get(targetAt) ?? null,
      precipMm: precipMap.get(targetAt) ?? null,
      precipPhase: phaseMap.get(targetAt) ?? null,
      windKmh: windMap.get(targetAt) ?? null,
    }));

  return { issuedAt, gridElevationM, hours };
}

async function fetchNwsJson(
  url,
  request = fetch,
  { timeoutMs = NWS_TIMEOUT_MS, retries = 1, retryDelayMs = NWS_RETRY_DELAY_MS } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) await waitMs(retryDelayMs * (2 ** (attempt - 1)));
    try {
      const response = await request(url, {
        headers: NWS_HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return await response.json();
      lastError = new Error(`NWS HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) throw lastError;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

export function pointsUrl(lat, lon) {
  return `https://api.weather.gov/points/${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
}

async function resolveNwsGrid(
  journal,
  resort,
  nowMs,
  request,
  { gridCacheTtlMs = NWS_GRID_CACHE_TTL_MS, timeoutMs = NWS_TIMEOUT_MS, retries = 1, retryDelayMs = NWS_RETRY_DELAY_MS } = {},
) {
  const cached = journal.prepare(
    'SELECT resort, grid_id, grid_x, grid_y, grid_url, grid_elevation_m, resolved_at FROM nws_grid_cache WHERE resort=?',
  ).get(resort.id);
  if (cached && nowMs - cached.resolved_at < gridCacheTtlMs) {
    return {
      gridId: cached.grid_id,
      gridX: cached.grid_x,
      gridY: cached.grid_y,
      gridUrl: cached.grid_url,
      gridElevationM: cached.grid_elevation_m,
      fromCache: true,
    };
  }
  const url = pointsUrl(resort.latitudeDeg, resort.longitudeDeg);
  const payload = await fetchNwsJson(url, request, { timeoutMs, retries, retryDelayMs });
  const props = payload?.properties;
  if (!props?.gridId || !Number.isInteger(props.gridX) || !Number.isInteger(props.gridY) || !props.forecastGridData) {
    throw new Error(`Incomplete NWS gridpoint metadata for ${resort.id}`);
  }
  const gridElevationM = convertNwsUnit(
    props.elevation?.value,
    props.elevation?.unitCode ?? 'wmoUnit:m',
    'elevationM',
  ) ?? cached?.grid_elevation_m ?? null;
  journal.prepare(`INSERT INTO nws_grid_cache (resort, grid_id, grid_x, grid_y, grid_url, grid_elevation_m, resolved_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(resort) DO UPDATE SET
      grid_id=excluded.grid_id, grid_x=excluded.grid_x, grid_y=excluded.grid_y,
      grid_url=excluded.grid_url, grid_elevation_m=COALESCE(excluded.grid_elevation_m, nws_grid_cache.grid_elevation_m),
      resolved_at=excluded.resolved_at`).run(
    resort.id, props.gridId, props.gridX, props.gridY, props.forecastGridData, gridElevationM, nowMs,
  );
  return {
    gridId: props.gridId,
    gridX: props.gridX,
    gridY: props.gridY,
    gridUrl: props.forecastGridData,
    gridElevationM,
    fromCache: false,
  };
}

export async function collectNwsWeatherShadow(
  journal,
  {
    now,
    request = fetch,
    resorts = RESORT_LIST,
    minIntervalMs = NWS_MIN_POLL_INTERVAL_MS,
    force = false,
    timeoutMs = NWS_TIMEOUT_MS,
    retries = 1,
    retryDelayMs = NWS_RETRY_DELAY_MS,
    pacingDelayMs = NWS_PACING_DELAY_MS,
    maxHorizonMs = NWS_FORECAST_HORIZON_MS,
    gridCacheTtlMs = NWS_GRID_CACHE_TTL_MS,
  } = {},
) {
  const fixedNowMs = now !== undefined ? +new Date(now) : null;
  const currentMs = () => (fixedNowMs !== null ? fixedNowMs : Date.now());
  const startMs = currentMs();
  if (!force && minIntervalMs > 0) {
    const last = journal.prepare('SELECT max(received_at) AS last FROM nws_weather_shadow').get()?.last;
    if (Number.isFinite(last) && startMs - last < minIntervalMs) {
      return {
        skipped: true,
        reason: 'throttled',
        lastReceivedAt: new Date(last).toISOString(),
        resorts: 0,
        gridResolutions: 0,
        gridFetches: 0,
        deduplicatedResorts: 0,
        inserted: 0,
        errors: 0,
        errorDetails: [],
      };
    }
  }

  const targets = usStationResorts(resorts);
  const byGridUrl = new Map();
  let gridResolutions = 0;
  let errors = 0;
  const errorDetails = [];

  for (const target of targets) {
    try {
      const grid = await resolveNwsGrid(journal, target.resort, currentMs(), request, {
        gridCacheTtlMs,
        timeoutMs,
        retries,
        retryDelayMs,
      });
      if (!grid.fromCache) {
        gridResolutions++;
        if (pacingDelayMs > 0) await waitMs(pacingDelayMs);
      }
      const group = byGridUrl.get(grid.gridUrl) ?? [];
      group.push({ ...target, grid });
      byGridUrl.set(grid.gridUrl, group);
    } catch (error) {
      errors++;
      errorDetails.push({ resort: target.resort.id, stage: 'points', message: String(error?.message ?? error) });
    }
  }

  const insert = journal.prepare(`INSERT OR IGNORE INTO nws_weather_shadow (
    resort, station, target_at, issued_at, received_at, grid_elevation_m, station_elevation_m,
    temp_c, adjusted_temp_c, snowfall_cm, precip_mm, precip_phase, wind_kmh
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertIssue = journal.prepare(`INSERT OR IGNORE INTO nws_weather_shadow_issues (
    resort, station, target_at, issued_at, received_at, grid_elevation_m, station_elevation_m,
    temp_c, adjusted_temp_c, snowfall_cm, precip_mm, precip_phase, wind_kmh
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const updateGridElev = journal.prepare(
    'UPDATE nws_grid_cache SET grid_elevation_m=? WHERE resort=?',
  );

  let gridFetches = 0;
  let inserted = 0;
  let insertedIssues = 0;
  let firstGridFetch = true;

  for (const [gridUrl, group] of byGridUrl.entries()) {
    if (!firstGridFetch && pacingDelayMs > 0) await waitMs(pacingDelayMs);
    firstGridFetch = false;
    try {
      const payload = await fetchNwsJson(gridUrl, request, { timeoutMs, retries, retryDelayMs });
      gridFetches++;
      const receivedMs = currentMs();
      const parsed = parseNwsGridData(payload, { receivedAt: receivedMs, maxHorizonMs });
      journal.exec('BEGIN');
      try {
        for (const { resort, station, grid } of group) {
          const gridElevationM = parsed.gridElevationM ?? grid.gridElevationM ?? null;
          if (Number.isFinite(parsed.gridElevationM)) {
            updateGridElev.run(parsed.gridElevationM, resort.id);
          }
          const stationElevationM = Number.isFinite(station.elevationM) ? station.elevationM : null;
          const lapse = resort.lapseRateCPerKm ?? DEFAULT_LAPSE_RATE_C_PER_KM;
          for (const slot of parsed.hours) {
            if (!(slot.targetAt > parsed.issuedAt && slot.targetAt > receivedMs)) continue;
            const adjustedTempC = lapseAdjustTempC(slot.tempC, gridElevationM, stationElevationM, lapse);
            const args = [
              resort.id,
              station.id,
              slot.targetAt,
              parsed.issuedAt,
              receivedMs,
              gridElevationM,
              stationElevationM,
              slot.tempC,
              adjustedTempC,
              slot.snowfallCm,
              slot.precipMm,
              slot.precipPhase,
              slot.windKmh,
            ];
            inserted += insert.run(...args).changes;
            insertedIssues += insertIssue.run(...args).changes;
          }
        }
        journal.exec('COMMIT');
      } catch (error) {
        journal.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      errors += group.length;
      for (const { resort } of group) {
        errorDetails.push({ resort: resort.id, stage: 'grid', message: String(error?.message ?? error) });
      }
    }
  }

  const resolvedCount = [...byGridUrl.values()].reduce((sum, g) => sum + g.length, 0);
  const deduplicatedResorts = Math.max(0, resolvedCount - byGridUrl.size);
  return {
    skipped: false,
    resorts: targets.length,
    gridResolutions,
    gridFetches,
    deduplicatedResorts,
    inserted,
    insertedIssues,
    errors,
    errorDetails,
  };
}

function summarizeTempMatches(matches) {
  const n = matches.length;
  const mean = fn => (n ? matches.reduce((sum, row) => sum + fn(row), 0) / n : null);
  const paired = matches.filter(
    row => Number.isFinite(row.openMeteoModel) && Number.isFinite(row.openMeteoWeather),
  );
  const pMean = fn => (paired.length ? paired.reduce((sum, row) => sum + fn(row), 0) / paired.length : null);
  let rawBetter = 0;
  let rawWorse = 0;
  let rawTied = 0;
  let adjustedBetter = 0;
  let adjustedWorse = 0;
  let adjustedTied = 0;
  for (const row of paired) {
    const modelErr = Math.abs(row.openMeteoModel - row.observed);
    const rawDelta = Math.abs(row.nwsRaw - row.observed) - modelErr;
    if (rawDelta < -0.01) rawBetter++;
    else if (rawDelta > 0.01) rawWorse++;
    else rawTied++;
    if (Number.isFinite(row.nwsAdjusted)) {
      const adjDelta = Math.abs(row.nwsAdjusted - row.observed) - modelErr;
      if (adjDelta < -0.01) adjustedBetter++;
      else if (adjDelta > 0.01) adjustedWorse++;
      else adjustedTied++;
    }
  }
  const adjustedMatches = matches.filter(row => Number.isFinite(row.nwsAdjusted));
  const pairedAdjusted = paired.filter(row => Number.isFinite(row.nwsAdjusted));
  const pairedNwsLeads = paired.filter(row => Number.isFinite(row.nwsLeadHours));
  const pairedOmLeads = paired.filter(row => Number.isFinite(row.openMeteoLeadHours));
  return {
    matchedTempHours: n,
    matchedDates: new Set(matches.map(row => row.date)).size,
    nwsRawMae: mean(row => Math.abs(row.nwsRaw - row.observed)),
    nwsRawBias: mean(row => row.nwsRaw - row.observed),
    nwsAdjustedMae: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + Math.abs(row.nwsAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    nwsAdjustedBias: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + (row.nwsAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    paired: {
      hours: paired.length,
      dates: new Set(paired.map(row => row.date)).size,
      meanNwsLeadHours: pairedNwsLeads.length
        ? pairedNwsLeads.reduce((sum, row) => sum + row.nwsLeadHours, 0) / pairedNwsLeads.length
        : null,
      meanOpenMeteoLeadHours: pairedOmLeads.length
        ? pairedOmLeads.reduce((sum, row) => sum + row.openMeteoLeadHours, 0) / pairedOmLeads.length
        : null,
      nwsRawMae: pMean(row => Math.abs(row.nwsRaw - row.observed)),
      nwsAdjustedMae: pairedAdjusted.length
        ? pairedAdjusted.reduce((sum, row) => sum + Math.abs(row.nwsAdjusted - row.observed), 0) / pairedAdjusted.length
        : null,
      openMeteoModelMae: pMean(row => Math.abs(row.openMeteoModel - row.observed)),
      openMeteoWeatherMae: pMean(row => Math.abs(row.openMeteoWeather - row.observed)),
      rawBetter,
      rawWorse,
      rawTied,
      adjustedBetter,
      adjustedWorse,
      adjustedTied,
    },
  };
}

export async function nwsWeatherShadowReport(journal, db, now = new Date(), resorts = RESORT_LIST) {
  const nowMs = +new Date(now);
  const fromMs = nowMs - 7 * 24 * HOUR_MS;
  const targets = usStationResorts(resorts);
  const targetMap = new Map(targets.map(t => [t.resort.id, t]));
  const cachedGrids = journal.prepare('SELECT resort, grid_id, grid_x, grid_y, grid_elevation_m FROM nws_grid_cache').all();
  const cachedByResort = new Map(cachedGrids.map(r => [r.resort, r]));
  const latestReceivedRow = journal.prepare('SELECT max(received_at) AS last FROM nws_weather_shadow').get();
  const latestReceivedAt = Number.isFinite(latestReceivedRow?.last) ? new Date(latestReceivedRow.last).toISOString() : null;

  // All strictly causal rows from the rolling 7-day window onward (settled <= now and upcoming > now).
  const rows = journal.prepare(`SELECT resort, station, target_at, issued_at, received_at,
      grid_elevation_m, station_elevation_m, temp_c, adjusted_temp_c,
      snowfall_cm, precip_mm, precip_phase, wind_kmh
    FROM nws_weather_shadow
    WHERE target_at >= ? AND target_at > issued_at AND target_at > received_at
    ORDER BY resort, target_at`).all(fromMs);

  const relevantRows = rows.filter(row => targetMap.has(row.resort));
  const settledRows = relevantRows.filter(row => row.target_at <= nowMs);
  const futureRows = relevantRows.filter(row => row.target_at > nowMs);

  const enrichedSettled = settledRows.map(row => {
    const { resort } = targetMap.get(row.resort);
    const local = resortClock(resort.regionId, new Date(row.target_at));
    return { ...row, date: local.date, hour: local.hour };
  });

  let feedbackAvailable = !!db;
  const obsLookup = new Map();
  const fcLookup = new Map();

  if (db && enrichedSettled.length) {
    const dates = enrichedSettled.map(r => r.date).sort();
    const minDate = dates[0];
    const maxDate = dates.at(-1);
    const nowIso = new Date(nowMs).toISOString();
    try {
      const observations = await queryFeedback(
        db,
        `SELECT resort, station, date, hour, value, observedAt AS "observedAt"
         FROM station_observations
         WHERE metric='tempC' AND date BETWEEN ? AND ? AND observedAt<=?`,
        minDate,
        maxDate,
        nowIso,
      );
      const forecasts = await queryFeedback(
        db,
        `SELECT resort, station, date, hour, value, weatherValue AS "weatherValue", issuedAt AS "issuedAt"
         FROM station_forecasts
         WHERE metric='tempC' AND date BETWEEN ? AND ? AND issuedAt<=?`,
        minDate,
        maxDate,
        nowIso,
      );
      const key = r => `${r.resort}|${r.station}|${r.date}|${r.hour}`;
      for (const obs of observations) obsLookup.set(key(obs), obs);
      for (const fc of forecasts) fcLookup.set(key(fc), fc);
    } catch {
      feedbackAvailable = false;
    }
  }

  const allMatches = [];
  const resortEntries = targets.map(({ resort, station }) => {
    const rSettled = enrichedSettled.filter(r => r.resort === resort.id && r.station === station.id);
    const rFuture = futureRows.filter(r => r.resort === resort.id && r.station === station.id);
    const rAll = relevantRows.filter(r => r.resort === resort.id && r.station === station.id);
    const matches = [];

    if (feedbackAvailable) {
      for (const row of rSettled) {
        if (!Number.isFinite(row.temp_c)) continue;
        const k = `${row.resort}|${row.station}|${row.date}|${row.hour}`;
        const obs = obsLookup.get(k);
        if (!obs || !Number.isFinite(obs.value)) continue;
        const obsMs = Date.parse(obs.observedAt);
        if (obsMs !== row.target_at || obsMs > nowMs || obsMs <= row.issued_at || obsMs <= row.received_at) continue;
        const fc = fcLookup.get(k);
        const causalFc = fc && Date.parse(fc.issuedAt) < row.target_at &&
          Number.isFinite(fc.value) && Number.isFinite(fc.weatherValue) ? fc : null;
        const omIssuedMs = causalFc ? Date.parse(causalFc.issuedAt) : NaN;
        const match = {
          resort: resort.id,
          station: station.id,
          date: row.date,
          hour: row.hour,
          targetAt: row.target_at,
          observed: obs.value,
          nwsRaw: row.temp_c,
          nwsAdjusted: Number.isFinite(row.adjusted_temp_c) ? row.adjusted_temp_c : null,
          nwsLeadHours: (row.target_at - row.issued_at) / HOUR_MS,
          openMeteoLeadHours: Number.isFinite(omIssuedMs) ? (row.target_at - omIssuedMs) / HOUR_MS : null,
          openMeteoModel: causalFc ? causalFc.value : null,
          openMeteoWeather: causalFc ? causalFc.weatherValue : null,
        };
        matches.push(match);
        allMatches.push(match);
      }
    }

    const cache = cachedByResort.get(resort.id);
    const coverage = {
      tempHours: rAll.filter(r => Number.isFinite(r.temp_c)).length,
      snowfallHours: rAll.filter(r => Number.isFinite(r.snowfall_cm)).length,
      precipHours: rAll.filter(r => Number.isFinite(r.precip_mm)).length,
      precipPhaseHours: rAll.filter(r => typeof r.precip_phase === 'string' && r.precip_phase.length > 0).length,
      windHours: rAll.filter(r => Number.isFinite(r.wind_kmh)).length,
    };

    return {
      resort: resort.id,
      name: resort.name,
      station: station.id,
      stationElevationM: Number.isFinite(station.elevationM) ? Math.round(station.elevationM) : null,
      gridId: cache?.grid_id ?? null,
      gridElevationM: Number.isFinite(cache?.grid_elevation_m) ? Math.round(cache.grid_elevation_m) : null,
      issuedHours: rSettled.length,
      futureHours: rFuture.length,
      coverage,
      ...summarizeTempMatches(matches),
    };
  });

  // Equal-lead comparison from multi-issue table: match each causal Open-Meteo issue to the
  // closest causal NWS issue time (eliminating the ~47h vs ~5h lead-time bias of first-seen rows).
  const equalLeadMatches = [];
  const equalLeadWithin3h = [];
  if (feedbackAvailable) {
    let issueRows = [];
    try {
      issueRows = journal.prepare(`SELECT resort, station, target_at, issued_at, received_at,
          temp_c, adjusted_temp_c
        FROM nws_weather_shadow_issues
        WHERE target_at >= ? AND target_at <= ? AND target_at > issued_at AND target_at > received_at`).all(fromMs, nowMs);
    } catch {
      issueRows = [];
    }
    const issuesByKey = new Map();
    for (const row of issueRows) {
      if (!targetMap.has(row.resort) || !Number.isFinite(row.temp_c)) continue;
      const k = `${row.resort}|${row.station}|${row.target_at}`;
      const list = issuesByKey.get(k) ?? [];
      list.push(row);
      issuesByKey.set(k, list);
    }
    for (const [k, list] of issuesByKey.entries()) {
      const first = list[0];
      const { resort } = targetMap.get(first.resort);
      const local = resortClock(resort.regionId, new Date(first.target_at));
      const obsKey = `${first.resort}|${first.station}|${local.date}|${local.hour}`;
      const obs = obsLookup.get(obsKey);
      const fc = fcLookup.get(obsKey);
      if (!obs || !Number.isFinite(obs.value) || Date.parse(obs.observedAt) !== first.target_at) continue;
      if (!fc || !Number.isFinite(fc.value) || !Number.isFinite(fc.weatherValue)) continue;
      const omIssuedMs = Date.parse(fc.issuedAt);
      if (!(omIssuedMs < first.target_at)) continue;
      let best = null;
      let bestDiff = Infinity;
      for (const candidate of list) {
        if (!(candidate.issued_at < first.target_at && candidate.received_at < first.target_at)) continue;
        const diff = Math.abs(candidate.issued_at - omIssuedMs);
        if (diff < bestDiff) { bestDiff = diff; best = candidate; }
      }
      if (!best) continue;
      const match = {
        resort: first.resort,
        station: first.station,
        date: local.date,
        hour: local.hour,
        targetAt: first.target_at,
        observed: obs.value,
        nwsRaw: best.temp_c,
        nwsAdjusted: Number.isFinite(best.adjusted_temp_c) ? best.adjusted_temp_c : null,
        nwsLeadHours: (first.target_at - best.issued_at) / HOUR_MS,
        openMeteoLeadHours: (first.target_at - omIssuedMs) / HOUR_MS,
        openMeteoModel: fc.value,
        openMeteoWeather: fc.weatherValue,
      };
      equalLeadMatches.push(match);
      if (bestDiff <= 3 * HOUR_MS) equalLeadWithin3h.push(match);
    }
  }

  const summary = {
    usStationResorts: targets.length,
    cachedGrids: targets.filter(t => cachedByResort.has(t.resort.id)).length,
    latestReceivedAt,
    issuedHours: settledRows.length,
    futureHours: futureRows.length,
    coverage: {
      tempHours: relevantRows.filter(r => Number.isFinite(r.temp_c)).length,
      snowfallHours: relevantRows.filter(r => Number.isFinite(r.snowfall_cm)).length,
      precipHours: relevantRows.filter(r => Number.isFinite(r.precip_mm)).length,
      precipPhaseHours: relevantRows.filter(r => typeof r.precip_phase === 'string' && r.precip_phase.length > 0).length,
      windHours: relevantRows.filter(r => Number.isFinite(r.wind_kmh)).length,
    },
    ...summarizeTempMatches(allMatches),
    equalLead: {
      closestIssue: summarizeTempMatches(equalLeadMatches).paired,
      within3hLead: summarizeTempMatches(equalLeadWithin3h).paired,
    },
  };

  return {
    provider: 'NWS',
    status: feedbackAvailable ? 'available' : 'feedback-unavailable',
    windowStart: new Date(fromMs).toISOString(),
    windowEnd: new Date(nowMs).toISOString(),
    summary,
    resorts: resortEntries,
  };
}

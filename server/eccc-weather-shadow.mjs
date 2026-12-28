import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';
import { validationStation } from './station-observations.mjs';
import { DEFAULT_LAPSE_RATE_C_PER_KM, lapseAdjustTempC } from './nws-weather-shadow.mjs';

export const ECCC_USER_AGENT = 'snow-on-the-slopes/1.0 (https://snow-on-the-slopes.vercel.app)';
export const ECCC_HEADERS = Object.freeze({
  'User-Agent': ECCC_USER_AGENT,
  Accept: 'application/geo+json',
});
export const ECCC_MIN_POLL_INTERVAL_MS = 60 * 60_000;
export const ECCC_FORECAST_HORIZON_MS = 48 * 3_600_000;
export const ECCC_TIMEOUT_MS = 10_000;
export const ECCC_RETRY_DELAY_MS = 500;
export const ECCC_PACING_DELAY_MS = 150;

const HOUR_MS = 3_600_000;

// Official ECCC citypageweather-realtime sites matched to each BC Snow Survey resort,
// with observing station elevations verified directly from ECCC swob-realtime metadata.
export const BC_ECCC_SITES = Object.freeze({
  'whistler-bc': Object.freeze({
    siteId: 'bc-86',
    siteName: 'Whistler',
    obsStationId: '1100875',
    obsStationName: 'WHISTLER - NESTERS',
    siteElevationM: 661.8,
    distanceKm: 6.8,
  }),
  'cypress-bc': Object.freeze({
    siteId: 'bc-99',
    siteName: 'West Vancouver',
    obsStationId: '1108824',
    obsStationName: 'WEST VANCOUVER AUT',
    siteElevationM: 170.9,
    distanceKm: 8.1,
  }),
  'epic-fernie-alpine-resort-bc': Object.freeze({
    siteId: 'bc-52',
    siteName: 'Sparwood',
    obsStationId: '1157631',
    obsStationName: 'SPARWOOD CS',
    siteElevationM: 1137.9,
    distanceKm: 32.7,
  }),
  'epic-kicking-horse-bc': Object.freeze({
    siteId: 'bc-34',
    siteName: 'Golden',
    obsStationId: '1173220',
    obsStationName: 'GOLDEN AIRPORT',
    siteElevationM: 787.9,
    distanceKm: 6.2,
  }),
});

function waitMs(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

export function ecccCitypageUrl(siteId) {
  return `https://api.weather.gc.ca/collections/citypageweather-realtime/items/${encodeURIComponent(siteId)}?f=json`;
}

export function bcStationResorts(resorts = RESORT_LIST) {
  const list = [];
  for (const resort of resorts) {
    const station = validationStation(resort);
    const site = BC_ECCC_SITES[resort.id];
    if (!station || station.provider !== 'BC Snow Survey' || !site) continue;
    list.push({ resort, station, site });
  }
  return list;
}

export function normalizeEcccPrecipPhase(conditionEn) {
  if (typeof conditionEn !== 'string' || !conditionEn.trim()) return 'none';
  const text = conditionEn.toLowerCase().trim();
  if (text.includes('freezing rain') || text.includes('freezing drizzle')) return 'freezing_rain';
  if (text.includes('ice pellets') || text.includes('sleet')) return 'sleet';
  const hasSnow = text.includes('snow') || text.includes('flurr') || text.includes('blizzard');
  const hasRain = text.includes('rain') || text.includes('drizzle');
  if (hasSnow && hasRain) return 'mixed';
  if (hasSnow) return 'snow';
  if (hasRain || text.includes('shower') || text.includes('thunderstorm')) return 'rain';
  return 'none';
}

function readLocalizedNumber(field) {
  const raw = field?.value?.en ?? field?.value;
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(num) ? num : null;
}

function readLocalizedUnit(field) {
  const unit = field?.units?.en ?? field?.units ?? '';
  return typeof unit === 'string' ? unit.trim().toLowerCase() : '';
}

export function convertEcccTempC(tempField) {
  const val = readLocalizedNumber(tempField);
  if (val === null) return null;
  const unit = readLocalizedUnit(tempField);
  let out = null;
  if (unit === 'c' || unit === '°c' || unit === 'degc') out = val;
  else if (unit === 'f' || unit === '°f' || unit === 'degf') out = (val - 32) * 5 / 9;
  return out !== null && out >= -80 && out <= 60 ? out : null;
}

export function convertEcccWindKmh(windSpeedField) {
  const val = readLocalizedNumber(windSpeedField);
  if (val === null) return null;
  const unit = readLocalizedUnit(windSpeedField);
  let out = null;
  if (unit === 'km/h' || unit === 'kmh') out = val;
  else if (unit === 'm/s') out = val * 3.6;
  else if (unit === 'kt' || unit === 'knots') out = val * 1.852;
  else if (unit === 'mph') out = val * 1.609344;
  return out !== null && out >= 0 && out <= 400 ? out : null;
}

export function parseEcccCitypage(payload, { receivedAt, maxHorizonMs = ECCC_FORECAST_HORIZON_MS } = {}) {
  const props = payload?.properties;
  if (!props || typeof props !== 'object') throw new Error('Invalid ECCC citypage payload');
  const group = props.hourlyForecastGroup;
  if (!group || !Array.isArray(group.hourlyForecasts)) throw new Error('ECCC citypage payload missing hourlyForecastGroup');
  const issuedIso = group.timestamp?.en ?? group.timestamp ?? props.lastUpdated;
  const issuedAt = Date.parse(issuedIso);
  if (!Number.isFinite(issuedAt)) throw new Error('ECCC citypage payload missing issuance timestamp');

  const receivedMs = Number.isFinite(receivedAt) ? receivedAt : Date.now();
  const maxTargetAt = receivedMs + maxHorizonMs;
  const hours = [];
  const seen = new Set();

  for (const item of group.hourlyForecasts) {
    if (!item || typeof item.timestamp !== 'string') continue;
    const targetAt = Date.parse(item.timestamp);
    if (!Number.isSafeInteger(targetAt) || targetAt % HOUR_MS !== 0) continue;
    // Strict causality: target hour must be strictly later than both issuance and receipt.
    if (!(targetAt > issuedAt && targetAt > receivedMs && targetAt <= maxTargetAt)) continue;
    if (seen.has(targetAt)) continue;
    seen.add(targetAt);

    const tempC = convertEcccTempC(item.temperature);
    const windKmh = convertEcccWindKmh(item.wind?.speed);
    const lopRaw = readLocalizedNumber(item.lop);
    const lopPct = lopRaw !== null && lopRaw >= 0 && lopRaw <= 100 ? lopRaw : null;
    const conditionEn = item.condition?.en ?? (typeof item.condition === 'string' ? item.condition : '');
    const precipPhase = normalizeEcccPrecipPhase(conditionEn);

    hours.push({ targetAt, tempC, lopPct, precipPhase, windKmh });
  }

  hours.sort((a, b) => a.targetAt - b.targetAt);
  return { issuedAt, hours };
}

async function fetchEcccJson(
  url,
  request = fetch,
  { timeoutMs = ECCC_TIMEOUT_MS, retries = 1, retryDelayMs = ECCC_RETRY_DELAY_MS } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) await waitMs(retryDelayMs * (2 ** (attempt - 1)));
    try {
      const response = await request(url, {
        headers: ECCC_HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return await response.json();
      lastError = new Error(`ECCC HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) throw lastError;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

export async function collectEcccWeatherShadow(
  journal,
  {
    now,
    request = fetch,
    resorts = RESORT_LIST,
    minIntervalMs = ECCC_MIN_POLL_INTERVAL_MS,
    force = false,
    timeoutMs = ECCC_TIMEOUT_MS,
    retries = 1,
    retryDelayMs = ECCC_RETRY_DELAY_MS,
    pacingDelayMs = ECCC_PACING_DELAY_MS,
    maxHorizonMs = ECCC_FORECAST_HORIZON_MS,
  } = {},
) {
  const fixedNowMs = now !== undefined ? +new Date(now) : null;
  const currentMs = () => (fixedNowMs !== null ? fixedNowMs : Date.now());
  const startMs = currentMs();

  if (!force && minIntervalMs > 0) {
    const last = journal.prepare('SELECT max(received_at) AS last FROM eccc_weather_shadow').get()?.last;
    if (Number.isFinite(last) && startMs - last < minIntervalMs) {
      return {
        skipped: true,
        reason: 'throttled',
        lastReceivedAt: new Date(last).toISOString(),
        resorts: 0,
        siteFetches: 0,
        inserted: 0,
        errors: 0,
        errorDetails: [],
      };
    }
  }

  const targets = bcStationResorts(resorts);
  const bySiteId = new Map();
  for (const target of targets) {
    const group = bySiteId.get(target.site.siteId) ?? [];
    group.push(target);
    bySiteId.set(target.site.siteId, group);
  }

  const insert = journal.prepare(`INSERT OR IGNORE INTO eccc_weather_shadow (
    resort, station, site_id, target_at, issued_at, received_at,
    site_elevation_m, station_elevation_m, temp_c, adjusted_temp_c, lop_pct, precip_phase, wind_kmh
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertIssue = journal.prepare(`INSERT OR IGNORE INTO eccc_weather_shadow_issues (
    resort, station, site_id, target_at, issued_at, received_at,
    site_elevation_m, station_elevation_m, temp_c, adjusted_temp_c, lop_pct, precip_phase, wind_kmh
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  let siteFetches = 0;
  let inserted = 0;
  let insertedIssues = 0;
  let errors = 0;
  const errorDetails = [];
  let firstFetch = true;

  for (const [siteId, group] of bySiteId.entries()) {
    if (!firstFetch && pacingDelayMs > 0) await waitMs(pacingDelayMs);
    firstFetch = false;
    try {
      const payload = await fetchEcccJson(ecccCitypageUrl(siteId), request, {
        timeoutMs,
        retries,
        retryDelayMs,
      });
      siteFetches++;
      const receivedMs = currentMs();
      const parsed = parseEcccCitypage(payload, { receivedAt: receivedMs, maxHorizonMs });
      journal.exec('BEGIN');
      try {
        for (const { resort, station, site } of group) {
          const siteElevationM = Number.isFinite(site.siteElevationM) ? site.siteElevationM : null;
          const stationElevationM = Number.isFinite(station.elevationM) ? station.elevationM : null;
          const lapse = resort.lapseRateCPerKm ?? DEFAULT_LAPSE_RATE_C_PER_KM;
          for (const slot of parsed.hours) {
            if (!(slot.targetAt > parsed.issuedAt && slot.targetAt > receivedMs)) continue;
            const adjustedTempC = lapseAdjustTempC(slot.tempC, siteElevationM, stationElevationM, lapse);
            const args = [
              resort.id,
              station.id,
              site.siteId,
              slot.targetAt,
              parsed.issuedAt,
              receivedMs,
              siteElevationM,
              stationElevationM,
              slot.tempC,
              adjustedTempC,
              slot.lopPct,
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
        errorDetails.push({ resort: resort.id, siteId, message: String(error?.message ?? error) });
      }
    }
  }

  return {
    skipped: false,
    resorts: targets.length,
    siteFetches,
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
    const rawDelta = Math.abs(row.ecccRaw - row.observed) - modelErr;
    if (rawDelta < -0.01) rawBetter++;
    else if (rawDelta > 0.01) rawWorse++;
    else rawTied++;
    if (Number.isFinite(row.ecccAdjusted)) {
      const adjDelta = Math.abs(row.ecccAdjusted - row.observed) - modelErr;
      if (adjDelta < -0.01) adjustedBetter++;
      else if (adjDelta > 0.01) adjustedWorse++;
      else adjustedTied++;
    }
  }
  const adjustedMatches = matches.filter(row => Number.isFinite(row.ecccAdjusted));
  const pairedAdjusted = paired.filter(row => Number.isFinite(row.ecccAdjusted));
  const pairedEcccLeads = paired.filter(row => Number.isFinite(row.ecccLeadHours));
  const pairedOmLeads = paired.filter(row => Number.isFinite(row.openMeteoLeadHours));
  return {
    matchedTempHours: n,
    matchedDates: new Set(matches.map(row => row.date)).size,
    ecccRawMae: mean(row => Math.abs(row.ecccRaw - row.observed)),
    ecccRawBias: mean(row => row.ecccRaw - row.observed),
    ecccAdjustedMae: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + Math.abs(row.ecccAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    ecccAdjustedBias: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + (row.ecccAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    paired: {
      hours: paired.length,
      dates: new Set(paired.map(row => row.date)).size,
      meanEcccLeadHours: pairedEcccLeads.length
        ? pairedEcccLeads.reduce((sum, row) => sum + row.ecccLeadHours, 0) / pairedEcccLeads.length
        : null,
      meanOpenMeteoLeadHours: pairedOmLeads.length
        ? pairedOmLeads.reduce((sum, row) => sum + row.openMeteoLeadHours, 0) / pairedOmLeads.length
        : null,
      ecccRawMae: pMean(row => Math.abs(row.ecccRaw - row.observed)),
      ecccAdjustedMae: pairedAdjusted.length
        ? pairedAdjusted.reduce((sum, row) => sum + Math.abs(row.ecccAdjusted - row.observed), 0) / pairedAdjusted.length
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

export async function ecccWeatherShadowReport(journal, db, now = new Date(), resorts = RESORT_LIST) {
  const nowMs = +new Date(now);
  const fromMs = nowMs - 7 * 24 * HOUR_MS;
  const targets = bcStationResorts(resorts);
  const targetMap = new Map(targets.map(t => [t.resort.id, t]));
  const latestReceivedRow = journal.prepare('SELECT max(received_at) AS last FROM eccc_weather_shadow').get();
  const latestReceivedAt = Number.isFinite(latestReceivedRow?.last) ? new Date(latestReceivedRow.last).toISOString() : null;

  const rows = journal.prepare(`SELECT resort, station, site_id, target_at, issued_at, received_at,
      site_elevation_m, station_elevation_m, temp_c, adjusted_temp_c, lop_pct, precip_phase, wind_kmh
    FROM eccc_weather_shadow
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
  const resortEntries = targets.map(({ resort, station, site }) => {
    const rSettled = enrichedSettled.filter(r => r.resort === resort.id && r.station === station.id);
    const rFuture = futureRows.filter(r => r.resort === resort.id && r.station === station.id);
    const rAll = relevantRows.filter(r => r.resort === resort.id && r.station === station.id);
    const matches = [];

    if (feedbackAvailable && station.temperature) {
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
          ecccRaw: row.temp_c,
          ecccAdjusted: Number.isFinite(row.adjusted_temp_c) ? row.adjusted_temp_c : null,
          ecccLeadHours: (row.target_at - row.issued_at) / HOUR_MS,
          openMeteoLeadHours: Number.isFinite(omIssuedMs) ? (row.target_at - omIssuedMs) / HOUR_MS : null,
          openMeteoModel: causalFc ? causalFc.value : null,
          openMeteoWeather: causalFc ? causalFc.weatherValue : null,
        };
        matches.push(match);
        allMatches.push(match);
      }
    }

    const coverage = {
      tempHours: rAll.filter(r => Number.isFinite(r.temp_c)).length,
      lopHours: rAll.filter(r => Number.isFinite(r.lop_pct)).length,
      precipPhaseHours: rAll.filter(r => typeof r.precip_phase === 'string' && r.precip_phase.length > 0).length,
      windHours: rAll.filter(r => Number.isFinite(r.wind_kmh)).length,
    };

    return {
      resort: resort.id,
      name: resort.name,
      station: station.id,
      stationHasTemperature: Boolean(station.temperature),
      stationElevationM: Number.isFinite(station.elevationM) ? Math.round(station.elevationM) : null,
      siteId: site.siteId,
      siteName: site.siteName,
      siteElevationM: Number.isFinite(site.siteElevationM) ? Math.round(site.siteElevationM) : null,
      issuedHours: rSettled.length,
      futureHours: rFuture.length,
      coverage,
      ...summarizeTempMatches(matches),
    };
  });

  const equalLeadMatches = [];
  const equalLeadWithin3h = [];
  if (feedbackAvailable) {
    let issueRows = [];
    try {
      issueRows = journal.prepare(`SELECT resort, station, target_at, issued_at, received_at,
          temp_c, adjusted_temp_c
        FROM eccc_weather_shadow_issues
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
    for (const list of issuesByKey.values()) {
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
        ecccRaw: best.temp_c,
        ecccAdjusted: Number.isFinite(best.adjusted_temp_c) ? best.adjusted_temp_c : null,
        ecccLeadHours: (first.target_at - best.issued_at) / HOUR_MS,
        openMeteoLeadHours: (first.target_at - omIssuedMs) / HOUR_MS,
        openMeteoModel: fc.value,
        openMeteoWeather: fc.weatherValue,
      };
      equalLeadMatches.push(match);
      if (bestDiff <= 3 * HOUR_MS) equalLeadWithin3h.push(match);
    }
  }

  const summary = {
    bcStationResorts: targets.length,
    tempScoredResorts: targets.filter(t => t.station.temperature).length,
    latestReceivedAt,
    issuedHours: settledRows.length,
    futureHours: futureRows.length,
    coverage: {
      tempHours: relevantRows.filter(r => Number.isFinite(r.temp_c)).length,
      lopHours: relevantRows.filter(r => Number.isFinite(r.lop_pct)).length,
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
    provider: 'ECCC',
    status: feedbackAvailable ? 'available' : 'feedback-unavailable',
    windowStart: new Date(fromMs).toISOString(),
    windowEnd: new Date(nowMs).toISOString(),
    summary,
    resorts: resortEntries,
  };
}

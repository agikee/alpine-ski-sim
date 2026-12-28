import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';
import { shiftDate } from './opening-journal.mjs';
import { validationStation } from './station-observations.mjs';
import { DEFAULT_LAPSE_RATE_C_PER_KM, lapseAdjustTempC } from './nws-weather-shadow.mjs';

export const JMA_USER_AGENT = 'snow-on-the-slopes/1.0 (https://snow-on-the-slopes.vercel.app)';
export const JMA_HEADERS = Object.freeze({
  'User-Agent': JMA_USER_AGENT,
  Accept: 'application/json',
});
export const JMA_MIN_POLL_INTERVAL_MS = 60 * 60_000;
export const JMA_TIMEOUT_MS = 10_000;
export const JMA_RETRY_DELAY_MS = 500;
export const JMA_PACING_DELAY_MS = 150;
export const JMA_MIN_OBS_HOURS_PER_DAY = 18;
export const JMA_MIN_DAYTIME_OBS_HOURS = 7;
export const JMA_MIN_OPEN_METEO_HOURS_PER_DAY = 7;

const HOUR_MS = 3_600_000;

// Official JMA forecast offices, weather/PoP sub-areas, and AMeDAS temperature forecast points
// verified from https://www.jma.go.jp/bosai/forecast/data/forecast/{officeCode}.json and amedastable.json.
export const JP_JMA_SITES = Object.freeze({
  'niseko-jp': Object.freeze({
    officeCode: '016000',
    officeName: 'Sapporo',
    weatherAreaCode: '016030',
    weatherAreaName: 'Shiribeshi',
    tempAreaCode: '16217',
    tempAreaName: 'Kutchan',
    forecastStationElevationM: 176,
  }),
  'rusutsu-jp': Object.freeze({
    officeCode: '016000',
    officeName: 'Sapporo',
    weatherAreaCode: '016030',
    weatherAreaName: 'Shiribeshi',
    tempAreaCode: '16217',
    tempAreaName: 'Kutchan',
    forecastStationElevationM: 176,
  }),
  'furano-jp': Object.freeze({
    officeCode: '012000',
    officeName: 'Asahikawa',
    weatherAreaCode: '012010',
    weatherAreaName: 'Kamikawa',
    tempAreaCode: '12442',
    tempAreaName: 'Asahikawa',
    forecastStationElevationM: 120,
  }),
  'zao-onsen-jp': Object.freeze({
    officeCode: '060000',
    officeName: 'Yamagata',
    weatherAreaCode: '060010',
    weatherAreaName: 'Murayama',
    tempAreaCode: '35426',
    tempAreaName: 'Yamagata',
    forecastStationElevationM: 153,
  }),
});

const JMA_MIXED_CODES = new Set([
  '303', '309', '314', '315', '322', '326', '327', '340', '350', '361', '371',
  '403', '409', '414', '424', '427',
]);
const JMA_SNOW_CODES = new Set([
  '104', '105', '107', '115', '116', '117', '123', '124', '160', '170', '181',
  '204', '205', '207', '215', '216', '217', '228', '229', '230', '260', '270', '281',
]);
const JMA_RAIN_CODES = new Set([
  '102', '103', '106', '108', '112', '113', '114', '118', '119', '120', '121', '122',
  '125', '126', '127', '128', '140',
  '202', '203', '206', '208', '212', '213', '214', '218', '219', '220', '221', '222',
  '223', '224', '225', '226', '240',
]);

function waitMs(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

export function jmaForecastUrl(officeCode) {
  return `https://www.jma.go.jp/bosai/forecast/data/forecast/${encodeURIComponent(officeCode)}.json`;
}

export function jpStationResorts(resorts = RESORT_LIST) {
  const list = [];
  for (const resort of resorts) {
    const station = validationStation(resort);
    const site = JP_JMA_SITES[resort.id];
    if (!station || station.provider !== 'JMA' || !site) continue;
    list.push({ resort, station, site });
  }
  return list;
}

export function normalizeJmaPrecipPhase(weatherCode, weatherText = '') {
  const text = typeof weatherText === 'string' ? weatherText.trim() : '';
  if (text) {
    if (text.includes('みぞれ')) return 'sleet';
    const hasSnow = text.includes('雪') || text.includes('ふぶき') || text.includes('吹雪');
    const hasRain = text.includes('雨');
    if (hasSnow && hasRain) return 'mixed';
    if (hasSnow) return 'snow';
    if (hasRain) return 'rain';
    return 'none';
  }
  const code = String(weatherCode ?? '').trim();
  if (!code) return 'none';
  if (JMA_MIXED_CODES.has(code)) return 'mixed';
  if (code.startsWith('4') || JMA_SNOW_CODES.has(code)) return 'snow';
  if (code.startsWith('3') || JMA_RAIN_CODES.has(code)) return 'rain';
  return 'none';
}

function jstDateAndHour(isoOrMs) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return null;
  // Japan Standard Time is fixed UTC+9 year-round (no DST).
  const jst = new Date(ms + 9 * HOUR_MS);
  const date = jst.toISOString().slice(0, 10);
  const hour = jst.getUTCHours();
  return { date, hour, ms };
}

function parseFiniteNum(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

export function parseJmaOfficeForecast(payload, site, { receivedAt } = {}) {
  if (!Array.isArray(payload) || !payload[0] || typeof payload[0] !== 'object') {
    throw new Error('Invalid JMA forecast payload');
  }
  const short = payload[0];
  const issuedAt = Date.parse(short.reportDatetime);
  if (!Number.isFinite(issuedAt)) throw new Error('JMA forecast missing reportDatetime');
  const receivedMs = Number.isFinite(receivedAt) ? receivedAt : Date.now();
  const series = Array.isArray(short.timeSeries) ? short.timeSeries : [];
  const entries = [];

  // timeSeries[0]: daily weatherCodes & weathers per sub-area
  const wxSeries = series[0];
  if (wxSeries?.timeDefines && Array.isArray(wxSeries.areas)) {
    const area = wxSeries.areas.find(a => a?.area?.code === site.weatherAreaCode);
    if (area) {
      const codes = Array.isArray(area.weatherCodes) ? area.weatherCodes : [];
      const texts = Array.isArray(area.weathers) ? area.weathers : [];
      for (let i = 0; i < wxSeries.timeDefines.length; i++) {
        const parsed = jstDateAndHour(wxSeries.timeDefines[i]);
        const code = typeof codes[i] === 'string' && codes[i].trim() ? codes[i].trim() : null;
        if (!parsed || !code) continue;
        if (!(parsed.ms > issuedAt && parsed.ms > receivedMs)) continue;
        entries.push({
          forecastAreaCode: site.weatherAreaCode,
          targetDate: parsed.date,
          metric: 'weather_code',
          targetAt: parsed.ms,
          tempC: null,
          popPct: null,
          precipPhase: normalizeJmaPrecipPhase(code, texts[i] ?? ''),
          weatherCode: code,
        });
      }
    }
  }

  // timeSeries[1]: 6-hour PoP per sub-area
  const popSeries = series[1];
  if (popSeries?.timeDefines && Array.isArray(popSeries.areas)) {
    const area = popSeries.areas.find(a => a?.area?.code === site.weatherAreaCode);
    if (area) {
      const pops = Array.isArray(area.pops) ? area.pops : [];
      for (let i = 0; i < popSeries.timeDefines.length; i++) {
        const parsed = jstDateAndHour(popSeries.timeDefines[i]);
        const popPct = parseFiniteNum(pops[i]);
        if (!parsed || popPct === null || popPct < 0 || popPct > 100) continue;
        if (!(parsed.ms > issuedAt && parsed.ms > receivedMs)) continue;
        entries.push({
          forecastAreaCode: site.weatherAreaCode,
          targetDate: parsed.date,
          metric: 'pop_6h',
          targetAt: parsed.ms,
          tempC: null,
          popPct,
          precipPhase: null,
          weatherCode: null,
        });
      }
    }
  }

  // timeSeries[2]: native daily min (00:00 JST) and daily max (09:00 JST) per AMeDAS forecast point.
  // Strict causality (targetAt > issuedAt && targetAt > receivedMs) automatically excludes JMA's
  // 05:00/11:00 JST past 00:00 duplicate entry while retaining genuine future daily min/max targets.
  const tempSeries = series[2];
  if (tempSeries?.timeDefines && Array.isArray(tempSeries.areas)) {
    const area = tempSeries.areas.find(a => a?.area?.code === site.tempAreaCode);
    if (area) {
      const temps = Array.isArray(area.temps) ? area.temps : [];
      for (let i = 0; i < tempSeries.timeDefines.length; i++) {
        const parsed = jstDateAndHour(tempSeries.timeDefines[i]);
        const tempC = parseFiniteNum(temps[i]);
        if (!parsed || tempC === null || tempC < -70 || tempC > 55) continue;
        if (!(parsed.ms > issuedAt && parsed.ms > receivedMs)) continue;
        const metric = parsed.hour === 0 ? 'daily_min_c' : parsed.hour === 9 ? 'daily_max_c' : null;
        if (!metric) continue;
        entries.push({
          forecastAreaCode: site.tempAreaCode,
          targetDate: parsed.date,
          metric,
          targetAt: parsed.ms,
          tempC,
          popPct: null,
          precipPhase: null,
          weatherCode: null,
        });
      }
    }
  }

  entries.sort((a, b) => a.targetAt - b.targetAt || a.metric.localeCompare(b.metric));
  return { issuedAt, entries };
}

async function fetchJmaJson(
  url,
  request = fetch,
  { timeoutMs = JMA_TIMEOUT_MS, retries = 1, retryDelayMs = JMA_RETRY_DELAY_MS } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) await waitMs(retryDelayMs * (2 ** (attempt - 1)));
    try {
      const response = await request(url, {
        headers: JMA_HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return await response.json();
      lastError = new Error(`JMA HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) throw lastError;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

export async function collectJmaWeatherShadow(
  journal,
  {
    now,
    request = fetch,
    resorts = RESORT_LIST,
    minIntervalMs = JMA_MIN_POLL_INTERVAL_MS,
    force = false,
    timeoutMs = JMA_TIMEOUT_MS,
    retries = 1,
    retryDelayMs = JMA_RETRY_DELAY_MS,
    pacingDelayMs = JMA_PACING_DELAY_MS,
  } = {},
) {
  const fixedNowMs = now !== undefined ? +new Date(now) : null;
  const currentMs = () => (fixedNowMs !== null ? fixedNowMs : Date.now());
  const startMs = currentMs();

  if (!force && minIntervalMs > 0) {
    const last = journal.prepare('SELECT max(received_at) AS last FROM jma_weather_shadow').get()?.last;
    if (Number.isFinite(last) && startMs - last < minIntervalMs) {
      return {
        skipped: true,
        reason: 'throttled',
        lastReceivedAt: new Date(last).toISOString(),
        resorts: 0,
        officeFetches: 0,
        deduplicatedResorts: 0,
        inserted: 0,
        errors: 0,
        errorDetails: [],
      };
    }
  }

  const targets = jpStationResorts(resorts);
  const byOffice = new Map();
  for (const target of targets) {
    const group = byOffice.get(target.site.officeCode) ?? [];
    group.push(target);
    byOffice.set(target.site.officeCode, group);
  }

  const insert = journal.prepare(`INSERT OR IGNORE INTO jma_weather_shadow (
    resort, station, office_code, forecast_area_code, target_date, metric, target_at,
    issued_at, received_at, forecast_station_elevation_m, station_elevation_m,
    temp_c, adjusted_temp_c, pop_pct, precip_phase, weather_code
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertIssue = journal.prepare(`INSERT OR IGNORE INTO jma_weather_shadow_issues (
    resort, station, office_code, forecast_area_code, target_date, metric, target_at,
    issued_at, received_at, forecast_station_elevation_m, station_elevation_m,
    temp_c, adjusted_temp_c, pop_pct, precip_phase, weather_code
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  let officeFetches = 0;
  let inserted = 0;
  let insertedIssues = 0;
  let errors = 0;
  const errorDetails = [];
  let firstFetch = true;

  for (const [officeCode, group] of byOffice.entries()) {
    if (!firstFetch && pacingDelayMs > 0) await waitMs(pacingDelayMs);
    firstFetch = false;
    try {
      const payload = await fetchJmaJson(jmaForecastUrl(officeCode), request, {
        timeoutMs,
        retries,
        retryDelayMs,
      });
      officeFetches++;
      const receivedMs = currentMs();
      journal.exec('BEGIN');
      try {
        for (const { resort, station, site } of group) {
          const parsed = parseJmaOfficeForecast(payload, site, { receivedAt: receivedMs });
          const forecastElevM = Number.isFinite(site.forecastStationElevationM) ? site.forecastStationElevationM : null;
          const stationElevM = Number.isFinite(station.elevationM) ? station.elevationM : null;
          const lapse = resort.lapseRateCPerKm ?? DEFAULT_LAPSE_RATE_C_PER_KM;
          for (const entry of parsed.entries) {
            if (!(entry.targetAt > parsed.issuedAt && entry.targetAt > receivedMs)) continue;
            const adjustedTempC = entry.tempC !== null
              ? lapseAdjustTempC(entry.tempC, forecastElevM, stationElevM, lapse)
              : null;
            const args = [
              resort.id,
              station.id,
              site.officeCode,
              entry.forecastAreaCode,
              entry.targetDate,
              entry.metric,
              entry.targetAt,
              parsed.issuedAt,
              receivedMs,
              forecastElevM,
              stationElevM,
              entry.tempC,
              adjustedTempC,
              entry.popPct,
              entry.precipPhase,
              entry.weatherCode,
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
        errorDetails.push({ resort: resort.id, officeCode, message: String(error?.message ?? error) });
      }
    }
  }

  return {
    skipped: false,
    resorts: targets.length,
    officeFetches,
    deduplicatedResorts: Math.max(0, targets.length - byOffice.size),
    inserted,
    insertedIssues,
    errors,
    errorDetails,
  };
}

function summarizeDailyMetric(matches) {
  const n = matches.length;
  const mean = fn => (n ? matches.reduce((sum, row) => sum + fn(row), 0) / n : null);
  const adjustedMatches = matches.filter(row => Number.isFinite(row.jmaAdjusted));
  const paired = matches.filter(
    row => Number.isFinite(row.openMeteoModel) && Number.isFinite(row.openMeteoWeather),
  );
  const pMean = fn => (paired.length ? paired.reduce((sum, row) => sum + fn(row), 0) / paired.length : null);
  const pairedAdjusted = paired.filter(row => Number.isFinite(row.jmaAdjusted));
  let adjustedBetter = 0;
  let adjustedWorse = 0;
  let adjustedTied = 0;
  for (const row of pairedAdjusted) {
    const delta = Math.abs(row.jmaAdjusted - row.observed) - Math.abs(row.openMeteoModel - row.observed);
    if (delta < -0.01) adjustedBetter++;
    else if (delta > 0.01) adjustedWorse++;
    else adjustedTied++;
  }
  const pairedJmaLeads = paired.filter(row => Number.isFinite(row.jmaLeadHours));
  const pairedOmLeads = paired.filter(row => Number.isFinite(row.openMeteoLeadHours));
  return {
    matchedDays: n,
    jmaRawMae: mean(row => Math.abs(row.jmaRaw - row.observed)),
    jmaRawBias: mean(row => row.jmaRaw - row.observed),
    jmaAdjustedMae: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + Math.abs(row.jmaAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    jmaAdjustedBias: adjustedMatches.length
      ? adjustedMatches.reduce((sum, row) => sum + (row.jmaAdjusted - row.observed), 0) / adjustedMatches.length
      : null,
    paired: {
      days: paired.length,
      meanJmaLeadHours: pairedJmaLeads.length
        ? pairedJmaLeads.reduce((sum, row) => sum + row.jmaLeadHours, 0) / pairedJmaLeads.length
        : null,
      meanOpenMeteoLeadHours: pairedOmLeads.length
        ? pairedOmLeads.reduce((sum, row) => sum + row.openMeteoLeadHours, 0) / pairedOmLeads.length
        : null,
      jmaRawMae: pMean(row => Math.abs(row.jmaRaw - row.observed)),
      jmaAdjustedMae: pairedAdjusted.length
        ? pairedAdjusted.reduce((sum, row) => sum + Math.abs(row.jmaAdjusted - row.observed), 0) / pairedAdjusted.length
        : null,
      openMeteoModelMae: pMean(row => Math.abs(row.openMeteoModel - row.observed)),
      openMeteoWeatherMae: pMean(row => Math.abs(row.openMeteoWeather - row.observed)),
      adjustedBetter,
      adjustedWorse,
      adjustedTied,
    },
  };
}

export async function jmaWeatherShadowReport(journal, db, now = new Date(), resorts = RESORT_LIST) {
  const nowMs = +new Date(now);
  const todayJst = resortClock('hokkaido', new Date(nowMs)).date;
  const fromDate = shiftDate(todayJst, -7);
  const targets = jpStationResorts(resorts);
  const targetMap = new Map(targets.map(t => [t.resort.id, t]));
  const latestReceivedRow = journal.prepare('SELECT max(received_at) AS last FROM jma_weather_shadow').get();
  const latestReceivedAt = Number.isFinite(latestReceivedRow?.last) ? new Date(latestReceivedRow.last).toISOString() : null;

  const rows = journal.prepare(`SELECT resort, station, office_code, forecast_area_code, target_date, metric,
      target_at, issued_at, received_at, forecast_station_elevation_m, station_elevation_m,
      temp_c, adjusted_temp_c, pop_pct, precip_phase, weather_code
    FROM jma_weather_shadow
    WHERE target_date >= ? AND target_at > issued_at AND target_at > received_at
    ORDER BY resort, target_date, target_at`).all(fromDate);

  const relevantRows = rows.filter(row => targetMap.has(row.resort));
  // A daily min/max target is settled only once its JST calendar date has completed (target_date < todayJst).
  const settledTempRows = relevantRows.filter(
    row => (row.metric === 'daily_min_c' || row.metric === 'daily_max_c') && row.target_date < todayJst,
  );
  const upcomingTempRows = relevantRows.filter(
    row => (row.metric === 'daily_min_c' || row.metric === 'daily_max_c') && row.target_date >= todayJst,
  );

  let feedbackAvailable = !!db;
  const obsByDay = new Map();
  const fcByDay = new Map();

  if (db && settledTempRows.length) {
    const dates = settledTempRows.map(r => r.target_date).sort();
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
      for (const obs of observations) {
        if (!Number.isFinite(obs.value)) continue;
        const k = `${obs.resort}|${obs.station}|${obs.date}`;
        const list = obsByDay.get(k) ?? [];
        list.push(obs);
        obsByDay.set(k, list);
      }
      for (const fc of forecasts) {
        if (!Number.isFinite(fc.value) || !Number.isFinite(fc.weatherValue)) continue;
        const targetUtc = Date.parse(`${fc.date}T00:00:00+09:00`) + fc.hour * HOUR_MS;
        if (!(Date.parse(fc.issuedAt) < targetUtc)) continue;
        const k = `${fc.resort}|${fc.station}|${fc.date}`;
        const list = fcByDay.get(k) ?? [];
        list.push(fc);
        fcByDay.set(k, list);
      }
    } catch {
      feedbackAvailable = false;
    }
  }

  const allMinMatches = [];
  const allMaxMatches = [];

  const resortEntries = targets.map(({ resort, station, site }) => {
    const rAll = relevantRows.filter(r => r.resort === resort.id && r.station === station.id);
    const rSettled = settledTempRows.filter(r => r.resort === resort.id && r.station === station.id);
    const rUpcoming = upcomingTempRows.filter(r => r.resort === resort.id && r.station === station.id);
    const minMatches = [];
    const maxMatches = [];

    if (feedbackAvailable) {
      for (const row of rSettled) {
        if (!Number.isFinite(row.temp_c)) continue;
        const k = `${row.resort}|${row.station}|${row.target_date}`;
        const obsList = obsByDay.get(k);
        if (!obsList?.length) continue;
        const isMin = row.metric === 'daily_min_c';
        // Daily min requires >= 18 full-day hours (overnight lows fall outside ski hours);
        // daily max is JMA's daytime high and scores when >= 7 daytime ski hours (08:00-16:00 JST) are recorded.
        const eligibleObs = isMin
          ? (obsList.length >= JMA_MIN_OBS_HOURS_PER_DAY ? obsList : null)
          : (() => {
            const daytime = obsList.filter(o => o.hour >= 8 && o.hour <= 16);
            return daytime.length >= JMA_MIN_DAYTIME_OBS_HOURS ? obsList : null;
          })();
        if (!eligibleObs) continue;
        const obsValues = eligibleObs.map(o => o.value);
        const observed = isMin ? Math.min(...obsValues) : Math.max(...obsValues);

        const fcList = fcByDay.get(k);
        const hasPairedFc = fcList && fcList.length >= JMA_MIN_OPEN_METEO_HOURS_PER_DAY;
        const openMeteoModel = hasPairedFc
          ? (isMin ? Math.min(...fcList.map(f => f.value)) : Math.max(...fcList.map(f => f.value)))
          : null;
        const openMeteoWeather = hasPairedFc
          ? (isMin ? Math.min(...fcList.map(f => f.weatherValue)) : Math.max(...fcList.map(f => f.weatherValue)))
          : null;

        const omIssuedMs = hasPairedFc
          ? Math.min(...fcList.map(f => Date.parse(f.issuedAt)).filter(Number.isFinite))
          : NaN;
        const match = {
          resort: resort.id,
          station: station.id,
          date: row.target_date,
          observed,
          jmaRaw: row.temp_c,
          jmaAdjusted: Number.isFinite(row.adjusted_temp_c) ? row.adjusted_temp_c : null,
          jmaLeadHours: (row.target_at - row.issued_at) / HOUR_MS,
          openMeteoLeadHours: Number.isFinite(omIssuedMs) ? (row.target_at - omIssuedMs) / HOUR_MS : null,
          openMeteoModel,
          openMeteoWeather,
        };
        if (isMin) {
          minMatches.push(match);
          allMinMatches.push(match);
        } else {
          maxMatches.push(match);
          allMaxMatches.push(match);
        }
      }
    }

    const coverage = {
      dailyMinTargets: rAll.filter(r => r.metric === 'daily_min_c').length,
      dailyMaxTargets: rAll.filter(r => r.metric === 'daily_max_c').length,
      pop6hTargets: rAll.filter(r => r.metric === 'pop_6h').length,
      weatherCodeTargets: rAll.filter(r => r.metric === 'weather_code').length,
    };

    return {
      resort: resort.id,
      name: resort.name,
      station: station.id,
      stationElevationM: Number.isFinite(station.elevationM) ? Math.round(station.elevationM) : null,
      officeCode: site.officeCode,
      tempAreaCode: site.tempAreaCode,
      tempAreaName: site.tempAreaName,
      forecastStationElevationM: site.forecastStationElevationM,
      settledTempTargets: rSettled.length,
      upcomingTempTargets: rUpcoming.length,
      coverage,
      dailyMin: summarizeDailyMetric(minMatches),
      dailyMax: summarizeDailyMetric(maxMatches),
    };
  });

  const eqMinMatches = [];
  const eqMaxMatches = [];
  if (feedbackAvailable) {
    let issueRows = [];
    try {
      issueRows = journal.prepare(`SELECT resort, station, target_date, metric, target_at, issued_at, received_at,
          temp_c, adjusted_temp_c
        FROM jma_weather_shadow_issues
        WHERE target_date >= ? AND target_date < ? AND metric IN ('daily_min_c','daily_max_c')
          AND target_at > issued_at AND target_at > received_at`).all(fromDate, todayJst);
    } catch {
      issueRows = [];
    }
    const issuesByKey = new Map();
    for (const row of issueRows) {
      if (!targetMap.has(row.resort) || !Number.isFinite(row.temp_c)) continue;
      const k = `${row.resort}|${row.station}|${row.target_date}|${row.metric}`;
      const list = issuesByKey.get(k) ?? [];
      list.push(row);
      issuesByKey.set(k, list);
    }
    for (const list of issuesByKey.values()) {
      const first = list[0];
      const dayKey = `${first.resort}|${first.station}|${first.target_date}`;
      const obsList = obsByDay.get(dayKey);
      const fcList = fcByDay.get(dayKey);
      if (!obsList?.length || !fcList || fcList.length < JMA_MIN_OPEN_METEO_HOURS_PER_DAY) continue;
      const isMin = first.metric === 'daily_min_c';
      const eligibleObs = isMin
        ? (obsList.length >= JMA_MIN_OBS_HOURS_PER_DAY ? obsList : null)
        : (obsList.filter(o => o.hour >= 8 && o.hour <= 16).length >= JMA_MIN_DAYTIME_OBS_HOURS ? obsList : null);
      if (!eligibleObs) continue;
      const obsValues = eligibleObs.map(o => o.value);
      const observed = isMin ? Math.min(...obsValues) : Math.max(...obsValues);
      const omIssuedMs = Math.min(...fcList.map(f => Date.parse(f.issuedAt)).filter(Number.isFinite));
      if (!Number.isFinite(omIssuedMs)) continue;
      let best = null;
      let bestDiff = Infinity;
      for (const candidate of list) {
        const diff = Math.abs(candidate.issued_at - omIssuedMs);
        if (diff < bestDiff) { bestDiff = diff; best = candidate; }
      }
      if (!best) continue;
      const match = {
        resort: first.resort,
        station: first.station,
        date: first.target_date,
        observed,
        jmaRaw: best.temp_c,
        jmaAdjusted: Number.isFinite(best.adjusted_temp_c) ? best.adjusted_temp_c : null,
        jmaLeadHours: (best.target_at - best.issued_at) / HOUR_MS,
        openMeteoLeadHours: (best.target_at - omIssuedMs) / HOUR_MS,
        openMeteoModel: isMin ? Math.min(...fcList.map(f => f.value)) : Math.max(...fcList.map(f => f.value)),
        openMeteoWeather: isMin ? Math.min(...fcList.map(f => f.weatherValue)) : Math.max(...fcList.map(f => f.weatherValue)),
      };
      if (isMin) eqMinMatches.push(match);
      else eqMaxMatches.push(match);
    }
  }

  const summary = {
    jpStationResorts: targets.length,
    latestReceivedAt,
    settledTempTargets: settledTempRows.length,
    upcomingTempTargets: upcomingTempRows.length,
    minObsHoursPerDay: JMA_MIN_OBS_HOURS_PER_DAY,
    minDaytimeObsHours: JMA_MIN_DAYTIME_OBS_HOURS,
    openMeteoPairingNote: 'Open-Meteo station_forecasts and JMA station_observations cover ski hours 08:00-16:00 JST; dailyMax scores when >=7 daytime hours exist while dailyMin requires >=18 full-day hours.',
    coverage: {
      dailyMinTargets: relevantRows.filter(r => r.metric === 'daily_min_c').length,
      dailyMaxTargets: relevantRows.filter(r => r.metric === 'daily_max_c').length,
      pop6hTargets: relevantRows.filter(r => r.metric === 'pop_6h').length,
      weatherCodeTargets: relevantRows.filter(r => r.metric === 'weather_code').length,
    },
    dailyMin: summarizeDailyMetric(allMinMatches),
    dailyMax: summarizeDailyMetric(allMaxMatches),
    equalLead: {
      dailyMin: summarizeDailyMetric(eqMinMatches).paired,
      dailyMax: summarizeDailyMetric(eqMaxMatches).paired,
    },
  };

  return {
    provider: 'JMA',
    status: feedbackAvailable ? 'available' : 'feedback-unavailable',
    windowStartDate: fromDate,
    windowEndDate: todayJst,
    summary,
    resorts: resortEntries,
  };
}

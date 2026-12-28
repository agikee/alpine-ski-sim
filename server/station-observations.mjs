import { stationHourMs } from '../src/sim/stationClock.ts';
import { configuredDepthStation, MAX_OPENING_STATION_AGE_MS, openingStationCutoff, parseSnotelPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { queryFeedback, writeFeedbackBatches } from './feedback-store.mjs';

export const SNOTEL_BATCH_SIZE = 5;
export const SNOTEL_PACING_DELAY_MS = 200;
export const AWDB_HEADERS = Object.freeze({
  'User-Agent': 'snow-on-the-slopes/1.0 (https://snow-on-the-slopes.vercel.app)',
  Accept: 'application/json',
});
const SNOTEL_SERVER_TIMEOUT_MS = 15_000;
const SNOTEL_RETRY_BASE_MS = 400;

export function validationStation(resort) {
  if (resort.snotelTriplet) {
    const utcOffsetHours = resort.snotelUtcOffsetHours ?? imported[resort.id]?.station?.utcOffsetHours;
    return { provider: 'SNOTEL', id: resort.snotelTriplet, name: resort.snotelName,
      elevationM: resort.snotelElevationM, depth: true, temperature: true,
      ...(utcOffsetHours !== undefined ? { utcOffsetHours } : {}) };
  }
  return imported[resort.id]?.station;
}

export function nrcsStationObservations(response, station) {
  const elements = response.find((record) => record.stationTriplet === station.id)?.data ?? [];
  const byTime = new Map();
  for (const { stationElement, values } of elements) {
    if (stationElement.ordinal !== 1 || stationElement.durationName !== 'HOURLY') continue;
    const { elementCode, storedUnitCode } = stationElement;
    const isDepth = elementCode === 'SNWD';
    if (!(isDepth && storedUnitCode === 'in') && !(elementCode === 'TOBS' && storedUnitCode === 'degF')) {
      throw new Error(`Unexpected NRCS element or units for ${elementCode}`);
    }
    for (const row of values) {
      if (!Number.isFinite(row.value) || (isDepth ? row.value < 0 || row.value * 2.54 >= 1500 : row.value < -100 || row.value > 130) ||
        ['M', 'S'].includes(row.qcFlag)) continue;
      const at = stationHourMs(row.date, station.utcOffsetHours);
      if (!Number.isFinite(at)) continue;
      const utc = new Date(at).toISOString();
      const valuesAtTime = byTime.get(utc) ?? {};
      if (isDepth) {
        valuesAtTime.depthCm = row.value * 2.54;
        valuesAtTime.depthFlag = row.qcFlag;
      } else {
        valuesAtTime.tempC = (row.value - 32) * 5 / 9;
        valuesAtTime.tempFlag = row.qcFlag;
      }
      byTime.set(utc, valuesAtTime);
    }
  }
  return byTime;
}

function usableSample(station, at, metric, value) {
  if (!Number.isSafeInteger(at) || at % 3600000 !== 0 || !Number.isFinite(value)) return false;
  return metric === 'depthCm' ? station.depth && value >= 0 && value < 1500 :
    metric === 'tempC' && station.temperature && value >= -75 && value <= 55;
}

export function parseStationData(station, raw) {
  const samples = [];
  function add(at, metric, value) {
    if (usableSample(station, at, metric, value)) samples.push({ at, metric, value });
  }
  if (station.provider === 'SNOTEL') {
    const readings = nrcsStationObservations(raw, { id: station.id, utcOffsetHours: station.utcOffsetHours ?? -8 });
    for (const [utc, row] of readings) {
      const at = Date.parse(utc);
      add(at, 'depthCm', row.depthCm);
      add(at, 'tempC', row.tempC);
    }
  } else if (station.provider === 'CDEC') {
    const durCode = station.durCode ?? 'H';
    const sweCmByHour = new Map();
    const depthFaultHours = [];
    for (const row of raw) {
      if (row.stationId !== station.id || row.durCode !== durCode || !Number.isFinite(row.value)) continue;
      const at = stationHourMs(row.obsDate, -8);
      if (!Number.isFinite(at)) continue;
      if (row.SENSOR_NUM === 3 && row.units === 'INCHES' && !row.dataFlag?.trim() && row.value >= 0) {
        sweCmByHour.set(at, row.value * 2.54);
      } else if (row.SENSOR_NUM === 18 && row.units === 'INCHES' && row.value <= -10 && row.value > -9000) {
        // CDEC ultrasonic depth faults (e.g. MHP emitting -184 in / flag 'N') exclude -9999 missing sentinels.
        depthFaultHours.push(at);
      }
    }
    for (const row of raw) {
      if (row.stationId !== station.id || row.durCode !== durCode || !Number.isFinite(row.value) || row.dataFlag?.trim()) continue;
      const at = stationHourMs(row.obsDate, -8);
      if (row.SENSOR_NUM === 18 && row.units === 'INCHES') {
        const depthCm = row.value * 2.54;
        const sweCm = sweCmByHour.get(at);
        // Reject physically impossible ultrasonic depth shallower than concurrent snow-pillow SWE (>= 1 in),
        // or spurious near-zero spikes (<= 2 in) adjacent to severe negative ultrasonic sensor faults (+/- 6 h).
        if (Number.isFinite(sweCm) && sweCm >= 2.54 && depthCm < sweCm) continue;
        if (depthCm <= 5.08 && depthFaultHours.some(ft => Math.abs(ft - at) <= 6 * 3_600_000)) continue;
        add(at, 'depthCm', depthCm);
      }
      if (row.SENSOR_NUM === 4 && row.units === 'DEG F') add(at, 'tempC', (row.value - 32) * 5 / 9);
    }
  } else if (station.provider === 'BC Snow Survey') {
    // SnowAll files have station-specific columns (Mount Strachan supplies only depth).
    const [header, ...lines] = raw.trim().split(/\r?\n/);
    const keys = header.split(',');
    for (const line of lines) {
      const fields = line.split(',');
      const field = key => fields[keys.indexOf(key)];
      if (field('Location ID') !== station.id || Number(field('Elevation')) !== station.elevationM) continue;
      const stamp = field('DateTime');
      if (!/^\d{4}-\d\d-\d\dT\d\d:00:00(?:Z|[+-]\d\d:\d\d)$/.test(stamp) ||
          !Number.isFinite(stationHourMs(stamp.slice(0,16), 0))) continue;
      for (const [key, metric, unit] of [['SD', 'depthCm', 'cm'], ['TA', 'tempC', 'degC']]) {
        if (field('Unit_' + key) !== unit || !field(key)?.trim() ||
            !['Good', 'Undefined', 'Unspecified'].includes(field('Grade_' + key))) continue;
        add(Date.parse(stamp), metric, Number(field(key)));
      }
    }
  } else if (station.provider === 'JMA') {
    for (const [time, row] of Object.entries(raw)) {
      if (!/^\d{10}0000$/.test(time) || !row || String(row.prefNumber) + String(row.observationNumber).padStart(3, '0') !== station.id) continue;
      const at = stationHourMs(time.slice(0, 4) + '-' + time.slice(4, 6) + '-' + time.slice(6, 8) + 'T' + time.slice(8, 10) + ':00', 9);
      if (row.temp?.[1] === 0) add(at, 'tempC', row.temp[0]);
      if (row.snow?.[1] === 0) add(at, 'depthCm', row.snow[0]);
    }
  }
  return samples;
}

export function regionalSnowStationUrl(station, start, end) {
  if (station.provider === 'SNOTEL') {
    const query = new URLSearchParams({ stationTriplets: station.id, elements: 'SNWD,TOBS', duration: 'HOURLY',
      beginDate: start, endDate: end, periodRef: 'END', returnFlags: 'true', returnSuspectData: 'false' });
    return 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?' + query;
  }
  if (station.provider === 'CDEC') {
    const query = new URLSearchParams({ Stations: station.id, SensorNums: '3,4,18', dur_code: station.durCode ?? 'H', Start: start, End: end });
    return 'https://cdec.water.ca.gov/dynamicapp/req/JSONDataServlet?' + query;
  }
  if (station.provider === 'BC Snow Survey') return 'https://www.env.gov.bc.ca/wsd/data_searches/snow/asws/data/SnowAll/' + station.id + '.csv';
}

function shiftDateIso(dateIso, daysDelta) {
  const [y, m, d] = dateIso.split('-').map(v => Number.parseInt(v, 10));
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + daysDelta)).toISOString().slice(0, 10);
}

function waitMs(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

async function fetchAwdbJson(
  url,
  request = fetch,
  { timeoutMs = SNOTEL_SERVER_TIMEOUT_MS, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) await waitMs(retryDelayMs * (2 ** (attempt - 1)));
    try {
      const response = await request(url, { headers: AWDB_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) return await response.json();
      lastError = new Error('HTTP ' + response.status);
      // Retry transient server/rate-limit errors plus USDA AWDB WAF/gateway 403/404 hiccups (at most once).
      const retryableGateway = response.status === 403 || response.status === 404;
      const retryable = response.status >= 500 || response.status === 429 || response.status === 408 ||
        (retryableGateway && attempt === 0);
      if (!retryable) break;
      if (retryableGateway && attempt < retries && retryDelayMs > 0) await waitMs(retryDelayMs);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function snotelBatchUrl(triplets, elements, start, end) {
  const query = new URLSearchParams({
    stationTriplets: triplets.join(','),
    elements,
    duration: 'HOURLY',
    beginDate: start,
    endDate: end,
    periodRef: 'END',
    returnFlags: 'true',
    returnSuspectData: 'false',
  });
  return 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?' + query;
}

async function fetchAwdbTripletChunks(
  uniqueTriplets,
  elements,
  beginDate,
  endDate,
  request,
  { timeoutMs = SNOTEL_SERVER_TIMEOUT_MS, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS, pacingDelayMs } = {},
) {
  const paceMs = pacingDelayMs ?? (retryDelayMs > 0 ? SNOTEL_PACING_DELAY_MS : 0);
  const payloadByTriplet = new Map();
  const errorByTriplet = new Map();
  const combined = [];
  for (let i = 0; i < uniqueTriplets.length; i += SNOTEL_BATCH_SIZE) {
    if (i > 0 && paceMs > 0) await waitMs(paceMs);
    const chunk = uniqueTriplets.slice(i, i + SNOTEL_BATCH_SIZE);
    try {
      const raw = await fetchAwdbJson(
        snotelBatchUrl(chunk, elements, beginDate, endDate),
        request,
        { timeoutMs, retries, retryDelayMs },
      );
      const rows = Array.isArray(raw) ? raw : [];
      combined.push(...rows);
      for (const triplet of chunk) payloadByTriplet.set(triplet, rows);
    } catch (batchError) {
      if (chunk.length === 1) {
        errorByTriplet.set(chunk[0], batchError);
        continue;
      }
      // Back off before single-triplet fallback so transient WAF/gateway hiccups can clear.
      if (retryDelayMs > 0 && /HTTP (403|404|429|5\d\d)/.test(batchError?.message ?? '')) {
        await waitMs(retryDelayMs * 2);
      }
      for (let j = 0; j < chunk.length; j++) {
        if (j > 0 && paceMs > 0) await waitMs(paceMs);
        const triplet = chunk[j];
        try {
          const single = await fetchAwdbJson(
            snotelBatchUrl([triplet], elements, beginDate, endDate),
            request,
            { timeoutMs, retries: 1, retryDelayMs },
          );
          const rows = Array.isArray(single) ? single : [];
          combined.push(...rows);
          payloadByTriplet.set(triplet, rows);
        } catch (error) {
          errorByTriplet.set(triplet, error);
        }
      }
    }
  }
  return { combined, payloadByTriplet, errorByTriplet };
}

// Fetch opening SNOTEL depth/SWE readings for a batch of resorts in one deduplicated AWDB call
// per chunk instead of fanning out concurrent 3.2s browser-timeout requests.
export async function fetchSnotelBatchReadings(
  resorts,
  blocksByResortId,
  request = fetch,
  nowMs = Date.now(),
  { timeoutMs = SNOTEL_SERVER_TIMEOUT_MS, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS, pacingDelayMs } = {},
) {
  const entries = [];
  for (const resort of resorts) {
    if (!resort?.snotelTriplet) continue;
    const block = blocksByResortId.get(resort.id);
    const times = block?.hourly?.time;
    const time = block?.current?.time ?? times?.[Math.min(24, (times?.length ?? 1) - 1)];
    if (!block || !time) continue;
    const cutoff = Math.min(nowMs, openingStationCutoff(block, resort, time));
    if (!Number.isFinite(cutoff)) continue;
    entries.push({ resort, anchorDate: time.slice(0, 10), cutoff });
  }
  const readings = new Map();
  if (!entries.length) return readings;

  const uniqueTriplets = [...new Set(entries.map(e => e.resort.snotelTriplet))];
  let minDate = entries[0].anchorDate;
  let maxDate = entries[0].anchorDate;
  for (const e of entries) {
    if (e.anchorDate < minDate) minDate = e.anchorDate;
    if (e.anchorDate > maxDate) maxDate = e.anchorDate;
  }
  const beginDate = shiftDateIso(minDate, -2);
  const endDate = shiftDateIso(maxDate, 1);

  const { combined } = await fetchAwdbTripletChunks(
    uniqueTriplets,
    'SNWD,WTEQ',
    beginDate,
    endDate,
    request,
    { timeoutMs, retries, retryDelayMs, pacingDelayMs },
  );
  for (const { resort, cutoff } of entries) {
    const parsed = parseSnotelPayload(resort, combined, cutoff);
    if (parsed) readings.set(resort.id, parsed);
  }
  return readings;
}

export function openingDepthStation(resort) {
  const configured = configuredDepthStation(resort);
  if (configured?.provider === 'JMA') return { ...configured, depth: true };
  const station = validationStation(resort);
  if (station) return station;
  return configured ? { ...configured, depth: true } : undefined;
}

// Strictly causal fallback when live station fetches time out: read the latest depth observation
// already received into the local journal before both nowMs and the resort's pre-opening cutoff,
// within the same 12-hour freshness and elevation-span guards as live fetches.
export function cachedOpeningDepthReading(journal, resort, block, nowMs = Date.now()) {
  if (!journal || !resort || !block) return null;
  const station = openingDepthStation(resort);
  if (!station?.depth) return null;
  if (!(station.elevationM >= resort.baseElevationM && station.elevationM <= resort.summitElevationM)) return null;
  const times = block.hourly?.time;
  const time = block.current?.time ?? times?.[Math.min(24, (times?.length ?? 1) - 1)];
  if (!time) return null;
  const cutoff = Math.min(nowMs, openingStationCutoff(block, resort, time));
  if (!Number.isFinite(cutoff)) return null;
  const row = journal.prepare(`SELECT observed, received, depth FROM depth_inputs
    WHERE resort=? AND station=? AND observed<=? AND observed>=? AND received>=observed AND received<=?
      AND depth>=0 AND depth<1500
    ORDER BY observed DESC LIMIT 1`).get(
    resort.id,
    station.id,
    cutoff,
    cutoff - MAX_OPENING_STATION_AGE_MS,
    nowMs,
  );
  if (!row || !Number.isFinite(row.depth) || !Number.isFinite(row.observed)) return null;
  const observedAt = new Date(row.observed).toISOString();
  return {
    triplet: station.id,
    stationName: station.name,
    snowDepthCm: row.depth,
    observedDate: observedAt.slice(0, 10),
    observedAt,
  };
}

function fetchRegionalPayload(
  url,
  provider,
  request = fetch,
  { timeoutMs = 12_000, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS, cache } = {},
) {
  const key = `${provider}\0${url}`;
  if (cache?.has(key)) return cache.get(key);
  const promise = (async () => {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await request(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (response.status === 404 && provider === 'JMA') return { skipped: true, raw: null };
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const raw = provider === 'BC Snow Survey' ? await response.text() : await response.json();
        return { skipped: false, raw };
      } catch (error) {
        lastError = error;
        if (attempt < retries && retryDelayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, retryDelayMs * (attempt + 1)));
        }
      }
    }
    throw lastError;
  })();
  cache?.set(key, promise);
  return promise;
}

// Fetch a fresh pre-opening depth reading for configured non-SNOTEL gauges (BC Snow Survey, CDEC, JMA).
// Enforces the exact same pre-opening cutoff, elevation bounds, and 12h freshness guard as SNOTEL.
export async function fetchRegionalDepthReading(
  resort,
  block,
  request = fetch,
  nowMs = Date.now(),
  { cache, timeoutMs = 8000, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS } = {},
) {
  const station = openingDepthStation(resort);
  if (!station?.depth || station.provider === 'SNOTEL') return null;
  if (!(station.elevationM >= resort.baseElevationM && station.elevationM <= resort.summitElevationM)) return null;
  const times = block?.hourly?.time;
  const time = block?.current?.time ?? times?.[Math.min(24, (times?.length ?? 1) - 1)];
  if (!block || !time) return null;
  const cutoff = Math.min(nowMs, openingStationCutoff(block, resort, time));
  if (!Number.isFinite(cutoff)) return null;
  if (station.provider === 'JMA') {
    const blocks = [];
    const seen = new Set();
    for (let ago = 0; ago <= 12; ago += 3) {
      const jst = new Date(cutoff + (9 - ago) * 3_600_000);
      const h = jst.getUTCHours();
      const b = jst.toISOString().slice(0, 10).replaceAll('-', '') + '_' + String(h - h % 3).padStart(2, '0');
      if (!seen.has(b)) { seen.add(b); blocks.push(b); }
    }
    let latest = null;
    for (const blk of blocks) {
      const url = 'https://www.jma.go.jp/bosai/amedas/data/point/' + station.id + '/' + blk + '.json';
      try {
        const { skipped, raw } = await fetchRegionalPayload(url, 'JMA', request, {
          cache, timeoutMs, retries, retryDelayMs,
        });
        if (skipped || !raw) continue;
        const samples = parseStationData(station, raw)
          .filter(s => s.metric === 'depthCm' && s.at <= cutoff && cutoff - s.at <= MAX_OPENING_STATION_AGE_MS)
          .sort((a, b) => b.at - a.at);
        if (samples[0] && (!latest || samples[0].at > latest.at)) {
          latest = samples[0];
          break;
        }
      } catch {
        // Try earlier 3-hour JST block within the 12h freshness window.
      }
    }
    if (!latest) return null;
    const observedAt = new Date(latest.at).toISOString();
    return {
      triplet: station.id,
      stationName: station.name,
      snowDepthCm: latest.value,
      observedDate: observedAt.slice(0, 10),
      observedAt,
    };
  }
  const anchorDate = time.slice(0, 10);
  const url = regionalSnowStationUrl(station, shiftDateIso(anchorDate, -2), shiftDateIso(anchorDate, 1));
  if (!url) return null;
  try {
    const { skipped, raw } = await fetchRegionalPayload(url, station.provider, request, {
      cache,
      timeoutMs,
      retries,
      retryDelayMs,
    });
    if (skipped) return null;
    const samples = parseStationData(station, raw)
      .filter(s => s.metric === 'depthCm' && s.at <= cutoff && cutoff - s.at <= MAX_OPENING_STATION_AGE_MS)
      .sort((a, b) => b.at - a.at);
    const latest = samples[0];
    if (!latest) return null;
    const observedAt = new Date(latest.at).toISOString();
    return {
      triplet: station.id,
      stationName: station.name,
      snowDepthCm: latest.value,
      observedDate: observedAt.slice(0, 10),
      observedAt,
    };
  } catch {
    return null;
  }
}

async function stationUrls(db, resort, station, now) {
  const day = delta => new Date(+now + delta * 86400000).toISOString().slice(0, 10);
  const snowUrl = regionalSnowStationUrl(station, day(-2), day(1));
  if (snowUrl) return [snowUrl];
  const blocks = new Set();
  // JMA publishes 3-hour files in Japan Standard Time. Retry gaps in the last two ski days.
  const saved = await queryFeedback(db, `SELECT observedAt AS "observedAt" FROM station_observations
    WHERE resort=? AND station=? AND metric='tempC' AND date>=?`, resort.id, station.id, day(-2));
  const known = new Set(saved.map(row => Date.parse(row.observedAt)));
  for (let ago = 0; ago < 48; ago++) {
    const hourUtc = (Math.floor(+now / 3600000) - ago) * 3600000;
    if (ago >= 3 && known.has(hourUtc)) continue;
    const jst = new Date(+now + (9 - ago) * 3600000);
    const h = jst.getUTCHours();
    if (h < 8 || h > 16) continue;
    const block = String(h - h % 3).padStart(2, '0');
    blocks.add(jst.toISOString().slice(0, 10).replaceAll('-', '') + '_' + block);
  }
  return [...blocks].map(block => 'https://www.jma.go.jp/bosai/amedas/data/point/' + station.id + '/' + block + '.json');
}

export async function storeStationSamples(db, resort, station, samples, now) {
  const rows = [];
  const keys = new Set();
  for (const sample of samples) {
    if (!(sample.at <= +now) || !usableSample(station, sample.at, sample.metric, sample.value)) continue;
    const instant = new Date(sample.at);
    const { date, hour } = resortClock(resort.regionId, instant);
    if (hour < 8 || hour > 16) continue;
    keys.add(`${date}|${hour}|${sample.metric}`);
    rows.push([resort.id, station.id, date, hour, sample.metric, instant.toISOString(), sample.value]);
  }
  if (!rows.length) return 0;
  // Postgres cannot update a key twice in one statement. Replay repeated readings in source order.
  const [changed] = await writeFeedbackBatches(db, [{ table: 'station_observations', rows, singleRow: keys.size !== rows.length,
    conflict: `ON CONFLICT (resort, station, date, hour, metric) DO UPDATE SET value=excluded.value
      WHERE station_observations.value != excluded.value AND station_observations.observedAt=excluded.observedAt`,
  }]);
  return changed;
}

export async function collectStationObservations(
  db,
  now = new Date(),
  request = fetch,
  onPoll,
  onSamples,
  { timeoutMs = SNOTEL_SERVER_TIMEOUT_MS, retries = 1, retryDelayMs = SNOTEL_RETRY_BASE_MS, pacingDelayMs } = {},
) {
  const snotelEntries = [];
  const otherEntries = [];
  for (const resort of RESORT_LIST) {
    const station = validationStation(resort);
    if (!station) continue;
    if (station.provider === 'SNOTEL') snotelEntries.push({ resort, station });
    else otherEntries.push({ resort, station });
  }

  let totalSaved = 0;
  const failures = [];
  const day = delta => new Date(+now + delta * 86400000).toISOString().slice(0, 10);
  const start = day(-2);
  const end = day(1);

  // Batch unique SNOTEL triplets sequentially in small chunks (5 triplets/call) with polite pacing
  // and backoff so USDA AWDB does not 403/404/504 under a parallel burst or oversized query.
  const snotelByTriplet = new Map();
  for (const entry of snotelEntries) {
    const list = snotelByTriplet.get(entry.station.id) ?? [];
    list.push(entry);
    snotelByTriplet.set(entry.station.id, list);
  }
  const uniqueTriplets = [...snotelByTriplet.keys()];
  const { payloadByTriplet, errorByTriplet } = await fetchAwdbTripletChunks(
    uniqueTriplets,
    'SNWD,TOBS',
    start,
    end,
    request,
    { timeoutMs, retries, retryDelayMs, pacingDelayMs },
  );
  for (const { resort, station } of snotelEntries) {
    const fetchErr = errorByTriplet.get(station.id);
    if (fetchErr) {
      const err = new Error(resort.id + ': ' + fetchErr.message);
      onPoll?.(resort, err);
      failures.push(err);
      continue;
    }
    try {
      const samples = parseStationData(station, payloadByTriplet.get(station.id) ?? []);
      totalSaved += await storeStationSamples(db, resort, station, samples, now);
      onSamples?.(resort, station, samples, new Date());
      onPoll?.(resort, undefined);
    } catch (error) {
      const err = new Error(resort.id + ': ' + error.message);
      onPoll?.(resort, err);
      failures.push(err);
    }
  }

  const regionalUrlCache = new Map();
  const otherResults = await Promise.allSettled(otherEntries.map(async ({ resort, station }) => {
    let saved = 0;
    const urlFailures = [];
    for (const url of await stationUrls(db, resort, station, now)) {
      try {
        const { skipped, raw } = await fetchRegionalPayload(url, station.provider, request, {
          cache: regionalUrlCache,
          timeoutMs: 12_000,
          retries: 1,
          retryDelayMs,
        });
        if (skipped) continue;
        const samples = parseStationData(station, raw);
        saved += await storeStationSamples(db, resort, station, samples, now);
        onSamples?.(resort, station, samples, new Date());
      } catch (error) { urlFailures.push(error.message); }
    }
    if (urlFailures.length) throw new Error(resort.id + ': ' + [...new Set(urlFailures)].join(', '));
    return saved;
  }));
  otherResults.forEach((result, i) => {
    const { resort } = otherEntries[i];
    if (result.status === 'rejected') {
      onPoll?.(resort, result.reason);
      failures.push(result.reason);
    } else {
      onPoll?.(resort, undefined);
      totalSaved += result.value;
    }
  });
  if (failures.length) throw new Error('Station observations: ' + failures.map(e => e.message).join('; '));
  return totalSaved;
}

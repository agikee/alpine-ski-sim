import { bcArchive, bcStationHistory, historicalDepthStation, regionalHistory } from './regional-depth-archive.mjs';
import { nrcsStationObservations, validationStation } from '../server/station-observations.mjs';
import { REGION_TIME_ZONES } from '../src/sim/trailReports.ts';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { DEFAULT_RESORT_ID, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

const DEFAULT_DATASET = new URL('../tests/fixtures/heavenlyConditionsValidation.json.gz', import.meta.url);
const AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
// Keep the newest completed winter separate before comparing model changes.
const SEASON_END_YEARS = [2022, 2023, 2024, 2025, 2026];
const WEATHER_FIELDS = [
  'temperature_2m', 'relative_humidity_2m', 'rain', 'snowfall', 'snow_depth',
  'cloud_cover', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m', 'shortwave_radiation',
];

function shiftDate(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function fetchJson(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
      if (response.status === 429 && attempt < 2) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        const seconds = retryAfter > 0 && Number.isFinite(retryAfter) ? retryAfter : 60;
        console.warn(`Archive request rate limited. Retrying in ${seconds}s.`);
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
      return await response.json();
    } catch (error) {
      if (attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
}

function makeStation(raw, resort) {
  if (raw?.stationTriplet !== resort.snotelTriplet || !Number.isFinite(raw.elevation) ||
    !Number.isFinite(raw.dataTimeZone) || !Number.isFinite(raw.latitude) || !Number.isFinite(raw.longitude)) {
    throw new Error('Unexpected NRCS station metadata');
  }
  return {
    id: raw.stationTriplet, name: raw.name, lat: raw.latitude, lon: raw.longitude,
    elevationM: raw.elevation * 0.3048, utcOffsetHours: raw.dataTimeZone,
    source: `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${raw.stationId}`,
  };
}

function replayWeather(block, indices, times, openIndex) {
  const hourly = { time: times };
  for (const field of WEATHER_FIELDS) {
    hourly[field] = indices.map((index) => block.hourly[field]?.[index] ?? null);
    if (['temperature_2m', 'snow_depth', 'snowfall'].includes(field) &&
      !hourly[field].every(Number.isFinite)) {
      throw new Error(`Missing archive ${field} for ${times[24]}`);
    }
  }
  const current = { time: times[24] };
  for (const field of WEATHER_FIELDS) current[field] = block.hourly[field]?.[openIndex] ?? undefined;
  return { elevation: block.elevation, current, hourly };
}

async function collectDays(resort, days, split, station, localClock, season = null, bcReadings) {
  const first = days[0];
  const last = days.at(-1);
  const regional = station?.provider && station.provider !== 'SNOTEL';
  let observationsUrl = station && !regional
    ? `${AWDB}/data?stationTriplets=${encodeURIComponent(station.id)}&elements=SNWD,TOBS&duration=HOURLY&beginDate=${first}&endDate=${shiftDate(last, 1)}&periodRef=END&returnFlags=true&returnSuspectData=false`
    : null;
  const points = [
    { lat: resort.latitudeDeg, lon: resort.longitudeDeg, elevationM: resort.baseElevationM },
    { lat: resort.latitudeDeg, lon: resort.longitudeDeg, elevationM: resort.summitElevationM },
    ...(station && Number.isFinite(station.lat) && Number.isFinite(station.lon) ? [station] : []),
  ];
  const params = new URLSearchParams({
    latitude: points.map(point => point.lat).join(','),
    longitude: points.map(point => point.lon).join(','),
    elevation: points.map(point => point.elevationM).join(','),
    start_date: shiftDate(first, resort.utcOffsetHours > 0 ? -2 : -1), end_date: shiftDate(last, 1),
    timezone: 'GMT', hourly: WEATHER_FIELDS.join(','),
  });
  const weatherUrl = `${ARCHIVE}?${params}`;
  const [stationData, blocks] = await Promise.all([observationsUrl && fetchJson(observationsUrl), fetchJson(weatherUrl)]);
  if (!Array.isArray(blocks) || blocks.length !== points.length) throw new Error('Unmatched archive points');
  let observations = new Map();
  if (regional) {
    const history = await regionalHistory(station, first, shiftDate(last, 1), fetchJson, bcReadings);
    observations = history.observations;
    observationsUrl = history.url;
  } else if (station) observations = nrcsStationObservations(stationData, station);
  const utcTimes = blocks[0].hourly.time.map((time) => new Date(time + 'Z').toISOString());
  if (blocks.some((block) => block.hourly.time.length !== utcTimes.length ||
    block.hourly.time.some((time, index) => time !== blocks[0].hourly.time[index]))) {
    throw new Error('Archive locations have mismatched timestamps');
  }
  const localTimes = utcTimes.map((time) => localClock.format(new Date(time)).replace(' ', 'T'));
  return days.map((date) => {
    const open = localTimes.indexOf(`${date}T08:00`);
    const close = localTimes.indexOf(`${date}T16:00`);
    if (open < 24 || close - open !== 8) throw new Error(`Incomplete archive for ${date}`);
    const indices = Array.from({ length: 33 }, (_, index) => open - 24 + index);
    const times = indices.map((index) => localTimes[index]);
    return {
      date, split, season, inputSource: weatherUrl, observationSource: observationsUrl,
      archivePair: blocks.slice(0, 2).map((block) => replayWeather(block, indices, times, open)),
      // Allow an hour for reporting before opening. Later station values are verification data.
      openingInput: station ? {
        utc: utcTimes[open - 1], local: localTimes[open - 1],
        ...observations.get(utcTimes[open - 1]),
      } : null,
      observations: indices.slice(24).map((index) => ({
        utc: utcTimes[index], local: localTimes[index],
        ...observations.get(utcTimes[index]),
        archiveTempC: blocks[2]?.hourly.temperature_2m?.[index] ?? null,
      })),
    };
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { output: { type: 'string' }, resort: { type: 'string', default: DEFAULT_RESORT_ID },
      'trail-only': { type: 'boolean' } }, allowPositionals: true,
  });
  const resort = RESORT_LIST.find((entry) => entry.id === values.resort);
  if (!resort) throw new Error(`Unknown resort ${values.resort}`);
  const configured = historicalDepthStation(resort, validationStation(resort));
  if (!values['trail-only'] && !resort.snotelTriplet && !(configured?.depth && ['CDEC','BC Snow Survey','JMA'].includes(configured.provider)))
    throw new Error('No historical depth adapter for ' + resort.name);
  if (resort.id !== DEFAULT_RESORT_ID && !values.output) throw new Error('Specify --output for another resort');
  const days = [...new Set(positionals)].sort();
  for (const day of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || shiftDate(day, 0) !== day) throw new Error(`Invalid date ${day}`);
  }
  if (days.length && !values.output) throw new Error('Specify --output for custom replay dates');
  if (values['trail-only'] && !days.length) throw new Error('Specify dates for a trail-only replay');
  const station = values['trail-only'] ? null : !resort.snotelTriplet ? configured : makeStation(
    (await fetchJson(`${AWDB}/stations?stationTriplets=${encodeURIComponent(resort.snotelTriplet)}`))[0], resort);
  const timeZone = REGION_TIME_ZONES[resort.regionId];
  if (!timeZone) throw new Error(`Unknown time zone for ${resort.regionId}`);
  const localClock = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  let bcReadings;
  if (station?.provider === 'BC Snow Survey') {
    const response = await fetch(bcArchive, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error('BC archive HTTP ' + response.status);
    const start = days[0] ?? (SEASON_END_YEARS[0] - 1) + '-12-01';
    const end = days.at(-1) ?? SEASON_END_YEARS.at(-1) + '-04-30';
    const stream = Readable.fromWeb(response.body);
    const lines = createInterface({ input:stream, crlfDelay:Infinity });
    try { bcReadings = await bcStationHistory(lines, station, shiftDate(start, -1), shiftDate(end, 1)); }
    finally { lines.close(); stream.destroy(); }
  }
  const results = [];
  if (days.length) {
    for (const day of days) results.push(...await collectDays(resort, [day], 'additional', station, localClock, null, bcReadings));
  } else {
    for (const year of SEASON_END_YEARS) {
      const season = `${year - 1}–${year}`;
      const dates = [];
      for (let date = `${year - 1}-12-01`; date <= `${year}-04-30`; date = shiftDate(date, 1)) dates.push(date);
      const split = year === SEASON_END_YEARS.at(-1) ? 'holdout' : 'calibration';
      const winter = await collectDays(resort, dates, split, station, localClock, season, bcReadings);
      if (!winter.some((day) => day.observations.some((row) => Number.isFinite(row.depthCm) && (!resort.snotelTriplet || Number.isFinite(row.tempC))))) {
        throw new Error(`Missing paired station observations in ${season}`);
      }
      results.push(...winter);
      console.log(`Retrieved ${winter.length} replay days for ${season}`);
    }
  }
  const metadata = {
    version: 1, resortId: resort.id, timeZone, forcing: 'Open-Meteo historical reanalysis',
    retrievedAt: new Date().toISOString(), station,
  };
  const serialized = `${JSON.stringify(metadata, null, 2).slice(0, -2)},\n  "days": [\n${results.map((day) => `    ${JSON.stringify(day)}`).join(',\n')}\n  ]\n}\n`;
  const target = values.output ?? DEFAULT_DATASET;
  const filename = target instanceof URL ? target.pathname : target;
  await writeFile(target, filename.endsWith('.gz') ? gzipSync(serialized, { level: 9 }) : serialized);
  console.log(`Saved ${results.length} replay days for ${resort.name}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

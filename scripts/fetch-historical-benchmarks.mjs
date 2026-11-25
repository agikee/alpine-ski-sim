#!/usr/bin/env node
/**
 * Fetches real historical multi-elevation hourly weather from Open-Meteo Archive (ERA5)
 * and real on-mountain snowpack observations from USDA NRCS SNOTEL for iconic documented ski days,
 * writing tests/fixtures/historicalSkiDays.json for deterministic physics backtesting & calibration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../tests/fixtures/historicalSkiDays.json');

const RESORT_META = {
  'heavenly-tahoe': {
    id: 'heavenly-tahoe',
    name: 'Heavenly Mountain Resort',
    lat: 38.9353,
    lon: -119.9396,
    baseElevM: 1993,
    summitElevM: 3068,
    snotelTriplet: '518:CA:SNTL',
    snotelName: 'Heavenly Valley SNOTEL',
    snotelElevationM: 2603,
  },
  'palisades-tahoe': {
    id: 'palisades-tahoe',
    name: 'Palisades Tahoe',
    lat: 39.1969,
    lon: -120.2358,
    baseElevM: 1890,
    summitElevM: 2499,
    snotelTriplet: '784:CA:SNTL',
    snotelName: 'Palisades Tahoe SNOTEL',
    snotelElevationM: 2441,
  },
  'kirkwood-tahoe': {
    id: 'kirkwood-tahoe',
    name: 'Kirkwood Mountain',
    lat: 38.6848,
    lon: -120.0652,
    baseElevM: 2377,
    summitElevM: 2987,
    snotelTriplet: '1067:CA:SNTL',
    snotelName: 'Carson Pass SNOTEL',
    snotelElevationM: 2548,
  },
  'northstar-tahoe': {
    id: 'northstar-tahoe',
    name: 'Northstar California',
    lat: 39.2746,
    lon: -120.121,
    baseElevM: 1929,
    summitElevM: 2624,
    snotelTriplet: '809:CA:SNTL',
    snotelName: 'Tahoe City Cross SNOTEL',
    snotelElevationM: 2060,
  },
  'mammoth-ca': {
    id: 'mammoth-ca',
    name: 'Mammoth Mountain',
    lat: 37.63,
    lon: -119.032,
    baseElevM: 2424,
    summitElevM: 3369,
    snotelTriplet: '846:CA:SNTL',
    snotelName: 'Virginia Lakes Ridge SNOTEL',
    snotelElevationM: 2865,
  },
  'whistler-bc': {
    id: 'whistler-bc',
    name: 'Whistler Blackcomb',
    lat: 50.059,
    lon: -122.957,
    baseElevM: 675,
    summitElevM: 2182,
    snotelTriplet: null,
  },
  'niseko-jp': {
    id: 'niseko-jp',
    name: 'Niseko United',
    lat: 42.862,
    lon: 140.687,
    baseElevM: 260,
    summitElevM: 1200,
    snotelTriplet: null,
  },
  'rusutsu-jp': {
    id: 'rusutsu-jp',
    name: 'Rusutsu Resort',
    lat: 42.752,
    lon: 140.903,
    baseElevM: 400,
    summitElevM: 994,
    snotelTriplet: null,
  },
};

const HISTORICAL_CASES = [
  {
    caseId: 'tahoe-mar2024-blizzard',
    title: 'Historic Sierra Blizzard & Wind Holds (2024-03-02)',
    date: '2024-03-02',
    regionId: 'lake_tahoe',
    primaryResortId: 'palisades-tahoe',
    resortIds: ['heavenly-tahoe', 'palisades-tahoe', 'kirkwood-tahoe', 'northstar-tahoe'],
    archetype: 'blizzard_wind_hold',
    groundTruthNotes:
      'Historic March 2024 Sierra blizzard: 100+ mph crest winds closed upper lifts at Palisades/Heavenly/Kirkwood; sheltered Northstar was best playable Tahoe option.',
  },
  {
    caseId: 'tahoe-mar2024-poststorm-pow',
    title: 'Bluebird Post-Blizzard Powder Day (2024-03-04)',
    date: '2024-03-04',
    regionId: 'lake_tahoe',
    primaryResortId: 'kirkwood-tahoe',
    resortIds: ['heavenly-tahoe', 'palisades-tahoe', 'kirkwood-tahoe', 'northstar-tahoe'],
    archetype: 'post_storm_powder',
    groundTruthNotes:
      'Post-blizzard deep cold powder day across Tahoe with 2+ meters base depth and fresh dry storm snow.',
  },
  {
    caseId: 'tahoe-feb2024-wet-storm',
    title: 'Warm Atmospheric River / Sierra Cement (2024-02-04)',
    date: '2024-02-04',
    regionId: 'lake_tahoe',
    primaryResortId: 'heavenly-tahoe',
    resortIds: ['heavenly-tahoe', 'palisades-tahoe'],
    archetype: 'warm_maritime_storm',
    groundTruthNotes:
      'Warm California atmospheric river: high snow levels, heavy wet Sierra cement / base rain-snow mix, low glide.',
  },
  {
    caseId: 'tahoe-apr2024-spring-corn',
    title: 'Classic Bluebird Spring Corn Cycle (2024-04-12)',
    date: '2024-04-12',
    regionId: 'lake_tahoe',
    primaryResortId: 'heavenly-tahoe',
    resortIds: ['heavenly-tahoe', 'mammoth-ca'],
    archetype: 'spring_corn_cycle',
    groundTruthNotes:
      'Clear sunny April day: firm refrozen morning at 08:00, softening to smooth corn midday (11:00–13:00), heavy slush by 15:00.',
  },
  {
    caseId: 'tahoe-jan2024-firm-groomer',
    title: 'Mid-Winter Dry High-Pressure Carver Day (2024-01-29)',
    date: '2024-01-29',
    regionId: 'lake_tahoe',
    primaryResortId: 'heavenly-tahoe',
    resortIds: ['heavenly-tahoe', 'northstar-tahoe'],
    archetype: 'dry_carver_groomer',
    groundTruthNotes:
      'Dry mild-sunshine late-January week with zero new snow and overnight refreeze: firm fast groomers favoring carvers over powder seekers.',
  },
  {
    caseId: 'whistler-jan2024-elev-split',
    title: 'Whistler Sea-to-Sky Elevation Split (2024-01-27)',
    date: '2024-01-27',
    regionId: 'bc_coast',
    primaryResortId: 'whistler-bc',
    resortIds: ['whistler-bc'],
    archetype: 'elevation_rain_snow_split',
    groundTruthNotes:
      'Warm Pacific front on BC Coast: rain & above-freezing temps at Whistler Village (675 m) with snow/cold near Whistler Peak (2,182 m).',
  },
  {
    caseId: 'hokkaido-jan2024-japow',
    title: 'Hokkaido Mid-Winter Cold Japow (2024-01-15)',
    date: '2024-01-15',
    regionId: 'hokkaido',
    primaryResortId: 'niseko-jp',
    resortIds: ['niseko-jp', 'rusutsu-jp'],
    archetype: 'cold_japow',
    groundTruthNotes:
      'Deep cold dry Sea-of-Japan winter storm (-8 to -14°C): ultra-light dry powder, zero slush/melt, high Powder score.',
  },
  {
    caseId: 'mammoth-mar2024-ridge-wind',
    title: 'Mammoth High-Alpine Extreme Wind Storm (2024-03-02)',
    date: '2024-03-02',
    regionId: 'eastern_sierra',
    primaryResortId: 'mammoth-ca',
    resortIds: ['mammoth-ca'],
    archetype: 'extreme_wind_hold',
    groundTruthNotes:
      'Mammoth summit (3,369 m) battered by hurricane-force Sierra crest winds during March 2024 blizzard: upper lifts closed on wind hold.',
  },
];

function shiftDate(dateIso, deltaDays) {
  const [y, m, d] = dateIso.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

async function fetchArchivePair(resort, dateIso) {
  const startDate = shiftDate(dateIso, -1);
  const endDate = dateIso;
  const lat = resort.lat.toFixed(4);
  const lon = resort.lon.toFixed(4);
  const params = new URLSearchParams({
    latitude: `${lat},${lat}`,
    longitude: `${lon},${lon}`,
    elevation: `${resort.baseElevM},${resort.summitElevM}`,
    start_date: startDate,
    end_date: endDate,
    hourly:
      'temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,snow_depth,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,shortwave_radiation',
    timezone: 'auto',
  });
  const url = `https://archive-api.open-meteo.com/v1/archive?${params.toString()}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Archive HTTP ${res.status} for ${resort.id} ${dateIso}`);
  }
  const raw = await res.json();
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error(`Unexpected Archive payload for ${resort.id} ${dateIso}`);
  }
  // Synthesize `current` snapshot anchored at 09:00 local time on the target ski day
  // so parseOpenMeteoResortPayload computes past-24h snow prior to morning opening!
  const anchorStamp = `${dateIso}T09:00`;
  for (const blk of raw) {
    const idx = blk.hourly.time.indexOf(anchorStamp);
    const i = idx >= 0 ? idx : Math.min(33, blk.hourly.time.length - 1);
    blk.current = {
      time: blk.hourly.time[i],
      temperature_2m: blk.hourly.temperature_2m[i],
      relative_humidity_2m: blk.hourly.relative_humidity_2m[i],
      precipitation: blk.hourly.precipitation[i],
      rain: blk.hourly.rain[i],
      snowfall: blk.hourly.snowfall[i],
      snow_depth: blk.hourly.snow_depth[i],
      weather_code: blk.hourly.weather_code[i],
      cloud_cover: blk.hourly.cloud_cover[i],
      wind_speed_10m: blk.hourly.wind_speed_10m[i],
      wind_direction_10m: blk.hourly.wind_direction_10m[i],
      wind_gusts_10m: blk.hourly.wind_gusts_10m[i],
    };
  }
  return raw;
}

async function fetchSnotelHistorical(resort, dateIso) {
  if (!resort.snotelTriplet) return null;
  const beginDate = shiftDate(dateIso, -2);
  const endDate = shiftDate(dateIso, 1);
  const url =
    `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data` +
    `?stationTriplets=${encodeURIComponent(resort.snotelTriplet)}` +
    `&elements=SNWD,WTEQ,TOBS,PREC&duration=DAILY&beginDate=${beginDate}&endDate=${endDate}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const json = await res.json();
  const elements = json?.[0]?.data;
  if (!Array.isArray(elements)) return null;

  const byEl = {};
  for (const el of elements) {
    const code = el.stationElement?.elementCode;
    if (!code) continue;
    byEl[code] = (el.values ?? []).filter((v) => typeof v.value === 'number' && Number.isFinite(v.value));
  }

  const findOnOrBefore = (arr, targetDate) => {
    if (!arr?.length) return null;
    let best = null;
    for (const row of arr) {
      if (row.date <= targetDate) best = row;
    }
    return best;
  };

  const prevDate = shiftDate(dateIso, -1);
  const snwdToday = findOnOrBefore(byEl.SNWD, dateIso);
  const snwdPrev = findOnOrBefore(byEl.SNWD, prevDate);
  const wteqToday = findOnOrBefore(byEl.WTEQ, dateIso);
  const wteqPrev = findOnOrBefore(byEl.WTEQ, prevDate);
  const tobsToday = findOnOrBefore(byEl.TOBS, dateIso);

  if (!snwdToday) return null;
  const snowDepthCm = Math.round(snwdToday.value * 2.54);
  const prevDepthCm = snwdPrev ? Math.round(snwdPrev.value * 2.54) : snowDepthCm;
  const deltaDepthCm = Math.max(0, snowDepthCm - prevDepthCm);
  const sweMm = wteqToday ? Math.round(wteqToday.value * 25.4) : undefined;
  const prevSweMm = wteqPrev ? Math.round(wteqPrev.value * 25.4) : sweMm;
  const deltaSweMm = sweMm !== undefined && prevSweMm !== undefined ? Math.max(0, sweMm - prevSweMm) : undefined;
  const bulkDensityPct =
    sweMm !== undefined && snowDepthCm > 2 ? Math.round((sweMm / (snowDepthCm * 10)) * 100) : undefined;
  const newSnowDensityPct =
    deltaSweMm !== undefined && deltaDepthCm >= 5
      ? Math.round((deltaSweMm / (deltaDepthCm * 10)) * 100)
      : undefined;
  const observedTempC =
    tobsToday !== null ? Math.round(((tobsToday.value - 32) * 5) / 9 * 10) / 10 : undefined;

  return {
    triplet: resort.snotelTriplet,
    stationName: resort.snotelName,
    elevationM: resort.snotelElevationM,
    snowDepthCm,
    sweMm,
    densityPct: bulkDensityPct,
    delta24hDepthCm: deltaDepthCm,
    delta24hSweMm: deltaSweMm,
    newSnowDensityPct,
    observedDailyTempC: observedTempC,
    observedAt: snwdToday.date,
  };
}

async function main() {
  const results = [];
  for (const c of HISTORICAL_CASES) {
    console.log(`Fetching ${c.caseId} (${c.date})...`);
    const resortsData = {};
    for (const rid of c.resortIds) {
      const meta = RESORT_META[rid];
      const [archivePair, snotel] = await Promise.all([
        fetchArchivePair(meta, c.date),
        fetchSnotelHistorical(meta, c.date),
      ]);
      resortsData[rid] = { archivePair, snotel };
      await new Promise((r) => setTimeout(r, 150));
    }
    results.push({ ...c, resortsData });
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify({ fetchedAt: new Date().toISOString(), cases: results }, null, 2));
  console.log(`Saved ${results.length} real historical ski-day fixtures to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

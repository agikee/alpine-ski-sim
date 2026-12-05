import { SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { replayWeather, simpleSurface, withOpeningEnergy } from './condition-replay.mjs';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { historicalDepthStation } from './regional-depth-archive.mjs';
import { scoringStation } from '../server/engine-validation.mjs';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { depthAtElevationFraction } from '../src/sim/openingDepth.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

const DEFAULT_DATASET = new URL('../tests/fixtures/heavenlyConditionsValidation.json.gz', import.meta.url);
const METRICS = ['airTemperatureC', 'snowDepthCm', 'snowDepthChangeCm', 'trailSurface'];

function scoreNumbers(rows, key) {
  const errors = rows.filter((row) => Number.isFinite(row[key])).map((row) => row[key] - row.observed);
  if (!errors.length) return { n: 0, mae: null, bias: null };
  return {
    n: errors.length,
    mae: errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length,
    bias: errors.reduce((sum, error) => sum + error, 0) / errors.length,
  };
}

function summarize(rows) {
  const results = [];
  for (const split of new Set(rows.map((row) => row.split))) {
    for (const metric of METRICS) {
      const all = rows.filter((row) => row.split === split && row.metric === metric);
      if (!all.length) continue;
      if (metric === 'trailSurface') {
        const confusion = {};
        for (const { observed, simulated } of all) {
          confusion[observed] ??= {};
          confusion[observed][simulated] = (confusion[observed][simulated] ?? 0) + 1;
        }
        results.push({
          split, metric, days: new Set(all.map((row) => row.date)).size, n: all.length,
          accuracy: all.filter((row) => row.simulated === row.observed).length / all.length,
          baselineAccuracy: all.filter((row) => row.baseline === row.observed).length / all.length,
          confusion,
        });
      } else {
        // Compare both methods on the same set of observations.
        const paired = all.filter((row) => Number.isFinite(row.baseline));
        const ran = scoreNumbers(paired, 'simulated');
        const baseline = scoreNumbers(paired, 'baseline');
        results.push({
          split, metric, days: new Set(paired.map((row) => row.date)).size, available: all.length, ...ran, baseline,
          beatsBaseline: ran.n > 0 && ran.mae < baseline.mae,
        });
      }
    }
  }
  return results;
}

function reportValue(row, metric, observed, simulated, baseline, baselineMethod, extra = {}) {
  const numeric = typeof observed === 'number';
  return {
    ...row, ...extra, metric, observed, simulated, baseline, baselineMethod,
    error: numeric ? simulated - observed : simulated === observed ? 0 : 1,
    baselineError: numeric
      ? Number.isFinite(baseline) ? baseline - observed : null
      : baseline === observed ? 0 : 1,
  };
}

function summarizeBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return [...groups].flatMap(([value, group]) =>
    summarize(group).map((item) => ({ [key]: value, ...item })));
}

function scoreStationDay(conditions, dataset, day) {
  const { station } = dataset;
  const resort = conditions.resort;
  const elevationFraction = (station.elevationM - resort.baseElevationM) /
    (resort.summitElevationM - resort.baseElevationM);
  if (!(elevationFraction >= 0 && elevationFraction <= 1)) {
    throw new Error('Station is outside the modeled elevation range');
  }
  const initialDepth = day.observations.find(({ local }) => local === `${day.date}T08:00`)?.depthCm;
  const persistenceDepth = (day.openingInput ? day.openingInput.depthCm : initialDepth) ?? null;
  const persistenceMethod = day.openingInput ? '07:00 station depth carried forward' : '08:00 station depth carried forward';
  const hourly = new Map(conditions.snapshot.hourly.map(point => [point.hour, point]));
  const openingPoint = hourly.get(8);
  const depthAtStationElevation = (snap) =>
    depthAtElevationFraction(conditions.liveFeed, openingPoint, snap, elevationFraction);
  const initialModelDepth = depthAtStationElevation(openingPoint);
  const rows = [];
  for (const observation of day.observations) {
    const hour = Number(observation.local.slice(11, 13));
    if (!Number.isInteger(hour) || hour <= 8 || hour > 16 || (!Number.isFinite(observation.tempC) &&
      !Number.isFinite(observation.depthCm))) continue;
    const snap = hourly.get(hour);
    const { baseTempC, summitTempC } = snap;
    const location = {
      station: station.id, latitude: station.lat, longitude: station.lon, elevationM: station.elevationM,
      comparison: 'Resort elevation proxy',
    };
    const metadata = {
      date: day.date, split: day.split, season: day.season, weatherRegime: day.weatherRegime,
      initialization: conditions.liveFeed?.snotel ? 'pre-opening station depth' : 'weather only',
      localTime: observation.local, utc: observation.utc,
      source: day.observationSource, inputSource: day.inputSource, location,
    };
    if (Number.isFinite(observation.tempC)) {
      const modeled = conditions.getTempAtElevation(baseTempC, station.elevationM, summitTempC);
      rows.push(reportValue(metadata, 'airTemperatureC', observation.tempC, modeled,
        observation.archiveTempC, 'Open-Meteo reanalysis at the station', { qualityFlag: observation.tempFlag }));
    }
    if (Number.isFinite(observation.depthCm)) {
      const modeled = depthAtStationElevation(snap);
      rows.push(reportValue(metadata, 'snowDepthCm', observation.depthCm, modeled,
        persistenceDepth, persistenceMethod, { qualityFlag: observation.depthFlag }));
      if (Number.isFinite(initialDepth)) {
        rows.push(reportValue(metadata, 'snowDepthChangeCm', observation.depthCm - initialDepth,
          modeled - initialModelDepth, 0, 'No change since 08:00', { qualityFlag: observation.depthFlag }));
      }
    }
  }
  return rows;
}

function readTrailReports(raw, dataset, sector) {
  if (!Array.isArray(raw)) throw new Error('Trail observations must be a JSON array');
  const ready = [];
  const unmatched = [];
  const seen = new Set();
  const dates = new Set(dataset.days.map((day) => day.date));
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: dataset.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (const [index, report] of raw.entries()) {
    const { observedAt, trail, progress, surface, source } = report ?? {};
    if (report?.resortId !== dataset.resortId ||
      typeof observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(Z|[+-]\d\d:\d\d)$/.test(observedAt) ||
      !Number.isFinite(Date.parse(observedAt)) || typeof trail !== 'string' ||
      !Number.isFinite(progress) || progress < 0 || progress > 1 || !Object.values(SURFACE_CATEGORY).includes(surface) ||
      typeof source !== 'string' || !source.trim()) throw new Error(`Invalid trail observation at row ${index + 1}`);
    const utc = new Date(observedAt).toISOString();
    const localTime = clock.format(new Date(utc)).replace(' ', 'T');
    const date = localTime.slice(0, 10);
    const hour = Number(localTime.slice(11, 13)) + Number(localTime.slice(14, 16)) / 60;
    const summary = sector.trailSummaries.find((run) => run.id === trail || run.name.toLowerCase() === trail.toLowerCase());
    const reason = !dates.has(date) ? 'Date has no weather replay' : hour < 8 || hour > 16
      ? 'Outside simulation hours' : !summary ? 'Trail is outside the modeled sector' : null;
    if (reason) {
      unmatched.push({ row: index + 1, date, trail, reason });
      continue;
    }
    const key = JSON.stringify([source, utc, summary.id, progress]);
    if (seen.has(key)) throw new Error(`Duplicate trail observation at row ${index + 1}`);
    seen.add(key);
    ready.push({ date, hour, localTime, utc, summary, progress, surface, source });
  }
  return { ready, unmatched };
}

function scoreTrail(sim, day, record) {
  const { summary, date, hour, localTime, utc, progress, surface, source } = record;
  const sector = sim.sectorTerrain;
  const { coreStartP, coreEndP } = sector.compiledTrails[summary.trailIdx];
  const point = sector.samplePointAtProgress(summary.trailIdx, coreStartP + (coreEndP - coreStartP) * progress);
  const snap = sim.setTimeOfDay(hour, false);
  const snow = sim.snowField.sampleSnow(point.x, point.z);
  const elevationFraction = (sim.getElevationAt(point.x, point.z) - sector.localBaseY) /
    (sector.localSummitY - sector.localBaseY);
  const { baseTempC, summitTempC } = snap.currentPoint;
  const temp = baseTempC + elevationFraction * (summitTempC - baseTempC);
  const baseline = simpleSurface(temp, sim.conditions.isTrailGroomed(summary.trailIdx), hour, snap.overrides.overnightFreshCm);
  return reportValue({
    date, split: 'rider-observations', forcingSplit: day.split, season: day.season, weatherRegime: day.weatherRegime,
    localTime, utc, source, inputSource: day.inputSource,
    location: { trail: summary.name, trailId: summary.id, progress }, modelLabel: snow.surfaceLabel,
  }, 'trailSurface', surface, SURFACE_CATEGORY[snow.surfaceLabel], baseline, 'Temperature, snowfall and morning grooming rule');
}

async function loadJson(path) {
  const bytes = await readFile(path);
  const data = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  return JSON.parse(data.toString('utf8'));
}

function classifyWeather(feed) {
  const slots = feed.hourlySlots;
  if (slots.some((slot) => slot.rainMmHr >= 0.2)) return 'rain';
  if (feed.past24hSnowCm >= 5 || slots.some((slot) => slot.snowfallCmHr >= 0.5)) return 'snowfall';
  if (slots.some((slot) => slot.baseTempC < 0) && slots.some((slot) => slot.baseTempC >= 0)) return 'freeze-thaw';
  return 'dry';
}

// Reproduce the former opening-depth rule for a paired historical comparison.
// Both runs receive the same weather and pre-opening station observation.
function previousSnowpack(feed) {
  const depth = feed.snotel?.snowDepthCm ?? 0;
  const base = Math.max(feed.settledBaseCm, Math.round(depth * 0.62));
  const summit = Math.max(feed.summitSnowDepthCm, Math.round(depth * 1.12));
  return {
    ...feed,
    openingSnowpack: undefined,
    settledBaseCm: base,
    summitSnowDepthCm: summit,
    hourlySlots: feed.hourlySlots.map((slot) => ({
      ...slot,
      baseSnowDepthCm: slot.baseSnowDepthCm + (base - feed.settledBaseCm),
      summitSnowDepthCm: slot.summitSnowDepthCm + (summit - feed.summitSnowDepthCm),
    })),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      dataset: { type: 'string' }, output: { type: 'string' },
      'trail-observations': { type: 'string' }, 'list-trails': { type: 'boolean' },
      split: { type: 'string' }, 'weather-only': { type: 'boolean' }, 'physics-depth-only': { type: 'boolean' }, 'previous-snowpack': { type: 'boolean' },
      'opening-energy': { type: 'boolean' }, 'elevation-weather': { type: 'boolean' },
    },
  });
  const dataset = await loadJson(values.dataset ?? DEFAULT_DATASET);
  const resort = RESORT_LIST.find((entry) => entry.id === dataset.resortId);
  const station = resort && historicalDepthStation(resort, scoringStation(resort));
  if (dataset.version !== 1 || !dataset.days?.length || !station?.depth ||
    dataset.station?.id !== station.id) throw new Error('Expected a version 1 dataset matching the resort and its configured station');
  if (values.split) {
    dataset.days = dataset.days.filter(({ split }) => split === values.split);
    if (!dataset.days.length) throw new Error(`No replay days for split ${values.split}`);
  }
  const sector = await loadResortSectorTerrain(resort.id);
  if (values['list-trails']) {
    console.table(sector.trailSummaries.map(({ id, name, difficulty }) => ({ id, name, difficulty })));
    return;
  }
  const { ready, unmatched } = values['trail-observations']
    ? readTrailReports(await loadJson(values['trail-observations']), dataset, sector)
    : { ready: [], unmatched: [] };
  const sim = ready.length ? new SkierSimulation() : null;
  sim?.setResortWithSector(resort, sector);
  const conditions = sim?.conditions ?? new MountainConditionsEngine(sector.resortProfile(resort), sector);
  const stationRows = [];
  const trailRows = [];
  let anchorDays = 0;
  for (const input of dataset.days) {
    const parsed = replayWeather(resort, dataset.station, input, !!resort.snotelTriplet && !values['weather-only'], values['elevation-weather']);
    if (values['elevation-weather'] && !parsed.elevationWeather) throw new Error('Incomplete elevation trial inputs for ' + input.date);
    if (values['physics-depth-only']) parsed.depthTrendAvailable = false;
    const initialFeed = values['previous-snowpack'] ? previousSnowpack(parsed) : parsed;
    const feed = values['opening-energy'] ? withOpeningEnergy(initialFeed, input) : initialFeed;
    if (!feed) throw new Error(`Missing opening energy inputs for ${input.date}`);
    if (feed.snotel) anchorDays++;
    const day = { ...input, weatherRegime: classifyWeather(feed) };
    if (sim) sim.setLiveFeed(feed, 8);
    else conditions.setLiveFeed(feed, 8);
    stationRows.push(...scoreStationDay(conditions, dataset, day));
    for (const report of ready.filter(({ date }) => date === day.date).sort((a, b) => a.hour - b.hour)) {
      trailRows.push(scoreTrail(sim, day, report));
    }
  }
  const rows = [...stationRows, ...trailRows];
  const summary = summarize(rows);
  const snowpackMethod = values['previous-snowpack'] ? 'previous' : values['physics-depth-only'] ? 'physics-depth-only' : 'current';
  console.log(`${resort.name} · ${dataset.forcing} · ${dataset.days.length} replay days · ${snowpackMethod} snowpack method`);
  console.log(`Pre-opening station depth initialized ${anchorDays}/${dataset.days.length} days. Later observations are withheld for scoring.`);
  console.log('Station comparisons use resort predictions at the station elevation as a spatial proxy.');
  const format = (number) => number?.toFixed(2) ?? '—';
  for (const item of summary) {
    const description = `${item.split} · ${item.metric} · ${item.n} observations across ${item.days} days`;
    const result = item.metric === 'trailSurface'
      ? `accuracy ${format(item.accuracy * 100)}% · baseline ${format(item.baselineAccuracy * 100)}%`
      : `MAE ${format(item.mae)} · bias ${format(item.bias)} · baseline MAE ${format(item.baseline.mae)}`;
    console.log(`${description} · ${result}`);
  }
  if (!trailRows.length) console.log('Trail surface has no matched rider observations.');
  if (unmatched.length) console.table(unmatched);
  if (values.output) {
    const report = {
      resortId: resort.id, timeZone: dataset.timeZone, forcing: dataset.forcing,
      retrievedAt: dataset.retrievedAt, station: dataset.station, anchorDays, snowpackMethod,
      elevationWeather: Boolean(values['elevation-weather']),
      openingSurfaceMethod: values['opening-energy'] ? 'candidate energy balance' : 'current',
      summary, bySeason: summarizeBy(rows, 'season'), byWeatherRegime: summarizeBy(rows, 'weatherRegime'),
      unmatched, rows,
    };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    await writeFile(values.output, values.output.endsWith('.gz') ? gzipSync(json) : json);
    console.log(`Wrote observation rows to ${values.output}`);
  }
  if (!rows.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

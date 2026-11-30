import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { daytimeDepthInputs, daytimeStationDepth, depthWeatherRegimes } from '../src/sim/daytimeDepth.ts';
import { correctedDepth } from '../src/sim/openingDepth.ts';
import { scoringStation } from '../server/engine-validation.mjs';
import { japanDepthSites } from '../server/japan-depth-trial.mjs';
import { replayWeather } from './condition-replay.mjs';

const calibrationFiles = {
  'heavenly-tahoe': 'heavenlyConditionsValidation',
  'palisades-tahoe': 'palisades-tahoe-conditions',
  'northstar-tahoe': 'northstar-tahoe-conditions',
  'mammoth-ca': 'mammoth-ca-conditions',
  'kirkwood-tahoe': 'kirkwood-tahoe-conditions',
};
const trainingThrough = '2025-04-30';
const holdoutStart = '2025-12-01';
const holdoutEnd = '2026-04-30';
const { values } = parseArgs({ options: { fit: {type:'boolean'}, model: {type:'string'},
  history: {type:'string', default:join(homedir(),'.alpine-ski-sim','validation','station-history')}, output: {type:'string'} } });
if (values.fit && !values.model) throw new Error('Choose a new file with --model when fitting.');
const modelPath = values.model ?? new URL('../server/daytime-depth-model.json', import.meta.url);

async function collect(resort, training) {
  const fixture = calibrationFiles[resort.id];
  const path = fixture ? new URL('../tests/fixtures/' + fixture + '.json.gz', import.meta.url) : join(values.history, resort.id + '.json.gz');
  let dataset;
  try { dataset = JSON.parse(gunzipSync(await readFile(path))); }
  catch (error) { if (error.code === 'ENOENT' && !fixture) return; throw error; }
  const site = japanDepthSites[resort.id];
  const station = site ? { ...site, elevationFraction: (site.elevationM - resort.baseElevationM) /
    (resort.summitElevationM - resort.baseElevationM) } : scoringStation(resort);
  if (dataset.resortId !== resort.id || !station?.depth || station.id !== dataset.station?.id) throw new Error('Station mismatch for ' + resort.id);
  const days = dataset.days.filter(d => training ? d.split === 'calibration' && d.date <= trainingThrough :
    d.split === 'holdout' && d.date >= holdoutStart && d.date <= holdoutEnd);
  if (!days.length) throw new Error('Empty chronological split for ' + resort.id);
  const sector = training ? null : await loadResortSectorTerrain(resort.id);
  const engine = sector && new MountainConditionsEngine(sector.resortProfile(resort), sector);
  const rows = [];
  let observed = 0;
  for (const day of days) {
    const hasPublicAnchor = !!resort.snotelTriplet;
    const feed = replayWeather(resort, dataset.station, day, hasPublicAnchor);
    const opening = day.observations.find(obs => obs.local === day.date + 'T08:00');
    const regionalAnchor = day.openingInput?.local === day.date + 'T07:00' &&
      Date.parse(opening?.utc) - Date.parse(day.openingInput?.utc) === 3600000 ? day.openingInput.depthCm : null;
    const anchor = hasPublicAnchor ? feed.snotel?.snowDepthCm : regionalAnchor;
    const features = daytimeDepthInputs(feed, station.elevationFraction);
    const regimes = depthWeatherRegimes(feed.hourlySlots);
    const hourly = engine && engine.setLiveFeed(feed, 8).hourly;
    const first = hourly?.find(point => point.hour === 8);
    const modelOpening = first && first.baseDepthCm + station.elevationFraction * (first.summitDepthCm - first.baseDepthCm);
    for (const obs of day.observations) {
      const hour = Number(obs.local.slice(11, 13));
      if (hour <= 8 || hour > 16 || !Number.isFinite(obs.depthCm)) continue;
      observed++;
      if (!features.has(hour) || !Number.isFinite(anchor) || anchor < 0) continue;
      const point = hourly?.find(p => p.hour === hour);
      const current = point && point.baseDepthCm + station.elevationFraction * (point.summitDepthCm - point.baseDepthCm);
      if (engine && !Number.isFinite(current)) throw new Error('Missing solver control for ' + resort.id + ' ' + obs.utc);
      const slot = feed.hourlySlots[hour - 8];
      const weatherDepth = slot.baseSnowDepthCm + station.elevationFraction * (slot.summitSnowDepthCm - slot.baseSnowDepthCm);
      rows.push({ weatherDepth, ...features.get(hour), observed: obs.depthCm, regime:regimes.get(hour) ?? 'unknown', anchor, current, modelOpening, utc: obs.utc, date: day.date, station: station.id });
    }
  }
  return { rows, observed, station: station.id };
}

function fit(groups) {
  let best;
  let loss = Infinity;
  for (const snow of [0,0.5,1,1.5]) for (const melt of [0,0.05,0.1,0.2]) for (const grid of [0,0.25,0.5,0.75,1]) {
    const weights = {snow,melt,grid};
    const error = groups.reduce((total, rows) => total + rows.reduce((sum, r) =>
      sum + Math.abs(daytimeStationDepth(r.anchor, r, weights) - r.observed), 0) / rows.length, 0) / groups.length;
    if (error < loss) { best = weights; loss = error; }
  }
  return { weights: best, calibrationResortMeanMaeCm: loss };
}

function score(rows) {
  const errors = {weatherOnlyCm:0, candidateCm:0, currentCm:0, persistenceCm:0, existingElevationTrialCm:0, openingDiscrepancyCm:0};
  const days = new Set();
  const stations = new Set();
  for (const row of rows) {
    for (const k of Object.keys(errors)) errors[k] += row[k];
    days.add(row.date);
    stations.add(row.station);
  }
  return { hours:rows.length, dates:days.size, stations:stations.size, ...Object.fromEntries(Object.entries(errors).map(([k,v]) => [k, rows.length ? v/rows.length : null])) };
}

// Several playable mountains can use one gauge. Give each gauge-hour equal
// weight, averaging the separate resort forecasts' errors within that hour.
function stationHours(groups) {
  const unique = new Map();
  for (const rows of groups) for (const r of rows) {
    const key = r.station + '|' + r.utc;
    const group = unique.get(key) ?? [];
    group.push(r);
    unique.set(key, group);
  }
  return [...unique.values()].map(group => {
    if (group.some(row => row.observed !== group[0].observed)) {
      throw new Error('Conflicting observations at ' + group[0].station + ' ' + group[0].utc);
    }
    const regime = group.every(r => r.regime === group[0].regime) ? group[0].regime : 'mixed';
    return { ...group[0], regime, ...score(group) };
  });
}

function byRegime(rows) {
  return Object.fromEntries(['dry','rain-only','snow','mixed','unknown'].map(regime =>
    [regime, score(rows.filter(row => row.regime === regime))]));
}

if (values.fit) {
  const groups = [];
  for (const resort of RESORT_LIST.filter(r => calibrationFiles[r.id])) {
    const { rows } = await collect(resort, true);
    if (!rows.length) throw new Error('Empty calibration for ' + resort.id);
    groups.push(rows);
  }
  const model = { version:'daytime-depth-v1', trainingThrough, resorts:Object.keys(calibrationFiles).sort(),
    hours:groups.reduce((n, rows) => n+rows.length, 0), ...fit(groups) };
  // Keep fitting separate from scoring. Existing frozen weights cannot be silently overwritten.
  await writeFile(modelPath, JSON.stringify(model,null,2)+'\n', {flag:'wx'});
  console.log(JSON.stringify(model));
} else {
  const model = JSON.parse(await readFile(modelPath));
  if (model.version !== 'daytime-depth-v1' || model.trainingThrough !== trainingThrough ||
      !['grid','snow','melt'].every(k => Number.isFinite(model.weights?.[k]) && model.weights[k] >= 0)) throw new Error('Invalid frozen model');
  const resorts = [];
  const geographic = [];
  const temporal = [];
  const regional = [];
  for (const resort of RESORT_LIST) {
    const collected = await collect(resort, false);
    if (!collected) {
      const station = japanDepthSites[resort.id] ?? scoringStation(resort);
      resorts.push({ resort:resort.id, station:station?.depth ? station.id : null, status:station?.depth ? 'no-historical-replay' : 'no-eligible-depth-station' });
      continue;
    }
    const { rows, observed, station } = collected;
    const errors = rows.map(r => ({ station, utc:r.utc, date:r.date, observed:r.observed, regime:r.regime,
      weatherOnlyCm:Math.abs(r.weatherDepth - r.observed),
      candidateCm:Math.abs(daytimeStationDepth(r.anchor, r, model.weights) - r.observed),
      existingElevationTrialCm:Math.abs(correctedDepth(r.anchor, r.modelOpening, r.current) - r.observed),
      openingDiscrepancyCm:Math.abs(r.modelOpening - r.anchor),
      currentCm:Math.abs(r.current-r.observed), persistenceCm:Math.abs(r.anchor-r.observed) }));
    const group = calibrationFiles[resort.id] ? temporal : resort.snotelTriplet ? geographic : regional;
    group.push(errors);
    resorts.push({resort:resort.id, station, status:errors.length ? 'scored' : 'no-eligible-hours',
      holdout:group === temporal ? 'later-winter' : 'new-mountain-and-later-winter', engineInput:resort.snotelTriplet ? 'SNOTEL' : 'weather-only', observed, ...score(errors), byRegime:byRegime(errors)});
  }
  const independentlyCounted = stationHours([...temporal,...geographic,...regional]);
  const report = { model, holdoutStart, holdoutEnd, forcing:'Open-Meteo historical reanalysis', resorts,
    temporal:score(stationHours(temporal)), geographicSnotel:score(stationHours(geographic)),
    regional:score(stationHours(regional)), overall:score(independentlyCounted), byRegime:byRegime(independentlyCounted) };
  if (values.output) await writeFile(values.output, JSON.stringify(report,null,2)+'\n');
  console.table(resorts.map(({resort,hours,candidateCm,currentCm,persistenceCm,status}) => ({resort,hours,candidateCm,currentCm,persistenceCm,status})));
  console.log(JSON.stringify({temporal:report.temporal,geographicSnotel:report.geographicSnotel,regional:report.regional,overall:report.overall}));
}

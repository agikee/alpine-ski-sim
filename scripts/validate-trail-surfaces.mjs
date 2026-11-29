import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { replayWeather, simpleSurface, withOpeningEnergy } from './condition-replay.mjs';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { SURFACE_CATEGORY } from '../src/sim/trailReports.ts';

const fixtures = new URL('../tests/fixtures/', import.meta.url);
const { values } = parseArgs({ options: { observations: { type: 'string' }, reference: { type: 'string' },
  replay: { type: 'string', multiple: true }, 'compare-opening-energy': { type: 'boolean' },
  'holdout-resort': { type: 'string' } } });
if (values['holdout-resort'] && !RESORT_LIST.some(resort => resort.id === values['holdout-resort'])) {
  throw new Error('Unknown held-out resort');
}
const evidence = JSON.parse(readFileSync(values.observations ?? new URL('trail-surface-observations.json', fixtures)));
const datesByResort = new Map();
const pinnedReplays = readdirSync(fixtures)
  .filter(name => /(?:ConditionsValidation|-conditions|-trail-replay)\.json\.gz$/.test(name)).sort()
  .map(file => new URL(file, fixtures));
for (const file of [...pinnedReplays, ...(values.replay ?? [])]) {
  const bytes = readFileSync(file);
  const { resortId, station, days } = JSON.parse(bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  const dated = datesByResort.get(resortId) ?? new Map();
  for (const day of days) dated.set(day.date, { day, station });
  datesByResort.set(resortId, dated);
}

function scoreWindow(hours, labels, observed) {
  const tested = hours.map(hour => labels(hour));
  const outcomes = new Set(tested.map(label => label === observed));
  return { labels: tested, match: outcomes.size === 1 ? outcomes.has(true) : null };
}

function summarize(rows, key) {
  const resolved = rows.filter(row => typeof row[key]?.match === 'boolean');
  return {
    scored: resolved.length,
    correct: resolved.filter(row => row[key].match).length,
    firmObservations: resolved.filter(row => row.surface === 'firm').length,
    missedFirm: resolved.filter(row => row.surface === 'firm' && !row[key].match).length,
  };
}

const identityOf = ({ resortId, date, trail, window, source }) => JSON.stringify([resortId, date, trail, window, source]);
const reference = values.reference
  ? new Map(JSON.parse(readFileSync(values.reference)).rows.map(row => [identityOf(row), row]))
  : null;
const rows = [];
const seen = new Set();
for (const report of evidence) {
  const { resortId, date, trail, window, surface, source } = report;
  const resort = RESORT_LIST.find(item => item.id === resortId);
  if (!resort || !Object.values(SURFACE_CATEGORY).includes(surface) ||
    !Array.isArray(window) || window.length !== 2 || !window.every(Number.isFinite) ||
    window[0] < 8 || window[1] > 16 || window[0] > window[1] ||
    !/^\d{4}-\d\d-\d\d$/.test(date) || !source?.trim() || !trail?.trim()) {
    throw new Error('Invalid trail observation: ' + JSON.stringify(report));
  }
  const identity = identityOf(report);
  if (seen.has(identity)) throw new Error('Duplicate trail observation: ' + identity);
  seen.add(identity);
  const replay = datesByResort.get(resortId)?.get(date);
  if (!replay) {
    rows.push({ ...report, unmatched: 'No weather replay for that resort and date' });
    continue;
  }
  const sector = await loadResortSectorTerrain(resort.id);
  const trailIdx = sector.trailSummaries.findIndex(t => t.name.toLowerCase() === trail.toLowerCase());
  if (trailIdx < 0) {
    rows.push({ ...report, unmatched: 'Trail is outside the modeled sector' });
    continue;
  }
  const { day, station } = replay;
  const feed = replayWeather(resort, station, day);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
  const dayForecast = engine.setLiveFeed(feed, 8);
  // The trail cards and planner publish hourly surfaces. Allow every nearest
  // forecast hour consistent with the source's estimated local time window.
  const from = Math.round(window[0]), to = Math.round(window[1]);
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const surfaceAt = hour => dayForecast.hourly[hour - 8].trailSnow[trailIdx];
  const simple = hour => {
    const { inputs, groomed } = surfaceAt(hour);
    return simpleSurface(inputs.temp, groomed, hour, dayForecast.overrides.overnightFreshCm);
  };
  const prior = reference?.get(identity);
  if (reference && prior?.surface !== surface) throw new Error('Reference has different evidence: ' + identity);
  const baseline = scoreWindow(hours, simple, surface);
  const model = scoreWindow(hours, hour => SURFACE_CATEGORY[surfaceAt(hour).surface], surface);
  const candidateFeed = values['compare-opening-energy'] && withOpeningEnergy(feed, day);
  const candidateForecast = candidateFeed && engine.setLiveFeed(candidateFeed, 8);
  const candidate = candidateForecast
    ? scoreWindow(hours, hour => SURFACE_CATEGORY[candidateForecast.hourly[hour - 8].trailSnow[trailIdx].surface], surface)
    : null;
  rows.push({ ...report, split: resortId === values['holdout-resort'] ? 'held-out resort' : day.split, forecastHours: hours,
    ...(prior?.model ? { reference: prior.model } : {}),
    model, simple: baseline, ...(values['compare-opening-energy'] && { openingEnergy: candidate }),
  });
}
const byResort = RESORT_LIST.map(({ id }) => {
  const resortRows = rows.filter(row => row.resortId === id);
  const splits = {};
  for (const split of new Set(resortRows.map(row => row.split).filter(Boolean))) {
    const samples = resortRows.filter(row => row.split === split);
    // Score both methods on the same observations, with a single outcome
    // per report. An uncertain time window does not become several labels.
    const paired = samples.filter(row => row.model.match !== null && row.simple.match !== null &&
      (!reference || typeof row.reference?.match === 'boolean'));
    splits[split] = { reports: samples.length, pairedDays: new Set(paired.map(row => row.date)).size,
      ambiguous: samples.length - paired.length, model: summarize(paired, 'model'), simple: summarize(paired, 'simple'),
      ...(reference ? { reference: summarize(paired, 'reference') } : {}) };
    if (values['compare-opening-energy']) {
      const comparison = paired.filter(row => typeof row.openingEnergy?.match === 'boolean');
      const headToHead = samples.filter(row => typeof row.model.match === 'boolean' &&
        typeof row.openingEnergy?.match === 'boolean' && (!reference || typeof row.reference?.match === 'boolean'));
      splits[split].openingEnergy = {
        pairedDays: new Set(comparison.map(row => row.date)).size,
        incomplete: paired.filter(row => !row.openingEnergy).length,
        ambiguous: paired.filter(row => row.openingEnergy?.match === null).length,
        current: summarize(comparison, 'model'),
        simple: summarize(comparison, 'simple'),
        candidate: summarize(comparison, 'openingEnergy'),
        headToHead: { current: summarize(headToHead, 'model'), candidate: summarize(headToHead, 'openingEnergy') },
      };
    }
  }
  return { resortId: id, reports: resortRows.length, unmatched: resortRows.filter(row => row.unmatched).length, splits };
});
console.log(JSON.stringify({ byResort, rows }, null, 2));

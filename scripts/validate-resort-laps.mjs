import { MAX_SKIERS } from '../src/sim/SkierSimulation.ts';
import { replayResortLap } from './lap-timing/resort.mjs';
import { reviewCourse } from './lap-timing/course.mjs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import publicMaps from '../config/public-resorts.json' with { type: 'json' };
import { writeReturnTable } from './lap-timing/return-table.mjs';
import { returnGeometry } from './resort-import/return-geometry.mjs';
import { validateGrid } from './resort-import/validate-grid.mjs';
import { networkDirectory } from '../src/sim/resorts/resortNetwork.ts';
import { DEFAULT_FORECAST_SCENARIOS, SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { importedProfile } from '../src/sim/resorts/importedResorts.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  staged: { type: 'string' }, all: { type: 'boolean' }, public: { type: 'boolean' },
  declared: { type: 'boolean' }, 'geometry-only': { type: 'boolean' }, diagnostics: { type: 'boolean' },
  crowd: { type: 'string' }, courses: { type: 'boolean' }, csv: { type: 'string' },
} });
const root = values.staged ? resolve(values.staged) : fileURLToPath(new URL('..', import.meta.url));
const readJson = async path => JSON.parse(await readFile(join(root, path), 'utf8'));
const read = path => readJson(join('public/resort-networks', path + '.json'));
const staged = values.staged ? await readJson('src/sim/resorts/generated/imported-resorts.json') : undefined;

function inventory(network) {
  const listed = networkDirectory(network).filter(entry => entry.listed);
  function counts(entries, kind) {
    const names = entries.filter(entry => entry.kind === kind);
    return { mapped: names.filter(entry => entry.features.length).length, listed: names.length };
  }
  const zones = [...new Set(listed.flatMap(entry => [...entry.zones]))].sort();
  return Object.fromEntries([null, ...zones].map(zone => {
    const entries = zone ? listed.filter(entry => entry.zones.has(zone)) : listed;
    return [zone ?? 'All areas', { trails: counts(entries, 'run'), lifts: counts(entries, 'lift') }];
  }));
}

const available = staged ? Object.keys(staged).filter(id => staged[id].capability === 'playable') : Object.keys(SIMULATOR_REGISTRY);
if ([values.all, values.public, positionals.length > 0].filter(Boolean).length > 1)
  throw Error('Choose --all, --public or explicit resort IDs.');
const ids = values.public ? publicMaps : values.all || (staged && !positionals.length) ? available.sort() : positionals;
if (!ids.length) throw Error('Supply resort IDs, --all or --public.');
const crowd = Number(values.crowd);
if (values.crowd !== undefined && (!Number.isInteger(crowd) || crowd < 2 || crowd > MAX_SKIERS)) throw Error('Crowd must be 2–' + MAX_SKIERS + ' riders.');
if (values.csv && (!values.declared || values.courses || values['geometry-only']))
  throw Error('CSV export requires --declared rider replays.');
const reports = [];
for (const id of ids) {
  if (!available.includes(id)) throw Error('Unknown playable resort ' + id);
  const resort = staged ? importedProfile(id, DEFAULT_FORECAST_SCENARIOS, staged) : SIMULATOR_REGISTRY[id];
  const [network, grid] = await Promise.all([read(id), read('terrain/' + id)]);
  const { terrain } = validateGrid(grid, network);
  if (values.courses) {
    const courses = (network.courses ?? []).map(course => reviewCourse(network, terrain, course, resort,
      values['geometry-only'] ? [] : [...new Set([1, 8, ...(crowd ? [crowd] : [])])]));
    reports.push({ id, courses, status: !courses.length ? 'unreviewed' : values['geometry-only'] ? 'geometry-checked' : 'replayed' });
    if (courses.some(c => !c.passed)) process.exitCode = 1;
    continue;
  }
  const geometry = returnGeometry(network, terrain);
  if (geometry.status === 'invalid') process.exitCode = 1;
  const areas = [];
  if (!values['geometry-only']) {
    for (const area of network.areas ?? []) {
      if (values.declared && !area.returnToLift) continue;
      try {
        const result = replayResortLap(network, terrain, area, resort, resort.regionId?.startsWith('mapped-'), {
          counts: values.crowd ? [...new Set([1, 8, crowd])] : [1, 8], diagnostics: values.diagnostics,
        });
        areas.push(result);
        if (!result.passed) process.exitCode = 1;
      } catch (error) {
        areas.push({ area: area.name, passed: false, error: error.message });
        process.exitCode = 1;
      }
    }
  }
  reports.push({ id, geometry, ...(values['geometry-only'] ? {} : { inventory: inventory(network), areas }) });
}
if (values.csv) await writeReturnTable(values.csv, reports);
console.log(JSON.stringify(reports, null, 2));

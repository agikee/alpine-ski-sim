import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import { basename, join, relative } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { runnerTimeout } from './runnerTimeout.ts';
import { buildOpenMeteoBatchUrl } from '../src/sim/liveResortFeed.ts';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { assessWeather } from '../scripts/resort-import/weather.mjs';

const fixtures = 'tests/fixtures/resort-import/pilots';
const registryDir = 'src/sim/resorts/generated';
const tempDirs = [];
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (path, data) => writeFile(path, JSON.stringify(data));
const importArgs = ['--disable-warning=ExperimentalWarning', '--experimental-transform-types', 'scripts/import-resort.mjs'];

async function expectPublishedAsset(path, staged) {
  const published = await readFile(path);
  if (staged.equals(published)) return;
  // System cosine libraries can differ by one floating-point step in this projection scale.
  // All projected vertices and the rest of the serialized map must still match.
  if (/^public\/resort-networks\/[^/]+\.json$/.test(path)) {
    const network = JSON.parse(staged);
    const reference = JSON.parse(published).metersPerDegreeLon;
    expect(Math.abs(network.metersPerDegreeLon - reference), path).toBeLessThanOrEqual(Number.EPSILON * reference);
    staged = Buffer.from(staged.toString().replace(
      '"metersPerDegreeLon":' + network.metersPerDegreeLon + ',', '"metersPerDegreeLon":' + reference + ',',
    ));
  }
  expect(staged.equals(published), path).toBe(true);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function fixtureDir() {
  const dir = await mkdtemp(join(tmpdir(), 'resort-import-test-'));
  tempDirs.push(dir);
  return dir;
}

function run({ id, manifest = 'config/resorts/' + id + '.json', snapshot = fixtures, output, extra = [] }) {
  const manifests = Array.isArray(manifest) ? manifest : [manifest];
  return JSON.parse(execFileSync(process.execPath, [...importArgs, ...manifests, '--snapshot', snapshot, '--output', output, ...extra],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}

it('checks the actual UTC offset at each forecast elevation even when the IANA zone name matches', async () => {
  const id = 'epic-fernie-alpine-resort-bc';
  const manifest = await read('config/resorts/' + id + '.json');
  const forecast = await read('tests/fixtures/resort-import/canadian-rockies/' + id + '.forecast.json');
  const assess = () => assessWeather(forecast, 'forecast', manifest, RESORT_REGISTRY[id], Date.parse(forecast.capturedAt));
  expect(assess().status).toBe('ready');
  forecast.data[1].utc_offset_seconds = -7 * 3600;
  expect(assess()).toMatchObject({ status: 'invalid', reason: 'Forecast UTC offset does not match the resort clock' });
});

it('extracts a deterministic map subset and excludes a neighboring resort on the same operator feed', async () => {
  const root = await fixtureDir();
  const snapshot = 'tests/fixtures/resort-import/pass-expansion';
  const id = 'ikon-snq-alp';
  const manifest = 'config/resorts/' + id + '.json';
  for (const name of ['first', 'second']) {
    const pin = join(root, name);
    execFileSync('python3', ['scripts/extract-resort-snapshot.py', '--snapshot', snapshot, '--output', pin, manifest]);
    for (const suffix of ['inventory.json', 'forecast.json', 'point-weather.json', 'terrarium.json.gz']) {
      await copyFile(join(snapshot, id + '.' + suffix), join(pin, id + '.' + suffix));
    }
  }
  for (const name of ['areas', 'runs', 'lifts']) {
    const file = name + '.geojson.gz';
    expect(await readFile(join(root, 'first', file))).toEqual(await readFile(join(root, 'second', file)));
  }
  const output = join(root, 'import');
  expect(run({ id, snapshot: join(root, 'first'), output }).capability).toBe('playable');
  const atlas = join('public/resort-networks', id + '.json');
  const isolated = await read(join(output, atlas));
  expect(isolated).toEqual(await read(atlas));
  expect(new Set(isolated.listings.map(row => row[2]))).toEqual(new Set(['Alpental']));
  expect(isolated.features.some(row => row.name === 'Pacific Crest')).toBe(false);
});

it('rediscovers the connected Tremblant lap from pinned survey vertices and operator trail names', async () => {
  const id = 'ikon-trb';
  const network = await read('public/resort-networks/' + id + '.json');
  const area = network.areas.find(row => row.name === network.defaultArea);
  const candidates = JSON.parse(execFileSync('python3', ['scripts/discover-resort-laps.py', '--snapshot',
    'tests/fixtures/resort-import/connected', '--lift', area.liftId, 'config/resorts/' + id + '.json'], { encoding: 'utf8' }));
  const [chair] = candidates[id];
  expect(chair.liftId).toBe(area.liftId);
  expect(chair.options.some(option => JSON.stringify(option.sections) === JSON.stringify(area.descent.sections))).toBe(true);
});

it('rejects a surveyed gap even when both sides round to the same atlas metre', async () => {
  const source = 'tests/fixtures/resort-import/connected';
  const changed = await fixtureDir();
  for (const name of ['areas.geojson.gz', 'lifts.geojson.gz', 'snapshot.json']) {
    await copyFile(join(source, name), join(changed, name));
  }
  const lines = gunzipSync(await readFile(join(source, 'runs.geojson.gz'))).toString('utf8').split('\n');
  let shifted = false;
  const edited = lines.map(line => {
    if (!line.includes('"Rigodon"')) return line;
    const feature = JSON.parse(line.replace(/,$/, ''));
    // Move this trail's side of the junction by less than one centimetre.
    if (feature.properties.name !== 'Rigodon' || feature.geometry.type !== 'LineString') return line;
    feature.geometry.coordinates[0][0] += 0.00000001;
    shifted = true;
    return JSON.stringify(feature) + (line.endsWith(',') ? ',' : '');
  });
  expect(shifted).toBe(true);
  await writeFile(join(changed, 'runs.geojson.gz'), gzipSync(edited.join('\n')));
  expect(() => run({ id: 'ikon-trb', snapshot: changed, output: join(changed, 'output') })).toThrow('source coordinates do not meet');
});

it('replays both pilots byte for byte and preserves their published map IDs', async () => {
  const output = await fixtureDir();
  const ids = ['cypress-bc', 'zao-onsen-jp'];
  const reports = ids.map(id => run({ id, output }));
  for (const report of reports) {
    expect(report.capability).toBe('playable');
    expect(report.weather.alpine.status).toBe('ready');
    expect(report.weather.directory.status).toBe('ready');
    expect(report.operatorInventory.unmatched.length).toBeGreaterThan(0);
  }
  const assets = ids.flatMap(id => [
    'public/resort-networks/' + id + '.json', 'public/resort-networks/terrain/' + id + '.json',
  ]).concat('src/sim/resorts/sectors/zao-onsen-jp.ts');
  const paths = assets.concat(ids.map(id => 'config/resorts/reports/' + id + '.json'),
    ...['sector-importers.ts', 'sector-specs.ts', 'imported-resorts.json'].map(name => join(registryDir, name)));
  const first = await Promise.all(paths.map(async path => {
    const staged = await readFile(join(output, path));
    if (assets.includes(path)) await expectPublishedAsset(path, staged);
    return staged;
  }));
  ids.forEach(id => run({ id, output }));
  await Promise.all(paths.map(async (path, index) => {
    expect((await readFile(join(output, path))).equals(first[index]), path).toBe(true);
  }));
  const params = new URL(buildOpenMeteoBatchUrl(ids.map(id => RESORT_REGISTRY[id]))).searchParams;
  expect(params.get('longitude').split(',').slice(0, 2)).toEqual(['-123.2036', '-123.1964']);
  expect(params.get('elevation')).toBe('910,1440,780,1661');
});

it('replays the full directory and all published maps from the shared snapshot', async () => {
  const output = await fixtureDir();
  const snapshot = 'tests/fixtures/resort-import/full-catalog';
  const manifest = (await readdir('config/resorts')).filter(file => file.endsWith('.json')).sort()
    .map(file => join('config/resorts', file));
  const expansions = [];
  for (const cohort of ['colorado', 'keystone', 'utah', 'vail-arapahoe', 'rockies', 'cascades', 'pass-expansion', 'canadian-rockies', 'connected', 'aspen']) {
    const snapshot = join('tests/fixtures/resort-import', cohort);
    const manifest = (await readdir(snapshot)).filter(file => file.endsWith('.inventory.json'))
      .map(file => join('config/resorts', file.replace('.inventory.json', '.json')));
    expansions.push({ manifest, snapshot });
  }
  const directoryCohorts = [['bonus-destinations', 'bonus'], ['pass-members', 'pass-members'], ['south-korea', 'south-korea']];
  const extraDirectories = directoryCohorts.map(([name]) => 'config/resorts/' + name + '.json');
  const promoted = expansions.flatMap(cohort => cohort.manifest);
  const cohorts = [
    { manifest: manifest.filter(file => !extraDirectories.includes(file) && !promoted.includes(file)), snapshot },
    ...expansions,
    ...directoryCohorts.map(([name, cohort]) => ({ manifest: ['config/resorts/' + name + '.json'], snapshot: 'tests/fixtures/resort-import/' + cohort })),
  ];
  async function replay() {
    const results = [];
    for (const cohort of cohorts) {
      await setImmediate(); // Allow worker messages between synchronous imports into the same directory.
      results.push(run({ ...cohort, output }));
    }
    return results.flat();
  }
  const reports = await replay();
  expect(reports).toHaveLength(287);
  expect(reports.filter(report => report.capability === 'playable')).toHaveLength(55);
  expect(reports.filter(report => report.capability === 'weather-only')).toHaveLength(232);
  expect(reports.every(report => report.weather.directory.status === 'ready')).toBe(true);
  const registry = join(registryDir, 'imported-resorts.json');
  const records = await read(join(output, registry));
  for (const row of await read(join(snapshot, 'catalog-baseline.json'))) {
    const file = join('config/resorts', row.id + '.json');
    const expected = promoted.includes(file) ? { ...row, region: (await read(file)).region.id } : row;
    if (row.id === 'ikon-mnyp') {
      const { localName, aliases, subdivision, ...original } = records[row.id].catalog;
      expect(original).toEqual(expected);
      expect([localName, aliases, subdivision]).toEqual(['모나 용평', ['모나용평', '용평리조트', 'Yongpyeong'], 'Gangwon']);
    } else expect(records[row.id].catalog).toEqual(expected);
  }
  const playable = reports.filter(report => report.capability === 'playable');
  expect(playable.every(report => report.weather.alpine.status === 'ready')).toBe(true);
  const assets = playable.flatMap(({ id }) => [
    'public/resort-networks/' + id + '.json', 'public/resort-networks/terrain/' + id + '.json',
  ]).concat(['furano-jp', 'zao-onsen-jp', ...promoted.map(path => basename(path, '.json'))].map(id => 'src/sim/resorts/sectors/' + id + '.ts'));
  const files = assets.concat('config/resorts/reports/forecast-only.json', ...playable.map(({ id }) => 'config/resorts/reports/' + id + '.json'),
    registry, join(registryDir, 'sector-importers.ts'), join(registryDir, 'sector-specs.ts'));
  const first = await Promise.all(files.map(async path => {
    const staged = await readFile(join(output, path));
    await expectPublishedAsset(path, staged);
    return staged;
  }));
  await replay();
  await Promise.all(files.map(async (path, index) => {
    expect((await readFile(join(output, path))).equals(first[index]), path).toBe(true);
  }));
}, runnerTimeout(30_000, 90_000));

it('extracts the configured operator inventory for a new resort and reports an unavailable feed', async () => {
  const cache = await fixtureDir();
  const manifest = { id: 'new-resort', operations: { provider: 'vail', url: 'https://example.org/terrain' } };
  const path = join(cache, 'new-resort.txt');
  const payload = { GroomingAreas: [{ Name: 'Mountain', Trails: [{ Name: 'Scout', IsOpen: false }] }],
    Lifts: [{ Name: 'Ranger', Mountain: 'Mountain', Status: 'Closed' }] };
  const extract = () => execFileSync('python3', ['scripts/resort_inventories.py', '--cache', cache], {
    input: JSON.stringify(manifest), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  await writeFile(path, 'FR.TerrainStatusFeed = ' + JSON.stringify(payload, null, 2) + ';');
  expect(JSON.parse(extract())).toEqual({ sources: [manifest.operations.url],
    listings: [['lift', 'Ranger', 'Mountain'], ['run', 'Scout', 'Mountain']] });
  await writeFile(path, '<html>Temporarily unavailable</html>');
  expect(extract).toThrow(/did not provide its terrain inventory/);
});

it('keeps an explicitly forecast-only listing when its provider snapshot is missing', async () => {
  const output = await fixtureDir();
  const pinDir = await fixtureDir();
  const manifest = join(pinDir, 'batch.json');
  const entries = (await read('config/resorts/forecast-only.json')).slice(0, 2);
  await Promise.all([
    write(manifest, entries),
    write(join(pinDir, 'snapshot.json'), { version: 1, asOf: '2026-11-24T12:00:00Z' }),
  ]);
  const reports = run({ manifest, snapshot: pinDir, output });
  expect(reports).toHaveLength(entries.length);
  for (const report of reports) {
    expect(report).toMatchObject({ capability: 'weather-only', map: { status: 'not-requested' },
      weather: { directory: { status: 'missing' } } });
  }
  const registry = join(output, registryDir, 'imported-resorts.json');
  const before = await read(registry);
  for (const { id } of entries) {
    expect(before[id].catalog.id).toBe(id);
    expect(before[id].profile).toBeUndefined();
  }
  await write(manifest, [...entries, entries[0]]);
  expect(() => run({ manifest, snapshot: pinDir, output })).toThrow(/Duplicate resort ID/);
  expect(await read(registry)).toEqual(before);
});

it('registers a weather-only destination and reports stale weather and observations separately', async () => {
  const output = await fixtureDir();
  const pinDir = await fixtureDir();
  const id = 'weather-only-fixture';
  const { map, station, ...config } = await read('config/resorts/cypress-bc.json');
  const manifest = join(pinDir, 'manifest.json');
  const snapshot = await read(join(fixtures, 'snapshot.json'));
  delete snapshot.map;
  await Promise.all([
    write(manifest, { ...config, id, name: 'Weather Only Fixture', region: { ...config.region, id: 'fixture_region' } }),
    write(join(pinDir, 'snapshot.json'), snapshot),
    copyFile(join(fixtures, 'cypress-bc.point-weather.json'), join(pinDir, id + '.point-weather.json')),
    write(join(pinDir, id + '.observations.json'), { observations: [
      { kind: 'operator', source: 'https://example.test/operator', observedAt: '2026-11-22T13:00:00Z' },
      { kind: 'firsthand', source: 'https://example.test/report/1', observedAt: '2026-11-24T10:00:00Z' },
    ] }),
  ]);
  const report = run({ id, manifest, snapshot: pinDir, output });
  expect(report).toMatchObject({ capability: 'weather-only', map: { status: 'missing' }, simulation: { status: 'missing' },
    weather: { alpine: { status: 'missing' }, directory: { status: 'ready' } },
    observations: { status: 'ready', observations: [{ status: 'stale' }, { status: 'recent' }] } });
  const generated = join(output, registryDir);
  const record = (await read(join(generated, 'imported-resorts.json')))[id];
  expect(record.catalog).toMatchObject({ id, region: 'fixture_region' });
  expect(record.profile).toBeUndefined();
  expect(await readFile(join(generated, 'sector-importers.ts'), 'utf8')).not.toContain(id);
  await expect(readFile(join(output, 'public/resort-networks', id + '.json'))).rejects.toMatchObject({ code: 'ENOENT' });

  await write(join(pinDir, 'snapshot.json'), { ...snapshot, asOf: '2026-11-26T12:00:00Z' });
  const stale = run({ id, manifest, snapshot: pinDir, output, extra: ['--dry-run'] });
  expect(stale).toMatchObject({ capability: 'unavailable', weather: { directory: { status: 'stale' } }, observations: { status: 'stale' } });
  expect((await read(join(generated, 'imported-resorts.json')))[id]).toEqual(record);
});

it('prefers a complete higher-resolution grid, falls back on partial coverage, and protects an existing resort', async () => {
  const output = await fixtureDir();
  const pinDir = await fixtureDir();
  const id = 'cypress-bc';
  await Promise.all(['snapshot.json', 'areas.geojson', 'runs.geojson', 'lifts.geojson', id + '.terrarium.json']
    .map(name => copyFile(join(fixtures, name), join(pinDir, name))));
  const grid = await read(join(pinDir, id + '.terrarium.json'));
  const cols = 2 * grid.cols - 1, rows = 2 * grid.rows - 1;
  const doubled = Buffer.alloc(cols * rows * 2);
  const original = Buffer.from(grid.elevations, 'base64');
  for (let i = 0; i < cols * rows; i++) {
    const old = grid.cols * Math.floor(Math.floor(i / cols) / 2) + Math.floor((i % cols) / 2);
    doubled.writeInt16LE(original.readInt16LE(old * 2), i * 2);
  }
  const local = { source: 'https://example.test/terrain', capturedAt: '2026-11-23',
    grid: { ...grid, cols, rows, step: grid.step / 2, elevations: doubled.toString('base64') } };
  const path = join(pinDir, id + '.local-terrain.json');
  await write(path, local);
  expect(run({ id, snapshot: pinDir, output }).terrain).toMatchObject({ kind: 'local-terrain', stepM: 16, localTerrain: 'ready' });

  await write(path, { ...local, grid: { ...local.grid, margin: 100 } });
  const fallback = run({ id, snapshot: pinDir, output });
  expect(fallback.terrain).toMatchObject({ kind: 'terrarium', stepM: 32, localTerrain: 'invalid' });
  expect(fallback.issues[0]).toMatch(/does not cover the atlas/);

  await rm(join(pinDir, id + '.terrarium.json'));
  expect(() => run({ id, snapshot: pinDir, output })).toThrow(/Existing assets were preserved/);
  expect(await read(join(output, 'config/resorts/reports', id + '.json'))).toEqual(fallback);
});

it('bakes a new playable resort from a map area without a handwritten profile or sector', async () => {
  const output = await fixtureDir();
  const snapshot = await fixtureDir();
  const config = await read('config/resorts/cypress-bc.json');
  const id = 'new-area-fixture';
  const manifest = join(snapshot, 'manifest.json');
  const source = id => ({ type: 'openstreetmap', id });
  const area = { type: 'Feature', properties: { id: 'area-fixture', sources: [source('way/1')] }, geometry: null };
  const base = [-123.20, 49.40], summit = [-123.195, 49.406];
  const feature = (id, type, coordinates) => ({
    type: 'Feature',
    properties: { id, name: id, type, status: 'operating', uses: ['downhill'], difficulty: 'easy', liftType: 'chair_lift',
      sources: [source(type === 'run' ? 'way/2' : 'way/3')], skiAreas: [{ properties: { id: 'area-fixture' } }] },
    geometry: { type: 'LineString', coordinates },
  });
  const geojson = row => '{"type":"FeatureCollection","features":[\n' + JSON.stringify(row) + '\n]}\n';
  const cols = 64, rows = 80, step = 32, margin = 768;
  const depth = Buffer.alloc(cols * rows * 2);
  for (let i = 0; i < cols * rows; i++) depth.writeInt16LE(1290 - 6 * Math.floor(i / cols), 2 * i);
  await Promise.all([
    write(manifest, { ...config, id, name: 'New Area Fixture', map: { areaIds: ['way/1'] }, simulation: undefined }),
    copyFile(join(fixtures, 'snapshot.json'), join(snapshot, 'snapshot.json')),
    writeFile(join(snapshot, 'areas.geojson'), geojson(area)),
    writeFile(join(snapshot, 'runs.geojson'), geojson(feature('Mapped Run', 'run', [summit, [-123.197, 49.403], base]))),
    writeFile(join(snapshot, 'lifts.geojson'), geojson(feature('Fixture Lift', 'lift', [base, summit]))),
    write(join(snapshot, id + '.terrarium.json'), { origin: [base[0], summit[1]], cols, rows, step, margin, elevations: depth.toString('base64') }),
  ]);
  const result = run({ id, manifest, snapshot, output });
  expect(result).toMatchObject({ capability: 'playable', simulation: { sector: id + '-default', source: 'atlas' },
    weather: { alpine: { status: 'missing' } } });
  const records = await read(join(output, registryDir, 'imported-resorts.json'));
  expect(records[id].profile).toMatchObject({ id, westTrailName: 'Mapped Run', modeledPodLabel: 'Fixture Lift' });
  expect(await readFile(join(output, registryDir, 'sector-importers.ts'), 'utf8')).toContain("() => import('../sectors/" + id + ".ts')");
});

it('stops a multi-batch capture on a quota response and preserves the prior weather pins', async () => {
  const dir = await fixtureDir(), pin = join(dir, 'point-weather.json');
  const input = (await read('config/resorts/forecast-only.json')).slice(0, 25);
  const prior = await read('tests/fixtures/resort-import/full-catalog/point-weather.json');
  await write(pin, Object.fromEntries(input.map(row => [row.id, prior[row.id]])));
  const before = await readFile(pin);
  await write(join(dir, 'snapshot.json'), { version: 1, asOf: '2026-11-23' });
  const manifest = join(dir, 'destinations.json');
  await write(manifest, input);
  const calls = join(dir, 'calls');
  const hook = join(dir, 'limit.mjs');
  await writeFile(hook, `import { appendFileSync } from 'node:fs';
    globalThis.fetch = async () => { appendFileSync(${JSON.stringify(calls)}, 'x');
      return new Response(null, { status: 429, headers: { 'Retry-After': '7200' } }); };`);
  const result = execFileSync(process.execPath, ['--import', hook, ...importArgs, manifest, '--capture', '--snapshot', dir, '--output', join(dir, 'out')],
    { encoding: 'utf8' });
  const reports = JSON.parse(result);
  expect(await readFile(calls, 'utf8')).toBe('x');
  expect(await readFile(pin)).toEqual(before);
  expect(reports).toHaveLength(25);
  expect(reports.every(row => row.issues.some(message => message.includes('HTTP 429. Retry at')))).toBe(true);
});


it('reports an unreachable declared route in a dry run and preserves the prior map on import', async () => {
  const id = 'zao-onsen-jp';
  const output = await fixtureDir();
  const sourceDir = await mkdtemp(join(process.cwd(), '.route-check-test-'));
  tempDirs.push(sourceDir);
  const coverage = await read('scripts/japan-network-coverage.json');
  coverage[id].areas.find(area => area.name === 'Juhyo Summit').returnToLift = true;
  const source = join(sourceDir, 'coverage.json');
  await write(source, coverage);
  const manifest = await read('config/resorts/' + id + '.json');
  manifest.map.coverageFile = relative(process.cwd(), source);
  const path = join(output, 'manifest.json');
  await write(path, manifest);
  const initial = run({ id, output });
  expect(initial.returnRoutes.status).toBe('geometry-checked');
  const audit = run({ manifest: path, output, extra: ['--dry-run'] });
  expect(audit.returnRoutes).toMatchObject({ status: 'invalid' });
  expect(audit.returnRoutes.areas.find(a => a.name === 'Juhyo Summit').issues).toContain('unreachable-base');
  expect(() => run({ manifest: path, output })).toThrow(/Juhyo Summit.*unreachable-base/);
  const saved = await read(join(output, 'config/resorts/reports', id + '.json'));
  expect(saved).toEqual(initial);
});

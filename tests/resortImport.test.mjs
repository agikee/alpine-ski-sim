import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildOpenMeteoBatchUrl } from '../src/sim/liveResortFeed.ts';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

const fixtures = 'tests/fixtures/resort-import/pilots';
const registryDir = 'src/sim/resorts/generated';
const tempDirs = [];
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (path, data) => writeFile(path, JSON.stringify(data));
const importArgs = ['--disable-warning=ExperimentalWarning', '--experimental-transform-types', 'scripts/import-resort.mjs'];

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
    if (assets.includes(path)) expect(staged.equals(await readFile(path)), path).toBe(true);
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
  const reports = run({ manifest, snapshot, output });
  expect(reports).toHaveLength(238);
  expect(reports.filter(report => report.capability === 'playable')).toHaveLength(12);
  expect(reports.filter(report => report.capability === 'weather-only')).toHaveLength(226);
  expect(reports.every(report => report.weather.directory.status === 'ready')).toBe(true);
  const registry = join(registryDir, 'imported-resorts.json');
  const records = await read(join(output, registry));
  for (const row of await read(join(snapshot, 'catalog-baseline.json'))) {
    expect(records[row.id].catalog).toEqual(row);
  }
  const playable = reports.filter(report => report.capability === 'playable');
  expect(playable.every(report => report.weather.alpine.status === 'ready')).toBe(true);
  const assets = playable.flatMap(({ id }) => [
    'public/resort-networks/' + id + '.json', 'public/resort-networks/terrain/' + id + '.json',
  ]).concat(['furano-jp', 'zao-onsen-jp'].map(id => 'src/sim/resorts/sectors/' + id + '.ts'));
  const files = assets.concat('config/resorts/reports/forecast-only.json', ...playable.map(({ id }) => 'config/resorts/reports/' + id + '.json'),
    registry, join(registryDir, 'sector-importers.ts'), join(registryDir, 'sector-specs.ts'));
  const first = await Promise.all(files.map(async path => {
    const staged = await readFile(join(output, path));
    expect(staged.equals(await readFile(path)), path).toBe(true);
    return staged;
  }));
  run({ manifest, snapshot, output });
  await Promise.all(files.map(async (path, index) => {
    expect((await readFile(join(output, path))).equals(first[index]), path).toBe(true);
  }));
}, 30_000);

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

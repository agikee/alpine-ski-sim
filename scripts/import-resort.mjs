import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { check, directoryRow, httpsUrl, profileFromManifest, timestamp, validateManifest } from './resort-import/manifest.mjs';
import { fileDigest, json, optionalJson, pinnedFile, replaceFiles } from './resort-import/files.mjs';
import { assessWeather, captureWeatherBatch } from './resort-import/weather.mjs';
import { bakeDefaultSector, importMaps, unmatchedInventory } from './resort-import/maps.mjs';
import { buildTerrariumGrid, TERRARIUM } from './resort-import/terrain.mjs';
import { returnGeometry, checkDeclaredGeometry } from './resort-import/return-geometry.mjs';
import { measureCourse } from '../src/sim/resorts/networkSector.ts';
import { validateGrid } from './resort-import/validate-grid.mjs';
import { inventoryCoverage, observationsCoverage } from './resort-import/evidence.mjs';
import { prepareSnapshot } from './resort-import/snapshot.mjs';
import { sectorRegistrations } from './resort-import/sector-registrations.mjs';
import { renderPassTracker, trackerFile } from './pass-resort-tracker.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  snapshot: { type: 'string' }, output: { type: 'string' }, 'dry-run': { type: 'boolean' }, capture: { type: 'boolean' },
} });

async function main() {
  check(positionals.length && values.snapshot && !(values.capture && values['dry-run']),
    'Usage: pnpm resort:import <manifest.json> [...] --snapshot <dir> [--dry-run | --capture] [--output <dir>]');
  const manifests = [];
  const seen = new Set();
  for (const file of positionals) {
    const path = resolve(file);
    const raw = await optionalJson(path);
    check(raw, 'Resort manifest not found: ' + file);
    for (const row of Array.isArray(raw) ? raw : [raw]) {
      const manifest = validateManifest(row);
      check(!seen.has(manifest.id), 'Duplicate resort ID: ' + manifest.id);
      seen.add(manifest.id);
      manifests.push(manifest);
    }
  }
  check(manifests.length, 'No resort manifests found');
  const pinDir = resolve(values.snapshot);
  const snapshotPath = join(pinDir, 'snapshot.json');
  let snapshot = await prepareSnapshot(pinDir, manifests.some(manifest => manifest.map), values.capture);
  check(snapshot?.version === 1 && timestamp(snapshot.asOf), 'Expected a version 1 source snapshot');
  if (snapshot.catalog) {
    const { reviewedAt, sources } = snapshot.catalog;
    check(timestamp(reviewedAt) <= timestamp(snapshot.asOf) && Array.isArray(sources) && sources.every(httpsUrl),
      'Invalid catalog provenance');
  }
  const pointPath = join(pinDir, 'point-weather.json');
  const pointPins = await optionalJson(pointPath) ?? {};
  const weatherErrors = new Map();
  if (values.capture) {
    let limit, pointChanged = false;
    function noteWeatherIssue(id, kind, message) {
      const issues = weatherErrors.get(id) ?? [];
      issues.push(kind + ': ' + message);
      weatherErrors.set(id, issues);
    }
    for (const kind of ['forecast', 'point-weather']) {
      const targets = kind === 'forecast' ? manifests.filter(row => row.kind !== 'forecast-only') : manifests;
      // Open-Meteo accepts at most 20 locations in these requests. Each alpine resort needs two.
      const size = kind === 'forecast' ? 10 : 20;
      for (let start = 0; start < targets.length; start += size) {
        const batch = targets.slice(start, start + size);
        let captured;
        try {
          if (limit) throw limit;
          const rows = batch.map(row => kind === 'forecast' ? profileFromManifest(row) : directoryRow(row));
          captured = await captureWeatherBatch(rows, kind);
        } catch (error) {
          if (error.retryAtMs) limit = error;
          for (const { id } of batch) noteWeatherIssue(id, kind, error.message);
          continue;
        }
        const files = new Map();
        for (const row of batch) {
          const pin = captured[row.id];
          const profile = kind === 'forecast' ? profileFromManifest(row) : undefined;
          const evidence = assessWeather(pin, kind, row, profile, Date.now());
          if (evidence.status !== 'ready') {
            noteWeatherIssue(row.id, kind, evidence.reason ?? evidence.status);
            continue;
          }
          if (row.kind === 'forecast-only') {
            pointPins[row.id] = pin;
            pointChanged = true;
          } else files.set(join(pinDir, row.id + '.' + kind + '.json'), json(pin));
        }
        await replaceFiles(files);
      }
    }
    if (pointChanged) await replaceFiles(new Map([[pointPath, json(pointPins)]]));
  }
  const scratch = await mkdtemp(join(tmpdir(), 'alpine-resort-import-'));
  try {
    const inventoryErrors = new Map();
    if (values.capture) {
      for (const manifest of manifests) {
        const path = join(pinDir, manifest.id + '.inventory.json');
        if (!manifest.map || !manifest.operations || await optionalJson(path)) continue;
        try {
          const names = JSON.parse(execFileSync('python3', [join(root, 'scripts/resort_inventories.py'), '--cache', scratch], {
            input: json(manifest), encoding: 'utf8', timeout: 45_000, stdio: ['pipe', 'pipe', 'pipe'],
          }));
          const pin = { ...names, capturedAt: new Date().toISOString() };
          inventoryCoverage(pin, Date.now());
          await replaceFiles(new Map([[path, json(pin)]]));
        } catch (error) { inventoryErrors.set(manifest.id, error.stderr?.trim() || error.code || 'Provider inventory unavailable'); }
      }
    }
    const maps = await importMaps(root, snapshot, pinDir, manifests, scratch);
    const prepared = [];
    for (const manifest of manifests) {
      const entry = await processResort({ manifest, pinDir, snapshot, map: maps.get(manifest.id), pointPins, weatherErrors });
      if (inventoryErrors.has(manifest.id)) entry.dataIssues.push('operator inventory: ' + inventoryErrors.get(manifest.id));
      prepared.push(entry);
    }
    if (values.capture) {
      snapshot = { ...snapshot, asOf: new Date().toISOString() };
      await writeFile(snapshotPath, json(snapshot));
    }
    const results = prepared.map(entry => summarizeResort(entry, snapshot));
    if (!values['dry-run']) await publish(values.output ? resolve(values.output) : root, results);
    const reports = results.map(entry => entry.report);
    console.log(json(reports.length === 1 ? reports[0] : reports).trimEnd());
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function processResort({ manifest, pinDir, snapshot, map, pointPins, weatherErrors }) {
  const { id } = manifest;
  const pinPath = name => join(pinDir, id + '.' + name + '.json');
  const [operator, observationPins] = await Promise.all([optionalJson(pinPath('inventory')), optionalJson(pinPath('observations'))]);
  const { network, coverage } = map ?? { coverage: { status: 'missing', areaIds: manifest.map?.areaIds ?? [] } };
  const dataIssues = weatherErrors.get(id) ?? [];
  const catalog = directoryRow(manifest);
  const forecastOnly = manifest.kind === 'forecast-only';
  const terrain = coverage.status === 'ready' ? await importTerrain(pinPath, network, snapshot, dataIssues) : undefined;
  if (terrain?.coverage.kind === 'local-terrain') {
    const { source, attribution } = terrain.coverage;
    network.terrainSource = { url: source, name: attribution };
  }
  let sector;
  let authoredSectorSha;
  if (terrain?.grid) {
    if (manifest.map.existingSector) {
      const file = join(root, 'src/sim/resorts/sectors', id + '.ts');
      await access(file);
      sector = (await import(pathToFileURL(file))).default;
      check(sector.resortId === id && sector.trails?.length && sector.lift, 'Existing sector does not match ' + id);
      authoredSectorSha = await fileDigest(file);
    } else {
      sector = bakeDefaultSector(network, terrain.terrain, manifest);
    }
  }
  if (!sector && coverage.status === 'ready') dataIssues.push(terrain?.grid
    ? 'No default lift and rated run with verified station access'
    : 'No complete atlas terrain grid');
  const profile = forecastOnly ? undefined : profileFromManifest(manifest, sector);
  const forecastPin = forecastOnly ? undefined : await optionalJson(pinPath('forecast'));
  const pointPin = (forecastOnly ? pointPins[id] : undefined) ?? await optionalJson(pinPath('point-weather')) ?? pointPins[id];
  return { manifest, catalog, forecastOnly, network, coverage, terrain, sector, authoredSectorSha, profile, forecastPin, pointPin,
    operator, observationPins, dataIssues };
}

function summarizeResort(input, snapshot) {
  const { manifest, catalog, forecastOnly, network, coverage, terrain, sector, authoredSectorSha, profile, forecastPin, pointPin,
    operator, observationPins, dataIssues } = input;
  const { id, pickerOrder, region, station, operations, officialStatusPageUrl } = manifest;
  const asOf = timestamp(snapshot.asOf);
  const forecast = forecastOnly ? { status: 'not-requested' } : assessWeather(forecastPin, 'forecast', manifest, profile, asOf);
  const pointWeather = assessWeather(pointPin, 'point-weather', manifest, profile, asOf);
  const capability = sector ? 'playable' : forecastOnly || pointWeather.status === 'ready' ? 'weather-only' : 'unavailable';
  const routeChecks = sector && returnGeometry(network, terrain.terrain);
  const courses = terrain?.terrain && network?.courses?.map(course => {
    const { sections, meters, namedMeters, gaps } = measureCourse(network, terrain.terrain, course);
    return { name: course.name, publishedMeters: course.publishedMeters, source: course.source, sections, meters, namedMeters, gaps };
  });
  const report = {
    id, asOf: snapshot.asOf, capability,
    ...(snapshot.catalog && { catalog: snapshot.catalog }),
    ...(routeChecks && { returnRoutes: routeChecks }),
    ...(courses?.length && { courses }),
    map: forecastOnly ? { status: 'not-requested' } : coverage,
    terrain: terrain?.coverage ?? { status: forecastOnly ? 'not-requested' : 'missing' },
    simulation: sector ? { status: 'ready', sector: sector.podId,
      ...(authoredSectorSha ? { source: 'authored-sector', sha256: authoredSectorSha } : { source: 'atlas' }) } : { status: forecastOnly ? 'not-requested' : 'missing' },
    weather: { alpine: forecast, directory: pointWeather },
    operatorInventory: { ...inventoryCoverage(operator, asOf), unmatched: unmatchedInventory(network, operator) },
    observations: observationsCoverage(observationPins, asOf),
    station: manifest.station ?? null,
    ...(operations && { operations }),
    ...(officialStatusPageUrl && { officialStatusPageUrl }),
    issues: dataIssues.sort(),
  };
  const record = { capability, region, ...(capability !== 'unavailable' && { catalog }),
    ...(sector && { profile, station, pickerOrder, operations, ...(officialStatusPageUrl && { officialStatusPageUrl }) }) };
  return { manifest, report, record, network, grid: terrain?.grid, sector };
}

async function importTerrain(pinPath, network, snapshot, issues) {
  const candidates = [];
  let preferredStatus = 'missing';
  for (const kind of ['local-terrain', 'terrarium']) {
    const path = await pinnedFile(pinPath(kind));
    if (!path) continue;
    const input = await optionalJson(path);
    try {
      const source = kind === 'terrarium' ? TERRARIUM : input.source;
      const capturedAt = input.capturedAt ?? (kind === 'terrarium' ? snapshot.map.capturedAt : undefined);
      check(httpsUrl(source) && timestamp(capturedAt) <= (values.capture ? Date.now() : timestamp(snapshot.asOf)), 'Invalid terrain provenance');
      const validated = validateGrid(input.grid ?? input, network);
      const attribution = input.attribution?.trim() || new URL(source).hostname;
      if (kind === 'local-terrain') preferredStatus = 'ready';
      candidates.push({ ...validated, coverage: { status: 'ready', kind, source: new URL(source).href, capturedAt,
        ...(kind === 'local-terrain' && { attribution }),
        stepM: validated.grid.step, sha256: await fileDigest(path) } });
    } catch (error) {
      if (kind === 'local-terrain') preferredStatus = 'invalid';
      issues.push(kind + ': ' + error.message);
    }
  }
  const selected = candidates.sort((a, b) => a.grid.step - b.grid.step)[0];
  if (selected) return { ...selected, coverage: { ...selected.coverage, localTerrain: preferredStatus } };
  if (values.capture) {
    try {
      const grid = await buildTerrariumGrid(network);
      const capturedAt = new Date().toISOString();
      const path = pinPath('terrarium');
      await writeFile(path, json({ capturedAt, grid }));
      return { ...validateGrid(grid, network), coverage: { status: 'ready', kind: 'terrarium', source: TERRARIUM,
        capturedAt, stepM: grid.step, sha256: await fileDigest(path), localTerrain: preferredStatus } };
    } catch (error) { issues.push('terrarium: ' + error.message); }
  }
  return { coverage: { status: 'missing', localTerrain: preferredStatus } };
}

async function publish(dest, results) {
  const registryDir = join(dest, 'src/sim/resorts/generated');
  const registryPath = join(registryDir, 'imported-resorts.json');
  await mkdir(registryDir, { recursive: true });
  const lock = join(registryDir, '.resort-import-lock');
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another import holds ' + lock);
    throw error;
  }
  try {
    const records = await optionalJson(registryPath) ?? {};
    const files = new Map();
    const batchReportsPath = join(dest, 'config/resorts/reports/forecast-only.json');
    const batchReports = await optionalJson(batchReportsPath) ?? {};
    let updateBatchReports = false;
    for (const { manifest, report, record, network, grid, sector } of results) {
      const { id } = manifest;
      if (report.returnRoutes) checkDeclaredGeometry(id, report.returnRoutes);
      if (!record.profile && (records[id]?.profile || (!values.output && Object.hasOwn(RESORT_REGISTRY, id)))) {
        throw new Error(id + ': refresh would replace a playable resort. Existing assets were preserved. Run with --dry-run for coverage.');
      }
      if (report.issues.some(issue => issue.startsWith('operator inventory: '))) {
        const previous = await optionalJson(join(dest, 'config/resorts/reports', id + '.json'));
        if (previous?.operatorInventory?.listings) {
          throw new Error(id + ': ' + report.issues.join(' / ') + '. Kept the existing resort and its inventory.');
        }
      }
      records[id] = record;
      if (sector) {
        const atlas = join(dest, 'public/resort-networks');
        files.set(join(atlas, id + '.json'), JSON.stringify(network) + '\n');
        files.set(join(atlas, 'terrain', id + '.json'), JSON.stringify(grid) + '\n');
        if (!manifest.map.existingSector) {
          files.set(join(dest, 'src/sim/resorts/sectors', id + '.ts'),
            '// Generated by pnpm resort:import.\nimport type { BakedSectorSpec } from "../sectorTypes.ts";\n\n' +
            'const sector: BakedSectorSpec = ' + json(sector).trimEnd() + ';\n\nexport default sector;\n');
        }
      }
      if (manifest.kind === 'forecast-only') {
        batchReports[id] = report;
        updateBatchReports = true;
      } else {
        files.set(join(dest, 'config/resorts/reports', id + '.json'), json(report));
        if (Object.hasOwn(batchReports, id)) {
          delete batchReports[id];
          updateBatchReports = true;
        }
      }
    }
    const zones = new Map();
    for (const { region } of Object.values(records)) {
      if (!region) continue;
      const zone = new Intl.DateTimeFormat('en', { timeZone: region.timeZone }).resolvedOptions().timeZone;
      check(!zones.has(region.id) || zones.get(region.id) === zone, 'Time zone conflicts in region ' + region.id);
      zones.set(region.id, zone);
    }
    if (updateBatchReports) files.set(batchReportsPath, json(sortedRecords(batchReports)));
    const ordered = sortedRecords(records);
    for (const [name, content] of Object.entries(sectorRegistrations(ordered))) files.set(join(registryDir, name), content);
    files.set(registryPath, json(ordered));
    if (resolve(dest) === resolve(root)) {
      const reports = new Map(results.map(({ report }) => [report.id, report]));
      files.set(join(dest, trackerFile), await renderPassTracker(dest, ordered, reports));
    }
    await replaceFiles(files);
  } finally {
    await rm(lock, { recursive: true });
  }
}

function sortedRecords(records) {
  return Object.fromEntries(Object.keys(records).sort().map(key => [key, records[key]]));
}

main().catch(error => {
  console.error('Resort import failed. ' + error.message);
  process.exitCode = 1;
});

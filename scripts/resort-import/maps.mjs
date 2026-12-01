import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { buildNetworkSector, canModel, STATION_ACCESS_LIMIT_M } from '../../src/sim/resorts/networkSector.ts';
import { displayName, networkDirectory } from '../../src/sim/resorts/resortNetwork.ts';
import { check, httpsUrl, timestamp } from './manifest.mjs';
import { fileDigest, json, optionalJson, pinnedFile } from './files.mjs';

export async function importMaps(root, snapshot, pinDir, manifests, scratch) {
  const mapped = manifests.filter(manifest => manifest.map);
  if (!mapped.length || !snapshot.map) return new Map();

  const { source, capturedAt, export: exportUrl } = snapshot.map;
  check(httpsUrl(source) && httpsUrl(exportUrl) && timestamp(capturedAt) <= timestamp(snapshot.asOf), 'Invalid map provenance');
  const names = ['areas', 'runs', 'lifts'];
  const files = await Promise.all(names.map(name => pinnedFile(join(pinDir, name + '.geojson'))));
  const byId = new Map();
  const provenance = { source, export: exportUrl, capturedAt };
  if (files.some(found => !found)) {
    const missingExports = names.filter((_, i) => !files[i]).map(name => name + '.geojson');
    for (const { id, map } of mapped) {
      byId.set(id, { coverage: { ...provenance, areaIds: map.areaIds, status: 'missing', missingExports } });
    }
    return byId;
  }

  const batch = join(scratch, 'manifests.json');
  await writeFile(batch, json(mapped));
  const args = [join(root, 'scripts/bake-resort-networks.py'), ...files, '--snapshot', capturedAt.slice(0, 10),
    '--output', scratch, '--manifest', batch, '--inventory-dir', pinDir];
  execFileSync('python3', args, { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'ignore', 'inherit'] });

  const [{ missingAreaIds: missing }, ...fingerprints] = await Promise.all([
    optionalJson(join(scratch, 'map-status.json')), ...files.map(fileDigest),
  ]);
  const sha256 = Object.fromEntries(names.map((key, i) => [key, fingerprints[i]]));
  for (const { id, map } of mapped) {
    const network = await optionalJson(join(scratch, id + '.json'));
    const lines = { run: 0, lift: 0 };
    for (const feature of network?.features ?? []) {
      if (canModel(feature)) lines[feature.kind]++;
    }
    const missingAreaIds = map.areaIds.filter(area => missing.includes(area)).sort();
    const available = network && !missingAreaIds.length && lines.run && lines.lift;
    const coverage = { ...provenance, areaIds: map.areaIds, sha256,
      status: available ? 'ready' : 'incomplete', missingAreaIds, features: network?.features.length ?? 0, ratedRunLines: lines.run, liftLines: lines.lift };
    byId.set(id, { network, coverage });
  }
  return byId;
}

export function unmatchedInventory(network, operator) {
  if (!operator) return [];
  if (!network) return operator.listings.map(([kind, name, zone]) => ({ kind, name, zones: zone ? [zone] : [] }));
  return networkDirectory(network).filter(row => row.listed && !row.features.length)
    .map(row => ({ kind: row.kind, name: row.name, zones: [...row.zones].sort() }))
    .sort((a, b) => a.kind.localeCompare(b.kind, 'en') || a.name.localeCompare(b.name, 'en'));
}

export function bakeDefaultSector(network, terrain, manifest) {
  const { map } = manifest;
  const existingArea = network.areas?.find(area => map.defaultLiftId
    ? area.liftId === map.defaultLiftId
    : area.name === (map.defaultArea ?? network.defaultArea));
  const lifts = network.features.filter(feature => feature.kind === 'lift' && canModel(feature));
  const runs = network.features.filter(feature => feature.kind === 'run' && canModel(feature));
  let area = existingArea;
  if (existingArea?.returnToLift) {
    existingArea.name = map.defaultArea ?? existingArea.name;
  } else if (map.defaultLiftId) {
    area = { name: map.defaultArea ?? displayName(lifts.find(lift => lift.id === map.defaultLiftId) ??
      { name: 'Mapped ski area', kind: 'lift' }), liftId: map.defaultLiftId, runId: map.defaultRunId };
  } else if (!existingArea) {
    check(!map.defaultArea, 'Configured default area has no matching coverage anchor');
    const pair = selectConnectedPair(lifts, runs, terrain);
    if (!pair) return undefined;
    area = { name: displayName(pair.lift), liftId: pair.lift.id, runId: pair.run.id };
  }
  const lift = lifts.find(item => item.id === area.liftId);
  check(lift && runs.some(item => item.id === area.runId), 'Default area requires a mapped lift and a rated trail');
  if (!existingArea) network.areas = [...(network.areas ?? []), area];
  network.defaultArea = area.name;
  const spec = buildNetworkSector(network, terrain, lift, {
    baseElevationM: manifest.base.elevationM, summitElevationM: manifest.summit.elevationM,
  });
  check(spec.trails.length && spec.realSummitElevM > spec.realBaseElevM, 'Default sector has no usable vertical drop');
  return spec;
}

function selectConnectedPair(lifts, runs, terrain) {
  const ends = feature => {
    const path = feature.paths[0];
    const a = path[0], b = path.at(-1);
    return terrain.height(...a) >= terrain.height(...b) ? [a, b] : [b, a];
  };
  const limits = STATION_ACCESS_LIMIT_M;
  const gap = (a, b) => {
    if (Math.abs(terrain.height(a[0], a[1]) - terrain.height(b[0], b[1])) > limits.vertical) return Infinity;
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  const skiEnds = runs.map(run => ({ run, ends: ends(run) }));
  let best;
  for (const lift of lifts) {
    const [top, bottom] = ends(lift);
    for (const { run, ends: [start, end] } of skiEnds) {
      const entry = gap(top, start), exit = gap(bottom, end);
      if (Math.max(entry, exit) > limits.horizontal) continue;
      if (!best || entry + exit < best.score) best = { lift, run, score: entry + exit };
    }
  }
  return best;
}

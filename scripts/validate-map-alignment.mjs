import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import records from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import coverage from '../config/mapped-resorts.json' with { type: 'json' };
import { validateGrid } from './resort-import/validate-grid.mjs';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { areaDescent, buildNetworkSector, canModel, measureCourse } from '../src/sim/resorts/networkSector.ts';
import { registerLandscape } from '../src/sim/resorts/landscape.ts';
import { measureMapLine } from '../src/sim/resorts/resortNetwork.ts';
import { LiftPath } from '../src/sim/LiftPath.ts';

// Offline check against the packaged atlas. Operator or field comparisons use independent sources.
const {values, positionals: ids} = parseArgs({allowPositionals:true, options:{catalog:{type:'string'}, pistes:{type:'string'}}});
if (values.catalog && ids.length) throw Error('The catalog export requires the full resort audit');
const results = new Map();
const pisteRows = [['Resort ID', 'Course', 'Local name', 'Operator level', 'Mapped sections', 'Mapped length m',
  'Published length m', 'Mapped minus published m', 'Mapped vertical m', 'Published vertical m', 'Operator source', 'Checked']];
const directory = new URL('../public/resort-networks/', import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path + '.json', directory), 'utf8'));
const toleranceM = 1.001;
const totals = { resorts: 0, selections: 0, runAlignments: 0, liftAlignments: 0, failed: 0 };

function project(point, placement) {
  const dx = point[0]-placement.east, dz = point[1]-placement.south;
  const cos = -Math.cos(placement.angle), sin = Math.sin(placement.angle);
  return { x:placement.localX + (cos*dx-sin*dz)*placement.scale,
    z:placement.localZ + (sin*dx+cos*dz)*placement.scale };
}

function checkRun(mapped, points, scale) {
  if (mapped.length !== points.length) return false;
  const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z) / scale;
  const reverse = distance(mapped[0],points.at(-1)) < distance(mapped[0],points[0]);
  return mapped.every((p,i) => distance(p,points[reverse ? points.length-1-i : i]) <= toleranceM);
}

function checkLift(mapped, lift, scale) {
  const base = {x:lift.baseX,z:lift.baseZ}, top = {x:lift.summitX,z:lift.summitZ};
  if (Math.hypot(mapped[0].x-base.x,mapped[0].z-base.z) >
      Math.hypot(mapped.at(-1).x-base.x,mapped.at(-1).z-base.z)) mapped.reverse();
  const actual = new LiftPath(base,top,lift.via);
  const source = new LiftPath(mapped[0],mapped.at(-1),mapped.slice(1,-1));
  // The displacement between piecewise-linear paths reaches its maximum at a
  // vertex of at least one path when both are parameterized by distance.
  return [...source.fractions,...actual.fractions].every(t => {
    const a = actual.at(t), b = source.at(t);
    return Math.hypot(a.x-b.x,a.z-b.z) / scale <= toleranceM;
  });
}

for (const id of ids.length ? ids : Object.keys(SIMULATOR_REGISTRY).sort()) {
  const profile = SIMULATOR_REGISTRY[id];
  if (!profile) throw new Error('Unknown playable resort ' + id);
  const [network, grid, opening] = await Promise.all([read(id), read('terrain/'+id), loadBakedSectorSpec(id)]);
  const {terrain} = validateGrid(grid,network);
  if (!registerLandscape(network,terrain,opening,0)) throw new Error('Unplaced default ride at ' + id);
  const features = new Map(network.features.map(f => [f.id,f]));
  for (const area of network.areas ?? []) if (area.descent) features.set(area.descent.id, areaDescent(network,area));
  const survey = network.operatorSurvey;
  const assigned = new Set();
  for (const piste of survey?.pistes ?? []) {
    const coords = [];
    for (const featureId of piste.sections) {
      const f = features.get(featureId);
      if (!f || !canModel(f) || f.kind !== 'run' || f.label !== piste.name || assigned.has(featureId))
        throw Error('Missing or ambiguous piste section at ' + id + '/' + piste.name);
      assigned.add(featureId);
      const path = f.paths[0];
      const last = coords.at(-1);
      if (last && (last[0] !== path[0][0] || last[1] !== path[0][1] ||
          (last[2] != null && path[0][2] != null && Math.abs(last[2]-path[0][2]) > 2)))
        throw Error('Disconnected operator course at ' + id + '/' + piste.name);
      coords.push(...(last ? path.slice(1) : path));
    }
    const measured = coords.length ? measureMapLine(coords, terrain) : undefined;
    pisteRows.push([id, piste.name, piste.localName, piste.level, piste.sections.length,
      measured && Math.round(measured.lengthM), piste.lengthM, measured && Math.round(measured.lengthM - piste.lengthM),
      measured && Math.round(measured.dropM), piste.dropM, survey.source, survey.checked]);
  }
  const courses = new Map((network.courses ?? []).map(c => [c.runId,measureCourse(network,terrain,c).trace]));
  totals.resorts++;
  const returns = new Set((network.areas ?? []).filter(area => area.returnToLift).map(area => area.liftId));
  const row = {selections:0, aligned:0, lifts:0, failures:0, returns, snapshot:network.snapshot,
    liftIds:new Set(network.features.filter(f => f.kind === 'lift' && canModel(f)).map(f => f.id))};
  results.set(id,row);
  for (const feature of network.features.filter(canModel)) {
    row.selections++;
    totals.selections++;
    try {
      const spec = buildNetworkSector(network,terrain,feature,profile);
      const placement = registerLandscape(network,terrain,spec,0);
      if (!placement) throw new Error('Missing or ambiguous registration');
      const trail = spec.trails[0];
      const source = (feature.kind === 'run' && courses.get(feature.id)) || features.get(trail.id);
      if (!source || !checkRun(source.paths[0].map(p => project(p,placement)), trail.points,placement.scale))
        throw new Error('Selected downhill trace differs from the atlas');
      totals.runAlignments++;
      if (feature.kind === 'lift') {
        if (!checkLift(feature.paths[0].map(p => project(p,placement)),spec.lift,placement.scale))
          throw new Error('Ride differs from the cable');
        totals.liftAlignments++;
        row.lifts++;
      }
      row.aligned++;
    } catch (error) {
      row.failures++;
      console.error(id, feature.id, feature.name, error.message);
      totals.failed++;
    }
  }
}
if (values.catalog) {
  const rows = [['Resort ID','Name','Country','Coverage','Linked areas or members','Selectable features',
    'Aligned selections','Aligned lifts','Failed selections','Declared lift returns','Map snapshot']];
  for (const id of Object.keys(records).sort()) {
    const catalog = records[id].catalog;
    if (!catalog) continue;
    const result = results.get(id), members = coverage.groups[id], linked = coverage.links[id];
    const destination = linked && results.get(linked.resortId);
    if (linked && (!destination || !destination.liftIds.has(linked.featureId))) {
      throw Error('Linked ski area has no verified map target: ' + id);
    }
    const returns = result?.returns.size ?? (destination ? Number(destination.returns.has(linked.featureId)) : '');
    const status = result ? members ? 'Playable mountain and area chooser' : 'Playable mountain'
      : linked ? 'Linked ski area' : members ? 'Choose member area' : coverage.unmapped[id]?.terrainGuide ? 'Terrain guide' : 'Directory only';
    rows.push([id,catalog.name,catalog.country,status,members?.join(' | ') ?? linked?.resortId ?? '',
      result?.selections,result?.aligned,result?.lifts,result?.failures,returns,result?.snapshot ?? destination?.snapshot]);
  }
  await writeCsv(values.catalog, rows);
}
if (values.pistes) await writeCsv(values.pistes, pisteRows);
async function writeCsv(file, rows) {
  const csv = rows.map(row => row.map(cell => '"' + String(cell ?? '').replaceAll('"','""') + '"').join(',')).join('\n');
  await writeFile(file, csv+'\n');
}
console.log(JSON.stringify(totals));
if (totals.failed) process.exitCode = 1;

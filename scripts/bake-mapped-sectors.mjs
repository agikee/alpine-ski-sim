import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NetworkTerrain, displayName } from '../src/sim/resorts/resortNetwork.ts';
import { replaceFiles } from './resort-import/files.mjs';
import { returnGeometry, checkDeclaredGeometry } from './resort-import/return-geometry.mjs';
import { areaDescent, buildNetworkSector, buildNetworkTransfer, measureCourse } from '../src/sim/resorts/networkSector.ts';
import bindings from '../config/mapped-resorts.json' with { type: 'json' };
import records from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };

const root = 'src/sim/resorts';
const folder = join(root, 'mapped-sectors');
const output = new Map();
const read = async file => JSON.parse(await readFile(join('public/resort-networks',file+'.json'), 'utf8'));
const profiles = {};
for (const [id, binding] of Object.entries(bindings.areas)) {
  const [net, grid] = await Promise.all([read(id), read('terrain/'+id)]);
  if (net.snapshot !== bindings.snapshot || !grid.origin.every((v,i) => v === net.origin[i])) throw Error('Map origin or release mismatch: '+id);
  const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  const routeChecks = returnGeometry(net, terrain);
  checkDeclaredGeometry(id, routeChecks);
  for (const course of net.courses ?? []) measureCourse(net, terrain, course);
  for (const transfer of net.transfers ?? []) buildNetworkTransfer(net, terrain, transfer);
  if (routeChecks.status === 'untested') console.log(id, 'untested return', routeChecks.areas.flatMap(a => a.issues).join(', '));
  const area = net.areas[0];
  const lift = net.features.find(f => f.id === area.liftId);
  const run = areaDescent(net, area);
  const ends = [lift.paths[0][0], lift.paths[0].at(-1)].sort((a,b) => terrain.height(...a) - terrain.height(...b));
  const [baseElevationM, summitElevationM] = ends.map(p => Math.round(terrain.height(...p)));
  const line = run.paths[0];
  if (summitElevationM <= baseElevationM || Math.abs(terrain.height(...line[0]) - terrain.height(...line.at(-1))) < 3)
    throw Error('Insufficient relief at '+id);
  const [base, summit] = ends.map(([x,y]) => ({lat: net.origin[1]-y/111195, lon: net.origin[0]+x/net.metersPerDegreeLon}));
  const spec = buildNetworkSector(net, terrain, lift, {baseElevationM, summitElevationM});
  const {catalog} = records[id];
  const zone = binding.timeZone;
  const offset = new Intl.DateTimeFormat('en', {timeZone:zone, timeZoneName:'longOffset'}).formatToParts(new Date('2026-01-15T12:00:00Z')).find(p=>p.type==='timeZoneName').value;
  const match = /^GMT([+-])(\d\d):(\d\d)$/.exec(offset);
  const utcOffsetHours = match ? (match[1] === '+' ? 1 : -1)*(Number(match[2])+Number(match[3])/60) : 0;
  profiles[id] = { id, name: catalog.name, shortName: catalog.name.toUpperCase(), region: catalog.place,
    regionId: 'mapped-'+id, latitudeDeg: base.lat, longitudeDeg: base.lon, forecastPoints: {base,summit}, utcOffsetHours,
    baseElevationM, midElevationM: Math.round((baseElevationM+summitElevationM)/2), summitElevationM,
    downhillCompassBearingDeg: spec.bearingDeg, westTrailName: spec.trails[0].name,
    eastTrailName: (spec.trails[1] ?? spec.trails[0]).name, steepPitchName: spec.trails[0].name,
    summitZoneName: 'Lift summit', baseZoneName: 'Lift base', modeledPodLabel: displayName(lift)+' · '+spec.trails[0].name };
  output.set(join(folder,id+'.ts'), "// Generated from the resort map and elevation grid.\nimport type { BakedSectorSpec } from '../sectorTypes.ts';\nconst sector: BakedSectorSpec = " + JSON.stringify(spec) + ';\nexport default sector;\n');
}
output.set(join(root,'generated/mapped-profiles.json'), JSON.stringify(profiles)+'\n');
await replaceFiles(output);
console.log(Object.keys(profiles).length+' default sectors');

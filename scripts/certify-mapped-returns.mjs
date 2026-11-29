import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NetworkTerrain } from '../src/sim/resorts/resortNetwork.ts';
import { areaDescent } from '../src/sim/resorts/networkSector.ts';
import { STATION_APPROACH_M } from '../src/sim/trailRouting.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { terminalGaps } from './resort-import/return-geometry.mjs';
import { replayResortLap } from './lap-timing/resort.mjs';

const [input, output, shard = '0', shards = '1'] = process.argv.slice(2);
if (!input || !output || !Number.isInteger(+shard) || !Number.isInteger(+shards) || +shard < 0 || +shard >= +shards) {
  throw Error('Usage: certify-mapped-returns.mjs <candidates.json> <results-dir> [shard-index shard-count]');
}
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const candidates = await read(input);
await mkdir(output, { recursive: true });
for (const [i, [id, routes]] of Object.entries(candidates).entries()) {
  if (i % Number(shards) !== Number(shard)) continue;
  const file = join(output,id+'.json');
  const network = await read('public/resort-networks/'+id+'.json');
  const grid = await read('public/resort-networks/terrain/'+id+'.json');
  const dem = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  const attempted = [];
  for (const area of routes) {
    try {
      const lift = network.features.find(f => f.id === area.liftId);
      const gaps = terminalGaps(lift, areaDescent(network,area), dem);
      if (gaps.some(g => g.horizontal > STATION_APPROACH_M.horizontal || g.vertical > STATION_APPROACH_M.vertical)) {
        attempted.push({ lift: area.liftId, error: 'Station approach outside terrain tolerance' });
        continue;
      }
      const altitudes = [lift.paths[0][0],lift.paths[0].at(-1)].map(p=>Math.round(dem.height(...p))).sort((a,b)=>a-b);
      const profile = { ...getResortProfile(id), baseElevationM: altitudes[0], summitElevationM: altitudes[1], midElevationM: Math.round((altitudes[0]+altitudes[1])/2) };
      const result = replayResortLap({...network, areas:[area], defaultArea:area.name},dem,area,profile,true);
      attempted.push({ area, result });
      if (result.passed) break;
    } catch (error) { attempted.push({ lift:area.liftId, error:error.message }); }
  }
  const passed = attempted.find(a=>a.result?.passed);
  await writeFile(file+'.tmp',JSON.stringify({id,candidates:routes.length,attempted,passed:passed?.area??null})+'\n');
  await rename(file+'.tmp',file);
  console.log(id,passed?'passed':'descent only',attempted.length);
}

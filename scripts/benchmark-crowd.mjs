// Fixed-time engine benchmark. Hashes are collected between timed blocks.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SkierSimulation, MAX_SKIERS } from '../src/sim/SkierSimulation.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { buildNetworkSector } from '../src/sim/resorts/networkSector.ts';
import { validateGrid } from './resort-import/validate-grid.mjs';

const count = Number(process.argv[2] ?? 32);
if (!Number.isInteger(count) || count < 1 || count > MAX_SKIERS) throw Error('Specify 1–' + MAX_SKIERS + ' riders.');
const readMap = async id => JSON.parse(await readFile(new URL('../public/resort-networks/' + id + '.json', import.meta.url), 'utf8'));
const areas = [
  ['furano-jp', 'Furano Zone'],
  ['niseko-jp', 'Grand Hirafu'],
  ['niseko-jp', 'Niseko Village'],
  ['epic-keystone-co', 'Dercum Mountain · Scout'],
];
const results = [];
for (const [id, name] of areas) {
  const [network, grid] = await Promise.all([readMap(id), readMap('terrain/' + id)]);
  const { terrain } = validateGrid(grid, network);
  const resort = getResortProfile(id);
  const area = network.areas.find(a => a.name === name);
  const feature = network.features.find(f => f.id === area.liftId);
  const sim = new SkierSimulation();
  sim.setSkierCount(count);
  sim.setResortWithSector(resort, new ResortSectorTerrain(buildNetworkSector(network, terrain, feature, resort)));
  sim.setScenario('bluebird_corn');
  const lifts = [sim.lift, ...sim.secondaryLifts];
  for (const lift of lifts) {
    lift.clearAllRidersAndQueues();
    lift.windSpeedScale = 1;
  }
  for (const rider of sim.agents) sim.lift.enqueueAgent(rider, sim.agents, sim.simTime);
  function minute() {
    for (let i = 0; i < 1800; i++) sim.step(1 / 30);
  }
  minute();
  const state = createHash('sha256');
  let wallMs = 0;
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    minute();
    wallMs += performance.now() - start;
    state.update(JSON.stringify(sim.agents));
    state.update(JSON.stringify(lifts.map(lift => lift.captureTraffic())));
    state.update(sim.snowField.packedRgba);
    state.update(sim.snowField.ttcRgba);
  }
  results.push({ id, area: name, riders: sim.agents.length, steps: 18000, wallMs: Math.round(wallMs),
    ended: sim.agents.filter(a => a.state === 'route_complete').length, stateSha256: state.digest('hex') });
}
console.log(JSON.stringify(results, null, 2));

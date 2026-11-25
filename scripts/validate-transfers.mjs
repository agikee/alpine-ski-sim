import { readFileSync } from 'node:fs';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { buildNetworkSector, buildNetworkTransfer } from '../src/sim/resorts/networkSector.ts';
import { NetworkTerrain, networkDirectory } from '../src/sim/resorts/resortNetwork.ts';

const assets = new URL('../public/resort-networks/', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path + '.json', assets), 'utf8'));
const reports = [];
const liftTimes = [];
const coverage = [];
const sim = new SkierSimulation();
const dt = 1 / 30;

for (const id of ['zao-onsen-jp', 'furano-jp', 'niseko-jp']) {
  const network = read(id);
  const grid = read('terrain/' + id);
  const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  const resort = getResortProfile(id);
  const directory = networkDirectory(network);
  const match = (kind) => {
    const entries = directory.filter(entry => entry.kind === kind && entry.listed);
    return { matched: entries.filter(entry => entry.features.length).length, total: entries.length };
  };
  coverage.push({ resort: id, runs: match('run'), lifts: match('lift') });

  for (const route of network.transfers ?? []) {
    const spec = buildNetworkTransfer(network, terrain, route);
    for (const riders of [1, 8, 80]) {
      sim.setSkierCount(riders);
      sim.setResortWithSector(resort, new ResortSectorTerrain(spec));
      sim.setScenario('bluebird_corn');
      sim.restartTransfer();
      const started = sim.simTime;
      let firstArrival;
      let lastArrival;
      let completed = 0;
      let reachedArrivalLift = 0;
      let stalls = 0;
      const runs = sim.agents.map(() => ({ reached: false, complete: false, slowSeconds: 0, stalled: false }));
      for (let i = 0; i < 18 * 60 * 30 && completed < riders; i++) {
        sim.step(dt);
        for (const agent of sim.agents) {
          const run = runs[agent.id];
          if (agent.assignedLiftIdx === 1 && !run.reached) {
            run.reached = true;
            reachedArrivalLift++;
          }
          if (agent.state === 'skiing' && agent.speed < 0.5) {
            run.slowSeconds += dt;
            if (run.slowSeconds >= 30 && !run.stalled) {
              run.stalled = true;
              stalls++;
            }
          } else run.slowSeconds = 0;
          if (agent.state === 'route_complete' && !run.complete) {
            run.complete = true;
            completed++;
            lastArrival = Math.round(sim.simTime - started);
            firstArrival ??= lastArrival;
          }
        }
      }
      reports.push({ route: route.id, attempted: riders, reachedArrivalLift, completed, stalls, firstArrival, lastArrival });
      if (completed !== riders || stalls) process.exitCode = 1;
    }
  }

  for (const feature of network.features.filter(f => f.rideSeconds)) {
    sim.setSkierCount(1);
    const spec = buildNetworkSector(network, terrain, feature);
    const prior = new ResortSectorTerrain({ ...spec, lift: { ...spec.lift, rideSeconds: undefined } });
    sim.setResortWithSector(resort, prior);
    sim.lift.windSpeedScale = 1;
    const baselineSeconds = sim.lift.getPassengerRideSec();
    sim.setResortWithSector(resort, new ResortSectorTerrain(spec));
    sim.lift.windSpeedScale = 1;
    sim.lift.clearAllRidersAndQueues();
    const [agent] = sim.agents;
    sim.lift.enqueueAgent(agent, sim.agents, 0);
    let boarded;
    let measured;
    for (let i = 1; i <= (feature.rideSeconds + 120) / dt; i++) {
      sim.lift.step(dt, sim.agents, i * dt);
      if (agent.state === 'riding_lift') boarded ??= i * dt;
      if (agent.state === 'unloading' && boarded !== undefined) {
        measured = i * dt - boarded;
        break;
      }
    }
    const errorSeconds = measured === undefined ? null : Number((measured - feature.rideSeconds).toFixed(3));
    liftTimes.push({ lift: spec.lift.name, publishedSeconds: feature.rideSeconds,
      baselineSeconds: Number(baselineSeconds.toFixed(2)), errorSeconds });
    if (errorSeconds === null || Math.abs(errorSeconds) > dt + 0.001) process.exitCode = 1;
  }
}
console.log(JSON.stringify({ coverage, transfers: reports, nisekoLiftTimes: liftTimes }, null, 2));

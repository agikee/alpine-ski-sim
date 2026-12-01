import { readdirSync, readFileSync } from 'node:fs';
import { fallbackPassengerRideSec } from '../src/sim/ChairliftSystem.ts';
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

function measureRide(lift, agent) {
  lift.clearAllRidersAndQueues();
  lift.windSpeedScale = 1;
  const agents = [agent];
  lift.enqueueAgent(agent, agents, 0);
  const limit = lift.getPassengerRideSec() + lift.getChairIntervalSec() + 1;
  let boarded;
  for (let i = 1; i * dt <= limit; i++) {
    lift.step(dt, agents, i * dt);
    if (agent.state === 'riding_lift') boarded ??= i * dt;
    if (agent.state === 'unloading' && boarded !== undefined) return i * dt - boarded;
  }
}

const japaneseCoverage = new Set(['zao-onsen-jp', 'furano-jp', 'niseko-jp']);
for (const file of readdirSync(assets).filter(name => name.endsWith('.json'))) {
  const id = file.slice(0, -5);
  const network = read(id);
  const publishedLifts = network.features.filter(f => f.rideSeconds && (f.publishedRideUrl || japaneseCoverage.has(id)));
  if (!network.transfers?.length && !japaneseCoverage.has(id) && !publishedLifts.length) continue;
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
    const points = spec.trails[0].points;
    const meters = points.slice(1).reduce((total, p, i) =>
      total + Math.hypot(p.x - points[i].x, p.z - points[i].z) / spec.worldUnitsPerMeter, 0);
    for (const riders of [1, 8, 80]) {
      sim.setSkierCount(riders);
      sim.setResortWithSector(resort, new ResortSectorTerrain(spec));
      sim.setScenario('bluebird_corn');
      sim.restartTransfer();
      // The replay starts queued at departure and ends after unloading at arrival.
      const service = sim.getAllLifts().reduce((seconds, lift) =>
        seconds + lift.getPassengerRideSec() + riders * lift.getChairIntervalSec(), 0);
      const timeLimit = Math.max(18 * 60, Math.ceil(meters / 3 + service + 180));
      const started = sim.simTime;
      let firstArrival;
      let lastArrival;
      let completed = 0;
      let reachedArrivalLift = 0;
      let stalls = 0;
      const runs = sim.agents.map(() => ({ reached: false, complete: false, slowSeconds: 0, stalled: false }));
      for (let i = 0; i < timeLimit * 30 && completed < riders; i++) {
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

  for (const feature of publishedLifts) {
    sim.setSkierCount(1);
    const spec = buildNetworkSector(network, terrain, feature);
    const baselineSeconds = fallbackPassengerRideSec(spec.worldUnitsPerMeter);
    const withheldOperatorTime = Boolean(feature.publishedRideUrl && !feature.recordedRideUrl);
    let estimateSeconds;
    if (withheldOperatorTime) {
      const masked = new ResortSectorTerrain({ ...spec, lift: { ...spec.lift, rideSeconds: undefined, rideTimeSource: undefined } });
      sim.setResortWithSector(resort, masked);
      const measured = measureRide(sim.lift, sim.agents[0]);
      estimateSeconds = measured === undefined ? null : Number(measured.toFixed(3));
      if (estimateSeconds === null || masked.podLifts[0].timing?.source !== 'estimated' ||
          Math.abs(measured - masked.podLifts[0].timing.nominalRideSec) > dt + 0.001) process.exitCode = 1;
    }
    sim.setResortWithSector(resort, new ResortSectorTerrain(spec));
    const measured = measureRide(sim.lift, sim.agents[0]);
    const errorSeconds = measured === undefined ? null : Number((measured - feature.rideSeconds).toFixed(3));
    liftTimes.push({ resort: id, lift: spec.lift.name, publishedSeconds: feature.rideSeconds,
      baselineSeconds: Number(baselineSeconds.toFixed(2)), estimateSeconds, errorSeconds });
    if (errorSeconds === null || Math.abs(errorSeconds) > dt + 0.001) process.exitCode = 1;
  }
}
console.log(JSON.stringify({ coverage, transfers: reports, liftTimes, nisekoLiftTimes: liftTimes.filter(lift => lift.resort === 'niseko-jp') }, null, 2));

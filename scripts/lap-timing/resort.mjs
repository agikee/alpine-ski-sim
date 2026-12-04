import { terminalGaps } from '../resort-import/return-geometry.mjs';
import { observeRoute } from './route-trace.mjs';
import { SkierSimulation } from '../../src/sim/SkierSimulation.ts';
import { ResortSectorTerrain } from '../../src/sim/ResortSectorTerrain.ts';
import { areaDescent, buildNetworkSector } from '../../src/sim/resorts/networkSector.ts';
import { STATION_APPROACH_M } from '../../src/sim/trailRouting.ts';

export { terminalGaps };

export const TRAIL_CHECKPOINTS = [0.25, 0.5, 0.75];

/**
 * Advances ordered trail checkpoint progress continuously across a rider's
 * previous and current guidance samples on trail 0. Requires monotonic forward
 * progression and staying inside the trail corridor at each checkpoint crossing
 * so fast riders on short runs cannot step over discrete sample instants while
 * off-trail shortcuts and out-of-order/backward moves cannot falsely pass.
 */
export function advanceTrailCheckpoints(passedCount, prev, curr, checkpoints = TRAIL_CHECKPOINTS) {
  let count = passedCount;
  if (!curr || count >= checkpoints.length) return count;
  if (!prev) {
    if (Math.abs(curr.progress01 - checkpoints[count]) <= 0.06 && curr.distFromCenter <= curr.halfWidth) {
      count++;
    }
    return count;
  }
  const dp = curr.progress01 - prev.progress01;
  if (dp < 0) return count;
  while (count < checkpoints.length) {
    const target = checkpoints[count];
    const crossed = prev.progress01 <= target && curr.progress01 >= target;
    if (crossed) {
      const t = dp > 1e-9 ? (target - prev.progress01) / dp : 1;
      const distAt = prev.distFromCenter + (curr.distFromCenter - prev.distFromCenter) * t;
      const hwAt = prev.halfWidth + (curr.halfWidth - prev.halfWidth) * t;
      if (distAt <= hwAt) {
        count++;
        continue;
      }
      break;
    }
    if (Math.abs(curr.progress01 - target) <= 0.06 && curr.distFromCenter <= curr.halfWidth) {
      count++;
      continue;
    }
    break;
  }
  return count;
}

function ride(resort, sector, count, descentSec, diagnostics) {
  const { spec } = sector;
  const sim = new SkierSimulation();
  sim.setSkierCount(count);
  sim.setResortWithSector(resort, sector);
  sim.setScenario('bluebird_corn');
  for (const lift of [sim.lift, ...sim.secondaryLifts]) {
    lift.clearAllRidersAndQueues();
    lift.windSpeedScale = 1;
  }
  const rideSec = sim.lift.getPassengerRideSec();
  // Allow a full chair ride in addition to the existing descent budget.
  const queueSec = Math.max(120, count * sim.lift.getChairIntervalSec());
  const timeLimitSec = Math.ceil(Math.max(1500, rideSec + queueSec + descentSec));
  const riders = sim.agents.map(agent => {
    sim.lift.enqueueAgent(agent, sim.agents, sim.simTime);
    return { boardedAt: null, unloadedAt: null, trails: new Set(), checkpoints: 0, lastTrail0Sample: null, returnLift: null };
  });
  // enqueueAgent moves the body into a corral slot. Measure the incoming
  // position before that placement, otherwise a remote enqueue looks valid.
  for (const lift of [sim.lift, ...sim.secondaryLifts]) {
    const enqueue = lift.enqueueAgent.bind(lift);
    lift.enqueueAgent = (agent, agents, time) => {
      const rider = riders[agent.id];
      if (rider.unloadedAt !== null && rider.returnLift === null && rider.trails.size) {
        const radius = 20 * Math.max(0.6, spec.worldUnitsPerMeter);
        const front = Math.hypot(agent.x - lift.queueFrontX, agent.z - lift.queueFrontZ);
        const base = Math.hypot(agent.x - lift.baseX, agent.z - lift.baseZ);
        rider.arrivedAtStation = lift.liftIndex === 0 ? front < radius || base < 8 : base < radius;
        rider.skippedApproach = rider.previousApproach !== lift.liftIndex;
      }
      enqueue(agent, agents, time);
    };
  }
  const observer = diagnostics ? observeRoute(riders, sim, sector) : undefined;
  const started = performance.now();
  const dt = 1 / 30;
  let elapsed = 0;
  let steps = 0;
  const checkpoints = TRAIL_CHECKPOINTS;
  while (elapsed < timeLimitSec && riders.some(rider => rider.returnLift === null)) {
    sim.step(dt);
    elapsed += dt;
    steps++;
    if (steps % 15 === 0) observer?.sampleContacts();
    for (const agent of sim.agents) {
      const rider = riders[agent.id];
      if (rider.returnLift !== null) continue;
      if (agent.state === 'riding_lift' && agent.assignedLiftIdx === 0) rider.boardedAt ??= sim.simTime;
      if (rider.boardedAt !== null && agent.state === 'unloading') rider.unloadedAt ??= sim.simTime;
      if (rider.unloadedAt !== null && agent.state === 'skiing') {
        rider.trails.add(spec.trails[agent.assignedTrailIdx].id);
        if (agent.assignedTrailIdx === 0) {
          if (rider.checkpoints < checkpoints.length) {
            const sample = sector.sampleTrailGuidance(0, agent.x, agent.z, 0);
            rider.checkpoints = advanceTrailCheckpoints(rider.checkpoints, rider.lastTrail0Sample, sample, checkpoints);
            rider.lastTrail0Sample = sample;
          }
        } else {
          rider.lastTrail0Sample = null;
        }
      } else {
        rider.lastTrail0Sample = null;
      }
      observer?.tick(agent, steps);
      if (rider.trails.size && agent.state === 'queued') rider.returnLift = agent.assignedLiftIdx;
      rider.previousApproach = agent.inBaseApproach ? agent.approachLiftIdx : undefined;
    }
  }
  const returned = riders.filter(rider => rider.returnLift === 0 && rider.arrivedAtStation);
  const unfinished = sim.agents.filter(agent => riders[agent.id].returnLift !== 0).slice(0, 3).map(agent => {
    const progress = agent.assignedTrailIdx === undefined ? null : sector.sampleTrailGuidance(agent.assignedTrailIdx, agent.x, agent.z, 0).progress01;
    return { state: agent.state, assignedTrail: spec.trails[agent.assignedTrailIdx]?.name ?? null,
      progress, checkpoints: riders[agent.id].checkpoints,
      distanceToBaseM: Math.round(Math.hypot(agent.x - spec.lift.baseX, agent.z - spec.lift.baseZ) / spec.worldUnitsPerMeter) };
  });
  return { attempted: count, returned: returned.length, elapsedSec: Math.round(elapsed), timeLimitSec,
    ...(unfinished.length && { unfinished }),
    ...(observer && { runtimeMs: Math.round(performance.now() - started), steps, ...observer.results() }),
    remoteEnqueues: riders.filter(rider => rider.arrivedAtStation === false).length,
    skippedApproaches: riders.filter(rider => rider.skippedApproach).length,
    firstChairRideSec: riders[0].unloadedAt === null ? null : Math.round(riders[0].unloadedAt - riders[0].boardedAt),
    passedTrailCheckpoints: returned.filter(rider => rider.checkpoints === checkpoints.length).length,
    returnedViaNamedTrail: returned.filter(rider => rider.trails.has(spec.trails[0].id)).length };
}

export function replayResortLap(network, dem, area, resort, requireCheckpoints = false, { counts = [1, 8], diagnostics = false } = {}) {
  const lift = network.features.find(feature => feature.id === area.liftId);
  const run = areaDescent(network, area);
  const gaps = terminalGaps(lift, run, dem);
  const spec = buildNetworkSector(network, dem, lift, resort);
  const points = run.paths[0];
  const lengthM = points.slice(1).reduce((sum, [x, y], index) =>
    sum + Math.hypot(x - points[index][0], y - points[index][1]), 0);
  const descentSpeed = requireCheckpoints && lengthM > 2500 ? 2.5 : 3;
  const descentSec = Math.min(3480, lengthM / descentSpeed);
  const sector = new ResortSectorTerrain(spec);
  const timing = sector.podLifts[0].timing;
  const cohorts = counts.map(count => ride(resort, sector, count, descentSec, diagnostics));
  const passed = gaps.every(gap => gap.horizontal <= STATION_APPROACH_M.horizontal && gap.vertical <= STATION_APPROACH_M.vertical) &&
    cohorts.every(group => group.returned === group.attempted && !group.remoteEnqueues && !group.skippedApproaches &&
      (!(requireCheckpoints || area.returnToLift || area.descent || group.elapsedSec - (group.firstChairRideSec ?? 0) > 1500) ||
        group.passedTrailCheckpoints === group.attempted) &&
      (area.returnToLift ? group.returnedViaNamedTrail === group.attempted : group.returnedViaNamedTrail > 0) &&
      (!timing || (group.firstChairRideSec !== null && Math.abs(group.firstChairRideSec - timing.nominalRideSec) <= 1)));
  return { area: area.name, lift: spec.lift.name,
    referenceRideSec: timing?.source === 'estimated' ? null : timing?.nominalRideSec ?? null,
    nominalRideSec: timing?.nominalRideSec ?? null, rideTimeSource: timing?.source,
    run: spec.trails[0].name, sectorTrails: spec.trails.length, lengthM: Math.round(lengthM),
    timeLimitSec: Math.max(...cohorts.map(group => group.timeLimitSec)), gaps, cohorts, passed };
}

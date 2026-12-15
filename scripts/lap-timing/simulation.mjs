import { parseArgs } from 'node:util';
import { loadTimingObservations, independentTimingReport } from './timing-observations.mjs';
import { readFileSync } from 'node:fs';
import { loadResortSectorTerrain } from '../../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../../src/sim/SkierSimulation.ts';
import { getResortProfile } from '../../src/sim/resorts/resortRegistry.ts';
import { courseTimer } from './gates.mjs';
import { courses, liftPath, sections, summarize } from './pilot.mjs';

const records = JSON.parse(readFileSync(new URL('./observations.json', import.meta.url)));
const { values } = parseArgs({ options: {
  'timing-observations': { type: 'string' }, riders: { type: 'string', default: '64' },
} });
const riderCount = Number(values.riders);
if (!Number.isInteger(riderCount) || riderCount < 1 || riderCount > 400) throw new Error('Choose a rider count from 1 to 400');
const independent = values['timing-observations'] ? loadTimingObservations(JSON.parse(readFileSync(values['timing-observations'])))
  : { descents: [], queues: [] };
const sim = new SkierSimulation();
sim.setSkierCount(riderCount);
const resort = getResortProfile('heavenly-tahoe');
const terrain = await loadResortSectorTerrain(resort.id);
sim.setResortWithSector(resort, terrain);
const lift = sim.lift;
const [bx, by] = liftPath[0], [sx, sy] = liftPath.at(-1);
const length = Math.hypot(bx - sx, by - sy);
const downX = (bx - sx) / length, downY = (by - sy) / length;
const scale = terrain.spec.worldUnitsPerMeter;
if (terrain.spec.podId !== 'heavenly-canyon' || lift.liftName !== 'Canyon Express' ||
    Math.abs(lift.baseX - lift.summitX) > 0.1 ||
    Math.abs((lift.baseZ - lift.summitZ) / scale - length) > 5) throw new Error('Recheck pilot map registration');

const riders = sim.agents.map(a => ({ state: a.state, trailIdx: a.assignedTrailIdx, lastX: a.x, lastZ: a.z, timers: courses.map(courseTimer) }));
const simulated = courses.map(() => []);
const simulatedSlow = sections.map(() => []);
const waits = [], rides = [], laps = [], flaggedLaps = [], descents = [], flaggedDescents = [];
let interrupted = 0;
let unlinkedFinishes = 0, switches = 0, invalidSwitches = 0, queueEntrances = 0, bypassedApproaches = 0;
const started = sim.simTime;
const dt = 1 / 30;
for (let tick = 0; tick < 30 * 60 * 30; tick++) {
  sim.step(dt);
  const time = sim.simTime;
  for (const a of sim.agents) {
    const rider = riders[a.id];
    const onCanyon = a.assignedLiftIdx === lift.liftIndex;
    if (rider.state === 'skiing' && a.state === 'skiing' && a.assignedTrailIdx !== rider.trailIdx) {
      switches++;
      const junction = terrain.findJunctionAt(rider.lastX, rider.lastZ, 1.15);
      if (!junction?.exits.some(exit => exit.fromTrailIdx === rider.trailIdx && exit.trailIdx === a.assignedTrailIdx)) invalidSwitches++;
    }
    if (a.state !== rider.state) {
      if (a.state === 'queued') {
        if (onCanyon && rider.state === 'skiing') {
          queueEntrances++;
          if (rider.approachLiftIdx !== lift.liftIndex) bypassedApproaches++;
        }
        if (onCanyon && rider.descent !== undefined) {
          const seconds = time - rider.descent;
          rider.flaggedLap = rider.stalled || seconds > 900;
          (rider.flaggedLap ? flaggedDescents : descents).push(seconds);
        }
        if (!onCanyon && rider.descent !== undefined) interrupted++;
        rider.descent = undefined;
        rider.queue = onCanyon ? time : undefined;
      }
      if (a.state === 'route_complete' && rider.descent !== undefined) {
        unlinkedFinishes++;
        rider.descent = undefined;
        rider.uphillStart = undefined;
      }
      if (a.state === 'riding_lift') {
        if (onCanyon && rider.queue !== undefined) waits.push(time - rider.queue);
        rider.board = onCanyon ? time : undefined;
        if (!onCanyon) rider.uphillStart = undefined;
      }
      if (rider.state === 'queued') rider.queue = undefined;
      if (rider.state === 'riding_lift' && a.state === 'unloading' && onCanyon) {
        if (rider.board !== undefined) rides.push(time - rider.board);
        rider.descent = time;
        rider.stalled = false;
        rider.lastMove = time;
        rider.x = a.x; rider.z = a.z;
      }
      rider.state = a.state;
    }
    rider.trailIdx = a.assignedTrailIdx;
    rider.lastX = a.x;
    rider.lastZ = a.z;
    rider.approachLiftIdx = a.inBaseApproach ? a.approachLiftIdx : undefined;
    // One spatial sample per simulated second, independent of the renderer.
    if (tick % 30 !== 0) continue;
    if (rider.descent !== undefined) {
      if (Math.hypot(a.x - rider.x, a.z - rider.z) / scale > 15) {
        rider.lastMove = time; rider.x = a.x; rider.z = a.z;
      } else if (time - rider.lastMove >= 120) rider.stalled = true;
    }
    const x = (a.x - lift.summitX) / scale, z = (a.z - lift.summitZ) / scale;
    const mapX = sx + x * downY + z * downX, mapY = sy - x * downX + z * downY;
    for (let i = 0; i < courses.length; i++) {
      const eligible = i === 0 ? onCanyon && a.state === 'riding_lift'
        : !['riding_lift', 'queued', 'unloading'].includes(a.state);
      const pass = rider.timers[i](eligible ? mapX : Infinity, eligible ? mapY : Infinity, time);
      if (!pass) continue;
      simulated[i].push(pass.seconds);
      if (i > 0) simulatedSlow[i - 1].push(pass.slowProgressSec);
      if (i === 0) {
        if (rider.uphillStart !== undefined) (rider.flaggedLap ? flaggedLaps : laps).push(pass.start - rider.uphillStart);
        rider.flaggedLap = false;
        rider.uphillStart = pass.start;
      }
    }
  }
}
const holdout = records.filter(r => r.role === 'holdout');
const observed = (key, subset = records) => subset.flatMap(r => r[key]);
const unfinished = riders.filter(r => r.descent !== undefined);
const error = (model, observation) => model.count && observation.count ? model.medianSec - observation.medianSec : null;
const compare = (model, gps) => {
  const simulation = summarize(model), recording = summarize(gps);
  return { simulation, recording, medianDifferenceSec: error(simulation, recording) };
};
const sameLiftLaps = compare(laps, observed('successiveAscentsSec'));
const queueSummary = summarize(waits);
const rideSummary = summarize(rides);
const descentSummary = summarize(descents);
console.log(JSON.stringify({
  resort: resort.id, lift: lift.liftName, simulatedMinutes: Math.round((sim.simTime - started) / 60),
  riders: sim.agents.length, windSpeedScale: lift.windSpeedScale,
  cableTraining: summarize(observed('cableSec', records.filter(r => r.role === 'calibration'))),
  cableHoldout: compare(simulated[0], observed('cableSec', holdout)),
  sections: Object.fromEntries(sections.map((s, i) =>
    [s.name, compare(simulated[i + 1], records.flatMap(r => r.sectionsSec[s.name]))])),
  sectionSlowProgress: Object.fromEntries(sections.map((s, i) => [s.name, compare(
    simulatedSlow[i], records.flatMap(r => r.sectionSlowProgressSec?.[s.name] ?? []))])),
  // Successive ascents include descents on different routes, stops and queues.
  sameLiftLaps,
  fullLapBreakdown: {
    simulatedChairSec: rideSummary.medianSec,
    simulatedDescentSec: descentSummary.medianSec,
    simulatedQueueSec: queueSummary.medianSec,
    simulatedSumSec: (rideSummary.medianSec ?? 0) + (descentSummary.medianSec ?? 0) + (queueSummary.medianSec ?? 0),
    recordedLapSec: sameLiftLaps.recording.medianSec,
    medianGapSec: sameLiftLaps.medianDifferenceSec,
  },
  independentTiming: independentTimingReport(independent, simulated, waits, sim.agents.length),
  routing: { switches, invalidSwitches, queueEntrances, bypassedApproaches, unlinkedFinishes },
  simulationOnly: { queueToBoard: queueSummary, boardToUnload: rideSummary, unloadToSameQueue: descentSummary,
    flaggedCompletedLaps: summarize(flaggedLaps), flaggedCompletedDescents: summarize(flaggedDescents), returnedToOtherLift: interrupted,
    stillDescending: unfinished.length, flaggedStillDescending: unfinished.filter(r => r.stalled || sim.simTime - r.descent > 900).length },
}, null, 2));

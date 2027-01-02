import { expect, it } from 'vitest';
import { courseTimer, makeCourse } from '../scripts/lap-timing/gates.mjs';
import { independentTimingReport, loadTimingObservations } from '../scripts/lap-timing/timing-observations.mjs';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

it('requires continuous forward progress between both gates of the same route', () => {
  const timer = () => courseTimer(makeCourse([[0, 0], [100, 0]], 8, 0.2, 0.8));
  const run = points => {
    const sample = timer();
    return points.flatMap(p => sample(...p) ?? []);
  };
  expect(run([[10, 0, 0], [30, 0, 4], [30, 0, 9], [70, 0, 13], [90, 0, 17]])).toEqual([{ start: 2, seconds: 13, slowProgressSec: 5 }]);
  expect(run([[90, 0, 0], [10, 0, 4]])).toEqual([]);
  expect(run([[10, 0, 0], [40, 0, 5], [70, 20, 7], [90, 0, 10]])).toEqual([]);
  expect(run([[10, 0, 0], [40, 0, 5], [90, 0, 45]])).toEqual([]);
});

it('compares consented queue waits only at the selected crowd size', () => {
  const packet = {
    version: 1, resort: 'heavenly-tahoe', lift: 'Canyon Express', permission: 'consented', tracks: [],
    queues: [
      { enteredAt: '2026-01-02T00:00:00Z', boardedAt: '2026-01-02T00:02:00Z', simulatedRiders: 64 },
      { enteredAt: '2026-01-02T00:00:00Z', boardedAt: '2026-01-02T00:05:00Z', simulatedRiders: 128 },
    ],
  };
  expect(() => loadTimingObservations({ ...packet, permission: undefined })).toThrow(/consented/);
  const loaded = loadTimingObservations(packet);
  expect(loaded.queues[0].date).toBe('2026-01-01');
  const result = independentTimingReport(loaded, [[], [], [], []], [4, 6], 64);
  expect(result).toMatchObject({
    matchedDescentCrossings: 0, queueDates: 1, otherQueueCohorts: 1,
    queue: { observed: { count: 1, medianSec: 120, p90Sec: 120 }, medianDifferenceSec: -115 },
  });
});

it('enforces slow-zone approach braking on mappedReturn segments without stalling riders', async () => {
  const sim = new SkierSimulation();
  sim.setSkierCount(32);
  const resort = getResortProfile('heavenly-tahoe');
  const terrain = await loadResortSectorTerrain(resort.id);
  sim.setResortWithSector(resort, terrain);
  const scratch = {};
  const approachSpeeds = [];
  for (let tick = 0; tick < 30 * 60 * 6; tick++) {
    sim.step(1 / 30);
    if (tick % 30 !== 0) continue;
    for (const a of sim.agents) {
      if (a.state !== 'skiing' || a.assignedTrailIdx === undefined) continue;
      const trail = terrain.compiledTrails[a.assignedTrailIdx];
      if (!trail?.spec.mappedReturn) continue;
      const g = terrain.sampleTrailGuidanceInto(a.assignedTrailIdx, a.x, a.z, 10, scratch, a.lastTrailSeg);
      if (g.progress01 >= trail.coreEndP) approachSpeeds.push(a.speed);
    }
  }
  expect(approachSpeeds.length).toBeGreaterThan(10);
  const meanSpeed = approachSpeeds.reduce((s, v) => s + v, 0) / approachSpeeds.length;
  expect(meanSpeed).toBeGreaterThan(2.5);
  expect(meanSpeed).toBeLessThan(5.2);
}, 15_000);

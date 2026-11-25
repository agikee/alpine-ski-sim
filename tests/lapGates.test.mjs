import { expect, it } from 'vitest';
import { courseTimer, makeCourse } from '../scripts/lap-timing/gates.mjs';
import { independentTimingReport, loadTimingObservations } from '../scripts/lap-timing/timing-observations.mjs';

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

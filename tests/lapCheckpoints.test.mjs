import { describe, expect, it } from 'vitest';
import { advanceTrailCheckpoints, TRAIL_CHECKPOINTS } from '../scripts/lap-timing/resort.mjs';

function trace(samples, checkpoints = TRAIL_CHECKPOINTS) {
  let passed = 0;
  let prev = null;
  for (const sample of samples) {
    if (sample === null) {
      prev = null;
      continue;
    }
    passed = advanceTrailCheckpoints(passed, prev, sample, checkpoints);
    prev = sample;
  }
  return passed;
}

describe('continuous trail checkpoint crossing', () => {
  it('registers all ordered checkpoints for a fast rider stepping across discrete sample windows on a short trail', () => {
    // Steps cleanly straddle 0.25, 0.50, and 0.75 without landing within +-0.06 of any single checkpoint.
    const fastSamples = [
      { progress01: 0.05, distFromCenter: 2, halfWidth: 15 },
      { progress01: 0.38, distFromCenter: 3, halfWidth: 15 },
      { progress01: 0.64, distFromCenter: 4, halfWidth: 15 },
      { progress01: 0.92, distFromCenter: 2, halfWidth: 15 },
    ];
    expect(trace(fastSamples)).toBe(3);

    // Even a single high-speed step spanning all three checkpoints inside the corridor counts all three in order.
    expect(trace([
      { progress01: 0.10, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.90, distFromCenter: 2, halfWidth: 15 },
    ])).toBe(3);
  });

  it('rejects off-trail shortcuts that stay outside halfWidth at checkpoint crossings', () => {
    // Fully off-trail parallel descent.
    expect(trace([
      { progress01: 0.05, distFromCenter: 20, halfWidth: 15 },
      { progress01: 0.40, distFromCenter: 22, halfWidth: 15 },
      { progress01: 0.85, distFromCenter: 19, halfWidth: 15 },
    ])).toBe(0);

    // Starts on-trail, cuts outside corridor across 0.50 (interpolated dist=18.3 > 15), and rejoins at 0.80.
    expect(trace([
      { progress01: 0.10, distFromCenter: 2, halfWidth: 15 },
      { progress01: 0.35, distFromCenter: 3, halfWidth: 15 },
      { progress01: 0.45, distFromCenter: 20, halfWidth: 15 },
      { progress01: 0.80, distFromCenter: 8, halfWidth: 15 },
    ])).toBe(1);
  });

  it('enforces monotonic forward ordering and ignores out-of-order, backward, or disconnected jumps', () => {
    // Joins trail mid-run past checkpoint 0.25 -> cannot advance past 0.
    expect(trace([
      { progress01: 0.40, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.60, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.90, distFromCenter: 1, halfWidth: 15 },
    ])).toBe(0);

    // Backward motion across checkpoints does not credit them.
    expect(trace([
      { progress01: 0.90, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.50, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.25, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.05, distFromCenter: 1, halfWidth: 15 },
    ])).toBe(0);

    // Leaving trail 0 (null break) and re-entering past 0.50 does not fabricate a crossing at 0.50.
    expect(trace([
      { progress01: 0.10, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.35, distFromCenter: 1, halfWidth: 15 },
      null,
      { progress01: 0.70, distFromCenter: 1, halfWidth: 15 },
      { progress01: 0.90, distFromCenter: 1, halfWidth: 15 },
    ])).toBe(1);
  });
});

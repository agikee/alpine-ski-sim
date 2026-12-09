import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain, computeSecondaryLiftPylonCount } from '../src/sim/ResortSectorTerrain.ts';

describe('Secondary lift pylon spacing across all 55 resorts', () => {
  it('scales interior lift pylons proportionally to lift span without cramped tower clumps', async () => {
    expect(computeSecondaryLiftPylonCount(36)).toBe(0);
    expect(computeSecondaryLiftPylonCount(60)).toBe(1);
    expect(computeSecondaryLiftPylonCount(120)).toBe(1);
    expect(computeSecondaryLiftPylonCount(460)).toBe(8);

    const violations = [];
    for (const r of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(r.id);
      if (!spec) continue;
      const sector = new ResortSectorTerrain(spec);
      for (const pod of sector.podLifts) {
        if (pod.index === 0) continue;
        const pylons = sector.getPodLiftPylons(pod.index);
        for (let i = 1; i < pylons.length; i++) {
          const spacing = Math.hypot(pylons[i].x - pylons[i - 1].x, pylons[i].z - pylons[i - 1].z);
          if (spacing < 28) {
            violations.push(`${r.id} pod[${pod.index}] (${pod.name}): spacing ${spacing.toFixed(1)}u < 28u`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  }, 60_000);
});

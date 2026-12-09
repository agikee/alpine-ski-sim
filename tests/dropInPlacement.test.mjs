import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { computeDownhillDropInProgress } from '../src/sim/dropInPlacement.ts';

describe('Downhill drop-in placement across all 55 resorts', () => {
  it('clears summit rollers so no trail launches a rider into an uphill wall', async () => {
    const violations = [];
    for (const r of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(r.id);
      if (!spec || spec.courseRide) continue;
      const sector = new ResortSectorTerrain(spec);
      for (let tIdx = 0; tIdx < sector.compiledTrails.length; tIdx++) {
        const ct = sector.compiledTrails[tIdx];
        const runShare = ct.spec.mappedReturn ? ct.coreEndP : 1;
        const baseDrop = Math.min(0.78, Math.max(0.06, ct.coreStartP / runShare + 0.04)) * runShare;
        const p0 = computeDownhillDropInProgress(sector, tIdx, baseDrop);
        const p1 = Math.min(runShare - 0.005, p0 + 0.04);
        const pt0 = sector.samplePointAtProgress(tIdx, p0);
        const pt1 = sector.samplePointAtProgress(tIdx, p1);
        const y0 = sector.getElevation(pt0.x, pt0.z);
        const y1 = sector.getElevation(pt1.x, pt1.z);
        if (y1 > y0 + 0.15) {
          violations.push(`${r.id} :: ${ct.spec.name} (p0=${p0.toFixed(3)} dy=${(y1 - y0).toFixed(2)})`);
        }
      }
    }
    expect(violations).toEqual([]);
  }, 60_000);
});

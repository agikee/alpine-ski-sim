import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { computeDownhillDropInProgress, computeDropInLaunchYaw } from '../src/sim/dropInPlacement.ts';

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

  it('aims drop-in launch yaw down a clear downhill runway away from lift terminals on all real runs', async () => {
    const violations = [];
    for (const r of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(r.id);
      if (!spec || spec.courseRide) continue;
      const sector = new ResortSectorTerrain(spec);
      for (let tIdx = 0; tIdx < sector.compiledTrails.length; tIdx++) {
        const ct = sector.compiledTrails[tIdx];
        // Skip tiny <25m summit unload stubs whose entire geometry lies inside a terminal apron
        const pStart = sector.samplePointAtProgress(tIdx, 0);
        const pEnd = sector.samplePointAtProgress(tIdx, 1);
        if (Math.hypot(pEnd.x - pStart.x, pEnd.z - pStart.z) < 25) continue;

        const runShare = ct.spec.mappedReturn ? ct.coreEndP : 1;
        const baseDrop = Math.min(0.78, Math.max(0.06, ct.coreStartP / runShare + 0.04)) * runShare;
        const p0 = computeDownhillDropInProgress(sector, tIdx, baseDrop);
        const pt0 = sector.samplePointAtProgress(tIdx, p0);
        const yaw = computeDropInLaunchYaw(sector, tIdx, p0);
        const fx = Math.sin(yaw);
        const fz = Math.cos(yaw);
        const y0 = sector.getElevation(pt0.x, pt0.z);
        const y24 = sector.getElevation(pt0.x + fx * 24, pt0.z + fz * 24);
        if (y24 > y0 + 0.2) {
          violations.push(`${r.id} :: ${ct.spec.name} (straight24 dy=${(y24 - y0).toFixed(2)})`);
        }
      }
    }
    expect(violations).toEqual([]);
  }, 60_000);
});

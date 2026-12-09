import { describe, expect, it } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { findSafeChaletPlacement } from '../src/render/chaletPlacement.ts';

describe('base and summit chalet placement', () => {
  it('keeps both base and summit chalet footprints off ski pistes and lift corridors across all playable resorts', async () => {
    const violations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      const sector = new ResortSectorTerrain(spec);
      const lifts = sector.podLifts.flatMap((lift) =>
        lift.returnPath ? [lift.path, lift.returnPath] : [lift.path],
      );
      const terminals = sector.podLifts.flatMap((lift) => [
        { x: lift.baseX, z: lift.baseZ },
        { x: lift.summitX, z: lift.summitZ },
      ]);

      const base = findSafeChaletPlacement({
        anchorX: spec.lift.baseX,
        anchorZ: spec.lift.baseZ,
        preferredSide: spec.lift.baseX >= 0 ? -1 : 1,
        preferredDz: 12,
        bounds: sector.worldBounds,
        lifts,
        terminals,
        trailFn: (x, z) => sector.getTrailInfo(x, z),
        slopeFn: (x, z) => sector.getSlopeDeg(x, z),
      });
      const summit = findSafeChaletPlacement({
        anchorX: spec.lift.summitX,
        anchorZ: spec.lift.summitZ,
        preferredSide: spec.lift.summitX >= 0 ? -1 : 1,
        preferredDz: -8,
        bounds: sector.worldBounds,
        lifts,
        terminals,
        trailFn: (x, z) => sector.getTrailInfo(x, z),
        slopeFn: (x, z) => sector.getSlopeDeg(x, z),
      });

      if (base.outsidePisteDist < 3) {
        violations.push(`${resort.id} base chalet on trail (footOut=${base.outsidePisteDist.toFixed(1)})`);
      }
      if (summit.outsidePisteDist < 3) {
        violations.push(`${resort.id} summit chalet on trail (footOut=${summit.outsidePisteDist.toFixed(1)})`);
      }
      for (const lift of lifts) {
        if (lift.distanceTo(base.x, base.z) < 12) {
          violations.push(`${resort.id} base chalet clips lift`);
        }
        if (lift.distanceTo(summit.x, summit.z) < 12) {
          violations.push(`${resort.id} summit chalet clips lift`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

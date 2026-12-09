import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getSectorForestLayout } from '../src/sim/AlpineForestLayout.ts';

describe('Forest tree clearance from bent lift paths and terminal aprons across all 55 resorts', () => {
  it('never places trees inside lift corridors (< 11.5u) or lift terminal aprons (< 14.5u)', async () => {
    const violations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      if (!spec) continue;
      const sector = new ResortSectorTerrain(spec);
      const layout = getSectorForestLayout(sector);
      const lifts = sector.podLifts.flatMap((pod) => (pod.returnPath ? [pod.path, pod.returnPath] : [pod.path]));
      const terminals = sector.podLifts.flatMap((pod) => [
        { x: pod.baseX, z: pod.baseZ },
        { x: pod.summitX, z: pod.summitZ },
      ]);

      for (const tree of layout.allSpots) {
        for (const path of lifts) {
          const d = path.distanceTo(tree.x, tree.z);
          if (d <= 11.45) {
            violations.push(`${resort.id}: tree (${tree.x.toFixed(1)},${tree.z.toFixed(1)}) inside lift corridor (${d.toFixed(1)}u)`);
            break;
          }
        }
        for (const tm of terminals) {
          const d = Math.hypot(tree.x - tm.x, tree.z - tm.z);
          if (d <= 14.45) {
            violations.push(`${resort.id}: tree (${tree.x.toFixed(1)},${tree.z.toFixed(1)}) inside terminal apron (${d.toFixed(1)}u)`);
            break;
          }
        }
      }
    }

    expect(violations).toEqual([]);
  }, 60_000);
});

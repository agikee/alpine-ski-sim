import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain, computeSecondaryLiftPylonCount } from '../src/sim/ResortSectorTerrain.ts';
import { SECONDARY_TERMINAL_SCALE } from '../src/sim/SlopeContacts.ts';

describe('Lift terminal roof clearance and pylon sheave alignment across all 55 resorts', () => {
  it('keeps haul cables below terminal roofs inside portals and seated on pylon sheave beams', async () => {
    let totalLifts = 0;
    const roofViolations = [];
    const sheaveViolations = [];
    const shortArcViolations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      if (!spec) continue;
      const sector = new ResortSectorTerrain(spec);

      for (let i = 0; i < sector.podLifts.length; i++) {
        const pod = sector.podLifts[i];
        totalLifts++;
        const termScale = i === 0 ? 1 : SECONDARY_TERMINAL_SCALE;
        const bullwheelRelY = 3.45 * termScale;
        const roofBottomRelY = 3.89 * termScale;
        const halfDepth = 6.1 * termScale;
        const len = Math.max(1, pod.path.length);

        const baseGround = sector.getElevation(pod.baseX, pod.baseZ);
        const summitGround = sector.getElevation(pod.summitX, pod.summitZ);

        // Exact alignment at terminal bullwheels (t = 0 and t = 1)
        expect(Math.abs(sector.getPodLiftCordHeightAtT(i, 0, false) - (baseGround + bullwheelRelY))).toBeLessThan(0.05);
        expect(Math.abs(sector.getPodLiftCordHeightAtT(i, 1, false) - (summitGround + bullwheelRelY))).toBeLessThan(0.05);

        // Inside both terminal roofs (up to portal edge), cable stays strictly below roof underside
        const tPortal = Math.min(0.23, (halfDepth - 0.3) / len);
        const baseClip = sector.getPodLiftCordHeightAtT(i, tPortal, false) - (baseGround + roofBottomRelY);
        const summitClip = sector.getPodLiftCordHeightAtT(i, 1 - tPortal, false) - (summitGround + roofBottomRelY);
        if (baseClip > 0.05 || summitClip > 0.05) {
          roofViolations.push(`${resort.id} pod ${i} (${pod.name}): baseClip=${baseClip.toFixed(2)}, summitClip=${summitClip.toFixed(2)}`);
        }

        // Check intermediate pylon sheave alignment or low taut span for zero-pylon lifts
        const pylonCount = i === 0 ? sector.getLiftPylons().length : computeSecondaryLiftPylonCount(len);
        if (pylonCount === 0) {
          const midY = sector.getPodLiftCordHeightAtT(i, 0.5, false);
          const midMax = Math.max(baseGround, summitGround) + bullwheelRelY + 1.5;
          if (midY > midMax) {
            shortArcViolations.push(`${resort.id} pod ${i} (${pod.name}): midY=${midY.toFixed(2)} > ${midMax.toFixed(2)}`);
          }
        } else {
          const midPylonIdx = Math.ceil(pylonCount / 2);
          const tMid = midPylonIdx / (pylonCount + 1);
          const p = pod.path.at(tMid);
          const cordY = sector.getPodLiftCordHeightAtT(i, tMid, false);
          const gY = sector.getElevation(p.x, p.z);
          if (cordY < gY + 12.55 || cordY > gY + 13.0) {
            sheaveViolations.push(`${resort.id} pod ${i} (${pod.name}): delta=${(cordY - gY).toFixed(2)} (expected ~12.75)`);
          }
        }
      }
    }

    expect(totalLifts).toBeGreaterThanOrEqual(80);
    expect(roofViolations).toEqual([]);
    expect(shortArcViolations).toEqual([]);
    expect(sheaveViolations).toEqual([]);
  }, 60_000);
});

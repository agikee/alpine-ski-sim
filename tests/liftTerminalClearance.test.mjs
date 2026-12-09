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

  it('keeps dynamic networkSector featured lifts clear of summit and base roofs even over summit knolls', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { NetworkTerrain } = await import('../src/sim/resorts/resortNetwork.ts');
    const { buildNetworkSector, canModel } = await import('../src/sim/resorts/networkSector.ts');

    const flagshipResorts = ['epic-park-city-ut', 'ikon-asn-sm', 'epic-vail-co', 'whistler-bc', 'niseko-jp'];
    const roofViolations = [];
    let dynamicAreas = 0;

    for (const rid of flagshipResorts) {
      const netPath = path.resolve('public/resort-networks', `${rid}.json`);
      const terPath = path.resolve('public/resort-networks/terrain', `${rid}.json`);
      if (!fs.existsSync(netPath) || !fs.existsSync(terPath)) continue;
      const net = JSON.parse(fs.readFileSync(netPath, 'utf8'));
      const td = JSON.parse(fs.readFileSync(terPath, 'utf8'));
      const terrain = new NetworkTerrain(td.cols, td.rows, td.step, td.margin, td.elevations);
      const lifts = (net.features ?? []).filter((f) => f.kind === 'lift' && canModel(f)).slice(0, 6);
      for (const liftFeat of lifts) {
        let spec;
        try {
          spec = buildNetworkSector(net, terrain, liftFeat);
        } catch {
          continue;
        }
        dynamicAreas++;
        const sector = new ResortSectorTerrain(spec);
        for (let i = 0; i < sector.podLifts.length; i++) {
          const pod = sector.podLifts[i];
          const termScale = i === 0 ? 1 : SECONDARY_TERMINAL_SCALE;
          const tPortal = Math.min(0.23, (6.1 * termScale - 0.3) / Math.max(1, pod.path.length));
          const baseClip = sector.getPodLiftCordHeightAtT(i, tPortal, false) - (sector.getElevation(pod.baseX, pod.baseZ) + 3.89 * termScale);
          const sumClip = sector.getPodLiftCordHeightAtT(i, 1 - tPortal, false) - (sector.getElevation(pod.summitX, pod.summitZ) + 3.89 * termScale);
          if (baseClip > 0.05 || sumClip > 0.05) {
            roofViolations.push(`${rid} :: ${liftFeat.name || liftFeat.id} pod ${i}: base=${baseClip.toFixed(2)}, sum=${sumClip.toFixed(2)}`);
          }
        }
      }
    }

    expect(dynamicAreas).toBeGreaterThanOrEqual(20);
    expect(roofViolations).toEqual([]);
  }, 60_000);
});

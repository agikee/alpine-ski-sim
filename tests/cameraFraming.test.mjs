import { describe, expect, it } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { computeSafeCrestPose, computeSafeOverviewPose } from '../src/render/cameraFraming.ts';

describe('overview and crest camera framing across all playable resorts', () => {
  it('never places the overview camera underground or behind an occluding ridge across all 55 resorts', async () => {
    const violations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      const sector = new ResortSectorTerrain(spec);
      const pose = computeSafeOverviewPose(sector);
      const camGround = sector.getElevation(pose.camX, pose.camZ);
      if (pose.camY < camGround + 35) {
        violations.push(`${resort.id} camera too low (${pose.camY.toFixed(1)} vs ground ${camGround.toFixed(1)})`);
      }
      for (let i = 1; i < 16; i++) {
        const t = i / 16;
        const x = pose.camX + (pose.targetX - pose.camX) * t;
        const z = pose.camZ + (pose.targetZ - pose.camZ) * t;
        const rayY = pose.camY + (pose.targetY - pose.camY) * t;
        const groundY = sector.getElevation(x, z);
        if (rayY < groundY + 4) {
          violations.push(`${resort.id} sightline blocked at t=${t.toFixed(2)} (ray ${rayY.toFixed(1)} vs ground ${groundY.toFixed(1)})`);
          break;
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('frames steep-pitch crest CCTV above the slope with clear sightline across all 55 resorts', async () => {
    const violations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      const sector = new ResortSectorTerrain(spec);
      const pose = computeSafeCrestPose(sector);
      const wb = sector.worldBounds;
      if (pose.camX < wb.minX || pose.camX > wb.maxX || pose.camZ < wb.minZ || pose.camZ > wb.maxZ) {
        violations.push(`${resort.id} crest camera out of bounds`);
      }
      const camGround = sector.getElevation(pose.camX, pose.camZ);
      if (pose.camY < camGround + 28 || pose.camY < pose.targetY + 25) {
        violations.push(`${resort.id} crest camera too low (camY=${pose.camY.toFixed(1)}, ground=${camGround.toFixed(1)}, targetY=${pose.targetY.toFixed(1)})`);
      }
      for (let i = 1; i < 16; i++) {
        const t = i / 16;
        const x = pose.camX + (pose.targetX - pose.camX) * t;
        const z = pose.camZ + (pose.targetZ - pose.camZ) * t;
        const rayY = pose.camY + (pose.targetY - pose.camY) * t;
        const groundY = sector.getElevation(x, z);
        if (rayY < groundY + 3) {
          violations.push(`${resort.id} crest sightline blocked at t=${t.toFixed(2)}`);
          break;
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

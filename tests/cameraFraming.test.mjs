import { describe, expect, it } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { LiftPath } from '../src/sim/LiftPath.ts';
import { computeLiftPovPose, computeSafeCrestPose, computeSafeOverviewPose } from '../src/render/cameraFraming.ts';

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

  it('mounts Chairlift POV strictly outward from lift towers and above snow across all 55 resorts', async () => {
    const violations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      const sector = new ResortSectorTerrain(spec);
      const liftPath = new LiftPath(
        { x: spec.lift.baseX, z: spec.lift.baseZ },
        { x: spec.lift.summitX, z: spec.lift.summitZ },
        spec.lift.via ?? [],
      );
      const p = liftPath.at(0.35);
      const yaw = Math.atan2(p.dirX, p.dirZ);
      const chair = {
        x: p.x - p.dirZ * 2.9,
        y: sector.getElevation(p.x, p.z) + 12.5,
        z: p.z + p.dirX * 2.9,
        yaw,
        pitch: 0.2,
      };
      const pose = computeLiftPovPose(chair, (x, z) => sector.getElevation(x, z));
      const distFromCenterline = liftPath.distanceTo(pose.camX, pose.camZ);
      if (distFromCenterline < 5.0) {
        violations.push(`${resort.id} lift_pov too close to lift tower centerline (${distFromCenterline.toFixed(2)}u)`);
      }
      const groundY = sector.getElevation(pose.camX, pose.camZ);
      if (pose.camY < groundY + 2.1) {
        violations.push(`${resort.id} lift_pov too close to ground (${pose.camY.toFixed(1)} vs ${groundY.toFixed(1)})`);
      }
    }

    expect(violations).toEqual([]);
  });
});

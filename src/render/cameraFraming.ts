import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';

export interface CameraOverviewPose {
  camX: number;
  camY: number;
  camZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Raises `baseCamY` if needed so both the camera itself and the full 3D sightline
 * from `(camX, camY, camZ)` to `(targetX, targetY, targetZ)` stay cleanly above
 * intervening alpine ridges and terrain hills.
 */
export function ensureClearSightlineY(
  elevFn: (x: number, z: number) => number,
  camX: number,
  camZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  baseCamY: number,
  minCamGroundClearance = 30,
  minRayClearance = 14,
): number {
  let camY = Math.max(baseCamY, elevFn(camX, camZ) + minCamGroundClearance);
  const steps = 16;
  for (let i = 1; i < steps; i++) {
    const t = i / steps; // 0 = camera, 1 = target
    const x = camX + (targetX - camX) * t;
    const z = camZ + (targetZ - camZ) * t;
    const groundY = elevFn(x, z);
    const clearance = minRayClearance * (1 - t * 0.55);
    const minRayY = groundY + clearance;
    const curRayY = camY + (targetY - camY) * t;
    if (curRayY < minRayY) {
      // Solve camY_new * (1 - t) + targetY * t = minRayY
      const neededCamY = targetY + (minRayY - targetY) / Math.max(0.15, 1 - t);
      if (neededCamY > camY) camY = neededCamY;
    }
  }
  return camY;
}

/**
 * Computes a panoramic sector overview camera pose using actual sector terrain
 * elevations (never whole-resort `localBaseY` offsets that can sit hundreds of
 * units below upper-mountain sectors) with guaranteed line-of-sight clearance.
 */
export function computeSafeOverviewPose(sector?: ResortSectorTerrain | null): CameraOverviewPose {
  if (!sector) {
    return { camX: -86, camY: 122, camZ: 232, targetX: 8, targetY: 54, targetZ: -8 };
  }

  const lift = sector.spec.lift;
  const wb = sector.worldBounds;
  const targetX = clamp((lift.baseX + lift.summitX) * 0.35 + 8 * 0.3, wb.minX * 0.45, wb.maxX * 0.45);
  const targetZ = clamp((lift.baseZ + lift.summitZ) * 0.35 - 8 * 0.3, wb.minZ * 0.45, wb.maxZ * 0.45);

  const liftBaseY = sector.getElevation(lift.baseX, lift.baseZ);
  const liftSummitY = sector.getElevation(lift.summitX, lift.summitZ);
  const lowY = Math.min(liftBaseY, liftSummitY);
  const highY = Math.max(liftBaseY, liftSummitY);
  const centerGroundY = sector.getElevation(targetX, targetZ);
  const targetY = Math.max(centerGroundY + 2, lowY + (highY - lowY) * 0.38);

  const camX = lift.baseX < -20 ? 86 : -86;
  const camZ = clamp(Math.max(232, lift.baseZ + 42), wb.minZ + 24, wb.maxZ - 16);
  const baseCamY = Math.max(targetY + 68, highY + 18);

  const camY = ensureClearSightlineY(
    (x, z) => sector.getElevation(x, z),
    camX,
    camZ,
    targetX,
    targetY,
    targetZ,
    baseCamY,
    38,
    16,
  );

  return { camX, camY, camZ, targetX, targetY, targetZ };
}

/**
 * Computes a clear, elevated steep-pitch ("Crest CCTV") camera pose inside sector bounds
 * so the camera is never below the pitch or occluded by an intervening ridge.
 */
export function computeSafeCrestPose(sector?: ResortSectorTerrain | null): CameraOverviewPose {
  if (!sector) {
    return { camX: 54, camY: 112, camZ: 64, targetX: -2, targetY: 64, targetZ: -12 };
  }

  const sp = sector.steepPitchFocus;
  const wb = sector.worldBounds;
  const targetX = sp ? sp.x : -2;
  const targetZ = sp ? sp.z : -12;
  const targetY = sector.getElevation(targetX, targetZ) + 2;

  const sideSign = targetX >= 0 ? -1 : 1;
  const camX = clamp(targetX + sideSign * 56, wb.minX + 14, wb.maxX - 14);
  const camZ = clamp(targetZ + 76, wb.minZ + 14, wb.maxZ - 14);
  const camGround = sector.getElevation(camX, camZ);
  const baseCamY = Math.max(targetY + 32, camGround + 42);

  const camY = ensureClearSightlineY(
    (x, z) => sector.getElevation(x, z),
    camX,
    camZ,
    targetX,
    targetY,
    targetZ,
    baseCamY,
    30,
    12,
  );

  return { camX, camY, camZ, targetX, targetY, targetZ };
}

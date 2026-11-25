export interface TrailSample {
  /** Signed distance inside primary piste: <= 0 inside groomed piste, > 0 outside on off-piste rock/ridge */
  outsidePisteDist: number;
  /** 0..1 normalized factor (1 = center of groomed piste, 0 = steep cirque wall) */
  pisteMask: number;
  /** Center X of the nearest piste corridor at this Z */
  nearestCenterX: number;
  /** Half-width of the trail corridor at this Z */
  corridorHalfWidth: number;
  /** 1 inside central tree island [z in -235..-80], 0 outside */
  islandMask: number;
  /** Optional index of nearest compiled sector trail (or -1 outside runs / default bowl) */
  nearestTrailIdx?: number;
}

export const WORLD_MIN_X = -210;
export const WORLD_MAX_X = 210;
export const WORLD_MIN_Z = -325;
export const WORLD_MAX_Z = 325;

// Lift line endpoints (straight 2D chord along East bowl margin over gentle snowy glades)
export const LIFT_BASE_X = 68;
export const LIFT_BASE_Z = 258;
export const LIFT_SUMMIT_X = 40;
export const LIFT_SUMMIT_Z = -272;

export interface LiftPylonSpec {
  x: number;
  z: number;
  radius: number;
}

export const LIFT_PYLON_COUNT = 8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function ridgedFbm(x: number, z: number): number {
  let sum = 0;
  let amp = 0.56;
  let freq = 1.0;
  for (let i = 0; i < 4; i++) {
    const n = valueNoise2D(x * freq + i * 19.3, z * freq - i * 11.7);
    const ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
    sum += ridge * ridge * amp;
    freq *= 2.07;
    amp *= 0.48;
  }
  return sum;
}

/** Smooth analytical base elevation profile down the bowl axis Z (-325 North summit -> +325 South base). */
function getBaseFallLineElevation(z: number): number {
  // Base elevation ~12m at z = +265; climbs smoothly northward (-Z).
  // Piecewise-smooth slope function integrated analytically in discrete steps at startup LUT
  // or evaluated directly via smooth sigmoids. Using a closed-form softplus/logistic sum guarantees C^infinity smoothness!
  const u = clamp(z, -330, 330);

  // Integral helper: int_u^265 logistic((265 - s)/w) -> softplus!
  // Wait: defining elevation directly as smooth monotonic sum of soft-ramps going uphill (-Z):
  // Let s = 265 - z (distance uphill from base corral, 0 at z=+265, 540 at z=-275).
  const s = 265 - u;

  // Base corral slope ~0.025, gentle runout (s in 10..170) ~0.15, steep blind pitch (s in 170..280) ~0.525 (~27.7 deg!),
  // upper bowl/trails (s in 280..540) ~0.235 (~13.2 deg), north headwall steepens behind summit station (s > 548).
  const rampRunout = Math.log1p(Math.exp((s - 8) / 14)) * 14 * 0.145;
  const rampWallIn = Math.log1p(Math.exp((s - 182) / 11)) * 11 * 0.365;
  const rampWallOut = Math.log1p(Math.exp((s - 278) / 11)) * 11 * -0.295;
  const rampUpper = Math.log1p(Math.exp((s - 340) / 22)) * 22 * 0.03;
  const headwall = Math.log1p(Math.exp((s - 552) / 10)) * 10 * 0.85;
  const southDrop = Math.max(0, u - 285) * 0.06;

  return 11.5 + Math.max(-4, s) * 0.025 + rampRunout + rampWallIn + rampWallOut + rampUpper + headwall - southDrop;
}

/** West and East upper trail splines converging cleanly into the Y-junction at Z = -75. */
export function getWestTrailCenterX(z: number): number {
  if (z >= -70) {
    return -5.5 * Math.sin(z * 0.014);
  }
  const t = smoothstep(-70, -170, z);
  const rejoin = smoothstep(-245, -285, z);
  return (-64 * t * (1 - 0.68 * rejoin)) - 5.5 * Math.sin(z * 0.014) * (1 - t);
}

export function getEastTrailCenterX(z: number): number {
  if (z >= -70) {
    return -5.5 * Math.sin(z * 0.014);
  }
  const t = smoothstep(-70, -170, z);
  const rejoin = smoothstep(-245, -285, z);
  return (58 * t * (1 - 0.58 * rejoin)) - 5.5 * Math.sin(z * 0.014) * (1 - t);
}

const SCRATCH_TRAIL_INFO: TrailSample = {
  outsidePisteDist: 0,
  pisteMask: 1,
  nearestCenterX: 0,
  corridorHalfWidth: 40,
  islandMask: 0,
};

export function getTrailInfoInto(x: number, z: number, out: TrailSample): TrailSample {
  const meander = -5.5 * Math.sin(z * 0.014);

  if (z < -78 && z > -268) {
    const cxW = getWestTrailCenterX(z);
    const cxE = getEastTrailCenterX(z);
    const wHalf = 34.0 + 4.0 * smoothstep(-78, -110, z);
    const eHalf = 36.0 + 4.0 * smoothstep(-78, -110, z);

    const dW = Math.abs(x - cxW) - wHalf;
    const dE = Math.abs(x - cxE) - eHalf;
    const dMin = Math.min(dW, dE);
    const useW = dW <= dE;

    // Island mask rises smoothly between the two converging runs
    const zIsland = smoothstep(-78, -108, z) * (1 - smoothstep(-225, -252, z));
    const islandHalf = Math.max(0, (cxE - eHalf) - (cxW + wHalf)) * 0.5;
    const xIslandCenter = 0.5 * (cxW + cxE);
    const islandDist = Math.abs(x - xIslandCenter);
    const islandMask = islandHalf > 3 ? zIsland * (1 - smoothstep(islandHalf - 3, islandHalf + 5, islandDist)) : 0;

    out.outsidePisteDist = dMin;
    out.pisteMask = 1 - smoothstep(-4, 14, dMin);
    out.nearestCenterX = useW ? cxW : cxE;
    out.corridorHalfWidth = useW ? wHalf : eHalf;
    out.islandMask = islandMask;
    out.nearestTrailIdx = undefined;
    return out;
  }

  // Main Y-junction, steep wall, lower apron & base corral
  const baseExpand = smoothstep(145, 255, z) * 46;
  const summitExpand = smoothstep(-245, -278, z) * 16;
  const pinchWall = -6 * Math.exp(-((z - 25) * (z - 25)) / (45 * 45));
  const halfW = 56 + baseExpand + summitExpand + pinchWall;
  const distOut = Math.abs(x - meander) - halfW;

  out.outsidePisteDist = distOut;
  out.pisteMask = 1 - smoothstep(-4, 16, distOut);
  out.nearestCenterX = meander;
  out.corridorHalfWidth = halfW;
  out.islandMask = 0;
  out.nearestTrailIdx = undefined;
  return out;
}

export function getTrailInfo(x: number, z: number): TrailSample {
  return getTrailInfoInto(x, z, {
    outsidePisteDist: 0,
    pisteMask: 1,
    nearestCenterX: 0,
    corridorHalfWidth: 40,
    islandMask: 0,
  });
}

/** Full C^1/C^2 high-alpine cirque terrain height in meters. */
export function getBaseElevation(x: number, z: number): number {
  const baseY = getBaseFallLineElevation(z);
  const trail = getTrailInfoInto(x, z, SCRATCH_TRAIL_INFO);

  // Subtle natural cross-fall dish inside main bowl so snow feels organic, never a flat plane
  const bowlDish =
    0.0022 * Math.pow(clamp(Math.abs(x - trail.nearestCenterX) / 48, 0, 1.4), 2) * 8.0 *
    (1 - smoothstep(200, 260, z));

  // East trail slight elevation shelf for multi-dimensional sculpted topography
  const eastShelf = trail.nearestCenterX > 15 && z < -85 ? 2.4 * smoothstep(15, 50, x) * (1 - smoothstep(-245, -275, z)) : 0;

  // Central forested alpine island between West & East upper runs
  const islandBump = trail.islandMask * (6.2 + 2.4 * ridgedFbm(x * 0.04, z * 0.04));

  // Two-stage cirque terrain: gentle snowy spruce-lined shoulders first, then sculpted granite peaks outside
  const sideRiseDist = Math.max(0, trail.outsidePisteDist);
  const southClearance = 1 - smoothstep(245, 305, z);
  const edgeSmooth = smoothstep(0, 14, sideRiseDist);
  const shoulderRise =
    Math.min(sideRiseDist, 45) * 0.24 +
    smoothstep(0, 18, sideRiseDist) * 3.2 * ridgedFbm(x * 0.025, z * 0.025);
  const outerRidge =
    Math.pow(Math.max(0, sideRiseDist - 38), 1.22) *
    0.56 *
    (0.65 + 0.55 * ridgedFbm(x * 0.018, z * 0.018)) +
    Math.max(0, sideRiseDist - 26) * 0.24 * (ridgedFbm(x * 0.055 + 2.3, z * 0.045 - 1.1) - 0.35);
  const sideWall = edgeSmooth * southClearance * (shoulderRise + outerRidge);

  // Additional distant skyline peaks on North-West and North-East cirque shoulders
  const nwPeak =
    Math.exp(-((x + 155) * (x + 155) / (68 * 68) + (z + 245) * (z + 245) / (85 * 85))) *
    (52 + 28 * ridgedFbm(x * 0.03, z * 0.03));
  const nePeak =
    Math.exp(-((x - 155) * (x - 155) / (68 * 68) + (z + 235) * (z + 235) / (85 * 85))) *
    (56 + 26 * ridgedFbm(x * 0.032 + 4.1, z * 0.032));
  const northHeadwallDetail =
    smoothstep(-278, -320, z) * (18 + 26 * ridgedFbm(x * 0.028 + 1.7, z * 0.028));

  // Gentle rolling micro-terrain on groomed slope
  const pisteUndulation =
    trail.pisteMask * (0.45 * Math.sin(x * 0.045 + z * 0.022) + 0.35 * Math.cos(z * 0.034));

  return baseY + bowlDish + eastShelf + islandBump + sideWall + nwPeak + nePeak + northHeadwallDetail + pisteUndulation;
}

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

/** Zero-allocation finite-difference surface unit normal writer. */
export function getSurfaceNormalInto(x: number, z: number, out: Vec3Tuple): Vec3Tuple {
  const eps = 0.6;
  const hL = getBaseElevation(x - eps, z);
  const hR = getBaseElevation(x + eps, z);
  const hD = getBaseElevation(x, z - eps);
  const hU = getBaseElevation(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  out.x = nx * invLen;
  out.y = ny * invLen;
  out.z = nz * invLen;
  return out;
}

/** Finite-difference surface unit normal at (x, z). */
export function getSurfaceNormal(x: number, z: number): Vec3Tuple {
  return getSurfaceNormalInto(x, z, { x: 0, y: 1, z: 0 });
}

/** Local terrain slope angle in degrees (0 = flat, 27 = steep wall). */
export function getSlopeAngleDeg(x: number, z: number): number {
  const n = getSurfaceNormal(x, z);
  return (Math.acos(clamp(n.y, -1, 1)) * 180) / Math.PI;
}

/**
 * Checks if the convex blind roll-over crest (or ridge) physically occludes sightline
 * from an uphill viewer's eyes (+1.45m) to a downhill target's torso (+1.05m).
 */
export function isSightlineOccluded(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  samples = 7,
): boolean {
  const ay = getBaseElevation(ax, az) + 1.45;
  const by = getBaseElevation(bx, bz) + 1.05;
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const sx = ax + (bx - ax) * t;
    const sz = az + (bz - az) * t;
    const rayY = ay + (by - ay) * t;
    const groundY = getBaseElevation(sx, sz);
    if (groundY > rayY - 0.05) {
      return true;
    }
  }
  return false;
}

/** Compute fixed world (x, z) positions of intermediate chairlift pylons along straight cable chord. */
export function getLiftPylons(): LiftPylonSpec[] {
  const pylons: LiftPylonSpec[] = [];
  for (let i = 1; i <= LIFT_PYLON_COUNT; i++) {
    const t = i / (LIFT_PYLON_COUNT + 1);
    pylons.push({
      x: LIFT_BASE_X + (LIFT_SUMMIT_X - LIFT_BASE_X) * t,
      z: LIFT_BASE_Z + (LIFT_SUMMIT_Z - LIFT_BASE_Z) * t,
      radius: 1.85,
    });
  }
  return pylons;
}

export function getLiftCordHeightAtT(t: number): number {
  const x = LIFT_BASE_X + (LIFT_SUMMIT_X - LIFT_BASE_X) * t;
  const z = LIFT_BASE_Z + (LIFT_SUMMIT_Z - LIFT_BASE_Z) * t;
  const groundY = getBaseElevation(x, z);
  // 12.6m tower cross-arm height smoothly dropping to 3.4m inside base/summit terminals
  const endDrop = smoothstep(0.0, 0.08, t) * (1 - smoothstep(0.92, 1.0, t));
  // Gentle catenary sag between towers
  const pylonPeriod = t * (LIFT_PYLON_COUNT + 1);
  const spanFrac = pylonPeriod - Math.floor(pylonPeriod);
  const catenarySag = Math.sin(spanFrac * Math.PI) * 1.15 * endDrop;
  return groundY + 3.45 + endDrop * 9.3 - catenarySag;
}

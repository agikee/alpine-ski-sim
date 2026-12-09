import type { LiftPath } from '../sim/LiftPath.ts';

export interface ChaletPlacement {
  x: number;
  z: number;
  yaw: number;
  outsidePisteDist: number;
  slopeDeg: number;
}

export interface ChaletPlacementInput {
  anchorX: number;
  anchorZ: number;
  preferredSide: -1 | 1;
  preferredDz: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  lifts: ReadonlyArray<LiftPath>;
  terminals: ReadonlyArray<{ x: number; z: number }>;
  trailFn: (x: number, z: number) => { outsidePisteDist?: number };
  slopeFn: (x: number, z: number) => number;
  minPisteClearance?: number;
  footprintHalfX?: number;
  footprintHalfZ?: number;
  minLiftClearance?: number;
  minTerminalClearance?: number;
}

const DEFAULT_RADII = [22, 28, 35, 43, 52, 62, 74, 88] as const;
const ANGLE_STEPS = 24;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function minFootprintPisteDist(
  x: number,
  z: number,
  yaw: number,
  hx: number,
  hz: number,
  trailFn: (x: number, z: number) => { outsidePisteDist?: number },
): number {
  let minD = trailFn(x, z).outsidePisteDist ?? 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * hx;
      const lz = sz * hz;
      const wx = x + lx * c + lz * s;
      const wz = z - lx * s + lz * c;
      const d = trailFn(wx, wz).outsidePisteDist ?? 0;
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function minLiftDistance(
  x: number,
  z: number,
  lifts: ReadonlyArray<LiftPath>,
): number {
  let minD = Infinity;
  for (let i = 0; i < lifts.length; i++) {
    const d = lifts[i].distanceTo(x, z);
    if (d < minD) minD = d;
  }
  return minD;
}

function minTerminalDistance(
  x: number,
  z: number,
  terminals: ReadonlyArray<{ x: number; z: number }>,
): number {
  let minD = Infinity;
  for (let i = 0; i < terminals.length; i++) {
    const d = Math.hypot(x - terminals[i].x, z - terminals[i].z);
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Deterministically places a base or summit day lodge near its lift terminal while
 * keeping the entire building footprint off groomed/mapped ski pistes, clear of lift
 * cables and terminals, and on realistic alpine grades facing the lift plaza.
 */
export function findSafeChaletPlacement(input: ChaletPlacementInput): ChaletPlacement {
  const {
    anchorX,
    anchorZ,
    preferredSide,
    preferredDz,
    bounds,
    lifts,
    terminals,
    trailFn,
    slopeFn,
    minPisteClearance = 4.0,
    footprintHalfX = 8.5,
    footprintHalfZ = 6.5,
    minLiftClearance = 13.5,
    minTerminalClearance = 18.0,
  } = input;

  const margin = Math.max(footprintHalfX, footprintHalfZ) + 4;
  const minX = bounds.minX + margin;
  const maxX = bounds.maxX - margin;
  const minZ = bounds.minZ + margin;
  const maxZ = bounds.maxZ - margin;
  const prefX = clamp(anchorX + preferredSide * 27, minX, maxX);
  const prefZ = clamp(anchorZ + preferredDz, minZ, maxZ);

  let bestSafeScore = Infinity;
  let bestSafePlacement: ChaletPlacement | null = null;
  let bestFallbackScore = Infinity;
  let bestFallbackPlacement: ChaletPlacement | null = null;

  const evaluate = (rawX: number, rawZ: number): void => {
    const x = clamp(rawX, minX, maxX);
    const z = clamp(rawZ, minZ, maxZ);
    const yaw = Math.atan2(anchorX - x, anchorZ - z);
    const centerOut = trailFn(x, z).outsidePisteDist ?? 0;
    const footOut = minFootprintPisteDist(x, z, yaw, footprintHalfX, footprintHalfZ, trailFn);
    const liftD = minLiftDistance(x, z, lifts);
    const termD = minTerminalDistance(x, z, terminals);
    const slopeDeg = slopeFn(x, z);
    const distToAnchor = Math.hypot(x - anchorX, z - anchorZ);
    const distToPref = Math.hypot(x - prefX, z - prefZ);

    const safe =
      footOut >= minPisteClearance &&
      liftD >= minLiftClearance &&
      termD >= minTerminalClearance;

    if (safe) {
      // Prefer proximity to lift terminal & preferred plaza side, plus flatter alpine ground.
      const slopePenalty = Math.max(0, slopeDeg - 16) * 2.8;
      const score = distToAnchor * 1.0 + distToPref * 0.25 + slopePenalty;
      if (score < bestSafeScore) {
        bestSafeScore = score;
        bestSafePlacement = { x, z, yaw, outsidePisteDist: footOut, slopeDeg };
      }
      return;
    }

    // Fallback maximizes clearance off trails and lifts if a tight corridor leaves no ideal spot.
    const pistePenalty = Math.max(0, minPisteClearance - footOut) * 14 + Math.max(0, -centerOut) * 20;
    const liftPenalty = Math.max(0, minLiftClearance - liftD) * 12;
    const termPenalty = Math.max(0, minTerminalClearance - termD) * 8;
    const slopePenalty = Math.max(0, slopeDeg - 22) * 1.5;
    const fallbackScore = pistePenalty + liftPenalty + termPenalty + distToAnchor * 0.35 + slopePenalty;
    if (fallbackScore < bestFallbackScore) {
      bestFallbackScore = fallbackScore;
      bestFallbackPlacement = { x, z, yaw, outsidePisteDist: footOut, slopeDeg };
    }
  };

  evaluate(prefX, prefZ);
  evaluate(anchorX - preferredSide * 27, anchorZ + preferredDz);

  for (const r of DEFAULT_RADII) {
    for (let k = 0; k < ANGLE_STEPS; k++) {
      const ang = (k / ANGLE_STEPS) * Math.PI * 2;
      evaluate(anchorX + Math.cos(ang) * r, anchorZ + Math.sin(ang) * r);
    }
  }

  return bestSafePlacement ?? bestFallbackPlacement ?? {
    x: prefX,
    z: prefZ,
    yaw: Math.atan2(anchorX - prefX, anchorZ - prefZ),
    outsidePisteDist: trailFn(prefX, prefZ).outsidePisteDist ?? 0,
    slopeDeg: slopeFn(prefX, prefZ),
  };
}

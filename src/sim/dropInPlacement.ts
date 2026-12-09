import type { ResortSectorTerrain } from './ResortSectorTerrain.ts';
import { SECONDARY_TERMINAL_SCALE } from './SlopeContacts.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

const PRIMARY_TERMINAL_CLEARANCE = 7.5;

function isClearOfLiftTerminals(sector: ResortSectorTerrain, x: number, z: number): boolean {
  for (let i = 0; i < sector.podLifts.length; i++) {
    const pod = sector.podLifts[i];
    const r = PRIMARY_TERMINAL_CLEARANCE * (i === 0 ? 1 : SECONDARY_TERMINAL_SCALE);
    const minSq = r * r;
    const dbx = x - pod.baseX;
    const dbz = z - pod.baseZ;
    if (dbx * dbx + dbz * dbz < minSq) return false;
    const dsx = x - pod.summitX;
    const dsz = z - pod.summitZ;
    if (dsx * dsx + dsz * dsz < minSq) return false;
  }
  return true;
}

/**
 * Computes a smooth downhill launch heading (yaw) at `dropProg` by sighting ~18-25m ahead
 * along the trail centerline so hairpins or jittery tangents never aim the rider into an uphill bank.
 */
export function computeDropInLaunchYaw(
  sector: ResortSectorTerrain,
  trailIdx: number,
  dropProg: number,
): number {
  const ct = sector.compiledTrails[trailIdx];
  const pt0 = sector.samplePointAtProgress(trailIdx, dropProg);
  if (!ct) return Math.atan2(pt0.tangentX, pt0.tangentZ);
  const runShare = ct.spec.mappedReturn ? ct.coreEndP : 1;
  const chordStep = Math.min(0.035, Math.max(0.014, (runShare - dropProg) * 0.16));
  const ptAhead = sector.samplePointAtProgress(trailIdx, Math.min(runShare - 0.005, dropProg + chordStep));
  const dx = ptAhead.x - pt0.x;
  const dz = ptAhead.z - pt0.z;
  if (dx * dx + dz * dz > 1.0) {
    return Math.atan2(dx, dz);
  }
  return Math.atan2(pt0.tangentX, pt0.tangentZ);
}

/**
 * Ensures a ski run drop-in launches the rider onto a genuine downhill slope clear of lift terminals
 * and uphill summit rollers / hairpin banks (which would stall or slide the player backwards).
 * Respects `courseRide` (returns `0` unchanged so surveyed long courses start at their exact start).
 */
export function computeDownhillDropInProgress(
  sector: ResortSectorTerrain,
  trailIdx: number,
  baseDropProg: number,
): number {
  if (sector.spec.courseRide) return 0;
  const ct = sector.compiledTrails[trailIdx];
  if (!ct) return baseDropProg;

  const runShare = ct.spec.mappedReturn ? ct.coreEndP : 1;
  const maxSearchP = clamp(runShare - 0.14, baseDropProg, Math.max(baseDropProg, runShare - 0.05));
  const lookStep = Math.min(0.04, Math.max(0.015, (runShare - baseDropProg) * 0.2));

  const evaluateDrop = (p: number): { drop: number; bump: number; straightDrop: number; straightBump: number; clear: boolean } => {
    const pMid = Math.min(runShare - 0.01, p + lookStep * 0.5);
    const pAhead = Math.min(runShare - 0.005, p + lookStep);
    const pt0 = sector.samplePointAtProgress(trailIdx, p);
    const ptMid = sector.samplePointAtProgress(trailIdx, pMid);
    const ptAhead = sector.samplePointAtProgress(trailIdx, pAhead);
    const y0 = sector.getElevation(pt0.x, pt0.z);
    const yMid = sector.getElevation(ptMid.x, ptMid.z);
    const yAhead = sector.getElevation(ptAhead.x, ptAhead.z);

    const yaw = computeDropInLaunchYaw(sector, trailIdx, p);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const y12 = sector.getElevation(pt0.x + fx * 12, pt0.z + fz * 12);
    const y24 = sector.getElevation(pt0.x + fx * 24, pt0.z + fz * 24);
    const clear =
      isClearOfLiftTerminals(sector, pt0.x, pt0.z) &&
      isClearOfLiftTerminals(sector, pt0.x + fx * 9, pt0.z + fz * 9) &&
      isClearOfLiftTerminals(sector, pt0.x + fx * 18, pt0.z + fz * 18);

    return {
      drop: yAhead - y0,
      bump: yMid - y0,
      straightDrop: y24 - y0,
      straightBump: y12 - y0,
      clear,
    };
  };

  const scoreDrop = (ev: ReturnType<typeof evaluateDrop>): number =>
    (ev.clear ? 0 : 1000) +
    (ev.straightDrop > 0 ? 50 + ev.straightDrop * 20 : ev.straightDrop) +
    (ev.straightBump > 0 ? 25 + ev.straightBump * 15 : 0) +
    ev.drop;

  const initial = evaluateDrop(baseDropProg);
  // Already clear of terminals and cleanly descending along both trail & straight launch runway
  if (initial.clear && initial.drop <= -0.15 && initial.bump <= 0.06 && initial.straightDrop <= -0.25 && initial.straightBump <= 0.05) {
    return baseDropProg;
  }

  let bestP = baseDropProg;
  let bestScore = scoreDrop(initial);
  for (let p = baseDropProg + 0.015; p <= maxSearchP + 1e-6; p += 0.015) {
    const clampedP = Math.min(p, maxSearchP);
    const ev = evaluateDrop(clampedP);
    if (ev.clear && ev.drop <= -0.20 && ev.bump <= 0.05 && ev.straightDrop <= -0.35 && ev.straightBump <= 0.0) {
      return clampedP;
    }
    const score = scoreDrop(ev);
    if (score < bestScore) {
      bestScore = score;
      bestP = clampedP;
    }
  }
  return bestP;
}

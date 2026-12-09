import type { ResortSectorTerrain } from './ResortSectorTerrain.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Ensures a ski run drop-in launches the rider onto a genuine downhill slope rather than
 * an uphill summit roller or flat lip (which would stall or slide the player backwards).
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
  const maxSearchP = clamp(Math.min(baseDropProg + 0.45, runShare - 0.14), baseDropProg, Math.max(baseDropProg, runShare - 0.05));
  const lookStep = Math.min(0.04, Math.max(0.015, (runShare - baseDropProg) * 0.2));

  const sampleDrop = (p: number): { drop: number; bump: number } => {
    const pMid = Math.min(runShare - 0.01, p + lookStep * 0.5);
    const pAhead = Math.min(runShare - 0.005, p + lookStep);
    const pt0 = sector.samplePointAtProgress(trailIdx, p);
    const ptMid = sector.samplePointAtProgress(trailIdx, pMid);
    const ptAhead = sector.samplePointAtProgress(trailIdx, pAhead);
    const y0 = sector.getElevation(pt0.x, pt0.z);
    const yMid = sector.getElevation(ptMid.x, ptMid.z);
    const yAhead = sector.getElevation(ptAhead.x, ptAhead.z);
    return {
      drop: yAhead - y0, // negative means downhill
      bump: yMid - y0,   // positive means intermediate uphill lip
    };
  };

  const initial = sampleDrop(baseDropProg);
  // Already cleanly descending with no uphill roller right ahead
  if (initial.drop <= -0.15 && initial.bump <= 0.06) {
    return baseDropProg;
  }

  let bestP = baseDropProg;
  let bestDrop = initial.drop;
  for (let p = baseDropProg + 0.015; p <= maxSearchP + 1e-6; p += 0.015) {
    const clampedP = Math.min(p, maxSearchP);
    const { drop, bump } = sampleDrop(clampedP);
    if (drop <= -0.20 && bump <= 0.05) {
      return clampedP;
    }
    if (drop < bestDrop) {
      bestDrop = drop;
      bestP = clampedP;
    }
  }
  return bestP;
}

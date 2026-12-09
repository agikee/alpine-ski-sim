import {
  LIFT_BASE_X,
  LIFT_BASE_Z,
  LIFT_SUMMIT_X,
  LIFT_SUMMIT_Z,
  getBaseElevation,
  getSlopeAngleDeg,
  getTrailInfo,
} from './BowlTerrain.ts';
import { LiftPath } from './LiftPath.ts';
import type { ResortSectorTerrain } from './ResortSectorTerrain.ts';

export interface TreeSpot {
  x: number;
  y: number;
  z: number;
  scale: number;
  rot: number;
  leanX: number;
  leanZ: number;
  tint: number;
  trunkRadius: number;
}

export interface TreeAvoidanceSample {
  steerYawDelta: number;
  speedScale: number;
  nearestClearanceM: number;
}

export interface TreeCollisionResolution {
  x: number;
  z: number;
  pushed: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Flat typed-array 2D spatial hash over sector conifer/birch trunks for O(1) glade
 * slalom avoidance and zero-penetration trunk separation during SkierSimulation steps.
 */
export class TreeSpatialHash {
  public readonly treeCount: number;
  public readonly treeX: Float32Array;
  public readonly treeZ: Float32Array;
  public readonly treeRadius: Float32Array;

  private readonly minX: number;
  private readonly minZ: number;
  private readonly cellSize = 8.0;
  private readonly gridW: number;
  private readonly gridH: number;
  private readonly cellHead: Int32Array;
  private readonly treeNext: Int32Array;

  constructor(
    trees: ReadonlyArray<TreeSpot>,
    worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  ) {
    this.treeCount = trees.length;
    this.treeX = new Float32Array(this.treeCount);
    this.treeZ = new Float32Array(this.treeCount);
    this.treeRadius = new Float32Array(this.treeCount);
    this.minX = worldBounds.minX;
    this.minZ = worldBounds.minZ;
    this.gridW = Math.max(1, Math.ceil((worldBounds.maxX - worldBounds.minX) / this.cellSize) + 1);
    this.gridH = Math.max(1, Math.ceil((worldBounds.maxZ - worldBounds.minZ) / this.cellSize) + 1);
    this.cellHead = new Int32Array(this.gridW * this.gridH).fill(-1);
    this.treeNext = new Int32Array(this.treeCount).fill(-1);

    for (let i = 0; i < this.treeCount; i++) {
      const t = trees[i];
      this.treeX[i] = t.x;
      this.treeZ[i] = t.z;
      this.treeRadius[i] = t.trunkRadius;
      const gx = clamp(Math.floor((t.x - this.minX) / this.cellSize), 0, this.gridW - 1);
      const gz = clamp(Math.floor((t.z - this.minZ) / this.cellSize), 0, this.gridH - 1);
      const cell = gz * this.gridW + gx;
      this.treeNext[i] = this.cellHead[cell];
      this.cellHead[cell] = i;
    }
  }

  public computeAvoidanceInto(
    x: number,
    z: number,
    vx: number,
    vz: number,
    lookaheadSec: number,
    bodyRadius: number,
    out: TreeAvoidanceSample,
  ): TreeAvoidanceSample {
    out.steerYawDelta = 0;
    out.speedScale = 1.0;
    out.nearestClearanceM = 99;
    if (this.treeCount === 0) return out;

    const speed = Math.hypot(vx, vz);
    const dirX = speed > 0.25 ? vx / speed : 0;
    const dirZ = speed > 0.25 ? vz / speed : 1;
    const lookDist = clamp(speed * lookaheadSec, 4.5, 13.5);
    const scanX = x + dirX * (lookDist * 0.45);
    const scanZ = z + dirZ * (lookDist * 0.45);
    const cx = clamp(Math.floor((scanX - this.minX) / this.cellSize), 0, this.gridW - 1);
    const cz = clamp(Math.floor((scanZ - this.minZ) / this.cellSize), 0, this.gridH - 1);

    const gxMin = Math.max(0, cx - 1);
    const gxMax = Math.min(this.gridW - 1, cx + 1);
    const gzMin = Math.max(0, cz - 1);
    const gzMax = Math.min(this.gridH - 1, cz + 1);

    let accumSteer = 0;
    let minClearance = 99;

    for (let gz = gzMin; gz <= gzMax; gz++) {
      const rowOff = gz * this.gridW;
      for (let gx = gxMin; gx <= gxMax; gx++) {
        for (let ti = this.cellHead[rowOff + gx]; ti >= 0; ti = this.treeNext[ti]) {
          const rx = this.treeX[ti] - x;
          const rz = this.treeZ[ti] - z;
          const dist = Math.hypot(rx, rz);
          const minSep = this.treeRadius[ti] + bodyRadius;
          const clearance = dist - minSep;
          if (clearance < minClearance) minClearance = clearance;
          if (dist > lookDist || dist < 1e-4) continue;

          const along = rx * dirX + rz * dirZ;
          if (along < -minSep) continue;
          // Positive yaw turns toward (dirZ, -dirX), the rider's right.
          const lateralRight = rx * dirZ - rz * dirX;
          const corridorClearance = Math.abs(lateralRight) - (minSep + 1.05);
          if (corridorClearance < 0.75) {
            const urgency = clamp(1 - along / lookDist, 0.15, 1.0) * clamp((0.75 - corridorClearance) / 1.85, 0.25, 1.5);
            const turnDir = lateralRight >= 0 ? -1 : 1;
            accumSteer += turnDir * urgency * 0.85;
            if (along > 0 && along < lookDist * 0.55) {
              out.speedScale = Math.min(out.speedScale, clamp(0.76 + clearance * 0.08, 0.68, 0.96));
            }
          }
        }
      }
    }

    out.steerYawDelta = clamp(accumSteer, -1.05, 1.05);
    out.nearestClearanceM = minClearance;
    return out;
  }

  public resolveTrunkCollisionInto(
    x: number,
    z: number,
    bodyRadius: number,
    out: TreeCollisionResolution,
  ): TreeCollisionResolution {
    out.x = x;
    out.z = z;
    out.pushed = false;
    if (this.treeCount === 0) return out;

    for (let pass = 0; pass < 2; pass++) {
      const cx = clamp(Math.floor((out.x - this.minX) / this.cellSize), 0, this.gridW - 1);
      const cz = clamp(Math.floor((out.z - this.minZ) / this.cellSize), 0, this.gridH - 1);
      const gxMin = Math.max(0, cx - 1);
      const gxMax = Math.min(this.gridW - 1, cx + 1);
      const gzMin = Math.max(0, cz - 1);
      const gzMax = Math.min(this.gridH - 1, cz + 1);

      let moved = false;
      for (let gz = gzMin; gz <= gzMax; gz++) {
        const rowOff = gz * this.gridW;
        for (let gx = gxMin; gx <= gxMax; gx++) {
          for (let ti = this.cellHead[rowOff + gx]; ti >= 0; ti = this.treeNext[ti]) {
            const dx = out.x - this.treeX[ti];
            const dz = out.z - this.treeZ[ti];
            const minDist = this.treeRadius[ti] + bodyRadius + 0.05;
            const dSq = dx * dx + dz * dz;
            if (dSq < minDist * minDist) {
              const d = Math.sqrt(dSq);
              const nx = d > 1e-4 ? dx / d : 1;
              const nz = d > 1e-4 ? dz / d : 0;
              out.x = this.treeX[ti] + nx * minDist;
              out.z = this.treeZ[ti] + nz * minDist;
              out.pushed = true;
              moved = true;
            }
          }
        }
      }
      if (!moved) break;
    }
    return out;
  }

  public countPenetrations(x: number, z: number, bodyRadius: number): number {
    if (this.treeCount === 0) return 0;
    const cx = clamp(Math.floor((x - this.minX) / this.cellSize), 0, this.gridW - 1);
    const cz = clamp(Math.floor((z - this.minZ) / this.cellSize), 0, this.gridH - 1);
    const gxMin = Math.max(0, cx - 1);
    const gxMax = Math.min(this.gridW - 1, cx + 1);
    const gzMin = Math.max(0, cz - 1);
    const gzMax = Math.min(this.gridH - 1, cz + 1);
    let hits = 0;
    for (let gz = gzMin; gz <= gzMax; gz++) {
      const rowOff = gz * this.gridW;
      for (let gx = gxMin; gx <= gxMax; gx++) {
        for (let ti = this.cellHead[rowOff + gx]; ti >= 0; ti = this.treeNext[ti]) {
          const minDist = this.treeRadius[ti] + bodyRadius;
          if (Math.hypot(x - this.treeX[ti], z - this.treeZ[ti]) < minDist) {
            hits++;
          }
        }
      }
    }
    return hits;
  }
}

export interface SectorForestLayout {
  pineSpots: TreeSpot[];
  birchSpots: TreeSpot[];
  firSpots: TreeSpot[];
  allSpots: TreeSpot[];
  spatialHash: TreeSpatialHash;
}

const BOWL_KEY = {};
const FOREST_CACHE = new WeakMap<object, SectorForestLayout>();

export function getSectorForestLayout(sector: ResortSectorTerrain | null): SectorForestLayout {
  const cacheKey = sector ?? BOWL_KEY;
  const cached = FOREST_CACHE.get(cacheKey);
  if (cached) return cached;

  const pineSpots: TreeSpot[] = [];
  const birchSpots: TreeSpot[] = [];
  const firSpots: TreeSpot[] = [];
  const allSpots: TreeSpot[] = [];

  const resortId = sector?.spec.resortId ?? 'heavenly-tahoe';
  const birchRatio = resortId === 'niseko-jp' || resortId === 'rusutsu-jp' ? 0.48 : 0.16;
  const wb = sector ? sector.worldBounds : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };
  const spanX = wb.maxX - wb.minX;
  const spanZ = wb.maxZ - wb.minZ;
  const yBase = sector ? sector.localBaseY : 11.5;
  const ySpan = Math.max(20, (sector ? sector.localSummitY : 162) - yBase);
  const maxTotalTrees = 740;

  const elevFn = sector ? sector.getElevation : getBaseElevation;
  const slopeFn = sector ? sector.getSlopeDeg : getSlopeAngleDeg;
  const trailFn = sector ? sector.getTrailInfo : getTrailInfo;

  const baseX = sector ? sector.spec.lift.baseX : LIFT_BASE_X;
  const baseZ = sector ? sector.spec.lift.baseZ : LIFT_BASE_Z;
  const summitX = sector ? sector.spec.lift.summitX : LIFT_SUMMIT_X;
  const summitZ = sector ? sector.spec.lift.summitZ : LIFT_SUMMIT_Z;

  // Use true multi-segment LiftPath geometry (including bent mid-stations & return cables)
  // so conifer canopies never clip chairs, towers, terminal aprons, or base lift corrals.
  const liftPaths: LiftPath[] = sector
    ? sector.podLifts.flatMap((pod) => (pod.returnPath ? [pod.path, pod.returnPath] : [pod.path]))
    : [new LiftPath({ x: baseX, z: baseZ }, { x: summitX, z: summitZ })];
  const terminalAprons: Array<{ x: number; z: number; radius: number }> = sector
    ? sector.podLifts.flatMap((pod) => [
        { x: pod.baseX, z: pod.baseZ, radius: 14.5 },
        { x: pod.summitX, z: pod.summitZ, radius: 14.5 },
      ])
    : [
        { x: baseX, z: baseZ, radius: 14.5 },
        { x: summitX, z: summitZ, radius: 14.5 },
      ];
  const primaryDirLen = Math.max(1, Math.hypot(summitX - baseX, summitZ - baseZ));
  const primaryDirX = (summitX - baseX) / primaryDirLen;
  const primaryDirZ = (summitZ - baseZ) / primaryDirLen;
  terminalAprons.push({
    x: baseX - primaryDirX * 11.5,
    z: baseZ - primaryDirZ * 11.5,
    radius: 13.5,
  });

  const baseSide = sector ? (baseX >= 0 ? -1 : 1) : -1;
  const baseCx = clamp(baseX + baseSide * 26, -175, 175);
  const baseCz = clamp(baseZ + 12, 160, 295);
  const sumSide = sector ? (summitX >= 0 ? -1 : 1) : -1;
  const sumCx = clamp(summitX + sumSide * 28, -175, 175);
  const sumCz = clamp(summitZ - 8, -298, -140);

  let s = 17771;
  const nextRand = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (
    let attempt = 0;
    attempt < 12800 && pineSpots.length + birchSpots.length + firSpots.length < maxTotalTrees;
    attempt++
  ) {
    const x = wb.minX + nextRand() * spanX;
    const z = wb.minZ + nextRand() * spanZ;
    const trail = trailFn(x, z);
    const slope = slopeFn(x, z);

    let clearOfLifts = true;
    for (let li = 0; li < liftPaths.length; li++) {
      if (liftPaths[li].distanceTo(x, z) <= 11.5) {
        clearOfLifts = false;
        break;
      }
    }
    if (clearOfLifts) {
      for (let ti = 0; ti < terminalAprons.length; ti++) {
        const tm = terminalAprons[ti];
        if (Math.hypot(x - tm.x, z - tm.z) <= tm.radius) {
          clearOfLifts = false;
          break;
        }
      }
    }

    const outD = trail.outsidePisteDist ?? 0;
    const onIsland = trail.islandMask > 0.20 && outD > 3.5;
    const onFlanks = outD > 4.2 && outD < 118.0;
    const clearLodges = Math.hypot(x - baseCx, z - baseCz) > 18 && Math.hypot(x - sumCx, z - sumCz) > 18;

    if ((onIsland || onFlanks) && slope < 35 && clearOfLifts && clearLodges) {
      const y = elevFn(x, z);
      const elev01 = clamp((y - yBase) / ySpan, 0, 1);
      const timberlineProb = 1.0 - clamp((elev01 - 0.68) / 0.34, 0, 0.78);
      const gladeCluster =
        0.56 + 0.26 * Math.sin(x * 0.042 + z * 0.024) + 0.18 * Math.cos(x * 0.029 - z * 0.051);
      if (nextRand() > timberlineProb * gladeCluster && outD > 16) continue;

      const krummholz = 1.0 - clamp((elev01 - 0.72) / 0.32, 0, 0.34);
      const rollSpecies = nextRand();
      const birchCutoff = birchRatio * (1.0 - elev01 * 0.35);
      const firProb = 0.18 + elev01 * 0.30;
      const scale = (0.76 + nextRand() * 0.80) * krummholz;
      const spot: TreeSpot = {
        x,
        y: y - 0.16,
        z,
        scale,
        rot: nextRand() * Math.PI * 2,
        leanX: (nextRand() - 0.5) * 0.08,
        leanZ: (nextRand() - 0.5) * 0.08,
        tint: 0.91 + nextRand() * 0.13,
        trunkRadius: 0.45 * scale,
      };
      if (rollSpecies < birchCutoff && birchSpots.length < 180) {
        birchSpots.push(spot);
        allSpots.push(spot);
      } else if (rollSpecies < birchCutoff + firProb && firSpots.length < 220) {
        firSpots.push(spot);
        allSpots.push(spot);
      } else if (pineSpots.length < 380) {
        pineSpots.push(spot);
        allSpots.push(spot);
      }
    }
  }

  const layout: SectorForestLayout = {
    pineSpots,
    birchSpots,
    firSpots,
    allSpots,
    spatialHash: new TreeSpatialHash(allSpots, wb),
  };
  FOREST_CACHE.set(cacheKey, layout);
  return layout;
}

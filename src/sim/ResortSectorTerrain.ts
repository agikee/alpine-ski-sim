import { LiftPath } from './LiftPath.ts';
import { liftTiming, type LiftTiming } from './liftTiming.ts';
import { SECONDARY_TERMINAL_SCALE } from './SlopeContacts.ts';
import { buildDirectedJunctions, liftReachability, liftTrailAccess, remainingTrailChanges, type LiftTrailAccess } from './trailRouting.ts';
import { withHeavenlyReturns } from './resorts/heavenlyReturns.ts';
import { LIFT_PYLON_COUNT, type LiftPylonSpec, type TrailSample, type Vec3Tuple } from './BowlTerrain.ts';
import type { BakedSectorSpec, BakedTrailSpec } from './resorts/sectorTypes.ts';
import {
  getLoadedBakedSectorSpec,
  hasLoadedBakedSectorSpec,
  KNOWN_SECTOR_IDS,
  loadBakedSectorSpec,
} from './resorts/sectorLoader.ts';
import type { HourlyWeatherPoint, ResortProfile, SkierArchetype, TerrainSurfaceProvider, TrailDifficulty } from './types.ts';

export interface TrailCallout {
  trailIdx: number;
  id: string;
  name: string;
  difficulty: TrailDifficulty;
  worldX: number;
  worldY: number;
  worldZ: number;
  slopeDeg: number;
}

export interface TrailSummary {
  trailIdx: number;
  id: string;
  name: string;
  difficulty: TrailDifficulty;
  avgSlopeDeg: number;
  maxSlopeDeg: number;
  lengthM: number;
  verticalDropM: number;
  midWorldX: number;
  midWorldY: number;
  midWorldZ: number;
}

export interface TrailJunction {
  id: number;
  worldX: number;
  worldZ: number;
  radius: number;
  branches: Array<{ trailIdx: number; progress01: number }>;
  exits: Array<{ fromTrailIdx: number; trailIdx: number; progress01: number }>;
}

export interface PodLiftSpec {
  index: number;
  name: string;
  type: string;
  timing?: LiftTiming;
  baseX: number;
  baseZ: number;
  summitX: number;
  summitZ: number;
  tier: 'upper_ridge' | 'lower_sheltered';
  windHoldKmh: number;
  path: LiftPath;
  returnPath?: LiftPath;
  unloadTrailIdx: number;
  unloadProgress01: number;
}

export function isPodLiftOnHold(
  lift: Pick<PodLiftSpec, 'tier' | 'windHoldKmh'>,
  weather: Pick<HourlyWeatherPoint, 'summitWindKmh' | 'windGustKmh'>,
  patrolDelay: boolean,
): boolean {
  const wind = Math.max(weather.summitWindKmh, (weather.windGustKmh ?? weather.summitWindKmh) * 0.82);
  return wind >= lift.windHoldKmh || (patrolDelay && lift.tier === 'upper_ridge');
}

export interface TrailGuidanceSample {
  centerX: number;
  centerZ: number;
  lookX: number;
  lookZ: number;
  tangentX: number;
  tangentZ: number;
  rightX: number;
  rightZ: number;
  lookTangentX?: number;
  lookTangentZ?: number;
  lookRightX?: number;
  lookRightZ?: number;
  halfWidth: number;
  distFromCenter: number;
  progress01: number;
  segIdx?: number;
}

export interface CompiledTrail {
  spec: BakedTrailSpec;
  cumDist: Float64Array;
  totalLen: number;
  coreStartIdx: number;
  coreEndIdx: number;
  coreStartP: number;
  coreEndP: number;
  avgSlopeDeg?: number;
  treeShelter?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function decodeUint16Base64(b64: string): Uint16Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new Uint16Array(bytes.buffer);
  }
  const buf = Buffer.from(b64, 'base64');
  return new Uint16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
}

/**
 * Real-world ski resort sector backed by baked zoom-14 AWS Terrarium DEM elevation
 * and real OpenStreetMap trails + chairlift geometry, implementing TerrainSurfaceProvider
 * plus per-trail guidance for multi-run skier routing.
 */
export function computeSecondaryLiftPylonCount(lengthWorld: number): number {
  if (lengthWorld < 42) return 0;
  return clamp(Math.round(lengthWorld / 52) - 1, 1, 8);
}

export class ResortSectorTerrain implements TerrainSurfaceProvider {
  public readonly id: string;
  public readonly spec: BakedSectorSpec;
  public readonly localBaseY: number;
  public readonly localSummitY: number;
  public readonly worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  public readonly snowBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  public readonly zoneAnchors: NonNullable<TerrainSurfaceProvider['zoneAnchors']>;
  public readonly compiledTrails: CompiledTrail[];
  public readonly primaryGroomTrailIdx: number;
  public readonly steepPitchFocus: { x: number; z: number; slopeDeg: number };
  public readonly trailSummaries: TrailSummary[];
  public readonly trailCallouts: TrailCallout[];
  public readonly junctions: TrailJunction[];
  public readonly liftExits: readonly (readonly LiftTrailAccess[])[];
  private readonly liftRoutes = new Map<number, Float64Array[]>();
  public readonly liftEntries: readonly (readonly LiftTrailAccess[])[];
  public readonly podLifts: PodLiftSpec[];

  private readonly gridW: number;
  private readonly gridH: number;
  private readonly heights: Float32Array;
  private readonly normalXGrid: Float32Array;
  private readonly normalYGrid: Float32Array;
  private readonly normalZGrid: Float32Array;
  private readonly pisteMaskGrid: Float32Array;
  private readonly outsideDistGrid: Float32Array;
  private readonly nearestCenterXGrid: Float32Array;
  private readonly halfWidthGrid: Float32Array;
  private readonly islandMaskGrid: Float32Array;
  private readonly nearestTrailIdxGrid: Int16Array;
  private readonly microReliefGrid: Float32Array;
  private readonly podPylonElevs: { up: Float32Array; down?: Float32Array }[];

  public resortProfile(resort: ResortProfile): ResortProfile {
    const trails = this.compiledTrails;
    const primaryName = trails[this.primaryGroomTrailIdx]?.spec.name ?? resort.eastTrailName;
    const altTrail =
      trails.find((t, idx) => idx !== this.primaryGroomTrailIdx && !t.spec.name.startsWith('Bowl Chute')) ??
      trails[0];
    const steepTrail =
      this.trailCallouts.find((c) => c.difficulty === 'expert' || c.difficulty === 'advanced')?.name ??
      trails[0]?.spec.name ??
      resort.steepPitchName;

    const cleanLiftName = this.spec.lift.name.replace(/\s*Chairlift$/i, '');
    return {
      ...resort,
      downhillCompassBearingDeg: Math.round(this.spec.bearingDeg),
      westTrailName: altTrail?.spec.name ?? resort.westTrailName,
      eastTrailName: primaryName,
      steepPitchName: steepTrail,
      summitZoneName: `${cleanLiftName} Top`,
      baseZoneName: this.spec.podName,
    };
  }

  constructor(spec: BakedSectorSpec) {
    if (spec.resortId === 'heavenly-tahoe' && spec.podId === 'heavenly-canyon') spec = withHeavenlyReturns(spec);
    this.spec = spec;
    this.id = `${spec.resortId}:${spec.podId}`;
    this.gridW = spec.gridW;
    this.gridH = spec.gridH;
    this.worldBounds = { ...spec.worldBounds };
    this.snowBounds = { ...spec.snowBounds };

    const rawU16 = decodeUint16Base64(spec.heightU16Base64);
    this.heights = new Float32Array(rawU16.length);
    const ySpan = Math.max(1e-3, spec.maxY - spec.minY);
    for (let i = 0; i < rawU16.length; i++) {
      this.heights[i] = spec.minY + (rawU16[i] / 65535) * ySpan;
    }

    const total = this.gridW * this.gridH;
    this.pisteMaskGrid = new Float32Array(total);
    this.outsideDistGrid = new Float32Array(total);
    this.nearestCenterXGrid = new Float32Array(total);
    this.halfWidthGrid = new Float32Array(total);
    this.islandMaskGrid = new Float32Array(total);
    this.nearestTrailIdxGrid = new Int16Array(total).fill(-1);
    this.microReliefGrid = new Float32Array(total);

    this.compiledTrails = spec.trails.map((tr) => {
      const cumDist = new Float64Array(tr.points.length);
      for (let i = 1; i < tr.points.length; i++) {
        cumDist[i] =
          cumDist[i - 1] +
          Math.hypot(tr.points[i].x - tr.points[i - 1].x, tr.points[i].z - tr.points[i - 1].z);
      }
      const totalLen = cumDist[cumDist.length - 1] || 1;
      const coreStartIdx = clamp(tr.coreStartIdx ?? 0, 0, Math.max(0, tr.points.length - 2));
      const coreEndIdx = clamp(tr.coreEndIdx ?? tr.points.length - 1, coreStartIdx + 1, tr.points.length - 1);
      return {
        spec: tr,
        cumDist,
        totalLen,
        coreStartIdx,
        coreEndIdx,
        coreStartP: cumDist[coreStartIdx] / totalLen,
        coreEndP: cumDist[coreEndIdx] / totalLen,
      };
    });

    this.precomputeTrailField();
    // The mapped ride and its surroundings use the same sampled elevation surface.
    if (!spec.networkElevation) this.applyMicroTerrainRelief();

    this.normalXGrid = new Float32Array(total);
    this.normalYGrid = new Float32Array(total);
    this.normalZGrid = new Float32Array(total);
    const dxCell = (this.worldBounds.maxX - this.worldBounds.minX) / Math.max(1, this.gridW - 1);
    const dzCell = (this.worldBounds.maxZ - this.worldBounds.minZ) / Math.max(1, this.gridH - 1);
    for (let iz = 0; iz < this.gridH; iz++) {
      const izL = iz > 0 ? iz - 1 : 0;
      const izU = iz + 1 < this.gridH ? iz + 1 : this.gridH - 1;
      const spanZ = iz > 0 && iz + 1 < this.gridH ? 2 * dzCell : dzCell;
      for (let ix = 0; ix < this.gridW; ix++) {
        const ixL = ix > 0 ? ix - 1 : 0;
        const ixR = ix + 1 < this.gridW ? ix + 1 : this.gridW - 1;
        const spanX = ix > 0 && ix + 1 < this.gridW ? 2 * dxCell : dxCell;
        const idx = iz * this.gridW + ix;
        const nx = (this.heights[iz * this.gridW + ixL] - this.heights[iz * this.gridW + ixR]) / spanX;
        const ny = 1.0;
        const nz = (this.heights[izL * this.gridW + ix] - this.heights[izU * this.gridW + ix]) / spanZ;
        const inv = 1 / Math.hypot(nx, ny, nz);
        this.normalXGrid[idx] = nx * inv;
        this.normalYGrid[idx] = ny * inv;
        this.normalZGrid[idx] = nz * inv;
      }
    }

    const baseElev = this.getElevation(spec.lift.baseX, spec.lift.baseZ);
    const summitElev = this.getElevation(spec.lift.summitX, spec.lift.summitZ);
    this.localBaseY = spec.networkElevation?.baseY ?? Math.min(baseElev, summitElev - 20);
    this.localSummitY = spec.networkElevation?.summitY ?? Math.max(summitElev, this.localBaseY + 30);

    // Choose primary groomer run (longest easy/intermediate run)
    let bestGroomIdx = 0;
    let bestGroomScore = -1;
    for (let i = 0; i < this.compiledTrails.length; i++) {
      const ct = this.compiledTrails[i];
      const diffBonus = ct.spec.difficulty === 'intermediate' ? 140 : ct.spec.difficulty === 'easy' ? 120 : 0;
      const s = ct.totalLen + diffBonus;
      if (s > bestGroomScore) {
        bestGroomScore = s;
        bestGroomIdx = i;
      }
    }
    this.primaryGroomTrailIdx = bestGroomIdx;

    // Locate steepest interior along-trail pitch for Camera [3] and Mid Zone Pin
    let bestSteep = { x: 0, z: 0, slopeDeg: 14 };
    for (let i = 0; i < this.compiledTrails.length; i++) {
      for (let k = 0; k < 12; k++) {
        const p = 0.16 + (k / 11) * 0.66;
        const sample = this.getLongitudinalSlopeDegAt(i, p);
        if (sample.z < -175 || sample.z > 140) continue;
        if (sample.deg > bestSteep.slopeDeg) {
          bestSteep = { x: sample.x, z: sample.z, slopeDeg: sample.deg };
        }
      }
    }
    this.steepPitchFocus = bestSteep;

    // Select well-spaced East/West trail anchors + zone pin anchors
    let eastAnchor = { x: 35, z: -120 };
    let westAnchor = { x: -35, z: -120 };
    let minXSeen = Infinity;
    let maxXSeen = -Infinity;
    for (const ct of this.compiledTrails) {
      const midPt = ct.spec.points[Math.floor(ct.spec.points.length * 0.4)];
      if (midPt.x < minXSeen) {
        minXSeen = midPt.x;
        eastAnchor = { x: midPt.x, z: midPt.z }; // -X = solar morning side when downhill=+Z
      }
      if (midPt.x > maxXSeen) {
        maxXSeen = midPt.x;
        westAnchor = { x: midPt.x, z: midPt.z };
      }
    }

    const baseMidPt =
      this.compiledTrails[bestGroomIdx]?.spec.points[
        Math.max(1, Math.floor((this.compiledTrails[bestGroomIdx]?.spec.points.length ?? 4) * 0.72))
      ] ?? { x: spec.lift.baseX, z: spec.lift.baseZ - 65 };

    this.zoneAnchors = {
      summit: {
        x: clamp(spec.lift.summitX, spec.snowBounds.minX + 20, spec.snowBounds.maxX - 20),
        z: clamp(spec.lift.summitZ + 18, spec.snowBounds.minZ + 18, -140),
      },
      mid: { x: bestSteep.x, z: bestSteep.z },
      base: { x: baseMidPt.x, z: clamp(baseMidPt.z, 60, spec.lift.baseZ - 38) },
      eastSample: eastAnchor,
      westSample: westAnchor,
    };

    this.trailSummaries = this.buildTrailSummaries();
    const shelterInfo = {
      outsidePisteDist: 0,
      pisteMask: 1,
      nearestCenterX: 0,
      corridorHalfWidth: 22,
      islandMask: 0,
      nearestTrailIdx: 0,
    };
    const shelterScale = Math.max(0.35, spec.worldUnitsPerMeter);
    for (let i = 0; i < this.compiledTrails.length; i++) {
      const ct = this.compiledTrails[i];
      ct.avgSlopeDeg = this.trailSummaries[i]?.avgSlopeDeg ?? 14;
      let gladeHits = 0;
      for (let k = 0; k < 7; k++) {
        const pt = this.samplePointAtProgress(i, 0.16 + (k / 6) * 0.68);
        this.getTrailInfoInto(pt.x, pt.z, shelterInfo);
        if (shelterInfo.islandMask > 0.05) gladeHits++;
      }
      const treeRatio = gladeHits / 7;
      const corridorRatio = clamp(1 - ct.spec.halfWidth / (26 * shelterScale), 0, 0.65);
      ct.treeShelter = clamp(treeRatio * 0.55 + corridorRatio * 0.85, 0, 1);
    }
    this.trailCallouts = this.buildTrailCallouts();
    this.junctions = buildDirectedJunctions(this.compiledTrails, spec.worldUnitsPerMeter);
    this.podLifts = this.buildPodLifts();
    this.liftExits = this.podLifts.map(lift => {
      const strict = liftTrailAccess(this.compiledTrails, lift, spec.worldUnitsPerMeter, this.getElevation, true);
      if (!spec.networkElevation || spec.mappedTransfer) return strict;
      // Keep lift 0 strict on declared returnToLift audits; connect secondary lifts & open plazas cleanly.
      if (spec.returnToLift && lift.index === 0) return strict;
      return this.supplementPlazaAccess(lift, strict, true);
    });
    this.liftEntries = this.podLifts.map(lift => {
      const strict = liftTrailAccess(this.compiledTrails, lift, spec.worldUnitsPerMeter, this.getElevation, false,
        spec.mappedTransfer || spec.courseRide ? spec.worldUnitsPerMeter : 1, Boolean(spec.networkElevation) || spec.returnToLift);
      if (!spec.networkElevation || spec.mappedTransfer || strict.length > 0) return strict;
      if (spec.returnToLift && lift.index === 0) return strict;
      return this.supplementPlazaAccess(lift, strict, false);
    });
    this.podPylonElevs = this.podLifts.map((pod, pIdx) => {
      const pylonCount = pIdx === 0 ? LIFT_PYLON_COUNT : computeSecondaryLiftPylonCount(pod.path.length);
      const samples = pylonCount + 2; // interior pylons + 2 terminal anchors
      const profile = (path: LiftPath) => {
        const arr = new Float32Array(samples);
        for (let i = 0; i < samples; i++) {
          const t = i / (samples - 1);
          const { x: px, z: pz } = path.at(t);
          let maxG = this.getElevation(px, pz);
          if (i > 0) {
            const prevT = (i - 0.5) / (samples - 1);
            const { x: mx, z: mz } = path.at(prevT);
            maxG = Math.max(maxG, this.getElevation(mx, mz));
          }
          arr[i] = maxG;
        }
        return arr;
      };
      return { up: profile(pod.path), down: pod.returnPath && profile(pod.returnPath) };
    });
  }

  private buildPodLifts(): PodLiftSpec[] {
    const { lift, resortId, worldUnitsPerMeter } = this.spec;
    const mainPath = new LiftPath({ x: lift.baseX, z: lift.baseZ }, { x: lift.summitX, z: lift.summitZ }, lift.via);
    const pods: PodLiftSpec[] = [
      {
        index: 0,
        path: mainPath,
        returnPath: this.spec.lift.returnVia && new LiftPath({ x: this.spec.lift.baseX, z: this.spec.lift.baseZ },
          { x: this.spec.lift.summitX, z: this.spec.lift.summitZ }, this.spec.lift.returnVia),
        name: this.spec.lift.name,
        type: this.spec.lift.type,
        timing: liftTiming(resortId, lift.name, lift.rideSeconds, {
          type: lift.type,
          source: lift.rideTimeSource,
          // Terminal elevation adds the climb without counting terrain under the cable.
          cableMeters: Math.hypot(mainPath.length / worldUnitsPerMeter, this.spec.realSummitElevM - this.spec.realBaseElevM),
        }),
        baseX: this.spec.lift.baseX,
        baseZ: this.spec.lift.baseZ,
        summitX: this.spec.lift.summitX,
        summitZ: this.spec.lift.summitZ,
        tier: 'upper_ridge',
        windHoldKmh: 72,
        unloadTrailIdx: this.primaryGroomTrailIdx,
        unloadProgress01: 0.08,
      },
    ];

    const wb = this.worldBounds;
    const elevSpan = Math.max(10, this.localSummitY - this.localBaseY);
    const secs = (this.spec.secondaryLifts ?? []).slice(0, 6);
    for (const sLift of secs) {
      const y1 = this.getElevation(sLift.x1, sLift.z1);
      const y2 = this.getElevation(sLift.x2, sLift.z2);
      const flip = !this.spec.networkElevation && y1 > y2;
      const bx = clamp(flip ? sLift.x2 : sLift.x1, wb.minX + 10, wb.maxX - 10);
      const bz = clamp(flip ? sLift.z2 : sLift.z1, wb.minZ + 10, wb.maxZ - 10);
      const sx = clamp(flip ? sLift.x1 : sLift.x2, wb.minX + 10, wb.maxX - 10);
      const sz = clamp(flip ? sLift.z1 : sLift.z2, wb.minZ + 10, wb.maxZ - 10);
      if (Math.hypot(sx - bx, sz - bz) < 35) continue;

      const summitNorm = clamp((this.getElevation(sx, sz) - this.localBaseY) / elevSpan, 0, 1);
      const tier: 'upper_ridge' | 'lower_sheltered' = summitNorm >= 0.70 ? 'upper_ridge' : 'lower_sheltered';
      const nearT = this.findNearestTrail(sx, sz, 110);
      const unloadTrailIdx = clamp(nearT >= 0 ? nearT : this.primaryGroomTrailIdx, 0, Math.max(0, this.compiledTrails.length - 1));
      const g = this.sampleTrailGuidance(unloadTrailIdx, sx, sz, 8);
      const path = new LiftPath({x: bx, z: bz}, {x: sx, z: sz}, flip ? sLift.via?.slice().reverse() : sLift.via);
      pods.push({
        index: pods.length,
        path,
        returnPath: sLift.returnVia && new LiftPath({x:bx,z:bz}, {x:sx,z:sz}, flip ? [...sLift.returnVia].reverse() : sLift.returnVia),
        name: sLift.name,
        type: sLift.type,
        timing: liftTiming(resortId, sLift.name, sLift.rideSeconds, {
          type: sLift.type,
          source: sLift.rideTimeSource,
          cableMeters: Math.hypot(path.length, this.getElevation(sx, sz) - this.getElevation(bx, bz)) / worldUnitsPerMeter,
        }),
        baseX: bx,
        baseZ: bz,
        summitX: sx,
        summitZ: sz,
        tier,
        windHoldKmh: tier === 'upper_ridge' ? 70 : 98,
        unloadTrailIdx,
        unloadProgress01: clamp(g.progress01, 0.08, 0.72),
      });
    }

    return pods;
  }

  private getLongitudinalSlopeDegAt(trailIdx: number, p: number): { deg: number; x: number; z: number } {
    const a = this.samplePointAtProgress(trailIdx, Math.max(0, p - 0.03));
    const b = this.samplePointAtProgress(trailIdx, Math.min(1, p + 0.03));
    const ds = Math.max(0.5, Math.hypot(b.x - a.x, b.z - a.z));
    const dy = Math.max(0, this.getElevation(a.x, a.z) - this.getElevation(b.x, b.z));
    const deg = Math.min(44, (Math.atan2(dy, ds) * 180) / Math.PI);
    return { deg, x: 0.5 * (a.x + b.x), z: 0.5 * (a.z + b.z) };
  }

  private precomputeTrailField(): void {
    const w = this.gridW;
    const h = this.gridH;
    const wb = this.worldBounds;
    const spanX = wb.maxX - wb.minX;
    const spanZ = wb.maxZ - wb.minZ;
    const lift = this.spec.lift;

    const mapped = !!this.spec.networkElevation;
    const unloadRadius = mapped ? 16 * this.spec.worldUnitsPerMeter : 28;
    const loadRadius = mapped ? 20 * this.spec.worldUnitsPerMeter : 34;
    const unloadX = mapped ? lift.summitX : clamp(lift.summitX - Math.sign(lift.summitX || 1) * 10, -145, 145);
    const unloadZ = mapped ? lift.summitZ : clamp(lift.summitZ + 12, -268, -170);
    const loadX = mapped ? lift.baseX : clamp(lift.baseX - Math.sign(lift.baseX || 1) * 6, -145, 145);
    const loadZ = mapped ? lift.baseZ : clamp(lift.baseZ - 6, 175, 260);

    for (let iz = 0; iz < h; iz++) {
      const wz = wb.minZ + (iz / (h - 1)) * spanZ;
      for (let ix = 0; ix < w; ix++) {
        const wx = wb.minX + (ix / (w - 1)) * spanX;
        let minOutside = Infinity;
        let bestAssignScore = Infinity;
        let bestCenterX = wx;
        let bestHalfW = 22;
        let bestTrailIdx = -1;

        for (let t = 0; t < this.compiledTrails.length; t++) {
          const ct = this.compiledTrails[t];
          const tr = ct.spec;
          const pts = tr.points;
          for (let k = 0; k < pts.length - 1; k++) {
            const ax = pts[k].x;
            const az = pts[k].z;
            const bx = pts[k + 1].x;
            const bz = pts[k + 1].z;
            const dx = bx - ax;
            const dz = bz - az;
            const len2 = dx * dx + dz * dz + 1e-6;
            const frac = clamp(((wx - ax) * dx + (wz - az) * dz) / len2, 0, 1);
            const px = ax + dx * frac;
            const pz = az + dz * frac;
            const dist = Math.hypot(wx - px, wz - pz);
            const signedOut = dist - tr.halfWidth;
            const coreBias = k >= ct.coreStartIdx && k < ct.coreEndIdx ? -1.4 : 0;
            const assignScore = signedOut + coreBias;
            if (signedOut < minOutside) {
              minOutside = signedOut;
            }
            if (assignScore < bestAssignScore) {
              bestAssignScore = assignScore;
              bestCenterX = px;
              bestHalfW = tr.halfWidth;
              bestTrailIdx = t;
            }
          }
        }

        // Summit unload & base lift loading plazas count as smooth groomed snow
        const dUnload = Math.hypot(wx - unloadX, wz - unloadZ) - unloadRadius;
        if (dUnload < minOutside) {
          minOutside = dUnload;
          bestCenterX = unloadX;
          bestHalfW = unloadRadius;
          bestTrailIdx = -1;
        }
        const dLoad = Math.hypot(wx - loadX, wz - loadZ) - loadRadius;
        if (dLoad < minOutside) {
          minOutside = dLoad;
          bestCenterX = loadX;
          bestHalfW = loadRadius;
          bestTrailIdx = -1;
        }

        const idx = iz * w + ix;
        this.outsideDistGrid[idx] = minOutside;
        this.pisteMaskGrid[idx] = 1 - smoothstep(-4, 14, minOutside);
        this.nearestCenterXGrid[idx] = bestCenterX;
        this.halfWidthGrid[idx] = bestHalfW;
        this.nearestTrailIdxGrid[idx] = minOutside <= 14 ? bestTrailIdx : -1;
      }
    }

    // Derive forested island mask between separate ski runs on each Z scanline
    for (let iz = 0; iz < h; iz++) {
      let minOnRow = -1;
      let maxOnRow = -1;
      for (let ix = 0; ix < w; ix++) {
        if (this.outsideDistGrid[iz * w + ix] <= 0) {
          if (minOnRow < 0) minOnRow = ix;
          maxOnRow = ix;
        }
      }
      if (minOnRow < 0) continue;
      for (let ix = minOnRow; ix <= maxOnRow; ix++) {
        const idx = iz * w + ix;
        const od = this.outsideDistGrid[idx];
        if (od > 3.0 && od < 56) {
          this.islandMaskGrid[idx] = smoothstep(3.0, 11.0, od);
        }
      }
    }
  }

  private applyMicroTerrainRelief(): void {
    const w = this.gridW;
    const h = this.gridH;
    const wb = this.worldBounds;
    const sb = this.snowBounds;
    const spanX = wb.maxX - wb.minX;
    const spanZ = wb.maxZ - wb.minZ;
    let hash = 2166136261;
    for (let i = 0; i < this.spec.resortId.length; i++) {
      hash = Math.imul(hash ^ this.spec.resortId.charCodeAt(i), 16777619);
    }
    const phaseA = ((hash & 0xffff) / 65535) * Math.PI * 2;
    const phaseB = (((hash >>> 16) & 0xffff) / 65535) * Math.PI * 2;

    const liftAnchors: Array<{ x: number; z: number }> = [
      { x: this.spec.lift.baseX, z: this.spec.lift.baseZ },
      { x: this.spec.lift.summitX, z: this.spec.lift.summitZ },
    ];
    if (this.spec.secondaryLifts) {
      for (const sl of this.spec.secondaryLifts) {
        liftAnchors.push({ x: sl.x1, z: sl.z1 }, { x: sl.x2, z: sl.z2 });
      }
    }

    for (let iz = 0; iz < h; iz++) {
      if (iz <= 1 || iz >= h - 2) continue;
      const wz = wb.minZ + (iz / Math.max(1, h - 1)) * spanZ;
      if (wz < sb.minZ + 6 || wz > sb.maxZ - 6) continue;
      const edgeZMask = smoothstep(sb.minZ + 6, sb.minZ + 22, wz) * (1 - smoothstep(sb.maxZ - 22, sb.maxZ - 6, wz));
      for (let ix = 0; ix < w; ix++) {
        if (ix <= 1 || ix >= w - 2) continue;
        const wx = wb.minX + (ix / Math.max(1, w - 1)) * spanX;
        if (wx < sb.minX + 6 || wx > sb.maxX - 6) continue;
        const edgeXMask = smoothstep(sb.minX + 6, sb.minX + 20, wx) * (1 - smoothstep(sb.maxX - 20, sb.maxX - 6, wx));

        let terminalMask = 1.0;
        for (let k = 0; k < liftAnchors.length; k++) {
          const dTerm = Math.hypot(wx - liftAnchors[k].x, wz - liftAnchors[k].z);
          if (dTerm < 28) {
            terminalMask = Math.min(terminalMask, smoothstep(14, 28, dTerm));
            if (terminalMask <= 0.001) break;
          }
        }
        const envMask = edgeXMask * edgeZMask * terminalMask;
        if (envMask <= 0.001) continue;

        const idx = iz * w + ix;
        const pisteMask = this.pisteMaskGrid[idx];
        const gladeMask = 1.0 - smoothstep(0.15, 0.55, pisteMask);

        const roller =
          Math.sin(wz * 0.132 + Math.cos(wx * 0.048) * 1.15 + phaseA) * 0.44 +
          Math.sin(wz * 0.072 - wx * 0.036 + phaseB) * 0.18;
        const gullyPhase = Math.sin(wx * 0.088 + wz * 0.028 + phaseB);
        const gully = -Math.pow(0.5 + 0.5 * gullyPhase, 2.0) * 0.78 * gladeMask;
        const bench = Math.sin(wz * 0.039 + phaseA * 0.7) * 0.28;

        const totalRelief = (roller * (0.45 + 0.55 * pisteMask) + gully + bench) * envMask;
        this.heights[idx] += totalRelief;
        this.microReliefGrid[idx] = totalRelief;
      }
    }
  }

  public sampleMicroReliefAt = (x: number, z: number): number => {
    const wb = this.worldBounds;
    const gw = this.gridW;
    const gh = this.gridH;
    const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
    const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
    const ix0 = u | 0;
    const iz0 = v | 0;
    const ix1 = ix0 + 1 < gw ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < gh ? iz0 + 1 : iz0;
    const fx = u - ix0;
    const fz = v - iz0;
    const a = this.microReliefGrid[iz0 * gw + ix0] + (this.microReliefGrid[iz0 * gw + ix1] - this.microReliefGrid[iz0 * gw + ix0]) * fx;
    const b = this.microReliefGrid[iz1 * gw + ix0] + (this.microReliefGrid[iz1 * gw + ix1] - this.microReliefGrid[iz1 * gw + ix0]) * fx;
    return a + (b - a) * fz;
  };

  private buildTrailSummaries(): TrailSummary[] {
    const scale = Math.max(0.15, this.spec.worldUnitsPerMeter);
    return this.compiledTrails.map((ct, idx) => {
      let degSum = 0;
      let maxDeg = 0;
      const pSpan = Math.max(0.12, ct.coreEndP - ct.coreStartP);
      const pLo = ct.coreStartP + pSpan * 0.12;
      const pHi = ct.coreStartP + pSpan * 0.88;
      for (let k = 0; k < 12; k++) {
        const p = pLo + (k / 11) * (pHi - pLo);
        const { deg } = this.getLongitudinalSlopeDegAt(idx, p);
        degSum += deg;
        if (deg > maxDeg) maxDeg = deg;
      }
      const avgSlopeDeg = Math.max(5, Math.round(degSum / 12));
      const maxSlopeDeg = Math.max(avgSlopeDeg + 2, Math.round(maxDeg));
      const mid = this.samplePointAtProgress(idx, ct.coreStartP + pSpan * 0.50);
      const coreLen = Math.max(25, ct.cumDist[ct.coreEndIdx] - ct.cumDist[ct.coreStartIdx]);
      const topPt = ct.spec.points[ct.coreStartIdx];
      const botPt = ct.spec.points[ct.coreEndIdx];
      const topY = this.getElevation(topPt.x, topPt.z);
      const botY = this.getElevation(botPt.x, botPt.z);
      const verticalDropM = Math.max(10, Math.round(Math.abs(topY - botY) / scale));
      return {
        trailIdx: idx,
        id: ct.spec.id,
        name: ct.spec.name,
        difficulty: ct.spec.difficulty,
        avgSlopeDeg,
        maxSlopeDeg,
        lengthM: Math.max(80, Math.round(coreLen / scale)),
        verticalDropM,
        midWorldX: mid.x,
        midWorldY: this.getElevation(mid.x, mid.z),
        midWorldZ: mid.z,
      };
    });
  }

  /** Returns only the named core course polyline (excluding shared feeder trunks) for crisp SVG cartography. */
  public getCorePoints(trailIdx: number): Array<{ x: number; z: number }> {
    const ct = this.compiledTrails[clamp(trailIdx, 0, this.compiledTrails.length - 1)];
    return ct.spec.points.slice(ct.coreStartIdx, ct.coreEndIdx + 1);
  }

  public findJunctionAt(x: number, z: number, radiusScale = 1.0): TrailJunction | null {
    let best: TrailJunction | null = null;
    let bestD2 = Infinity;
    for (let i = 0; i < this.junctions.length; i++) {
      const j = this.junctions[i];
      const r = j.radius * radiusScale;
      const d2 = (x - j.worldX) * (x - j.worldX) + (z - j.worldZ) * (z - j.worldZ);
      if (d2 <= r * r && d2 < bestD2) {
        bestD2 = d2;
        best = j;
      }
    }
    return best;
  }

  private buildTrailCallouts(): TrailCallout[] {
    // Sort callout projection order by difficulty variety + length so key slopes win screen space
    const diffOrder: Record<TrailDifficulty, number> = {
      expert: 0,
      advanced: 1,
      intermediate: 2,
      easy: 3,
    };
    return [...this.trailSummaries]
      .sort(
        (a, b) =>
          diffOrder[a.difficulty] - diffOrder[b.difficulty] ||
          this.compiledTrails[b.trailIdx].totalLen - this.compiledTrails[a.trailIdx].totalLen,
      )
      .map((s) => ({
        trailIdx: s.trailIdx,
        id: s.id,
        name: s.name,
        difficulty: s.difficulty,
        worldX: s.midWorldX,
        worldY: s.midWorldY,
        worldZ: s.midWorldZ,
        slopeDeg: s.avgSlopeDeg,
      }));
  }

  /** Find index of nearest compiled trail to world (x, z), or -1 if outside maxOutsideDist meters. */
  public findNearestTrail(x: number, z: number, maxOutsideDist = 28): number {
    const wb = this.worldBounds;
    if (x >= wb.minX && x <= wb.maxX && z >= wb.minZ && z <= wb.maxZ) {
      const gw = this.gridW;
      const gh = this.gridH;
      const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
      const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
      const ix = clamp(Math.round(u), 0, gw - 1);
      const iz = clamp(Math.round(v), 0, gh - 1);
      const gridDist = this.sampleGrid(this.outsideDistGrid, x, z);
      const gridTrail = this.nearestTrailIdxGrid[iz * gw + ix];
      if (gridTrail >= 0 && gridDist < Math.min(-4.0, maxOutsideDist - 1.0)) {
        return gridTrail;
      }
    }
    let bestIdx = -1;
    let bestSigned = Infinity;
    for (let t = 0; t < this.compiledTrails.length; t++) {
      const tr = this.compiledTrails[t].spec;
      const pts = tr.points;
      for (let k = 0; k < pts.length - 1; k++) {
        const ax = pts[k].x;
        const az = pts[k].z;
        const bx = pts[k + 1].x;
        const bz = pts[k + 1].z;
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz + 1e-6;
        const frac = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
        const px = ax + dx * frac;
        const pz = az + dz * frac;
        const signed = Math.hypot(x - px, z - pz) - tr.halfWidth;
        if (signed < bestSigned) {
          bestSigned = signed;
          bestIdx = t;
        }
      }
    }
    return bestSigned <= maxOutsideDist ? bestIdx : -1;
  }

  private sampleGrid(arr: Float32Array, x: number, z: number): number {
    const wb = this.worldBounds;
    const gw = this.gridW;
    const gh = this.gridH;
    const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
    const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
    const ix0 = u | 0;
    const iz0 = v | 0;
    const ix1 = ix0 + 1 < gw ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < gh ? iz0 + 1 : iz0;
    const fx = u - ix0;
    const fz = v - iz0;
    const row0 = iz0 * gw;
    const row1 = iz1 * gw;
    const a = arr[row0 + ix0] + (arr[row0 + ix1] - arr[row0 + ix0]) * fx;
    const b = arr[row1 + ix0] + (arr[row1 + ix1] - arr[row1 + ix0]) * fx;
    return a + (b - a) * fz;
  }

  public getElevation = (x: number, z: number): number => {
    return this.sampleGrid(this.heights, x, z);
  };

  public getNormalInto = (x: number, z: number, out: Vec3Tuple): Vec3Tuple => {
    const wb = this.worldBounds;
    const gw = this.gridW;
    const gh = this.gridH;
    const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
    const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
    const ix0 = u | 0;
    const iz0 = v | 0;
    const ix1 = ix0 + 1 < gw ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < gh ? iz0 + 1 : iz0;
    const fx = u - ix0;
    const fz = v - iz0;
    const i00 = iz0 * gw + ix0;
    const i10 = iz0 * gw + ix1;
    const i01 = iz1 * gw + ix0;
    const i11 = iz1 * gw + ix1;

    const nxA = this.normalXGrid[i00] + (this.normalXGrid[i10] - this.normalXGrid[i00]) * fx;
    const nxB = this.normalXGrid[i01] + (this.normalXGrid[i11] - this.normalXGrid[i01]) * fx;
    const nx = nxA + (nxB - nxA) * fz;

    const nyA = this.normalYGrid[i00] + (this.normalYGrid[i10] - this.normalYGrid[i00]) * fx;
    const nyB = this.normalYGrid[i01] + (this.normalYGrid[i11] - this.normalYGrid[i01]) * fx;
    const ny = nyA + (nyB - nyA) * fz;

    const nzA = this.normalZGrid[i00] + (this.normalZGrid[i10] - this.normalZGrid[i00]) * fx;
    const nzB = this.normalZGrid[i01] + (this.normalZGrid[i11] - this.normalZGrid[i01]) * fx;
    const nz = nzA + (nzB - nzA) * fz;

    const invLen = 1 / Math.hypot(nx, ny, nz);
    out.x = nx * invLen;
    out.y = ny * invLen;
    out.z = nz * invLen;
    return out;
  };

  public getNormal = (x: number, z: number): Vec3Tuple => {
    return this.getNormalInto(x, z, { x: 0, y: 1, z: 0 });
  };

  public getSlopeDeg = (x: number, z: number): number => {
    const wb = this.worldBounds;
    const gw = this.gridW;
    const gh = this.gridH;
    const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
    const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
    const ix0 = u | 0;
    const iz0 = v | 0;
    const ix1 = ix0 + 1 < gw ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < gh ? iz0 + 1 : iz0;
    const fx = u - ix0;
    const fz = v - iz0;
    const i00 = iz0 * gw + ix0;
    const i10 = iz0 * gw + ix1;
    const i01 = iz1 * gw + ix0;
    const i11 = iz1 * gw + ix1;
    const nyA = this.normalYGrid[i00] + (this.normalYGrid[i10] - this.normalYGrid[i00]) * fx;
    const nyB = this.normalYGrid[i01] + (this.normalYGrid[i11] - this.normalYGrid[i01]) * fx;
    const ny = nyA + (nyB - nyA) * fz;
    return (Math.acos(clamp(ny, -1, 1)) * 180) / Math.PI;
  };

  public getTrailInfoInto = (x: number, z: number, out: TrailSample): TrailSample => {
    const wb = this.worldBounds;
    const gw = this.gridW;
    const gh = this.gridH;
    const u = clamp(((x - wb.minX) / (wb.maxX - wb.minX)) * (gw - 1), 0, gw - 1);
    const v = clamp(((z - wb.minZ) / (wb.maxZ - wb.minZ)) * (gh - 1), 0, gh - 1);
    const ix0 = u | 0;
    const iz0 = v | 0;
    const ix1 = ix0 + 1 < gw ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < gh ? iz0 + 1 : iz0;
    const fx = u - ix0;
    const fz = v - iz0;
    const i00 = iz0 * gw + ix0;
    const i10 = iz0 * gw + ix1;
    const i01 = iz1 * gw + ix0;
    const i11 = iz1 * gw + ix1;
    const iNear = (fz >= 0.5 ? iz1 : iz0) * gw + (fx >= 0.5 ? ix1 : ix0);

    const oA = this.outsideDistGrid[i00] + (this.outsideDistGrid[i10] - this.outsideDistGrid[i00]) * fx;
    const oB = this.outsideDistGrid[i01] + (this.outsideDistGrid[i11] - this.outsideDistGrid[i01]) * fx;
    out.outsidePisteDist = oA + (oB - oA) * fz;

    const pA = this.pisteMaskGrid[i00] + (this.pisteMaskGrid[i10] - this.pisteMaskGrid[i00]) * fx;
    const pB = this.pisteMaskGrid[i01] + (this.pisteMaskGrid[i11] - this.pisteMaskGrid[i01]) * fx;
    out.pisteMask = pA + (pB - pA) * fz;

    const cA = this.nearestCenterXGrid[i00] + (this.nearestCenterXGrid[i10] - this.nearestCenterXGrid[i00]) * fx;
    const cB = this.nearestCenterXGrid[i01] + (this.nearestCenterXGrid[i11] - this.nearestCenterXGrid[i01]) * fx;
    out.nearestCenterX = cA + (cB - cA) * fz;

    const hA = this.halfWidthGrid[i00] + (this.halfWidthGrid[i10] - this.halfWidthGrid[i00]) * fx;
    const hB = this.halfWidthGrid[i01] + (this.halfWidthGrid[i11] - this.halfWidthGrid[i01]) * fx;
    out.corridorHalfWidth = hA + (hB - hA) * fz;

    const imA = this.islandMaskGrid[i00] + (this.islandMaskGrid[i10] - this.islandMaskGrid[i00]) * fx;
    const imB = this.islandMaskGrid[i01] + (this.islandMaskGrid[i11] - this.islandMaskGrid[i01]) * fx;
    out.islandMask = imA + (imB - imA) * fz;

    out.nearestTrailIdx = this.nearestTrailIdxGrid[iNear];
    return out;
  };

  public getTrailInfo = (x: number, z: number): TrailSample => {
    return this.getTrailInfoInto(x, z, {
      outsidePisteDist: 0,
      pisteMask: 1,
      nearestCenterX: 0,
      corridorHalfWidth: 40,
      islandMask: 0,
    });
  };

  public isSightlineOccluded(ax: number, az: number, bx: number, bz: number, samples = 7): boolean {
    const ay = this.getElevation(ax, az) + 1.45;
    const by = this.getElevation(bx, bz) + 1.05;
    for (let i = 1; i < samples; i++) {
      const t = i / samples;
      const sx = ax + (bx - ax) * t;
      const sz = az + (bz - az) * t;
      const rayY = ay + (by - ay) * t;
      if (this.getElevation(sx, sz) > rayY - 0.05) {
        return true;
      }
    }
    return false;
  }

  public getLiftPylons(): LiftPylonSpec[] {
    const pylons: LiftPylonSpec[] = [];
    const lift = this.podLifts[0];
    for (let i = 1; i <= LIFT_PYLON_COUNT; i++) {
      const t = i / (LIFT_PYLON_COUNT + 1);
      pylons.push({
        ...lift.path.at(t),
        radius: 1.85,
      });
    }
    return pylons;
  }

  public getLiftCordHeightAtT = (t: number, returning = false): number => {
    return this.getPodLiftCordHeightAtT(0, t, returning);
  };

  public getPodLiftPylons(podIdx: number): LiftPylonSpec[] {
    if (podIdx === 0) return this.getLiftPylons();
    const pod = this.podLifts[podIdx];
    if (!pod) return [];
    const pylons: LiftPylonSpec[] = [];
    const count = computeSecondaryLiftPylonCount(pod.path.length);
    for (let i = 1; i <= count; i++) {
      const t = i / (count + 1);
      pylons.push({
        ...pod.path.at(t),
        radius: 1.55,
      });
    }
    return pylons;
  }

  public getPodLiftCordHeightAtT(podIdx: number, t: number, returning = false): number {
    const pod = this.podLifts[podIdx] ?? this.podLifts[0];
    const anchors = this.podPylonElevs[podIdx] ?? this.podPylonElevs[0];
    const elevs = returning && anchors.down ? anchors.down : anchors.up;
    const ct = clamp(t, 0, 1);
    const activePath = returning && pod.returnPath ? pod.returnPath : pod.path;
    const { x, z } = activePath.at(ct);
    const groundY = this.getElevation(x, z);

    const nSpans = Math.max(1, elevs.length - 1);
    const sIdx = ct * nSpans;
    const i0 = Math.min(nSpans - 1, Math.floor(sIdx));
    const spanFrac = sIdx - i0;
    const spanEnvelopeY = elevs[i0] + (elevs[i0 + 1] - elevs[i0]) * spanFrac;

    // Keep the haul cable level at bullwheel height inside the base/summit terminal portals so
    // cables and chairs never clip through station roofs, then ramp smoothly to pylon sheave height (12.75).
    const termScale = podIdx === 0 ? 1 : SECONDARY_TERMINAL_SCALE;
    const bullwheelRelY = 3.45 * termScale;
    const pathLen = Math.max(1, activePath.length);
    const portalT = Math.min(0.24, (6.1 * termScale + 0.4) / pathLen);
    const rampT = Math.min(0.14, Math.max(0.05, 24 / pathLen));
    const endDrop =
      smoothstep(portalT, Math.min(0.49, portalT + rampT), ct) *
      (1 - smoothstep(Math.max(0.51, 1 - portalT - rampT), 1 - portalT, ct));
    const hasInteriorPylons = nSpans > 1;
    const liftGain = hasInteriorPylons ? 12.75 - bullwheelRelY : 0.55;
    const catenarySag = hasInteriorPylons ? Math.sin(spanFrac * Math.PI) * 0.95 * endDrop : 0;
    const midY = Math.max(groundY, spanEnvelopeY) + bullwheelRelY + endDrop * liftGain - catenarySag;

    const baseBlend = 1 - smoothstep(portalT, Math.min(0.48, portalT + rampT * 0.65), ct);
    if (baseBlend > 0) {
      const baseRailY = this.getElevation(pod.baseX, pod.baseZ) + bullwheelRelY;
      return baseRailY * baseBlend + midY * (1 - baseBlend);
    }
    const sumBlend = smoothstep(Math.max(0.52, 1 - portalT - rampT * 0.65), 1 - portalT, ct);
    if (sumBlend > 0) {
      const sumRailY = this.getElevation(pod.summitX, pod.summitZ) + bullwheelRelY;
      return sumRailY * sumBlend + midY * (1 - sumBlend);
    }
    return midY;
  }

  private readonly preferredTrails = new Map<SkierArchetype, number[]>();

  public pickTrailForArchetype(archetype: SkierArchetype, uRand: number): number {
    const n = this.compiledTrails.length;
    if (n <= 1) return 0;

    let pool = this.preferredTrails.get(archetype);
    if (!pool) {
      pool = this.rankTrailsForArchetype(archetype);
      this.preferredTrails.set(archetype, pool);
    }
    return pool[Math.floor(clamp(uRand, 0, 0.9999) * pool.length)];
  }

  private rankTrailsForArchetype(archetype: SkierArchetype): number[] {
    let preferred: number[];
    if (archetype === 'beginner' || archetype === 'snake_leader' || archetype === 'snake_kid') {
      preferred = this.compiledTrails
        .map((c, idx) => ({ c, idx }))
        .filter((x) => x.c.spec.difficulty === 'easy' || x.c.spec.difficulty === 'intermediate')
        .sort((a, b) => (a.c.spec.difficulty === 'easy' ? 0 : 1) - (b.c.spec.difficulty === 'easy' ? 0 : 1))
        .map((x) => x.idx);
    } else if (archetype === 'mogulist') {
      preferred = this.compiledTrails
        .map((c, idx) => ({ c, idx }))
        .filter((x) => x.c.spec.difficulty === 'advanced' || x.c.spec.difficulty === 'expert' || x.c.spec.difficulty === 'intermediate')
        .sort(
          (a, b) =>
            (b.c.spec.difficulty === 'expert' ? 2 : b.c.spec.difficulty === 'advanced' ? 1 : 0) -
            (a.c.spec.difficulty === 'expert' ? 2 : a.c.spec.difficulty === 'advanced' ? 1 : 0),
        )
        .map((x) => x.idx);
    } else if (archetype === 'freestyler') {
      preferred = this.compiledTrails
        .map((c, idx) => ({ c, idx }))
        .filter((x) => x.c.spec.difficulty === 'intermediate' || x.c.spec.difficulty === 'advanced')
        .sort((a, b) => (a.c.spec.difficulty === 'intermediate' ? 0 : 1) - (b.c.spec.difficulty === 'intermediate' ? 0 : 1))
        .map((x) => x.idx);
    } else if (archetype === 'tucker') {
      preferred = this.compiledTrails
        .map((c, idx) => ({ c, idx }))
        .filter((x) => x.c.spec.difficulty === 'advanced' || x.c.spec.difficulty === 'expert' || x.c.spec.difficulty === 'intermediate')
        .sort((a, b) => (b.c.spec.difficulty === 'expert' || b.c.spec.difficulty === 'advanced' ? 1 : 0) - (a.c.spec.difficulty === 'expert' || a.c.spec.difficulty === 'advanced' ? 1 : 0))
        .map((x) => x.idx);
    } else {
      preferred = this.compiledTrails.map((_, idx) => idx);
    }
    return preferred.length ? preferred : [0];
  }

  public routesToOpenLifts(openMask: number): readonly Float64Array[] {
    let levels = this.liftRoutes.get(openMask);
    if (!levels) {
      const entries = this.liftEntries.map((items, i) => this.liftExits[i].length ? items : []);
      levels = liftReachability(this.compiledTrails.length, this.junctions, entries, openMask);
      this.liftRoutes.set(openMask, levels);
    }
    return levels;
  }

  public nextLiftTurn(trail: number, progress: number, openMask: number, previous?: number) {
    const levels = this.routesToOpenLifts(openMask);
    let hops = remainingTrailChanges(levels, trail, progress);
    if (hops === 0) return;
    // If a wipeout or hairpin lateral projection nudges a rider slightly past the last
    // reachable turn on this trail, still recover to that turn within a short ski-back margin.
    const totalLen = this.compiledTrails[trail]?.totalLen ?? 1;
    const backMargin = !Number.isFinite(hops) ? Math.min(0.12, (18 * this.spec.worldUnitsPerMeter) / Math.max(1, totalLen)) : 0;
    if (!Number.isFinite(hops) && backMargin > 0) {
      hops = remainingTrailChanges(levels, trail, Math.max(0, progress - backMargin));
    }
    if (!Number.isFinite(hops)) return;
    // Stay on the chosen run until a downstream junction can cut the remaining
    // number of turns. Never undo the turn that put the rider on this trail.
    let turn;
    for (const junction of this.junctions) {
      if (junction.id === previous) continue;
      const branch = junction.branches.find(b => b.trailIdx === trail);
      if (!branch || branch.progress01 < progress - backMargin - 1e-5 || (turn && turn.progress >= branch.progress01)) continue;
      const exit = junction.exits.find(e => e.fromTrailIdx === trail &&
        remainingTrailChanges(levels, e.trailIdx, e.progress01, true) < hops);
      if (exit) turn = { junctionId: junction.id, targetTrail: exit.trailIdx, progress: branch.progress01,
        x: junction.worldX, z: junction.worldZ, radius: junction.radius };
    }
    return turn;
  }

  private supplementPlazaAccess(
    lift: PodLiftSpec,
    strict: readonly LiftTrailAccess[],
    exit: boolean,
  ): LiftTrailAccess[] {
    const scale = this.spec.worldUnitsPerMeter;
    const tx = exit ? lift.summitX : lift.baseX;
    const tz = exit ? lift.summitZ : lift.baseZ;
    const ty = this.getElevation(tx, tz);
    const out: LiftTrailAccess[] = [...strict];
    const seen = new Set(strict.map(item => item.trailIdx));
    // Connect wide summit plateaus (<=90m, <=6m climb) or base/mid-station snow plazas (<=125m, <=22m)
    // when a mapped lift's terminal pin sits across a groomed apron from nearby piste centerlines.
    const maxHorizM = exit ? (strict.length === 0 ? 120 : 90) : 125;
    const maxVertM = exit ? (strict.length === 0 ? 22 : 8) : 22;

    for (let trailIdx = 0; trailIdx < this.compiledTrails.length; trailIdx++) {
      if (seen.has(trailIdx)) continue;
      const trail = this.compiledTrails[trailIdx];
      const pts = trail.spec.points;
      if (pts.length < 2 || trail.totalLen < 12 * scale) continue;
      let best: LiftTrailAccess | undefined;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len2 = dx * dx + dz * dz;
        if (len2 < 1e-6) continue;
        const len = Math.sqrt(len2);
        const u = clamp(((tx - a.x) * dx + (tz - a.z) * dz) / len2, 0, 1);
        const progress = trail.cumDist[i] + len * u;
        const progress01 = clamp(progress / trail.totalLen, 0, 1);
        if (exit) {
          if (trail.totalLen - progress < 12 * scale) continue;
        } else {
          if (progress < 12 * scale) continue;
        }
        const px = a.x + dx * u, pz = a.z + dz * u;
        const distanceM = Math.hypot(px - tx, pz - tz) / scale;
        if (distanceM > maxHorizM || (best && distanceM >= best.distanceM)) continue;
        const climbM = Math.abs(this.getElevation(px, pz) - ty) / scale;
        if (climbM > maxVertM) continue;
        best = { trailIdx, progress01, distanceM };
      }
      if (best) {
        out.push(best);
        seen.add(trailIdx);
      }
    }
    return out;
  }

  public getLiftEntryForTrail(liftIdx: number, trailIdx: number, progress: number): LiftTrailAccess | undefined {
    const trail = this.compiledTrails[trailIdx];
    if (!trail || (this.liftExits[liftIdx]?.length ?? 0) === 0) return undefined;
    // Non-scaled sectors render full-size station footprints (~7 world units wide);
    // keep the approach window clear of the terminal wall on compressed-scale resorts.
    const terminalClearance = this.spec.mappedTransfer || this.spec.courseRide ? 0 : 9.5;
    const windowWorld = Math.max(18 * this.spec.worldUnitsPerMeter, terminalClearance);
    return this.liftEntries[liftIdx]?.find(entry => entry.trailIdx === trailIdx &&
      Math.abs(entry.progress01 - progress) * trail.totalLen <= windowWorld);
  }

  public canJoinLiftFromTrail(liftIdx: number, trailIdx: number, progress: number): boolean {
    return this.getLiftEntryForTrail(liftIdx, trailIdx, progress) !== undefined;
  }

  public reachedLiftApproach(trailIdx: number, progress: number, z: number): boolean {
    const trail = this.compiledTrails[trailIdx];
    // Travel along the final traverse before turning towards the corral.
    if (trail?.spec.mappedReturn) return (1 - progress) * trail.totalLen < 4;
    return progress > 0.92 || z > this.spec.lift.baseZ - 16;
  }

  public mappedReturnTargetSpeed(trailIdx: number, progress: number): number {
    const trail = this.compiledTrails[trailIdx];
    if (!trail?.spec.mappedReturn) return Infinity;
    // Start slowing upstream of the shared traverse. Express the braking
    // distance in meters so compressed sectors retain the same approach speed.
    const approachSpeed = 4.5;
    const distance = Math.max(0, trail.coreEndP - progress) * trail.totalLen / this.spec.worldUnitsPerMeter;
    return Math.sqrt(approachSpeed ** 2 + 2 * 1.5 * distance);
  }

  public samplePointAtProgress(trailIdx: number, progress01: number): {
    x: number;
    z: number;
    tangentX: number;
    tangentZ: number;
    rightX: number;
    rightZ: number;
    halfWidth: number;
  } {
    const ct = this.compiledTrails[clamp(trailIdx, 0, this.compiledTrails.length - 1)];
    const pts = ct.spec.points;
    const targetDist = clamp(progress01, 0, 1) * ct.totalLen;
    let seg = 0;
    if (pts.length > 24) {
      let hi = pts.length - 2;
      while (seg < hi) {
        const mid = (seg + hi) >>> 1;
        if (ct.cumDist[mid + 1] < targetDist) seg = mid + 1;
        else hi = mid;
      }
    } else {
      while (seg < pts.length - 2 && ct.cumDist[seg + 1] < targetDist) seg++;
    }
    const d0 = ct.cumDist[seg];
    const d1 = ct.cumDist[seg + 1];
    const segLen = Math.max(1e-4, d1 - d0);
    const f = clamp((targetDist - d0) / segLen, 0, 1);
    const ax = pts[seg].x;
    const az = pts[seg].z;
    const bx = pts[seg + 1].x;
    const bz = pts[seg + 1].z;
    const tx = (bx - ax) / segLen;
    const tz = (bz - az) / segLen;
    return {
      x: ax + (bx - ax) * f,
      z: az + (bz - az) * f,
      tangentX: tx,
      tangentZ: tz,
      rightX: -tz,
      rightZ: tx,
      halfWidth: ct.spec.halfWidth,
    };
  }

  public sampleTrailGuidanceInto(
    trailIdx: number,
    x: number,
    z: number,
    lookaheadM: number,
    out: TrailGuidanceSample,
    hintSeg?: number,
  ): TrailGuidanceSample {
    const ct = this.compiledTrails[clamp(trailIdx, 0, this.compiledTrails.length - 1)];
    const pts = ct.spec.points;
    const maxSeg = pts.length - 2;
    let bestSeg = 0;
    let bestT = 0;
    let bestDistSq = Infinity;
    let cx = pts[0].x;
    let cz = pts[0].z;

    let scannedHint = false;
    const tieEps = 1e-3;
    if (hintSeg !== undefined && hintSeg >= 0 && hintSeg <= maxSeg) {
      const kStart = hintSeg;
      const kEnd = Math.min(maxSeg, hintSeg + 18);
      for (let k = kStart; k <= kEnd; k++) {
        const ax = pts[k].x;
        const az = pts[k].z;
        const bx = pts[k + 1].x;
        const bz = pts[k + 1].z;
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz + 1e-6;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
        const px = ax + dx * t;
        const pz = az + dz * t;
        const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        const advanceCorner =
          Math.abs(d2 - bestDistSq) <= tieEps &&
          k > bestSeg &&
          bestT > 0.95 &&
          t < 0.05 &&
          (x - px) * dx + (z - pz) * dz >= -0.08 * Math.sqrt(len2);
        if (d2 < bestDistSq - tieEps || advanceCorner) {
          bestDistSq = d2;
          bestSeg = k;
          bestT = t;
          cx = px;
          cz = pz;
        }
      }
      const thresh = ct.spec.halfWidth * 1.5;
      if (bestDistSq <= thresh * thresh) {
        scannedHint = true;
      }
    }

    if (!scannedHint) {
      for (let k = 0; k <= maxSeg; k++) {
        const ax = pts[k].x;
        const az = pts[k].z;
        const bx = pts[k + 1].x;
        const bz = pts[k + 1].z;
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz + 1e-6;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
        const px = ax + dx * t;
        const pz = az + dz * t;
        const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        const advanceCorner =
          Math.abs(d2 - bestDistSq) <= tieEps &&
          k > bestSeg &&
          bestT > 0.95 &&
          t < 0.05 &&
          (x - px) * dx + (z - pz) * dz >= -0.08 * Math.sqrt(len2);
        if (d2 < bestDistSq - tieEps || advanceCorner) {
          bestDistSq = d2;
          bestSeg = k;
          bestT = t;
          cx = px;
          cz = pz;
        }
      }
    }

    const segLen = Math.max(1e-4, ct.cumDist[bestSeg + 1] - ct.cumDist[bestSeg]);
    const tx = (pts[bestSeg + 1].x - pts[bestSeg].x) / segLen;
    const tz = (pts[bestSeg + 1].z - pts[bestSeg].z) / segLen;
    const sHere = ct.cumDist[bestSeg] + bestT * segLen;
    const sLook = Math.min(ct.totalLen, sHere + lookaheadM);

    let lSeg = bestSeg;
    let cappedAtHairpin = false;
    while (lSeg < maxSeg && ct.cumDist[lSeg + 1] < sLook) {
      const nextSeg = lSeg + 1;
      const nLen = Math.max(1e-4, ct.cumDist[nextSeg + 1] - ct.cumDist[nextSeg]);
      const nTx = (pts[nextSeg + 1].x - pts[nextSeg].x) / nLen;
      const nTz = (pts[nextSeg + 1].z - pts[nextSeg].z) / nLen;
      if (tx * nTx + tz * nTz < 0.17 && ct.cumDist[lSeg + 1] - sHere > 3.5) {
        cappedAtHairpin = true;
        break;
      }
      lSeg = nextSeg;
    }
    const effSLook = cappedAtHairpin ? ct.cumDist[lSeg + 1] : sLook;
    const lLen = Math.max(1e-4, ct.cumDist[lSeg + 1] - ct.cumDist[lSeg]);
    const lf = clamp((effSLook - ct.cumDist[lSeg]) / lLen, 0, 1);
    const lookTx = (pts[lSeg + 1].x - pts[lSeg].x) / lLen;
    const lookTz = (pts[lSeg + 1].z - pts[lSeg].z) / lLen;
    out.centerX = cx;
    out.centerZ = cz;
    out.lookX = pts[lSeg].x + (pts[lSeg + 1].x - pts[lSeg].x) * lf;
    out.lookZ = pts[lSeg].z + (pts[lSeg + 1].z - pts[lSeg].z) * lf;
    out.tangentX = tx;
    out.tangentZ = tz;
    out.rightX = -tz;
    out.rightZ = tx;
    out.lookTangentX = lookTx;
    out.lookTangentZ = lookTz;
    out.lookRightX = -lookTz;
    out.lookRightZ = lookTx;
    out.halfWidth = ct.spec.halfWidth;
    out.distFromCenter = Math.sqrt(bestDistSq);
    out.progress01 = clamp(sHere / ct.totalLen, 0, 1);
    out.segIdx = bestSeg;
    return out;
  }

  public sampleTrailGuidance(
    trailIdx: number,
    x: number,
    z: number,
    lookaheadM: number,
  ): TrailGuidanceSample {
    return this.sampleTrailGuidanceInto(trailIdx, x, z, lookaheadM, {
      centerX: 0,
      centerZ: 0,
      lookX: 0,
      lookZ: 0,
      tangentX: 0,
      tangentZ: 1,
      rightX: -1,
      rightZ: 0,
      lookTangentX: 0,
      lookTangentZ: 1,
      lookRightX: -1,
      lookRightZ: 0,
      halfWidth: 24,
      distFromCenter: 0,
      progress01: 0,
      segIdx: 0,
    });
  }
}

const SECTOR_CACHE = new Map<string, ResortSectorTerrain>();

export function getResortSectorTerrain(resortId: string): ResortSectorTerrain {
  const key = hasLoadedBakedSectorSpec(resortId) ? resortId : 'heavenly-tahoe';
  let cached = SECTOR_CACHE.get(key);
  if (!cached) {
    cached = new ResortSectorTerrain(getLoadedBakedSectorSpec(key));
    SECTOR_CACHE.set(key, cached);
  }
  return cached;
}

export async function loadResortSectorTerrain(resortId: string): Promise<ResortSectorTerrain> {
  const spec = await loadBakedSectorSpec(resortId);
  let cached = SECTOR_CACHE.get(spec.resortId);
  if (!cached) {
    cached = new ResortSectorTerrain(spec);
    SECTOR_CACHE.set(spec.resortId, cached);
  }
  return cached;
}

export const ALL_RESORT_SECTORS: Record<string, ResortSectorTerrain> = new Proxy(
  {} as Record<string, ResortSectorTerrain>,
  {
    get(_target, prop) {
      if (typeof prop === 'string' && KNOWN_SECTOR_IDS.includes(prop)) {
        return getResortSectorTerrain(prop);
      }
      return undefined;
    },
    has(_target, prop) {
      return typeof prop === 'string' && KNOWN_SECTOR_IDS.includes(prop);
    },
    ownKeys() {
      return [...KNOWN_SECTOR_IDS];
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === 'string' && KNOWN_SECTOR_IDS.includes(prop)) {
        return { enumerable: true, configurable: true, value: getResortSectorTerrain(prop) };
      }
      return undefined;
    },
  },
);

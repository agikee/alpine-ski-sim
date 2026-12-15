import { remainingTrailChanges } from './trailRouting.ts';
import { BODY_RADIUS, resolveRiderContact, type TerminalFootprint } from './SlopeContacts.ts';
import {
  LIFT_BASE_X,
  getBaseElevation,
  getEastTrailCenterX,
  getLiftPylons,
  getSlopeAngleDeg,
  getSurfaceNormal,
  getSurfaceNormalInto,
  getTrailInfo,
  getTrailInfoInto,
  getWestTrailCenterX,
  isSightlineOccluded,
  type LiftPylonSpec,
  type TrailSample,
  type Vec3Tuple,
} from './BowlTerrain.ts';
import { ChairliftSystem } from './ChairliftSystem.ts';
import {
  getSectorForestLayout,
  TreeSpatialHash,
  type TreeAvoidanceSample,
  type TreeCollisionResolution,
} from './AlpineForestLayout.ts';
import { MountainConditionsEngine, type MountainConditionsSnapshot } from './MountainConditionsEngine.ts';
import type { LiveResortWeatherPayload } from './liveResortFeed.ts';
import { profileTrailPreference } from './dayPlan.ts';
import { isPodLiftOnHold, type ResortSectorTerrain, type TrailGuidanceSample } from './ResortSectorTerrain.ts';
import { computeDownhillDropInProgress, computeDropInLaunchYaw } from './dropInPlacement.ts';
import { SnowField, type SnowSample } from './SnowField.ts';
import type {
  EquipmentMode,
  EquipmentType,
  GroomingMode,
  ObstacleType,
  PerceivedSurface,
  PersonaTelemetrySlice,
  PlacedObstacle,
  PlayerControlInput,
  PlayerLapSummary,
  ResortProfile,
  RiderProfile,
  ScenarioId,
  SeasonId,
  SimulationFactors,
  SimulationTelemetry,
  SkillMixPreset,
  SkierAgent,
  SkierArchetype,
  SkierTypeCategory,
  SnowcatState,
  StanceSide,
  WeatherEditContext,
  WeatherOverrides,
} from './types.ts';

export function getSkierCategory(archetype: SkierArchetype): SkierTypeCategory {
  if (archetype === 'snake_leader' || archetype === 'snake_kid') return 'school';
  if (archetype === 'group_member') return 'group';
  return archetype;
}

export interface TrailLiveSummary {
  riderCount: number;
  surfaceLabel: PerceivedSurface;
  mogulCm: number;
  isGroomed: boolean;
  reasonTag: string;
}

export interface TrailRideCondition {
  trailIdx: number;
  tier: 'good' | 'warn' | 'low';
  shortState: string;
  surface?: PerceivedSurface;
  operatingStatus?: string;
}

export const DEFAULT_SIMULATION_FACTORS: SimulationFactors = {
  simSpeed: 1.0,
  snowWearRate: 1.0,
  recklessness: 1.0,
  powderAffinity: 0.55,
  liftSpeed: 1.0,
};

interface CachedTrailCondition {
  minDepthCm: number;
  avgSun: number;
  avgPowder: number;
  avgCorn: number;
  avgSlush: number;
  avgIce: number;
  avgCorduroy: number;
  avgMogulM: number;
  maxMogulM: number;
  midSurface: PerceivedSurface;
  isGroomed: boolean;
  riderCount: number;
  riderShare: number;
  reasonTag: string;
}

export const MAX_SKIERS = 350;
export const FIXED_PHYSICS_DT = 1 / 60;
export const MAX_FIXED_SUBSTEPS = 8;
export const SIMULATION_SPEEDS = [0.5, 1, 2, 4] as const;
// Simulation seconds per wall second at the displayed 1×, before day time-lapse.
const BASE_PLAYBACK_RATE = 2;
export const SECONDS_PER_RESORT_HOUR = 3600;
const DAY_PLAYBACK_RATE = 4;
const SEEK_TRAFFIC_STEP_SEC = 4;
const SEEK_DETAILED_STEP_SEC = 1 / 30;
const SEEK_DETAILED_TAIL_SEC = 1;

interface CrowdCheckpoint {
  time: number;
  randomState: number;
  agents: SkierAgent[];
  lifts: ReturnType<ChairliftSystem['captureTraffic']>[];
  speedBlend: Float32Array;
  slope: Float32Array;
  nearMisses: number[];
  wipeouts: number[];
  wipeoutCount: number;
}

function copyRider(agent: SkierAgent): SkierAgent {
  return { ...agent, pathHistory: agent.pathHistory.slice() };
}
const GRAVITY = 9.81;
const SECONDARY_LIFT_ARRIVAL_RADIUS = 20;
const PATH_HISTORY_LEN = 32; // 16 (x, z) samples per snake leader

export interface InterpolatedAgentPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  carveLean: number;
  headYaw: number;
  boardSlideAngle: number;
}

// Vivid authentic Alpine shell colors (Bogner / Arc'teryx / Salomon palette)
const JACKET_PALETTE = [
  0x0284c7, // Alpine glacier sky blue
  0x1d63b8, // Glacier cobalt blue
  0xea7a1a, // Summit orange
  0x1e6b52, // Spruce pine green
  0xf2b705, // Mountain mustard gold
  0xf1f5f9, // Crisp ivory white
  0x2c3e55, // Deep slate navy
  0xb92b5d, // Magenta berry
  0x238b96, // Glacial teal
  0xd4d9e2, // Chalk silver
];

const INSTRUCTOR_VEST_COLOR = 0xff5a00;
const PATROL_JACKET_COLOR = 0xdc2626; // Signature crimson ski patrol parka (3D white crosses rendered in mesh)

export type SpraySurfaceKind = 'powder' | 'ice' | 'slush' | 'chalk';

export interface SprayEmission {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  intensity: number;
  surfaceKind?: SpraySurfaceKind;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

/** True physical centripetal carve lean: theta = atan(v^2 * kappa / g). */
export function computeCentripetalCarveLean(speed: number, curvature: number): number {
  return clamp(Math.atan2(speed * speed * curvature, GRAVITY), -0.88, 0.88);
}

/** Asymmetric horizontal heading waveform: carvers initiate smoothly into a hooked finish; beginners pivot early. */
export function computeAsymmetricTurnWave(
  phase: number,
  skill: number,
  archetype: SkierArchetype,
): number {
  const asym =
    archetype === 'beginner'
      ? -0.20
      : archetype === 'carver' || archetype === 'patrol'
        ? clamp(0.10 + (skill - 0.55) * 0.35, 0.08, 0.22)
        : clamp((skill - 0.55) * 0.45, -0.18, 0.20);
  const norm = 1 / (1 + Math.abs(asym) * 0.76);
  return clamp((Math.sin(phase) - asym * Math.sin(2 * phase)) * norm, -1, 1);
}

interface ResortOpening {
  resort: ResortProfile;
  sector: ResortSectorTerrain;
  skierCount?: number;
}

export class SkierSimulation {
  public readonly snowField: SnowField;
  public readonly lift: ChairliftSystem;
  public secondaryLifts: ChairliftSystem[] = [];
  public readonly conditions: MountainConditionsEngine;
  public readonly agents: SkierAgent[] = [];
  public readonly obstacles: PlacedObstacle[] = [];
  public liftPylons: LiftPylonSpec[];
  public readonly snowcat: SnowcatState;
  public readonly sprayQueue: SprayEmission[] = [];

  public simTime = 0;
  public targetSkierCount = 280;
  public skillMix: SkillMixPreset = 'balanced';
  public equipmentMode: EquipmentMode = 'both';
  public snowfallRate = 0.0;
  public selectedSkierId = -1;
  public playerAgentId = -1;
  private playerInput: PlayerControlInput = { steer: 0, tuck: false, brake: false, jump: false };
  private playerSteerSmoothed = 0;
  private playerJumpCooldown = 0;
  private playerJumpWasDown = false;
  private playerJumpBufferSec = 0;
  private playerLapStartTime = 0;
  private playerLapStartTrailIdx?: number;
  private playerLapFinished = false;
  private readonly playerStartLiftZones = new Set<number>();
  private playerLapVertM = 0;
  private playerLapPeakSpeedKmh = 0;
  private playerLapPeakCarveG = 1.0;
  private playerLapAirTimeSec = 0;
  private playerLapTrailName = 'Main Run';
  private playerLapSurfaceCounts: Partial<Record<PerceivedSurface, number>> = {};
  public lastPlayerLapSummary: PlayerLapSummary | null = null;
  public playerLapSeq = 0;
  private snowcatTrailIdx = -1;
  private snowcatProg = 0;
  private timelinePaused = false;
  private pausedViewingSec = 0;
  private readonly speedCheckBlend = new Float32Array(MAX_SKIERS);
  private readonly lastAgentSlopeDeg = new Float32Array(MAX_SKIERS).fill(15);
  public isNightMode = false;
  public slopesGroomed = false;
  public factors: SimulationFactors = { ...DEFAULT_SIMULATION_FACTORS };
  public sectorTerrain: ResortSectorTerrain | null = null;
  private crowdMaskSector: ResortSectorTerrain | null = null;
  private crowdMaskRaw = -1;
  private crowdMaskVal = 0;
  public forestHash: TreeSpatialHash = getSectorForestLayout(null).spatialHash;
  private trailConditionsCache: CachedTrailCondition[] = [];
  private trailCacheAccum = 0;

  private nextObstacleId = 1;
  private randomState = 42019;
  private openingCrowd?: CrowdCheckpoint;
  private routeStartHour = 8;
  private readonly hourlyCrowds = new Map<number, CrowdCheckpoint>();
  // Keep the actual scene left at a time, including motion while the forecast clock was paused.
  private readonly viewedCrowds = new Map<number, CrowdCheckpoint>();
  private crowdSettingsKey = '';
  private crowdLiveFeed?: LiveResortWeatherPayload | null;
  private seekingCrowd = false;

  private rng(): number {
    this.randomState = (this.randomState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.randomState ^ (this.randomState >>> 15), 1 | this.randomState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private readonly customSnowField: boolean;

  // Rolling near-miss and wipeout counters
  private nearMissTimestamps: number[] = [];
  private wipeoutTimestamps: number[] = [];
  private wipeoutTotalCount = 0;
  private statsAccum = 0;
  private smoothedStepMs = 0;

  // Flat 64x64 typed-array spatial grid ([-320..320] at 10u stride) + zero-allocation scratches
  private readonly gridHead = new Int16Array(4096).fill(-1);
  private readonly gridNext = new Int16Array(MAX_SKIERS).fill(-1);
  private readonly touchedCells = new Uint16Array(MAX_SKIERS);
  private touchedCellCount = 0;
  private readonly contactStartX = new Float64Array(MAX_SKIERS);
  private readonly contactStartZ = new Float64Array(MAX_SKIERS);
  private readonly contactMoved = new Uint8Array(MAX_SKIERS);
  private terminals: TerminalFootprint[];
  private readonly terminalCells = new Uint8Array(64 * 64);
  private indexTerminals(): void {
    this.terminalCells.fill(0);
    for (const t of this.terminals) {
      const minX = clamp(Math.floor((t.x - t.extentX) / 10) + 32, 0, 63);
      const maxX = clamp(Math.floor((t.x + t.extentX) / 10) + 32, 0, 63);
      const minZ = clamp(Math.floor((t.z - t.extentZ) / 10) + 32, 0, 63);
      const maxZ = clamp(Math.floor((t.z + t.extentZ) / 10) + 32, 0, 63);
      for (let z = minZ; z <= maxZ; z++) this.terminalCells.fill(1, z * 64 + minX, z * 64 + maxX + 1);
    }
  }
  private terminalCell(x: number, z: number): number {
    return clamp(Math.floor(z / 10) + 32, 0, 63) * 64 + clamp(Math.floor(x / 10) + 32, 0, 63);
  }
  private readonly groupSpanMap = new Map<number, { minProg: number; maxProg: number }>();
  private readonly groupSpanPool: { minProg: number; maxProg: number }[] = [];
  private readonly activeGroupSpans: { minProg: number; maxProg: number }[] = [];
  private trailScoreScratch = new Float64Array(16);
  private trailWeightScratch = new Float64Array(16);
  // Fixed-timestep accumulator & previous-pose render interpolation buffers
  private readonly prevLiftState = new Array<SkierAgent['state']>(MAX_SKIERS);
  private readonly prevX = new Float32Array(400);
  private readonly prevY = new Float32Array(400);
  private readonly prevZ = new Float32Array(400);
  private readonly prevYaw = new Float32Array(400);
  private readonly prevCarveLean = new Float32Array(400);
  private readonly prevHeadYaw = new Float32Array(400);
  private readonly prevBoardSlide = new Float32Array(400);
  private readonly prevValid = new Uint8Array(400);
  private physicsAccumulator = 0;
  private renderAlpha = 1;
  private readonly scratchNormal: Vec3Tuple = { x: 0, y: 1, z: 0 };
  private readonly scratchTrail: TrailSample = {
    outsidePisteDist: 0,
    pisteMask: 1,
    nearestCenterX: 0,
    corridorHalfWidth: 40,
    islandMask: 0,
  };
  private readonly scratchSnow: SnowSample = {
    corduroy: 0,
    mogulHeight: 0,
    ice: 0,
    carveGroove: 0,
    slush: 0,
    powder: 0,
    crust: 0,
    breakableCrust: 0,
    localDepthCm: 120,
    mogulGradX: 0,
    mogulGradZ: 0,
    friction: 0.042,
    hazardCost: 0,
    surfaceLabel: 'Packed Chalk',
  };
  private readonly scratchProbeC = { hazardCost: 0, powder: 0 };
  private readonly scratchProbeL = { hazardCost: 0, powder: 0 };
  private readonly scratchProbeR = { hazardCost: 0, powder: 0 };
  private readonly scratchWeather = { sun: 0, wetness: 0, powder: 0, crust: 0 };
  private readonly scratchTreeAvoid: TreeAvoidanceSample = {
    steerYawDelta: 0,
    speedScale: 1,
    nearestClearanceM: 99,
  };
  private readonly scratchTrunkPos: TreeCollisionResolution = {
    x: 0,
    z: 0,
    pushed: false,
  };
  private readonly scratchGuidance: TrailGuidanceSample = {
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
  };

  constructor(source?: SnowField | ResortOpening, lift?: ChairliftSystem) {
    const snowField = source instanceof SnowField ? source : undefined;
    const opening = source instanceof SnowField ? undefined : source;
    this.customSnowField = Boolean(snowField);
    this.snowField = snowField ?? new SnowField(opening?.sector);
    this.lift = lift ?? new ChairliftSystem();
    this.terminals = this.lift.terminals;
    this.indexTerminals();
    this.conditions = new MountainConditionsEngine(opening?.sector.resortProfile(opening.resort), opening?.sector);
    this.liftPylons = getLiftPylons();
    this.snowcat = {
      active: false,
      x: -14,
      y: getBaseElevation(-14, -120),
      z: -120,
      yaw: 0,
      speed: 6.4,
      leg: 'downhill',
      passOffset: -12,
    };
    if (opening) {
      this.targetSkierCount = opening.skierCount ?? this.targetSkierCount;
      this.configureSectorLifts(opening.sector);
      this.startSectorPopulation(this.conditions.snapshot);
    } else {
      this.spawnPopulation(this.targetSkierCount, this.skillMix);
      if (!this.customSnowField) this.applyWeatherSnapshot(this.conditions.snapshot);
    }
  }

  public getAllLifts(): ChairliftSystem[] {
    return this.secondaryLifts.length > 0 ? [this.lift, ...this.secondaryLifts] : [this.lift];
  }

  public setSinglesLineOpen(open: boolean): void {
    this.lift.setSinglesLineOpen(open);
    for (let i = 0; i < this.secondaryLifts.length; i++) {
      this.secondaryLifts[i].setSinglesLineOpen(open);
    }
  }

  private applyWeatherSnapshot(
    snap: MountainConditionsSnapshot,
    preserveLiveWear = false,
  ): MountainConditionsSnapshot {
    this.conditions.syncToSnowField(this.snowField, preserveLiveWear);
    this.snowField.wearMultiplier = this.factors.snowWearRate;
    const hoursSinceGroom = Math.max(0, snap.selectedHour - this.conditions.groomedBaselineHour);
    this.snowField.maxDiurnalMogulPivotM =
      this.conditions.groomingMode === 'all_ungroomed'
        ? 0.65
        : clamp(0.08 + hoursSinceGroom * 0.088, 0.08, 0.65);
    this.pausedViewingSec = 0;
    const windRelRad =
      ((snap.currentPoint.windDirectionDeg ?? 235) - snap.resort.downhillCompassBearingDeg) *
      (Math.PI / 180);
    const gustWind = snap.currentPoint.windGustKmh ?? snap.currentPoint.summitWindKmh;
    const baseWindRatio = snap.currentPoint.summitWindKmh * 0.65 + gustWind * 0.35;

    const allLifts = this.getAllLifts();
    const pods = this.sectorTerrain?.podLifts ?? [];
    const hasShelteredPod = this.secondaryLifts.some(
      (_, idx) => (pods[idx + 1]?.tier ?? 'lower_sheltered') === 'lower_sheltered',
    );

    for (let li = 0; li < allLifts.length; li++) {
      const l = allLifts[li];
      l.windSpeedScale = snap.liftWindFactor;
      l.haulSpeedMultiplier = this.factors.liftSpeed;
      const liftAxes = l.getLiftAxes();
      const crossProj = Math.abs(Math.sin(windRelRad) * liftAxes.rightX - Math.cos(windRelRad) * liftAxes.rightZ);
      l.crosswindNorm = clamp((baseWindRatio / 65) * (0.25 + 0.75 * crossProj), 0, 1);

      if (hasShelteredPod) {
        const pod = pods[li];
        const shouldHold = isPodLiftOnHold(pod ?? {
          tier: l.tier, windHoldKmh: l.tier === 'upper_ridge' ? 72 : 98,
        }, snap.currentPoint, snap.patrolDelayActive);
        if (shouldHold && !l.onWindHold && l.getQueueCounts().total > 0) {
          const displaced: Array<{ agent: SkierAgent; enterTime: number }> = [];
          for (let ai = 0; ai < this.agents.length; ai++) {
            const ag = this.agents[ai];
            if (ag.state === 'queued' && (ag.assignedLiftIdx ?? 0) === li) {
              displaced.push({ agent: ag, enterTime: ag.queueEnterTime });
            }
          }
          l.setWindHold(true, this.agents);
          const openSheltered =
            this.secondaryLifts.find((sl, sIdx) => !sl.onWindHold && (pods[sIdx + 1]?.tier ?? 'lower_sheltered') === 'lower_sheltered') ??
            allLifts.find((ol) => !ol.onWindHold && ol.liftIndex !== li);
          if (openSheltered && displaced.length > 0) {
            for (const d of displaced) {
              openSheltered.enqueueAgent(d.agent, this.agents, d.enterTime);
            }
            openSheltered.recomputeLiftMetrics();
          }
        } else {
          l.setWindHold(shouldHold, this.agents);
        }
      } else {
        // A lone exposed chair can go on hold. Keep its queue in place when
        // there is no sheltered lift to receive it.
        l.setWindHold(!!pods[li] && isPodLiftOnHold(pods[li], snap.currentPoint, snap.patrolDelayActive));
      }
    }

    if (!this.customSnowField) {
      this.snowField.applyWindTransport(
        snap.currentPoint.windDirectionDeg ?? 235,
        snap.currentPoint.summitWindKmh,
        snap.resort.downhillCompassBearingDeg,
        snap.currentPoint.midTempC,
      );
      this.snowField.recomputeStats();
    }

    this.snowfallRate = clamp(snap.currentPoint.snowfallCmHr / 3.0, 0, 1.5);
    this.refreshTrailConditionScores();
    return snap;
  }

  public setSimulationFactors(patch: Partial<SimulationFactors>): SimulationFactors {
    this.factors = {
      simSpeed: patch.simSpeed !== undefined ? clamp(patch.simSpeed, 0.25, 4.0) : this.factors.simSpeed,
      snowWearRate:
        patch.snowWearRate !== undefined ? clamp(patch.snowWearRate, 0.0, 3.0) : this.factors.snowWearRate,
      recklessness:
        patch.recklessness !== undefined ? clamp(patch.recklessness, 0.5, 1.5) : this.factors.recklessness,
      powderAffinity:
        patch.powderAffinity !== undefined ? clamp(patch.powderAffinity, 0.0, 1.0) : this.factors.powderAffinity,
      liftSpeed: patch.liftSpeed !== undefined ? clamp(patch.liftSpeed, 0.5, 2.0) : this.factors.liftSpeed,
    };
    this.snowField.wearMultiplier = this.factors.snowWearRate;
    const lifts = this.getAllLifts();
    for (let i = 0; i < lifts.length; i++) {
      lifts[i].haulSpeedMultiplier = this.factors.liftSpeed;
    }
    return { ...this.factors };
  }

  public resetSimulationFactors(): SimulationFactors {
    return this.setSimulationFactors(DEFAULT_SIMULATION_FACTORS);
  }

  public setTimeOfDay(
    hour: number,
    isNight = this.isNightMode,
    preserveLiveWear = false,
  ): MountainConditionsSnapshot {
    this.isNightMode = isNight;
    const snap = this.applyWeatherSnapshot(this.conditions.solveAtHour(hour), preserveLiveWear);
    if (!preserveLiveWear && !this.customSnowField && !this.slopesGroomed && hour > this.conditions.groomedBaselineHour + 0.35) {
      this.evolveDiurnalGridToHour(hour);
      this.snowField.recomputeStats();
      this.refreshTrailConditionScores();
    }
    return snap;
  }

  private syncCrowdHistorySettings(isNight: boolean): void {
    const key = JSON.stringify([
      this.conditions.buildSolveCacheKey(), this.factors.snowWearRate, this.factors.recklessness,
      this.factors.powderAffinity, this.factors.liftSpeed, isNight, this.lift.singlesLineOpen, this.obstacles,
    ]);
    if (key !== this.crowdSettingsKey || this.crowdLiveFeed !== this.conditions.liveFeed) {
      this.hourlyCrowds.clear();
      this.viewedCrowds.clear();
      this.crowdSettingsKey = key;
      this.crowdLiveFeed = this.conditions.liveFeed;
    }
  }

  /** Save the actual scene before leaving this time, including motion during idle viewing. */
  public rememberTimelinePosition(isNight = this.isNightMode): void {
    this.syncCrowdHistorySettings(isNight);
    if (this.isPlayerRiding()) return;
    const from = this.conditions.selectedHour;
    this.viewedCrowds.delete(from);
    this.viewedCrowds.set(from, this.captureCrowd());
    // The slider has 33 quarter-hour stops. Leave room for arbitrary playback stops too.
    if (this.viewedCrowds.size > 40) this.viewedCrowds.delete(this.viewedCrowds.keys().next().value!);
  }

  /** Seek the interactive scene. Forecast-only callers can sample time without moving riders. */
  public seekTimeOfDay(hour: number, isNight = this.isNightMode, realign = false): MountainConditionsSnapshot {
    const target = clamp(hour, 8, 16);
    const from = this.conditions.selectedHour;
    this.openingCrowd ??= this.captureCrowd();
    if (!realign && target === from) return this.setTimeOfDay(target, isNight);

    if (realign) this.syncCrowdHistorySettings(isNight);
    else this.rememberTimelinePosition(isNight);
    // The player controls their own run, including their lap timer, while browsing other hours.
    const playerId = this.playerAgentId;
    const player = playerId >= 0 ? this.agents[playerId] : undefined;
    const oldTime = this.simTime;
    this.playerAgentId = -1;

    let cursor = (this.sectorTerrain?.spec.mappedTransfer || this.sectorTerrain?.spec.courseRide) ? Math.min(target, this.routeStartHour) : 8;
    let checkpoint = this.openingCrowd;
    for (const history of realign ? [this.hourlyCrowds] : [this.hourlyCrowds, this.viewedCrowds]) {
      for (const [at, state] of history) {
        if (at >= cursor && at <= target) {
          cursor = at;
          checkpoint = state;
        }
      }
    }
    // Advance from the riders currently on screen when exploring a new future time.
    const advanceFromView = !realign && !player && target > from && !this.viewedCrowds.has(target);
    if (advanceFromView) cursor = from;
    else this.restoreCrowd(checkpoint);
    this.seekingCrowd = true;
    try {
      while (cursor < target) {
        if (!advanceFromView || cursor !== from) this.setTimeOfDay(cursor, isNight);
        const end = Math.min(target, Math.floor(cursor) + 1);
        const seconds = (end - cursor) * SECONDS_PER_RESORT_HOUR;
        const detailedSeconds = Math.min(seconds, SEEK_DETAILED_TAIL_SEC);
        const fastSeconds = seconds - detailedSeconds;
        const steps = Math.ceil(fastSeconds / SEEK_TRAFFIC_STEP_SEC);
        for (let i = 0; i < steps; i++) this.stepSeekTraffic(fastSeconds / steps);
        const detailedSteps = Math.ceil(detailedSeconds / SEEK_DETAILED_STEP_SEC);
        for (let i = 0; i < detailedSteps; i++) this.stepCrowd(detailedSeconds / detailedSteps);
        cursor = end;
        if (Number.isInteger(end)) this.hourlyCrowds.set(end, this.captureCrowd());
      }
    } finally {
      this.seekingCrowd = false;
      if (player) {
        for (const lift of this.getAllLifts()) lift.removeAgentFromLift(playerId);
        this.agents[playerId] = player;
        this.playerAgentId = playerId;
        this.playerLapStartTime += this.simTime - oldTime;
      }
      this.sprayQueue.length = 0;
      this.pruneIncidentHistory();
      this.resetPhysicsAccumulator();
    }
    return this.setTimeOfDay(target, isNight);
  }

  private evolveDiurnalGridToHour(targetHour: number): void {
    const startH = Math.max(8.0, this.conditions.groomedBaselineHour);
    const endH = clamp(targetHour, startH, 16.0);
    if (endH <= startH + 0.05) return;
    let h = startH;
    while (h < endH - 1e-4) {
      const nextH = Math.min(endH, h + 1.0);
      const dtH = nextH - h;
      const midPt = this.conditions.snapshot.hourly.find((p) => Math.abs(p.hour - Math.round(nextH)) < 0.6)
        ?? this.conditions.snapshot.currentPoint;
      this.snowField.evolveDiurnalStep(dtH, {
        baseTempC: midPt.baseTempC,
        summitTempC: midPt.summitTempC,
        snowfallCmHr: midPt.snowfallCmHr,
        rainMmHr: midPt.rainMmHr ?? 0,
        cloudCover: midPt.cloudCover,
        crowdFactor: this.conditions.crowdFactor,
        equipmentMode: this.equipmentMode,
      });
      h = nextH;
    }
  }

  public setScenario(id: ScenarioId, resetBase = false): MountainConditionsSnapshot {
    return this.applyWeatherSnapshot(this.conditions.setScenario(id, resetBase));
  }

  public setSeason(season: SeasonId): MountainConditionsSnapshot {
    return this.applyWeatherSnapshot(this.conditions.setSeason(season));
  }

  public setWeatherOverrides(overrides: Partial<WeatherOverrides>, context?: WeatherEditContext): MountainConditionsSnapshot {
    return this.applyWeatherSnapshot(this.conditions.setOverrides(overrides, context));
  }

  public setResort(resort: ResortProfile): MountainConditionsSnapshot {
    return this.applyWeatherSnapshot(this.conditions.setResort(resort));
  }

  public getElevationAt(x: number, z: number): number {
    return this.sectorTerrain ? this.sectorTerrain.getElevation(x, z) : getBaseElevation(x, z);
  }

  public getNormalAt(x: number, z: number): { x: number; y: number; z: number } {
    return this.sectorTerrain ? this.sectorTerrain.getNormal(x, z) : getSurfaceNormal(x, z);
  }

  public getNormalInto(x: number, z: number, out: Vec3Tuple): Vec3Tuple {
    return this.sectorTerrain ? this.sectorTerrain.getNormalInto(x, z, out) : getSurfaceNormalInto(x, z, out);
  }

  public getNormalAtInto(x: number, z: number, out: Vec3Tuple): Vec3Tuple {
    return this.getNormalInto(x, z, out);
  }

  public getSlopeDegAt(x: number, z: number): number {
    return this.sectorTerrain ? this.sectorTerrain.getSlopeDeg(x, z) : getSlopeAngleDeg(x, z);
  }

  public getTrailInfoAt(x: number, z: number) {
    return this.sectorTerrain ? this.sectorTerrain.getTrailInfo(x, z) : getTrailInfo(x, z);
  }

  public getTrailInfoInto(x: number, z: number, out: TrailSample): TrailSample {
    return this.sectorTerrain ? this.sectorTerrain.getTrailInfoInto(x, z, out) : getTrailInfoInto(x, z, out);
  }

  private configureSectorLifts(sector: ResortSectorTerrain): void {
    this.sectorTerrain = sector;
    this.slopesGroomed = this.conditions.groomingMode === 'all_groomed';
    this.snowField.setGroomingLocks(this.slopesGroomed);
    this.forestHash = getSectorForestLayout(sector).spatialHash;

    const primaryPod = sector.podLifts[0];
    const terminalScale = sector.spec.mappedTransfer || sector.spec.courseRide ? sector.spec.worldUnitsPerMeter : undefined;
    this.lift.liftIndex = 0;
    this.lift.liftName = primaryPod?.name ?? sector.spec.lift.name;
    this.lift.tier = primaryPod?.tier ?? 'upper_ridge';
    this.lift.reconfigureLift({
      path: primaryPod?.path,
      returnPath: primaryPod?.returnPath,
      timing: primaryPod.timing,
      baseX: sector.spec.lift.baseX,
      baseZ: sector.spec.lift.baseZ,
      summitX: sector.spec.lift.summitX,
      summitZ: sector.spec.lift.summitZ,
      worldUnitsPerMeter: sector.spec.worldUnitsPerMeter,
      terminalScale,
      unloadToward: sector.spec.mappedTransfer ? this.transferRunEntry(sector) : undefined,
      getElevation: sector.getElevation,
      getCordHeightAtT: sector.getLiftCordHeightAtT,
    });
    this.liftPylons = sector.getLiftPylons();

    this.secondaryLifts = [];
    for (let i = 1; i < sector.podLifts.length; i++) {
      const pod = sector.podLifts[i];
      const secLift = new ChairliftSystem(14);
      secLift.liftIndex = pod.index;
      secLift.liftName = pod.name;
      secLift.tier = pod.tier;
      secLift.singlesLineOpen = this.lift.singlesLineOpen;
      secLift.reconfigureLift({
        path: pod.path,
        returnPath: pod.returnPath,
        timing: pod.timing,
        baseX: pod.baseX,
        baseZ: pod.baseZ,
        summitX: pod.summitX,
        summitZ: pod.summitZ,
        worldUnitsPerMeter: sector.spec.worldUnitsPerMeter,
        terminalScale,
        getElevation: sector.getElevation,
        getCordHeightAtT: (t, returning) => sector.getPodLiftCordHeightAtT(pod.index, t, returning),
      });
      this.secondaryLifts.push(secLift);
    }

    this.terminals = this.getAllLifts().flatMap((lift) => lift.terminals);
    this.indexTerminals();
    this.snowcat.active = false;
  }

  public setResortWithSector(
    resort: ResortProfile,
    sector: ResortSectorTerrain,
    preserveWeather = false,
  ): MountainConditionsSnapshot {
    this.configureSectorLifts(sector);
    this.snowField.setTerrainProvider(sector);
    const snap = this.conditions.setResort(sector.resortProfile(resort), sector, preserveWeather);
    return this.startSectorPopulation(snap);
  }

  private startSectorPopulation(snap: MountainConditionsSnapshot): MountainConditionsSnapshot {
    this.applyWeatherSnapshot(snap);
    this.spawnPopulation(this.targetSkierCount, this.skillMix);
    for (let w = 0; w < 75; w++) {
      this.step(1 / 30);
    }
    if (this.conditions.groomingMode === 'all_groomed') {
      this.snowField.groomAllSlopes();
    }
    this.resetPhysicsAccumulator();
    this.refreshTrailConditionScores();
    if (this.openingCrowd) this.openingCrowd = this.captureCrowd();
    return this.conditions.snapshot;
  }

  /**
   * Executes a cumulative path-dependent diurnal snow & traffic pass from 08:00 grooming up to targetHour
   * so rain-to-freeze ice, fresh snow burial, and sun-aspect mogul plasticity accumulate chronologically.
   */
  public runDiurnalWearPass(
    targetHour: number,
    agentStepsPerCheck = 4,
    hourStep = 1.0,
  ): MountainConditionsSnapshot {
    const endH = clamp(targetHour, 8.0, 16.0);
    const snap8 = this.conditions.solveAtHour(8.0);
    this.applyWeatherSnapshot(snap8, false);
    this.snowField.groomAllSlopes();

    let h = 8.0;
    while (h < endH - 1e-4) {
      const nextH = Math.min(endH, h + hourStep);
      const dtH = nextH - h;
      const snapH = this.conditions.solveAtHour(nextH);
      this.applyWeatherSnapshot(snapH, true);
      const pt = snapH.currentPoint;
      this.snowField.evolveDiurnalStep(dtH, {
        baseTempC: pt.baseTempC,
        summitTempC: pt.summitTempC,
        snowfallCmHr: pt.snowfallCmHr,
        rainMmHr: pt.rainMmHr ?? 0,
        cloudCover: pt.cloudCover,
        crowdFactor: this.conditions.crowdFactor,
        equipmentMode: this.equipmentMode,
      });
      this.snowField.applyWindTransport(
        pt.windDirectionDeg ?? 235,
        pt.summitWindKmh,
        snapH.resort.downhillCompassBearingDeg,
        pt.midTempC,
      );
      for (let s = 0; s < agentStepsPerCheck; s++) {
        this.stepOnce(1 / 18);
      }
      h = nextH;
    }

    this.snowField.recomputeStats();
    this.refreshTrailConditionScores();
    return this.conditions.snapshot;
  }

  public simulateDayFromMorningTo(hour: number): MountainConditionsSnapshot {
    return this.runDiurnalWearPass(hour, 6);
  }

  /** Run a fast deterministic headless physics benchmark on a resort sector and return snow + agent telemetry. */
  public runPhysicsBenchmark(opts: {
    resort: ResortProfile;
    sector: ResortSectorTerrain;
    scenarioId: ScenarioId;
    season: SeasonId;
    selectedHour: number;
    equipmentMode: EquipmentMode;
    skierCount: number;
    skillMix: SkillMixPreset;
    singlesLineOpen: boolean;
    factors: SimulationFactors;
    livePayload?: LiveResortWeatherPayload;
    overrideDeltas?: Partial<WeatherOverrides>;
  }): { snap: MountainConditionsSnapshot; telemetry: SimulationTelemetry } {
    this.simTime = 0;
    this.nearMissTimestamps.length = 0;
    this.wipeoutTimestamps.length = 0;
    this.wipeoutTotalCount = 0;

    this.configureSectorLifts(opts.sector);
    this.snowField.setTerrainProvider(opts.sector);
    const enrichedResort = opts.sector.resortProfile(opts.resort);
    this.equipmentMode = opts.equipmentMode;
    this.skillMix = opts.skillMix;
    this.targetSkierCount = clamp(Math.round(opts.skierCount), 40, MAX_SKIERS);
    this.setSinglesLineOpen(opts.singlesLineOpen);
    this.setSimulationFactors(opts.factors);
    this.conditions.crowdFactor = clamp(this.targetSkierCount / 280, 0.25, 1.35);

    this.conditions.loadForComparison(
      enrichedResort,
      opts.sector,
      opts.scenarioId,
      opts.season,
      opts.equipmentMode,
      opts.selectedHour,
      opts.livePayload,
    );

    if (opts.overrideDeltas && Object.keys(opts.overrideDeltas).length > 0) {
      const o = this.conditions.overrides;
      const d = opts.overrideDeltas;
      this.conditions.setOverrides({
        settledBaseCm: o.settledBaseCm + (d.settledBaseCm ?? 0),
        overnightFreshCm: o.overnightFreshCm + (d.overnightFreshCm ?? 0),
        basePeakTempC: o.basePeakTempC + (d.basePeakTempC ?? 0),
        summitWindKmh: o.summitWindKmh + (d.summitWindKmh ?? 0),
        snowfallCmHr: o.snowfallCmHr + (d.snowfallCmHr ?? 0),
        rainMmHr: (o.rainMmHr ?? 0) + (d.rainMmHr ?? 0),
        cloudCover: o.cloudCover + (d.cloudCover ?? 0),
      });
    }

    this.applyWeatherSnapshot(this.conditions.snapshot, false);
    this.spawnPopulation(this.targetSkierCount, this.skillMix);
    if (opts.selectedHour > 8.25) {
      this.runDiurnalWearPass(opts.selectedHour, 3, 2.0);
      for (let w = 0; w < 18; w++) {
        this.stepOnce(1 / 18);
      }
    } else {
      for (let w = 0; w < 36; w++) {
        this.stepOnce(1 / 18);
      }
    }
    this.snowField.recomputeStats();
    const lifts = this.getAllLifts();
    for (let i = 0; i < lifts.length; i++) {
      lifts[i].recomputeLiftMetrics();
    }
    return {
      snap: this.conditions.snapshot,
      telemetry: this.getTelemetry(),
    };
  }

  public setLiveFeed(feed: LiveResortWeatherPayload | null, selectedHour?: number): MountainConditionsSnapshot {
    return this.applyWeatherSnapshot(this.conditions.setLiveFeed(feed, selectedHour));
  }

  public setSkillMix(mix: SkillMixPreset): void {
    this.skillMix = mix;
    this.spawnPopulation(this.targetSkierCount, mix);
  }

  public restartTransfer(): void {
    if (this.sectorTerrain?.spec.mappedTransfer || this.sectorTerrain?.spec.courseRide) this.spawnPopulation(this.targetSkierCount, this.skillMix);
  }

  public setSkierCount(count: number): void {
    const clamped = Math.round(clamp(count, 1, MAX_SKIERS));
    const prevCrowd = this.conditions.crowdFactor;
    const nextCrowd = clamp(clamped / 280, 0.25, 1.35);
    this.conditions.crowdFactor = nextCrowd;
    if (clamped !== this.agents.length) this.spawnPopulation(clamped, this.skillMix);
    if (nextCrowd !== prevCrowd) {
      const snap = this.conditions.solveAtHour(this.conditions.selectedHour);
      if (!this.customSnowField) {
        this.applyWeatherSnapshot(snap);
      }
    }
  }

  public addObstacle(type: ObstacleType, x: number, z: number, yaw = 0): PlacedObstacle {
    const obs: PlacedObstacle = {
      id: this.nextObstacleId++,
      type,
      x,
      z,
      yaw,
      halfWidth: type === 'safety_net' ? 3.0 : 1.3,
      radius: type === 'slow_sign' ? 22.0 : 4.2,
    };
    this.obstacles.push(obs);
    return obs;
  }

  public clearObstacles(): void {
    this.obstacles.length = 0;
  }

  public get groomingMode(): GroomingMode {
    return this.conditions.groomingMode;
  }

  /** Set global grooming policy (Resort Realistic / All Groomed / Ungroomed) across all pistes. */
  public setGroomingMode(mode: GroomingMode): MountainConditionsSnapshot {
    this.slopesGroomed = mode === 'all_groomed';
    this.snowcat.active = false;
    this.snowField.setGroomingLocks(this.slopesGroomed);
    const snap = this.conditions.setGroomingMode(mode);
    this.applyWeatherSnapshot(snap);
    if (this.slopesGroomed) {
      this.snowField.groomAllSlopes();
    }
    this.refreshTrailConditionScores();
    return snap;
  }

  /** Toggle smooth groomed vs natural ungroomed state on a single named sector trail. */
  public toggleTrailGroomed(trailIdx: number): MountainConditionsSnapshot {
    const hasExplicit = this.conditions.trailGroomOverrides.has(trailIdx);
    const hasAfternoonWear =
      this.conditions.groomingMode === 'realistic' &&
      this.conditions.selectedHour > this.conditions.groomedBaselineHour + 0.25;
    const next = hasExplicit
      ? !this.conditions.trailGroomOverrides.get(trailIdx)!
      : hasAfternoonWear
        ? true
        : !this.conditions.isTrailGroomed(trailIdx);
    const snap = this.conditions.setTrailGroomOverride(trailIdx, next);
    const { allLocked, lockedTrailIds } = this.conditions.getLockedSmoothState();
    this.slopesGroomed = allLocked;
    this.snowcat.active = false;
    this.snowField.setGroomingLocks(allLocked, lockedTrailIds);
    this.applyWeatherSnapshot(snap);
    if (next) {
      this.snowField.groomTrail(trailIdx);
    }
    this.refreshTrailConditionScores();
    return snap;
  }

  /** Toggle mountain-wide automatic grooming across all slopes (no live snowcat). */
  public setSlopesGroomed(groomed: boolean): MountainConditionsSnapshot {
    return this.setGroomingMode(groomed ? 'all_groomed' : 'realistic');
  }

  public setTimelinePaused(paused: boolean): void {
    if (this.timelinePaused !== paused) {
      this.timelinePaused = paused;
      if (!paused) this.pausedViewingSec = 0;
    }
  }

  public isPlayerRiding(): boolean {
    return this.playerAgentId >= 0 && this.playerAgentId < this.agents.length;
  }

  public isPlayerLapFinished(): boolean {
    return this.isPlayerRiding() && this.playerLapFinished;
  }

  public getPlayerInput(): Readonly<PlayerControlInput> {
    return this.playerInput;
  }

  public setPlayerInput(patch: Partial<PlayerControlInput>): void {
    if (this.playerLapFinished) return;
    if (patch.steer !== undefined) {
      this.playerInput.steer = clamp(patch.steer, -1, 1);
    }
    if (patch.tuck !== undefined) {
      this.playerInput.tuck = patch.tuck;
    }
    if (patch.brake !== undefined) {
      this.playerInput.brake = patch.brake;
    }
    if (patch.jump !== undefined) {
      if (patch.jump && !this.playerInput.jump) {
        this.playerJumpBufferSec = 0.18;
      }
      this.playerInput.jump = patch.jump;
    }
  }

  private resolveTrailNameForAgent(agent: SkierAgent): string {
    if (this.sectorTerrain && agent.assignedTrailIdx !== undefined) {
      const ct = this.sectorTerrain.compiledTrails[agent.assignedTrailIdx];
      if (ct) return ct.spec.name;
    }
    return agent.trailChoice === 'west'
      ? this.conditions.resort.westTrailName
      : this.conditions.resort.eastTrailName;
  }

  private resetPlayerLapTracking(agent: SkierAgent): void {
    this.playerLapStartTime = this.simTime;
    this.playerLapStartTrailIdx = agent.assignedTrailIdx;
    this.playerLapFinished = false;
    this.playerStartLiftZones.clear();
    const arrivalRadius = SECONDARY_LIFT_ARRIVAL_RADIUS * Math.max(0.6, this.sectorTerrain?.spec.worldUnitsPerMeter ?? 1);
    this.secondaryLifts.forEach((lift, idx) => {
      if (Math.hypot(agent.x - lift.baseX, agent.z - lift.baseZ) < arrivalRadius) {
        this.playerStartLiftZones.add(idx);
      }
    });
    this.resetPlayerControls();
    this.playerLapVertM = 0;
    this.playerLapPeakSpeedKmh = agent.speed * 3.6;
    this.playerLapPeakCarveG = 1.0;
    this.playerLapAirTimeSec = 0;
    this.playerLapTrailName = this.resolveTrailNameForAgent(agent);
    this.playerLapSurfaceCounts = {};
  }

  private completePlayerLap(agent: SkierAgent): void {
    const durationSec = Math.max(0.5, this.simTime - this.playerLapStartTime);
    let dominantSurface: PerceivedSurface = agent.perceivedSurface;
    let bestHits = -1;
    for (const [surf, hits] of Object.entries(this.playerLapSurfaceCounts)) {
      if ((hits ?? 0) > bestHits) {
        bestHits = hits ?? 0;
        dominantSurface = surf as PerceivedSurface;
      }
    }
    const lapNumber = (agent.runsCompleted ?? 1);
    this.lastPlayerLapSummary = {
      lapNumber,
      trailName: this.playerLapTrailName,
      verticalM: Math.round(this.playerLapVertM),
      durationSec: Number(durationSec.toFixed(1)),
      peakSpeedKmh: Math.round(Math.max(this.playerLapPeakSpeedKmh, agent.speed * 3.6)),
      peakCarveG: Number(Math.max(1.0, this.playerLapPeakCarveG).toFixed(2)),
      airTimeSec: Number(this.playerLapAirTimeSec.toFixed(2)),
      dominantSurface,
    };
    this.playerLapSeq++;
    agent.runsCompleted = lapNumber + 1;
    this.playerLapFinished = true;
    this.resetPlayerControls();
    agent.speed = 0;
    agent.vx = 0;
    agent.vy = 0;
    agent.vz = 0;
    agent.airborne = false;
    agent.state = 'skiing';
    agent.inBaseApproach = false;
    agent.speedCheckActive = false;
    agent.y = this.getElevationAt(agent.x, agent.z);
  }

  public retryPlayerRun(): SkierAgent | null {
    if (!this.isPlayerRiding()) return null;
    const agent = this.agents[this.playerAgentId];
    this.placeAgentAtUpperDropIn(agent, this.playerLapStartTrailIdx);
    return agent;
  }

  public getPlayerRunName(): string {
    return this.playerLapTrailName;
  }

  public getLastPlayerLapSummary(): PlayerLapSummary | null {
    return this.lastPlayerLapSummary ? { ...this.lastPlayerLapSummary } : null;
  }

  public getCurrentPlayerLapVertM(): number {
    return Math.round(this.playerLapVertM);
  }

  /** Takes over a specific active 3D rider in-place (preserving their exact position, jacket & equipment). */
  public takeOverSkierInPlace(agentId: number): SkierAgent | null {
    if (agentId < 0 || agentId >= this.agents.length) return null;
    const agent = this.agents[agentId];
    this.playerAgentId = agent.id;
    this.selectedSkierId = agent.id;
    if (agent.state === 'queued' || agent.state === 'riding_lift' || agent.state === 'fallen') {
      this.placeAgentAtUpperDropIn(agent);
    } else {
      agent.state = 'skiing';
      agent.inBaseApproach = false;
      this.resetPlayerLapTracking(agent);
    }
    return agent;
  }

  public placeAgentAtUpperDropIn(agent: SkierAgent, preferredTrailIdx?: number): void {
    for (const l of this.getAllLifts()) {
      l.removeAgentFromLift(agent.id);
    }
    if (this.sectorTerrain) {
      const trails = this.sectorTerrain.compiledTrails;
      const hasPreferred =
        preferredTrailIdx !== undefined && preferredTrailIdx >= 0 && preferredTrailIdx < trails.length;
      const validTrail =
        agent.assignedTrailIdx !== undefined &&
        agent.assignedTrailIdx >= 0 &&
        agent.assignedTrailIdx < trails.length;
      let tIdx = hasPreferred
        ? preferredTrailIdx!
        : validTrail
          ? agent.assignedTrailIdx!
          : this.pickSmartTrail('carver', 0.35, agent);
      // An appended lift return should not shift the named run's drop-in.
      const trail = trails[tIdx];
      const runShare = trail.spec.mappedReturn ? trail.coreEndP : 1;
      const baseDropProg = this.sectorTerrain.spec.courseRide ? 0 : hasPreferred
        ? clamp(Math.max(0.06, trail.coreStartP / runShare + 0.04), 0.05, 0.78) * runShare
        : 0.08 * runShare;
      let launchProg = computeDownhillDropInProgress(this.sectorTerrain, tIdx, baseDropProg);
      let pt = this.sectorTerrain.samplePointAtProgress(tIdx, launchProg);
      if (!this.sectorTerrain.spec.courseRide && !hasPreferred && pt.z > this.lift.baseZ - 85) {
        tIdx = this.sectorTerrain.primaryGroomTrailIdx;
        launchProg = computeDownhillDropInProgress(this.sectorTerrain, tIdx, 0.08);
        pt = this.sectorTerrain.samplePointAtProgress(tIdx, launchProg);
      }
      agent.assignedTrailIdx = tIdx;
      agent.x = pt.x;
      agent.z = pt.z;
      agent.yaw = computeDropInLaunchYaw(this.sectorTerrain, tIdx, launchProg);
      agent.lastTrailSeg = undefined;
    } else {
      agent.x = getEastTrailCenterX(-235);
      agent.z = -235;
      agent.yaw = 0;
    }
    agent.y = this.getElevationAt(agent.x, agent.z);
    agent.speed = 7.8;
    agent.vx = Math.sin(agent.yaw) * 7.8;
    agent.vz = Math.cos(agent.yaw) * 7.8;
    agent.vy = 0;
    agent.airborne = false;
    agent.inBaseApproach = false;
    agent.state = 'skiing';
    agent.stateTimer = 0;
    agent.assignedChairIdx = -1;
    agent.assignedLiftIdx = undefined;
    agent.seatSlot = -1;
    agent.fatigue = 0;
    agent.fear = 0;
    agent.carveLean = 0;
    agent.boardSlideAngle = 0;
    agent.wedgeAngle = 0;
    agent.speedCheckActive = false;
    if (agent.id === this.playerAgentId) {
      this.resetPlayerLapTracking(agent);
    }
    if (agent.id >= 0 && agent.id < this.prevX.length) {
      this.prevX[agent.id] = agent.x;
      this.prevY[agent.id] = agent.y;
      this.prevZ[agent.id] = agent.z;
      this.prevYaw[agent.id] = agent.yaw;
      this.prevCarveLean[agent.id] = 0;
      this.prevHeadYaw[agent.id] = 0;
      this.prevBoardSlide[agent.id] = 0;
      this.prevValid[agent.id] = 1;
    }
  }

  public startPlayerRide(preferredId?: number, trailIdx?: number): SkierAgent | null {
    if (this.agents.length === 0) return null;
    let agent: SkierAgent | undefined;
    if (preferredId !== undefined && preferredId >= 0 && preferredId < this.agents.length) {
      agent = this.agents[preferredId];
    } else {
      if (this.selectedSkierId >= 0 && this.selectedSkierId < this.agents.length) {
        agent = this.agents[this.selectedSkierId];
      }
      if (!agent || agent.archetype === 'snake_kid' || agent.archetype === 'snake_leader') {
        agent =
          this.agents.find((a) => a.archetype === 'carver' && a.state === 'skiing') ??
          this.findNextSkierByCategory('carver', -1) ??
          agent ??
          this.agents[0];
      }
    }
    if (!agent) return null;
    this.playerAgentId = agent.id;
    this.selectedSkierId = agent.id;
    const explicitDrop = trailIdx !== undefined && trailIdx >= 0;
    if (explicitDrop || agent.state !== 'skiing' || agent.inBaseApproach || agent.z > this.lift.baseZ - 42) {
      this.placeAgentAtUpperDropIn(agent, explicitDrop ? trailIdx : undefined);
    } else {
      this.resetPlayerLapTracking(agent);
    }
    return agent;
  }

  public stopPlayerRide(): void {
    this.playerAgentId = -1;
    this.playerLapFinished = false;
    this.resetPlayerControls();
  }

  private resetPlayerControls(): void {
    this.playerSteerSmoothed = 0;
    this.playerJumpCooldown = 0;
    this.playerJumpWasDown = false;
    this.playerJumpBufferSec = 0;
    this.playerInput = { steer: 0, tuck: false, brake: false, jump: false };
  }

  public togglePlayerEquipment(): EquipmentType | null {
    if (!this.isPlayerRiding()) return null;
    const a = this.agents[this.playerAgentId];
    a.equipment = a.equipment === 'ski' ? 'snowboard' : 'ski';
    a.wedgeAngle = 0;
    a.boardSlideAngle = 0;
    return a.equipment;
  }

  /** Re-grooms every run cleanly into corduroy at the currently viewed hour, wearing naturally thereafter. */
  public groomAllNow(): MountainConditionsSnapshot {
    this.slopesGroomed = false;
    this.snowcat.active = false;
    this.snowField.setGroomingLocks(false);
    const snap = this.conditions.reGroomAtCurrentHour();
    this.applyWeatherSnapshot(snap, false);
    this.snowField.groomAllSlopes();
    this.snowField.maxDiurnalMogulPivotM = 0.08;
    this.pausedViewingSec = 0;
    this.snowField.recomputeStats();
    this.refreshTrailConditionScores();
    return snap;
  }

  /** Count active/queued riders grouped by the 8 user-facing skier/rider archetypes. */
  public getArchetypeCounts(): Record<SkierTypeCategory, number> {
    const counts: Record<SkierTypeCategory, number> = {
      beginner: 0,
      carver: 0,
      mogulist: 0,
      freestyler: 0,
      tucker: 0,
      school: 0,
      group: 0,
      patrol: 0,
    };
    for (let i = 0; i < this.agents.length; i++) {
      counts[getSkierCategory(this.agents[i].archetype)]++;
    }
    return counts;
  }

  /** Finds the next rider matching a skier/rider archetype category (preferring riders actively on snow). */
  public findNextSkierByCategory(category: SkierTypeCategory, afterId = -1): SkierAgent | null {
    const n = this.agents.length;
    if (n === 0) return null;
    const startIdx = afterId >= 0 ? (this.agents.findIndex((a) => a.id === afterId) + 1) % n : 0;
    let fallback: SkierAgent | null = null;
    for (let k = 0; k < n; k++) {
      const a = this.agents[(startIdx + k) % n];
      if (getSkierCategory(a.archetype) !== category) continue;
      if (a.state !== 'queued' && a.state !== 'riding_lift') {
        return a;
      }
      if (!fallback) fallback = a;
    }
    return fallback;
  }

  /** Instantly groom every slope across the mountain without running a live 3D snowcat pass. */
  public dispatchSnowcat(): void {
    this.snowcat.active = false;
    this.snowcat.y = this.getElevationAt(this.snowcat.x, this.snowcat.z);
    this.snowField.groomAllSlopes();
    this.refreshTrailConditionScores();
  }

  /**
   * Launches an optional watchable 3D snowcat grooming pass down the primary (or chosen) run,
   * carving fresh corduroy ribbons live via AlpinFlex tiller swaths with flashing amber beacon.
   */
  public dispatchWatchableSnowcat(trailIdx?: number): boolean {
    if (this.snowcat.active) return true;
    this.slopesGroomed = false;
    this.snowField.setGroomingLocks(false);
    if (this.sectorTerrain && this.sectorTerrain.compiledTrails.length > 0) {
      const tIdx =
        trailIdx !== undefined && trailIdx >= 0 && trailIdx < this.sectorTerrain.compiledTrails.length
          ? trailIdx
          : this.sectorTerrain.primaryGroomTrailIdx;
      this.snowcatTrailIdx = tIdx;
      this.snowcatProg = 0.04;
      const pt = this.sectorTerrain.samplePointAtProgress(tIdx, this.snowcatProg);
      this.snowcat.x = pt.x;
      this.snowcat.z = pt.z;
      this.snowcat.y = this.getElevationAt(pt.x, pt.z);
      this.snowcat.yaw = Math.atan2(pt.tangentX, pt.tangentZ);
    } else {
      this.snowcatTrailIdx = -1;
      this.snowcatProg = 0;
      this.snowcat.x = getEastTrailCenterX(-235);
      this.snowcat.z = -235;
      this.snowcat.y = this.getElevationAt(this.snowcat.x, this.snowcat.z);
      this.snowcat.yaw = 0;
    }
    this.snowcat.speed = 32.0;
    this.snowcat.leg = 'downhill';
    this.snowcat.passOffset = 0;
    this.snowcat.active = true;
    return true;
  }

  private stepSnowcat(dt: number): void {
    if (!this.snowcat.active) return;
    const cat = this.snowcat;
    if (this.sectorTerrain && this.snowcatTrailIdx >= 0 && this.snowcatTrailIdx < this.sectorTerrain.compiledTrails.length) {
      const ct = this.sectorTerrain.compiledTrails[this.snowcatTrailIdx];
      const totalWorldLen = Math.max(80, ct.totalLen);
      const dProg = (cat.speed * dt) / totalWorldLen;
      this.snowcatProg = Math.min(0.98, this.snowcatProg + dProg);
      const pt = this.sectorTerrain.samplePointAtProgress(this.snowcatTrailIdx, this.snowcatProg);
      cat.x = pt.x;
      cat.z = pt.z;
      cat.y = this.getElevationAt(cat.x, cat.z);
      cat.yaw = Math.atan2(pt.tangentX, pt.tangentZ);
      const swathW = clamp(pt.halfWidth * 2.15, 14, 34);
      this.snowField.applyGroomerSwath(cat.x, cat.z, cat.yaw, swathW);
      if (this.sprayQueue.length < 340 && Math.sin(this.simTime * 22) > 0.35) {
        const bx = cat.x - Math.sin(cat.yaw) * 3.1;
        const bz = cat.z - Math.cos(cat.yaw) * 3.1;
        this.emitSpray(bx, cat.y + 0.35, bz, -Math.sin(cat.yaw) * 1.4, 1.35, -Math.cos(cat.yaw) * 1.4, 0.52);
      }
      if (this.snowcatProg >= 0.96) {
        cat.active = false;
        this.snowField.recomputeStats();
        this.refreshTrailConditionScores();
      }
    } else {
      cat.z += cat.speed * dt;
      cat.x = getEastTrailCenterX(cat.z);
      cat.y = this.getElevationAt(cat.x, cat.z);
      cat.yaw = 0;
      this.snowField.applyGroomerSwath(cat.x, cat.z, cat.yaw, 18);
      if (cat.z >= 228) {
        cat.active = false;
        this.snowField.recomputeStats();
        this.refreshTrailConditionScores();
      }
    }
  }

  /** Recompute live sun/snow/crowd metrics and human-readable reason tags for every sector trail. */
  public refreshTrailConditionScores(): void {
    const sector = this.sectorTerrain;
    if (!sector) {
      this.trailConditionsCache = [];
      return;
    }
    const n = sector.compiledTrails.length;
    const counts = new Int32Array(n);
    let activeTotal = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.state !== 'queued' && a.state !== 'riding_lift' && a.assignedTrailIdx !== undefined) {
        const idx = a.assignedTrailIdx;
        if (idx >= 0 && idx < n) {
          counts[idx]++;
          activeTotal++;
        }
      }
    }

    const sampleFracs = [0.28, 0.52, 0.74];
    const nextCache: CachedTrailCondition[] = new Array(n);
    for (let t = 0; t < n; t++) {
      let minDepthCm = Infinity;
      let sunSum = 0;
      let powSum = 0;
      let cornSum = 0;
      let slushSum = 0;
      let iceSum = 0;
      let cordSum = 0;
      let mogSum = 0;
      let maxMogM = 0;
      let midSurface: PerceivedSurface = 'Corduroy';

      for (let s = 0; s < sampleFracs.length; s++) {
        const ct = sector.compiledTrails[t];
        const pt = sector.samplePointAtProgress(t, ct.coreStartP + sampleFracs[s] * (ct.coreEndP - ct.coreStartP));
        const w = this.conditions.sampleWeatherAtWorldInto(pt.x, pt.z, this.scratchWeather);
        const snow = this.snowField.sampleSnowInto(pt.x, pt.z, this.scratchSnow);
        minDepthCm = Math.min(minDepthCm, snow.localDepthCm);
        sunSum += w.sun;
        powSum += Math.max(w.powder, snow.powder);
        cornSum += w.wetness >= 0.08 && w.wetness <= 0.30 && snow.ice < 0.25 ? 1 : 0;
        slushSum += Math.max(snow.slush, clamp((w.wetness - 0.30) * 1.6, 0, 1));
        iceSum += snow.ice;
        cordSum += snow.corduroy;
        const absMog = Math.abs(snow.mogulHeight);
        mogSum += absMog;
        if (absMog > maxMogM) maxMogM = absMog;
        if (s === 1) midSurface = snow.surfaceLabel;
      }

      const avgSun = sunSum / 3;
      const avgPowder = powSum / 3;
      const avgCorn = cornSum / 3;
      const avgSlush = slushSum / 3;
      const avgIce = iceSum / 3;
      const avgCorduroy = cordSum / 3;
      const avgMogulM = mogSum / 3;
      const isGroomed = this.conditions.isTrailGroomed(t);
      const lockedSmooth = this.conditions.isTrailLockedSmooth(t);
      maxMogM = lockedSmooth ? 0 : Math.max(maxMogM, this.snowField.getTrailPeakMogulM(t));
      if (maxMogM >= 0.14 && !lockedSmooth) midSurface = 'Moguls';

      let reasonTag = 'Packed Snow';
      if (avgIce >= 0.28) reasonTag = 'Icy / Scraped';
      else if (avgPowder >= 0.38) reasonTag = 'Powder Stash';
      else if (maxMogM >= 0.16 && !lockedSmooth) reasonTag = 'Deep Moguls';
      else if (avgSlush >= 0.35) reasonTag = 'Soft Slush';
      else if (avgCorn >= 0.35) reasonTag = avgSun >= 0.28 ? 'Sunlit Corn' : 'Soft Corn';
      else if (avgCorduroy >= 0.65 && avgSun >= 0.32) reasonTag = 'Sunny Groomer';
      else if (avgCorduroy >= 0.55) reasonTag = 'Crisp Corduroy';
      else if (avgPowder >= 0.18) reasonTag = 'Fresh Refill';
      else if (avgMogulM >= 0.08) reasonTag = 'Chalk & Bumps';

      const riderCount = counts[t];
      const riderShare = activeTotal > 0 ? riderCount / activeTotal : 1 / Math.max(1, n);
      nextCache[t] = {
        minDepthCm,
        avgSun,
        avgPowder,
        avgCorn,
        avgSlush,
        avgIce,
        avgCorduroy,
        avgMogulM,
        maxMogulM: maxMogM,
        midSurface,
        isGroomed,
        riderCount,
        riderShare,
        reasonTag,
      };
    }
    this.trailConditionsCache = nextCache;
  }

  /** Picks the sector's signature starter run: primary descent on verified loops/courses, otherwise the longest approachable groomed run. */
  public getStarterTrailIndex(): number {
    const sector = this.sectorTerrain;
    if (!sector || sector.trailSummaries.length === 0) return -1;
    if (sector.spec.courseRide || sector.spec.returnToLift) return 0;
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (const trail of sector.trailSummaries) {
      const groomed = this.conditions.isTrailGroomed(trail.trailIdx);
      const approachable = trail.difficulty === 'easy' || trail.difficulty === 'intermediate';
      const score = (groomed ? 2000 : 0) + (approachable ? 1000 : 0) + trail.lengthM;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = trail.trailIdx;
      }
    }
    return bestIdx;
  }

  /** Returns the single best sector trail right now for the chosen rider persona. */
  public getBestTrailForProfile(
    profile: RiderProfile,
  ): { trailIdx: number; name: string; reason: string } | null {
    const sector = this.sectorTerrain;
    if (!sector || sector.compiledTrails.length === 0) return null;
    if (this.trailConditionsCache.length !== sector.compiledTrails.length) {
      this.refreshTrailConditionScores();
    }
    const archMap: Record<RiderProfile, SkierArchetype> = {
      family_beginner: 'beginner',
      frontside_carver: 'carver',
      powder_freeride: 'tucker',
      mogul_expert: 'mogulist',
    };
    const arch = archMap[profile];
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let t = 0; t < sector.compiledTrails.length; t++) {
      let sc = this.scoreTrailForArchetype(arch, t);
      const cond = this.trailConditionsCache[t];
      const diff = sector.compiledTrails[t].spec.difficulty;
      sc += profileTrailPreference(profile, diff, cond.isGroomed, cond.avgCorduroy, cond.avgIce,
        cond.avgPowder, cond.avgSlush, cond.maxMogulM);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = t;
      }
    }
    const ct = sector.compiledTrails[bestIdx];
    const cond = this.trailConditionsCache[bestIdx];
    return {
      trailIdx: bestIdx,
      name: ct.spec.name,
      reason: cond?.reasonTag ?? 'Prime Pick',
    };
  }

  /** Evaluate archetype preference score for a specific sector trail given live snow, sun, shelter, fatigue & crowd load. */
  public scoreTrailForArchetype(archetype: SkierArchetype, trailIdx: number, agent?: SkierAgent): number {
    const sector = this.sectorTerrain;
    if (!sector || trailIdx < 0 || trailIdx >= sector.compiledTrails.length) return 0;
    if (this.trailConditionsCache.length !== sector.compiledTrails.length) {
      this.refreshTrailConditionScores();
    }
    const cond = this.trailConditionsCache[trailIdx];
    const ct = sector.compiledTrails[trailIdx];
    const diff = ct.spec.difficulty;
    const n = Math.max(1, sector.compiledTrails.length);
    let score = -1.3 * Math.max(0, cond.riderShare - 1.15 / n);

    if (archetype === 'beginner' || archetype === 'snake_leader' || archetype === 'snake_kid') {
      const diffFit = diff === 'easy' ? 2.6 : diff === 'intermediate' ? 1.1 : diff === 'advanced' ? -2.6 : -4.8;
      score +=
        diffFit +
        1.6 * cond.avgCorduroy +
        (cond.isGroomed ? 1.1 : -0.6) -
        4.2 * cond.avgIce -
        4.8 * cond.avgMogulM -
        1.2 * cond.avgSlush;
    } else if (archetype === 'mogulist') {
      const diffFit = diff === 'expert' ? 2.8 : diff === 'advanced' ? 2.4 : diff === 'intermediate' ? 0.3 : -2.4;
      score +=
        diffFit +
        3.6 * cond.avgMogulM +
        1.6 * cond.avgPowder +
        0.7 * cond.avgCorn -
        1.9 * cond.avgIce -
        1.4 * cond.avgSlush;
    } else if (archetype === 'freestyler') {
      const diffFit = diff === 'intermediate' ? 2.0 : diff === 'advanced' ? 1.6 : diff === 'expert' ? 0.7 : 0.2;
      score +=
        diffFit +
        1.9 * cond.avgPowder +
        1.6 * cond.avgCorn +
        1.2 * cond.avgSun +
        1.1 * Math.min(0.24, cond.avgMogulM) -
        2.0 * cond.avgIce -
        1.5 * cond.avgSlush;
    } else if (archetype === 'patrol') {
      const hazardNeed = Math.min(1.8, cond.avgIce * 1.4 + cond.avgMogulM * 1.1 + cond.riderShare * 2.4);
      const diffFit = diff === 'intermediate' ? 1.1 : diff === 'advanced' ? 1.0 : diff === 'easy' ? 0.9 : 0.7;
      score += diffFit + hazardNeed + 0.6 * cond.avgCorduroy;
    } else if (archetype === 'tucker') {
      const diffFit = diff === 'expert' ? 3.0 : diff === 'advanced' ? 2.2 : diff === 'intermediate' ? 0.7 : -0.9;
      const powWeight = 0.4 + 1.2 * this.factors.powderAffinity;
      score +=
        diffFit +
        3.2 * powWeight * cond.avgPowder +
        (!cond.isGroomed ? 1.4 : -0.3) +
        0.8 * cond.avgCorduroy -
        1.6 * cond.avgIce -
        2.2 * cond.avgSlush +
        Math.min(0.6, cond.avgMogulM * 1.8);
    } else {
      // Carvers & Friend Groups chase sunlit corn & crisp groomers
      const diffFit = diff === 'intermediate' ? 1.8 : diff === 'advanced' ? 0.9 : diff === 'easy' ? 0.5 : -0.6;
      const carverPowBonus = 1.4 * Math.max(0, this.factors.powderAffinity - 0.5) * cond.avgPowder;
      score +=
        diffFit +
        2.4 * cond.avgCorn +
        1.1 * cond.avgSun +
        1.9 * cond.avgCorduroy +
        carverPowBonus +
        (cond.isGroomed ? 0.6 : 0) -
        2.8 * cond.avgIce -
        1.8 * cond.avgSlush -
        1.2 * Math.max(0, cond.avgMogulM - 0.14);
    }

    // Seek tree-lined shelter & definition during flat light, high alpine wind, or upper wind holds
    const ptNow = this.conditions.snapshot.currentPoint;
    if (ptNow.visibilityContrast < 0.45 || ptNow.summitWindKmh > 38) {
      const stormNeed =
        clamp((0.45 - ptNow.visibilityContrast) * 2.2, 0, 0.65) +
        clamp((ptNow.summitWindKmh - 38) / 28, 0, 0.65);
      score += stormNeed * (ct.treeShelter ?? 0.25) * (archetype === 'tucker' ? 0.9 : 1.75);
    }
    if (this.lift.onWindHold) {
      score += 2.4 * (ct.treeShelter ?? 0.3) - (diff === 'expert' ? 1.2 : 0);
    }

    // Fatigued riders bail out onto easier groomed runs; snowboarders avoid flat wet sticky aprons
    if (agent) {
      if (agent.fatigue > 0.62) {
        const tiredFactor = clamp((agent.fatigue - 0.62) / 0.38, 0, 1);
        const bailSlopePen = Math.max(0, (ct.avgSlopeDeg ?? 14) - 12.5) * 0.24;
        const groomRecoveryBonus =
          cond.isGroomed && (diff === 'easy' || diff === 'intermediate') ? 1.5 : cond.isGroomed ? 0.35 : -0.6;
        score += tiredFactor * (groomRecoveryBonus - bailSlopePen - cond.avgMogulM * 4.5);
      }
      if (agent.equipment === 'snowboard') {
        const trailSlope = ct.avgSlopeDeg ?? 14;
        if (trailSlope < 11 && cond.avgSlush > 0.15) {
          score -= (11 - trailSlope) * cond.avgSlush * 0.95;
        }
      }
    }

    return score;
  }

  /** Softmax-weighted trail choice responding dynamically to snow, sun aspect, shelter, fatigue, and crowd load. */
  public pickSmartTrail(archetype: SkierArchetype, uRand: number, agent?: SkierAgent, allowed?: readonly number[]): number {
    const sector = this.sectorTerrain;
    if (!sector) return 0;
    const n = allowed?.length ?? sector.compiledTrails.length;
    if (n < 2) return allowed?.[0] ?? 0;
    if (this.trailScoreScratch.length < n) {
      this.trailScoreScratch = new Float64Array(n);
      this.trailWeightScratch = new Float64Array(n);
    }
    const scores = this.trailScoreScratch;
    const weights = this.trailWeightScratch;
    let maxScore = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = this.scoreTrailForArchetype(archetype, allowed?.[i] ?? i, agent);
      scores[i] = s;
      if (s > maxScore) maxScore = s;
    }
    let wSum = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.exp(clamp((scores[i] - maxScore) * 1.15, -12, 0));
      weights[i] = w;
      wSum += w;
    }
    let target = clamp(uRand, 0, 0.999999) * wSum;
    for (let i = 0; i < n; i++) {
      target -= weights[i];
      if (target <= 0) return allowed?.[i] ?? i;
    }
    return allowed?.[n - 1] ?? n - 1;
  }

  private pickEquipment(u: number): EquipmentType {
    if (this.equipmentMode === 'ski_only') return 'ski';
    if (this.equipmentMode === 'snowboard_only') return 'snowboard';
    return u < 0.62 ? 'ski' : 'snowboard';
  }

  public setEquipmentMode(mode: EquipmentMode, syncForecast = false): MountainConditionsSnapshot {
    this.equipmentMode = mode;
    this.conditions.equipmentMode = mode;
    const snakeEquip = new Map<number, EquipmentType>();
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.archetype === 'snake_leader' && !snakeEquip.has(a.groupId)) {
        const u = ((a.groupId * 2654435761) >>> 0) / 4294967296;
        snakeEquip.set(a.groupId, this.pickEquipment(u));
      }
    }
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.archetype === 'snake_leader' || a.archetype === 'snake_kid') {
        a.equipment = snakeEquip.get(a.groupId) ?? this.pickEquipment(((a.id * 2654435761) >>> 0) / 4294967296);
      } else {
        const u = ((a.id * 2654435761) >>> 0) / 4294967296;
        a.equipment = this.pickEquipment(u);
      }
      if (a.equipment === 'snowboard') {
        a.wedgeAngle = 0;
      } else {
        a.boardSlideAngle = 0;
      }
    }
    if (this.openingCrowd) {
      for (const rider of this.openingCrowd.agents) rider.equipment = this.agents[rider.id].equipment;
      this.hourlyCrowds.clear();
      this.viewedCrowds.clear();
    }
    if (syncForecast) {
      return this.applyWeatherSnapshot(this.conditions.setEquipmentMode(mode));
    }
    return this.conditions.snapshot;
  }

  private sampleLateralLaneBias(arch: SkierArchetype): number {
    if (this.targetSkierCount < 10) {
      return 0;
    }
    if (arch === 'patrol') {
      return (this.rng() < 0.5 ? -1 : 1) * (0.42 + this.rng() * 0.34);
    }
    if (arch === 'snake_leader' || arch === 'snake_kid') {
      return (this.rng() < 0.5 ? -1 : 1) * (0.22 + this.rng() * 0.28);
    }
    if ((arch === 'freestyler' || arch === 'mogulist' || arch === 'tucker') && this.rng() < 0.55) {
      return (this.rng() < 0.5 ? -1 : 1) * (0.42 + this.rng() * 0.42);
    }
    return (this.rng() - 0.5) * 1.76;
  }

  private chooseTargetLiftForAgent(agent: SkierAgent): ChairliftSystem {
    const allLifts = this.getAllLifts();
    const supported = (lift: ChairliftSystem) => !this.sectorTerrain ||
      (this.sectorTerrain.liftExits[lift.liftIndex]?.length ?? 0) > 0;
    const openSecondary = this.secondaryLifts.filter(lift => !lift.onWindHold && supported(lift));
    if (this.lift.onWindHold || !supported(this.lift)) {
      if (openSecondary.length > 0) {
        const sheltered = openSecondary.filter((l) => l.tier === 'lower_sheltered');
        const pool = sheltered.length > 0 ? sheltered : openSecondary;
        let best = pool[0];
        let bestQ = best.getQueueCounts().total;
        for (let i = 1; i < pool.length; i++) {
          const qLen = pool[i].getQueueCounts().total;
          if (qLen < bestQ) {
            best = pool[i];
            bestQ = qLen;
          }
        }
        return best;
      }
      return this.lift;
    }
    if (openSecondary.length > 0) {
      const h = ((agent.id * 2654435761) >>> 0) % 100;
      if (h < 22 || ((agent.archetype === 'beginner' || agent.archetype === 'snake_leader' || agent.archetype === 'snake_kid') && h < 34)) {
        return openSecondary[h % openSecondary.length];
      }
    }
    if (allLifts.length > 1 && this.lift.onWindHold) {
      return allLifts.find((l) => !l.onWindHold) ?? this.lift;
    }
    return this.lift;
  }

  public spawnPopulation(count: number, mix: SkillMixPreset): void {
    this.targetSkierCount = clamp(Math.round(count), 1, MAX_SKIERS);
    this.skillMix = mix;
    this.agents.length = 0;
    for (const l of this.getAllLifts()) {
      l.clearAllRidersAndQueues();
    }
    this.nearMissTimestamps.length = 0;
    this.wipeoutTimestamps.length = 0;
    this.wipeoutTotalCount = 0;
    this.speedCheckBlend.fill(0);
    this.stopPlayerRide();
    this.resetPhysicsAccumulator();
    this.randomState = 9137 + this.targetSkierCount * 17;

    const courseSector = this.sectorTerrain;
    if (this.isIsolatedCourseRide() && courseSector) {
      const scale = courseSector.spec.worldUnitsPerMeter;
      for (let id = 0; id < this.targetSkierCount; id++) {
        const lane = this.targetSkierCount === 1 ? 0 : ((id % 4) - 1.5) / 2;
        const progress = Math.min(0.35, Math.floor(id / 4) * 5 * scale / courseSector.compiledTrails[0].totalLen);
        const pt = courseSector.samplePointAtProgress(0, progress);
        const offset = lane * Math.min(pt.halfWidth * 0.6, 6 * scale);
        this.agents.push(this.createAgent(id, 'carver', pt.z + pt.rightZ * offset, pt.x + pt.rightX * offset,
          'west', 0, -1, lane, undefined, 0, Math.atan2(pt.tangentX, pt.tangentZ)));
      }
      this.selectedSkierId = 0;
      this.clearCrowdHistory();
      return;
    }

    if (this.sectorTerrain?.spec.mappedTransfer) {
      for (let id = 0; id < this.targetSkierCount; id++) {
        const lane = this.targetSkierCount === 1 ? 0 : (id % 6 - 2.5) / 3.5;
        const agent = this.createAgent(id, 'carver', this.lift.queueFrontZ, this.lift.queueFrontX, 'west',
          0, -1, lane, undefined, 0);
        this.agents.push(agent);
        this.lift.enqueueAgent(agent, this.agents, this.simTime);
      }
      this.selectedSkierId = 0;
      this.clearCrowdHistory();
      return;
    }

    let weights: {
      beginner: number;
      carver: number;
      mogulist: number;
      freestyler: number;
      tucker: number;
      snake: number;
      group: number;
    };
    if (mix === 'beginner_holiday') {
      weights = { beginner: 0.34, carver: 0.24, mogulist: 0.05, freestyler: 0.10, tucker: 0.05, snake: 0.12, group: 0.10 };
    } else if (mix === 'expert_day') {
      weights = { beginner: 0.07, carver: 0.26, mogulist: 0.14, freestyler: 0.20, tucker: 0.19, snake: 0.04, group: 0.10 };
    } else {
      weights = { beginner: 0.15, carver: 0.28, mogulist: 0.09, freestyler: 0.15, tucker: 0.13, snake: 0.10, group: 0.10 };
    }

    let idCounter = 0;
    let nextGroupId = 100;

    const sector = this.sectorTerrain;
    let spawnTrails: number[] | undefined;
    let spawnMaxProg: Float64Array | undefined;
    if (sector) {
      this.refreshTrailConditionScores();
      if (!this.isIsolatedCourseRide() && !sector.spec.mappedTransfer) {
        const routes = sector.routesToOpenLifts(this.crowdOpenLiftMask());
        const latest = routes[routes.length - 1];
        if (latest) {
          const reachable: number[] = [];
          for (let i = 0; i < latest.length; i++) {
            if (latest[i] > 0.08) reachable.push(i);
          }
          if (reachable.length > 0) {
            spawnTrails = reachable;
            spawnMaxProg = latest;
          }
        }
      }
    }
    const clampSpawnProg = (trailIdx: number, rawProg: number, margin = 0.08): number => {
      const maxP = spawnMaxProg ? spawnMaxProg[trailIdx] : 1;
      if (!(maxP > 0)) return rawProg;
      return Math.min(rawProg, Math.max(0.02, Math.min(maxP - margin, maxP * 0.85)));
    };
    const safeSpawnPos = (trailIdx: number, x: number, z: number, fallbackX: number, fallbackZ: number) => {
      const maxP = spawnMaxProg ? spawnMaxProg[trailIdx] : 1;
      if (sector && maxP > 0 && maxP < 0.999) {
        const projected = sector.sampleTrailGuidanceInto(trailIdx, x, z, 0, this.scratchGuidance);
        if (projected.progress01 >= maxP - 0.015) return { x: fallbackX, z: fallbackZ };
      }
      return { x, z };
    };

    // 0. Spawn Active Mountain Ski Patrol sweepers spread across outer & mid lanes from Summit to Base
    const patrolCount = this.targetSkierCount >= 20 ? clamp(Math.round(this.targetSkierCount / 75), 2, 6) : 0;
    for (let p = 0; p < patrolCount && idCounter < this.targetSkierCount; p++) {
      const patrolBias = (p % 2 === 0 ? -1 : 1) * (0.42 + this.rng() * 0.30);
      const trailChoice: 'west' | 'east' = p % 2 === 0 ? 'west' : 'east';
      let tIdx: number | undefined;
      let zSpawn = -220 + (p / Math.max(1, patrolCount)) * 340;
      let spawnX = trailChoice === 'west' ? getWestTrailCenterX(zSpawn) : getEastTrailCenterX(zSpawn);
      let yawInit = 0;
      if (sector) {
        tIdx = spawnTrails ? spawnTrails[p % spawnTrails.length] : p % Math.max(1, sector.compiledTrails.length);
        const prog = clampSpawnProg(tIdx, 0.14 + (p / Math.max(1, patrolCount)) * 0.66);
        const pt = sector.samplePointAtProgress(tIdx, prog);
        const pos = safeSpawnPos(
          tIdx,
          pt.x + pt.rightX * (patrolBias * pt.halfWidth * 0.72),
          pt.z + pt.rightZ * (patrolBias * pt.halfWidth * 0.72),
          pt.x,
          pt.z,
        );
        spawnX = pos.x;
        zSpawn = pos.z;
        yawInit = Math.atan2(pt.tangentX, pt.tangentZ);
      } else {
        const trail = getTrailInfo(spawnX, zSpawn);
        spawnX += patrolBias * trail.corridorHalfWidth * 0.72;
      }
      this.agents.push(
        this.createAgent(
          idCounter++,
          'patrol',
          zSpawn,
          spawnX,
          trailChoice,
          0,
          -1,
          patrolBias,
          'ski',
          tIdx,
          yawInit,
        ),
      );
    }

    // 1. Spawn Instructor Snake Chains (1 instructor + 5 kids per squad, offset from dead center)
    const desiredSnakePeople = Math.round(this.targetSkierCount * weights.snake);
    const numSquads = this.targetSkierCount >= 20 ? Math.max(1, Math.floor(desiredSnakePeople / 6)) : 0;
    for (let s = 0; s < numSquads && idCounter + 6 <= this.targetSkierCount; s++) {
      const trailChoice: 'west' | 'east' = s % 2 === 0 ? 'east' : 'west';
      const laneBias = (s % 2 === 0 ? 1 : -1) * (0.22 + this.rng() * 0.28);
      const leaderId = idCounter;
      const groupId = nextGroupId++;
      const squadEquipment = this.pickEquipment(this.rng());
      let tIdx: number | undefined;
      let zLeader = -245 + (s / Math.max(1, numSquads)) * 310;
      let baseCx = trailChoice === 'west' ? getWestTrailCenterX(zLeader) : getEastTrailCenterX(zLeader);
      let leadTx = 0;
      let leadTz = 1;

      if (sector) {
        tIdx = this.pickSmartTrail('snake_leader', this.rng(), undefined, spawnTrails);
        const prog = clampSpawnProg(tIdx, 0.14 + (s / Math.max(1, numSquads)) * 0.56, 0.12);
        const pt = sector.samplePointAtProgress(tIdx, prog);
        const pos = safeSpawnPos(
          tIdx,
          pt.x + pt.rightX * (laneBias * pt.halfWidth * 0.72),
          pt.z + pt.rightZ * (laneBias * pt.halfWidth * 0.72),
          pt.x,
          pt.z,
        );
        baseCx = pos.x;
        zLeader = pos.z;
        leadTx = pt.tangentX;
        leadTz = pt.tangentZ;
      } else {
        const trail = getTrailInfo(baseCx, zLeader);
        baseCx += laneBias * trail.corridorHalfWidth * 0.68;
      }

      const leader = this.createAgent(
        idCounter++,
        'snake_leader',
        zLeader,
        baseCx,
        trailChoice,
        groupId,
        -1,
        laneBias,
        squadEquipment,
        tIdx,
        Math.atan2(leadTx, leadTz),
      );
      this.agents.push(leader);

      for (let k = 1; k <= 5; k++) {
        const rawKidX = sector ? baseCx - leadTx * (k * 2.2) : baseCx - k * 0.3;
        const rawKidZ = sector ? zLeader - leadTz * (k * 2.2) : zLeader - k * 2.2;
        const kidPos = tIdx !== undefined ? safeSpawnPos(tIdx, rawKidX, rawKidZ, baseCx, zLeader) : { x: rawKidX, z: rawKidZ };
        const kid = this.createAgent(
          idCounter++,
          'snake_kid',
          kidPos.z,
          kidPos.x,
          trailChoice,
          groupId,
          leaderId,
          laneBias,
          squadEquipment,
          tIdx,
          Math.atan2(leadTx, leadTz),
        );
        this.agents.push(kid);
      }
    }

    // 2. Spawn Bonded Friend Groups (size 2..4) spread across left/mid/right corridors
    const desiredGroupPeople = this.targetSkierCount >= 20 ? Math.round(this.targetSkierCount * weights.group) : 0;
    let spawnedGroupPeople = 0;
    while (spawnedGroupPeople < desiredGroupPeople && idCounter + 2 <= this.targetSkierCount) {
      const gSize = Math.min(2 + Math.floor(this.rng() * 3), this.targetSkierCount - idCounter);
      const trailChoice: 'west' | 'east' = this.rng() < 0.5 ? 'west' : 'east';
      const groupId = nextGroupId++;
      const leaderId = idCounter;
      const color = JACKET_PALETTE[Math.floor(this.rng() * JACKET_PALETTE.length)];
      const groupLane = (this.rng() - 0.5) * 1.40;
      let tIdx: number | undefined;
      let zGroup = -255 + this.rng() * 445;
      let cx = trailChoice === 'west' ? getWestTrailCenterX(zGroup) : getEastTrailCenterX(zGroup);
      let gTx = 0;
      let gTz = 1;
      let gRx = 1;
      let gRz = 0;
      let gHalfW = 22;
      if (sector) {
        tIdx = this.pickSmartTrail('group_member', this.rng(), undefined, spawnTrails);
        const prog = clampSpawnProg(tIdx, 0.08 + this.rng() * 0.72, 0.10);
        const pt = sector.samplePointAtProgress(tIdx, prog);
        const pos = safeSpawnPos(
          tIdx,
          pt.x + pt.rightX * (groupLane * pt.halfWidth * 0.70),
          pt.z + pt.rightZ * (groupLane * pt.halfWidth * 0.70),
          pt.x,
          pt.z,
        );
        cx = pos.x;
        zGroup = pos.z;
        gTx = pt.tangentX;
        gTz = pt.tangentZ;
        gRx = pt.rightX;
        gRz = pt.rightZ;
        gHalfW = pt.halfWidth;
      } else {
        const trail = getTrailInfo(cx, zGroup);
        gHalfW = trail.corridorHalfWidth;
        cx += groupLane * gHalfW * 0.70;
      }
      for (let m = 0; m < gSize; m++) {
        const offsetM = (m - (gSize - 1) * 0.5) * 2.2;
        const memberLane = clamp(groupLane + (m - (gSize - 1) * 0.5) * 0.14, -0.82, 0.82);
        const rawMx = sector ? cx - gTx * (m * 2.6) + gRx * offsetM : cx + offsetM;
        const rawMz = sector ? zGroup - gTz * (m * 2.6) + gRz * offsetM : zGroup - m * 2.8;
        const mPos = tIdx !== undefined ? safeSpawnPos(tIdx, rawMx, rawMz, cx, zGroup) : { x: rawMx, z: rawMz };
        const member = this.createAgent(
          idCounter++,
          'group_member',
          mPos.z,
          mPos.x,
          trailChoice,
          groupId,
          m === 0 ? -1 : leaderId,
          memberLane,
          undefined,
          tIdx,
          Math.atan2(gTx, gTz),
        );
        if (m === 0) member.jacketColor = color;
        this.agents.push(member);
        spawnedGroupPeople++;
      }
    }

    // 3. Fill remaining slots with Solo Beginners, Carvers, Mogul Zippers, Freestylers, and Speed Tuckers
    const soloTotal = weights.beginner + weights.carver + weights.mogulist + weights.freestyler + weights.tucker;
    const bThresh = weights.beginner / soloTotal;
    const cThresh = (weights.beginner + weights.carver) / soloTotal;
    const mThresh = (weights.beginner + weights.carver + weights.mogulist) / soloTotal;
    const fThresh = (weights.beginner + weights.carver + weights.mogulist + weights.freestyler) / soloTotal;

    while (idCounter < this.targetSkierCount) {
      const u = this.rng();
      const arch: SkierArchetype =
        u < bThresh
          ? 'beginner'
          : u < cThresh
            ? 'carver'
            : u < mThresh
              ? 'mogulist'
              : u < fThresh
                ? 'freestyler'
                : 'tucker';
      const trailChoice: 'west' | 'east' =
        this.targetSkierCount < 10
          ? idCounter % 2 === 0
            ? 'west'
            : 'east'
          : arch === 'beginner'
            ? (this.rng() < 0.72 ? 'east' : 'west')
            : (this.rng() < 0.5 ? 'west' : 'east');
      const laneBias = this.sampleLateralLaneBias(arch);
      let tIdx: number | undefined;
      let zSpawn = -265 + this.rng() * 490;
      let spawnX = trailChoice === 'west' ? getWestTrailCenterX(zSpawn) : getEastTrailCenterX(zSpawn);
      let yawInit = 0;

      if (sector) {
        tIdx = this.pickSmartTrail(arch, this.rng(), undefined, spawnTrails);
        const prog = clampSpawnProg(tIdx, 0.06 + this.rng() * 0.80, 0.08);
        const pt = sector.samplePointAtProgress(tIdx, prog);
        const lat = laneBias * pt.halfWidth * 0.78;
        const pos = safeSpawnPos(tIdx, pt.x + pt.rightX * lat, pt.z + pt.rightZ * lat, pt.x, pt.z);
        spawnX = pos.x;
        zSpawn = pos.z;
        yawInit = Math.atan2(pt.tangentX, pt.tangentZ);
      } else {
        const trail = getTrailInfo(spawnX, zSpawn);
        spawnX += laneBias * trail.corridorHalfWidth * 0.78;
      }

      const eqOverride: EquipmentType | undefined =
        this.equipmentMode === 'both'
          ? arch === 'mogulist'
            ? this.rng() < 0.90
              ? 'ski'
              : 'snowboard'
            : arch === 'freestyler'
              ? this.rng() < 0.58
                ? 'snowboard'
                : 'ski'
              : undefined
          : undefined;

      const agent = this.createAgent(
        idCounter++,
        arch,
        zSpawn,
        spawnX,
        trailChoice,
        0,
        -1,
        laneBias,
        eqOverride,
        tIdx,
        yawInit,
      );
      this.agents.push(agent);
    }

    const allLifts = this.getAllLifts();
    const crowdMask = this.crowdOpenLiftMask();
    const openLifts = allLifts.filter(lift => !lift.onWindHold && ((crowdMask & (1 << lift.liftIndex)) !== 0) && (!this.sectorTerrain ||
      (this.sectorTerrain.liftExits[lift.liftIndex]?.length ?? 0) > 0));
    const loopLifts = spawnTrails
      ? openLifts.filter(lift =>
          (this.sectorTerrain!.liftExits[lift.liftIndex] ?? []).some(e => spawnTrails!.includes(e.trailIdx)))
      : openLifts;
    const seedLifts = loopLifts.length > 0 ? loopLifts : openLifts;

    // Seed ascending chairs of open lifts in steady-state distribution so riders unload
    // continuously from the start instead of draining the slopes while waiting for the first chair.
    if (this.targetSkierCount >= 20 && seedLifts.length > 0) {
      const groupShare = weights.snake + weights.group;
      const effOcc = this.lift.singlesLineOpen ? 5.55 : Math.max(3.4, 4.25 - 0.55 * groupShare);
      const liftPlans = seedLifts
        .map((lift) => {
          // Only seed chairs strictly between boarding (0.03) and summit unload (0.47)
          // so every seeded chair is guaranteed to cross UNLOAD_PHASE cleanly.
          const ascChairs = lift.chairs
            .filter((c) => c.ascending && c.s > 0.035 && c.s < 0.455)
            .sort((a, b) => b.s - a.s);
          const liftThroughput = (effOcc * lift.seatsPerChair / 6) / Math.max(0.25, lift.getChairIntervalSec());
          const steadyInTransit = Math.round(liftThroughput * lift.getPassengerRideSec());
          const seatsCap = ascChairs.reduce(
            (sum, c) => sum + Math.max(1, Math.min(c.riders.length, Math.round((effOcc * c.riders.length) / 6))),
            0,
          );
          return { lift, ascChairs, target: Math.min(steadyInTransit, seatsCap), cursor: 0, seeded: 0 };
        })
        .filter((p) => p.ascChairs.length > 0 && p.target > 0);

      const totalDesiredLift = liftPlans.reduce((s, p) => s + p.target, 0);
      const maxLiftRiders = sector
        ? Math.min(totalDesiredLift, Math.floor(this.targetSkierCount * 0.34))
        : Math.min(totalDesiredLift, 42);
      const lowerCutZ = this.lift.baseZ - 128;
      if (maxLiftRiders > 0 && totalDesiredLift > 0) {
        for (const p of liftPlans) {
          p.target = Math.max(1, Math.round((p.target / totalDesiredLift) * maxLiftRiders));
        }
        let totalSeeded = 0;
        let planIdx = 0;
        // Seat a share of friend groups together onto ascending chairs first (realistic group chairloading
        // that also preserves the natural solo-to-group mix skiing across full trail width).
        if (sector) {
          const groups = new Map<number, SkierAgent[]>();
          for (const a of this.agents) {
            if (a.state === 'skiing' && a.archetype === 'group_member' && a.groupId > 0) {
              let list = groups.get(a.groupId);
              if (!list) {
                list = [];
                groups.set(a.groupId, list);
              }
              list.push(a);
            }
          }
          const maxGroupSeed = Math.floor(maxLiftRiders * 0.35);
          for (const members of groups.values()) {
            if (totalSeeded >= maxGroupSeed || totalSeeded + members.length > maxLiftRiders) break;
            let seatedGroup = false;
            for (let tries = 0; tries < liftPlans.length && !seatedGroup; tries++) {
              const p = liftPlans[(planIdx + tries) % liftPlans.length];
              if (p.seeded + members.length > p.target) continue;
              for (let cTry = 0; cTry < p.ascChairs.length; cTry++) {
                const chair = p.ascChairs[(p.cursor + cTry) % p.ascChairs.length];
                const freeSlots: number[] = [];
                for (let s = 0; s < chair.riders.length; s++) {
                  if (chair.riders[s] === -1) freeSlots.push(s);
                }
                if (freeSlots.length >= members.length) {
                  for (let m = 0; m < members.length; m++) {
                    const member = members[m];
                    const slot = freeSlots[m];
                    chair.riders[slot] = member.id;
                    member.state = 'riding_lift';
                    member.assignedChairIdx = chair.index;
                    member.assignedLiftIdx = p.lift.liftIndex;
                    member.seatSlot = slot;
                  }
                  p.cursor = (p.cursor + cTry + 1) % p.ascChairs.length;
                  p.seeded += members.length;
                  totalSeeded += members.length;
                  planIdx = (planIdx + tries + 1) % liftPlans.length;
                  seatedGroup = true;
                  break;
                }
              }
            }
          }
        }
        // Pick lower-slope solo riders next (from the tail of agents) so upper-slope riders stay active.
        const candidates: SkierAgent[] = [];
        for (let i = this.agents.length - 1; i >= 0; i--) {
          const a = this.agents[i];
          if (a.state === 'skiing' && a.groupId === 0 && a.archetype !== 'patrol' && a.z > lowerCutZ) {
            candidates.push(a);
          }
        }
        if (sector && candidates.length < maxLiftRiders) {
          for (let i = this.agents.length - 1; i >= 0; i--) {
            const a = this.agents[i];
            if (a.state === 'skiing' && a.groupId === 0 && a.archetype !== 'patrol' && a.z <= lowerCutZ) {
              candidates.push(a);
            }
          }
        }
        for (const a of candidates) {
          if (totalSeeded >= maxLiftRiders) break;
          let seated = false;
          for (let tries = 0; tries < liftPlans.length && !seated; tries++) {
            const p = liftPlans[(planIdx + tries) % liftPlans.length];
            if (p.seeded >= p.target) continue;
            for (let cTry = 0; cTry < p.ascChairs.length; cTry++) {
              const chair = p.ascChairs[(p.cursor + cTry) % p.ascChairs.length];
              const slot = chair.riders.indexOf(-1);
              if (slot >= 0) {
                chair.riders[slot] = a.id;
                a.state = 'riding_lift';
                a.assignedChairIdx = chair.index;
                a.assignedLiftIdx = p.lift.liftIndex;
                a.seatSlot = slot;
                p.cursor = (p.cursor + cTry + 1) % p.ascChairs.length;
                p.seeded++;
                totalSeeded++;
                planIdx = (planIdx + tries + 1) % liftPlans.length;
                seated = true;
                break;
              }
            }
          }
          if (!seated) break;
        }
      }
    }

    // Seed steady-state base corral queue proportional to demand vs open lift throughput
    if (this.targetSkierCount >= 40 && seedLifts.length > 0) {
      const groupShare = weights.snake + weights.group;
      const effOcc = this.lift.singlesLineOpen ? 5.55 : Math.max(3.4, 4.25 - 0.55 * groupShare);
      // Riders already in transit depend on each lift's own capacity and ride
      // duration. The short lower pod has its own cycle even on a long express lift.
      let inMotionCap = 0;
      let throughput = 0;
      for (const lift of seedLifts) {
        const liftThroughput = (effOcc * lift.seatsPerChair / 6) / Math.max(0.25, lift.getChairIntervalSec());
        throughput += liftThroughput;
        inMotionCap += liftThroughput * (lift.getPassengerRideSec() + 68);
      }
      const loadRatio = this.targetSkierCount / Math.max(30, inMotionCap);
      const excessDemand = Math.max(0, this.targetSkierCount - inMotionCap * 0.76);
      const targetCorralCount = Math.min(
        Math.floor(this.targetSkierCount * 0.12),
        Math.max(2, Math.round(loadRatio * 5 + excessDemand * 0.48)),
      );
      let seededQueueCount = 0;
      for (let i = this.agents.length - 1; i >= 0 && seededQueueCount < targetCorralCount; i--) {
        const a = this.agents[i];
        if (a.state === 'skiing' && a.groupId === 0 && a.archetype !== 'patrol') {
          const chosen = this.chooseTargetLiftForAgent(a);
          const ql = seedLifts.includes(chosen) ? chosen : seedLifts[seededQueueCount % seedLifts.length];
          const enterTime =
            this.simTime -
            ((targetCorralCount - seededQueueCount) / targetCorralCount) *
              (targetCorralCount / throughput);
          ql.enqueueAgent(a, this.agents, enterTime);
          seededQueueCount++;
        }
      }
      for (const l of allLifts) {
        l.recomputeLiftMetrics();
      }
    }

    if (this.selectedSkierId < 0 || this.selectedSkierId >= this.agents.length) {
      // Pick an exciting active carver near upper/mid bowl by default
      const defaultPick =
        this.agents.find((a) => a.archetype === 'carver' && a.state === 'skiing' && a.z < -20) ??
        this.agents[0];
      this.selectedSkierId = defaultPick ? defaultPick.id : -1;
    }

    // Position seated passengers before the opening frame can be saved or drawn.
    for (const lift of allLifts) lift.step(0, this.agents, this.simTime);
    this.clearCrowdHistory();
  }

  private clearCrowdHistory(): void {
    if (this.sectorTerrain?.spec.mappedTransfer || this.sectorTerrain?.spec.courseRide) {
      this.routeStartHour = this.conditions.selectedHour;
      this.openingCrowd = this.captureCrowd();
    } else if (this.openingCrowd) {
      this.openingCrowd = this.captureCrowd();
    }
    this.hourlyCrowds.clear();
    this.viewedCrowds.clear();
  }

  private captureCrowd(): CrowdCheckpoint {
    return {
      time: this.simTime,
      randomState: this.randomState,
      agents: this.agents.map(copyRider),
      lifts: this.getAllLifts().map(lift => lift.captureTraffic()),
      speedBlend: this.speedCheckBlend.slice(),
      slope: this.lastAgentSlopeDeg.slice(),
      nearMisses: [...this.nearMissTimestamps],
      wipeouts: [...this.wipeoutTimestamps],
      wipeoutCount: this.wipeoutTotalCount,
    };
  }

  private restoreCrowd(state: CrowdCheckpoint): void {
    this.simTime = state.time;
    this.randomState = state.randomState;
    this.agents.splice(0, this.agents.length, ...state.agents.map(copyRider));
    this.getAllLifts().forEach((lift, i) => lift.restoreTraffic(state.lifts[i]));
    this.speedCheckBlend.set(state.speedBlend);
    this.lastAgentSlopeDeg.set(state.slope);
    this.nearMissTimestamps = [...state.nearMisses];
    this.wipeoutTimestamps = [...state.wipeouts];
    this.wipeoutTotalCount = state.wipeoutCount;
  }

  private createAgent(
    id: number,
    archetype: SkierArchetype,
    z: number,
    xRaw: number,
    trailChoice: 'west' | 'east',
    groupId: number,
    leaderId: number,
    laneBias: number,
    equipmentOverride?: EquipmentType,
    assignedTrailIdx?: number,
    initialYaw = 0,
  ): SkierAgent {
    const equipment = equipmentOverride ?? this.pickEquipment(this.rng());
    const stance: StanceSide = this.rng() < 0.72 ? 'regular' : 'goofy';
    let x = xRaw;
    if (!this.sectorTerrain) {
      const trail = getTrailInfo(xRaw, z);
      x = clamp(xRaw, trail.nearestCenterX - trail.corridorHalfWidth * 0.78, trail.nearestCenterX + trail.corridorHalfWidth * 0.78);
    }
    const y = this.getElevationAt(x, z);

    let targetSpeed = 12.5;
    let skill = 0.72;
    let turnFreq = 0.22;
    let turnAmp = 0.50;
    let jacketColor = JACKET_PALETTE[Math.floor(this.rng() * JACKET_PALETTE.length)];
    const styleU = (((id * 2654435761) ^ 0x9e3779b9) >>> 0) / 4294967296;

    if (archetype === 'beginner') {
      targetSpeed = 4.6 + this.rng() * 1.9;
      skill = 0.24 + this.rng() * 0.20;
      turnFreq = 0.14 + this.rng() * 0.07;
      turnAmp = 0.72 + styleU * 0.12;
    } else if (archetype === 'carver') {
      targetSpeed = 12.0 + this.rng() * 4.4;
      skill = 0.72 + this.rng() * 0.22;
      if (equipment === 'ski' && styleU >= 0.90) {
        // Short-swing slalom minority (~10% of ski carvers)
        turnFreq = 0.46 + this.rng() * 0.12;
        turnAmp = 0.35 + (styleU - 0.90) * 0.60;
      } else if (styleU < 0.48) {
        // Long GS sweepers
        turnFreq = 0.15 + this.rng() * 0.06;
        turnAmp = 0.50 + styleU * 0.20;
      } else {
        // Medium-long all-mountain cruisers
        turnFreq = 0.22 + this.rng() * 0.08;
        turnAmp = 0.45 + (styleU - 0.48) * 0.20;
      }
    } else if (archetype === 'mogulist') {
      targetSpeed = 10.6 + this.rng() * 3.0;
      skill = 0.82 + this.rng() * 0.14;
      turnFreq = 0.80 + this.rng() * 0.22;
      turnAmp = 0.30 + styleU * 0.08;
    } else if (archetype === 'freestyler') {
      targetSpeed = 13.0 + this.rng() * 3.8;
      skill = 0.72 + this.rng() * 0.22;
      turnFreq = 0.16 + this.rng() * 0.09;
      turnAmp = 0.40 + styleU * 0.12;
    } else if (archetype === 'tucker') {
      targetSpeed = 18.2 + this.rng() * 4.6;
      skill = 0.62 + this.rng() * 0.30;
      turnFreq = 0.11 + this.rng() * 0.07;
      turnAmp = 0.15 + styleU * 0.07;
    } else if (archetype === 'patrol') {
      targetSpeed = 12.2 + this.rng() * 2.4;
      skill = 0.88 + this.rng() * 0.10;
      turnFreq = 0.18 + this.rng() * 0.07;
      turnAmp = 0.48 + styleU * 0.08;
      jacketColor = PATROL_JACKET_COLOR;
    } else if (archetype === 'snake_leader') {
      targetSpeed = 7.4 + this.rng() * 1.2;
      skill = 0.92;
      turnFreq = 0.20;
      turnAmp = 0.68;
      jacketColor = INSTRUCTOR_VEST_COLOR;
    } else if (archetype === 'snake_kid') {
      targetSpeed = 7.8;
      skill = 0.46;
      turnFreq = 0.20;
      turnAmp = 0.64;
    } else {
      targetSpeed = 9.5 + this.rng() * 3.2;
      skill = 0.60 + this.rng() * 0.25;
      turnFreq = 0.17 + this.rng() * 0.09;
      turnAmp = 0.46 + styleU * 0.12;
    }

    const pathHistory = new Float32Array(PATH_HISTORY_LEN);
    const initSpeed = 0.85 * targetSpeed;
    const agent: SkierAgent = {
      id,
      archetype,
      equipment,
      stance,
      x,
      y,
      z,
      vx: Math.sin(initialYaw) * initSpeed,
      vy: 0,
      vz: Math.cos(initialYaw) * initSpeed,
      speed: initSpeed,
      yaw: initialYaw,
      headYaw: 0,
      carveLean: 0,
      wedgeAngle: archetype === 'beginner' && equipment === 'ski' ? 0.32 : 0,
      boardSlideAngle: 0,
      curvature: 0,
      turnPhase: this.rng() * Math.PI * 2,
      turnFreq,
      turnAmp,
      targetSpeed,
      fear: archetype === 'beginner' ? 0.28 : 0.08,
      patience: 0.4 + this.rng() * 0.55,
      fatigue: this.rng() * 0.25,
      skill,
      perceivedSurface: 'Corduroy',
      nearestTtc: 99,
      alertLevel: 0,
      state: 'skiing',
      stateTimer: 0,
      groupId,
      leaderId,
      trailChoice,
      assignedTrailIdx,
      lastJunctionId: 0,
      laneBias,
      jacketColor,
      pathHistory,
      pathHead: 0,
      assignedChairIdx: -1,
      seatSlot: -1,
      queueEnterTime: 0,
      lastCrestPauseRun: z > 0 ? 1 : -1,
      lastNearMissTime: -10,
      lastGroupWaitRun: 0,
      inBaseApproach: false,
      slipIntensity: 0,
    };
    const worldScale = this.sectorTerrain ? this.sectorTerrain.spec.worldUnitsPerMeter : 1.0;
    this.seedPathHistoryBehind(
      agent,
      Math.sin(initialYaw),
      Math.cos(initialYaw),
      1.2 * Math.max(0.45, worldScale),
    );
    return agent;
  }

  private seedPathHistoryBehind(
    agent: SkierAgent,
    dirX: number,
    dirZ: number,
    stepWorld: number,
  ): void {
    const dirLen = Math.hypot(dirX, dirZ) || 1;
    const ux = dirX / dirLen;
    const uz = dirZ / dirLen;
    const numSamples = PATH_HISTORY_LEN >> 1;
    for (let s = 0; s < numSamples; s++) {
      const backDist = (numSamples - 1 - s) * stepWorld;
      agent.pathHistory[s * 2] = agent.x - ux * backDist;
      agent.pathHistory[s * 2 + 1] = agent.z - uz * backDist;
    }
    agent.pathHead = 0;
  }

  public resetPhysicsAccumulator(): void {
    this.prevValid.fill(0);
    this.physicsAccumulator = 0;
    this.renderAlpha = 1;
  }

  private capturePreviousPoses(): void {
    const n = Math.min(this.agents.length, this.prevValid.length);
    for (let i = 0; i < n; i++) {
      const a = this.agents[i];
      this.prevLiftState[i] = a.state;
      this.prevX[i] = a.x;
      this.prevY[i] = a.y;
      this.prevZ[i] = a.z;
      this.prevYaw[i] = a.yaw;
      this.prevCarveLean[i] = a.carveLean;
      this.prevHeadYaw[i] = a.headYaw;
      this.prevBoardSlide[i] = a.boardSlideAngle;
      this.prevValid[i] = 1;
    }
  }

  /**
   * Use fixed steps independent of display refresh. Interactive riding runs at 60 Hz.
   * Day playback consumes more of the same ticks so changing speed preserves trajectories.
   */
  public stepFixed(rawWallDt: number, playDay = false): { substeps: number; seconds: number; alpha: number } {
    if (this.timelinePaused) return { substeps: 0, seconds: 0, alpha: this.renderAlpha };
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const wallDt = clamp(rawWallDt, 0, 0.1);
    const speed = BASE_PLAYBACK_RATE * clamp(this.factors.simSpeed, 0.25, 4.0);
    const timeLapse = playDay && !this.isPlayerRiding();
    const rate = speed * (timeLapse ? DAY_PLAYBACK_RATE : 1);
    const maxSteps = MAX_FIXED_SUBSTEPS * Math.max(1, Math.ceil(rate));
    // All autonomous speeds use the same 30 Hz tick. Player steering retains 60 Hz.
    const stepDt = this.isPlayerRiding() ? FIXED_PHYSICS_DT : 1 / 30;
    this.physicsAccumulator += wallDt * rate;

    const ticks = Math.min(maxSteps, Math.floor((this.physicsAccumulator + 1e-10) / stepDt));
    let substeps = 0;
    while (this.physicsAccumulator + 1e-10 >= stepDt && substeps < maxSteps) {
      // Interpolation needs only the final pair of poses in a rendered frame.
      if (substeps + 1 === ticks) this.capturePreviousPoses();
      this.stepOnce(stepDt);
      this.physicsAccumulator = Math.max(0, this.physicsAccumulator - stepDt);
      substeps++;
    }

    if (substeps > 0) {
      const dtMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      this.smoothedStepMs = this.smoothedStepMs === 0 ? dtMs : this.smoothedStepMs * 0.82 + dtMs * 0.18;
    }

    this.renderAlpha = clamp(this.physicsAccumulator / stepDt, 0, 1);
    return { substeps, seconds: substeps * stepDt, alpha: this.renderAlpha };
  }

  public getRenderAlpha(): number {
    return this.renderAlpha;
  }

  public getInterpolatedAgentPoseInto(
    agentIdx: number,
    alpha: number,
    out: InterpolatedAgentPose,
  ): InterpolatedAgentPose {
    const a = this.agents[agentIdx];
    if (!a) {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.yaw = 0;
      out.carveLean = 0;
      out.headYaw = 0;
      out.boardSlideAngle = 0;
      return out;
    }
    const t = clamp(alpha, 0, 1);
    if (
      agentIdx >= this.prevValid.length ||
      this.prevValid[agentIdx] === 0 ||
      (this.prevLiftState[agentIdx] !== a.state &&
       (a.state === 'queued' || a.state === 'riding_lift' || a.state === 'unloading')) ||
      t >= 0.999 ||
      Math.hypot(a.x - this.prevX[agentIdx], a.z - this.prevZ[agentIdx]) > 6.0
    ) {
      out.x = a.x;
      out.y = a.y;
      out.z = a.z;
      out.yaw = a.yaw;
      out.carveLean = a.carveLean;
      out.headYaw = a.headYaw;
      out.boardSlideAngle = a.boardSlideAngle;
      return out;
    }
    const px = this.prevX[agentIdx];
    const py = this.prevY[agentIdx];
    const pz = this.prevZ[agentIdx];
    const pyaw = this.prevYaw[agentIdx];
    out.x = px + (a.x - px) * t;
    out.y = py + (a.y - py) * t;
    out.z = pz + (a.z - pz) * t;
    out.yaw = pyaw + wrapAngle(a.yaw - pyaw) * t;
    out.carveLean = this.prevCarveLean[agentIdx] + (a.carveLean - this.prevCarveLean[agentIdx]) * t;
    out.headYaw = this.prevHeadYaw[agentIdx] + (a.headYaw - this.prevHeadYaw[agentIdx]) * t;
    out.boardSlideAngle =
      this.prevBoardSlide[agentIdx] + (a.boardSlideAngle - this.prevBoardSlide[agentIdx]) * t;
    return out;
  }

  public step(rawDt: number): void {
    if (!Number.isFinite(rawDt) || rawDt <= 0) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const baseDt = Math.min(rawDt, 0.045);
    const speed = clamp(this.factors.simSpeed, 0.25, 4.0);
    if (Math.abs(speed - 1.0) < 0.001) {
      this.stepOnce(baseDt);
    } else {
      const totalDt = baseDt * speed;
      const subSteps = Math.max(1, Math.ceil(totalDt / 0.036));
      const subDt = totalDt / subSteps;
      for (let i = 0; i < subSteps; i++) {
        this.stepOnce(subDt);
      }
    }
    const dtMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    this.smoothedStepMs = this.smoothedStepMs === 0 ? dtMs : this.smoothedStepMs * 0.82 + dtMs * 0.18;
  }

  private stepClockAndLifts(dt: number): void {
    this.simTime += dt;
    this.lift.step(dt, this.agents, this.simTime);
    for (let i = 0; i < this.secondaryLifts.length; i++) {
      const sLift = this.secondaryLifts[i];
      if (sLift.singlesLineOpen !== this.lift.singlesLineOpen) {
        sLift.setSinglesLineOpen(this.lift.singlesLineOpen);
      }
      sLift.step(dt, this.agents, this.simTime);
    }
  }

  /** Advance rider and lift traffic for a seek. Resume detailed physics at the destination. */
  private stepSeekTraffic(dt: number): void {
    const sector = this.sectorTerrain;
    const scale = sector?.spec.worldUnitsPerMeter ?? 1;
    const arrivalRadius = SECONDARY_LIFT_ARRIVAL_RADIUS * Math.max(0.6, scale);
    const crowdMask = this.crowdOpenLiftMask();
    for (const agent of this.agents) {
      if (agent.state === 'queued' || agent.state === 'riding_lift' || agent.state === 'route_complete') continue;
      if (agent.state === 'unloading') {
        this.stepAgent(agent, Math.min(dt, Math.max(0.8, agent.stateTimer)));
        continue;
      }
      // Honor the remainder of an existing stop before resuming the descent.
      const movingTime = Math.max(0, dt - agent.stateTimer);
      agent.stateTimer = Math.max(0, agent.stateTimer - dt);
      if (movingTime <= 0) continue;
      // Keep the exit path until this rider clears the lift platform.
      if (agent.pendingTrailEntry === undefined) agent.stationDetour = undefined;
      agent.terminalContact = undefined;
      agent.state = 'skiing';
      agent.airborne = false;
      let x = agent.x;
      let z = agent.z;
      let speed = agent.targetSpeed * 0.7;
      if (sector) {
        if (this.stepTrailEntry(agent, movingTime, sector)) continue;
        const index = clamp(agent.assignedTrailIdx ?? 0, 0, sector.compiledTrails.length - 1);
        const trail = sector.compiledTrails[index];
        const guide = sector.sampleTrailGuidanceInto(index, x, z, 0, this.scratchGuidance, agent.lastTrailSeg);
        const isolatedCourse = this.isIsolatedCourseRide();
        const canEnterQueue = !isolatedCourse && (!trail.spec.mappedReturn || agent.inBaseApproach);
        const followingLap = this.followsReturnRun(index);
        const nearbyLift = !followingLap && !sector.spec.mappedTransfer && canEnterQueue && this.secondaryLifts.find(lift =>
          !lift.onWindHold && ((crowdMask & (1 << lift.liftIndex)) !== 0) && (this.lift.onWindHold || (agent.id & 3) === 0) &&
          Math.min(Math.hypot(x - lift.baseX, z - lift.baseZ), Math.hypot(x - lift.queueFrontX, z - lift.queueFrontZ)) < arrivalRadius &&
          sector.canJoinLiftFromTrail(lift.liftIndex, index, guide.progress01));
        if (nearbyLift) {
          nearbyLift.enqueueAgent(agent, this.agents, this.simTime);
          continue;
        }
        speed = Math.min(speed, sector.mappedReturnTargetSpeed(index, guide.progress01));
        let progress = Math.min(1, guide.progress01 + speed * scale * movingTime / trail.totalLen);
        const approach = !sector.spec.mappedTransfer && this.liftApproach(agent, index, guide.progress01);
        const turn = this.requiredLiftTurn(agent, guide.progress01);
        if (isolatedCourse) {
          const point = sector.samplePointAtProgress(index, progress);
          x = point.x;
          z = point.z;
          if (progress >= 1) { agent.state = 'route_complete'; speed = 0; }
          agent.lastTrailSeg = undefined;
        } else if (sector.spec.mappedTransfer) {
          if (this.boardMappedTransfer(agent, guide.progress01, false)) continue;
          agent.transferRunStarted = true;
          const point = sector.samplePointAtProgress(index, progress);
          x = point.x;
          z = point.z;
          agent.lastTrailSeg = guide.segIdx;
          agent.lastTrailProgM = progress * trail.totalLen / scale;
        } else if (approach) {
          const lift = approach;
          const dx = lift.queueFrontX - x;
          const dz = lift.queueFrontZ - z;
          const distance = Math.hypot(dx, dz);
          if (distance < arrivalRadius) {
            lift.enqueueAgent(agent, this.agents, this.simTime);
            continue;
          }
          speed = Math.min(speed, 7.5);
          const fraction = Math.min(1, speed * scale * movingTime / distance);
          x += dx * fraction;
          z += dz * fraction;
        } else {
          // A coarse seek step can cross an entire station-access window.
          // Stop on the line at its first reachable gate before walking to the queue.
          let crossedStation = false;
          let nextGateProgress = turn && turn.progress > guide.progress01 ? turn.progress : undefined;
          const skippedMask = agent.skippedMidLiftMask ?? 0;
          for (let i = 0; i < sector.liftEntries.length; i++) {
            if ((i === 0 ? this.lift : this.secondaryLifts[i - 1]).onWindHold || !(crowdMask & (1 << i)) || (followingLap && i !== 0) || !sector.liftExits[i].length || (skippedMask & (1 << i))) continue;
            for (const entry of sector.liftEntries[i]) {
              if (entry.trailIdx !== index || entry.progress01 <= guide.progress01) continue;
              const eligible = !trail.spec.mappedReturn || sector.reachedLiftApproach(index, entry.progress01, z);
              if (eligible && (nextGateProgress === undefined || entry.progress01 < nextGateProgress)) {
                nextGateProgress = entry.progress01;
              }
              if (eligible && entry.progress01 <= progress + 1e-5) {
                progress = Math.min(1, entry.progress01);
                crossedStation = true;
              }
            }
          }
          // Authored sectors include a primary return apron at the end of mappedReturn trails
          // (mirroring liftApproach); land on the centerline instead of freezing in route_complete.
          if (!crossedStation && !sector.spec.networkElevation && !this.lift.onWindHold && sector.liftExits[0].length > 0) {
            if (nextGateProgress === undefined) nextGateProgress = 1;
            if (progress >= 1 && sector.reachedLiftApproach(index, progress, z)) {
              crossedStation = true;
            }
          }
          if (turn && progress + 1e-5 >= turn.progress && (guide.progress01 - turn.progress) * trail.totalLen <= Math.max(turn.radius, 35 * scale)) {
            // Cover the lateral approach as well as the remaining trail
            // distance. A projected crossing alone cannot move a rider there.
            const distance = Math.hypot(turn.x - x, turn.z - z);
            const travel = speed * scale * movingTime;
            if (distance <= travel) {
              x = turn.x;
              z = turn.z;
              agent.assignedTrailIdx = turn.targetTrail;
              agent.lastJunctionId = turn.junctionId;
              agent.lastTrailSeg = undefined;
            } else {
              x += (turn.x - x) * travel / distance;
              z += (turn.z - z) * travel / distance;
            }
          } else if (progress >= 1 && !crossedStation) {
            if (this.agents.length > 16 && this.recoverDeadEndCrowdAgent(agent, sector, index, x, z, true)) {
              continue;
            }
            agent.state = 'route_complete';
            agent.speed = agent.vx = agent.vz = 0;
            continue;
          } else {
            const prevSeg = guide.segIdx;
            const point = sector.samplePointAtProgress(index, progress);
            let lateral = crossedStation ? 0 : clamp(agent.laneBias, -0.8, 0.8) * point.halfWidth;
            if (lateral !== 0 && nextGateProgress !== undefined) {
              const distToGate = Math.max(0, (nextGateProgress - progress) * trail.totalLen);
              const taperDist = Math.max(60 * scale, point.halfWidth * 4);
              if (distToGate < taperDist) lateral *= distToGate / taperDist;
            }
            x = point.x + point.rightX * lateral;
            z = point.z + point.rightZ * lateral;
            if (lateral !== 0 && nextGateProgress !== undefined) {
              // On tight hairpins near a base approach or junction, a lateral offset can project
              // onto a later segment past the gate; pull back to centerline when that occurs.
              const projected = sector.sampleTrailGuidanceInto(index, x, z, 0, this.scratchGuidance, prevSeg);
              if (projected.progress01 >= nextGateProgress - 1e-4) {
                x = point.x;
                z = point.z;
              }
            }
            agent.lastTrailSeg = prevSeg;
            agent.lastTrailProgM = progress * trail.totalLen / scale;
          }
        }
      } else {
        if (z >= 246) {
          this.lift.enqueueAgent(agent, this.agents, this.simTime);
          continue;
        }
        z = Math.min(246, z + speed * movingTime);
        const trail = getTrailInfo(x, z);
        x = (agent.trailChoice === 'west' ? getWestTrailCenterX(z) : getEastTrailCenterX(z))
          + clamp(agent.laneBias, -0.8, 0.8) * trail.corridorHalfWidth;
      }
      agent.yaw = Math.atan2(x - agent.x, z - agent.z);
      agent.speed = speed;
      agent.vx = Math.sin(agent.yaw) * speed;
      agent.vz = Math.cos(agent.yaw) * speed;
      agent.vy = 0;
      const y = this.getElevationAt(x, z);
      agent.verticalMeters = (agent.verticalMeters ?? 0) + Math.max(0, agent.y - y) / scale;
      agent.peakSpeedKmh = Math.max(agent.peakSpeedKmh ?? 0, speed * 3.6);
      agent.x = x;
      agent.y = y;
      agent.z = z;
    }
    this.stepClockAndLifts(dt);
  }

  private stepCrowd(dt: number): void {
    this.rebuildGroupSpans();
    this.stepClockAndLifts(dt);

    // Chair unloads and queue placements are transfers, not swept downhill motion.
    this.rebuildSpatialHash();
    for (let i = 0; i < this.agents.length; i++) {
      const rider = this.agents[i];
      this.stepAgent(rider, dt);
      if (rider.state === 'queued') {
        this.contactStartX[i] = rider.x;
        this.contactStartZ[i] = rider.z;
      }
    }
    this.resolveSlopeContacts();
  }

  private pruneIncidentHistory(): void {
    while (this.nearMissTimestamps.length > 0 && this.simTime - this.nearMissTimestamps[0] > 60) {
      this.nearMissTimestamps.shift();
    }
    while (this.wipeoutTimestamps.length > 0 && this.simTime - this.wipeoutTimestamps[0] > 60) {
      this.wipeoutTimestamps.shift();
    }
  }

  private stepOnce(dt: number): void {
    if (this.timelinePaused) this.pausedViewingSec += dt;
    this.stepCrowd(dt);

    if (this.snowcat.active) {
      this.stepSnowcat(dt);
    }

    const hasActiveRiders = this.agents.length > 0 && this.snowField.wearMultiplier > 0.01;
    if (this.snowfallRate > 0.001) {
      this.snowField.stepSnowfall(dt, this.snowfallRate, hasActiveRiders);
    }
    const curPt = this.conditions.snapshot.currentPoint;
    this.snowField.stepThermalCreep(
      dt,
      curPt.baseTempC,
      curPt.cloudCover,
      curPt.summitTempC,
      !hasActiveRiders,
    );
    this.snowField.stepTtcHeatmap(dt);

    this.pruneIncidentHistory();

    this.statsAccum += dt;
    if (this.statsAccum >= 0.45) {
      this.statsAccum = 0;
      this.snowField.recomputeStats();
    }

    this.trailCacheAccum += dt;
    if (this.trailCacheAccum >= 1.0) {
      this.trailCacheAccum = 0;
      this.refreshTrailConditionScores();
    }
  }

  private rebuildSpatialHash(): void {
    for (let i = 0; i < this.touchedCellCount; i++) {
      this.gridHead[this.touchedCells[i]] = -1;
    }
    this.touchedCellCount = 0;
    const n = this.agents.length;
    for (let i = 0; i < n; i++) {
      const a = this.agents[i];
      if (a.state === 'riding_lift') continue;
      this.contactStartX[i] = a.x;
      this.contactStartZ[i] = a.z;
      const gx = clamp(Math.floor(a.x / 10) + 32, 0, 63);
      const gz = clamp(Math.floor(a.z / 10) + 32, 0, 63);
      const cell = gz * 64 + gx;
      const prevHead = this.gridHead[cell];
      if (prevHead === -1) {
        this.touchedCells[this.touchedCellCount++] = cell;
      }
      this.gridNext[i] = prevHead;
      this.gridHead[cell] = i;
    }
  }

  private resolveSlopeContacts(): void {
    this.contactMoved.fill(0, 0, this.agents.length);
    const bodyScale = this.sectorTerrain?.spec.mappedTransfer || this.sectorTerrain?.spec.courseRide ? this.sectorTerrain.spec.worldUnitsPerMeter : 1;
    // Only visit cells within reach of this step's swept bodies. Most pairs on a
    // compressed resort map cannot travel even one world unit during a step.
    let maxTravel = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.state !== 'riding_lift') {
        maxTravel = Math.max(maxTravel, Math.abs(a.x - this.contactStartX[i]), Math.abs(a.z - this.contactStartZ[i]));
      }
    }
    const reach = 2 + 2 * maxTravel;
    for (let pass = 0; pass < 2; pass++) {
      let touched = false;
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (a.state === 'riding_lift' || a.state === 'route_complete') continue;
        const fixedA = a.state === 'queued' || (i === this.playerAgentId && this.playerLapFinished);
        const ax = this.contactStartX[i], az = this.contactStartZ[i];
        const minX = clamp(Math.floor((ax - reach) / 10) + 32, 0, 63);
        const maxX = clamp(Math.floor((ax + reach) / 10) + 32, 0, 63);
        const minZ = clamp(Math.floor((az - reach) / 10) + 32, 0, 63);
        const maxZ = clamp(Math.floor((az + reach) / 10) + 32, 0, 63);
        for (let z = minZ; z <= maxZ; z++) {
          for (let x = minX; x <= maxX; x++) {
            for (let j = this.gridHead[z * 64 + x]; j >= 0; j = this.gridNext[j]) {
              if (j <= i) continue;
              const b = this.agents[j];
              if (b.state === 'route_complete') continue;
              const fixedB = b.state === 'queued' || (j === this.playerAgentId && this.playerLapFinished);
              const impact = resolveRiderContact(a, b, ax - this.contactStartX[j], az - this.contactStartZ[j], fixedA, fixedB, bodyScale);
              if (impact < 0) continue;
              if (impact > 8.4) {
                if (!fixedA && a.state !== 'fallen') this.startWipeout(a);
                if (!fixedB && b.state !== 'fallen') this.startWipeout(b);
              }
              if (!fixedA) this.contactMoved[i] = 1;
              if (!fixedB) this.contactMoved[j] = 1;
              touched = true;
            }
          }
        }
      }
      // Project back out of fixed geometry after a rider pushes another rider against it.
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (a.state === 'riding_lift' || a.state === 'queued') continue;
        if (this.contactMoved[i] && !a.airborne) {
          const radius = 0.42 * Math.max(0.55, this.sectorTerrain?.spec.worldUnitsPerMeter ?? 1);
          this.forestHash.resolveTrunkCollisionInto(a.x, a.z, radius, this.scratchTrunkPos);
          a.x = this.scratchTrunkPos.x;
          a.z = this.scratchTrunkPos.z;
        }
        const endCell = this.terminalCell(a.x, a.z);
        if (!this.terminalCells[endCell] && endCell === this.terminalCell(this.contactStartX[i], this.contactStartZ[i])) continue;
        for (let index = 0; index < this.terminals.length; index++) {
          if (this.terminals[index].resolve(a, this.contactStartX[i], this.contactStartZ[i])) {
            this.contactMoved[i] = 1;
            touched = true;
            const prior = a.terminalContact;
            // A slow turn can briefly lose contact and hit the very same spot.
            // Count that time toward a bypass while the rider stays at the terminal.
            const sameStop = prior?.index === index && this.simTime - prior.last < 4 &&
              Math.hypot(a.x - prior.x, a.z - prior.z) < 1.25;
            a.terminalContact = sameStop ? { ...prior, last: this.simTime } :
              { index, x: a.x, z: a.z, since: this.simTime, last: this.simTime };
          }
        }
      }
      if (!touched) break;
    }
    const bounds = this.sectorTerrain?.worldBounds ?? this.snowField;
    for (let i = 0; i < this.agents.length; i++) {
      if (!this.contactMoved[i]) continue;
      const a = this.agents[i];
      a.x = clamp(a.x, bounds.minX + 3, bounds.maxX - 3);
      a.z = clamp(a.z, bounds.minZ + 3, bounds.maxZ - 3);
      if (!a.airborne) a.y = this.getElevationAt(a.x, a.z) + this.snowField.sampleMogulHeightFast(a.x, a.z) * 0.72;
    }
  }

  private startWipeout(agent: SkierAgent): void {
    agent.state = 'fallen';
    agent.stateTimer = 2.0 + (1 - agent.skill) * 0.9;
    this.wipeoutTotalCount++;
    this.wipeoutTimestamps.push(this.simTime);
    if (!this.seekingCrowd) this.snowField.stampTtcRisk(agent.x, agent.z, 1.0);
    this.emitSpray(agent.x, agent.y + 0.15, agent.z, -agent.vx * 0.25, 2.4, -agent.vz * 0.25, 1.2);
  }

  private stepAgent(agent: SkierAgent, dt: number): void {
    if (agent.state === 'queued' || agent.state === 'riding_lift' || agent.state === 'route_complete') {
      return;
    }

    const worldScale = this.sectorTerrain ? this.sectorTerrain.spec.worldUnitsPerMeter : 1.0;
    const isPlayer = agent.id === this.playerAgentId;
    if (isPlayer && this.playerLapFinished) return;

    if (agent.state === 'unloading') {
      agent.stateTimer -= dt;
      if (agent.stateTimer > 0) {
        agent.x += agent.vx * worldScale * dt;
        agent.z += agent.vz * worldScale * dt;
        agent.y = this.getElevationAt(agent.x, agent.z);
      }
      if (agent.stateTimer <= 0) {
        if (this.sectorTerrain?.spec.mappedTransfer && agent.assignedLiftIdx === 1) {
          agent.state = 'route_complete';
          agent.speed = agent.vx = agent.vz = 0;
          agent.assignedLiftIdx = undefined;
        agent.skippedMidLiftMask = 0;
          return;
        }
        // Brief capped regroup wait if ski-school snake instructor unloaded slightly ahead of kids
        if (agent.archetype === 'snake_leader' && agent.stateTimer > -0.75) {
          let kidStillAscending = false;
          for (let i = 0; i < this.agents.length; i++) {
            const k = this.agents[i];
            if (k.leaderId === agent.id && k.state === 'riding_lift') {
              kidStillAscending = true;
              break;
            }
          }
          if (kidStillAscending) {
            agent.speed *= Math.exp(-dt * 4);
            return;
          }
        }
        agent.liftRoute = undefined;
        agent.lastJunctionId = 0;
        agent.lastTrailSeg = undefined;
        agent.stationDetour = undefined;
        agent.terminalContact = undefined;
        agent.inBaseApproach = false;
        if (agent.archetype === 'group_member' && agent.groupId > 0) {
          const gU = ((agent.groupId * 2654435761) >>> 0) / 4294967296;
          agent.laneBias = clamp((gU - 0.5) * 1.40 + ((agent.id % 3) - 1) * 0.12, -0.80, 0.80);
        } else if (agent.archetype !== 'snake_kid' && !this.sectorTerrain?.spec.mappedTransfer) {
          agent.laneBias = this.sampleLateralLaneBias(agent.archetype);
        }
        const sector = this.sectorTerrain;
        if (sector && !sector.spec.mappedTransfer) {
          const liftIndex = agent.assignedLiftIdx ?? 0;
          const access = sector.liftExits[liftIndex] ?? [];
          if (!access.length) {
            agent.assignedLiftIdx = undefined;
        agent.skippedMidLiftMask = 0;
            agent.state = 'route_complete';
            agent.speed = agent.vx = agent.vz = 0;
            return;
          }
          let preferred = access;
          if (sector.spec.networkElevation && !isPlayer && access.length > 1) {
            const routes = sector.routesToOpenLifts(this.crowdOpenLiftMask());
            const costs = access.map(e => remainingTrailChanges(routes, e.trailIdx, e.progress01));
            if (costs.some(Number.isFinite)) preferred = access.filter((_, i) => Number.isFinite(costs[i]));
          }
          const allowed = preferred.map(entry => entry.trailIdx);
          const leader = agent.leaderId >= 0 ? this.agents[agent.leaderId] : undefined;
          const leaderTrail = leader && leader.state !== 'riding_lift' && leader.state !== 'queued' ? leader.assignedTrailIdx : undefined;
          const pod = sector.podLifts[liftIndex];
          agent.assignedTrailIdx = sector.spec.returnToLift && liftIndex === 0 && allowed.includes(0) ? 0
            : leaderTrail !== undefined && allowed.includes(leaderTrail) ? leaderTrail
            : pod?.tier === 'lower_sheltered' && allowed.includes(pod.unloadTrailIdx) ? pod.unloadTrailIdx
            : this.pickSmartTrail(agent.archetype, this.rng(), agent, allowed);
          const entry = access.find(item => item.trailIdx === agent.assignedTrailIdx)!;
          // A mapped run may start at the lift pin, inside the upper platform.
          // Join the first clear stretch downhill and skate around the booth.
          const upper = (liftIndex === 0 ? this.lift : this.secondaryLifts[liftIndex - 1]).terminals[1];
          const trail = sector.compiledTrails[entry.trailIdx];
          let progress = entry.progress01;
          let target = sector.samplePointAtProgress(entry.trailIdx, progress);
          if (sector.spec.networkElevation && upper.contains(target, 1)) {
            const step = 3 * worldScale / trail.totalLen;
            while (progress < 1 && upper.contains(target, 2)) {
              progress = Math.min(1, progress + step);
              target = sector.samplePointAtProgress(entry.trailIdx, progress);
            }
          }
          // An entry beyond the far side of the platform also needs an exit path.
          if (sector.spec.networkElevation) agent.stationDetour = upper.bypass(agent.x, agent.z, target, agent.yaw);
          agent.pendingTrailEntry = progress;
        } else if (sector?.spec.mappedTransfer) {
          agent.assignedTrailIdx = 0;
        }
        agent.assignedLiftIdx = undefined;
        agent.skippedMidLiftMask = 0;
        if (agent.archetype === 'snake_leader') {
          let initDirX = Math.sin(agent.yaw);
          let initDirZ = Math.cos(agent.yaw);
          if (this.sectorTerrain && agent.assignedTrailIdx !== undefined) {
            const g = this.sectorTerrain.sampleTrailGuidanceInto(
              agent.assignedTrailIdx,
              agent.x,
              agent.z,
              Math.max(15.5, 22 * worldScale),
              this.scratchGuidance,
            );
            initDirX = g.tangentX;
            initDirZ = g.tangentZ;
          }
          this.seedPathHistoryBehind(agent, initDirX, initDirZ, 1.2 * Math.max(0.45, worldScale));
        }
        if (agent.equipment === 'snowboard' && agent.archetype !== 'snake_kid' && agent.archetype !== 'snake_leader') {
          agent.state = 'strapping_in';
          agent.stateTimer = 1.6 + (1 - agent.skill) * 0.9;
        } else {
          agent.state = 'skiing';
        }
      }
      return;
    }

    if (!isPlayer && this.sectorTerrain && agent.state === 'skiing' && this.stepTrailEntry(agent, dt, this.sectorTerrain)) return;
    if (isPlayer) agent.pendingTrailEntry = undefined;

    // Reached Base Chairlift Corral Plaza -> join active open lift queue (reroutes on upper wind hold)!
    if (this.sectorTerrain?.spec.mappedTransfer) {
      const guide = this.sectorTerrain.sampleTrailGuidanceInto(0, agent.x, agent.z, 0, this.scratchGuidance, agent.lastTrailSeg);
      if (this.boardMappedTransfer(agent, guide.progress01, isPlayer)) return;
      if (!isPlayer && agent.state === 'skiing' && this.stepTransferAccess(agent, dt, guide.progress01)) return;
    } else if (this.sectorTerrain?.spec.courseRide && (isPlayer || this.isIsolatedCourseRide())) {
      const sector = this.sectorTerrain;
      const trail = sector.compiledTrails[0];
      const end = trail.spec.points.at(-1)!;
      if (!agent.airborne && Math.hypot(agent.x-end.x, agent.z-end.z) <= trail.spec.halfWidth) {
        const guide = sector.sampleTrailGuidanceInto(0, agent.x, agent.z, 0, this.scratchGuidance, agent.lastTrailSeg);
        if ((1 - guide.progress01) * trail.totalLen <= 5 * worldScale) {
          if (isPlayer) this.completePlayerLap(agent);
          else {
            agent.state = 'route_complete';
            agent.speed = agent.vx = agent.vz = 0;
          }
          return;
        }
      }
    } else if (this.sectorTerrain) {
      const trail = this.sectorTerrain.compiledTrails[agent.assignedTrailIdx ?? 0];
      const canEnterQueue = isPlayer || !trail?.spec.mappedReturn || agent.inBaseApproach;
      const capScale = Math.max(0.6, worldScale);
      const arrivalRadius = SECONDARY_LIFT_ARRIVAL_RADIUS * capScale;
      if (isPlayer) {
        // Some trails start beside a lift base. The rider must leave that zone before finishing there.
        for (const li of this.playerStartLiftZones) {
          const lift = this.secondaryLifts[li];
          if (Math.hypot(agent.x - lift.baseX, agent.z - lift.baseZ) >= arrivalRadius) this.playerStartLiftZones.delete(li);
        }
      }
      const followingLap = !isPlayer && this.followsReturnRun(agent.assignedTrailIdx);
      for (let li = 0; !followingLap && li < this.secondaryLifts.length; li++) {
        const sLift = this.secondaryLifts[li];
        if (!isPlayer && sLift.onWindHold) continue;
        const dSec = Math.min(
          Math.hypot(agent.x - sLift.baseX, agent.z - sLift.baseZ),
          Math.hypot(agent.x - sLift.queueFrontX, agent.z - sLift.queueFrontZ),
        );
        const headingToLift = agent.inBaseApproach && agent.approachLiftIdx === sLift.liftIndex;
        if (canEnterQueue && !agent.airborne && dSec < arrivalRadius && (isPlayer || headingToLift || this.lift.onWindHold || (agent.id & 3) === 0)) {
          if (isPlayer) {
            if (this.playerStartLiftZones.has(li)) continue;
            this.completePlayerLap(agent);
            return;
          }
          const index = agent.assignedTrailIdx ?? 0;
          const progress = this.sectorTerrain.sampleTrailGuidanceInto(index, agent.x, agent.z, 0, this.scratchGuidance, agent.lastTrailSeg).progress01;
          if (!headingToLift && !this.sectorTerrain.canJoinLiftFromTrail(sLift.liftIndex, index, progress)) continue;
          agent.inBaseApproach = false;
          agent.slipIntensity = 0;
          sLift.enqueueAgent(agent, this.agents, this.simTime);
          return;
        }
      }
      const nearCorral = Math.hypot(agent.x - this.lift.queueFrontX, agent.z - this.lift.queueFrontZ) < arrivalRadius;
      const atStation = Math.hypot(agent.x - this.lift.baseX, agent.z - this.lift.baseZ) < 8;
      const canJoinPrimary = !this.lift.onWindHold && agent.inBaseApproach && agent.approachLiftIdx === 0;
      if (canEnterQueue && !agent.airborne && (nearCorral || atStation) && (isPlayer || canJoinPrimary)) {
        if (isPlayer) {
          this.completePlayerLap(agent);
          return;
        }
        agent.inBaseApproach = false;
        agent.slipIntensity = 0;
        this.lift.enqueueAgent(agent, this.agents, this.simTime);
        return;
      }
      if (isPlayer && !agent.airborne && trail) {
        const trailEnd = trail.spec.points[trail.spec.points.length - 1];
        const endRadius = Math.max(trail.spec.halfWidth * 1.35, arrivalRadius);
        if (trailEnd && Math.hypot(agent.x - trailEnd.x, agent.z - trailEnd.z) <= endRadius) {
          const gEnd = this.sectorTerrain.sampleTrailGuidanceInto(
            agent.assignedTrailIdx ?? 0,
            agent.x,
            agent.z,
            0,
            this.scratchGuidance,
          );
          if (gEnd.progress01 >= 0.92 && (1 - gEnd.progress01) * trail.totalLen <= Math.max(14 * capScale, trail.spec.halfWidth)) {
            this.completePlayerLap(agent);
            return;
          }
        }
      }
    } else {
      if (agent.z >= 246) {
        if (isPlayer) {
          this.completePlayerLap(agent);
          return;
        }
        if (
          agent.archetype === 'carver' ||
          agent.archetype === 'tucker' ||
          agent.archetype === 'beginner' ||
          agent.archetype === 'mogulist' ||
          agent.archetype === 'freestyler' ||
          agent.archetype === 'patrol' ||
          agent.groupId > 0
        ) {
          agent.inBaseApproach = false;
          agent.slipIntensity = 0;
          this.lift.enqueueAgent(agent, this.agents, this.simTime);
          return;
        }
      }
      if (agent.z >= 262) {
        agent.inBaseApproach = false;
        agent.slipIntensity = 0;
        this.lift.enqueueAgent(agent, this.agents, this.simTime);
        return;
      }
    }

    const trail = this.getTrailInfoInto(agent.x, agent.z, this.scratchTrail);
    const normal = this.getNormalInto(agent.x, agent.z, this.scratchNormal);
    const slopeDeg = (Math.acos(clamp(normal.y, -1, 1)) * 180) / Math.PI;
    if (agent.id >= 0 && agent.id < MAX_SKIERS) {
      this.lastAgentSlopeDeg[agent.id] = slopeDeg;
    }
    const snow = this.snowField.sampleSnowInto(agent.x, agent.z, this.scratchSnow);
    agent.perceivedSurface = snow.surfaceLabel;
    const prevNearestTtc = agent.nearestTtc;
    agent.nearestTtc = 99;
    agent.alertLevel = 0;

    // Update fatigue faster in bumpy moguls, heavy slush, breakable crust, high-G carves & sustained braking
    const bumpRelief = Math.abs(snow.mogulHeight);
    const equipFatigueMult = agent.equipment === 'snowboard' && bumpRelief > 0.10 ? 1.30 : 1.0;
    const gFatigue = agent.carveLean * agent.carveLean * 0.005;
    const snowDragFatigue = snow.slush * 0.008 + snow.breakableCrust * 0.010;
    const brakeFatigue = agent.wedgeAngle > 0.1 || Math.abs(agent.boardSlideAngle) > 0.25 ? 0.004 : 0;
    const tuckFatigue = agent.archetype === 'tucker' && agent.speed > 15.5 ? 0.0045 : 0;
    const curPtF = this.conditions.snapshot.currentPoint;
    const chillFatigue = curPtF.midTempC < -8 && curPtF.summitWindKmh > 25 ? 0.0025 : 0;
    agent.fatigue = clamp(
      agent.fatigue +
        dt *
          (0.003 +
            Math.max(0, snow.mogulHeight) * 0.015 +
            gFatigue +
            snowDragFatigue +
            brakeFatigue +
            tuckFatigue +
            chillFatigue) *
          equipFatigueMult,
      0,
      1,
    );

    // Handle stationary states (fallen wipeout, crest pause hesitation, waiting for group friends)
    if (agent.state === 'fallen') {
      agent.speed *= Math.exp(-dt * 4.0);
      agent.slipIntensity = 0;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
      agent.x += agent.vx * worldScale * dt;
      agent.z += agent.vz * worldScale * dt;
      agent.y = this.getElevationAt(agent.x, agent.z);
      agent.vy = 0;
      agent.airborne = false;
      agent.carveLean = wrapAngle(1.32);
      agent.boardSlideAngle *= 0.85;
      agent.stateTimer -= isPlayer ? dt * 2.0 : dt;
      if (agent.stateTimer <= 0) {
        agent.state = 'skiing';
        agent.carveLean = 0;
        agent.boardSlideAngle = 0;
        agent.speed = 3.2;
      }
      return;
    }

    if (agent.state === 'hesitating') {
      agent.stateTimer -= dt;
      agent.speed *= Math.exp(-dt * 5.0);
      agent.slipIntensity = 0.35;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
      agent.carveLean *= 0.85;
      if (agent.equipment === 'snowboard') {
        agent.wedgeAngle = 0;
        const crestSlide = agent.stance === 'regular' ? 1.35 : -1.35;
        agent.boardSlideAngle += (crestSlide - agent.boardSlideAngle) * clamp(dt * 8.0, 0, 1);
      } else {
        agent.wedgeAngle = 0.44;
        agent.boardSlideAngle = 0;
      }
      agent.headYaw = Math.sin(this.simTime * 2.4 + agent.id) * 0.55;
      agent.fear = clamp(0.76 + 0.16 * Math.sin(this.simTime * 3.0), 0, 1);
      if (agent.stateTimer <= 0) {
        agent.state = 'skiing';
        agent.headYaw = 0;
      }
      return;
    }

    if (agent.state === 'waiting_friend') {
      agent.speed *= Math.exp(-dt * 4.5);
      agent.slipIntensity = 0;
      agent.carveLean *= 0.85;
      agent.headYaw = Math.sin(this.simTime * 1.4 + agent.id) * 0.7 + Math.PI * 0.65 * (agent.x > 0 ? -1 : 1);
      // Check if lagging friend caught up (within 16m progress on same trail)
      const allClose = this.isGroupReunited(agent);
      agent.stateTimer -= dt;
      if (allClose || agent.stateTimer <= 0) {
        agent.state = 'skiing';
        agent.headYaw = 0;
      }
      return;
    }

    if (agent.state === 'resting') {
      agent.speed *= Math.exp(-dt * 4.8);
      agent.slipIntensity = 0;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
      agent.x += agent.vx * worldScale * dt;
      agent.z += agent.vz * worldScale * dt;
      agent.y = this.getElevationAt(agent.x, agent.z);
      agent.carveLean *= 0.85;
      agent.fatigue = Math.max(0, agent.fatigue - dt * 0.09);
      agent.headYaw = Math.sin(this.simTime * 1.1 + agent.id) * 0.4;
      agent.stateTimer -= dt;
      if (agent.stateTimer <= 0) {
        agent.state = 'skiing';
        agent.headYaw = 0;
      }
      return;
    }

    if (agent.state === 'strapping_in') {
      agent.speed *= Math.exp(-dt * 6.0);
      agent.slipIntensity = 0;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
      agent.x += agent.vx * worldScale * dt;
      agent.z += agent.vz * worldScale * dt;
      agent.y = this.getElevationAt(agent.x, agent.z);
      agent.carveLean *= 0.82;
      agent.boardSlideAngle *= 0.85;
      agent.stateTimer -= dt;
      if (agent.stateTimer <= 0) {
        agent.state = 'skiing';
        agent.speed = 3.4;
      }
      return;
    }

    const worldCadenceScale = this.sectorTerrain ? clamp(Math.pow(worldScale, 0.32), 0.62, 1.0) : 1.0;
    const longArcLook = agent.turnFreq < 0.34;
    const sectorGuidance = this.sectorTerrain
      ? this.sectorTerrain.sampleTrailGuidanceInto(
          agent.assignedTrailIdx ?? 0,
          agent.x,
          agent.z,
          this.sectorTerrain.spec.courseRide
            ? 18 * worldScale
            : this.sectorTerrain.spec.networkElevation
              ? Math.max(1.5, (longArcLook ? 23.5 : 22) * worldScale)
              : Math.max(longArcLook ? 16.2 : 15.2, (longArcLook ? 23.5 : 22) * worldScale),
          this.scratchGuidance,
          agent.lastTrailSeg,
        )
      : null;
    if (sectorGuidance && this.sectorTerrain) {
      agent.lastTrailSeg = sectorGuidance.segIdx;
      const tr = this.sectorTerrain.compiledTrails[agent.assignedTrailIdx ?? 0];
      agent.lastTrailProgM = (sectorGuidance.progress01 * (tr ? tr.totalLen : 400)) / Math.max(0.25, worldScale);
    } else {
      agent.lastTrailProgM = agent.z;
    }

    let desiredYaw = agent.yaw;
    let speedLimitFactor = 1.0;
    let isToeSide = true;
    let emergencyBrake = false;
    const fatigueDecay = agent.fatigue > 0.65 ? (agent.fatigue - 0.65) * 0.65 : 0;

    if (!isPlayer) {
    // 1. Trigger Blind-Crest Hesitation for Beginners arriving at convex steep pitch roll-over
    const inCrestBand = this.sectorTerrain
      ? agent.z > -160 && agent.z < 120
      : agent.z > -18 && agent.z < 5;
    const curRunId = agent.runsCompleted ?? 1;
    const crestPauseThresh = -0.35 + (this.factors.recklessness - 1.0) * 0.85;
    if (
      agent.archetype === 'beginner' &&
      inCrestBand &&
      agent.lastCrestPauseRun < curRunId &&
      Math.sin(agent.id * 12.7 + this.simTime * 0.1) > crestPauseThresh
    ) {
      let convexCrestOk = !this.sectorTerrain && slopeDeg > 19.5;
      if (this.sectorTerrain) {
        const aheadX = agent.x + Math.sin(agent.yaw) * (9 * worldScale);
        const aheadZ = agent.z + Math.cos(agent.yaw) * (9 * worldScale);
        const slopeAhead = this.getSlopeDegAt(aheadX, aheadZ);
        convexCrestOk = slopeAhead >= 19.5 && (slopeDeg > 19.5 || slopeAhead - slopeDeg >= 3.0);
      }
      if (convexCrestOk) {
        agent.lastCrestPauseRun = curRunId;
        agent.state = 'hesitating';
        agent.stateTimer = 2.6 + (1 - agent.skill) * 3.2;
        agent.fear = clamp(Math.max(agent.fear, 0.78), 0, 1);
        return;
      }
    }

    // 2. Trigger Bonded Friend Group Waiting Behavior or fatigued trail-edge breather rests
    const nearRunEdge = sectorGuidance
      ? sectorGuidance.distFromCenter > sectorGuidance.halfWidth * 0.48
      : trail.outsidePisteDist !== undefined
        ? trail.outsidePisteDist > -trail.corridorHalfWidth * 0.55
        : Math.abs(agent.x - trail.nearestCenterX) > trail.corridorHalfWidth * 0.45;
    if (
      agent.archetype === 'group_member' &&
      (agent.lastGroupWaitRun ?? 0) < curRunId &&
      agent.z > -150 &&
      agent.z < 200 &&
      (!sectorGuidance || sectorGuidance.progress01 < 0.84)
    ) {
      if (this.shouldWaitForFriend(agent) && nearRunEdge) {
        agent.lastGroupWaitRun = curRunId;
        agent.state = 'waiting_friend';
        agent.stateTimer = 4.2;
        return;
      }
    }
    if (
      agent.groupId === 0 &&
      agent.archetype !== 'snake_leader' &&
      agent.fatigue > 0.88 &&
      agent.z > -40 &&
      agent.z < 180 &&
      nearRunEdge
    ) {
      agent.state = 'resting';
      agent.stateTimer = 2.6;
      return;
    }

    // 3. Path History Recording for Snake Instructors (worldScale-aware; reset on large discontinuity)
    if (agent.archetype === 'snake_leader') {
      const lastIdx = (agent.pathHead - 2 + PATH_HISTORY_LEN) % PATH_HISTORY_LEN;
      const lx = agent.pathHistory[lastIdx];
      const lz = agent.pathHistory[lastIdx + 1];
      const jumpDist = Math.hypot(agent.x - lx, agent.z - lz);
      const snakeStep = 1.2 * Math.max(0.45, worldScale);
      if (jumpDist > 25 * Math.max(0.5, worldScale)) {
        const dirX = sectorGuidance ? sectorGuidance.tangentX : Math.sin(agent.yaw);
        const dirZ = sectorGuidance ? sectorGuidance.tangentZ : Math.cos(agent.yaw);
        this.seedPathHistoryBehind(agent, dirX, dirZ, snakeStep);
      } else if (jumpDist > snakeStep) {
        agent.pathHistory[agent.pathHead] = agent.x;
        agent.pathHistory[agent.pathHead + 1] = agent.z;
        agent.pathHead = (agent.pathHead + 2) % PATH_HISTORY_LEN;
      }
    }

    // 4. Compute Desired Heading (`desiredYaw`) from Trail Guidance / Y-Junction Blend + Stigmergy + Corral Aim
    desiredYaw = 0;
    const nearTrees = trail.islandMask > 0.05 || (trail.outsidePisteDist ?? -20) > -16;
    const visRaw = this.conditions.snapshot.currentPoint.visibilityContrast;
    const localContrast = clamp(visRaw + (nearTrees ? 0.26 : 0), 0.18, 1.0);
    const maxSightDist = 16 + 22 * localContrast;

    let branchCenterX = 0;
    let centerAtLook = 0;
    if (!sectorGuidance) {
      branchCenterX =
        agent.trailChoice === 'west'
          ? getWestTrailCenterX(agent.z + 18)
          : getEastTrailCenterX(agent.z + 18);
      const trunkCenterX = getTrailInfo(agent.x, agent.z + 18).nearestCenterX;
      const tMerge = clamp((agent.z + 96) / 34, 0, 1);
      const sMerge = tMerge * tMerge * (3 - 2 * tMerge);
      centerAtLook = branchCenterX + (trunkCenterX - branchCenterX) * sMerge;
    }

    if (
      agent.archetype === 'beginner' ||
      agent.archetype === 'carver' ||
      agent.archetype === 'freestyler' ||
      agent.archetype === 'patrol' ||
      agent.archetype === 'group_member'
    ) {
      const lookDirX = sectorGuidance ? sectorGuidance.tangentX : 0;
      const lookDirZ = sectorGuidance ? sectorGuidance.tangentZ : 1;
      const sideX = lookDirZ;
      const sideZ = -lookDirX;
      const aheadDist = (6.5 + 8.0 * localContrast) * worldScale;
      const probeLat = 7.5 * worldScale;
      const ax = agent.x + lookDirX * aheadDist;
      const az = agent.z + lookDirZ * aheadDist;
      this.snowField.sampleHazardAndPowderInto(ax, az, this.scratchProbeC);
      this.snowField.sampleHazardAndPowderInto(ax + sideX * probeLat, az + sideZ * probeLat, this.scratchProbeL);
      this.snowField.sampleHazardAndPowderInto(ax - sideX * probeLat, az - sideZ * probeLat, this.scratchProbeR);
      const sCenter = this.scratchProbeC;
      const sLeft = this.scratchProbeL;
      const sRight = this.scratchProbeR;

      const stigmergySensitivity = agent.archetype === 'beginner' ? 1.35 : 0.72;
      if (sCenter.hazardCost > 0.24) {
        const diffLeft = sCenter.hazardCost - sLeft.hazardCost;
        const diffRight = sCenter.hazardCost - sRight.hazardCost;
        if (diffLeft > 0.05 || diffRight > 0.05) {
          const shift = diffLeft > diffRight ? 0.08 : -0.08;
          agent.laneBias = clamp(agent.laneBias + shift * stigmergySensitivity * dt * 10, -0.86, 0.86);
        }
      }
      if (visRaw < 0.38 && !nearTrees && (agent.archetype === 'beginner' || agent.archetype === 'carver')) {
        agent.laneBias = clamp(agent.laneBias + (agent.laneBias >= 0 ? 1 : -1) * 0.025 * dt * 10, -0.86, 0.86);
      }
      if (agent.archetype === 'carver' && this.factors.powderAffinity > 0.56) {
        const powDiff = sLeft.powder - sRight.powder;
        if (Math.abs(powDiff) > 0.04) {
          const pull = (this.factors.powderAffinity - 0.55) * 0.16;
          agent.laneBias = clamp(agent.laneBias + (powDiff > 0 ? pull : -pull) * dt * 10, -0.86, 0.86);
        }
      }
      agent.fear = clamp(0.14 + (slopeDeg / 32) * 0.42 + sCenter.hazardCost * (1 - agent.skill) * 0.55, 0, 1);
    } else {
      if (agent.archetype === 'tucker' && this.factors.powderAffinity > 0.56) {
        const lookDirX = sectorGuidance ? sectorGuidance.tangentX : 0;
        const lookDirZ = sectorGuidance ? sectorGuidance.tangentZ : 1;
        const sideX = lookDirZ;
        const sideZ = -lookDirX;
        const ax = agent.x + lookDirX * (10 * worldScale);
        const az = agent.z + lookDirZ * (10 * worldScale);
        const tuckLat = 8.0 * worldScale;
        this.snowField.sampleHazardAndPowderInto(ax + sideX * tuckLat, az + sideZ * tuckLat, this.scratchProbeL);
        this.snowField.sampleHazardAndPowderInto(ax - sideX * tuckLat, az - sideZ * tuckLat, this.scratchProbeR);
        const sLeft = this.scratchProbeL;
        const sRight = this.scratchProbeR;
        const powDiff = sLeft.powder - sRight.powder;
        if (Math.abs(powDiff) > 0.04) {
          const pull = (this.factors.powderAffinity - 0.55) * 0.24;
          agent.laneBias = clamp(agent.laneBias + (powDiff > 0 ? pull : -pull) * dt * 10, -0.86, 0.86);
        }
      }
      agent.fear = clamp(0.05 + (snow.ice > 0.65 ? 0.22 : 0), 0, 1);
    }

    // Base lane target
    const targetLaneX =
      agent.z > 205
        ? LIFT_BASE_X - 4.0 + agent.laneBias * 6.0 // funnel into Base Chairlift Corral Plaza
        : centerAtLook + agent.laneBias * trail.corridorHalfWidth * 0.82;

    let handledBySnakeFollow = false;
    if (agent.archetype === 'snake_kid' && agent.leaderId >= 0) {
      const leader = this.agents[agent.leaderId];
      const sameRun = !this.sectorTerrain || (leader && leader.assignedTrailIdx === agent.assignedTrailIdx);
      if (
        leader &&
        sameRun &&
        (leader.state === 'skiing' || leader.state === 'hockey_stop' || leader.state === 'hesitating')
      ) {
        const kidRank = agent.id - agent.leaderId; // 1..5
        const ringSamplesBack = clamp(kidRank * 2, 2, PATH_HISTORY_LEN / 2 - 1);
        const rIdx = (leader.pathHead - ringSamplesBack * 2 + PATH_HISTORY_LEN) % PATH_HISTORY_LEN;
        const followX = leader.pathHistory[rIdx];
        const followZ = leader.pathHistory[rIdx + 1];
        const dxF = followX - agent.x;
        const dzF = followZ - agent.z;
        const distF = Math.hypot(dxF, dzF);
        const downTx = sectorGuidance ? sectorGuidance.tangentX : 0;
        const downTz = sectorGuidance ? sectorGuidance.tangentZ : 1;
        const aheadDot = dxF * downTx + dzF * downTz;
        const maxFollowWorld = 42 * Math.max(0.5, worldScale);
        if (distF > 0.3 && distF < maxFollowWorld && aheadDot > -1.2 * Math.max(0.5, worldScale)) {
          desiredYaw = Math.atan2(dxF, dzF);
          const gapMeters = distF / Math.max(0.45, worldScale);
          agent.targetSpeed = clamp(leader.speed + (gapMeters - 1.8) * 1.4, 3.5, 13.5);
          handledBySnakeFollow = true;
        }
      }
    }

    const approach = sectorGuidance && !isPlayer && !this.sectorTerrain?.spec.mappedTransfer
      ? this.liftApproach(agent, agent.assignedTrailIdx ?? 0, sectorGuidance.progress01) : undefined;
    const turn = sectorGuidance && !approach && !isPlayer
      ? this.requiredLiftTurn(agent, sectorGuidance.progress01) : undefined;
    const turnDistance = turn && this.sectorTerrain && sectorGuidance
      ? (turn.progress - sectorGuidance.progress01) * this.sectorTerrain.compiledTrails[agent.assignedTrailIdx!].totalLen : Infinity;
    const liningUp = turn && Math.abs(turnDistance) <= 30 * worldScale;
    if (liningUp && !agent.airborne) {
      const sector = this.sectorTerrain!;
      const width = Math.min(sectorGuidance!.halfWidth, sector.compiledTrails[turn.targetTrail].spec.halfWidth);
      const distance = Math.hypot(agent.x - turn.x, agent.z - turn.z);
      // A mapped junction can sit inside a lift terminal footprint (e.g. a summit connector).
      // Advance onto the outgoing run past the terminal and skate cleanly around the booth.
      const blockingTerm = this.terminals.find(t => t.contains(turn, 0.5));
      if (blockingTerm && (Math.abs(turnDistance) <= Math.max(width, 6 * worldScale) || sectorGuidance!.progress01 >= 0.99 || agent.terminalContact)) {
        const nextTrail = sector.compiledTrails[turn.targetTrail];
        let targetProg = sector.sampleTrailGuidance(turn.targetTrail, turn.x, turn.z, 0).progress01;
        let target = sector.samplePointAtProgress(turn.targetTrail, targetProg);
        const step = 3 * worldScale / Math.max(1e-3, nextTrail.totalLen);
        while (targetProg < 1 && blockingTerm.contains(target, 2)) {
          targetProg = Math.min(1, targetProg + step);
          target = sector.samplePointAtProgress(turn.targetTrail, targetProg);
        }
        agent.assignedTrailIdx = turn.targetTrail;
        agent.lastJunctionId = turn.junctionId;
        agent.lastTrailSeg = undefined;
        agent.terminalContact = undefined;
        agent.stationDetour = blockingTerm.bypass(agent.x, agent.z, target, agent.yaw);
        agent.pendingTrailEntry = targetProg;
        return;
      }
      // The two surveyed pistes overlap around their common vertex. Riders
      // may enter the outgoing piste side by side anywhere inside that overlap.
      if (Math.abs(turnDistance) <= width && distance <= Math.max(width, turn.radius)) {
        agent.assignedTrailIdx = turn.targetTrail;
        agent.lastJunctionId = turn.junctionId;
        agent.lastTrailSeg = undefined;
        return;
      }
      if ((agent.stationDetour || (agent.terminalContact && this.simTime - agent.terminalContact.since >= 1.0)) &&
          this.stepStationDetour(agent, dt, sectorGuidance!, worldScale)) {
        return;
      }
      if (turnDistance <= width || sectorGuidance!.progress01 >= 0.999) {
        this.skateToward(agent, turn, dt, worldScale);
        return;
      }
    }
    if (sectorGuidance && !approach && !liningUp && !isPlayer && !this.sectorTerrain?.spec.mappedTransfer &&
        !this.isIsolatedCourseRide() && sectorGuidance.progress01 >= 0.999) {
      if (this.sectorTerrain && this.agents.length > 16 &&
          this.recoverDeadEndCrowdAgent(agent, this.sectorTerrain, agent.assignedTrailIdx ?? 0, agent.x, agent.z, false)) {
        return;
      }
      agent.state = 'route_complete';
      agent.speed = agent.vx = agent.vz = 0;
      return;
    }

    if (handledBySnakeFollow && !liningUp) {
      agent.speedCheckActive = false;
    } else {
      const inPlaza = sectorGuidance ? sectorGuidance.progress01 > 0.90 : agent.z > 215;
      const gladeSeeking =
        (agent.archetype === 'mogulist' || agent.archetype === 'tucker') &&
        !agent.inBaseApproach &&
        !inPlaza &&
        (visRaw < 0.48 || curPtF.summitWindKmh >= 40 || this.conditions.snapshot.overrides.overnightFreshCm >= 12);
      if (gladeSeeking) {
        const edgeSide = agent.laneBias >= 0 ? 1 : -1;
        agent.laneBias = edgeSide * clamp(Math.abs(agent.laneBias) + dt * 0.24, 0.90, 1.12);
      }
      const equipCadenceMod =
        agent.equipment === 'snowboard'
          ? agent.archetype === 'mogulist'
            ? 0.52
            : 0.78
          : 1.0;
      let terrainCadenceMod: number;
      if (agent.archetype === 'mogulist') {
        const techDemand = Math.max(
          clamp((bumpRelief - 0.07) / 0.16, 0, 1),
          clamp((slopeDeg - 17.0) / 8.5, 0, 1),
          gladeSeeking ? 0.85 : 0,
        );
        terrainCadenceMod = 0.46 + 0.54 * techDemand;
      } else {
        const bumpMod =
          agent.equipment === 'ski' && bumpRelief > 0.14 && slopeDeg > 15
            ? 1 + clamp((bumpRelief - 0.14) * 0.85, 0, 0.20)
            : 1.0;
        const steepMod =
          slopeDeg > 22 ? 1 + clamp((slopeDeg - 22) / 32, 0, 0.22) : slopeDeg < 10 ? 0.82 : 1.0;
        terrainCadenceMod = bumpMod * steepMod;
      }
      let checkTarget = 0;
      if (!inPlaza && agent.archetype !== 'tucker' && agent.archetype !== 'snake_kid') {
        const aheadCheckX = agent.x + Math.sin(agent.yaw) * (8.5 * worldScale);
        const aheadCheckZ = agent.z + Math.cos(agent.yaw) * (8.5 * worldScale);
        const slopeAheadCheck = this.getSlopeDegAt(aheadCheckX, aheadCheckZ);
        const rollOverCheck =
          slopeAheadCheck >= 20.0 && slopeAheadCheck - slopeDeg >= 3.0
            ? clamp((slopeAheadCheck - 19.0) / 8.0, 0.30, 0.90)
            : 0;
        const hasMergeTraffic = prevNearestTtc < 6.5;
        const mergeCheck = hasMergeTraffic
          ? this.sectorTerrain
            ? this.sectorTerrain.findJunctionAt(agent.x, agent.z, 1.35)
              ? 0.65
              : 0
            : agent.z >= -102 && agent.z <= -56
              ? 0.45
              : 0
          : 0;
        let slowCheck = 0;
        for (let oi = 0; oi < this.obstacles.length; oi++) {
          const o = this.obstacles[oi];
          if (o.type === 'slow_sign' && Math.hypot(agent.x - o.x, agent.z - o.z) < o.radius * Math.max(0.55, worldScale)) {
            slowCheck = 0.80;
            break;
          }
        }
        checkTarget = Math.max(rollOverCheck, mergeCheck, slowCheck);
      }
      const prevCheck = agent.id >= 0 && agent.id < MAX_SKIERS ? this.speedCheckBlend[agent.id] : 0;
      const checkRate = checkTarget > prevCheck ? 3.2 : 1.8;
      const checkVal = clamp(prevCheck + (checkTarget - prevCheck) * clamp(dt * checkRate, 0, 1), 0, 1);
      if (agent.id >= 0 && agent.id < MAX_SKIERS) {
        this.speedCheckBlend[agent.id] = checkVal;
      }
      agent.speedCheckActive = checkVal > 0.22;
      if (checkVal > 0.05) {
        terrainCadenceMod *= 1 + checkVal * 1.10;
      }
      const powCadenceMod = snow.powder > 0.32 ? 0.88 : 1.0;
      const speedCadenceMod = 0.65 + 0.35 * clamp(agent.speed / 9.5, 0.25, 1.0);
      agent.turnPhase +=
        dt *
        agent.turnFreq *
        equipCadenceMod *
        terrainCadenceMod *
        powCadenceMod *
        speedCadenceMod *
        worldCadenceScale *
        Math.PI *
        2;
      const slopeAmpMod =
        inPlaza ? 0.22 : slopeDeg < 9 ? 0.58 : slopeDeg > 22 ? 1 + clamp((slopeDeg - 22) / 28, 0, 0.24) : 1.0;
      const effTurnAmp = agent.turnAmp * slopeAmpMod * (checkVal > 0.05 ? 1 - checkVal * 0.22 : 1.0);
      const turnWave = computeAsymmetricTurnWave(agent.turnPhase, agent.skill, agent.archetype);
      let carveOscillation =
        agent.archetype === 'tucker'
          ? Math.sin(agent.turnPhase) * Math.min(effTurnAmp, 0.18)
          : turnWave * effTurnAmp;

      if (sectorGuidance) {
        let aimX: number;
        let aimZ: number;
        if (approach) {
          aimX = approach.queueFrontX;
          aimZ = approach.queueFrontZ;
        } else if (liningUp) {
          aimX = turn.x;
          aimZ = turn.z;
          carveOscillation = 0;
        } else {
          const lTx = sectorGuidance.lookTangentX ?? sectorGuidance.tangentX;
          const lTz = sectorGuidance.lookTangentZ ?? sectorGuidance.tangentZ;
          const lRx = sectorGuidance.lookRightX ?? sectorGuidance.rightX;
          const lRz = sectorGuidance.lookRightZ ?? sectorGuidance.rightZ;
          const cornerCos = clamp(sectorGuidance.tangentX * lTx + sectorGuidance.tangentZ * lTz, 0, 1);
          const chordDx = sectorGuidance.lookX - agent.x;
          const chordDz = sectorGuidance.lookZ - agent.z;
          const chordLen = Math.hypot(chordDx, chordDz);
          const slopeLatGate = clamp((slopeDeg - 6.5) / 6.0, 0.32, 1.0);
          const refChord = this.sectorTerrain?.spec.networkElevation ? 13.0 * Math.max(0.15, worldScale) : 13.0;
          const latScale =
            (0.22 + 0.78 * cornerCos * cornerCos) * clamp(chordLen / refChord, 0.18, 1.0) * slopeLatGate;
          const maxLatMult = gladeSeeking ? 1.14 : 0.88;
          const rawLat = agent.laneBias * sectorGuidance.halfWidth * maxLatMult * latScale;
          const minLatFloor = this.sectorTerrain?.spec.networkElevation ? 1.8 * Math.max(0.15, worldScale) : 1.8;
          const maxLat = Math.max(minLatFloor, Math.min(sectorGuidance.halfWidth * maxLatMult, chordLen * 0.56));
          const latOff = clamp(rawLat, -maxLat, maxLat);
          aimX = sectorGuidance.lookX + lRx * latOff;
          aimZ = sectorGuidance.lookZ + lRz * latOff;
          carveOscillation *= 0.30 + 0.70 * cornerCos;
        }
        const baseYaw = Math.atan2(aimX - agent.x, aimZ - agent.z);
        desiredYaw = wrapAngle(baseYaw + carveOscillation);
      } else {
        const lanePullGain = agent.turnFreq < 0.34 ? 0.025 : 0.032;
        const lanePullYaw = clamp((targetLaneX - agent.x) * lanePullGain, -0.68, 0.68);
        desiredYaw = lanePullYaw + carveOscillation;
      }

      if (agent.skill > 0.50 && (bumpRelief > 0.12 || (agent.archetype === 'mogulist' && bumpRelief > 0.05))) {
        const crossGrad = snow.mogulGradX * Math.cos(agent.yaw) - snow.mogulGradZ * Math.sin(agent.yaw);
        const isMog = agent.archetype === 'mogulist';
        const eqSteer = isMog
          ? agent.equipment === 'ski' ? 0.36 : 0.24
          : agent.equipment === 'ski' ? 0.12 : 0.08;
        const maxDeflect = isMog ? 0.32 : 0.14;
        desiredYaw = wrapAngle(desiredYaw - clamp(crossGrad * eqSteer * agent.skill, -maxDeflect, maxDeflect));
      }
    }

    // Trail Edge Guardrail Force (never steer up rocky cliffs outside trail; mogulists/tuckers allow glade skirts!)
    const gladeGuardMult =
      (agent.archetype === 'mogulist' || agent.archetype === 'tucker') &&
      (visRaw < 0.48 || curPtF.summitWindKmh >= 40 || this.conditions.snapshot.overrides.overnightFreshCm >= 12)
        ? 1.18
        : 0.90;
    let outsideGuardrail = false;
    if (sectorGuidance) {
      const guardProgressCap = this.sectorTerrain?.spec.networkElevation ? 0.985 : 0.88;
      const baseGuardMargin = this.sectorTerrain?.spec.networkElevation ? 24 * Math.min(1, worldScale) : 24;
      if (
        !agent.inBaseApproach &&
        sectorGuidance.progress01 < guardProgressCap &&
        agent.z < this.lift.baseZ - baseGuardMargin &&
        sectorGuidance.distFromCenter > sectorGuidance.halfWidth * gladeGuardMult
      ) {
        const recX = sectorGuidance.centerX * 0.62 + sectorGuidance.lookX * 0.38;
        const recZ = sectorGuidance.centerZ * 0.62 + sectorGuidance.lookZ * 0.38;
        desiredYaw = Math.atan2(recX - agent.x, recZ - agent.z);
        agent.laneBias *= Math.max(0, 1 - dt * 2.5);
        outsideGuardrail = true;
      }
    } else if (agent.z < 220 && Math.abs(agent.x - centerAtLook) > trail.corridorHalfWidth * gladeGuardMult) {
      const inwardSign = agent.x > centerAtLook ? -1 : 1;
      desiredYaw = inwardSign * 0.58;
      agent.laneBias *= Math.max(0, 1 - dt * 2.5);
      outsideGuardrail = true;
    }

    // Obstacle Avoidance: Safety Nets, Lift Pylons, Snowcat Groomer, and SLOW signs
    speedLimitFactor = 1.0;
    const obsScale = Math.max(0.55, worldScale);
    for (const obs of this.obstacles) {
      const dx = agent.x - obs.x;
      const dz = agent.z - obs.z;
      const d = Math.hypot(dx, dz);
      if (obs.type === 'slow_sign' && d < obs.radius * obsScale) {
        const reckShift = this.factors.recklessness - 1.0;
        const obedience =
          agent.archetype === 'tucker'
            ? clamp(0.62 + reckShift * 0.42 + (1 - agent.skill) * 0.08, 0.50, 0.90)
            : agent.archetype === 'beginner' || agent.archetype === 'snake_kid' || agent.archetype === 'snake_leader'
              ? clamp(0.60 + reckShift * 0.12, 0.52, 0.72)
              : agent.archetype === 'patrol'
                ? 0.62
                : clamp(0.64 + reckShift * 0.22 + (1 - agent.skill) * 0.06, 0.54, 0.80);
        speedLimitFactor = Math.min(speedLimitFactor, obedience);
      } else if (obs.type === 'safety_net' && d < 12.0 * obsScale && (this.sectorTerrain || dz < 4.0 * obsScale)) {
        // Steer inward toward trail centerline near piste edges so riders never veer into off-piste trees
        const netNormalX = Math.sin(obs.yaw);
        const centerRefX = sectorGuidance ? sectorGuidance.centerX : trail.nearestCenterX;
        const nearOuterEdge = Math.abs(obs.x - centerRefX) > trail.corridorHalfWidth * 0.35;
        const lateralPush = nearOuterEdge
          ? centerRefX >= obs.x
            ? 0.88
            : -0.88
          : dx >= 0
            ? 0.85
            : -0.85;
        desiredYaw += lateralPush * clamp((12 * obsScale - d) / (8 * obsScale), 0, 1.4) + netNormalX * 0.1;
        speedLimitFactor = Math.min(speedLimitFactor, 0.78);
      }
    }

    if (!isPlayer && !agent.airborne && !this.sectorTerrain?.spec.mappedTransfer && sectorGuidance &&
        this.stepStationDetour(agent, dt, sectorGuidance, worldScale)) return;

    const terminalLookahead = Math.max(6, agent.speed * worldScale * 1.5);
    for (const terminal of this.terminals) {
      const steer = terminal.avoidance(agent.x, agent.z, desiredYaw, terminalLookahead);
      if (steer) {
        desiredYaw += steer;
        speedLimitFactor = Math.min(speedLimitFactor, 0.65);
      }
    }
    const pylonRange = 8.0 * obsScale;
    for (const pylon of this.liftPylons) {
      const dx = agent.x - pylon.x;
      const dz = agent.z - pylon.z;
      const d = Math.hypot(dx, dz);
      if (d < pylonRange && dz < 2.0 * obsScale) {
        desiredYaw += (dx >= 0 ? 1 : -1) * clamp((pylonRange - d) / (4.5 * obsScale), 0, 1.2);
      }
    }

    if (this.snowcat.active) {
      const catRange = 19.0 * obsScale;
      const dx = agent.x - this.snowcat.x;
      const dz = agent.z - this.snowcat.z;
      const d = Math.hypot(dx, dz);
      if (d < catRange && dz < 6.0 * obsScale) {
        desiredYaw += (dx >= 0 ? 1 : -1) * clamp((catRange - d) / (8 * obsScale), 0, 1.25);
        speedLimitFactor = Math.min(speedLimitFactor, 0.72);
      }
    }

    if (snow.breakableCrust > 0.32 && agent.skill < 0.78 && !agent.airborne) {
      desiredYaw +=
        Math.sin(this.simTime * 11.3 + agent.id * 3.7) * snow.breakableCrust * (0.85 - agent.skill) * 0.22;
    }

    // Spatial-hash tree-trunk slalom avoidance in glades & piste edges
    this.forestHash.computeAvoidanceInto(
      agent.x,
      agent.z,
      agent.vx * worldScale,
      agent.vz * worldScale,
      0.85,
      0.45 * Math.max(0.55, worldScale),
      this.scratchTreeAvoid,
    );
    if (Math.abs(this.scratchTreeAvoid.steerYawDelta) > 0.005) {
      desiredYaw = wrapAngle(desiredYaw + this.scratchTreeAvoid.steerYawDelta);
      speedLimitFactor = Math.min(speedLimitFactor, this.scratchTreeAvoid.speedScale);
    }

    const followingLap = this.followsReturnRun(agent.assignedTrailIdx);
    const junc = this.sectorTerrain?.findJunctionAt(agent.x, agent.z);
    if (junc && !liningUp && !followingLap && !isPlayer && this.sectorTerrain && sectorGuidance && agent.lastJunctionId !== junc.id) {
      const current = agent.assignedTrailIdx ?? 0;
      const course = this.sectorTerrain.compiledTrails[current];
      const branch = junc.branches.find(item => item.trailIdx === current);
      let exits = junc.exits.filter(item => item.fromTrailIdx === current);
      if (branch && course && exits.length && Math.abs(branch.progress01 - sectorGuidance.progress01) * course.totalLen <= 8 * worldScale) {
        agent.lastJunctionId = junc.id;
        let mustSwitch = false;
        if (this.sectorTerrain.spec.networkElevation) {
          const routes = this.sectorTerrain.routesToOpenLifts(this.crowdOpenLiftMask());
          // Compare the route after passing this junction in either direction.
          const stay = remainingTrailChanges(routes, current, branch.progress01, true);
          const costs = exits.map(e => remainingTrailChanges(routes, e.trailIdx, e.progress01, true));
          if (Number.isFinite(stay) || costs.some(Number.isFinite)) exits = exits.filter((_, i) => Number.isFinite(costs[i]));
          mustSwitch = !Number.isFinite(stay) && costs.some(Number.isFinite);
        }
        const leader = agent.leaderId >= 0 ? this.agents[agent.leaderId] : undefined;
        let next = leader && leader.lastJunctionId === junc.id && exits.some(item => item.trailIdx === leader.assignedTrailIdx)
          ? leader.assignedTrailIdx : undefined;
        if (mustSwitch && next === undefined) next = exits[0].trailIdx;
        if (next === undefined && agent.archetype !== 'snake_kid') {
          const cautious = agent.fatigue > 0.52 || agent.fear > 0.45 || agent.archetype === 'beginner';
          let score = this.scoreTrailForArchetype(agent.archetype, current, agent) + (cautious ? 0.35 : 0.80);
          if (cautious || ((agent.id * 17 + junc.id * 31) % 10) < 6) {
            for (const exit of exits) {
              const alternative = this.scoreTrailForArchetype(agent.archetype, exit.trailIdx, agent);
              if (alternative > score) { score = alternative; next = exit.trailIdx; }
            }
          }
        }
        if (next !== undefined) {
          agent.assignedTrailIdx = next;
          agent.lastTrailSeg = undefined;
        }
      }
    }

    // 5. Sightline Asymmetry (widen merge cross-scan by +20°; cap speed at real OSM junctions)
    const inMergeZone = this.sectorTerrain ? Boolean(junc) : agent.z >= -102 && agent.z <= -48;
    if (junc) {
      speedLimitFactor = Math.min(speedLimitFactor, 0.88);
    }
    const coneHalfDeg = (agent.archetype === 'tucker' ? 35 : 55) + (inMergeZone ? 20 : 0);
    const fovCos = Math.cos((coneHalfDeg * Math.PI) / 180);
    const fwdX = Math.sin(agent.yaw);
    const fwdZ = Math.cos(agent.yaw);
    const yawDeltaPreview = wrapAngle(desiredYaw - agent.yaw);
    const turnSign = Math.abs(yawDeltaPreview) > 0.04 ? Math.sign(yawDeltaPreview) : Math.sign(agent.carveLean);
    isToeSide =
      agent.equipment !== 'snowboard'
        ? true
        : (agent.stance === 'regular' && turnSign > 0) || (agent.stance === 'goofy' && turnSign < 0);
    const sightOffset =
      agent.equipment === 'snowboard'
        ? (agent.stance === 'regular' ? -1 : 1) * (isToeSide ? 0.16 : 0.34)
        : 0;
    const sightFwdX = Math.sin(agent.yaw + sightOffset);
    const sightFwdZ = Math.cos(agent.yaw + sightOffset);

    let bestTtc = 99;
    let avoidSteer = 0;
    emergencyBrake = false;
    let triggerWipeout = false;

    const bubbleScale = Math.max(0.55, worldScale);
    const maxSightWorld = maxSightDist * Math.max(0.45, worldScale);
    const minDistWorld = 0.01 * worldScale;
    const sepRad = 1.18 * bubbleScale;
    const ttcBubble = 1.80 * bubbleScale;
    const brakeBubble = 0.82 * bubbleScale;
    const occMinDist = 8.0 * Math.max(0.5, worldScale);

    // Unified trail cross-axis (+latAxis matches +laneBias on both sector trails & default bowl)
    const alongAxisX = sectorGuidance ? sectorGuidance.tangentX : 0;
    const alongAxisZ = sectorGuidance ? sectorGuidance.tangentZ : 1;
    const latAxisX = sectorGuidance ? sectorGuidance.rightX : 1;
    const latAxisZ = sectorGuidance ? sectorGuidance.rightZ : 0;
    const curCenterX = sectorGuidance ? sectorGuidance.centerX : centerAtLook;
    const curCenterZ = sectorGuidance ? sectorGuidance.centerZ : agent.z;
    const curHalfW = Math.max(6, sectorGuidance ? sectorGuidance.halfWidth : trail.corridorHalfWidth);
    const curNormLat = clamp(
      ((agent.x - curCenterX) * latAxisX + (agent.z - curCenterZ) * latAxisZ) / curHalfW,
      -1,
      1,
    );
    const latYawSign = latAxisX * fwdZ - latAxisZ * fwdX >= 0 ? 1 : -1;

    // Penalize passing off the outside boundary when inner trail width is free
    let plusSideCost = curNormLat > 0.55 ? (curNormLat - 0.55) * 4.5 : 0;
    let minusSideCost = curNormLat < -0.55 ? (-curNormLat - 0.55) * 4.5 : 0;
    let aheadBlockerCount = 0;
    let urgentPass = 0;

    const scanCx = clamp(Math.floor((agent.x + sightFwdX * maxSightWorld * 0.35) / 10) + 32, 0, 63);
    const scanCz = clamp(Math.floor((agent.z + sightFwdZ * maxSightWorld * 0.35) / 10) + 32, 0, 63);
    const scanRad = clamp(Math.ceil((maxSightWorld * 0.68 + sepRad) / 10), 2, 3);
    const gxMin = Math.max(0, scanCx - scanRad);
    const gxMax = Math.min(63, scanCx + scanRad);
    const gzMin = Math.max(0, scanCz - scanRad);
    const gzMax = Math.min(63, scanCz + scanRad);

    for (let gz = gzMin; gz <= gzMax; gz++) {
      const rowOff = gz * 64;
      for (let gx = gxMin; gx <= gxMax; gx++) {
        for (let otherIdx = this.gridHead[rowOff + gx]; otherIdx >= 0; otherIdx = this.gridNext[otherIdx]) {
          const other = this.agents[otherIdx];
          if (other.id === agent.id || other.state === 'riding_lift' || other.state === 'queued' ||
              ((other.airborne || agent.airborne) && Math.abs(other.y - agent.y) > 1.65)) continue;
          if (other.groupId !== 0 && other.groupId === agent.groupId && agent.archetype === 'snake_kid' && other.id === agent.leaderId) {
            continue;
          }

          const rx = other.x - agent.x;
          const rz = other.z - agent.z;
          const dist = Math.hypot(rx, rz);
          if (dist > maxSightWorld || dist < minDistWorld) continue;

          // Physical collision threshold, glancing shoulder bump & soft personal-space separation push
          if (dist < sepRad) {
            const sepPush = ((sepRad - dist) / sepRad) * 1.1;
            const sideSign = -(rx * fwdZ - rz * fwdX) >= 0 ? 1 : -1;
            avoidSteer += sideSign * sepPush;
            if (dist < 0.88 * bubbleScale && agent.archetype !== 'snake_kid') {
              const bumpRelV = Math.hypot(other.vx - agent.vx, other.vz - agent.vz);
              if (bumpRelV > 2.2) {
                avoidSteer += sideSign * 0.42;
                agent.speed = Math.max(2.0, agent.speed * (1 - 0.035 * Math.min(1.5, dt * 15)));
                agent.carveLean = clamp(agent.carveLean + sideSign * 0.14 * Math.min(1.5, dt * 15), -0.95, 0.95);
                agent.fear = clamp(agent.fear + 0.08 * Math.min(1.5, dt * 15), 0, 1);
              }
            }
          }

          const aheadAlong = rx * alongAxisX + rz * alongAxisZ;
          const dotFwd = (rx * sightFwdX + rz * sightFwdZ) / dist;
          if (dotFwd < fovCos && aheadAlong <= 0.5 * bubbleScale) continue;

          // Measure lateral congestion ahead so faster skiers choose the widest open passing corridor
          if (aheadAlong > 0.5 * bubbleScale && aheadAlong < 26 * bubbleScale) {
            const latDelta = rx * latAxisX + rz * latAxisZ;
            const isSlower = other.speed < agent.targetSpeed * 0.92 || other.state !== 'skiing';
            if (isSlower) {
              const w =
                clamp((26 * bubbleScale - aheadAlong) / (20 * bubbleScale), 0.15, 1.4) *
                clamp((agent.targetSpeed - other.speed + 2) / 6, 0.4, 1.8);
              if (latDelta >= -1.2 * bubbleScale && latDelta < 9.5 * bubbleScale) {
                plusSideCost += w;
              }
              if (latDelta <= 1.2 * bubbleScale && latDelta > -9.5 * bubbleScale) {
                minusSideCost += w;
              }
              if (Math.abs(latDelta) < 3.4 * bubbleScale) {
                aheadBlockerCount++;
                if (w > urgentPass) urgentPass = w;
              }
            }
          }

          if (other.state === 'fallen' && agent.archetype === 'patrol' && dist < 24 * worldScale) {
            // Ski Patrol proactively slows when sweeping near a fallen rider
            speedLimitFactor = Math.min(speedLimitFactor, 0.48);
          }

          if (dotFwd < fovCos) continue;

          // True closing-velocity TTC (only closing pairs trigger overtaking steer or emergency braking)
          const rvx = (other.vx - agent.vx) * worldScale;
          const rvz = (other.vz - agent.vz) * worldScale;
          const rvSq = rvx * rvx + rvz * rvz;
          const closingDot = -(rx * rvx + rz * rvz);
          if (closingDot <= 0.08 * dist || rvSq <= 0.04) continue;

          const tStar = clamp(closingDot / rvSq, 0.05, 4.0);
          const cpx = rx + rvx * tStar;
          const cpz = rz + rvz * tStar;
          const dMin = Math.hypot(cpx, cpz);

          if (dMin < ttcBubble && tStar < 3.4) {
            // Physical blind crest occlusion check across terrain roll-over (only on colliding trajectories)
            const occluded = this.sectorTerrain
              ? this.sectorTerrain.isSightlineOccluded(agent.x, agent.z, other.x, other.z, 5)
              : isSightlineOccluded(agent.x, agent.z, other.x, other.z, 5);
            if (dist > occMinDist && occluded) {
              continue;
            }
            if (tStar < bestTtc) bestTtc = tStar;
            const myProg = this.sectorTerrain && agent.lastTrailProgM !== undefined ? agent.lastTrailProgM : agent.z;
            const otherProg = this.sectorTerrain && other.lastTrailProgM !== undefined ? other.lastTrailProgM : other.z;
            const overtakingDownhill = otherProg > myProg + 0.8 && dotFwd > 0.25;
            const yieldMult = overtakingDownhill ? 1.45 : 0.92;
            const passSideBias = plusSideCost <= minusSideCost ? 1 : -1;
            const sideSign =
              overtakingDownhill && Math.abs(plusSideCost - minusSideCost) > 0.18
                ? passSideBias * latYawSign
                : cpx * fwdZ - cpz * fwdX >= 0
                  ? -1
                  : 1;
            const urgency = clamp((3.4 - tStar) / 2.6, 0, 1.5);
            avoidSteer += sideSign * urgency * 0.68 * yieldMult * (1.45 - 0.45 * this.factors.recklessness);
            const bothSidesBlocked = Math.min(plusSideCost, minusSideCost) > 1.15;
            if (overtakingDownhill && tStar < 2.2 && dMin < ttcBubble * 1.1 && bothSidesBlocked) {
              speedLimitFactor = Math.min(speedLimitFactor, 0.86);
            }
            if (
              tStar < 0.72 * (0.75 + 0.25 * this.factors.recklessness) &&
              dMin < brakeBubble &&
              (!overtakingDownhill || Math.min(plusSideCost, minusSideCost) > 1.35 || dist < 0.95 * bubbleScale)
            ) {
              emergencyBrake = true;
            }
          }
        }
      }
    }

    // Persistent proactive passing-lane shift into open left/right slope space around slower riders
    if (aheadBlockerCount > 0 && !handledBySnakeFollow && !agent.inBaseApproach && !outsideGuardrail) {
      let passSide: number;
      if (Math.abs(plusSideCost - minusSideCost) > 0.14) {
        passSide = plusSideCost < minusSideCost ? 1 : -1;
      } else if (Math.abs(agent.laneBias) > 0.08) {
        passSide = agent.laneBias >= 0 ? 1 : -1;
      } else {
        passSide = (agent.id & 1) === 0 ? 1 : -1;
      }
      const passRate =
        (agent.archetype === 'tucker' ||
        agent.archetype === 'carver' ||
        agent.archetype === 'freestyler' ||
        agent.archetype === 'mogulist' ||
        agent.archetype === 'patrol'
          ? 1.85
          : 1.05) * clamp(urgentPass, 0.35, 1.5);
      agent.laneBias = clamp(agent.laneBias + passSide * passRate * dt, -0.86, 0.86);
      const secCorner = sectorGuidance
        ? sectorGuidance.tangentX * (sectorGuidance.lookTangentX ?? sectorGuidance.tangentX) +
          sectorGuidance.tangentZ * (sectorGuidance.lookTangentZ ?? sectorGuidance.tangentZ)
        : 1;
      if (agent.speed > 7.0 && slopeDeg > 10 && secCorner > 0.70) {
        desiredYaw += passSide * latYawSign * clamp(urgentPass * 0.18, 0, 0.26);
      }
    }

    agent.nearestTtc = bestTtc;
    if (bestTtc < 3.2) {
      agent.alertLevel = emergencyBrake ? 2 : 1;
      if (!outsideGuardrail) {
        desiredYaw += clamp(avoidSteer, -0.95, 0.95);
      }
    }

    // Glare-ice edge slip wipeout probability (amplified during snowboard heelside chatter on steep ice)
    const recklessRisk = Math.pow(this.factors.recklessness, 1.35);
    const heelChatter = agent.equipment === 'snowboard' && !isToeSide ? 1.35 : 1.0;
    if (
      !triggerWipeout &&
      snow.ice > 0.62 &&
      Math.abs(agent.carveLean) > 0.62 &&
      agent.skill < 0.65 &&
      slopeDeg > 17 &&
      ((Math.sin(this.simTime * 19.3 + agent.id * 7.1) + 1) * 0.5) < dt * 0.42 * heelChatter * recklessRisk
    ) {
      triggerWipeout = true;
    }
    // High-speed mogul bucking wipeout for fatigued/less-skilled riders over tall troughs
    if (
      !triggerWipeout &&
      snow.mogulHeight > 0.36 &&
      agent.speed > 14.5 &&
      agent.archetype !== 'mogulist' &&
      agent.archetype !== 'patrol' &&
      agent.skill * (1 - 0.35 * agent.fatigue) < 0.48 &&
      ((Math.sin(this.simTime * 17.1 + agent.id * 5.3) + 1) * 0.5) < dt * 0.55 * recklessRisk
    ) {
      triggerWipeout = true;
    }

    if (triggerWipeout) {
      this.startWipeout(agent);
      return;
    }

    }

    // 6. Velocity, Slope Gravity, Braking & Hockey Stop
    let yawErr = 0;
    let yawRate = 0;
    let iceGrip = 1.0;
    if (isPlayer) {
      agent.speedCheckActive = false;
      const prevSteer = this.playerSteerSmoothed;
      this.playerSteerSmoothed +=
        (clamp(this.playerInput.steer, -1, 1) - this.playerSteerSmoothed) * clamp(dt * 11.5, 0, 1);
      const turnDirFlip =
        Math.abs(this.playerSteerSmoothed) > 0.14 &&
        Math.abs(prevSteer) > 0.04 &&
        Math.sign(this.playerSteerSmoothed) !== Math.sign(prevSteer);
      if (turnDirFlip) {
        agent.turnPhase = this.playerSteerSmoothed > 0 ? 0 : Math.PI;
      } else if (Math.abs(this.playerSteerSmoothed) > 0.08) {
        agent.turnPhase += Math.abs(this.playerSteerSmoothed) * dt * 3.2;
      }
      const pTurnSign =
        Math.abs(this.playerSteerSmoothed) > 0.05
          ? Math.sign(-this.playerSteerSmoothed)
          : Math.sign(agent.carveLean);
      isToeSide =
        agent.equipment !== 'snowboard'
          ? true
          : (agent.stance === 'regular' && pTurnSign > 0) || (agent.stance === 'goofy' && pTurnSign < 0);
      agent.state = this.playerInput.brake && agent.speed > 2.2 ? 'hockey_stop' : 'skiing';
      iceGrip = snow.ice > 0.25 ? clamp(1 - snow.ice * 0.34, 0.48, 1.0) : 1.0;
      // Speed-progressive turning: nimble low-speed pivots tapering to stable high-speed GS arcs
      const speedTurnDamp = clamp(1.06 - (agent.speed - 6.0) * 0.022, 0.64, 1.08);
      const equipPlayMod =
        agent.equipment === 'snowboard'
          ? snow.powder > 0.28
            ? 1.08
            : 0.94
          : snow.corduroy > 0.35
            ? 1.06
            : 1.0;
      const maxPlayYawRate =
        (agent.airborne ? 0.45 : this.playerInput.tuck ? 1.35 : 2.62) * iceGrip * speedTurnDamp * equipPlayMod;
      const iceChatter =
        !agent.airborne && snow.ice > 0.42 && Math.abs(this.playerSteerSmoothed) > 0.35
          ? Math.sin(this.simTime * 23.0) * snow.ice * 0.16
          : 0;
      yawRate = -this.playerSteerSmoothed * maxPlayYawRate + iceChatter;
      yawErr = yawRate * 0.25;
      agent.yaw = wrapAngle(agent.yaw + yawRate * dt);
    } else {
      if (emergencyBrake && agent.speed > 4.2) {
        if (agent.state !== 'hockey_stop' && agent.z < 224 && this.simTime - agent.lastNearMissTime > 2.5) {
          agent.lastNearMissTime = this.simTime;
          this.nearMissTimestamps.push(this.simTime);
          if (!this.seekingCrowd) this.snowField.stampTtcRisk(agent.x, agent.z, 0.85);
        }
        agent.state = 'hockey_stop';
        agent.fear = clamp(agent.fear + 0.35, 0, 1);
      } else {
        agent.state = 'skiing';
      }

      const boardGripMod = agent.equipment === 'snowboard' ? (isToeSide ? 1.10 : 0.88) : 1.0;
      iceGrip =
        snow.ice > 0.25 ? clamp((1 - snow.ice * (0.42 - agent.skill * 0.20)) * boardGripMod, 0.46, 1.0) : 1.0;
      const maxYawRate = agent.airborne
        ? 0.42
        : (agent.archetype === 'tucker' ? 1.55 : agent.archetype === 'mogulist' ? 3.85 : 2.95) *
          iceGrip *
          (1 - fatigueDecay * 0.32);
      if (!(this.sectorTerrain && agent.inBaseApproach)) {
        let refDownYaw = 0;
        if (sectorGuidance) {
          const cdx = sectorGuidance.lookX - agent.x;
          const cdz = sectorGuidance.lookZ - agent.z;
          const refDistSq = this.sectorTerrain?.spec.networkElevation ? (1.5 * Math.max(0.2, worldScale)) ** 2 : 2.25;
          refDownYaw =
            cdx * cdx + cdz * cdz > refDistSq
              ? Math.atan2(cdx, cdz)
              : Math.atan2(sectorGuidance.tangentX, sectorGuidance.tangentZ);
        }
        desiredYaw = wrapAngle(refDownYaw + clamp(wrapAngle(desiredYaw - refDownYaw), -1.24, 1.24));
      }
      yawErr = wrapAngle(desiredYaw - agent.yaw);
      yawRate = clamp(yawErr * (agent.state === 'hockey_stop' ? 5.2 : 3.4), -maxYawRate, maxYawRate);
      agent.yaw = wrapAngle(agent.yaw + yawRate * dt);
    }

    // Exact 3D normalized slope-tangent gravity: g_t = -t_y * G / hypot(1, t_y)
    const fx = Math.sin(agent.yaw);
    const fz = Math.cos(agent.yaw);
    const dzDy = -(normal.x * fx + normal.z * fz) / Math.max(0.25, normal.y);
    const invTang = 1 / Math.hypot(1, dzDy);
    const gravityAlongSki = -dzDy * GRAVITY * invTang;

    const visContrastNow = this.conditions.snapshot.currentPoint.visibilityContrast;
    const visCaution =
      agent.archetype === 'beginner' || agent.archetype === 'group_member' || agent.archetype === 'snake_kid'
        ? 0.62 + 0.38 * visContrastNow
        : agent.archetype === 'tucker' || agent.archetype === 'patrol'
          ? 0.78 + 0.22 * visContrastNow
          : 0.68 + 0.32 * visContrastNow;
    const powFloatConf = agent.equipment === 'snowboard' && snow.powder > 0.30 ? 1.06 : 1.0;
    const mogulDragScale =
      agent.archetype === 'mogulist'
        ? 0.16
        : agent.archetype === 'freestyler'
          ? 0.26
          : agent.equipment === 'snowboard'
            ? 0.75
            : 0.42;
    const mogulPenalty =
      bumpRelief > 0.08
        ? 1 - clamp((bumpRelief - 0.08) * mogulDragScale, 0, 0.28)
        : 1.0;
    const crustCaution = snow.crust > 0.38 && snow.slush < 0.06 && agent.skill < 0.7 ? 0.88 : 1.0;
    const checkSpeedCap = !isPlayer && agent.speedCheckActive ? 1 - (this.speedCheckBlend[agent.id] ?? 0) * 0.15 : 1.0;
    const returnTargetSpeed = !isPlayer && sectorGuidance && this.sectorTerrain
      ? this.sectorTerrain.mappedReturnTargetSpeed(agent.assignedTrailIdx ?? 0, sectorGuidance.progress01)
      : Infinity;
    const effTargetSpeed = isPlayer
      ? this.playerInput.tuck
        ? 24.2
        : 21.0
      : Math.min(returnTargetSpeed, agent.targetSpeed *
        speedLimitFactor *
        checkSpeedCap *
        visCaution *
        powFloatConf *
        mogulPenalty *
        crustCaution *
        (0.74 + 0.26 * this.factors.recklessness) *
        (agent.archetype === 'beginner' && slopeDeg > 20 ? 0.72 : 1.0));

    const ptW = this.conditions.snapshot.currentPoint;
    const baseYLoc = this.sectorTerrain ? this.sectorTerrain.localBaseY : 11.5;
    const spanYLoc = this.sectorTerrain ? Math.max(20, this.sectorTerrain.localSummitY - baseYLoc) : 150.5;
    const elevFrac = clamp((agent.y - baseYLoc) / spanYLoc, 0, 1);
    const relWindRad = ((ptW.windDirectionDeg ?? 235) - this.conditions.resort.downhillCompassBearingDeg) * (Math.PI / 180);
    const effAeroWindKmh = Math.max(ptW.summitWindKmh ?? 20, (ptW.windGustKmh ?? ptW.summitWindKmh ?? 20) * 0.72);
    const windMs = (effAeroWindKmh / 3.6) * (0.35 + 0.65 * elevFrac);
    const windVecX = Math.sin(relWindRad) * windMs;
    const windVecZ = -Math.cos(relWindRad) * windMs;
    const relAirVx = fx * agent.speed - windVecX;
    const relAirVz = fz * agent.speed - windVecZ;
    const relAirSpeed = Math.hypot(relAirVx, relAirVz);
    const headwindAlong = relAirVx * fx + relAirVz * fz;
    const postureCdA = isPlayer
      ? agent.state === 'hockey_stop'
        ? 1.45
        : this.playerInput.tuck
          ? 0.48
          : 0.90
      : agent.state === 'hockey_stop'
        ? 1.42
        : agent.archetype === 'tucker'
          ? 0.56
          : agent.archetype === 'beginner'
            ? 1.25
            : 0.96;
    const aeroDrag = clamp(0.0085 * postureCdA * relAirSpeed * headwindAlong, -0.6, 6.2);
    const freshDensityPct = this.conditions.snapshot.freshSnowDensityPct ?? 11;
    const densNorm = clamp((freshDensityPct - 9.5) / 10.5, -0.35, 1.0);
    const powDensityDrag =
      snow.powder > 0.12
        ? snow.powder * (densNorm >= 0 ? densNorm * 0.028 : densNorm * 0.014)
        : 0;
    const boardPowRelief = agent.equipment === 'snowboard' && snow.powder > 0.30 ? snow.powder * 0.032 : 0;
    const slushSuction = snow.slush > 0.14 && slopeDeg < 13 ? snow.slush * 0.045 * (1 - slopeDeg / 16) : 0;
    const glideDrag = Math.max(0.008, snow.friction + powDensityDrag - boardPowRelief + slushSuction) * GRAVITY * normal.y;

    const metricTurnRate = isPlayer || agent.state === 'hockey_stop' ? yawRate : yawRate / worldCadenceScale;
    let deliberateBrake = 0;
    const steepEdgeSlip =
      slopeDeg > 14.5 ? clamp((slopeDeg - 14.5) / 14.0, 0, 0.55) * Math.abs(metricTurnRate) * 0.14 : 0;
    const speedCheckSlip = !isPlayer && agent.speedCheckActive ? (this.speedCheckBlend[agent.id] ?? 0) * 0.15 : 0;
    let slipIntensity = Math.abs(metricTurnRate) * 0.22 + steepEdgeSlip + speedCheckSlip;
    if (snow.ice > 0.28) {
      slipIntensity += snow.ice * Math.abs(yawErr) * 0.38;
    }
    if (snow.crust > 0.38 && snow.slush < 0.06 && agent.skill < 0.7) {
      slipIntensity += 0.14;
    }
    let targetSlideAngle = 0;

    const brakeGain = returnTargetSpeed < Infinity ? 3.4 : 1.75;
    if (agent.equipment === 'snowboard') {
      const heelSign = agent.stance === 'regular' ? 1 : -1;
      agent.wedgeAngle = 0;
      if (agent.state === 'hockey_stop') {
        deliberateBrake = (8.8 - snow.ice * 4.8) * (0.65 + agent.skill * 0.5);
        slipIntensity = 1.25;
        targetSlideAngle = heelSign * 1.15;
      } else if (agent.archetype === 'beginner' && (slopeDeg > 17 || agent.speed > effTargetSpeed * 1.04)) {
        // Steep-pitch beginner heelside falling-leaf check & speed wash
        const excess = Math.max(0, agent.speed - effTargetSpeed);
        deliberateBrake = excess * (Math.max(2.6, brakeGain) - snow.ice * 1.45) + (slopeDeg > 17 ? 0.65 : 0);
        slipIntensity = Math.max(slipIntensity, clamp(0.42 + (slopeDeg / 26) * 0.54, 0, 1.18));
        targetSlideAngle = heelSign * (0.76 + clamp((slopeDeg - 15) / 22, 0, 0.22));
      } else if (agent.speed > effTargetSpeed) {
        deliberateBrake = (agent.speed - effTargetSpeed) * (brakeGain - snow.ice * 0.95);
        slipIntensity = Math.max(slipIntensity, clamp((agent.speed - effTargetSpeed) * 0.18, 0, 0.85));
        targetSlideAngle = heelSign * clamp((agent.speed - effTargetSpeed) * 0.09, 0, 0.42);
      }
      agent.boardSlideAngle += (targetSlideAngle - agent.boardSlideAngle) * clamp(dt * 8.5, 0, 1);
    } else {
      agent.boardSlideAngle = 0;
      if (agent.state === 'hockey_stop') {
        deliberateBrake = (8.8 - snow.ice * 4.8) * (0.65 + agent.skill * 0.5);
        slipIntensity = 1.25;
        agent.wedgeAngle = 0;
      } else if (agent.archetype === 'beginner') {
        agent.wedgeAngle = clamp(0.24 + (agent.speed / 9.0) * 0.22 + (slopeDeg / 30) * 0.16, 0.18, 0.48);
        if (agent.speed > effTargetSpeed) {
          deliberateBrake = (agent.speed - effTargetSpeed) * (Math.max(2.6, brakeGain) - snow.ice * 1.45);
          slipIntensity = Math.max(slipIntensity, clamp(0.32 + (slopeDeg / 28) * 0.52, 0, 1.1));
        }
      } else {
        agent.wedgeAngle = 0;
        if (agent.speed > effTargetSpeed) {
          deliberateBrake = (agent.speed - effTargetSpeed) * (brakeGain - snow.ice * 0.95);
          slipIntensity = Math.max(slipIntensity, clamp((agent.speed - effTargetSpeed) * 0.18, 0, 0.85));
        }
      }
    }

    const latTurnG = Math.abs(metricTurnRate) * agent.speed;
    agent.carveG = agent.airborne ? 0 : Math.hypot(latTurnG, GRAVITY * normal.y) / GRAVITY;
    if (agent.equipment === 'snowboard') {
      slipIntensity *= isToeSide ? 0.86 : 1.18;
    }
    slipIntensity += fatigueDecay * 0.48;
    const carveEff = clamp(
      agent.skill * (1 - agent.fatigue * 0.34 - fatigueDecay * 0.22) * iceGrip,
      0.14,
      0.96,
    );
    const powTurnSurf =
      agent.equipment === 'snowboard'
        ? Math.max(0.32, 1 - snow.powder * 0.68)
        : Math.max(0.78, 1 - snow.powder * 0.22);
    const boardSkidAsym =
      agent.equipment === 'snowboard' && (slopeDeg > 11 || snow.ice > 0.2) ? (isToeSide ? 0.86 : 1.16) : 1.0;
    const turnSkidDrag = clamp(
      latTurnG * (0.014 + 0.055 * (1 - carveEff)) * powTurnSurf * boardSkidAsym,
      0,
      2.35,
    );

    const mogulSlopeAlong = snow.mogulGradX * fx + snow.mogulGradZ * fz;
    const absorb = clamp(1 - 0.55 * agent.skill * (1 - agent.fatigue * 0.45), 0.38, 1.05);
    const mogulPitchAccel = clamp(mogulSlopeAlong * GRAVITY * 0.45 * absorb, -2.2, 2.6);
    // Realistic pole-push / skate assist on flat cat-tracks & base-lodge aprons so riders don't stall at 2.5 m/s
    let flatSkatePush = 0;
    if (!agent.airborne && agent.state === 'skiing' && (slopeDeg < 7.5 || agent.inBaseApproach)) {
      const snowPushPenalty = clamp(1 - snow.slush * 0.58 - Math.max(0, snow.powder - 0.35) * 0.35, 0.28, 1.0);
      const skateTarget = agent.inBaseApproach
        ? Math.min(effTargetSpeed * 0.80, 9.6)
        : Math.min(effTargetSpeed * 0.72, 8.6);
      if (agent.speed < skateTarget && (!isPlayer || !this.playerInput.brake)) {
        const deficit = skateTarget - agent.speed;
        const flatWeight = agent.inBaseApproach ? 1.0 : clamp((7.5 - slopeDeg) / 5.0, 0.25, 1.0);
        const pushCap = agent.inBaseApproach ? 3.2 : 2.1;
        flatSkatePush = clamp(deficit * 0.72, 0, pushCap) * flatWeight * snowPushPenalty;
      }
    }
    const netAccel = agent.airborne
      ? clamp(-aeroDrag * 0.55, -2.5, 0.2)
      : clamp(
          gravityAlongSki +
            flatSkatePush -
            aeroDrag -
            glideDrag -
            deliberateBrake -
            turnSkidDrag -
            mogulPitchAccel +
            (agent.speed < 2.2 ? 1.8 : 0),
          -11.5,
          6.5,
        );
    const minSpeedFloor = this.sectorTerrain && agent.inBaseApproach && returnTargetSpeed === Infinity ? 6.8 : 1.4;
    agent.speed = clamp(agent.speed + netAccel * dt, minSpeedFloor, 24.5);
    // Sidehill icy cross-slope leeway drift perpendicular to heading
    const rxSlope = fz;
    const rzSlope = -fx;
    const latGrav = (normal.x * rxSlope + normal.z * rzSlope) * GRAVITY;
    const leeway = agent.airborne
      ? 0
      : clamp(
          latGrav * (0.025 + snow.ice * 0.12 + slipIntensity * 0.04) * (1.1 - agent.skill * 0.55) * (1 + fatigueDecay * 0.75),
          -1.9,
          1.9,
        );
    agent.vx = fx * agent.speed + rxSlope * leeway;
    agent.vz = fz * agent.speed + rzSlope * leeway;

    const prevY = agent.y;
    const prevBaseElev = agent.airborne ? prevY : prevY - snow.mogulHeight * 0.72;
    const surfVelY = -(normal.x * agent.vx + normal.z * agent.vz) / Math.max(0.25, normal.y);
    const inCorralZone = sectorGuidance ? sectorGuidance.progress01 > 0.88 : agent.z > 205;

    const bounds = this.sectorTerrain ? this.sectorTerrain.worldBounds : this.snowField;
    const rawNextX = clamp(agent.x + agent.vx * worldScale * dt, bounds.minX + 3, bounds.maxX - 3);
    const rawNextZ = clamp(agent.z + agent.vz * worldScale * dt, bounds.minZ + 3, bounds.maxZ - 3);
    this.forestHash.resolveTrunkCollisionInto(
      rawNextX,
      rawNextZ,
      0.42 * Math.max(0.55, worldScale),
      this.scratchTrunkPos,
    );
    agent.x = clamp(this.scratchTrunkPos.x, bounds.minX + 3, bounds.maxX - 3);
    agent.z = clamp(this.scratchTrunkPos.z, bounds.minZ + 3, bounds.maxZ - 3);
    if (this.scratchTrunkPos.pushed) {
      agent.speed = Math.max(2.0, agent.speed * 0.88);
    }
    const baseElev = this.getElevationAt(agent.x, agent.z);
    const surfY = baseElev + snow.mogulHeight * 0.72;

    if (isPlayer) {
      if (this.playerJumpCooldown > 0) this.playerJumpCooldown = Math.max(0, this.playerJumpCooldown - dt);
      if (this.playerJumpBufferSec > 0) this.playerJumpBufferSec = Math.max(0, this.playerJumpBufferSec - dt);
    }

    if (agent.airborne) {
      const nextVy = agent.vy - GRAVITY * dt;
      agent.y = prevY + 0.5 * (agent.vy + nextVy) * worldScale * dt;
      agent.vy = nextVy;
      agent.airTimeSec = (agent.airTimeSec ?? 0) + dt;
      if (isPlayer) this.playerLapAirTimeSec += dt;
      if (agent.y <= surfY) {
        const impactVel = Math.max(0, surfVelY - agent.vy);
        agent.y = surfY;
        agent.vy = surfVelY;
        agent.airborne = false;
        if (impactVel > 1.0) {
          agent.speed = Math.max(
            2.0,
            agent.speed * (1 - clamp(impactVel * 0.024 * (1.15 - agent.skill * 0.5), 0, 0.18)),
          );
          agent.fatigue = clamp(agent.fatigue + clamp(impactVel * 0.012, 0, 0.08), 0, 1);
          if (impactVel > 1.4 && this.sprayQueue.length < 360) {
            this.emitSpray(
              agent.x,
              agent.y + 0.14,
              agent.z,
              agent.vx * 0.18,
              1.4 + impactVel * 0.35,
              agent.vz * 0.18,
              clamp(impactVel * 0.35, 0.3, 1.3),
            );
          }
        }
      }
    } else {
      let launched = false;
      let lipKick = 0;
      const jumpPressed = isPlayer && Boolean(this.playerInput.jump);
      const jumpBuffered = isPlayer && this.playerJumpBufferSec > 0;
      const wantOllie =
        ((jumpPressed && !this.playerJumpWasDown) || jumpBuffered) &&
        this.playerJumpCooldown <= 0 &&
        agent.state === 'skiing' &&
        agent.speed > 3.5;
      if (wantOllie) {
        const slopeAheadDeg = this.getSlopeDegAt(agent.x + fx * (4.0 * worldScale), agent.z + fz * (4.0 * worldScale));
        const rollerBonus = slopeAheadDeg > slopeDeg + 2.0 || snow.mogulHeight > 0.07 ? 1.05 : 0;
        launched = true;
        lipKick = clamp(2.9 + agent.speed * 0.13 + rollerBonus, 3.1, 5.8);
        this.playerJumpCooldown = 0.65;
        this.playerJumpBufferSec = 0;
        if (this.sprayQueue.length < 360) {
          this.emitSpray(agent.x, surfY + 0.12, agent.z, -agent.vx * 0.18, 1.8, -agent.vz * 0.18, 0.72);
        }
      } else if (!inCorralZone && agent.state === 'skiing' && agent.speed > 10.5 && slopeDeg > 11) {
        const slopeAheadDeg = this.getSlopeDegAt(agent.x + fx * (4.5 * worldScale), agent.z + fz * (4.5 * worldScale));
        const deltaSlopeRad = ((slopeAheadDeg - slopeDeg) * Math.PI) / 180;
        const centrifugalLift = (agent.speed * agent.speed * deltaSlopeRad) / 4.5;
        const crestThresh = agent.archetype === 'freestyler' ? 0.82 : 1.05;
        const crestLaunch = centrifugalLift > GRAVITY * normal.y * crestThresh;
        const isFree = agent.archetype === 'freestyler';
        const mogulLipLaunch =
          snow.mogulHeight > (isFree ? 0.08 : 0.16) &&
          mogulSlopeAlong < (isFree ? -0.10 : -0.18) &&
          agent.speed > (isFree ? 10.8 : 13.0) &&
          slopeDeg > (isFree ? 13 : 16) &&
          agent.archetype !== 'beginner' &&
          agent.archetype !== 'snake_kid';
        if (crestLaunch || mogulLipLaunch) {
          launched = true;
          const freeMult = isFree ? 1.45 : 1.0;
          lipKick = mogulLipLaunch
            ? clamp((agent.speed - 10.5) * 0.18 * -mogulSlopeAlong * freeMult, 0.25, 2.2)
            : 0.18 * freeMult;
        }
      }
      if (launched) {
        agent.airborne = true;
        agent.vy = surfVelY + lipKick;
        agent.y = Math.max(surfY + 0.025 * worldScale, surfY + lipKick * worldScale * dt);
        agent.airTimeSec = (agent.airTimeSec ?? 0) + dt;
        if (isPlayer) this.playerLapAirTimeSec += dt;
      } else {
        agent.y = surfY;
        agent.vy = surfVelY;
        agent.airborne = false;
      }
    }
    if (isPlayer) {
      this.playerJumpWasDown = Boolean(this.playerInput.jump);
    }

    const vertDropM = Math.max(0, prevBaseElev - baseElev) / Math.max(0.15, worldScale);
    agent.verticalMeters = (agent.verticalMeters ?? 0) + vertDropM;
    agent.peakSpeedKmh = Math.max(agent.peakSpeedKmh ?? 0, agent.speed * 3.6);
    if (isPlayer) {
      this.playerLapVertM += vertDropM;
      this.playerLapPeakSpeedKmh = Math.max(this.playerLapPeakSpeedKmh, agent.speed * 3.6);
      this.playerLapPeakCarveG = Math.max(this.playerLapPeakCarveG, agent.carveG ?? 1.0);
      this.playerLapSurfaceCounts[agent.perceivedSurface] =
        (this.playerLapSurfaceCounts[agent.perceivedSurface] ?? 0) + 1;
    }

    // Update physical centripetal bank lean + curvature
    agent.curvature = metricTurnRate / Math.max(agent.speed, 2.2);
    const targetLean =
      agent.state === 'hockey_stop'
        ? (yawRate >= 0 ? -0.68 : 0.68)
        : !isPlayer && agent.archetype === 'beginner'
          ? clamp(agent.curvature * 1.4, -0.22, 0.22) // Beginner stays mostly upright
          : agent.equipment === 'snowboard'
            ? clamp(computeCentripetalCarveLean(agent.speed, agent.curvature) * 1.12, -0.94, 0.94)
            : computeCentripetalCarveLean(agent.speed, agent.curvature);
    agent.carveLean += (targetLean - agent.carveLean) * clamp(dt * 9.5, 0, 1);

    // Subtle natural head anticipation into turns
    agent.headYaw += (clamp(yawRate * 0.25, -0.45, 0.45) - agent.headYaw) * clamp(dt * 6.5, 0, 1);

    agent.slipIntensity = agent.airborne ? 0 : slipIntensity;
    agent.snowPowder = snow.powder;
    agent.snowIce = snow.ice;

    // 7. Stamp Persistent Ski / Snowboard Tracks & Stigmergy onto 256x256 SnowField
    if (!this.seekingCrowd && !agent.airborne && agent.z > this.snowField.minZ + 12 && agent.z < this.lift.baseZ - 12) {
      const pausedWearMult = this.timelinePaused
        ? clamp(1.0 / (1.0 + Math.max(0, this.pausedViewingSec - 8.0) * 0.22), 0.10, 1.0)
        : 1.0;
      // Heavy damp snow (Sierra Cement) packs and heaps into moguls faster than ultra-cold dry Japow
      const densitySculptMult = 0.82 + clamp((freshDensityPct - 7.0) / 14.0, 0, 1) * 0.40;
      this.snowField.stampSkiContact(
        agent.x,
        agent.z,
        agent.vx,
        agent.vz,
        slipIntensity,
        dt * worldScale * pausedWearMult * densitySculptMult,
        slopeDeg,
        agent.equipment === 'snowboard',
        agent.equipment === 'snowboard' ? agent.boardSlideAngle : agent.wedgeAngle,
        agent.carveLean,
      );

      // Emit backlit powder spray plumes proportional to carve lean, skid & dryness (cold Japow billows more than heavy cement)
      const dryJapowSprayBoost = 1.22 - clamp((freshDensityPct - 7.0) / 14.0, 0, 1) * 0.42;
      const sprayWeatherMod = (1.0 + snow.powder * 0.48) * dryJapowSprayBoost * Math.max(0.12, 1.0 - snow.slush * 0.85);
      const playerBrakeBoost = isPlayer && this.playerInput.brake && agent.speed > 3.5 ? 0.42 : 0;
      const sprayRate =
        (Math.abs(agent.carveLean) * 0.7 + slipIntensity * 1.25 + playerBrakeBoost) *
        clamp(agent.speed / 12, 0.2, 1.4) *
        sprayWeatherMod;
      const sprayThreshold = isPlayer ? 0.26 : 0.55;
      const sprayCap = isPlayer ? 440 : 360;
      if (sprayRate > sprayThreshold && this.sprayQueue.length < sprayCap) {
        const side = agent.carveLean >= 0 ? 1 : -1;
        const fwdX = Math.sin(agent.yaw);
        const fwdZ = Math.cos(agent.yaw);
        const rx = Math.cos(agent.yaw) * side;
        const rz = -Math.sin(agent.yaw) * side;
        const surfaceKind: SpraySurfaceKind =
          snow.powder > 0.30
            ? 'powder'
            : snow.ice > 0.35
              ? 'ice'
              : snow.slush > 0.28
                ? 'slush'
                : 'chalk';
        const intensity = clamp(sprayRate * (isPlayer ? 0.78 : 0.65), 0.24, 1.25);
        // Spawn behind the ski tails & offset toward the outside carving edge so the roostertail
        // fans cleanly off the skis instead of blotting out the rider's torso in follow cam.
        const edgeX = agent.x - fwdX * 0.62 + rx * 0.44;
        const edgeZ = agent.z - fwdZ * 0.62 + rz * 0.44;
        this.emitSpray(
          edgeX,
          agent.y + 0.10,
          edgeZ,
          agent.vx * 0.16 + rx * (1.85 + sprayRate * 1.75) - fwdX * 0.85,
          0.92 + sprayRate * 1.05,
          agent.vz * 0.16 + rz * (1.85 + sprayRate * 1.75) - fwdZ * 0.85,
          intensity,
          surfaceKind,
        );
        if (isPlayer && sprayRate > 0.55) {
          this.emitSpray(
            agent.x - fwdX * 0.96 + rx * 0.72,
            agent.y + 0.14,
            agent.z - fwdZ * 0.96 + rz * 0.72,
            agent.vx * 0.08 + rx * (2.45 + sprayRate * 2.0) - fwdX * 1.35,
            1.15 + sprayRate * 1.15,
            agent.vz * 0.08 + rz * (2.45 + sprayRate * 2.0) - fwdZ * 1.35,
            clamp(intensity * 0.95, 0.28, 1.2),
            surfaceKind,
          );
        }
      }
    }
  }

  private openLiftMask() {
    let mask = this.lift.onWindHold ? 0 : 1;
    for (const lift of this.secondaryLifts) if (!lift.onWindHold) mask |= 1 << lift.liftIndex;
    return mask;
  }

  /**
   * Effective lift mask for crowd routing/boarding on mapped network sectors:
   * iteratively excludes secondary lifts whose exits all terminate in dead ends
   * (no finite route to any remaining open lift), while preserving primary lift 0
   * and exploratory sectors where no open lift has a finite loop.
   */
  private crowdOpenLiftMask(): number {
    const raw = this.openLiftMask();
    const sector = this.sectorTerrain;
    if (!sector?.spec.networkElevation || sector.spec.mappedTransfer || !raw) return raw;
    if (this.crowdMaskSector === sector && this.crowdMaskRaw === raw) return this.crowdMaskVal;
    let mask = raw;
    for (let pass = 0; pass < sector.liftExits.length; pass++) {
      const routes = sector.routesToOpenLifts(mask);
      let pruned = mask;
      for (let li = 1; li < sector.liftExits.length; li++) {
        if (!(mask & (1 << li))) continue;
        const exits = sector.liftExits[li] ?? [];
        if (!exits.some(e => Number.isFinite(remainingTrailChanges(routes, e.trailIdx, e.progress01)))) {
          pruned &= ~(1 << li);
        }
      }
      if (pruned === mask) break;
      mask = pruned;
    }
    const resolved = mask || raw;
    this.crowdMaskSector = sector;
    this.crowdMaskRaw = raw;
    this.crowdMaskVal = resolved;
    return resolved;
  }

  private isIsolatedCourseRide(): boolean {
    return Boolean(this.sectorTerrain?.spec.courseRide) && this.targetSkierCount <= 20;
  }

  private requiredLiftTurn(agent: SkierAgent, progress: number) {
    const sector = this.sectorTerrain;
    const trail = agent.assignedTrailIdx;
    if (!sector?.spec.networkElevation || this.isIsolatedCourseRide() || sector.spec.mappedTransfer || trail === undefined || this.followsReturnRun(trail)) return;
    const openMask = this.crowdOpenLiftMask() & ~(agent.skippedMidLiftMask ?? 0);
    if (agent.liftRoute?.trail !== trail || agent.liftRoute.openMask !== openMask) {
      agent.liftRoute = { trail, openMask, turn: sector.nextLiftTurn(trail, progress, openMask, agent.lastJunctionId) };
    }
    return agent.liftRoute.turn;
  }

  private followsReturnRun(trailIdx: number | undefined): boolean {
    return this.sectorTerrain?.spec.returnToLift === true && trailIdx === 0 && !this.lift.onWindHold;
  }

  private liftApproach(agent: SkierAgent, trailIdx: number, progress: number): ChairliftSystem | undefined {
    const sector = this.sectorTerrain!;
    if (this.isIsolatedCourseRide()) return;
    if (agent.inBaseApproach) {
      const index = agent.approachLiftIdx ?? 0;
      const existing = index === 0 ? this.lift : this.secondaryLifts[index - 1];
      if (existing && !existing.onWindHold) return existing;
      agent.inBaseApproach = false;
    }
    if (sector.compiledTrails[trailIdx]?.spec.mappedReturn && !sector.reachedLiftApproach(trailIdx, progress, agent.z)) return;
    const crowdMask = this.crowdOpenLiftMask();
    const canUse = (lift: ChairliftSystem) => !lift.onWindHold && ((crowdMask & (1 << lift.liftIndex)) !== 0) && (
      sector.canJoinLiftFromTrail(lift.liftIndex, trailIdx, progress) ||
      // Authored sectors include their own primary return apron. Keep that
      // connector available while the atlas records gaps in surveyed access.
      (lift.liftIndex === 0 && !sector.spec.networkElevation && (sector.liftExits[0]?.length ?? 0) > 0 &&
        sector.reachedLiftApproach(trailIdx, progress, agent.z)));
    const followingLap = this.followsReturnRun(trailIdx);
    let next: ChairliftSystem | undefined;
    if (followingLap) {
      next = canUse(this.lift) ? this.lift : undefined;
    } else if (!sector.spec.networkElevation) {
      next = canUse(this.lift) ? this.lift : this.secondaryLifts.find(canUse);
    } else {
      const candidates = this.getAllLifts().filter(lift => {
        if (!canUse(lift)) return false;
        const bit = 1 << lift.liftIndex;
        if ((agent.skippedMidLiftMask ?? 0) & bit) return false;
        const entry = sector.getLiftEntryForTrail(lift.liftIndex, trailIdx, progress);
        // When passing a mid-mountain lift on a trail that continues downhill to another lift,
        // split traffic naturally (~45% lap the mid-mountain chair, ~55% continue to the base).
        if (entry && entry.progress01 < 0.88) {
          const routes = sector.routesToOpenLifts(crowdMask & ~((agent.skippedMidLiftMask ?? 0) | bit));
          const continuesToLift = Number.isFinite(remainingTrailChanges(routes, trailIdx, progress + 0.05));
          if (continuesToLift) {
            const hash = (((agent.id + 17) * 2654435761 + Math.floor(this.simTime / 45) * 1597334677) >>> 24) % 100;
            if (hash >= 45) {
              agent.skippedMidLiftMask = (agent.skippedMidLiftMask ?? 0) | bit;
              return false;
            }
          }
        }
        return true;
      });
      if (candidates.length === 1) {
        next = candidates[0];
      } else if (candidates.length > 1) {
        // Distribute across multiple lifts sharing a plaza, preferring shorter queues with rider variety.
        next = candidates.reduce((best, lift) => {
          const bestScore = best.singlesQueue.length + best.groupQueue.length * 2.5 + ((agent.id * 7 + best.liftIndex * 13) % 5);
          const liftScore = lift.singlesQueue.length + lift.groupQueue.length * 2.5 + ((agent.id * 7 + lift.liftIndex * 13) % 5);
          return liftScore < bestScore ? lift : best;
        });
      }
    }
    if (next) {
      agent.inBaseApproach = true;
      agent.approachLiftIdx = next.liftIndex;
    }
    return next;
  }

  private stepStationDetour(agent: SkierAgent, dt: number, guide: TrailGuidanceSample, scale: number): boolean {
    if (!agent.stationDetour) {
      if (agent.inBaseApproach || agent.speed > 6) return false;
      const hit = agent.terminalContact;
      if (!hit || this.simTime - hit.since < 1.4 || this.simTime - hit.last > 0.6 || !this.sectorTerrain) return false;
      const trail = agent.assignedTrailIdx ?? 0;
      const rejoin = guide.progress01 + 22 / this.sectorTerrain.compiledTrails[trail].totalLen;
      const target = this.sectorTerrain.samplePointAtProgress(trail, rejoin);
      agent.stationDetour = this.terminals[hit.index]?.bypass(agent.x, agent.z, target, agent.yaw);
    }
    const path = agent.stationDetour;
    if (!path) return false;
    const next = path[0];
    if (Math.hypot(next.x - agent.x, next.z - agent.z) < 0.35) {
      agent.stationDetour = path.length > 1 ? path.slice(1) : undefined;
      if (!agent.stationDetour) agent.terminalContact = undefined;
    }
    const target = agent.stationDetour?.[0];
    if (!target) return false;
    const yaw = agent.yaw;
    this.skateToward(agent, target, dt, scale);
    agent.yaw = wrapAngle(yaw + clamp(wrapAngle(agent.yaw - yaw), -2.4 * dt, 2.4 * dt));
    if (this.sectorTerrain) {
      const tr = this.sectorTerrain.compiledTrails[agent.assignedTrailIdx ?? 0];
      if (tr) {
        const g = this.sectorTerrain.sampleTrailGuidanceInto(agent.assignedTrailIdx ?? 0, agent.x, agent.z, 0, this.scratchGuidance, agent.lastTrailSeg);
        agent.lastTrailProgM = (g.progress01 * tr.totalLen) / Math.max(0.25, scale);
      }
    }
    return true;
  }

  /**
   * Prevent ambient crowd skiers from freezing permanently in `route_complete` when a
   * mapped trail polyline cuts off short of the continuing piste or sector base.
   * First attempts a natural downhill handoff to an adjacent lower piste (within 45 world units);
   * if none exists (truly unreturned one-way sector), recycles the crowd agent cleanly to a
   * runnable trail drop-in so no motionless blob ever accumulates.
   * Strictly skipped for isolated course rides, transfers, player rides, and small validator replays.
   */
  private recoverDeadEndCrowdAgent(
    agent: SkierAgent,
    sector: ResortSectorTerrain,
    currentTrailIdx: number,
    x: number,
    z: number,
    isSeek: boolean,
  ): boolean {
    const trails = sector.compiledTrails;
    if (!trails.length) return false;
    const curY = sector.getElevation(x, z);
    const routes = sector.routesToOpenLifts(this.crowdOpenLiftMask());
    const maxGapWorld = 45;

    let best: { trailIdx: number; progress01: number; x: number; z: number; dist: number; reachesLift: boolean } | undefined;
    for (let i = 0; i < trails.length; i++) {
      if (i === currentTrailIdx) continue;
      const t = trails[i];
      const pts = t.spec.points;
      if (pts.length < 2 || t.totalLen <= 1) continue;
      for (let pi = 0; pi < pts.length; pi++) {
        const prog = t.cumDist[pi] / t.totalLen;
        if (prog >= 0.85) continue;
        const p = pts[pi];
        const dist = Math.hypot(p.x - x, p.z - z);
        if (dist > maxGapWorld) continue;
        const ptY = sector.getElevation(p.x, p.z);
        if (ptY > curY + 6) continue;
        const reachesLift = Number.isFinite(remainingTrailChanges(routes, i, prog));
        if (
          !best ||
          (reachesLift && !best.reachesLift) ||
          (reachesLift === best.reachesLift && dist < best.dist)
        ) {
          best = { trailIdx: i, progress01: prog, x: p.x, z: p.z, dist, reachesLift };
        }
      }
    }

    if (best) {
      agent.assignedTrailIdx = best.trailIdx;
      agent.lastTrailSeg = undefined;
      agent.lastJunctionId = 0;
      agent.inBaseApproach = false;
      agent.stationDetour = undefined;
      agent.terminalContact = undefined;
      agent.state = 'skiing';
      if (isSeek) {
        agent.x = best.x;
        agent.z = best.z;
        agent.y = sector.getElevation(best.x, best.z);
        agent.pendingTrailEntry = undefined;
      } else {
        agent.pendingTrailEntry = best.progress01;
        if (agent.speed < 4) agent.speed = Math.max(4.5, agent.targetSpeed * 0.45);
      }
      return true;
    }

    // No downhill continuation within ski-across distance (unreturned one-way sector):
    // recycle cleanly onto an upper trail drop-in so ambient skiers stay circulating.
    const liftReaching: number[] = [];
    for (let i = 0; i < trails.length; i++) {
      if (Number.isFinite(remainingTrailChanges(routes, i, 0.05))) liftReaching.push(i);
    }
    const pool = liftReaching.length > 0 ? liftReaching : trails.map((_, i) => i);
    const nextTrailIdx = pool[(agent.id + Math.floor(this.simTime * 0.1)) % pool.length];
    const startProg = isSeek
      ? 0.05 + (((agent.id * 37 + Math.floor(this.simTime)) % 60) / 100)
      : 0.03 + ((agent.id % 7) * 0.014);
    const pt = sector.samplePointAtProgress(nextTrailIdx, startProg);
    const lateral = clamp(agent.laneBias, -0.7, 0.7) * pt.halfWidth;
    const rx = pt.x + pt.rightX * lateral;
    const rz = pt.z + pt.rightZ * lateral;
    const ry = sector.getElevation(rx, rz);
    const spd = Math.max(4.5, agent.targetSpeed * 0.55);
    agent.assignedTrailIdx = nextTrailIdx;
    agent.x = rx;
    agent.z = rz;
    agent.y = ry;
    agent.vx = pt.tangentX * spd;
    agent.vz = pt.tangentZ * spd;
    agent.vy = 0;
    agent.speed = spd;
    agent.yaw = Math.atan2(pt.tangentX, pt.tangentZ);
    agent.state = 'skiing';
    agent.stateTimer = 0;
    agent.lastTrailSeg = undefined;
    agent.lastJunctionId = 0;
    agent.pendingTrailEntry = undefined;
    agent.stationDetour = undefined;
    agent.terminalContact = undefined;
    agent.inBaseApproach = false;
    for (let k = 0; k < agent.pathHistory.length; k += 2) {
      agent.pathHistory[k] = rx;
      agent.pathHistory[k + 1] = rz;
    }
    return true;
  }

  private stepTrailEntry(agent: SkierAgent, dt: number, sector: ResortSectorTerrain): boolean {
    if (agent.pendingTrailEntry === undefined) return false;
    const hit = agent.terminalContact;
    if (hit && this.simTime - hit.since >= 1.2 && this.simTime - hit.last <= 0.6) {
      const finalTarget = sector.samplePointAtProgress(agent.assignedTrailIdx ?? 0, agent.pendingTrailEntry);
      const bypass = this.terminals[hit.index]?.bypass(agent.x, agent.z, finalTarget, agent.yaw);
      if (bypass?.length) {
        agent.stationDetour = bypass;
        agent.terminalContact = undefined;
      } else {
        agent.stationDetour = undefined;
        agent.pendingTrailEntry = undefined;
        agent.terminalContact = undefined;
        return false;
      }
    }
    const detour = agent.stationDetour;
    const waypoint = detour?.[0];
    const target = waypoint ?? sector.samplePointAtProgress(agent.assignedTrailIdx ?? 0, agent.pendingTrailEntry);
    const dx = target.x - agent.x, dz = target.z - agent.z;
    const distance = Math.hypot(dx, dz), scale = sector.spec.worldUnitsPerMeter;
    const corner = detour && detour.length > 1;
    // Two riders can reach opposite sides of the same entry and block each other.
    // Allow a stopped rider to join from within the piste, without moving their body.
    const bodyScale = sector.spec.mappedTransfer || sector.spec.courseRide ? scale : 1;
    const halfWidth = sector.compiledTrails[agent.assignedTrailIdx ?? 0].spec.halfWidth;
    const clearance = Math.min(2 * BODY_RADIUS * bodyScale, halfWidth);
    const reach = agent.speed < 1.2 ? Math.max(clearance, 1.5 * scale) : 1.5 * scale;
    if (distance <= reach) {
      if (corner) {
        agent.stationDetour = detour.slice(1);
        return true;
      }
      agent.stationDetour = undefined;
      agent.pendingTrailEntry = undefined;
      return false;
    }
    this.skateToward(agent, target, dt, scale);
    const trailIdx = agent.assignedTrailIdx ?? 0;
    const tr = sector.compiledTrails[trailIdx];
    if (tr) {
      const g = sector.sampleTrailGuidanceInto(trailIdx, agent.x, agent.z, 0, this.scratchGuidance);
      agent.lastTrailProgM = (g.progress01 * tr.totalLen) / Math.max(0.25, scale);
    }
    return true;
  }

  private skateToward(agent: SkierAgent, target: { x: number; z: number }, dt: number, scale: number): void {
    const dx = target.x - agent.x, dz = target.z - agent.z;
    const distance = Math.hypot(dx, dz);
    if (distance === 0) return;
    const speed = 3.2;
    const step = Math.min(distance, dt * speed * scale);
    agent.x += dx / distance * step;
    agent.z += dz / distance * step;
    agent.y = this.getElevationAt(agent.x, agent.z);
    agent.yaw = Math.atan2(dx, dz);
    agent.vx = dx / distance * speed;
    agent.vz = dz / distance * speed;
    agent.speed = speed;
  }

  private boardMappedTransfer(agent: SkierAgent, progress: number, player: boolean): boolean {
    const arrival = this.secondaryLifts[0];
    const scale = this.sectorTerrain!.spec.worldUnitsPerMeter;
    if (!arrival || agent.airborne || progress < 0.96 ||
        Math.hypot(agent.x - arrival.baseX, agent.z - arrival.baseZ) > 12 * scale) return false;
    if (player) this.completePlayerLap(agent);
    else if (!arrival.onWindHold) arrival.enqueueAgent(agent, this.agents, this.simTime);
    else agent.speed = agent.vx = agent.vz = 0;
    return true;
  }

  // Walk/skate across the bounded station aprons. The descent between them
  // still uses the ordinary skier physics and steering.
  private stepTransferAccess(agent: SkierAgent, dt: number, progress: number): boolean {
    const sector = this.sectorTerrain!;
    const scale = sector.spec.worldUnitsPerMeter;
    const arrival = this.secondaryLifts[0];
    let target;
    if (!agent.transferRunStarted) {
      const entry = this.transferRunEntry(sector);
      const lateral = agent.laneBias * 4 * scale;
      target = { x: entry.x + entry.rightX * lateral, z: entry.z + entry.rightZ * lateral };
    } else if (progress >= 0.94 && arrival &&
        Math.hypot(agent.x - arrival.baseX, agent.z - arrival.baseZ) <= 40 * scale) {
      target = { x: arrival.baseX, z: arrival.baseZ };
    } else {
      return false;
    }
    const dx = target.x - agent.x, dz = target.z - agent.z;
    const distance = Math.hypot(dx, dz);
    if (distance < scale) {
      agent.transferRunStarted = true;
      return false;
    }
    const speed = 3.2;
    const step = Math.min(distance, dt * speed * scale);
    agent.x += dx / distance * step;
    agent.z += dz / distance * step;
    agent.y = this.getElevationAt(agent.x, agent.z);
    agent.yaw = Math.atan2(dx, dz);
    agent.speed = speed;
    agent.vx = dx / distance * speed;
    agent.vz = dz / distance * speed;
    agent.state = 'skiing';
    return true;
  }

  private transferRunEntry(sector: ResortSectorTerrain) {
    const trail = sector.compiledTrails[0];
    return sector.samplePointAtProgress(0, Math.max(trail.coreStartP, 18 * sector.spec.worldUnitsPerMeter / trail.totalLen));
  }

  private emitSpray(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    intensity: number,
    surfaceKind: SpraySurfaceKind = 'chalk',
  ): void {
    if (!this.seekingCrowd) this.sprayQueue.push({ x, y, z, vx, vy, vz, intensity, surfaceKind });
  }

  private rebuildGroupSpans(): void {
    for (let i = 0; i < this.activeGroupSpans.length; i++) {
      this.groupSpanPool.push(this.activeGroupSpans[i]);
    }
    this.activeGroupSpans.length = 0;
    this.groupSpanMap.clear();
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.groupId <= 0 || a.state === 'queued' || a.state === 'riding_lift') continue;
      const prog = this.sectorTerrain && a.lastTrailProgM !== undefined ? a.lastTrailProgM : a.z;
      const spanKey = this.sectorTerrain ? a.groupId * 64 + ((a.assignedTrailIdx ?? 0) & 63) : a.groupId;
      let span = this.groupSpanMap.get(spanKey);
      if (!span) {
        span = this.groupSpanPool.pop() ?? { minProg: prog, maxProg: prog };
        span.minProg = prog;
        span.maxProg = prog;
        this.groupSpanMap.set(spanKey, span);
        this.activeGroupSpans.push(span);
      } else {
        if (prog < span.minProg) span.minProg = prog;
        if (prog > span.maxProg) span.maxProg = prog;
      }
    }
  }

  private shouldWaitForFriend(agent: SkierAgent): boolean {
    if (agent.groupId <= 0) return false;
    const spanKey = this.sectorTerrain ? agent.groupId * 64 + ((agent.assignedTrailIdx ?? 0) & 63) : agent.groupId;
    const span = this.groupSpanMap.get(spanKey);
    if (!span) return false;
    const myProg = this.sectorTerrain && agent.lastTrailProgM !== undefined ? agent.lastTrailProgM : agent.z;
    return myProg - span.minProg > 32;
  }

  private isGroupReunited(agent: SkierAgent): boolean {
    if (agent.groupId <= 0) return true;
    const spanKey = this.sectorTerrain ? agent.groupId * 64 + ((agent.assignedTrailIdx ?? 0) & 63) : agent.groupId;
    const span = this.groupSpanMap.get(spanKey);
    if (!span) return true;
    const myProg = this.sectorTerrain && agent.lastTrailProgM !== undefined ? agent.lastTrailProgM : agent.z;
    return myProg - span.minProg <= 16;
  }

  /** Sample active riders, snow feel, grooming status, and traffic reason tag for a specific sector trail. */
  public getTrailTelemetry(trailIdx: number): TrailLiveSummary {
    let riderCount = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.state !== 'queued' && a.state !== 'riding_lift' && a.assignedTrailIdx === trailIdx) {
        riderCount++;
      }
    }
    const sector = this.sectorTerrain;
    if (!sector || trailIdx < 0 || trailIdx >= sector.compiledTrails.length) {
      return {
        riderCount,
        surfaceLabel: 'Corduroy',
        mogulCm: 0,
        isGroomed: true,
        reasonTag: 'Crisp Corduroy',
      };
    }
    if (this.trailConditionsCache.length !== sector.compiledTrails.length) {
      this.refreshTrailConditionScores();
    }
    const cached = this.trailConditionsCache[trailIdx];
    const isGroomed = this.conditions.isTrailGroomed(trailIdx);
    const lockedSmooth = this.conditions.isTrailLockedSmooth(trailIdx);
    let surfaceLabel: PerceivedSurface = cached?.midSurface ?? 'Corduroy';
    let maxAbsMogul = cached?.maxMogulM ?? 0;
    const samples = [0.28, 0.52, 0.74];
    for (let i = 0; i < samples.length; i++) {
      const ct = sector.compiledTrails[trailIdx];
      const pt = sector.samplePointAtProgress(trailIdx, ct.coreStartP + samples[i] * (ct.coreEndP - ct.coreStartP));
      const snow = this.snowField.sampleSnowInto(pt.x, pt.z, this.scratchSnow);
      maxAbsMogul = Math.max(maxAbsMogul, Math.abs(snow.mogulHeight));
      if (i === 1) surfaceLabel = snow.surfaceLabel;
    }
    maxAbsMogul = lockedSmooth ? 0 : Math.max(maxAbsMogul, this.snowField.getTrailPeakMogulM(trailIdx));
    if (maxAbsMogul >= 0.14 && !lockedSmooth) surfaceLabel = 'Moguls';
    return {
      riderCount,
      surfaceLabel,
      mogulCm: Math.round(maxAbsMogul * 100),
      isGroomed,
      reasonTag: cached?.reasonTag ?? (isGroomed ? 'Crisp Corduroy' : 'Packed Snow'),
    };
  }

  /** Fast per-trail Good / Caution / Poor condition tiers for 3D pins and Trail Map run chips. */
  public getAllTrailConditionTiers(): TrailRideCondition[] {
    const sector = this.sectorTerrain;
    if (!sector) return [];
    if (this.trailConditionsCache.length !== sector.compiledTrails.length) {
      this.refreshTrailConditionScores();
    }
    const snap = this.conditions.snapshot;
    const gust = snap.currentPoint.windGustKmh ?? snap.currentPoint.summitWindKmh * 1.28;
    const highWindHold = snap.currentPoint.summitWindKmh >= 75 || gust >= 90;
    const modWindHold = snap.currentPoint.summitWindKmh >= 55 || gust >= 65;

    const out: TrailRideCondition[] = [];
    for (let i = 0; i < sector.compiledTrails.length; i++) {
      const c = this.trailConditionsCache[i];
      const lockedSmooth = this.conditions.isTrailLockedSmooth(i);
      const mogCm = lockedSmooth ? 0 : Math.round(Math.max(c?.maxMogulM ?? 0, this.snowField.getTrailPeakMogulM(i)) * 100);
      const surf = c?.midSurface ?? 'Corduroy';
      let tier: 'good' | 'warn' | 'low' = 'good';
      let shortState: string = surf;

      if (highWindHold) {
        tier = 'low';
        shortState = this.lift.onWindHold ? 'Wind Hold' : 'Strong wind';
      } else if (c.minDepthCm <= 0) {
        tier = 'low';
        shortState = 'Exposed ground';
      } else if (c.avgIce >= 0.28 || surf === 'Blue Ice') {
        tier = 'low';
        shortState = surf === 'Moguls' || mogCm >= 18 ? 'Icy bumps' : 'Icy surface';
      } else if (c.avgSlush >= 0.35 || surf === 'Heavy Slush' || mogCm >= 38) {
        tier = 'low';
        shortState = mogCm >= 38 ? 'Deep bumps' : 'Heavy Slush';
      } else if (
        modWindHold || c.minDepthCm < 30 ||
        surf === 'Sun Crust' ||
        surf === 'Moguls' ||
        mogCm >= 20 ||
        (snap.isRainingAtBase && (sector.trailSummaries[i]?.difficulty === 'easy'))
      ) {
        tier = 'warn';
        shortState = modWindHold ? 'Gusty Wind' : c.minDepthCm < 30 ? 'Thin cover' : mogCm >= 20 ? 'Bumps' : surf;
      } else {
        tier = 'good';
        shortState = surf === 'Fresh Powder' ? 'Prime Powder' : surf === 'Corduroy' ? 'Prime Corduroy' : surf;
      }
      out.push({ trailIdx: i, tier, shortState, surface: c?.midSurface });
    }
    return out;
  }

  private archetypeMatchesProfile(arch: SkierArchetype, profile: RiderProfile): boolean {
    if (profile === 'family_beginner') {
      return arch === 'beginner' || arch === 'snake_leader' || arch === 'snake_kid' || arch === 'group_member';
    }
    if (profile === 'frontside_carver') {
      return arch === 'carver' || arch === 'tucker' || arch === 'patrol';
    }
    if (profile === 'powder_freeride') {
      return arch === 'freestyler' || arch === 'tucker' || arch === 'carver';
    }
    return arch === 'mogulist' || arch === 'freestyler' || arch === 'patrol';
  }

  public getTelemetry(): SimulationTelemetry {
    const profiles: readonly RiderProfile[] = [
      'family_beginner',
      'frontside_carver',
      'powder_freeride',
      'mogul_expert',
    ];
    const pCount = new Int32Array(4);
    const pGlideCount = new Int32Array(4);
    const pSpd = new Float64Array(4);
    const pRatio = new Float64Array(4);
    const pGlideSpd = new Float64Array(4);
    const pGlideRatio = new Float64Array(4);
    const pSlip = new Float64Array(4);
    const pCarve = new Float64Array(4);
    const pFat = new Float64Array(4);
    const pFear = new Float64Array(4);
    const pBrake = new Int32Array(4);

    let activeSkiers = 0;
    let glideSkiers = 0;
    let airborneSkiers = 0;
    let speedSum = 0;
    let speedRatioSum = 0;
    let glideSpeedSum = 0;
    let glideRatioSum = 0;
    let slipSum = 0;
    let carveGSum = 0;
    let fatigueSum = 0;
    let fearSum = 0;
    let brakingCount = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.state !== 'queued' && a.state !== 'riding_lift') {
        activeSkiers++;
        const aSlopeDeg = a.id >= 0 && a.id < MAX_SKIERS ? this.lastAgentSlopeDeg[a.id] : 15;
        const slopeSpeedScale = clamp(0.56 + 0.44 * clamp((aSlopeDeg - 4.0) / 11.0, 0, 1), 0.56, 1.0);
        const ratio = clamp(a.speed / Math.max(3.0, a.targetSpeed * slopeSpeedScale), 0, 1.35);
        const onPisteDescending =
          !a.inBaseApproach &&
          (a.state === 'skiing' || a.state === 'hockey_stop' || a.state === 'hesitating');
        const slip = a.slipIntensity ?? 0;
        const cG = a.carveG ?? 1.0;
        const isBrake = a.state === 'hockey_stop' || a.state === 'hesitating';
        speedSum += a.speed;
        speedRatioSum += ratio;
        if (onPisteDescending) {
          glideSkiers++;
          glideSpeedSum += a.speed;
          glideRatioSum += ratio;
        }
        slipSum += slip;
        carveGSum += cG;
        fatigueSum += a.fatigue;
        fearSum += a.fear;
        if (isBrake) brakingCount++;
        if (a.airborne) airborneSkiers++;

        for (let pi = 0; pi < 4; pi++) {
          if (this.archetypeMatchesProfile(a.archetype, profiles[pi])) {
            pCount[pi]++;
            pSpd[pi] += a.speed;
            pRatio[pi] += ratio;
            if (onPisteDescending) {
              pGlideCount[pi]++;
              pGlideSpd[pi] += a.speed;
              pGlideRatio[pi] += ratio;
            }
            pSlip[pi] += slip;
            pCarve[pi] += cG;
            pFat[pi] += a.fatigue;
            pFear[pi] += a.fear;
            if (isBrake) pBrake[pi]++;
          }
        }
      }
    }

    const personaTelemetry: Partial<Record<RiderProfile, PersonaTelemetrySlice>> = {};
    for (let pi = 0; pi < 4; pi++) {
      const c = pCount[pi];
      if (c > 0) {
        const gc = pGlideCount[pi];
        personaTelemetry[profiles[pi]] = {
          count: c,
          avgSpeedKmh: Number(((gc > 0 ? pGlideSpd[pi] / gc : pSpd[pi] / c) * 3.6).toFixed(1)),
          avgSpeedRatio: Number((gc > 0 ? pGlideRatio[pi] / gc : pRatio[pi] / c).toFixed(3)),
          avgSlipIntensity: Number((pSlip[pi] / c).toFixed(3)),
          avgCarveG: Number((pCarve[pi] / c).toFixed(3)),
          avgFatigue: Number((pFat[pi] / c).toFixed(3)),
          avgFear: Number((pFear[pi] / c).toFixed(3)),
          brakingSharePct: Number(((pBrake[pi] / c) * 100).toFixed(1)),
        };
      }
    }

    const allLifts = this.getAllLifts();
    const openLifts = allLifts.filter((l) => !l.onWindHold);
    const activeLifts = openLifts.length > 0 ? openLifts : [this.lift];
    let totalGroups = 0;
    let totalSingles = 0;
    let weightedWaitSum = 0;
    let weightedOccSum = 0;
    let weightedSeats = 0;
    let weightTotal = 0;
    for (let i = 0; i < activeLifts.length; i++) {
      const l = activeLifts[i];
      const q = l.getQueueCounts();
      totalGroups += q.groupsPeople;
      totalSingles += q.singlesPeople;
      const w = Math.max(1, q.total);
      weightedWaitSum += l.liftWaitAvgSec * w;
      weightedOccSum += l.liftOccupancyAvg * w;
      weightedSeats += l.seatsPerChair * w;
      weightTotal += w;
    }
    const liftWaitAvgSec = weightTotal > 0 ? weightedWaitSum / weightTotal : this.lift.liftWaitAvgSec;
    const liftOccupancyAvg = weightTotal > 0 ? weightedOccSum / weightTotal : this.lift.liftOccupancyAvg;

    const p90MogulReliefCm = Math.round(this.snowField.p90MogulReliefM * 100);
    const personaMogulReliefCm: Partial<Record<RiderProfile, number>> = {};
    if (this.sectorTerrain && this.sectorTerrain.trailSummaries.length > 0) {
      let famW = 0;
      let famSum = 0;
      let carvW = 0;
      let carvSum = 0;
      let powW = 0;
      let powSum = 0;
      let mogMax = 0;
      const sums = this.sectorTerrain.trailSummaries;
      for (let t = 0; t < sums.length; t++) {
        const ts = sums[t];
        const locked = this.conditions.isTrailLockedSmooth(t);
        const repCm = locked ? 0 : this.snowField.getTrailRepresentativeMogulM(t) * 100;
        const peakCm = locked ? 0 : this.snowField.getTrailPeakMogulM(t) * 100;
        const wFam =
          ts.difficulty === 'easy'
            ? 2.2
            : ts.difficulty === 'intermediate' && ts.avgSlopeDeg <= 15.5
              ? 1.0
              : 0.1;
        famW += wFam;
        famSum += repCm * wFam;

        const isGroomedRun = this.conditions.isTrailGroomed(t) || locked;
        const wCarv = isGroomedRun
          ? ts.difficulty === 'easy'
            ? 0.9
            : ts.difficulty === 'intermediate'
              ? 2.2
              : ts.difficulty === 'advanced'
                ? 0.7
                : 0.15
          : 0.15;
        carvW += wCarv;
        carvSum += repCm * wCarv;

        const wPow =
          ts.difficulty === 'expert'
            ? 2.0
            : ts.difficulty === 'advanced'
              ? 1.5
              : ts.difficulty === 'intermediate'
                ? 0.5
                : 0.1;
        powW += wPow;
        powSum += repCm * wPow;

        if (ts.difficulty === 'advanced' || ts.difficulty === 'expert') {
          mogMax = Math.max(mogMax, repCm * 1.15, peakCm * 0.85);
        }
      }
      personaMogulReliefCm.family_beginner = Math.round(famW > 0 ? famSum / famW : p90MogulReliefCm);
      personaMogulReliefCm.frontside_carver = Math.round(carvW > 0 ? carvSum / carvW : p90MogulReliefCm);
      personaMogulReliefCm.powder_freeride = Math.round(powW > 0 ? powSum / powW : p90MogulReliefCm);
      personaMogulReliefCm.mogul_expert = Math.round(mogMax > 0 ? mogMax : p90MogulReliefCm);
    } else {
      personaMogulReliefCm.family_beginner = p90MogulReliefCm;
      personaMogulReliefCm.frontside_carver = p90MogulReliefCm;
      personaMogulReliefCm.powder_freeride = p90MogulReliefCm;
      personaMogulReliefCm.mogul_expert = p90MogulReliefCm;
    }

    const wipeoutRatePerMin =
      this.simTime > 0.5 && this.simTime < 60
        ? Number((this.wipeoutTimestamps.length * (60 / Math.max(3.0, this.simTime))).toFixed(1))
        : this.wipeoutTimestamps.length;
    return {
      activeSkiers,
      totalSkiers: this.agents.length,
      avgSpeedKmh: glideSkiers > 0 ? (glideSpeedSum / glideSkiers) * 3.6 : activeSkiers > 0 ? (speedSum / activeSkiers) * 3.6 : 0,
      scrapedIcePct: this.snowField.scrapedIcePct,
      mogulIndex: this.snowField.mogulIndex,
      peakMogulReliefCm: Math.round(this.snowField.peakMogulReliefM * 100),
      p90MogulReliefCm,
      personaMogulReliefCm,
      nearMissPerMin: this.nearMissTimestamps.length,
      wipeoutCount: this.wipeoutTotalCount,
      liftOccupancyAvg,
      liftOccupancyPct: 100 * weightedOccSum / weightedSeats,
      liftQueueGroups: totalGroups,
      liftQueueSingles: totalSingles,
      liftWaitAvgSec,
      primaryLiftSampleWaitSec: this.lift.measuredWaitSec,
      primaryLiftWaitRangeSec: this.lift.typicalWaitRangeSec,
      singlesEfficiencyDeltaPct: this.lift.singlesEfficiencyDeltaPct,
      snowcatActive: this.snowcat.active,
      trackedOutPct: Math.round(this.snowField.trackedOutPct),
      simStepMs: Number(this.smoothedStepMs.toFixed(2)),
      airborneSkiers,
      avgSpeedRatio:
        glideSkiers > 0
          ? Number((glideRatioSum / glideSkiers).toFixed(3))
          : activeSkiers > 0
            ? Number((speedRatioSum / activeSkiers).toFixed(3))
            : 0,
      avgSlipIntensity: activeSkiers > 0 ? Number((slipSum / activeSkiers).toFixed(3)) : 0,
      avgCarveG: activeSkiers > 0 ? Number((carveGSum / activeSkiers).toFixed(3)) : 1,
      avgFatigue: activeSkiers > 0 ? Number((fatigueSum / activeSkiers).toFixed(3)) : 0,
      avgFear: activeSkiers > 0 ? Number((fearSum / activeSkiers).toFixed(3)) : 0,
      wipeoutRatePerMin,
      brakingSharePct: activeSkiers > 0 ? Number(((brakingCount / activeSkiers) * 100).toFixed(1)) : 0,
      personaTelemetry,
      windHoldActive: allLifts.some((l) => l.onWindHold),
      openLiftsCount: openLifts.length,
      totalLiftsCount: allLifts.length,
      windScouredPct: this.snowField.windScouredPct,
      leeLoadedPowderPct: this.snowField.leeLoadedPowderPct,
    };
  }
}

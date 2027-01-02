export type LightingMode = 'morning' | 'golden_hour' | 'night';
export type OverlayMode = 'realism' | 'sun_aspect' | 'snow_quality' | 'stigmergy' | 'ttc';
export type CameraMode = 'whole_resort' | 'drone' | 'lift_pov' | 'crest_cctv' | 'follow' | 'ski_pov';
export type RiderProfile = 'family_beginner' | 'frontside_carver' | 'powder_freeride' | 'mogul_expert';
export type SkillMixPreset = 'beginner_holiday' | 'balanced' | 'expert_day';
export type SnowConditionPreset = 'corduroy' | 'fresh_powder' | 'afternoon_ice';
export type ClickTool = 'inspect' | 'slow_sign' | 'safety_net' | 'clear';
export type EquipmentType = 'ski' | 'snowboard';
export type StanceSide = 'regular' | 'goofy';
export type EquipmentMode = 'ski_only' | 'both' | 'snowboard_only';
export type UnitSystem = 'metric' | 'imperial';
export type PerformanceMode = 'fast' | 'balanced' | 'high';
export type SeasonId = 'jan' | 'feb' | 'mar';
export type TrailDifficulty = 'easy' | 'intermediate' | 'advanced' | 'expert';
export type GroomingMode = 'realistic' | 'all_groomed' | 'all_ungroomed';
export type VistaType = 'lake_tahoe' | 'mt_yotei' | 'high_sierra' | 'coast_glaciers';

export interface SimulationFactors {
  simSpeed: number;
  snowWearRate: number;
  recklessness: number;
  powderAffinity: number;
  liftSpeed: number;
}
export type ScenarioId =
  | 'bluebird_corn'
  | 'cold_powder'
  | 'sierra_cement'
  | 'freeze_thaw_ice'
  | 'flat_light_wind';

export interface WeatherOverrides {
  settledBaseCm: number;
  overnightFreshCm: number;
  basePeakTempC: number;
  relativeHumidityPct?: number;
  cloudCover: number;
  visibilityKm?: number;
  snowfallCmHr: number;
  rainMmHr?: number;
  summitWindKmh: number;
  windGustKmh?: number;
  windDirectionDeg?: number;
}

export type ForecastDay = 'today' | 'tomorrow';

export interface WeatherObservation {
  openingSnowfallIncomplete?: true;
  snowmakingCoverInferred?: true;
  snowmakingCoverBasis?: 'operator' | 'seasonal_cold';
  targetDay?: ForecastDay;
  openingDepth?: { kind: 'station'; name: string; observedAt: string } |
    { kind: 'weather'; forecastTimeLocal?: string } | { kind: 'fallback' };
  fetchedAtMs?: number;
  forecastDate?: string;
  complete?: boolean;
  localTimeIso: string;
  cached: boolean;
}

export interface WeatherEditContext {
  season?: SeasonId;
  observation?: WeatherObservation;
}

export interface ScenarioSpec {
  id: ScenarioId;
  label: string;
  shortLabel: string;
  defaultSeason: SeasonId;
  defaults: Omit<WeatherOverrides, 'settledBaseCm' | 'overnightFreshCm'>;
  overnightFreshCm: number;
  initialCrust: number;
  morningTempDropC: number;
  afternoonCloudDelta: number;
  afternoonWindDelta: number;
  afternoonSnowDelta: number;
}

export type RegionId = string;

export interface RegionSpec {
  id: RegionId;
  name: string;
  subLabel: string;
}

export interface DepthStationSpec {
  provider: 'SNOTEL' | 'BC Snow Survey' | 'CDEC' | 'JMA';
  id: string;
  name: string;
  elevationM: number;
}

export interface ResortProfile {
  id: string;
  name: string;
  shortName: string;
  region: string;
  regionId?: RegionId;
  characterTag?: string;
  latitudeDeg: number;
  longitudeDeg: number;
  forecastPoints?: { base: { lat: number; lon: number }; summit: { lat: number; lon: number } };
  utcOffsetHours: number;
  lapseRateCPerKm?: number;
  /** Topographic ridge wind exposure multiplier for coarse-grid weather feeds (<1 sheltered tree-line, >1 exposed alpine crest). */
  ridgeExposure?: number;
  baseElevationM: number;
  midElevationM: number;
  summitElevationM: number;
  downhillCompassBearingDeg: number;
  westTrailName: string;
  eastTrailName: string;
  steepPitchName: string;
  summitZoneName: string;
  baseZoneName: string;
  hasDistantLakeVista?: boolean;
  vistaType?: VistaType;
  snotelTriplet?: string;
  snotelName?: string;
  snotelElevationM?: number;
  snotelUtcOffsetHours?: number;
  depthStation?: DepthStationSpec;
  officialTrailMapUrl?: string;
  modeledPodLabel?: string;
  scenarios?: Record<ScenarioId, ScenarioSpec>;
}

export interface TerrainSurfaceProvider {
  compiledTrails?: ReadonlyArray<{ spec: { difficulty: TrailDifficulty; id?: string } }>;
  id: string;
  localBaseY: number;
  localSummitY: number;
  worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  snowBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  zoneAnchors?: {
    summit: { x: number; z: number };
    mid: { x: number; z: number };
    base: { x: number; z: number };
    eastSample?: { x: number; z: number };
    westSample?: { x: number; z: number };
  };
  getElevation: (x: number, z: number) => number;
  getNormal: (x: number, z: number) => { x: number; y: number; z: number };
  getSlopeDeg: (x: number, z: number) => number;
  getTrailInfo: (x: number, z: number) => {
    outsidePisteDist?: number;
    pisteMask: number;
    nearestCenterX: number;
    corridorHalfWidth: number;
    islandMask: number;
    nearestTrailIdx?: number;
  };
  getNormalInto?: (x: number, z: number, out: { x: number; y: number; z: number }) => void;
  getTrailInfoInto?: (
    x: number,
    z: number,
    out: {
      outsidePisteDist: number;
      pisteMask: number;
      nearestCenterX: number;
      corridorHalfWidth: number;
      islandMask: number;
      nearestTrailIdx?: number;
    },
  ) => void;
}

export interface TrailSnowForecast {
  inputs: import('./surfaceCalibration.ts').SurfaceInputs;
  minDepthCm: number;
  surface: PerceivedSurface;
  powder: number;
  corduroy: number;
  ice: number;
  wetness: number;
  mogulM: number;
  groomed: boolean;
}

export interface HourlyWeatherPoint {
  baseDepthCm?: number;
  summitDepthCm?: number;
  trailSnow?: TrailSnowForecast[];
  patrolDelayActive?: boolean;
  hour: number;
  baseTempC: number;
  midTempC: number;
  summitTempC: number;
  freezingLevelM: number;
  snowLineM?: number;
  cloudCover: number;
  snowfallCmHr: number;
  rainMmHr?: number;
  relativeHumidityPct?: number;
  wetBulbTempC?: number;
  visibilityKm?: number;
  shortwaveWm2?: number;
  summitWindKmh: number;
  windGustKmh?: number;
  windDirectionDeg?: number;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  visibilityContrast: number;
  rideScore: number;
  avgCrust?: number;
  conditionIcon: 'sun' | 'partly' | 'cloud' | 'snow' | 'wind';
}

export interface ZoneCallout {
  id: 'summit' | 'mid' | 'base';
  title: string;
  elevationM: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  tempC: number;
  windKmh: number;
  sunLabel: string;
  surfaceLabel: string;
  subDetail: string;
}

export interface RideVerdict {
  overallScore: number;
  ratingLabel: string;
  headline: string;
  bestWindow: string;
  bestZone: string;
  gearTip: string;
}

export type ExperienceFactorId = 'powder_base' | 'smoothness' | 'grip' | 'weather' | 'flow';

export interface ExperienceFactorItem {
  id: ExperienceFactorId;
  label: string;
  score: number; // 1.0 .. 10.0
  tier: 'good' | 'warn' | 'low';
  detail: string;
}

export interface ExperienceReport {
  overallScore: number; // 1.0 .. 10.0
  tier: 'good' | 'warn' | 'low';
  summaryLabel: string;
  factors: ExperienceFactorItem[];
}

export interface RegionalResortRanking {
  resort: ResortProfile;
  rank: number;
  score: number;
  tier: 'good' | 'warn' | 'low';
  ratingLabel: string;
  freshCm: number;
  baseCm: number;
  windKmh: number;
  midTempC: number;
  standoutTag: string;
  dataSource?: 'live' | 'modified' | 'preset';
  simTelemetry?: SimulationTelemetry;
  factors?: ExperienceFactorItem[];
  hourlyScores?: Array<{ hour: number; score: number }>;
  bestWindow?: string;
  windHoldActive?: boolean;
}

export interface RegionalRecommendation {
  region: RegionSpec;
  winner: RegionalResortRanking;
  winnerReason: string;
  rankings: RegionalResortRanking[];
  isWatchlist?: boolean;
}

export type SkierArchetype =
  | 'beginner'
  | 'carver'
  | 'mogulist'
  | 'freestyler'
  | 'tucker'
  | 'snake_leader'
  | 'snake_kid'
  | 'group_member'
  | 'patrol';

export type SkierTypeCategory =
  | 'beginner'
  | 'carver'
  | 'mogulist'
  | 'freestyler'
  | 'tucker'
  | 'school'
  | 'group'
  | 'patrol';

export type SkierState =
  | 'skiing'
  | 'hesitating'
  | 'hockey_stop'
  | 'fallen'
  | 'waiting_friend'
  | 'resting'
  | 'strapping_in'
  | 'queued'
  | 'riding_lift'
  | 'unloading'
  | 'route_complete';

export type PerceivedSurface =
  | 'Corduroy'
  | 'Fresh Powder'
  | 'Packed Chalk'
  | 'Spring Corn'
  | 'Heavy Slush'
  | 'Sun Crust'
  | 'Moguls'
  | 'Blue Ice';

export type CompassOctant = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type ElevationBandId = 'base' | 'mid' | 'top';

export interface AspectBandCell {
  octant: CompassOctant;
  band: ElevationBandId;
  cellCount: number;
  coverage: 'modeled' | 'none';
  surface: PerceivedSurface | null;
  snowDepthCm: number;
  sunExposure: number;
  elevationM: number;
}

export interface AspectElevationRose {
  hour: number;
  baseElevM: number;
  midElevM: number;
  summitElevM: number;
  cells: AspectBandCell[];
  modeledWedges: number;
  totalWedges: 24;
}

export interface VerticalMountainTelemetry {
  baseElevM: number;
  midElevM: number;
  summitElevM: number;
  baseTempC: number;
  midTempC: number;
  summitTempC: number;
  freezingLevelM: number;
  freezingLevelFrac01: number;
  dayMinFreezeM: number;
  dayMaxFreezeM: number;
  inversionActive: boolean;
  inversionStartHour: number | null;
  inversionHours: number;
  windSpeedKmh: number;
  windGustKmh: number;
  windDirectionDeg: number;
  windCompassLabel: string;
  sunriseHour: number | null;
  sunsetHour: number | null;
  solarPeakHour: number;
}

export type ObstacleType = 'slow_sign' | 'safety_net';

export interface PlacedObstacle {
  id: number;
  type: ObstacleType;
  x: number;
  z: number;
  yaw: number;
  halfWidth: number;
  radius: number;
}

export interface SkierAgent {
  id: number;
  archetype: SkierArchetype;
  equipment: EquipmentType;
  stance: StanceSide;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  yaw: number;
  headYaw: number;
  carveLean: number;
  wedgeAngle: number;
  boardSlideAngle: number;
  curvature: number;
  turnPhase: number;
  turnFreq: number;
  turnAmp: number;
  targetSpeed: number;
  fear: number;
  patience: number;
  fatigue: number;
  skill: number;
  perceivedSurface: PerceivedSurface;
  nearestTtc: number;
  alertLevel: 0 | 1 | 2;
  state: SkierState;
  transferRunStarted?: boolean;
  stateTimer: number;
  groupId: number;
  leaderId: number;
  trailChoice: 'west' | 'east';
  assignedTrailIdx?: number;
  pendingTrailEntry?: number;
  approachLiftIdx?: number;
  skippedMidLiftMask?: number;
  stationDetour?: readonly { x: number; z: number }[];
  terminalContact?: { index: number; x: number; z: number; since: number; last: number };
  lastTrailSeg?: number;
  lastTrailProgM?: number;
  lastJunctionId?: number;
  liftRoute?: {
    trail: number;
    openMask: number;
    turn?: { junctionId: number; targetTrail: number; progress: number; x: number; z: number; radius: number };
  };
  laneBias: number;
  jacketColor: number;
  pathHistory: Float32Array;
  pathHead: number;
  assignedChairIdx: number;
  assignedLiftIdx?: number;
  seatSlot: number;
  queueEnterTime: number;
  lastCrestPauseRun: number;
  lastNearMissTime: number;
  runsCompleted?: number;
  airborne?: boolean;
  airTimeSec?: number;
  verticalMeters?: number;
  peakSpeedKmh?: number;
  carveG?: number;
  slipIntensity?: number;
  snowPowder?: number;
  snowIce?: number;
  inBaseApproach?: boolean;
  lastGroupWaitRun?: number;
  speedCheckActive?: boolean;
}

export interface PlayerControlInput {
  steer: number; // -1 (Left: A / ArrowLeft) .. +1 (Right: D / ArrowRight)
  tuck: boolean; // W / ArrowUp
  brake: boolean; // S / ArrowDown
  jump?: boolean; // Space (Ollie / Roller Pop)
}

export interface PlayerLapSummary {
  lapNumber: number;
  trailName: string;
  verticalM: number;
  durationSec: number;
  peakSpeedKmh: number;
  peakCarveG: number;
  airTimeSec: number;
  dominantSurface: PerceivedSurface;
}

export interface ElevationSnowBand {
  id: 'summit' | 'mid' | 'base';
  title: string;
  elevationM: number;
  tempC: number;
  surfaceLabel: string;
  stateTier: 'powder' | 'corduroy' | 'corn' | 'crust' | 'slush' | 'ice';
}

export interface ElevationSnowProfile {
  bands: [ElevationSnowBand, ElevationSnowBand, ElevationSnowBand]; // [summit, mid, base]
  freezingLevelM: number;
  freezingLevelFrac01: number; // 0 at base, 1 at summit
  baseElevM: number;
  summitElevM: number;
}

export interface HeadToHeadPhysicsDelta {
  resortA: RegionalResortRanking;
  resortB: RegionalResortRanking;
  winnerId: string;
  scoreDelta: number;
  avgSpeedKmhDelta: number;
  scrapedIcePctDelta: number;
  mogulCmDelta: number;
  liftWaitSecDelta: number | null;
  openLiftsA: number;
  totalLiftsA: number;
  openLiftsB: number;
  totalLiftsB: number;
  verdictSummary: string;
}

export interface SnowcatState {
  active: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  leg: 'downhill' | 'uphill';
  passOffset: number;
}

export interface LiftChairState {
  index: number;
  s: number; // [0, 1) loop parameter
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll?: number;
  ascending: boolean;
  riders: number[]; // one entry per seat (-1 if empty)
}

export interface PersonaTelemetrySlice {
  count: number;
  avgSpeedKmh: number;
  avgSpeedRatio: number;
  avgSlipIntensity: number;
  avgCarveG: number;
  avgFatigue: number;
  avgFear: number;
  brakingSharePct: number;
}

export interface SimulationTelemetry {
  activeSkiers: number;
  totalSkiers: number;
  avgSpeedKmh: number;
  scrapedIcePct: number;
  mogulIndex: number;
  peakMogulReliefCm: number;
  p90MogulReliefCm?: number;
  personaMogulReliefCm?: Partial<Record<RiderProfile, number>>;
  nearMissPerMin: number;
  wipeoutCount: number;
  liftOccupancyAvg: number; // 0..6
  liftOccupancyPct: number; // 0..100
  liftQueueGroups: number;
  liftQueueSingles: number;
  liftWaitAvgSec: number;
  primaryLiftSampleWaitSec?: number;
  primaryLiftWaitRangeSec?: [number, number];
  singlesEfficiencyDeltaPct: number;
  singlesDeltaMeasured?: boolean;
  snowcatActive: boolean;
  trackedOutPct?: number;
  simStepMs?: number;
  airborneSkiers?: number;
  avgSpeedRatio?: number;
  avgSlipIntensity?: number;
  avgCarveG?: number;
  avgFatigue?: number;
  avgFear?: number;
  wipeoutRatePerMin?: number;
  brakingSharePct?: number;
  personaTelemetry?: Partial<Record<RiderProfile, PersonaTelemetrySlice>>;
  windHoldActive?: boolean;
  openLiftsCount?: number;
  totalLiftsCount?: number;
  windScouredPct?: number;
  leeLoadedPowderPct?: number;
}

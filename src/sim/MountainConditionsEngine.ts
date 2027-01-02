import { isOpeningGrooming, type OperationsObservation } from './forecastTrust.ts';
import { datedSolarTerms, type DatedSolarTerms } from './datedSolarTerms.ts';
import { FORECAST_ENGINE_VERSION } from './forecastTrust.ts';
import { activeCalibration, classifySurface, predictTrailSurface } from './surfaceCalibration.ts';
import { getResortTempBiasOffset } from './stationBiasCalibration.ts';
import {
  buildRoseBucketMap,
  computeVerticalMountainTelemetry,
  sampleAspectRoseFromGrids,
  sampleAspectRoseFromPackedState,
  type RoseBucketMap,
} from './aspectSnowRose.ts';
import {
  WORLD_MAX_X,
  WORLD_MAX_Z,
  WORLD_MIN_X,
  WORLD_MIN_Z,
  getBaseElevation,
  getSlopeAngleDeg,
  getSurfaceNormal,
  getTrailInfo,
} from './BowlTerrain.ts';
import { SNOW_MAX_X, SNOW_MAX_Z, SNOW_MIN_X, SNOW_MIN_Z, type SnowField } from './SnowField.ts';
import { ResortSectorTerrain } from './ResortSectorTerrain.ts';
import { HEAVENLY_TAHOE_PROFILE, HEAVENLY_TAHOE_SCENARIOS } from './resorts/heavenlyTahoe.ts';
import {
  DEFAULT_FORECAST_SCENARIOS,
  RESORT_LIST,
  getComparisonRegionSpec,
  getComparisonResorts,
  getResortProfile,
} from './resorts/resortRegistry.ts';
import {
  computeWetBulbTempC,
  type LiveHourlySlot,
  type LiveResortWeatherPayload,
} from './liveResortFeed.ts';
import type {
  AspectElevationRose,
  ElevationSnowBand,
  ElevationSnowProfile,
  EquipmentMode,
  ExperienceFactorItem,
  ExperienceReport,
  GroomingMode,
  HeadToHeadPhysicsDelta,
  HourlyWeatherPoint,
  PerceivedSurface,
  RegionId,
  RegionalRecommendation,
  RegionalResortRanking,
  ResortProfile,
  RiderProfile,
  RideVerdict,
  ScenarioId,
  ScenarioSpec,
  SeasonId,
  SimulationTelemetry,
  TerrainSurfaceProvider,
  TrailDifficulty,
  TrailSnowForecast,
  UnitSystem,
  VerticalMountainTelemetry,
  WeatherEditContext,
  WeatherObservation,
  WeatherOverrides,
  ZoneCallout,
} from './types.ts';

export const WEATHER_GRID_SIZE = 128;

export { HEAVENLY_TAHOE_PROFILE, HEAVENLY_TAHOE_SCENARIOS as TAHOE_SCENARIOS };
export type { ScenarioSpec };

export const DEFAULT_BOWL_TERRAIN_PROVIDER: TerrainSurfaceProvider = {
  id: 'alpine-bowl-default',
  localBaseY: 11.5,
  localSummitY: 162.0,
  worldBounds: { minX: WORLD_MIN_X, maxX: WORLD_MAX_X, minZ: WORLD_MIN_Z, maxZ: WORLD_MAX_Z },
  snowBounds: { minX: SNOW_MIN_X, maxX: SNOW_MAX_X, minZ: SNOW_MIN_Z, maxZ: SNOW_MAX_Z },
  getElevation: getBaseElevation,
  getNormal: getSurfaceNormal,
  getSlopeDeg: getSlopeAngleDeg,
  getTrailInfo,
};

export interface SolarPosition {
  elevationDeg: number;
  azimuthDeg: number;
  compassLabel: string;
  sunDir: { x: number; y: number; z: number };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function compassSector(deg: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

/** Shortest-arc circular angular interpolation (avoids 350° -> 10° crossing through 180°). */
export function lerpAngleDeg(aDeg: number, bDeg: number, f: number): number {
  const delta = ((((bDeg - aDeg) % 360) + 540) % 360) - 180;
  return (((aDeg + delta * f) % 360) + 360) % 360;
}

export function formatHourLabel(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.round((hour - h) * 60);
  const mm = m === 60 ? 0 : m;
  const hh = m === 60 ? h + 1 : h;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatTemp(tempC: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${Math.round((tempC * 9) / 5 + 32)}°F`;
  }
  const rounded = Math.round(tempC);
  return `${rounded > 0 ? '+' : ''}${rounded}°C`;
}

export function formatElev(elevM: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${Math.round(elevM * 3.28084).toLocaleString('en-US')} ft`;
  }
  return `${Math.round(elevM).toLocaleString('en-US')} m`;
}

export function formatWind(windKmh: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${Math.round(windKmh * 0.621371)} mph`;
  }
  return `${Math.round(windKmh)} km/h`;
}

export function formatSnowRate(cmHr: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${(cmHr / 2.54).toFixed(1)} in/h`;
  }
  return `${cmHr.toFixed(1)} cm/h`;
}

export function formatDepth(cm: number, units: UnitSystem): string {
  if (units === 'imperial') {
    if (cm <= 0.1) return '0 in';
    const inches = cm / 2.54;
    return cm < 10.16 ? `${Number(inches.toFixed(1))} in` : `${Math.round(inches)} in`;
  }
  return `${Math.round(cm)} cm`;
}

export function formatPrecipRain(mmHr: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${(mmHr / 25.4).toFixed(2)} in/h`;
  }
  return `${mmHr.toFixed(1)} mm/h`;
}

export function formatVisibility(km: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${(km * 0.621371).toFixed(1)} mi`;
  }
  return `${km.toFixed(km >= 10 ? 0 : 1)} km`;
}

export interface MogulScaleInfo {
  tier: 'smooth' | 'comfy' | 'medium' | 'deep';
  bandIndex: 0 | 1 | 2 | 3 | 4;
  shortLabel: string;
  rideFeel: string;
  skillLevel: string;
  hudBadge: string;
  detail: string;
}

/** Human-scale mogul crest relief classifier for 3D pins, Simple mode & Reference Guide. */
export function classifyMogulScale(reliefCm: number): MogulScaleInfo {
  const absCm = Math.abs(reliefCm);
  if (absCm < 12) {
    return {
      tier: 'smooth',
      bandIndex: 0,
      shortLabel: 'Smooth',
      rideFeel: 'Smooth Ride',
      skillLevel: 'All Levels',
      hudBadge: 'Smooth · Easy',
      detail: 'Flat corduroy or tiny ripples — effortless cruising for everyone',
    };
  }
  if (absCm < 25) {
    return {
      tier: 'comfy',
      bandIndex: 1,
      shortLabel: 'Comfy',
      rideFeel: 'Comfy Ride',
      skillLevel: 'Easy · Beginner+',
      hudBadge: 'Comfy · Easy',
      detail: 'Ankle-high soft rollers — comfortable, forgiving turns',
    };
  }
  if (absCm < 40) {
    return {
      tier: 'medium',
      bandIndex: 2,
      shortLabel: 'Athletic',
      rideFeel: 'Bumpy Ride',
      skillLevel: 'Intermediate',
      hudBadge: 'Moderate · Int',
      detail: 'Knee-high bumps — moderate effort, active knee absorption',
    };
  }
  if (absCm < 55) {
    return {
      tier: 'deep',
      bandIndex: 3,
      shortLabel: 'Deep · Expert',
      rideFeel: 'Hard Ride',
      skillLevel: 'Expert',
      hudBadge: 'Hard · Expert',
      detail: 'Deep knee-high moguls — tiring, technical lines for experts',
    };
  }
  return {
    tier: 'deep',
    bandIndex: 4,
    shortLabel: 'Deep · Expert',
    rideFeel: 'Very Hard Ride',
    skillLevel: 'Expert',
    hudBadge: 'Very Hard · Expert',
    detail: 'Thigh-deep mogul troughs — steep, punishing bumps for experts',
  };
}

/** Plain-language label for 24h fresh snowfall accumulation (input in cm). */
export function classifyFreshSnow(freshCm: number): string {
  if (freshCm < 1) return 'None';
  if (freshCm < 6) return 'Dusting';
  if (freshCm < 16) return 'Refill';
  if (freshCm < 30) return 'Pow Day';
  return 'Deep Storm';
}

/** Plain-language wind & lift-hold risk tier (inputs in km/h). */
export function classifyWindImpact(
  windKmh: number,
  gustKmh = windKmh * 1.25,
): { tier: 'calm' | 'breezy' | 'slow' | 'hold'; shortLabel: string } {
  if (windKmh >= 75 || gustKmh >= 95) {
    return { tier: 'hold', shortLabel: 'Hold Risk' };
  }
  if (windKmh >= 55 || gustKmh >= 72) {
    return { tier: 'slow', shortLabel: 'Lift Slow' };
  }
  if (windKmh >= 30) {
    return { tier: 'breezy', shortLabel: 'Breezy' };
  }
  return { tier: 'calm', shortLabel: 'Calm' };
}

function deriveVisibilityKm(cloudCover: number, snowfallCmHr: number): number {
  return clamp(24 * (1 - cloudCover * 0.72) - snowfallCmHr * 2.8, 0.4, 24);
}

function scenarioInputs(spec: ScenarioSpec, settledBaseCm: number, resort?: ResortProfile): WeatherOverrides {
  const coldPowRh =
    resort && resort.baseElevationM < 900 && spec.defaults.basePeakTempC > -1.0
      ? 88
      : resort && resort.baseElevationM < 1300
        ? 74
        : 58;
  const rh =
    spec.id === 'sierra_cement'
      ? 92
      : spec.id === 'flat_light_wind'
        ? 86
        : spec.id === 'cold_powder'
          ? coldPowRh
          : spec.id === 'freeze_thaw_ice'
            ? 44
            : 46;
  return {
    ...spec.defaults,
    settledBaseCm,
    overnightFreshCm: spec.overnightFreshCm,
    relativeHumidityPct: rh,
    rainMmHr: 0,
    visibilityKm: Number(deriveVisibilityKm(spec.defaults.cloudCover, spec.defaults.snowfallCmHr).toFixed(1)),
    windGustKmh: Math.round(spec.defaults.summitWindKmh * 1.32),
    windDirectionDeg: 235,
  };
}

function liveSnowInputs(feed: LiveResortWeatherPayload): Pick<WeatherOverrides, 'settledBaseCm' | 'overnightFreshCm'> {
  const opening = feed.openingSnowpack;
  if (!opening) {
    return {
      settledBaseCm: clamp(feed.settledBaseCm, 0, 500),
      overnightFreshCm: clamp(Math.round(feed.past24hSnowCm), 0, 120),
    };
  }
  // The opening depth already includes the fresh snow that is on the ground.
  const freshCm = clamp(opening.freshSnowCm, 0, Math.min(120, opening.baseDepthCm));
  return {
    settledBaseCm: clamp(opening.baseDepthCm - freshCm, 0, 500),
    overnightFreshCm: freshCm,
  };
}

export const SCENARIO_SOLAR_DAY = {
  jan: { day: 18, label: 'Jan 18' }, feb: { day: 49, label: 'Feb 18' }, mar: { day: 81, label: 'Mar 22' },
} as const;

/** Astronomical solar elevation, azimuth & world vector for any latitude/longitude/timezone/season/aspect. */
export function computeSolarPosition(
  latitudeDeg: number,
  season: SeasonId,
  solarHour: number,
  downhillCompassBearingDeg: number,
  longitudeDeg = -120,
  utcOffsetHours = -8,
  terms?: DatedSolarTerms,
): SolarPosition {
  const dayOfYear = SCENARIO_SOLAR_DAY[season].day;
  const declDeg = 23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81));
  const declRad = terms?.declinationRad ?? degToRad(declDeg);
  const latRad = degToRad(latitudeDeg);
  const standardMeridianDeg = (terms?.utcOffsetHours ?? utcOffsetHours) * 15;
  const solarNoonHour = 12 + (standardMeridianDeg - longitudeDeg) / 15 - (terms?.equationOfTimeMinutes ?? 0) / 60;
  const hourAngleRad = degToRad((solarHour - solarNoonHour) * 15);

  const sinEl = clamp(
    Math.sin(latRad) * Math.sin(declRad) + Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad),
    -1,
    1,
  );
  const elRad = Math.asin(sinEl);
  const elevationDeg = (elRad * 180) / Math.PI;

  const yAz = -Math.sin(hourAngleRad);
  const xAz = Math.cos(latRad) * Math.tan(declRad) - Math.sin(latRad) * Math.cos(hourAngleRad);
  const azimuthDeg = ((((Math.atan2(yAz, xAz) * 180) / Math.PI) % 360) + 360) % 360;

  const relAzRad = degToRad(azimuthDeg - downhillCompassBearingDeg);
  const effElRad = degToRad(Math.max(0.5, elevationDeg));
  const cosEl = Math.cos(effElRad);
  const sx = -Math.sin(relAzRad) * cosEl;
  const sy = Math.sin(effElRad);
  const sz = Math.cos(relAzRad) * cosEl;
  const invLen = 1 / Math.hypot(sx, sy, sz);

  return {
    elevationDeg,
    azimuthDeg,
    compassLabel: compassSector(azimuthDeg),
    sunDir: { x: sx * invLen, y: sy * invLen, z: sz * invLen },
  };
}

export interface SnapshotSurfaceStats {
  avgPowder: number;
  avgIce: number;
  avgSlush: number;
  avgCrust: number;
  avgCorduroy: number;
  avgCorn: number;
  modelPeakMogulCm: number;
  slopesGroomed: boolean;
  crowdFactor: number;
  peakHourlyScore: number;
}

export interface MountainConditionsSnapshot {
  upperPisteSampleCount: number;
  baseDepthCm: number;
  summitDepthCm: number;
  snowLineM: number;
  isRainingAtBase: boolean;
  meanPackDensityKgM3: number;
  coldContentPct: number;
  breakableCrustRisk: number;
  windSlabIndex: number;
  surfaceStats: SnapshotSurfaceStats;
  experience: ExperienceReport;
  equipmentMode?: EquipmentMode;
  dataSource: 'preset' | 'live_api' | 'live_modified';
  liveSourceLabel: string;
  liveObservedAtLabel: string;
  weatherEdited: boolean;
  weatherObservation?: WeatherObservation;
  operations?: OperationsObservation;
  resortOperations?: OperationsObservation;
  publicationRevision?: string;
  snotelSummary: string | null;
  compassWindLabel: string;
  resort: ResortProfile;
  season: SeasonId;
  scenarioId: ScenarioId;
  overrides: WeatherOverrides;
  selectedHour: number;
  solar: SolarPosition;
  hourly: HourlyWeatherPoint[];
  currentPoint: HourlyWeatherPoint;
  zones: ZoneCallout[];
  verdict: RideVerdict;
  freezingLevelLocalY: number;
  liftWindFactor: number;
  /** Estimated fresh-snow water content % (6-9% champagne Japow, 10-14% packed pow, 16-22% heavy Sierra cement). */
  freshSnowDensityPct: number;
  /** True during early-morning avalanche mitigation hold on steep alpine lifts after 35+ cm overnight dumps. */
  patrolDelayActive: boolean;
  /** 24-wedge (8 compass octants × 3 elevation bands) aspect snow rose at morning (10:00), afternoon (14:00), and current hour. */
  aspectRose?: {
    morning: AspectElevationRose;
    afternoon: AspectElevationRose;
    current: AspectElevationRose;
  };
  /** Vertical elevation, freezing-line, inversion, wind, and astronomical daylight telemetry. */
  verticalTelemetry?: VerticalMountainTelemetry;
}

/**
 * Estimates fresh-snow water density % from mid-mountain wet-bulb temperature and ridge wind compaction
 * (Roebber/Judson-Doesken alpine SLR curve), optionally blended with measured SNOTEL snowpack density.
 */
export function computeFreshSnowDensityPct(
  midWetBulbC: number,
  summitWindKmh: number,
  snotelDensityPct?: number,
): number {
  // Base thermal curve: ~6.5% at -14°C -> ~10.5% at -5°C -> ~18.5% at -0.5°C -> ~22% at +1°C
  const thermal =
    midWetBulbC <= -12
      ? 6.5
      : midWetBulbC <= -4
        ? 6.5 + ((midWetBulbC + 12) / 8) * 4.5
        : 11.0 + clamp((midWetBulbC + 4) / 4.5, 0, 1.2) * 8.5;
  const windPack = clamp(Math.max(0, summitWindKmh - 24) * 0.055, 0, 3.2);
  let density = thermal + windPack;
  if (typeof snotelDensityPct === 'number' && Number.isFinite(snotelDensityPct) && snotelDensityPct >= 4 && snotelDensityPct <= 45) {
    // Bulk SNOTEL density runs higher than fresh surface snow, so clamp its contribution gently
    const freshFromSnotel = clamp(snotelDensityPct * 0.62, 6, 23);
    density = density * 0.68 + freshFromSnotel * 0.32;
  }
  return Math.round(clamp(density, 6, 24) * 10) / 10;
}

interface StaticTerrainLut {
  cellX: Float32Array;
  cellY: Float32Array;
  cellZ: Float32Array;
  cellElevM: Float32Array;
  cellElevFrac: Float32Array;
  cellElevBin: Uint8Array;
  cellNx: Float32Array;
  cellNy: Float32Array;
  cellNz: Float32Array;
  cellSlopeDeg: Float32Array;
  cellSinSlope: Float32Array;
  cellSteepWear: Float32Array;
  cellInitMogul: Float32Array;
  cellSlopeGate: Float32Array;
  cellPisteMask: Float32Array;
  cellTrailIdx: Int16Array;
  cellTrafficWeight: Float32Array;
  cellWindExposure: Float32Array;
  cellSkyView: Float32Array;
  cellCanopyCover: Float32Array;
  cellDiffuseShade: Float32Array;
  pisteIndices: Int32Array;
  packedStatic: Float32Array;
  worldHeightLut: Float32Array;
  worldMaxY: number;
  roseBuckets?: RoseBucketMap;
}

interface TerrainGeometryBase {
  cellX: Float32Array;
  cellY: Float32Array;
  cellZ: Float32Array;
  cellElevFrac: Float32Array;
  cellElevBin: Uint8Array;
  cellNx: Float32Array;
  cellNy: Float32Array;
  cellNz: Float32Array;
  cellSlopeDeg: Float32Array;
  cellSinSlope: Float32Array;
  cellSteepWear: Float32Array;
  cellInitMogul: Float32Array;
  cellSlopeGate: Float32Array;
  cellPisteMask: Float32Array;
  cellTrailIdx: Int16Array;
  cellTrafficWeight: Float32Array;
  cellIslandMask: Float32Array;
  cellSkyView: Float32Array;
  cellCanopyCover: Float32Array;
  cellDiffuseShade: Float32Array;
  pisteIndices: Int32Array;
  packedBase: Float32Array;
  worldHeightLut: Float32Array;
  worldMaxY: number;
}

const TERRAIN_GEOMETRY_CACHE = new WeakMap<TerrainSurfaceProvider, TerrainGeometryBase>();
const TERRAIN_LUT_CACHE = new WeakMap<TerrainSurfaceProvider, Map<string, StaticTerrainLut>>();
const SOLAR_SHADOW_CACHE = new WeakMap<TerrainSurfaceProvider, Map<string, Uint8Array>>();

function getSolarDirectLut(
  resort: ResortProfile,
  terrain: TerrainSurfaceProvider,
  season: SeasonId,
  lut: StaticTerrainLut,
  terms?: DatedSolarTerms,
): Uint8Array {
  const key = `${terrain.id}:${resort.id}:${resort.baseElevationM}:${resort.summitElevationM}:${resort.downhillCompassBearingDeg}:${resort.latitudeDeg}:${resort.longitudeDeg}:${resort.utcOffsetHours}:${terms?.date ?? season}:v2`;
  const cache = SOLAR_SHADOW_CACHE.get(terrain) ?? new Map();
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }

  const n = WEATHER_GRID_SIZE;
  const total = n * n;
  const subSteps = 33; // 08:00..16:00 inclusive at 0.25h increments
  const out = new Uint8Array(subSteps * total);

  const wb = terrain.worldBounds;
  const nMinus1 = n - 1;
  const invSpanX = nMinus1 / Math.max(1e-6, wb.maxX - wb.minX);
  const invSpanZ = nMinus1 / Math.max(1e-6, wb.maxZ - wb.minZ);
  const minX = wb.minX;
  const minZ = wb.minZ;
  const worldMaxYCutoff = lut.worldMaxY - 0.5;
  const worldHeight = lut.worldHeightLut;

  for (let stepIdx = 0; stepIdx < subSteps; stepIdx++) {
    const h = 8.0 + stepIdx * 0.25;
    const solar = computeSolarPosition(
      resort.latitudeDeg,
      season,
      h,
      resort.downhillCompassBearingDeg,
      resort.longitudeDeg,
      resort.utcOffsetHours,
      terms,
    );
    if (solar.elevationDeg <= 2) continue;

    const sx = solar.sunDir.x;
    const sy = solar.sunDir.y;
    const sz = solar.sunDir.z;
    const base = stepIdx * total;

    for (let i = 0; i < total; i++) {
      const dotSun = lut.cellNx[i] * sx + lut.cellNy[i] * sy + lut.cellNz[i] * sz;
      if (dotSun <= 0.02) continue;

      const x0 = lut.cellX[i];
      const y0 = lut.cellY[i] + 0.45;
      const z0 = lut.cellZ[i];
      let lit = 1;
      for (let m = 1; m <= 6; m++) {
        const dist = m * 26.0;
        const rayY = y0 + sy * dist;
        if (rayY > worldMaxYCutoff) break;
        const ux = (x0 + sx * dist - minX) * invSpanX;
        const vz = (z0 + sz * dist - minZ) * invSpanZ;
        const ix = ux <= 0 ? 0 : ux >= nMinus1 ? nMinus1 : (ux + 0.5) | 0;
        const iz = vz <= 0 ? 0 : vz >= nMinus1 ? nMinus1 : (vz + 0.5) | 0;
        if (worldHeight[iz * n + ix] > rayY + 0.5) {
          lit = 0;
          break;
        }
      }

      if (lit === 1) {
        const geom = dotSun * (1 - lut.cellCanopyCover[i] * 0.58);
        const q = Math.round(geom * 255);
        out[base + i] = q > 255 ? 255 : q;
      }
    }
  }

  SOLAR_SHADOW_CACHE.set(terrain, cache);
  // Bound memory when replaying daily forecasts across multiple winters.
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

function getTerrainGeometryBase(terrain: TerrainSurfaceProvider): TerrainGeometryBase {
  const cached = TERRAIN_GEOMETRY_CACHE.get(terrain);
  if (cached) return cached;

  const n = WEATHER_GRID_SIZE;
  const total = n * n;
  const cellX = new Float32Array(total);
  const cellY = new Float32Array(total);
  const cellZ = new Float32Array(total);
  const cellElevFrac = new Float32Array(total);
  const cellElevBin = new Uint8Array(total);
  const cellNx = new Float32Array(total);
  const cellNy = new Float32Array(total);
  const cellNz = new Float32Array(total);
  const cellSlopeDeg = new Float32Array(total);
  const cellSinSlope = new Float32Array(total);
  const cellSteepWear = new Float32Array(total);
  const cellInitMogul = new Float32Array(total);
  const cellSlopeGate = new Float32Array(total);
  const cellPisteMask = new Float32Array(total);
  const cellTrailIdx = new Int16Array(total).fill(-1);
  const cellTrafficWeight = new Float32Array(total);
  const cellIslandMask = new Float32Array(total);
  const cellSkyView = new Float32Array(total);
  const cellCanopyCover = new Float32Array(total);
  const cellDiffuseShade = new Float32Array(total);
  const packedBase = new Float32Array(total * 10);
  const worldHeightLut = new Float32Array(total);

  const wb = terrain.worldBounds;
  const sb = terrain.snowBounds;
  const worldSpanX = wb.maxX - wb.minX;
  const worldSpanZ = wb.maxZ - wb.minZ;
  const snowSpanX = sb.maxX - sb.minX;
  const snowSpanZ = sb.maxZ - sb.minZ;
  const localElevSpan = Math.max(1e-3, terrain.localSummitY - terrain.localBaseY);

  let worldMaxY = -Infinity;
  for (let iz = 0; iz < n; iz++) {
    const wzWorld = wb.minZ + ((iz + 0.5) / n) * worldSpanZ;
    for (let ix = 0; ix < n; ix++) {
      const wxWorld = wb.minX + ((ix + 0.5) / n) * worldSpanX;
      const wh = terrain.getElevation(wxWorld, wzWorld);
      worldHeightLut[iz * n + ix] = wh;
      if (wh > worldMaxY) worldMaxY = wh;
    }
  }

  const rawTrails = (terrain as { compiledTrails?: ReadonlyArray<{ spec: { difficulty: TrailDifficulty } }> })
    .compiledTrails;

  for (let iz = 0; iz < n; iz++) {
    const z = sb.minZ + (iz / (n - 1)) * snowSpanZ;
    const steepZone = Math.exp(-((z - 25) * (z - 25)) / (48 * 48));
    const mergeZone = Math.exp(-((z + 75) * (z + 75)) / (32 * 32));
    for (let ix = 0; ix < n; ix++) {
      const x = sb.minX + (ix / (n - 1)) * snowSpanX;
      const idx = iz * n + ix;
      const y = terrain.getElevation(x, z);
      const norm = terrain.getNormal(x, z);
      const trail = terrain.getTrailInfo(x, z);
      const slopeDeg = terrain.getSlopeDeg(x, z);

      const elevT = clamp((y - terrain.localBaseY) / localElevSpan, 0, 1);
      const sinSlope = Math.sin(degToRad(slopeDeg));
      const tIdx = trail.nearestTrailIdx ?? -1;
      let slopeGate = clamp((slopeDeg - 13.0) / 11.0, 0, 1.25);
      if (rawTrails && tIdx >= 0 && tIdx < rawTrails.length) {
        const diff = rawTrails[tIdx].spec.difficulty;
        if (diff === 'easy') {
          slopeGate = clamp((slopeDeg - 14.0) / 14.0, 0, 0.35);
        } else if (diff === 'intermediate') {
          slopeGate = clamp((slopeDeg - 13.0) / 11.0, 0, 0.85);
        } else {
          slopeGate = clamp((slopeDeg - 12.0) / 10.5, 0, 1.30);
        }
      }

      cellX[idx] = x;
      cellY[idx] = y;
      cellZ[idx] = z;
      cellElevFrac[idx] = elevT;
      cellElevBin[idx] = (elevT * 16 + 0.5) | 0;
      cellNx[idx] = norm.x;
      cellNy[idx] = norm.y;
      cellNz[idx] = norm.z;
      cellSlopeDeg[idx] = slopeDeg;
      cellSinSlope[idx] = sinSlope;
      cellInitMogul[idx] = 0.05 * smoothstep(14, 24, slopeDeg);
      cellSlopeGate[idx] = slopeGate;
      cellPisteMask[idx] = trail.pisteMask;
      cellTrailIdx[idx] = tIdx;
      cellIslandMask[idx] = trail.islandMask;

      const outsideDist =
        trail.outsidePisteDist ?? Math.abs(x - trail.nearestCenterX) - trail.corridorHalfWidth;
      // Sky-view factor for isotropic Rayleigh/cloud diffuse sky irradiance
      const svf = clamp(
        0.5 * (1 + norm.y) - 0.12 * clamp(Math.max(0, outsideDist) / 45, 0, 1),
        0.32,
        1.0,
      );
      cellSkyView[idx] = svf;
      // Conifer canopy cover across central tree island & spruce-lined trail margins
      const edgeTrees =
        Math.exp(-Math.pow((outsideDist - 4.0) / 13.0, 2)) * (1 - smoothstep(225, 265, z));
      const canopy = clamp(trail.islandMask * 0.78 + edgeTrees * 0.58, 0, 0.82);
      const diffuseShade = svf * (1 - canopy * 0.42);
      cellCanopyCover[idx] = canopy;
      cellDiffuseShade[idx] = diffuseShade;

      const lateralCenter = Math.exp(
        -Math.pow((x - trail.nearestCenterX) / Math.max(12, trail.corridorHalfWidth * 0.65), 2),
      );
      const trafficWeight =
        trail.pisteMask * (0.28 + 0.72 * lateralCenter) * (0.55 + 0.9 * steepZone + 0.45 * mergeZone);
      cellTrafficWeight[idx] = trafficWeight;
      cellSteepWear[idx] = clamp((slopeDeg - 18) / 14, 0, 1) * trafficWeight;

      const so = idx * 10;
      packedBase[so] = elevT;
      packedBase[so + 1] = trail.pisteMask;
      packedBase[so + 2] = trafficWeight;
      packedBase[so + 4] = canopy;
      packedBase[so + 5] = diffuseShade;
      packedBase[so + 6] = sinSlope;
      packedBase[so + 7] = slopeGate;
      packedBase[so + 8] = norm.x;
      packedBase[so + 9] = norm.z;
    }
  }

  const pisteIdxList: number[] = [];
  for (let i = 0; i < total; i++) {
    if (cellPisteMask[i] > 0.25) {
      pisteIdxList.push(i);
    }
  }
  const base: TerrainGeometryBase = {
    cellX,
    cellY,
    cellZ,
    cellElevFrac,
    cellElevBin,
    cellNx,
    cellNy,
    cellNz,
    cellSlopeDeg,
    cellSinSlope,
    cellSteepWear,
    cellInitMogul,
    cellSlopeGate,
    cellPisteMask,
    cellTrailIdx,
    cellTrafficWeight,
    cellIslandMask,
    cellSkyView,
    cellCanopyCover,
    cellDiffuseShade,
    pisteIndices: Int32Array.from(pisteIdxList),
    packedBase,
    worldHeightLut,
    worldMaxY,
  };
  TERRAIN_GEOMETRY_CACHE.set(terrain, base);
  return base;
}

function buildStaticTerrainLut(
  resort: ResortProfile,
  terrain: TerrainSurfaceProvider,
): StaticTerrainLut {
  const key = `${terrain.id}:${resort.id}:${resort.baseElevationM}:${resort.summitElevationM}:${resort.downhillCompassBearingDeg}:v5`;
  const cache = TERRAIN_LUT_CACHE.get(terrain) ?? new Map();
  const cached = cache.get(key);
  if (cached) return cached;

  const base = getTerrainGeometryBase(terrain);
  const total = WEATHER_GRID_SIZE * WEATHER_GRID_SIZE;
  const cellElevM = new Float32Array(total);
  const cellWindExposure = new Float32Array(total);
  const packedStatic = new Float32Array(base.packedBase);
  const elevSpan = resort.summitElevationM - resort.baseElevationM;
  const ridgeSpan = resort.summitElevationM - resort.midElevationM;

  for (let idx = 0; idx < total; idx++) {
    const elevM = resort.baseElevationM + base.cellElevFrac[idx] * elevSpan;
    cellElevM[idx] = elevM;
    const ridgeBoost = clamp((elevM - resort.midElevationM) / ridgeSpan, 0, 1);
    const windExposure = clamp(
      (0.18 + ridgeBoost * 0.75 - base.cellIslandMask[idx] * 0.25) * (1 - base.cellCanopyCover[idx] * 0.52),
      0.05,
      1.0,
    );
    cellWindExposure[idx] = windExposure;
    packedStatic[idx * 10 + 3] = windExposure;
  }

  const lut: StaticTerrainLut = {
    cellX: base.cellX,
    cellY: base.cellY,
    cellZ: base.cellZ,
    cellElevM,
    cellElevFrac: base.cellElevFrac,
    cellElevBin: base.cellElevBin,
    cellNx: base.cellNx,
    cellNy: base.cellNy,
    cellNz: base.cellNz,
    cellSlopeDeg: base.cellSlopeDeg,
    cellSinSlope: base.cellSinSlope,
    cellSteepWear: base.cellSteepWear,
    cellInitMogul: base.cellInitMogul,
    cellSlopeGate: base.cellSlopeGate,
    cellPisteMask: base.cellPisteMask,
    cellTrailIdx: base.cellTrailIdx,
    cellTrafficWeight: base.cellTrafficWeight,
    cellWindExposure,
    cellSkyView: base.cellSkyView,
    cellCanopyCover: base.cellCanopyCover,
    cellDiffuseShade: base.cellDiffuseShade,
    pisteIndices: base.pisteIndices,
    packedStatic,
    worldHeightLut: base.worldHeightLut,
    worldMaxY: base.worldMaxY,
  };
  TERRAIN_LUT_CACHE.set(terrain, cache);
  cache.set(key, lut);
  return lut;
}

function stepSubstepKernel(
  total: number,
  state: Float32Array,
  packedStatic: Float32Array,
  elevBin: Uint8Array,
  shadowLut: Uint8Array,
  shadowBase: number,
  bins: Float32Array,
  params: Float32Array,
  flags: number,
  hourlyOut: Float64Array,
): void {
  const doEvolve = (flags & 1) !== 0;
  const isHourlyMark = (flags & 4) !== 0;
  const hasSnowfall = (flags & 8) !== 0;
  const hasWind = (flags & 16) !== 0;

  let pisteSum = 0;
  let iceSum = 0;
  let slushSum = 0;
  let powSum = 0;
  let crustSum = 0;
  let cornSum = 0;
  let mogulSum = 0;
  let coldSum = 0;

  if (!doEvolve) {
    if (isHourlyMark) {
      for (let i = 0; i < total; i++) {
        if (packedStatic[i * 10 + 1] > 0.35) {
          pisteSum++;
          const ko = i * 8;
          const wetV = state[ko];
          const iceV = state[ko + 5];
          iceSum += iceV;
          const slRaw = (wetV - 0.3) * 1.5;
          slushSum += slRaw <= 0 ? 0 : slRaw >= 1 ? 1 : slRaw;
          powSum += state[ko + 1];
          crustSum += state[ko + 2];
          mogulSum += Math.abs(state[ko + 4]);
          coldSum += state[ko + 7];
          if (wetV >= 0.08 && wetV <= 0.30 && iceV < 0.25) {
            cornSum++;
          }
        }
      }
    }
    hourlyOut[0] = pisteSum;
    hourlyOut[1] = iceSum;
    hourlyOut[2] = slushSum;
    hourlyOut[3] = powSum;
    hourlyOut[4] = crustSum;
    hourlyOut[5] = cornSum;
    hourlyOut[6] = mogulSum;
    hourlyOut[7] = coldSum;
    return;
  }

  const beamScale = params[0];
  const diffusePool = params[1];
  const baseTempC = params[2];
  const tempSpanC = params[3];
  const stepDtH = params[4];
  const snowFallRate = params[5];
  const windKmh = params[6];
  const windNorm = params[7];
  const windFromX = params[8];
  const windFromZ = params[9];
  const lwBase = params[10];
  const lwCanopySlope = params[11];
  const qLatent = params[12];
  const crowdTrafficScalar = params[13];
  const cordWearMult = params[14];
  const iceEquipMult = params[15];
  const mogulEquipMult = params[16];
  const trendWeight = params[17], weatherBaseStep = params[18], weatherSummitStep = params[19];

  for (let i = 0; i < total; i++) {
    const so = i * 10;
    const ko = i * 8;
    const irrRaw = shadowLut[shadowBase + i] * beamScale + diffusePool * packedStatic[so + 5];
    const irr = irrRaw <= 0 ? 0 : irrRaw >= 1 ? 1 : irrRaw;

    const piste = packedStatic[so + 1];

    if (doEvolve) {
      const elevFrac = packedStatic[so];
      const windExp = packedStatic[so + 3];
      const tAir = baseTempC + elevFrac * tempSpanC;
      const bo = elevBin[i] * 6;

      let wet = state[ko];
      let pow = state[ko + 1];
      let crust = state[ko + 2];
      let cord = state[ko + 3];
      let mogul = state[ko + 4];
      let ice = state[ko + 5];
      let depth = state[ko + 6];
      let coldContent = state[ko + 7];

      // A. Wet-bulb precipitation phase, dendritic fluff loft, orographic enhancement & wind crystal fragmentation
      const snowFrac = bins[bo];
      const rainFrac = bins[bo + 1];
      if (hasSnowfall) {
        const wcRaw = (windKmh * windExp - 24) / 55;
        const windCrystalIntact = 1 - 0.28 * (wcRaw <= 0 ? 0 : wcRaw >= 1 ? 1 : wcRaw);
        if (snowFrac > 0.01) {
          const snowCm = snowFallRate * snowFrac * bins[bo + 2] * stepDtH;
          const snowAcc = snowCm / 13.5;
          const powRaw = pow + snowAcc * (1 - bins[bo + 3] * 0.55) * windCrystalIntact;
          pow = powRaw >= 1 ? 1 : powRaw <= 0 ? 0 : powRaw;
          const crustAdd = crust + snowAcc * (1 - windCrystalIntact) * 0.25;
          crust = crustAdd >= 1 ? 1 : crustAdd <= 0 ? 0 : crustAdd;
          const wetAdd = wet + snowAcc * bins[bo + 4];
          wet = wetAdd >= 1 ? 1 : wetAdd <= 0 ? 0 : wetAdd;
          depth += snowCm;
          ice = Math.max(0, ice - snowAcc * 0.90);
          crust = Math.max(0, crust - snowAcc * 0.72 * windCrystalIntact);
          cord = Math.max(0, cord - snowAcc * 0.38);
          mogul *= 1 - Math.min(0.25, snowAcc * 0.35);
        }
      } else if (pow > 0.35) {
        // Overburden gravitational densification/settlement when fresh storm pauses
        depth = Math.max(0, depth - pow * 0.16 * stepDtH);
      }
      const precipRain = snowFallRate * rainFrac + bins[bo + 5];
      if (precipRain > 0.05) {
        const rainHit = (precipRain * stepDtH) / 8.0;
        const wetRain = wet + rainHit * 0.85;
        wet = wetRain >= 1 ? 1 : wetRain;
        pow = Math.max(0, pow - rainHit * 1.4);
        cord = Math.max(0, cord - rainHit * 0.8);
        mogul *= 1 - Math.min(0.08, rainHit * 0.14);
        depth = Math.max(0, depth - precipRain * 0.18 * Math.max(0, tAir) * stepDtH);
        coldContent = Math.max(0, coldContent - rainHit * 1.2);
      }

      // B. Wind scour vs. sheltered leeward snow drifting (coupled with compass wind vector!)
      if (hasWind) {
        const wdfRaw = 1 + 0.35 * (packedStatic[so + 8] * windFromX + packedStatic[so + 9] * windFromZ);
        const windDirFactor = wdfRaw <= 0.55 ? 0.55 : wdfRaw >= 1.45 ? 1.45 : wdfRaw;
        const dirExp = windExp * windDirFactor;
        if (dirExp > 0.42) {
          const scour = windNorm * dirExp * stepDtH * 0.32;
          pow = Math.max(0, pow - scour);
          const crustScour = crust + scour * 0.54;
          crust = crustScour >= 1 ? 1 : crustScour;
          depth = Math.max(0, depth - scour * 3.5);
        } else if (dirExp < 0.36 && tAir < 0.8) {
          const snowFeed = hasSnowfall ? 1 + Math.min(0.85, (snowFallRate * snowFrac) * 0.45) : 1;
          const drift = windNorm * (0.36 - dirExp) * stepDtH * 0.32 * snowFeed;
          const powDrift = pow + drift;
          pow = powDrift >= 1 ? 1 : powDrift;
          depth += drift * 2.4;
          cord = Math.max(0, cord - drift * 0.25);
          mogul *= 1 - Math.min(0.12, drift * 0.22);
        }
      }

      // C. Coupled surface energy balance (SVF diffuse, canopy IR blanket, wind sensible heat, RH latent cooling, cold content)
      const albRaw = 0.77 + pow * 0.12 - wet * 0.21 - ice * 0.13;
      const albedo = albRaw <= 0.50 ? 0.50 : albRaw >= 0.90 ? 0.90 : albRaw;
      const qSolar = irr * (1 - albedo) * 7.2;
      const qLongwave = lwBase + packedStatic[so + 4] * lwCanopySlope;
      const wcConv = (windKmh * windExp) / 65;
      const windConv = 0.72 + (wcConv <= 0 ? 0 : wcConv >= 0.95 ? 0.95 : wcConv);
      const qSensible = tAir * 0.148 * windConv;
      const heat = qSolar + qSensible + qLongwave + qLatent;

      let maxEqWet = 0.02;
      if (tAir >= 0.8) {
        maxEqWet = 1.0;
      } else if (tAir > -2.5) {
        const mwRaw = ((tAir + 2.5) / 3.3) * (0.20 + irr * 0.10);
        maxEqWet = mwRaw <= 0 ? 0 : mwRaw >= 0.28 ? 0.28 : mwRaw;
      }

      if (heat > 0.10) {
        const ccUse = Math.min(coldContent, heat * 0.42 * stepDtH);
        coldContent -= ccUse;
        const effHeat = Math.max(0, heat - ccUse / (0.42 * stepDtH));
        if (effHeat > 0.12 && wet < maxEqWet) {
          const meltCap = Math.min(0.32, maxEqWet - wet);
          const meltRaw = (effHeat - 0.12) * 0.20 * stepDtH;
          const melt = meltRaw <= 0 ? 0 : meltRaw >= meltCap ? meltCap : meltRaw;
          crust = Math.max(0, crust - melt * 1.45);
          ice = Math.max(0, ice - melt);
          pow = Math.max(0, pow - melt * 1.15);
          const wetMelt = wet + melt * (1.0 - ice * 0.38);
          wet = wetMelt <= 0 ? 0 : wetMelt >= maxEqWet ? maxEqWet : wetMelt;
          depth = Math.max(0, depth - melt * 3.8);
          if (piste <= 0.12 || crowdTrafficScalar < 0.005) {
            mogul *= 1 - melt * 0.04;
          }
        }
      } else if (heat < -0.10) {
        if (wet > 0.03) {
          // Clear-sky exposed bowls lose radiative longwave heat faster than conifer-canopy glades
          const radExposure = 1.08 - packedStatic[so + 4] * 0.42;
          const rfRaw = (-heat - 0.10) * 0.26 * radExposure * stepDtH;
          const refreeze = rfRaw <= 0 ? 0 : rfRaw >= wet ? wet : rfRaw;
          const slushIceMult = wet > 0.26 ? 1.45 : 0.72;
          wet = Math.max(0, wet - refreeze);
          const crRf = crust + refreeze * 1.38;
          crust = crRf >= 1 ? 1 : crRf;
          const iceRf = ice + refreeze * (0.42 + Math.abs(mogul) * 0.45) * slushIceMult;
          ice = iceRf >= 0.95 ? 0.95 : iceRf;
        } else {
          const ccGain = coldContent + (-heat - 0.10) * 0.20 * stepDtH;
          coldContent = ccGain >= 1 ? 1 : ccGain;
        }
      }

      // Two-regime Colbeck hydrology: pendular corn stays held in capillary pores (<=0.22),
      // while excess funicular slush drains downhill faster off steep pitches & pools on flat runouts
      if (wet > 0.22) {
        wet = Math.max(0.22, wet - (wet - 0.22) * (0.05 + 0.42 * packedStatic[so + 6]) * stepDtH);
      }

      // D. Crowd traffic erosion, thin-base wear & slope/plasticity/discipline-coupled mogul growth
      if (piste > 0.12) {
        const traffic = packedStatic[so + 2] * crowdTrafficScalar;
        const thinBaseFactor = depth < 45 ? (45 - depth) / 45 : 0;
        const thinBaseBoost = 1.0 + thinBaseFactor * 0.85;

        cord = Math.max(0, cord - traffic * 0.28 * cordWearMult);
        pow = Math.max(0, pow - traffic * 0.19);

        const powBuffer = Math.max(0.18, 1.0 - pow * 1.25);
        // Pure skier traffic on deep, cold, dry snow scrapes corduroy into firm Packed Chalk,
        // NOT glacial Blue Ice. Exceeding the Blue Ice threshold (>0.32) requires melt-freeze crust,
        // thin cover scraping down to a frozen sub-base, or prior refreeze ice.
        const crustIceWeight = tAir <= -6.0 ? 0.35 : 0.72;
        const warmPolishFactor = tAir > -3.0 && tAir < 0.5 ? ((tAir + 3.0) / 3.5) * 0.08 : 0;
        const trafficIceCeiling = Math.min(
          0.94,
          0.24 + crust * crustIceWeight + thinBaseFactor * 0.58 + warmPolishFactor,
        );
        const scrapeRate =
          traffic * (0.095 + crust * 0.18) * (1 - wet * 0.72) * powBuffer * iceEquipMult * thinBaseBoost;
        if (ice < trafficIceCeiling) {
          const iceNext = ice + scrapeRate;
          ice = iceNext >= trafficIceCeiling ? trafficIceCeiling : iceNext <= 0 ? 0 : iceNext;
        }

        const plastRaw = 0.85 + wet * 1.05 + irr * (tAir > -4 ? 0.20 : 0.05) + pow * 0.35 - crust * 0.45 - ice * 0.30;
        const plasticity = plastRaw <= 0.28 ? 0.28 : plastRaw >= 1.75 ? 1.75 : plastRaw;
        const mogNext = mogul + traffic * 0.095 * packedStatic[so + 7] * plasticity * mogulEquipMult;
        mogul = mogNext >= 0.56 ? 0.56 : mogNext <= 0 ? 0 : mogNext;
      }

      state[ko] = wet;
      state[ko + 1] = pow;
      state[ko + 2] = crust;
      state[ko + 3] = cord;
      state[ko + 4] = mogul;
      state[ko + 5] = ice;
      const weatherStep = weatherBaseStep + elevFrac * (weatherSummitStep - weatherBaseStep);
      state[ko + 6] = Math.max(0, depth + trendWeight * (state[ko + 6] + weatherStep - depth));
      state[ko + 7] = coldContent;
    }

    if (isHourlyMark && piste > 0.35) {
      pisteSum++;
      const wetV = state[ko];
      const iceV = state[ko + 5];
      iceSum += iceV;
      const slRaw = (wetV - 0.3) * 1.5;
      slushSum += slRaw <= 0 ? 0 : slRaw >= 1 ? 1 : slRaw;
      powSum += state[ko + 1];
      crustSum += state[ko + 2];
      mogulSum += Math.abs(state[ko + 4]);
      coldSum += state[ko + 7];
      if (wetV >= 0.08 && wetV <= 0.30 && iceV < 0.25) {
        cornSum++;
      }
    }
  }

  hourlyOut[0] = pisteSum;
  hourlyOut[1] = iceSum;
  hourlyOut[2] = slushSum;
  hourlyOut[3] = powSum;
  hourlyOut[4] = crustSum;
  hourlyOut[5] = cornSum;
  hourlyOut[6] = mogulSum;
  hourlyOut[7] = coldSum;
}

export class MountainConditionsEngine {
  public readonly gridSize = WEATHER_GRID_SIZE;
  public resort: ResortProfile;
  private terrain: TerrainSurfaceProvider;

  // Packed RGBA float-backed state arrays exposed to SnowField + GPU shader
  public readonly sunGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  private readonly airTemperatureGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly wetnessGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly powderGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly crustGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly corduroyGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly mogulGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly iceGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly depthGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly coldContentGrid = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE);
  public readonly weatherRgba = new Uint8Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE * 4);
  public weatherDirty = true;

  // Cached static terrain geometry on 128x128 grid + cache-contiguous AoS scratch buffers
  private currentLut!: StaticTerrainLut;
  private packedStatic!: Float32Array;
  private cellElevM!: Float32Array;
  private cellElevBin!: Uint8Array;
  private cellSteepWear!: Float32Array;
  private cellInitMogul!: Float32Array;
  private cellTrailIdx!: Int16Array;
  private summitPisteCells: number[] = [];
  private summitDepthCells: number[] = [];
  private trailSampleCells: number[][] = [];
  private trailDifficulties: TrailDifficulty[] = [];
  private readonly packedState = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE * 8);
  private readonly cachedPackedState = new Float32Array(WEATHER_GRID_SIZE * WEATHER_GRID_SIZE * 8);
  private cachedSolveKey = '';
  private cachedLutRef: StaticTerrainLut | null = null;
  private cachedLiveRef: LiveResortWeatherPayload | null = null;
  private cachedStepIdx = -1;
  private cachedBaseDepthCm = 0;
  private dailyForecast: HourlyWeatherPoint[] = [];
  private skipTelemetry = false;
  private cachedMorningRose: AspectElevationRose | null = null;
  private cachedAfternoonRose: AspectElevationRose | null = null;
  private readonly diurnalCheckpoints = Array.from({ length: 9 }, (_, hour) => ({
    stepIdx: hour * 4,
    valid: false,
    baseDepthCm: 0,
    packedState: undefined as Float32Array | undefined,
  }));
  private readonly elevBinsBuf = new Float32Array(17 * 6);
  private readonly kernelParams = new Float32Array(20);
  private readonly hourlyStatsOut = new Float64Array(8);

  public season: SeasonId;
  public scenarioId: ScenarioId = 'bluebird_corn';
  public equipmentMode: EquipmentMode = 'both';
  public liveFeed: LiveResortWeatherPayload | null = null;
  public dataSource: 'preset' | 'live_api' | 'live_modified' = 'preset';
  public overrides: WeatherOverrides;
  private weatherEdited = false;
  private editedWeatherObservation?: WeatherObservation;
  public selectedHour = 10.0;
  public crowdFactor = 1.0;
  public slopesGroomed = false;
  public groomingMode: GroomingMode = 'realistic';
  public groomedBaselineHour = 8.0;
  public readonly trailGroomOverrides = new Map<number, boolean>();
  public snapshot!: MountainConditionsSnapshot;

  constructor(
    resort: ResortProfile = HEAVENLY_TAHOE_PROFILE,
    terrain: TerrainSurfaceProvider = DEFAULT_BOWL_TERRAIN_PROVIDER,
    initialWeather?: { feed: LiveResortWeatherPayload; hour: number },
  ) {
    this.resort = resort;
    this.terrain = terrain;
    const spec = this.getScenarioSpec(this.scenarioId);
    this.season = spec.defaultSeason;
    this.overrides = scenarioInputs(spec, 100, resort);

    this.applyTerrainLut(buildStaticTerrainLut(resort, terrain), terrain);
    if (initialWeather) this.setLiveFeed(initialWeather.feed, initialWeather.hour);
    else this.solveAtHour(this.selectedHour);
  }

  private applyTerrainLut(lut: StaticTerrainLut, terrain: TerrainSurfaceProvider = this.terrain): void {
    this.currentLut = lut;
    this.packedStatic = lut.packedStatic;
    this.cellElevM = lut.cellElevM;
    const summitCut = this.resort.midElevationM + (this.resort.summitElevationM - this.resort.midElevationM) * 0.55;
    this.summitPisteCells = [];
    for (let i = 0; i < lut.cellElevM.length; i++) {
      if (lut.cellElevM[i] >= summitCut && lut.packedStatic[i * 10 + 1] > 0.3) this.summitPisteCells.push(i);
    }
    this.summitDepthCells = this.summitPisteCells.length > 0 ? this.summitPisteCells : [];
    if (!this.summitDepthCells.length) {
      for (let i = 0; i < lut.cellElevFrac.length; i++) {
        if (lut.cellElevFrac[i] >= 0.85) this.summitDepthCells.push(i);
      }
    }
    this.cellElevBin = lut.cellElevBin;
    this.cellSteepWear = lut.cellSteepWear;
    this.cellInitMogul = lut.cellInitMogul;
    this.cellTrailIdx = lut.cellTrailIdx;
    this.trailDifficulties = terrain.compiledTrails?.map((trail) => trail.spec.difficulty) ?? [];
    const bounds = terrain.snowBounds;
    const last = WEATHER_GRID_SIZE - 1;
    this.trailSampleCells = terrain instanceof ResortSectorTerrain ? terrain.compiledTrails.map((trail, index) =>
      [0.2, 0.5, 0.8].map((fraction) => {
        const point = terrain.samplePointAtProgress(index, trail.coreStartP + fraction * (trail.coreEndP - trail.coreStartP));
        const x = Math.round(clamp((point.x - bounds.minX) / (bounds.maxX - bounds.minX), 0, 1) * last);
        const z = Math.round(clamp((point.z - bounds.minZ) / (bounds.maxZ - bounds.minZ), 0, 1) * last);
        return z * WEATHER_GRID_SIZE + x;
      })) : [];
  }

  private forecastTrailSnow(baseTemp: number, summitTemp: number): TrailSnowForecast[] {
    return this.trailSampleCells.map((cells, trailIdx) => {
      let wetness = 0, powder = 0, crust = 0, corduroy = 0, mogulM = 0, ice = 0, elevationFraction = 0;
      let minDepthCm = Infinity;
      const locked = this.isTrailLockedSmooth(trailIdx);
      const scale = 1 / cells.length;
      for (const cell of cells) {
        const i = cell * 8;
        const state = this.packedState;
        minDepthCm = Math.min(minDepthCm, state[i + 6]);
        wetness += state[i] * scale;
        powder += state[i + 1] * scale;
        crust += state[i + 2] * scale;
        corduroy += (locked ? 0.98 : state[i + 3]) * scale;
        mogulM += (locked ? 0 : state[i + 4]) * scale;
        ice += (locked ? (state[i + 6] < 25 ? state[i + 5] * 0.25 : 0) : state[i + 5]) * scale;
        elevationFraction += this.packedStatic[cell * 10] * scale;
      }
      const temp = baseTemp + (summitTemp - baseTemp) * elevationFraction;
      const inputs = { temp, wetness, powder, crust, ice, mogulM, corduroy };
      return {
        inputs, ...predictTrailSurface(inputs), ice, corduroy, mogulM, minDepthCm, groomed: this.isTrailGroomed(trailIdx),
      };
    });
  }

  private getScenarioSpec(id: ScenarioId): ScenarioSpec {
    return this.resort.scenarios?.[id] ?? DEFAULT_FORECAST_SCENARIOS[id];
  }

  public setResort(
    resort: ResortProfile,
    terrain: TerrainSurfaceProvider = this.terrain,
    preserveWeather = false,
  ): MountainConditionsSnapshot {
    if (preserveWeather && this.resort.id === resort.id) {
      this.resort = resort;
      this.terrain = terrain;
      this.trailGroomOverrides.clear();
      this.applyTerrainLut(buildStaticTerrainLut(resort, terrain), terrain);
      return this.solveAtHour(this.selectedHour);
    }
    this.weatherEdited = false;
    this.editedWeatherObservation = undefined;
    this.resort = resort;
    this.terrain = terrain;
    this.liveFeed = null;
    this.dataSource = 'preset';
    this.groomedBaselineHour = 8.0;
    this.trailGroomOverrides.clear();
    this.applyTerrainLut(buildStaticTerrainLut(resort, terrain), terrain);
    const spec = this.getScenarioSpec(this.scenarioId);
    this.season = spec.defaultSeason;
    this.overrides = scenarioInputs(spec, 100, resort);
    return this.solveAtHour(this.selectedHour);
  }

  /**
   * Configures a shared scratch engine for cross-resort regional ranking and performs
   * a single deterministic solve at `targetHour` (eliminating redundant multi-solve setup).
   */
  public loadForComparison(
    resort: ResortProfile,
    terrain: TerrainSurfaceProvider,
    scenarioId: ScenarioId,
    season: SeasonId,
    equipmentMode: EquipmentMode,
    targetHour?: number,
    livePayload?: LiveResortWeatherPayload,
  ): MountainConditionsSnapshot {
    this.weatherEdited = false;
    this.editedWeatherObservation = undefined;
    this.resort = resort;
    this.terrain = terrain;
    this.equipmentMode = equipmentMode;
    this.scenarioId = scenarioId;
    this.groomedBaselineHour = 8.0;
    this.trailGroomOverrides.clear();
    this.applyTerrainLut(buildStaticTerrainLut(resort, terrain), terrain);

    this.skipTelemetry = true;
    try {
      if (livePayload) return this.setLiveFeed(livePayload, targetHour);

      this.liveFeed = null;
      this.dataSource = 'preset';
      this.season = season;
      this.overrides = scenarioInputs(this.getScenarioSpec(scenarioId), 100, resort);
      return this.solveAtHour(targetHour ?? this.selectedHour);
    } finally {
      this.skipTelemetry = false;
    }
  }

  public setLiveFeed(feed: LiveResortWeatherPayload | null, selectedHour?: number): MountainConditionsSnapshot {
    this.weatherEdited = false;
    this.editedWeatherObservation = undefined;
    this.groomedBaselineHour = 8.0;
    if (!feed) {
      this.liveFeed = null;
      this.dataSource = 'preset';
      const spec = this.getScenarioSpec(this.scenarioId);
      this.season = spec.defaultSeason;
      this.overrides = scenarioInputs(spec, 100, this.resort);
      return this.solveAtHour(this.selectedHour);
    }

    this.liveFeed = feed;
    this.dataSource = 'live_api';
    const month = Number.parseInt((feed.forecastDate ?? feed.localTimeIso).slice(5, 7), 10) || 1;
    this.season = month === 11 || month === 12 || month === 1 ? 'jan' : month === 2 ? 'feb' : 'mar';

    const peakBaseT = feed.hourlySlots.reduce(
      (mx, s) => (s.baseTempC > mx ? s.baseTempC : mx),
      feed.currentBaseTempC,
    );
    const activeHr = clamp(Math.round(feed.localHour * 4) / 4, 8.0, 16.0);
    const activeSlot = this.interpolateLiveSlot(feed.hourlySlots, activeHr);

    this.overrides = {
      ...liveSnowInputs(feed),
      basePeakTempC: clamp(Number(peakBaseT.toFixed(1)), -25, 22),
      relativeHumidityPct: Math.round(activeSlot.relativeHumidityPct),
      cloudCover: clamp(activeSlot.cloudCover, 0, 1),
      visibilityKm: Number(activeSlot.visibilityKm.toFixed(1)),
      snowfallCmHr: Number(activeSlot.snowfallCmHr.toFixed(1)),
      rainMmHr: Number(activeSlot.rainMmHr.toFixed(1)),
      summitWindKmh: Math.round(activeSlot.summitWindKmh),
      windGustKmh: Math.round(activeSlot.windGustKmh),
      windDirectionDeg: Math.round(activeSlot.windDirectionDeg),
    };

    const targetHour = feed.targetDay === 'tomorrow'
      ? 9.0
      : feed.localHour < 8.0 ? 8.5 : feed.localHour > 16.0 ? 15.5 : clamp(Math.round(feed.localHour * 4) / 4, 8.0, 16.0);
    return this.solveAtHour(selectedHour ?? targetHour);
  }

  private interpolateLiveSlot(slots: LiveHourlySlot[], hour: number): LiveHourlySlot {
    if (slots.length === 0) {
      return {
        hour,
        baseTempC: 0,
        summitTempC: -6,
        relativeHumidityPct: 60,
        wetBulbBaseC: -2,
        wetBulbSummitC: -7,
        snowfallCmHr: 0,
        rainMmHr: 0,
        baseSnowDepthCm: 100,
        summitSnowDepthCm: 140,
        freezingLevelM: this.resort.midElevationM,
        cloudCover: 0.2,
        visibilityKm: 16,
        summitWindKmh: 20,
        windGustKmh: 28,
        windDirectionDeg: 235,
        shortwaveWm2: 320,
      };
    }
    const idxLo = clamp(Math.floor(hour - 8), 0, slots.length - 1);
    const idxHi = clamp(idxLo + 1, 0, slots.length - 1);
    const f = clamp(hour - (8 + idxLo), 0, 1);
    const a = slots[idxLo];
    const b = slots[idxHi];
    if (hour === a.hour || a === b) return a;
    const lerp = (u: number, v: number): number => u + (v - u) * f;
    return {
      hour,
      baseTempC: lerp(a.baseTempC, b.baseTempC),
      summitTempC: lerp(a.summitTempC, b.summitTempC),
      relativeHumidityPct: lerp(a.relativeHumidityPct, b.relativeHumidityPct),
      wetBulbBaseC: lerp(a.wetBulbBaseC, b.wetBulbBaseC),
      wetBulbSummitC: lerp(a.wetBulbSummitC, b.wetBulbSummitC),
      snowfallCmHr: lerp(a.snowfallCmHr, b.snowfallCmHr),
      rainMmHr: lerp(a.rainMmHr, b.rainMmHr),
      baseSnowDepthCm: lerp(a.baseSnowDepthCm, b.baseSnowDepthCm),
      summitSnowDepthCm: lerp(a.summitSnowDepthCm, b.summitSnowDepthCm),
      freezingLevelM: lerp(a.freezingLevelM, b.freezingLevelM),
      cloudCover: lerp(a.cloudCover, b.cloudCover),
      visibilityKm: lerp(a.visibilityKm, b.visibilityKm),
      summitWindKmh: lerp(a.summitWindKmh, b.summitWindKmh),
      windGustKmh: lerp(a.windGustKmh, b.windGustKmh),
      windDirectionDeg: lerpAngleDeg(a.windDirectionDeg, b.windDirectionDeg, f),
      shortwaveWm2: lerp(a.shortwaveWm2, b.shortwaveWm2),
    };
  }

  private localYFromElevation(elevM: number): number {
    const t = (elevM - this.resort.baseElevationM) / (this.resort.summitElevationM - this.resort.baseElevationM);
    return this.terrain.localBaseY + t * (this.terrain.localSummitY - this.terrain.localBaseY);
  }

  private sampleHourWeather(hour: number): {
    baseTempC: number;
    summitTempOverrideC?: number;
    relativeHumidityPct: number;
    cloudCover: number;
    visibilityKm: number;
    snowfallCmHr: number;
    rainMmHr: number;
    summitWindKmh: number;
    windGustKmh: number;
    windDirectionDeg: number;
    wetBulbBaseC?: number;
    wetBulbSummitC?: number;
    precip?: LiveHourlySlot['elevationPrecip'];
    liveFreezingLevelM?: number;
    liveShortwaveWm2?: number;
  } {
    if (this.liveFeed && this.dataSource === 'live_api') {
      const slot = this.interpolateLiveSlot(this.liveFeed.hourlySlots, hour);
      const trial = this.liveFeed.elevationWeather;
      const precip = trial ? this.liveFeed.hourlySlots[clamp(Math.ceil(hour) - 8, 0, 8)]?.elevationPrecip : undefined;
      const ridgeExp = this.resort.ridgeExposure ?? 1.0;
      const tempBias = getResortTempBiasOffset(this.resort.id);
      return {
        baseTempC: slot.baseTempC + tempBias,
        summitTempOverrideC: slot.summitTempC + tempBias,
        relativeHumidityPct: slot.relativeHumidityPct,
        cloudCover: slot.cloudCover,
        visibilityKm: slot.visibilityKm,
        snowfallCmHr: precip ? Math.max(precip.baseSnow, precip.summitSnow) : slot.snowfallCmHr,
        rainMmHr: precip?.baseRain ?? slot.rainMmHr,
        precip,
        wetBulbBaseC: trial ? slot.wetBulbBaseC + tempBias : undefined,
        wetBulbSummitC: trial ? slot.wetBulbSummitC + tempBias : undefined,
        summitWindKmh: clamp(slot.summitWindKmh * ridgeExp, 0, 140),
        windGustKmh: clamp(slot.windGustKmh * ridgeExp, 0, 165),
        windDirectionDeg: slot.windDirectionDeg,
        liveFreezingLevelM: Number.isFinite(slot.freezingLevelM) ? slot.freezingLevelM + tempBias * 150 : slot.freezingLevelM,
        liveShortwaveWm2: trial && slot.shortwaveMissing ? undefined : slot.shortwaveWm2,
      };
    }

    const spec = this.getScenarioSpec(this.scenarioId);
    // Diurnal thermal wave rises from morning chill at 08:00 to afternoon peak near 14:15
    const warmCurve = Math.sin(clamp((hour - 8.0) / 6.35, 0, 1) * Math.PI * 0.52);
    const afternoonChill = hour > 14.5 ? (hour - 14.5) * 0.75 : 0;
    const baseMorningT = this.overrides.basePeakTempC - spec.morningTempDropC;
    const baseTempC = baseMorningT + spec.morningTempDropC * warmCurve - afternoonChill;

    const pmFrac = clamp((hour - 11.0) / 5.0, 0, 1);
    const cloudCover = clamp(this.overrides.cloudCover + spec.afternoonCloudDelta * pmFrac, 0, 1);
    const snowfallCmHr = Math.max(0, this.overrides.snowfallCmHr + spec.afternoonSnowDelta * pmFrac);
    const rainMmHr = Math.max(0, this.overrides.rainMmHr ?? 0);
    const summitWindKmh = clamp(this.overrides.summitWindKmh + spec.afternoonWindDelta * pmFrac, 0, 120);
    const gustRatio = this.overrides.windGustKmh
      ? Math.max(1.0, this.overrides.windGustKmh / Math.max(5, this.overrides.summitWindKmh))
      : 1.32;
    const windGustKmh = Math.max(summitWindKmh, summitWindKmh * gustRatio);
    const relativeHumidityPct = clamp(this.overrides.relativeHumidityPct ?? 55, 5, 100);
    const visibilityKm = this.overrides.visibilityKm ?? deriveVisibilityKm(cloudCover, snowfallCmHr);
    const windDirectionDeg = this.overrides.windDirectionDeg ?? 235;
    return {
      baseTempC,
      relativeHumidityPct,
      cloudCover,
      visibilityKm,
      snowfallCmHr,
      rainMmHr,
      summitWindKmh,
      windGustKmh,
      windDirectionDeg,
    };
  }

  /** Alpine lapse rate or observed dual-elevation linear interpolation (supports thermal inversions). */
  public getTempAtElevation(baseTempC: number, elevM: number, summitTempOverrideC?: number): number {
    if (summitTempOverrideC !== undefined) {
      const spanM = Math.max(100, this.resort.summitElevationM - this.resort.baseElevationM);
      const t = clamp((elevM - this.resort.baseElevationM) / spanM, -0.2, 1.2);
      return baseTempC + (summitTempOverrideC - baseTempC) * t;
    }
    const lapseCPerM = (this.resort.lapseRateCPerKm ?? 6.5) / 1000;
    return baseTempC - (elevM - this.resort.baseElevationM) * lapseCPerM;
  }

  public getFreezingLevelM(baseTempC: number, summitTempOverrideC?: number): number {
    if (summitTempOverrideC !== undefined) {
      if (summitTempOverrideC < baseTempC - 0.1) {
        const tZero = baseTempC / (baseTempC - summitTempOverrideC);
        const spanM = Math.max(100, this.resort.summitElevationM - this.resort.baseElevationM);
        return Math.max(0, this.resort.baseElevationM + tZero * spanM);
      }
    }
    const lapseCPerM = (this.resort.lapseRateCPerKm ?? 6.5) / 1000;
    if (baseTempC <= 0) {
      return Math.max(0, this.resort.baseElevationM + baseTempC / lapseCPerM);
    }
    return this.resort.baseElevationM + baseTempC / lapseCPerM;
  }

  public setScenario(id: ScenarioId, resetBase = false): MountainConditionsSnapshot {
    const settledBaseCm = resetBase ? 100 : this.overrides.settledBaseCm;
    this.weatherEdited = settledBaseCm !== 100;
    this.editedWeatherObservation = undefined;
    this.scenarioId = id;
    this.liveFeed = null;
    this.dataSource = 'preset';
    this.groomedBaselineHour = 8.0;
    const spec = this.getScenarioSpec(id);
    this.season = spec.defaultSeason;
    this.overrides = scenarioInputs(spec, settledBaseCm, this.resort);
    return this.solveAtHour(this.selectedHour);
  }

  public setSeason(season: SeasonId): MountainConditionsSnapshot {
    this.season = season;
    return this.solveAtHour(this.selectedHour);
  }

  public setEquipmentMode(mode: EquipmentMode): MountainConditionsSnapshot {
    this.equipmentMode = mode;
    return this.solveAtHour(this.selectedHour);
  }

  private getOpeningGrooming(): Record<string, boolean> | undefined {
    const feed = this.liveFeed;
    const operations = feed?.openingGrooming ?? feed?.operations;
    if (!feed || !operations || !isOpeningGrooming(operations, this.resort.id, this.terrain.id, feed.forecastDate) ||
        !(Date.parse(operations.observedAt) <= feed.fetchedAtMs)) return undefined;
    return operations.groomed;
  }

  /** Every run starts freshly groomed at 08:00 first chair unless explicitly left ungroomed. */
  public isTrailGroomed(trailIdx: number): boolean {
    if (trailIdx >= 0 && this.trailGroomOverrides.has(trailIdx)) {
      return this.trailGroomOverrides.get(trailIdx)!;
    }
    if (this.groomingMode === 'all_ungroomed') return false;
    if (this.groomingMode === 'all_groomed') return true;
    const id = this.terrain.compiledTrails?.[trailIdx]?.spec.id;
    return id ? this.getOpeningGrooming()?.[id] ?? true : true;
  }

  /** Returns true when a run is locked smooth corduroy across all day hours (All Groomed or explicit override). */
  public isTrailLockedSmooth(trailIdx: number): boolean {
    if (trailIdx >= 0 && this.trailGroomOverrides.has(trailIdx)) {
      return this.trailGroomOverrides.get(trailIdx)!;
    }
    return this.groomingMode === 'all_groomed';
  }

  public getLockedSmoothState(): { allLocked: boolean; lockedTrailIds: number[] } {
    if (this.groomingMode === 'all_groomed') {
      let hasFalseOverride = false;
      for (const v of this.trailGroomOverrides.values()) {
        if (!v) {
          hasFalseOverride = true;
          break;
        }
      }
      if (!hasFalseOverride) return { allLocked: true, lockedTrailIds: [] };
      const ids: number[] = [-1];
      for (let i = 0; i < this.trailDifficulties.length; i++) {
        if (this.trailGroomOverrides.get(i) !== false) ids.push(i);
      }
      return { allLocked: false, lockedTrailIds: ids };
    }
    const ids: number[] = [];
    for (const [idx, v] of this.trailGroomOverrides.entries()) {
      if (v) ids.push(idx);
    }
    return { allLocked: false, lockedTrailIds: ids };
  }

  /** Set global grooming policy and re-solve snowpack from 08:00 morning groom. */
  public setGroomingMode(mode: GroomingMode): MountainConditionsSnapshot {
    this.groomingMode = mode;
    this.slopesGroomed = mode === 'all_groomed';
    this.groomedBaselineHour = 8.0;
    this.trailGroomOverrides.clear();
    return this.solveAtHour(this.selectedHour);
  }

  /** Re-grooms every run cleanly into corduroy at the currently viewed hour, wearing naturally from there. */
  public reGroomAtCurrentHour(): MountainConditionsSnapshot {
    this.groomingMode = 'realistic';
    this.slopesGroomed = false;
    this.trailGroomOverrides.clear();
    this.groomedBaselineHour = this.selectedHour;
    return this.solveAtHour(this.selectedHour);
  }

  /** Toggle smooth groomed vs natural ungroomed state on a single trail index. */
  public setTrailGroomOverride(trailIdx: number, groomed: boolean): MountainConditionsSnapshot {
    this.trailGroomOverrides.set(trailIdx, groomed);
    return this.solveAtHour(this.selectedHour);
  }

  /** Toggle mountain-wide automatic grooming across all pistes into smooth corduroy. */
  public setSlopesGroomed(groomed: boolean): MountainConditionsSnapshot {
    return this.setGroomingMode(groomed ? 'all_groomed' : 'realistic');
  }

  public setOverrides(patch: Partial<WeatherOverrides>, context?: WeatherEditContext): MountainConditionsSnapshot {
    this.weatherEdited = true;
    const sourceObservation = context?.observation ?? this.getWeatherObservation();
    this.editedWeatherObservation = sourceObservation && {
      localTimeIso: sourceObservation.localTimeIso, cached: sourceObservation.cached,
    };
    if (context?.season) this.season = context.season;
    if (this.dataSource === 'live_api' || this.editedWeatherObservation) {
      this.dataSource = 'live_modified';
      this.liveFeed = null;
    }
    const nextCloud = clamp(patch.cloudCover ?? this.overrides.cloudCover, 0, 1);
    const nextSnowRate = Math.max(0, patch.snowfallCmHr ?? this.overrides.snowfallCmHr);
    const nextWind = clamp(patch.summitWindKmh ?? this.overrides.summitWindKmh, 0, 120);
    const nextGust =
      patch.windGustKmh !== undefined
        ? Math.max(nextWind, patch.windGustKmh)
        : patch.summitWindKmh !== undefined
          ? Math.round(nextWind * 1.32)
          : Math.max(nextWind, this.overrides.windGustKmh ?? Math.round(nextWind * 1.32));
    const nextVis =
      patch.visibilityKm !== undefined
        ? clamp(patch.visibilityKm, 0.2, 25)
        : patch.cloudCover !== undefined || patch.snowfallCmHr !== undefined
          ? Number(deriveVisibilityKm(nextCloud, nextSnowRate).toFixed(1))
          : (this.overrides.visibilityKm ?? Number(deriveVisibilityKm(nextCloud, nextSnowRate).toFixed(1)));

    this.overrides = {
      settledBaseCm: clamp(patch.settledBaseCm ?? this.overrides.settledBaseCm, 0, 500),
      overnightFreshCm: clamp(patch.overnightFreshCm ?? this.overrides.overnightFreshCm, 0, 120),
      basePeakTempC: patch.basePeakTempC ?? this.overrides.basePeakTempC,
      relativeHumidityPct: clamp(patch.relativeHumidityPct ?? this.overrides.relativeHumidityPct ?? 55, 5, 100),
      cloudCover: nextCloud,
      visibilityKm: nextVis,
      snowfallCmHr: nextSnowRate,
      rainMmHr: clamp(patch.rainMmHr ?? this.overrides.rainMmHr ?? 0, 0, 25),
      summitWindKmh: nextWind,
      windGustKmh: nextGust,
      windDirectionDeg: ((patch.windDirectionDeg ?? this.overrides.windDirectionDeg ?? 235) % 360 + 360) % 360,
    };
    return this.solveAtHour(this.selectedHour);
  }

  private getSnowmakingCoverBasis(): 'operator' | 'seasonal_cold' | null {
    const live = this.dataSource === 'live_api' ? this.liveFeed : null;
    if (!live || this.resort.snotelTriplet || this.resort.depthStation) return null;
    if (live.openingSnowpack?.source?.kind === 'station') return null;
    const forecastDate = live.forecastDate ?? live.localTimeIso.slice(0, 10);
    const openingBaseCm = live.openingSnowpack?.baseDepthCm ?? live.settledBaseCm ?? 0;
    if (openingBaseCm >= 30) return null;

    const ops = live.operations;
    if (ops && ops.date === forecastDate) {
      const openReported = ops.lift === 'open' ||
        Object.values(ops.trails ?? {}).includes('open') ||
        Object.values(ops.atlas?.trails ?? {}).includes('open');
      if (openReported) return 'operator';
      return null;
    }

    // Unmonitored winter resorts (e.g. Korean & global mapped resorts without a snow gauge or
    // operator scraper) run extensive machine snowmaking whenever peak-winter temps stay sub-freezing.
    const unmonitoredMapped = this.resort.id.startsWith('kr-') || Boolean(this.resort.regionId?.startsWith('mapped-'));
    if (!unmonitoredMapped) return null;
    const month = Number.parseInt(forecastDate.slice(5, 7), 10);
    const inWinterSeason = this.resort.latitudeDeg < 0
      ? (month >= 6 && month <= 9)
      : (month === 12 || (month >= 1 && month <= 3));
    if (!inWinterSeason) return null;
    const openSlot = live.hourlySlots[0];
    const morningBaseC = openSlot?.baseTempC ?? live.currentBaseTempC;
    const morningSummitC = openSlot?.summitTempC ?? live.currentSummitTempC;
    if (morningBaseC <= -3 && morningSummitC <= -4) return 'seasonal_cold';
    return null;
  }

  private getWeatherObservation(): WeatherObservation | undefined {
    if (!this.liveFeed) return this.editedWeatherObservation;
    const { openingSnowpack, snotel, depthTrendAvailable } = this.liveFeed;
    // Older publications also cleared rejected station readings in the parser.
    const openingDepth = openingSnowpack?.source ?? (openingSnowpack && snotel?.observedAt &&
      snotel.triplet === this.resort.snotelTriplet && this.liveFeed.sourceLabel === `Open-Meteo + SNOTEL ${snotel.triplet.split(':')[0]}`
      ? { kind: 'station' as const, name: snotel.stationName, observedAt: snotel.observedAt }
      : openingSnowpack && !snotel && depthTrendAvailable
        ? { kind: 'weather' as const, forecastTimeLocal: this.liveFeed.completeForecast ? this.liveFeed.localTimeIso : undefined }
        : undefined);
    const snowmakingBasis = this.getSnowmakingCoverBasis();
    const snowmakingCoverInferred = snowmakingBasis !== null;
    return {
      openingDepth,
      ...(snowmakingCoverInferred && { snowmakingCoverInferred: true as const, snowmakingCoverBasis: snowmakingBasis }),
      ...(this.liveFeed.targetDay && { targetDay: this.liveFeed.targetDay }),
      ...(this.liveFeed.openingSnowfallIncomplete && { openingSnowfallIncomplete:true as const }),
      localTimeIso: this.liveFeed.localTimeIso.slice(0, 16),
      cached: Boolean(this.liveFeed.isStaleFallback),
      fetchedAtMs: this.liveFeed.fetchedAtMs,
      forecastDate: this.liveFeed.forecastDate ?? this.liveFeed.localTimeIso.slice(0, 10),
      complete: this.liveFeed.completeForecast === true,
    };
  }

  private hasPatrolDelay(hour: number): boolean {
    return this.overrides.overnightFreshCm >= 35 && hour < 9.75 && (this.resort.ridgeExposure ?? 1) >= 1.12;
  }

  public buildSolveCacheKey(): string {
    const o = this.overrides;
    let groomStr = JSON.stringify(this.getOpeningGrooming() ?? null);
    if (this.trailGroomOverrides.size > 0) {
      for (const [k, v] of this.trailGroomOverrides.entries()) {
        groomStr += `${k}:${v ? 1 : 0},`;
      }
    }
    const snowmakingBasis = this.getSnowmakingCoverBasis();
    const snowmakingKey = snowmakingBasis
      ? `|sm:${snowmakingBasis}:${JSON.stringify(this.liveFeed?.operations?.trails ?? {})}`
      : '';
    const tempBias = this.dataSource === 'live_api' ? getResortTempBiasOffset(this.resort.id) : 0;
    const biasKey = tempBias !== 0 ? `|tb:${tempBias.toFixed(1)}` : '';
    const calKey = activeCalibration.version > 1 ? `|cal:${activeCalibration.version}` : '';
    return `${this.resort.id}|${this.resort.baseElevationM}|${this.resort.summitElevationM}|${this.resort.downhillCompassBearingDeg}|${this.season}|${this.scenarioId}|${this.equipmentMode}|${this.dataSource}|${this.crowdFactor}|${this.slopesGroomed ? 1 : 0}|${this.groomingMode}|${this.groomedBaselineHour}|${groomStr}${snowmakingKey}${biasKey}${calKey}|${o.settledBaseCm}|${o.overnightFreshCm}|${o.basePeakTempC}|${o.relativeHumidityPct ?? 55}|${o.cloudCover}|${o.visibilityKm ?? -1}|${o.snowfallCmHr}|${o.rainMmHr ?? 0}|${o.summitWindKmh}|${o.windGustKmh ?? -1}|${o.windDirectionDeg ?? 235}`;
  }

  private ensureRoseBuckets(): RoseBucketMap {
    const lut = this.currentLut;
    if (!lut.roseBuckets) {
      lut.roseBuckets = buildRoseBucketMap(
        lut.cellNx,
        lut.cellNz,
        lut.cellSlopeDeg,
        lut.cellElevFrac,
        lut.cellElevM,
        lut.cellPisteMask,
        this.resort.downhillCompassBearingDeg,
        this.resort.baseElevationM,
        this.resort.summitElevationM,
      );
    }
    return lut.roseBuckets;
  }

  public solveAtHour(rawHour: number): MountainConditionsSnapshot {
    const targetHour = clamp(rawHour, 8.0, 16.0);
    const solveKey = this.buildSolveCacheKey();
    const cacheKeyMatches =
      solveKey === this.cachedSolveKey &&
      this.currentLut === this.cachedLutRef &&
      this.liveFeed === this.cachedLiveRef;
    if (!cacheKeyMatches) {
      this.dailyForecast = [];
      this.cachedMorningRose = null;
      this.cachedAfternoonRose = null;
      this.cachedStepIdx = -1;
      for (let c = 0; c < this.diurnalCheckpoints.length; c++) {
        this.diurnalCheckpoints[c].valid = false;
      }
    }

    // Build the full forecast once per set of inputs, then restore the selected hour.
    if (!this.dailyForecast.length) {
      this.cachedSolveKey = solveKey;
      this.cachedLutRef = this.currentLut;
      this.cachedLiveRef = this.liveFeed;
      const published = this.dataSource === 'live_api' && this.liveFeed?.publication;
      const trails = this.terrain instanceof ResortSectorTerrain ? this.terrain.compiledTrails : undefined;
      if (published && !this.liveFeed?.elevationWeather && published.model === `${FORECAST_ENGINE_VERSION}/${activeCalibration.version}` &&
          published.terrain === this.terrain.id && published.solveKey === solveKey &&
          trails && published.trails.length === trails.length && published.trails.every((id, i) => id === trails[i].spec.id) &&
          published.hourly.length === 9 && published.hourly.every((point, i) => point.hour === i + 8 && point.trailSnow?.length === trails.length)) {
        this.dailyForecast = published.hourly;
        if (!this.skipTelemetry && targetHour < 14 && !this.cachedAfternoonRose) {
          return this.solveSelectedHour(14, false, targetHour);
        }
      } else {
        return this.solveSelectedHour(16, true, targetHour);
      }
    }
    return this.solveSelectedHour(targetHour, false);
  }

  private solveSelectedHour(targetHour: number, buildForecast: boolean, displayHour = targetHour): MountainConditionsSnapshot {
    this.selectedHour = targetHour;
    const subStepsPerHr = 4;
    const exactStep = (targetHour - 8) * subStepsPerHr;
    const newCheckpointStep = Math.floor(exactStep + 1e-7);
    const finalStep = Math.ceil(exactStep - 1e-7);
    let bestResumeStep = -1;
    let bestRingSlot: (typeof this.diurnalCheckpoints)[number] | null = null;
    if (!buildForecast) {
      if (this.cachedStepIdx >= 0 && this.cachedStepIdx <= newCheckpointStep) {
        bestResumeStep = this.cachedStepIdx;
      }
      for (let c = 0; c < this.diurnalCheckpoints.length; c++) {
        const slot = this.diurnalCheckpoints[c];
        if (slot.valid && slot.stepIdx <= newCheckpointStep && slot.stepIdx > bestResumeStep) {
          bestResumeStep = slot.stepIdx;
          bestRingSlot = slot;
        }
      }
    }
    const canResumeCheckpoint = bestResumeStep >= 0;

    const spec = this.getScenarioSpec(this.scenarioId);
    const n = WEATHER_GRID_SIZE;
    const total = n * n;

    // 1. Initialize 08:00 First-Chair Mountain Snowpack, Elevation Depth Profile & Cold Content
    const hw0 = this.sampleHourWeather(8.0);
    const live = this.dataSource === 'live_api' ? this.liveFeed : null;
    const opening = live?.openingSnowpack;
    // Blend changes only. The early station reading remains the snowpack anchor.
    const trendWeight = live?.snotel && opening && live.depthTrendAvailable ? 0.5 : 0;
    const initPow = clamp((opening?.freshSnowCm ?? this.overrides.overnightFreshCm) / 32, 0, 1);
    const snowmakingBasis = this.getSnowmakingCoverBasis();
    const operatorSnowmaking = snowmakingBasis !== null;
    const snowmakingFloorCm = snowmakingBasis === 'seasonal_cold' ? 48 : 30;
    const rawOpeningBaseCm = opening?.baseDepthCm ?? (this.overrides.settledBaseCm + this.overrides.overnightFreshCm);
    const openingBaseCm = operatorSnowmaking ? Math.max(snowmakingFloorCm, rawOpeningBaseCm) : rawOpeningBaseCm;
    let baseDepthCm = openingBaseCm;
    const elevSpanM = Math.max(100, this.resort.summitElevationM - this.resort.baseElevationM);
    const liveBaseCm = opening?.baseDepthCm ?? live?.settledBaseCm ?? 0;
    const depthDifference = (opening?.summitDepthCm ?? live?.summitSnowDepthCm ?? 0) - liveBaseCm;
    const liveSummitDiff = live?.elevationWeather ? depthDifference : Math.max(0, depthDifference);
    const openingSummitCm = live && opening ? Math.max(0, liveBaseCm + liveSummitDiff) : 0;
    const openingAnchor = live && opening?.anchor && live.depthTrendAvailable ? opening.anchor : undefined;
    const openingSlot = openingAnchor ? live!.hourlySlots.find(slot => slot.hour === 8) : undefined;
    const anchorSpan = openingSlot ? openingSlot.summitSnowDepthCm - openingSlot.baseSnowDepthCm : 0;
    const anchorCorrection = openingSlot && openingAnchor
      ? openingAnchor.depthCm - (openingSlot.baseSnowDepthCm + openingAnchor.fraction * anchorSpan)
      : 0;
    const useAnchorProfile = Boolean(
      openingSlot && openingAnchor &&
      openingAnchor.fraction >= 0 && openingAnchor.fraction <= 1 &&
      openingAnchor.depthCm >= 0 && Number.isFinite(openingAnchor.depthCm) &&
      Number.isFinite(anchorCorrection),
    );
    const initBase = useAnchorProfile ? openingSlot!.baseSnowDepthCm + anchorCorrection : liveBaseCm;
    const initSpan = useAnchorProfile ? anchorSpan : liveSummitDiff;
    const lapseCPerM = (this.resort.lapseRateCPerKm ?? 6.5) / 1000;
    const hw0BaseT = hw0.baseTempC;
    const hw0SpanT =
      hw0.summitTempOverrideC !== undefined ? hw0.summitTempOverrideC - hw0BaseT : -elevSpanM * lapseCPerM;
    const settledBase = this.overrides.settledBaseCm;
    const overnightFresh = this.overrides.overnightFreshCm;
    const history = live?.openingSurface;
    const initCordGroomed = initPow > 0.45 ? 0.35 : 0.96;

    const {
      cellElevM,
      cellElevBin,
      cellSteepWear,
      cellInitMogul,
      packedStatic,
      packedState,
      elevBinsBuf,
      kernelParams,
      hourlyStatsOut,
      wetnessGrid,
      powderGrid,
      crustGrid,
      corduroyGrid,
      mogulGrid,
      iceGrid,
      depthGrid,
      coldContentGrid,
      sunGrid,
      weatherRgba,
    } = this;

    const nTrails = this.trailDifficulties.length;
    const hourly = buildForecast ? [] : this.dailyForecast.slice();
    let startStepIdx = 0;

    let openingUpperMean = 0;
    if (live && opening && this.summitDepthCells.length) {
      for (const i of this.summitDepthCells) {
        openingUpperMean += Math.fround(Math.max(0, initBase + initSpan * packedStatic[i * 10]));
      }
      openingUpperMean /= this.summitDepthCells.length;
    }

    if (canResumeCheckpoint) {
      if (bestRingSlot) {
        packedState.set(bestRingSlot.packedState!);
        baseDepthCm = bestRingSlot.baseDepthCm;
        startStepIdx = bestRingSlot.stepIdx + 1;
      } else {
        packedState.set(this.cachedPackedState);
        baseDepthCm = this.cachedBaseDepthCm;
        startStepIdx = this.cachedStepIdx + 1;
      }
    } else {
      const plazaGroomed = this.isTrailGroomed(-1);
      const trailGroomedLut = new Uint8Array(nTrails);
      const trailClosedLut = new Uint8Array(nTrails);
      const opTrails = operatorSnowmaking ? live?.operations?.trails : undefined;
      for (let t = 0; t < nTrails; t++) {
        trailGroomedLut[t] = this.isTrailGroomed(t) ? 1 : 0;
        const trailId = this.terrain.compiledTrails?.[t]?.spec.id;
        trailClosedLut[t] = trailId && opTrails?.[trailId] === 'closed' ? 1 : 0;
      }

      for (let i = 0; i < total; i++) {
        const so = i * 10;
        const ko = i * 8;
        const elevFrac = packedStatic[so];
        const onPiste = packedStatic[so + 1] > 0.02;
        const tIdx = this.cellTrailIdx[i];
        const groomed = onPiste && (tIdx >= 0 && tIdx < nTrails ? trailGroomedLut[tIdx] === 1 : plazaGroomed);
        const steepWear = cellSteepWear[i];
        const rawCellDepth = live
          ? Math.max(0, initBase + initSpan * elevFrac)
          : Math.max(0, settledBase * (1 + elevFrac * 0.35) + overnightFresh * (1 + elevFrac * 0.22));
        const hasSnowmakingRibbon = operatorSnowmaking && onPiste && !(tIdx >= 0 && tIdx < nTrails && trailClosedLut[tIdx] === 1);
        const cellDepth = hasSnowmakingRibbon ? Math.max(snowmakingFloorCm, rawCellDepth) : rawCellDepth;
        const tMorning = hw0BaseT + elevFrac * hw0SpanT;
        const initCrustVal = live ? (history ? history.base.crust + elevFrac * (history.summit.crust - history.base.crust) : 0) : spec.initialCrust;
        const openingWetness = history ? history.base.wetness + elevFrac * (history.summit.wetness - history.base.wetness) : 0;
        const thinInitIce = cellDepth < 30 ? ((30 - cellDepth) / 30) * 0.16 * steepWear : 0;
        const historyCold = history?.base.coldContent !== undefined && history.summit.coldContent !== undefined
          ? history.base.coldContent + elevFrac * (history.summit.coldContent - history.base.coldContent)
          : 0;
        const ccRaw = Math.max((-tMorning - 0.5) / 11.0, historyCold);
        const iceRaw = (groomed ? initCrustVal * steepWear * 0.32 : 0) + thinInitIce;

        packedState[ko] = openingWetness;
        let localPowder = initPow;
        if (live?.elevationWeather) {
          const { freshBaseCm, freshSummitCm } = live.elevationWeather;
          localPowder = clamp((freshBaseCm + elevFrac * (freshSummitCm - freshBaseCm)) / 32, 0, 1);
        }
        packedState[ko + 1] = groomed ? localPowder * 0.72 : clamp(localPowder * 1.05 + 0.08, 0, 1);
        packedState[ko + 2] = groomed ? initCrustVal * (0.35 + 0.5 * steepWear) : initCrustVal;
        packedState[ko + 3] = groomed ? (localPowder > 0.45 ? 0.35 : 0.96) : 0;
        packedState[ko + 4] = groomed
          ? 0
          : tIdx >= 0
            ? Math.max(cellInitMogul[i], localPowder > 0.45 ? 0.05 : 0.18 * (0.45 + steepWear))
            : onPiste
              ? cellInitMogul[i]
              : 0;
        packedState[ko + 5] = iceRaw <= 0 ? 0 : iceRaw >= 0.94 ? 0.94 : iceRaw;
        packedState[ko + 6] = cellDepth;
        packedState[ko + 7] = ccRaw <= 0 ? 0 : ccRaw >= 1 ? 1 : ccRaw;
      }
    }

    // 2. Step snow physics in 15-minute intervals.
    const stepDtH = 1 / subStepsPerHr;

    const solarTerms = live ? datedSolarTerms(live.forecastDate ?? live.localTimeIso.slice(0, 10), this.resort.regionId) : undefined;
    const shadowLut = getSolarDirectLut(this.resort, this.terrain, this.season, this.currentLut, solarTerms);
    const baselineStepIdx =
      this.groomedBaselineHour > 8.001 ? Math.round((this.groomedBaselineHour - 8.0) * subStepsPerHr) : -1;

    for (let stepIdx = startStepIdx; stepIdx <= finalStep; stepIdx++) {
      const boundary = 8.0 + stepIdx * stepDtH;
      const h = Math.min(targetHour, boundary);
      const hw = this.sampleHourWeather(h);
      const isHourlyMark = buildForecast && stepIdx % subStepsPerHr === 0;
      const elapsed = stepIdx === 0 ? 0 : clamp(targetHour - (boundary - stepDtH), 0, stepDtH);
      const fullStep = stepIdx <= newCheckpointStep;

      // Slot depths are point estimates, so their difference represents one hour of change.
      const rightIndex = Math.max(1, Math.ceil(h) - 8);
      const before = live?.hourlySlots[rightIndex - 1], after = live?.hourlySlots[rightIndex];
      const baseTrend = trendWeight && before && after ? after.baseSnowDepthCm - before.baseSnowDepthCm : 0;
      const summitTrend = trendWeight && before && after ? after.summitSnowDepthCm - before.summitSnowDepthCm : 0;
      if (elapsed > 0) {
        const midHour = boundary - stepDtH + elapsed / 2;
        const mid = this.sampleHourWeather(midHour);
        const midSolar = computeSolarPosition(
          this.resort.latitudeDeg,
          this.season,
          midHour,
          this.resort.downhillCompassBearingDeg,
          this.resort.longitudeDeg,
          this.resort.utcOffsetHours,
          solarTerms,
        );
        const midBaseWb = mid.wetBulbBaseC ?? computeWetBulbTempC(mid.baseTempC, mid.relativeHumidityPct);
        const baseSnowFrac = clamp((0.85 - midBaseWb) / 1.5, 0, 1);
        const midBeam =
          midSolar.elevationDeg > 2
            ? (1 - mid.cloudCover * 0.85) * Math.sin(degToRad(midSolar.elevationDeg))
            : 0;
        const rainRate = mid.precip?.baseRain ?? (mid.snowfallCmHr * (1 - baseSnowFrac) + mid.rainMmHr);
        const newSnow = mid.precip?.baseSnow ?? mid.snowfallCmHr * baseSnowFrac;
        const windMeltBoost = 1 + clamp((mid.summitWindKmh * 0.42) / 60, 0, 0.55);
        const clearSkyChill = (1 - mid.cloudCover) * 0.35;
        const warmDeg = Math.max(0, mid.baseTempC - clearSkyChill);
        const meltCmHr =
          mid.baseTempC <= 0
            ? 0
            : warmDeg * 0.085 * windMeltBoost +
              midBeam * (mid.baseTempC > 0.5 ? 0.14 : 0) +
              rainRate * 0.16 * Math.max(0, mid.baseTempC);
        baseDepthCm = Math.max(0, baseDepthCm + elapsed * ((1 - trendWeight) * (newSnow - meltCmHr) + trendWeight * baseTrend));
      }



      const solar = computeSolarPosition(
        this.resort.latitudeDeg,
        this.season,
        h,
        this.resort.downhillCompassBearingDeg,
        this.resort.longitudeDeg,
        this.resort.utcOffsetHours,
        solarTerms,
      );
      let directBeam =
        solar.elevationDeg > 2 ? (1 - hw.cloudCover * 0.85) * Math.sin(degToRad(solar.elevationDeg * 1.08)) : 0;
      if (hw.liveShortwaveWm2 !== undefined && solar.elevationDeg > 3) {
        const clearSkyWm2 = Math.max(80, 880 * Math.sin(degToRad(solar.elevationDeg)));
        const pyranometerBeam =
          clamp(hw.liveShortwaveWm2 / clearSkyWm2, 0.04, 1.15) * Math.sin(degToRad(solar.elevationDeg));
        directBeam = directBeam * 0.35 + pyranometerBeam * 0.65;
      }
      const diffusePool =
        solar.elevationDeg > 2 ? Math.sin(degToRad(solar.elevationDeg)) * (0.04 + hw.cloudCover * 0.12) : 0;

      const baseTempC = hw.baseTempC;
      const tempSpanC =
        hw.summitTempOverrideC !== undefined
          ? hw.summitTempOverrideC - baseTempC
          : -elevSpanM * lapseCPerM;
      const hasSnowfall = hw.snowfallCmHr > 0.05;
      const hasExplicitRain = hw.rainMmHr > 0.05;
      const wind60 = clamp(hw.summitWindKmh / 60, 0, 1);

      // 17-bin elevation lookup for Stull wet-bulb, phase split & dendritic loft (zero exp/pow in cell loop)
      for (let b = 0; b < 17; b++) {
        const bf = b / 16;
        const bTemp = baseTempC + bf * tempSpanC;
        const bRh = clamp(hw.relativeHumidityPct + bf * 8, 5, 100);
        const bWb = hw.wetBulbBaseC !== undefined && hw.wetBulbSummitC !== undefined
          ? hw.wetBulbBaseC + bf * (hw.wetBulbSummitC - hw.wetBulbBaseC) : computeWetBulbTempC(bTemp, bRh);
        const bo = b * 6;
        const bSnowFrac = clamp((0.85 - bWb) / 1.5, 0, 1);
        // The provider already separated snow (cm) and rain (mm) at both elevations.
        const precip = hw.precip;
        elevBinsBuf[bo] = precip ? (hw.snowfallCmHr > 0
          ? (precip.baseSnow + bf * (precip.summitSnow - precip.baseSnow)) / hw.snowfallCmHr : 0) : bSnowFrac;
        elevBinsBuf[bo + 1] = precip ? 0 : 1 - bSnowFrac;
        if (hasSnowfall) {
          const uDg = (bTemp + 9.5) / 5.5;
          const dgBell = Math.exp(-(uDg * uDg));
          const loftMult = 0.78 + 0.38 * dgBell;
          const orogMult = 1.0 + bf * (0.22 + 0.10 * wind60);
          elevBinsBuf[bo + 2] = precip ? 1 : loftMult * orogMult;
          const rimedTemp = Math.max(bWb, bTemp - 0.6);
          elevBinsBuf[bo + 3] = clamp((rimedTemp + 0.9) / 2.3, 0, 1);
          elevBinsBuf[bo + 4] = clamp((rimedTemp + 0.6) / 2.1, 0, 1) * 0.38;
        } else {
          elevBinsBuf[bo + 2] = 1;
          elevBinsBuf[bo + 3] = 0;
          elevBinsBuf[bo + 4] = 0;
        }
        elevBinsBuf[bo + 5] = precip ? precip.baseRain + bf * (precip.summitRain - precip.baseRain) : hasExplicitRain ? hw.rainMmHr * clamp((bWb + 1.1) / 2.2, 0, 1) * 0.75 : 0;
      }

      const rushMult = 0.65 + 0.55 * Math.sin(clamp((h - 8.2) / 6.2, 0, 1) * Math.PI);
      const cordWearMult = this.equipmentMode === 'snowboard_only' ? 1.22 : this.equipmentMode === 'ski_only' ? 0.92 : 1.0;
      const iceEquipMult = this.equipmentMode === 'snowboard_only' ? 1.16 : this.equipmentMode === 'ski_only' ? 0.94 : 1.0;
      const mogulEquipMult = this.equipmentMode === 'ski_only' ? 1.26 : this.equipmentMode === 'snowboard_only' ? 0.65 : 1.0;

      const hasWind = hw.summitWindKmh > 34;
      const windNorm = hasWind ? clamp((hw.summitWindKmh - 34) / 56, 0, 1) : 0;
      const relWindRad = hasWind ? degToRad(hw.windDirectionDeg - this.resort.downhillCompassBearingDeg) : 0;
      const windFromX = hasWind ? -Math.sin(relWindRad) : 0;
      const windFromZ = hasWind ? Math.cos(relWindRad) : 0;
      const qLatent =
        hw.relativeHumidityPct < 65
          ? -((65 - hw.relativeHumidityPct) / 50) * 0.34
          : hw.relativeHumidityPct > 82
            ? ((hw.relativeHumidityPct - 82) / 18) * 0.22
            : 0;
      const clearFrac = 1 - hw.cloudCover * hw.cloudCover;
      const lwBase = -clearFrac * 0.66 + hw.cloudCover * 0.14;
      const lwCanopySlope = clearFrac * 0.66 * 0.55 + 0.07;
      const beamScale = (directBeam * 1.45) / 255;
      const shadowBase = stepIdx * total;
      const doEvolve = elapsed > 0;

      kernelParams[0] = beamScale;
      kernelParams[1] = diffusePool;
      kernelParams[2] = baseTempC;
      kernelParams[3] = tempSpanC;
      kernelParams[4] = elapsed;
      kernelParams[5] = hw.snowfallCmHr;
      kernelParams[6] = hw.summitWindKmh;
      kernelParams[7] = windNorm;
      kernelParams[8] = windFromX;
      kernelParams[9] = windFromZ;
      kernelParams[10] = lwBase;
      kernelParams[11] = lwCanopySlope;
      kernelParams[12] = qLatent;
      kernelParams[13] = this.crowdFactor * rushMult * elapsed;
      kernelParams[14] = cordWearMult;
      kernelParams[15] = iceEquipMult;
      kernelParams[16] = mogulEquipMult;
      kernelParams[17] = trendWeight;
      kernelParams[18] = baseTrend * elapsed;
      kernelParams[19] = summitTrend * elapsed;

      const flags =
        (doEvolve ? 1 : 0) |
        (isHourlyMark ? 4 : 0) |
        (hasSnowfall ? 8 : 0) |
        (hasWind ? 16 : 0);

      if (doEvolve || isHourlyMark) {
        stepSubstepKernel(
          total,
          packedState,
          packedStatic,
          cellElevBin,
          shadowLut,
          shadowBase,
          elevBinsBuf,
          kernelParams,
          flags,
          hourlyStatsOut,
        );
      }

      if (doEvolve && fullStep && baselineStepIdx > 0 && stepIdx === baselineStepIdx) {
        for (let ci = 0; ci < total; ci++) {
          const cso = ci * 10;
          if (packedStatic[cso + 1] > 0.02) {
            const cko = ci * 8;
            packedState[cko] *= 0.25;
            packedState[cko + 2] *= 0.40;
            packedState[cko + 3] = initCordGroomed;
            packedState[cko + 4] = 0;
            packedState[cko + 5] *= 0.25;
          }
        }
        if (isHourlyMark) {
          stepSubstepKernel(
            total,
            packedState,
            packedStatic,
            cellElevBin,
            shadowLut,
            shadowBase,
            elevBinsBuf,
            kernelParams,
            4,
            hourlyStatsOut,
          );
        }
      }

      if (fullStep && !this.skipTelemetry && (stepIdx === 8 || stepIdx === 24)) {
        const isMorning = stepIdx === 8;
        if ((isMorning && !this.cachedMorningRose) || (!isMorning && !this.cachedAfternoonRose)) {
          const buckets = this.ensureRoseBuckets();
          const rose = sampleAspectRoseFromPackedState(
            isMorning ? 10 : 14,
            this.resort,
            buckets.cellRoseBucket,
            buckets.bucketMeanElevM,
            packedState,
            packedStatic,
            shadowLut,
            shadowBase,
            beamScale,
            diffusePool,
            baseTempC,
            tempSpanC,
          );
          if (isMorning) this.cachedMorningRose = rose;
          else this.cachedAfternoonRose = rose;
        }
      }

      const pisteSum = hourlyStatsOut[0];
      const iceSum = hourlyStatsOut[1];
      const slushSum = hourlyStatsOut[2];
      const powSum = hourlyStatsOut[3];
      const crustSum = hourlyStatsOut[4];
      const cornSum = hourlyStatsOut[5];
      const mogulSum = hourlyStatsOut[6];
      const coldSum = hourlyStatsOut[7];

      // Record hourly forecast strip at whole hours (08:00..16:00)
      if (isHourlyMark) {
        const midTempC = this.getTempAtElevation(hw.baseTempC, this.resort.midElevationM, hw.summitTempOverrideC);
        const summitTempC = hw.summitTempOverrideC ?? this.getTempAtElevation(hw.baseTempC, this.resort.summitElevationM);
        const freezingLevelM = hw.liveFreezingLevelM ?? this.getFreezingLevelM(hw.baseTempC, hw.summitTempOverrideC);
        const hBaseWb = hw.wetBulbBaseC ?? computeWetBulbTempC(hw.baseTempC, hw.relativeHumidityPct);
        const snowLineM = Math.max(0, freezingLevelM - 180 - Math.max(0, hw.baseTempC - hBaseWb) * 90);
        const visContrast = Math.min(
          clamp(1 - hw.cloudCover * 0.68 - Math.min(0.25, hw.snowfallCmHr * 0.06), 0.18, 1),
          clamp(hw.visibilityKm / 10, 0.16, 1),
        );
        const effWind = Math.max(hw.summitWindKmh, hw.windGustKmh * 0.78);

        const avgIce = pisteSum > 0 ? iceSum / pisteSum : 0;
        const avgSlush = pisteSum > 0 ? slushSum / pisteSum : 0;
        const avgPow = pisteSum > 0 ? powSum / pisteSum : 0;
        const avgCrust = pisteSum > 0 ? crustSum / pisteSum : 0;
        const avgMogul = pisteSum > 0 ? mogulSum / pisteSum : 0;
        const avgCold = pisteSum > 0 ? coldSum / pisteSum : 0;
        const cornFrac = pisteSum > 0 ? cornSum / pisteSum : 0;

        const effMogul = this.slopesGroomed ? 0 : avgMogul;
        const effIce = this.slopesGroomed ? (baseDepthCm < 30 ? avgIce * 0.35 : 0) : avgIce;

        // Rideability score 1..10 combining snow surface, cold-smoke loft, base coverage, moguls, visibility & gusts
        let score = 7.4;
        score += avgPow * 2.1 + avgPow * avgCold * 0.45 + cornFrac * 1.6 + (baseDepthCm > 120 ? 0.15 : 0);
        score -= effIce * 4.2 + avgSlush * 2.6 + avgCrust * 2.0 + Math.max(0, effMogul - 0.12) * 1.8;
        if (this.equipmentMode === 'snowboard_only') {
          score += avgPow * 0.35 - avgSlush * 0.30 - effMogul * 0.40;
        } else if (this.equipmentMode === 'ski_only') {
          score += (1 - avgSlush) * 0.14 + effMogul * 0.12;
        }
        if (baseDepthCm < 35) score -= clamp((35 - baseDepthCm) / 12, 0, 2.8);
        score -= clamp((effWind - 42) / 14, 0, 2.8);
        score -= (1 - visContrast) * 2.1;
        const rideScore = clamp(Number(score.toFixed(1)), 1.5, 9.8);

        let conditionIcon: HourlyWeatherPoint['conditionIcon'] = 'sun';
        if (hw.summitWindKmh >= 62 || hw.windGustKmh >= 82) {
          conditionIcon = 'wind';
        } else if (hw.snowfallCmHr >= 0.5) {
          conditionIcon = 'snow';
        } else if (hw.cloudCover >= 0.72) {
          conditionIcon = 'cloud';
        } else if (hw.cloudCover >= 0.30) {
          conditionIcon = 'partly';
        }

        let upperDepth = 0;
        const depthCells = live && opening ? this.summitDepthCells : this.summitPisteCells;
        for (const i of depthCells) upperDepth += packedState[i * 8 + 6];
        const hourlySummitDepthCm = live && opening
          ? (depthCells.length
            ? Math.max(0, openingSummitCm + (upperDepth / depthCells.length - openingUpperMean))
            : Math.max(0, openingSummitCm + (baseDepthCm - openingBaseCm)))
          : (depthCells.length ? upperDepth / depthCells.length : baseDepthCm);
        hourly.push({
          hour: h, baseDepthCm,
          summitDepthCm: hourlySummitDepthCm,
          trailSnow: this.forecastTrailSnow(hw.baseTempC, summitTempC),
          patrolDelayActive: this.hasPatrolDelay(h),
          baseTempC: hw.baseTempC,
          midTempC,
          summitTempC,
          freezingLevelM,
          snowLineM,
          cloudCover: hw.cloudCover,
          snowfallCmHr: hw.snowfallCmHr,
          rainMmHr: hw.rainMmHr,
          relativeHumidityPct: hw.relativeHumidityPct,
          wetBulbTempC: Number(hBaseWb.toFixed(1)),
          visibilityKm: hw.visibilityKm,
          shortwaveWm2: hw.liveShortwaveWm2 ?? Math.round(directBeam * 780),
          summitWindKmh: hw.summitWindKmh,
          windGustKmh: hw.windGustKmh,
          windDirectionDeg: hw.windDirectionDeg,
          sunElevationDeg: solar.elevationDeg,
          sunAzimuthDeg: solar.azimuthDeg,
          visibilityContrast: visContrast,
          rideScore,
          avgCrust,
          conditionIcon,
        });
      }

      if (fullStep) {
        // Keep the original two-hour checkpoints during publication. Fill intermediate
        // hours lazily on scrubs, at most five additional 512 KiB buffers per active engine.
        if (stepIdx % 4 === 0 && (!buildForecast || (stepIdx < 32 && stepIdx % 8 === 0))) {
          const slot = this.diurnalCheckpoints[stepIdx / 4];
          if (!slot.valid) {
            slot.packedState ??= new Float32Array(packedState.length);
            slot.packedState.set(packedState);
            slot.baseDepthCm = baseDepthCm;
            slot.valid = true;
          }
        }
        if (stepIdx === newCheckpointStep) {
          this.cachedStepIdx = newCheckpointStep;
          this.cachedBaseDepthCm = baseDepthCm;
          this.cachedPackedState.set(packedState);
        }
      }
    }

    if (buildForecast) {
      this.dailyForecast = hourly.slice();
    }
    // The full-day (or telemetry-capture) solve has already produced its checkpoints.
    if (displayHour !== targetHour) return this.solveSelectedHour(displayHour, false);

    // 3. Evaluate exact selectedHour irradiance & pack 128x128 weather texture
    const curSolar = computeSolarPosition(
      this.resort.latitudeDeg,
      this.season,
      targetHour,
      this.resort.downhillCompassBearingDeg,
      this.resort.longitudeDeg,
      this.resort.utcOffsetHours,
      solarTerms,
    );
    const curWeather = this.sampleHourWeather(targetHour);
    let curBeam = curSolar.elevationDeg > 2 ? (1 - curWeather.cloudCover * 0.85) * Math.sin(degToRad(curSolar.elevationDeg * 1.08)) : 0;
    if (curWeather.liveShortwaveWm2 !== undefined && curSolar.elevationDeg > 3) {
      const clearSkyWm2 = Math.max(80, 880 * Math.sin(degToRad(curSolar.elevationDeg)));
      const pyrBeam =
        clamp(curWeather.liveShortwaveWm2 / clearSkyWm2, 0.04, 1.15) * Math.sin(degToRad(curSolar.elevationDeg));
      curBeam = curBeam * 0.35 + pyrBeam * 0.65;
    }
    const curDiffusePool =
      curSolar.elevationDeg > 2 ? Math.sin(degToRad(curSolar.elevationDeg)) * (0.04 + curWeather.cloudCover * 0.12) : 0;

    const surfaceBaseTemp = curWeather.baseTempC;
    const surfaceTempSpan = curWeather.summitTempOverrideC !== undefined
      ? curWeather.summitTempOverrideC - surfaceBaseTemp : -elevSpanM * lapseCPerM;
    let sumDepthSum = 0;
    let sumDepthN = 0;
    let pistePackN = 0;
    let densitySum = 0;
    let coldSumDiag = 0;
    let breakCrustSum = 0;
    let expPowSum = 0;
    let expIceSum = 0;
    let expSlushSum = 0;
    let expCrustSum = 0;
    let expCordSum = 0;
    let expCornCount = 0;
    let expMogulMaxM = 0;
    let ridgeWindCrustSum = 0;
    let ridgeWindN = 0;
    const summitCutM = this.resort.midElevationM + (this.resort.summitElevationM - this.resort.midElevationM) * 0.55;

    const shadowPos = clamp((targetHour - 8.0) * subStepsPerHr, 0, 8 * subStepsPerHr);
    const stepLo = Math.floor(shadowPos);
    const stepHi = Math.min(8 * subStepsPerHr, stepLo + 1);
    const stepFrac = shadowPos - stepLo;
    const shadowBaseLo = stepLo * total;
    const shadowBaseHi = stepHi * total;
    const curBeamScale = (curBeam * 1.45) / 255;
    const cellTrail = this.cellTrailIdx;
    const hasCustomLocks = this.groomingMode === 'all_groomed' || this.trailGroomOverrides.size > 0;
    const plazaLocked = hasCustomLocks && this.isTrailLockedSmooth(-1);
    let trailLockLut: Int8Array | null = null;
    if (hasCustomLocks && nTrails > 0) {
      trailLockLut = new Int8Array(nTrails);
      for (let t = 0; t < nTrails; t++) {
        trailLockLut[t] = this.isTrailLockedSmooth(t)
          ? 1
          : this.trailGroomOverrides.get(t) === false
            ? -1
            : 0;
      }
    }

    for (let i = 0; i < total; i++) {
      const so = i * 10;
      const ko = i * 8;
      const geomByte =
        shadowBaseLo === shadowBaseHi
          ? shadowLut[shadowBaseLo + i]
          : shadowLut[shadowBaseLo + i] + (shadowLut[shadowBaseHi + i] - shadowLut[shadowBaseLo + i]) * stepFrac;
      const irrRaw = geomByte * curBeamScale + curDiffusePool * packedStatic[so + 5];
      const irr = irrRaw <= 0 ? 0 : irrRaw >= 1 ? 1 : irrRaw;
      sunGrid[i] = irr;

      const pisteV = packedStatic[so + 1];
      const elevV = cellElevM[i];
      const wetV = packedState[ko];
      const powV = packedState[ko + 1];
      const crustV = packedState[ko + 2];
      let cordV = packedState[ko + 3];
      let mogulV = packedState[ko + 4];
      let iceV = packedState[ko + 5];
      const depthV = packedState[ko + 6];
      const coldV = packedState[ko + 7];

      if (hasCustomLocks && pisteV > 0.08) {
        const tIdx = cellTrail[i];
        const lockState = trailLockLut && tIdx >= 0 && tIdx < nTrails ? trailLockLut[tIdx] : plazaLocked ? 1 : 0;
        if (lockState === 1) {
          cordV = 0.98;
          mogulV = 0;
          iceV = depthV < 25 ? iceV * 0.25 : 0;
        } else if (lockState === -1) {
          cordV = 0;
          mogulV = Math.max(mogulV, powV > 0.45 ? 0.04 : 0.20);
        }
      }

      const tIdxCap = cellTrail[i];
      if (tIdxCap >= 0 && tIdxCap < nTrails && mogulV > 0) {
        const diff = this.trailDifficulties[tIdxCap];
        if (diff === 'easy') {
          mogulV = Math.min(mogulV, this.isTrailGroomed(tIdxCap) ? 0.16 : 0.22);
        } else if (diff === 'intermediate') {
          mogulV = Math.min(mogulV, this.isTrailGroomed(tIdxCap) ? 0.34 : 0.44);
        }
      }

      this.airTemperatureGrid[i] = surfaceBaseTemp + packedStatic[so] * surfaceTempSpan;
      wetnessGrid[i] = wetV;
      powderGrid[i] = powV;
      crustGrid[i] = crustV;
      corduroyGrid[i] = cordV;
      mogulGrid[i] = mogulV;
      iceGrid[i] = iceV;
      depthGrid[i] = depthV;
      coldContentGrid[i] = coldV;

      if (pisteV > 0.3 && elevV >= summitCutM) {
        sumDepthSum += depthV;
        sumDepthN++;
      }
      if (pisteV > 0.25) {
        pistePackN++;
        const densRaw = 160 + (1 - powV) * 185 + wetV * 210 + crustV * 145 + iceV * 165;
        densitySum += densRaw <= 95 ? 95 : densRaw >= 680 ? 680 : densRaw;
        coldSumDiag += coldV;
        const st = crustV <= 0.72 ? 0 : crustV >= 0.92 ? 1 : (crustV - 0.72) * 5;
        const supp = st * st * (3 - 2 * st) * (1 - wetV);
        const subRaw = powV * 1.15 + wetV * 1.25 + (1 - crustV) * 0.30;
        const subS = subRaw <= 0 ? 0 : subRaw >= 1 ? 1 : subRaw;
        const bcRaw = crustV * subS * (1 - supp) * 1.35;
        breakCrustSum += bcRaw <= 0 ? 0 : bcRaw >= 1 ? 1 : bcRaw;
        expPowSum += powV;
        expIceSum += iceV;
        expSlushSum += wetV;
        expCrustSum += crustV;
        expCordSum += cordV;
        if (wetV >= 0.08 && wetV <= 0.30) expCornCount++;
        const absMogul = Math.abs(mogulV);
        if (absMogul > expMogulMaxM) expMogulMaxM = absMogul;
      }
      if (elevV >= summitCutM) {
        ridgeWindN++;
        ridgeWindCrustSum += crustV * packedStatic[so + 3];
      }

      const wetC = wetV <= 0 ? 0 : wetV >= 1 ? 1 : wetV;
      const powC = powV <= 0 ? 0 : powV >= 1 ? 1 : powV;
      const crustC = crustV <= 0 ? 0 : crustV >= 1 ? 1 : crustV;
      const o = i * 4;
      weatherRgba[o] = (irr * 255 + 0.5) | 0;
      weatherRgba[o + 1] = (wetC * 255 + 0.5) | 0;
      weatherRgba[o + 2] = (powC * 255 + 0.5) | 0;
      weatherRgba[o + 3] = (crustC * 255 + 0.5) | 0;
    }
    this.weatherDirty = true;

    let summitDepthCm: number;
    if (live && opening) {
      let targetUpperDepth = 0;
      for (const i of this.summitDepthCells) targetUpperDepth += packedState[i * 8 + 6];
      summitDepthCm = this.summitDepthCells.length
        ? Math.max(0, openingSummitCm + (targetUpperDepth / this.summitDepthCells.length - openingUpperMean))
        : Math.max(0, openingSummitCm + (baseDepthCm - openingBaseCm));
    } else {
      summitDepthCm = sumDepthN > 0 ? sumDepthSum / sumDepthN : baseDepthCm;
    }

    // Interpolate currentPoint cleanly for fractional hours (e.g. 10:15, 11:30)
    const idxLo = clamp(Math.floor(targetHour - 8), 0, hourly.length - 1);
    const idxHi = clamp(idxLo + 1, 0, hourly.length - 1);
    const f = clamp(targetHour - 8 - idxLo, 0, 1);
    const hLo = hourly[idxLo];
    const hHi = hourly[idxHi];
    const wetBulbTempC = Number((curWeather.wetBulbBaseC ?? computeWetBulbTempC(curWeather.baseTempC, curWeather.relativeHumidityPct)).toFixed(1));
    const snowLineM =
      curWeather.liveFreezingLevelM !== undefined
        ? Math.max(0, curWeather.liveFreezingLevelM - 180 - Math.max(0, curWeather.baseTempC - wetBulbTempC) * 90)
        : Math.max(
            0,
            this.getFreezingLevelM(curWeather.baseTempC - 1.35, curWeather.summitTempOverrideC) -
              Math.max(0, curWeather.baseTempC - wetBulbTempC) * 95,
          );
    const isRainingAtBase = curWeather.precip ? curWeather.precip.baseRain >= 0.2 :
      (wetBulbTempC > 0.8 && curWeather.snowfallCmHr > 0.25) || curWeather.rainMmHr >= 0.2;
    const visContrast = Math.min(
      clamp(1 - curWeather.cloudCover * 0.68 - Math.min(0.25, curWeather.snowfallCmHr * 0.06), 0.18, 1),
      clamp(curWeather.visibilityKm / 10, 0.16, 1),
    );
    const currentPoint: HourlyWeatherPoint = {
      hour: targetHour,
      baseTempC: hLo.baseTempC + (hHi.baseTempC - hLo.baseTempC) * f,
      midTempC: hLo.midTempC + (hHi.midTempC - hLo.midTempC) * f,
      summitTempC: hLo.summitTempC + (hHi.summitTempC - hLo.summitTempC) * f,
      freezingLevelM: hLo.freezingLevelM + (hHi.freezingLevelM - hLo.freezingLevelM) * f,
      snowLineM,
      cloudCover: curWeather.cloudCover,
      snowfallCmHr: curWeather.snowfallCmHr,
      rainMmHr: curWeather.rainMmHr,
      relativeHumidityPct: curWeather.relativeHumidityPct,
      wetBulbTempC,
      visibilityKm: curWeather.visibilityKm,
      shortwaveWm2: curWeather.liveShortwaveWm2 ?? Math.round(curBeam * 780),
      summitWindKmh: curWeather.summitWindKmh,
      windGustKmh: curWeather.windGustKmh,
      windDirectionDeg: lerpAngleDeg(
        hLo.windDirectionDeg ?? curWeather.windDirectionDeg,
        hHi.windDirectionDeg ?? curWeather.windDirectionDeg,
        f,
      ),
      sunElevationDeg: curSolar.elevationDeg,
      sunAzimuthDeg: curSolar.azimuthDeg,
      visibilityContrast: visContrast,
      rideScore: hLo.rideScore + (hHi.rideScore - hLo.rideScore) * f,
      conditionIcon: hLo.conditionIcon,
    };

    const freezingLevelLocalY = this.localYFromElevation(currentPoint.freezingLevelM);
    const effGustKmh = Math.max(currentPoint.summitWindKmh * 1.25, currentPoint.windGustKmh ?? currentPoint.summitWindKmh);
    const gustNorm = clamp((effGustKmh - 52) / (95 - 52), 0, 1);
    const sustNorm = clamp((currentPoint.summitWindKmh - 38) / (80 - 38), 0, 1);
    const windStress = Math.max(gustNorm, sustNorm);
    const liftWindFactor =
      effGustKmh >= 95 || currentPoint.summitWindKmh >= 80
        ? 0.15
        : effGustKmh >= 72 || currentPoint.summitWindKmh >= 55
          ? clamp(0.55 - (Math.max(effGustKmh - 72, currentPoint.summitWindKmh - 55) / 23) * 0.30, 0.25, 0.55)
          : clamp(1.0 - windStress * 0.96, 0.55, 1.0);

    const zones = this.buildZoneCallouts(currentPoint, baseDepthCm, isRainingAtBase);
    const verdict = this.buildRideVerdict(hourly, currentPoint, zones, baseDepthCm);
    const snotel = this.liveFeed?.snotel;
    const snotelSummary = snotel
      ? `${snotel.stationName} (${snotel.snowDepthCm} cm${snotel.sweMm !== undefined ? `, ${snotel.sweMm} mm SWE` : ''})`
      : null;
    const meanPackDensityKgM3 = Math.round(pistePackN > 0 ? densitySum / pistePackN : 280);
    const coldContentPct = Math.round((pistePackN > 0 ? coldSumDiag / pistePackN : 0) * 100);
    const breakableCrustRisk = Number((pistePackN > 0 ? breakCrustSum / pistePackN : 0).toFixed(2));
    const upperWindFactor = ridgeWindN > 0 ? ridgeWindCrustSum / ridgeWindN : 0;
    const windSlabIndex = Number(
      clamp(upperWindFactor * 0.65 + Math.max(0, (currentPoint.summitWindKmh - 28) / 65) * 0.55, 0, 1).toFixed(2),
    );

    const invPackN = pistePackN > 0 ? 1 / pistePackN : 0;
    const surfaceStats: SnapshotSurfaceStats = {
      avgPowder: expPowSum * invPackN,
      avgIce: expIceSum * invPackN,
      avgSlush: expSlushSum * invPackN,
      avgCrust: expCrustSum * invPackN,
      avgCorduroy: expCordSum * invPackN,
      avgCorn: expCornCount * invPackN,
      modelPeakMogulCm: Math.round(expMogulMaxM * 100),
      slopesGroomed: this.slopesGroomed,
      crowdFactor: this.crowdFactor,
      peakHourlyScore: hourly.reduce((mx, hPt) => Math.max(mx, hPt.rideScore), 0),
    };

    const midWetBulbC = computeWetBulbTempC(currentPoint.midTempC, curWeather.relativeHumidityPct);
    const freshSnowDensityPct = computeFreshSnowDensityPct(
      midWetBulbC,
      currentPoint.summitWindKmh,
      snotel?.densityPct,
    );
    const patrolDelayActive = this.hasPatrolDelay(targetHour);
    const compassWindLabel = compassSector(curWeather.windDirectionDeg);

    let aspectRose: MountainConditionsSnapshot['aspectRose'];
    let verticalTelemetry: VerticalMountainTelemetry | undefined;
    if (!this.skipTelemetry) {
      const buckets = this.ensureRoseBuckets();
      const currentRose = sampleAspectRoseFromGrids(
        targetHour,
        this.resort,
        buckets.cellRoseBucket,
        buckets.bucketMeanElevM,
        wetnessGrid,
        powderGrid,
        crustGrid,
        corduroyGrid,
        mogulGrid,
        iceGrid,
        depthGrid,
        sunGrid,
        this.airTemperatureGrid,
      );
      aspectRose = {
        morning: this.cachedMorningRose ?? currentRose,
        afternoon: this.cachedAfternoonRose ?? currentRose,
        current: currentRose,
      };
      verticalTelemetry = computeVerticalMountainTelemetry(
        this.resort,
        hourly,
        currentPoint,
        compassWindLabel,
        this.season,
        solarTerms,
      );
    }

    const tempSnap: MountainConditionsSnapshot = {
      upperPisteSampleCount: sumDepthN,
      baseDepthCm,
      summitDepthCm,
      snowLineM,
      isRainingAtBase,
      meanPackDensityKgM3,
      coldContentPct,
      breakableCrustRisk,
      windSlabIndex,
      surfaceStats,
      experience: { overallScore: 7.5, tier: 'good', summaryLabel: 'Great Riding', factors: [] },
      equipmentMode: this.equipmentMode,
      dataSource: this.dataSource,
      liveSourceLabel:
        this.dataSource === 'live_api' && this.liveFeed
          ? this.liveFeed.sourceLabel
          : this.dataSource === 'live_modified'
            ? 'Live + Custom Overrides'
            : 'Simulated Preset',
      liveObservedAtLabel:
        this.liveFeed && this.dataSource === 'live_api'
          ? `${this.liveFeed.localTimeIso.replace('T', ' ')} local`
          : '08:00–16:00 model',
      weatherEdited: this.weatherEdited,
      weatherObservation: this.getWeatherObservation(),
      operations: this.liveFeed?.operations?.sectorId === this.terrain.id ? this.liveFeed?.operations : undefined,
      resortOperations: this.liveFeed?.operations,
      publicationRevision: this.dailyForecast === this.liveFeed?.publication?.hourly ? this.liveFeed.publication.revision : undefined,
      snotelSummary,
      compassWindLabel,
      resort: this.resort,
      season: this.season,
      scenarioId: this.scenarioId,
      overrides: { ...this.overrides },
      selectedHour: targetHour,
      solar: curSolar,
      hourly,
      currentPoint,
      zones,
      verdict,
      freezingLevelLocalY,
      liftWindFactor,
      freshSnowDensityPct,
      patrolDelayActive,
      ...(aspectRose ? { aspectRose } : {}),
      ...(verticalTelemetry ? { verticalTelemetry } : {}),
    };
    const experience = computeExperienceReport(tempSnap, undefined, 'metric');
    verdict.overallScore = experience.overallScore;
    tempSnap.experience = experience;
    this.snapshot = tempSnap;
    return this.snapshot;
  }

  private readonly scratchWeatherSample = { sun: 0, wetness: 0, powder: 0, crust: 0 };

  public sampleWeatherAtWorldInto(
    x: number,
    z: number,
    out: { sun: number; wetness: number; powder: number; crust: number },
  ): { sun: number; wetness: number; powder: number; crust: number } {
    const sb = this.terrain.snowBounds;
    const u = clamp((x - sb.minX) / (sb.maxX - sb.minX), 0, 1) * (WEATHER_GRID_SIZE - 1);
    const v = clamp((z - sb.minZ) / (sb.maxZ - sb.minZ), 0, 1) * (WEATHER_GRID_SIZE - 1);
    const ix0 = Math.floor(u);
    const iz0 = Math.floor(v);
    const ix1 = Math.min(ix0 + 1, WEATHER_GRID_SIZE - 1);
    const iz1 = Math.min(iz0 + 1, WEATHER_GRID_SIZE - 1);
    const tx = u - ix0;
    const tz = v - iz0;
    const n = WEATHER_GRID_SIZE;
    const i00 = iz0 * n + ix0;
    const i10 = iz0 * n + ix1;
    const i01 = iz1 * n + ix0;
    const i11 = iz1 * n + ix1;

    const sA = this.sunGrid[i00] + (this.sunGrid[i10] - this.sunGrid[i00]) * tx;
    const sB = this.sunGrid[i01] + (this.sunGrid[i11] - this.sunGrid[i01]) * tx;
    out.sun = sA + (sB - sA) * tz;

    const wA = this.wetnessGrid[i00] + (this.wetnessGrid[i10] - this.wetnessGrid[i00]) * tx;
    const wB = this.wetnessGrid[i01] + (this.wetnessGrid[i11] - this.wetnessGrid[i01]) * tx;
    out.wetness = wA + (wB - wA) * tz;

    const pA = this.powderGrid[i00] + (this.powderGrid[i10] - this.powderGrid[i00]) * tx;
    const pB = this.powderGrid[i01] + (this.powderGrid[i11] - this.powderGrid[i01]) * tx;
    out.powder = pA + (pB - pA) * tz;

    const cA = this.crustGrid[i00] + (this.crustGrid[i10] - this.crustGrid[i00]) * tx;
    const cB = this.crustGrid[i01] + (this.crustGrid[i11] - this.crustGrid[i01]) * tx;
    out.crust = cA + (cB - cA) * tz;
    return out;
  }

  public sampleWeatherAtWorld(x: number, z: number): {
    sun: number;
    wetness: number;
    powder: number;
    crust: number;
  } {
    const res = this.sampleWeatherAtWorldInto(x, z, this.scratchWeatherSample);
    return {
      sun: res.sun,
      wetness: res.wetness,
      powder: res.powder,
      crust: res.crust,
    };
  }

  private classifyZoneSurface(x: number, z: number, tempC = -4): PerceivedSurface {
    const w = this.sampleWeatherAtWorldInto(x, z, this.scratchWeatherSample);
    const sb = this.terrain.snowBounds;
    const u = clamp((x - sb.minX) / (sb.maxX - sb.minX), 0, 1) * (WEATHER_GRID_SIZE - 1);
    const v = clamp((z - sb.minZ) / (sb.maxZ - sb.minZ), 0, 1) * (WEATHER_GRID_SIZE - 1);
    const cx = clamp(Math.round(u), 0, WEATHER_GRID_SIZE - 1);
    const cz = clamp(Math.round(v), 0, WEATHER_GRID_SIZE - 1);

    // 3x3 neighborhood average prevents single-turn scraped pixels from mislabeling an entire mountain zone
    let iceSum = 0;
    let mogSum = 0;
    let cordSum = 0;
    let n = 0;
    for (let dz = -1; dz <= 1; dz++) {
      const rz = clamp(cz + dz, 0, WEATHER_GRID_SIZE - 1);
      for (let dx = -1; dx <= 1; dx++) {
        const rx = clamp(cx + dx, 0, WEATHER_GRID_SIZE - 1);
        const idx = rz * WEATHER_GRID_SIZE + rx;
        iceSum += this.iceGrid[idx];
        mogSum += Math.abs(this.mogulGrid[idx]);
        cordSum += this.corduroyGrid[idx];
        n++;
      }
    }
    const ice = iceSum / n;
    const mog = mogSum / n;
    const cord = cordSum / n;

    return classifySurface(tempC, w.wetness, w.powder, w.crust, ice, mog, cord);
  }

  private buildZoneCallouts(
    pt: HourlyWeatherPoint,
    baseDepthCm: number,
    isRainingAtBase: boolean,
  ): ZoneCallout[] {
    const makeZone = (
      id: ZoneCallout['id'],
      title: string,
      elevM: number,
      wx: number,
      wz: number,
      tempC: number,
      windMult: number,
    ): ZoneCallout => {
      const wSample = this.sampleWeatherAtWorld(wx, wz);
      const surfaceLabel = this.classifyZoneSurface(wx, wz, tempC);
      const windKmh = pt.summitWindKmh * windMult;
      const sunLabel =
        pt.cloudCover > 0.72
          ? 'Flat Light'
          : wSample.sun > 0.34
            ? 'Direct Sun'
            : wSample.sun > 0.14
              ? 'Filtered Sun'
              : 'Ridge Shade';

      let subDetail = sunLabel;
      const sumGust = pt.windGustKmh ?? windKmh * 1.3;
      if (id === 'summit' && (windKmh >= 55 || sumGust >= 75)) {
        subDetail = windKmh >= 80 || sumGust >= 90 ? `Wind Hold Risk (${Math.round(sumGust)} gust)` : 'Lift Slowed';
      } else if (id === 'base' && isRainingAtBase) {
        subDetail = 'Rain on Snow';
      } else if (id === 'base' && baseDepthCm < 25) {
        subDetail = 'Thin Cover';
      } else if (id === 'base' && pt.baseTempC > 1.5 && wSample.wetness > 0.25) {
        subDetail = 'Softening Fast';
      }
      return {
        id,
        title,
        elevationM: elevM,
        worldX: wx,
        worldY: this.terrain.getElevation(wx, wz) + 12,
        worldZ: wz,
        tempC,
        windKmh,
        sunLabel,
        surfaceLabel,
        subDetail,
      };
    };

    const anchors = this.terrain.zoneAnchors;
    const sumPt = anchors?.summit ?? { x: 18, z: -242 };
    const midPt = anchors?.mid ?? { x: -6, z: 12 };
    const basePt = anchors?.base ?? { x: 6, z: 152 };

    return [
      makeZone('summit', this.resort.summitZoneName, this.resort.summitElevationM, sumPt.x, sumPt.z, pt.summitTempC, 1.0),
      makeZone('mid', this.resort.steepPitchName, this.resort.midElevationM, midPt.x, midPt.z, pt.midTempC, 0.72),
      // Lower apron sits cleanly inside 1 Bowl drone frustum while clearing the right drawer
      makeZone('base', this.resort.baseZoneName, this.resort.baseElevationM, basePt.x, basePt.z, pt.baseTempC, 0.42),
    ];
  }

  private buildRideVerdict(
    hourly: HourlyWeatherPoint[],
    cur: HourlyWeatherPoint,
    zones: ZoneCallout[],
    baseDepthCm: number,
  ): RideVerdict {
    let bestHr = hourly[0];
    let peakScore = -1;
    let totalScore = 0;
    for (const pt of hourly) {
      totalScore += pt.rideScore;
      if (pt.rideScore > peakScore) {
        peakScore = pt.rideScore;
        bestHr = pt;
      }
    }
    const avgScore = totalScore / Math.max(1, hourly.length);
    const overallScore = Number((peakScore * 0.6 + avgScore * 0.4).toFixed(1));

    // Contiguous prime window within 0.85 of peak score
    const goodHrs = hourly.filter((p) => p.rideScore >= peakScore - 0.85);
    const winStart = goodHrs.length > 0 ? goodHrs[0].hour : bestHr.hour;
    const winEnd = Math.min(16, (goodHrs.length > 0 ? goodHrs[goodHrs.length - 1].hour : bestHr.hour) + 1);
    const bestWindow = `${formatHourLabel(winStart)}–${formatHourLabel(winEnd)}`;

    // Mean piste ice/powder fraction over compact precomputed pisteIndices
    let pisteN = 0;
    let avgIce = 0;
    let avgPow = 0;
    const cellPiste = this.currentLut.cellPisteMask;
    const pisteIndices = this.currentLut.pisteIndices;
    for (let k = 0; k < pisteIndices.length; k++) {
      const idx = pisteIndices[k];
      if (cellPiste[idx] > 0.35) {
        pisteN++;
        avgIce += this.iceGrid[idx];
        avgPow += this.powderGrid[idx];
      }
    }
    avgIce = pisteN > 0 ? avgIce / pisteN : 0;
    avgPow = pisteN > 0 ? avgPow / pisteN : 0;

    // Compare East (morning side) vs West (afternoon side) sun/wear balance
    const eastSample = this.terrain.zoneAnchors?.eastSample ?? { x: 48, z: -155 };
    const westSample = this.terrain.zoneAnchors?.westSample ?? { x: -54, z: -155 };
    const eastSun = this.sampleWeatherAtWorld(eastSample.x, eastSample.z);
    const westSun = this.sampleWeatherAtWorld(westSample.x, westSample.z);
    const isPresetMode = this.dataSource === 'preset';
    let bestZone = this.resort.eastTrailName;
    if (cur.baseTempC > 2.5 && eastSun.wetness > westSun.wetness + 0.08) {
      bestZone = `${this.resort.westTrailName} (cooler)`;
    } else if (this.overrides.basePeakTempC > 2 && eastSun.wetness >= 0.06 && eastSun.wetness <= 0.28) {
      bestZone = `${this.resort.eastTrailName} (corn)`;
    } else if (cur.summitWindKmh >= 60) {
      bestZone = `Mid Trees & ${this.resort.westTrailName}`;
    } else if ((isPresetMode && this.scenarioId === 'cold_powder') || cur.snowfallCmHr >= 1.2) {
      bestZone = 'Upper Bowl & Edges';
    }

    let ratingLabel = 'PRIME GO';
    let headline = `Crisp packed chalk & bright visibility across ${this.resort.name}.`;
    const curGust = cur.windGustKmh ?? cur.summitWindKmh * 1.3;
    if (cur.summitWindKmh >= 75 || curGust >= 90) {
      ratingLabel = 'WIND HOLD';
      headline = 'Severe ridge gusts risk lift wind-holds & blown crests.';
    } else if (baseDepthCm < 25) {
      ratingLabel = 'THIN COVER';
      headline = 'Low settled base exposes firm sharks & icy troughs on lower runs.';
    } else if (cur.cloudCover >= 0.80) {
      ratingLabel = 'FLAT LIGHT';
      headline = 'Thick cloud deck washes out bump contrast on open runs.';
    } else if ((isPresetMode && this.scenarioId === 'cold_powder') || avgPow > 0.34) {
      ratingLabel = 'POWDER DAY';
      headline = 'Cold dry powder stashes holding from summit to mid-bowl.';
    } else if ((isPresetMode && this.scenarioId === 'freeze_thaw_ice') || avgIce > 0.26) {
      ratingLabel = 'FIRM / ICE';
      headline = 'Refrozen hardpack & scraped glare along central pitch choke.';
    } else if (this.overrides.basePeakTempC >= 3.0) {
      ratingLabel = 'EARLY CORN';
      headline = 'Crisp morning groomers softening into corn before lower slush.';
    }

    const midBandElev = Math.round(this.resort.midElevationM / 50) * 50;
    let gearTip = 'All-mountain edges + mirror/amber versatile goggle lens.';
    if (baseDepthCm < 25) {
      gearTip = 'Bring rock skis/board; stay on upper-mountain snowpack.';
    } else if (cur.visibilityContrast < 0.45) {
      gearTip = 'Pack hi-contrast rose lens for flat light; ride near spruce tree lines.';
    } else if (avgPow > 0.34) {
      gearTip = `Wider powder skis or set-back freeride stance above ${midBandElev.toLocaleString('en-US')} m.`;
    } else if (cur.baseTempC >= 2.5) {
      gearTip = 'Warm-wax base so wet lower slush does not grab flat snowboard runouts.';
    } else if (zones[1].surfaceLabel === 'Sun Crust' || zones[1].surfaceLabel === 'Blue Ice' || avgIce > 0.22) {
      gearTip = 'Tune sharp steel edges for firm mid-mountain pitch; stick to groomed margins.';
    }

    return {
      overallScore,
      ratingLabel,
      headline,
      bestWindow,
      bestZone,
      gearTip,
    };
  }

  public syncToSnowField(snowField: SnowField, preserveLiveWear = false): void {
    const { allLocked, lockedTrailIds } = this.getLockedSmoothState();
    snowField.setGroomingLocks(allLocked, lockedTrailIds);
    snowField.applyWeatherSnapshot(
      this.corduroyGrid,
      this.mogulGrid,
      this.iceGrid,
      this.wetnessGrid,
      this.powderGrid,
      this.crustGrid,
      WEATHER_GRID_SIZE,
      this.depthGrid,
      this.equipmentMode,
      this.sunGrid,
      preserveLiveWear,
      this.airTemperatureGrid,
    );
  }
}

function scoreTier(s: number): 'good' | 'warn' | 'low' {
  return s >= 7.4 ? 'good' : s >= 5.5 ? 'warn' : 'low';
}

/**
 * Evaluates a multi-factor overall riding experience score (1.0–10.0) from
 * powder/base quality, low mogul bump relief, low ice/crust, weather visibility/wind,
 * and live lift/crowd flow. Supports both planner snapshots and 7 Hz live telemetry.
 */
export function computeExperienceReport(
  snap: MountainConditionsSnapshot,
  liveTelemetry?: SimulationTelemetry,
  units: UnitSystem = 'metric',
  riderProfile?: RiderProfile,
): ExperienceReport {
  const s = snap.surfaceStats;
  const pt = snap.currentPoint;
  const round1 = (v: number): number => Number(clamp(v, 1.0, 9.9).toFixed(1));

  // Filter biomechanical telemetry toward the chosen rider persona when available
  const pSlice = riderProfile && liveTelemetry?.personaTelemetry ? liveTelemetry.personaTelemetry[riderProfile] : undefined;
  const usePersonaSlice = Boolean(pSlice && pSlice.count >= 2 && liveTelemetry);
  const effSpeedRatio = usePersonaSlice
    ? pSlice!.avgSpeedRatio * 0.72 + (liveTelemetry!.avgSpeedRatio ?? pSlice!.avgSpeedRatio) * 0.28
    : liveTelemetry?.avgSpeedRatio;
  const effSlip = usePersonaSlice
    ? pSlice!.avgSlipIntensity * 0.72 + (liveTelemetry!.avgSlipIntensity ?? pSlice!.avgSlipIntensity) * 0.28
    : liveTelemetry?.avgSlipIntensity;
  const effCarveG = usePersonaSlice
    ? pSlice!.avgCarveG * 0.72 + (liveTelemetry!.avgCarveG ?? pSlice!.avgCarveG) * 0.28
    : liveTelemetry?.avgCarveG;
  const effFatigue = usePersonaSlice
    ? pSlice!.avgFatigue * 0.72 + (liveTelemetry!.avgFatigue ?? pSlice!.avgFatigue) * 0.28
    : liveTelemetry?.avgFatigue ?? 0;
  const effFear = usePersonaSlice
    ? pSlice!.avgFear * 0.72 + (liveTelemetry!.avgFear ?? pSlice!.avgFear) * 0.28
    : liveTelemetry?.avgFear;
  const effBrakingShare = usePersonaSlice
    ? pSlice!.brakingSharePct * 0.72 + (liveTelemetry!.brakingSharePct ?? pSlice!.brakingSharePct) * 0.28
    : liveTelemetry?.brakingSharePct ?? 0;

  // 1. Powder & Snowpack Base (headroom up to 42+ cm deep dry Japow so 20 cm vs 40 cm powder never clips at 9.9)
  const powBase = riderProfile === 'powder_freeride' ? 4.8 : 5.7;
  const freshDivisor = riderProfile === 'powder_freeride' ? 14 : 18;
  const freshCap = riderProfile === 'powder_freeride' ? 3.6 : 2.9;
  const freshBonus = clamp(snap.overrides.overnightFreshCm / freshDivisor, 0, freshCap);
  const stormRateBonus = riderProfile === 'powder_freeride' ? clamp(pt.snowfallCmHr * 0.24, 0, 0.85) : 0;
  const depthBonus = snap.baseDepthCm >= 110 ? 0.45 : snap.baseDepthCm >= 65 ? 0.2 : 0;
  const thinPenalty = snap.baseDepthCm < 40 ? clamp((40 - snap.baseDepthCm) / 10, 0, 3.8) : 0;
  const glideMod =
    effSpeedRatio !== undefined ? clamp((effSpeedRatio - 0.86) * 2.6, -1.1, 0.55) : 0;
  const leePowBonus =
    riderProfile === 'powder_freeride'
      ? clamp((liveTelemetry?.leeLoadedPowderPct ?? 0) * 0.025, 0, 0.85)
      : 0;
  const powMult = riderProfile === 'powder_freeride' ? 2.25 : 1.4;
  const cordPowCoeff =
    riderProfile === 'frontside_carver' ? 1.25 : riderProfile === 'powder_freeride' ? 0.28 : 0.75;
  const freshDensity = snap.freshSnowDensityPct ?? 11;
  const coldDryPowBonus =
    snap.overrides.overnightFreshCm >= 8 && freshDensity <= 10.5
      ? riderProfile === 'powder_freeride'
        ? clamp(0.4 + (snap.baseDepthCm >= 150 ? 0.35 : 0) + (freshDensity <= 8.5 ? 0.25 : 0), 0, 0.9)
        : clamp((10.5 - freshDensity) * 0.16, 0, 0.5)
      : 0;
  const heavyWetSnowPen =
    (snap.overrides.overnightFreshCm >= 8 || pt.snowfallCmHr >= 0.8) && freshDensity >= 16.0
      ? clamp((freshDensity - 14.5) * 0.12, 0.25, 0.85)
      : pt.snowfallCmHr >= 0.8 && (pt.wetBulbTempC ?? pt.midTempC) >= -1.8
        ? 0.55
        : 0;
  const powScore = round1(
    powBase +
      freshBonus +
      stormRateBonus +
      s.avgPowder * powMult +
      s.avgCorn * 1.1 +
      s.avgCorduroy * cordPowCoeff +
      depthBonus +
      glideMod +
      leePowBonus +
      coldDryPowBonus -
      heavyWetSnowPen -
      thinPenalty -
      s.avgSlush * 3.4 -
      s.avgCrust * 1.4 -
      (snap.isRainingAtBase ? 1.8 : 0),
  );
  const powCmEst = Math.max(snap.overrides.overnightFreshCm, Math.round(s.avgPowder * 35));
  const glidePctDisplay = effSpeedRatio !== undefined ? clamp(Math.round(effSpeedRatio * 100), 15, 99) : undefined;
  const glideSuffix =
    glidePctDisplay !== undefined ? ` · ${glidePctDisplay}% Glide` : '';
  const powQualityLabel =
    freshDensity <= 9.0
      ? 'Light Dry Pow'
      : freshDensity >= 16.0
        ? 'Heavy Sierra Cement'
        : 'Soft Float';
  const powDetail =
    snap.baseDepthCm < 30
      ? `Thin ${formatDepth(snap.baseDepthCm, units)} · Rock Risk`
      : snap.overrides.overnightFreshCm >= 8 || s.avgPowder > 0.32
        ? `${formatDepth(powCmEst, units)} Pow · ${powQualityLabel}${glideSuffix}`
        : s.avgSlush > 0.28
          ? `Heavy Slush · ${formatDepth(snap.baseDepthCm, units)}${glideSuffix}`
          : s.avgCorn > 0.25
            ? `Soft Corn · ${formatDepth(snap.baseDepthCm, units)}${glideSuffix}`
            : `${formatDepth(snap.baseDepthCm, units)} Packed${glideSuffix || ' · Solid'}`;

  // 2. Slope Smoothness / Bump Comfort (re-shaped per rider persona, using P90/persona relief to reject 1-cell outliers)
  const personaReliefCm =
    riderProfile && liveTelemetry?.personaMogulReliefCm
      ? liveTelemetry.personaMogulReliefCm[riderProfile]
      : undefined;
  const resolvedLiveMogulCm =
    personaReliefCm ?? liveTelemetry?.p90MogulReliefCm ?? liveTelemetry?.peakMogulReliefCm;
  const mogulCm =
    s.slopesGroomed ? 0 : resolvedLiveMogulCm !== undefined ? resolvedLiveMogulCm : s.modelPeakMogulCm;
  const mogulIdx = s.slopesGroomed ? 0 : liveTelemetry ? liveTelemetry.mogulIndex : mogulCm * 0.65;
  const fatigueLoadPen = clamp(effFatigue * 1.35, 0, 1.2);
  const wipeoutBumpPen = clamp((liveTelemetry?.wipeoutRatePerMin ?? 0) * 0.08, 0, 0.9);
  const icePct =
    s.slopesGroomed && snap.baseDepthCm >= 30
      ? liveTelemetry
        ? liveTelemetry.scrapedIcePct * 0.3
        : 0
      : liveTelemetry
        ? liveTelemetry.scrapedIcePct
        : s.avgIce * 100;

  const slushChopPen = clamp(Math.max(0, s.avgSlush - 0.20) * 2.5, 0, 2.2);
  const deepStormCarvePen =
    riderProfile === 'frontside_carver' || riderProfile === 'family_beginner'
      ? clamp(Math.max(0, s.avgPowder - 0.38) * 2.4, 0, 1.4)
      : 0;

  let smoothRaw: number;
  if (riderProfile === 'mogul_expert') {
    // Rewards 18–38 cm chalky/soft bumps & vertical terrain; flat corduroy feels tame
    const bumpOptimum = Math.exp(-Math.pow((mogulCm - 26) / 14, 2));
    const icePenaltyMog = Math.max(0, icePct - 24) * 0.09;
    const vertBonus = clamp((snap.resort.summitElevationM - snap.resort.baseElevationM - 300) / 700, 0, 0.75);
    const excessSizePen = Math.max(0, mogulCm - 46) * 0.08;
    smoothRaw = 5.8 + bumpOptimum * 3.1 + vertBonus + s.avgPowder * 0.4 - icePenaltyMog - excessSizePen - fatigueLoadPen * 0.4 - slushChopPen * 0.7;
  } else if (riderProfile === 'family_beginner') {
    smoothRaw =
      9.8 -
      Math.max(0, mogulCm - 4) * 0.21 -
      mogulIdx * 0.032 +
      s.avgCorduroy * 0.72 -
      fatigueLoadPen * 1.15 -
      wipeoutBumpPen * 1.45 -
      slushChopPen -
      deepStormCarvePen -
      clamp(((effFear ?? 0) - 0.14) * 1.6, 0, 1.2);
  } else if (riderProfile === 'powder_freeride') {
    const bumpRate = s.avgPowder > 0.22 ? 0.042 : 0.068;
    smoothRaw = 9.4 - Math.max(0, mogulCm - 9) * bumpRate - mogulIdx * 0.012 - fatigueLoadPen * 0.75 - wipeoutBumpPen * 0.7 - slushChopPen * 0.85;
  } else if (riderProfile === 'frontside_carver') {
    smoothRaw =
      9.6 -
      Math.max(0, mogulCm - 6) * 0.145 -
      mogulIdx * 0.025 +
      s.avgCorduroy * 1.05 -
      fatigueLoadPen -
      wipeoutBumpPen -
      slushChopPen -
      deepStormCarvePen;
  } else {
    smoothRaw =
      9.7 - Math.max(0, mogulCm - 5) * 0.115 - mogulIdx * 0.022 + s.avgCorduroy * 0.25 - fatigueLoadPen - wipeoutBumpPen - slushChopPen;
  }
  const smoothScore = round1(clamp(smoothRaw, 1.5, 9.9));
  const smoothDetail =
    riderProfile === 'mogul_expert'
      ? mogulCm < 10
        ? `Smooth Corduroy · Mild Lines`
        : mogulCm <= 40
          ? `${formatDepth(mogulCm, units)} Bumps · Prime Zipper`
          : `${formatDepth(mogulCm, units)} Deep Bumps · Steep`
      : mogulCm < 8
        ? 'Smooth Groomers · Easy'
        : mogulCm < 25
          ? `${formatDepth(mogulCm, units)} · Comfy Ride`
          : mogulCm < 40
            ? `${formatDepth(mogulCm, units)} · Moderate (Int)`
            : mogulCm < 55
              ? `${formatDepth(mogulCm, units)} · Hard (Expert)`
              : `${formatDepth(mogulCm, units)} · Very Hard (Expert)`;

  // 3. Edge Grip / Low Ice & Crust
  const carveScale = riderProfile === 'frontside_carver' ? 1.65 : 1.1;
  const carveMax = riderProfile === 'frontside_carver' ? 0.75 : 0.35;
  const carveLockBonus = effCarveG !== undefined ? clamp((effCarveG - 1.08) * carveScale, 0, carveMax) : 0;
  const skidWashPen = effSlip !== undefined ? clamp((effSlip - 0.16) * 2.2, 0, 1.4) : 0;
  const wipeoutGripPen = clamp((liveTelemetry?.wipeoutRatePerMin ?? 0) * 0.12, 0, 1.2);
  const iceSlope = riderProfile === 'family_beginner' ? 0.155 : riderProfile === 'frontside_carver' ? 0.14 : 0.125;
  const slushGripPen = clamp(Math.max(0, s.avgSlush - 0.16) * 4.2, 0, 3.6);
  const deepPowEdgePen =
    riderProfile === 'frontside_carver' ? clamp(Math.max(0, s.avgPowder - 0.40) * 1.8, 0, 1.1) : 0;
  const gripScore = round1(
    clamp(
      9.7 - icePct * iceSlope - s.avgCrust * 3.2 - slushGripPen - deepPowEdgePen + carveLockBonus - skidWashPen - wipeoutGripPen,
      1.4,
      9.9,
    ),
  );
  const skidStr =
    effSlip !== undefined ? ` · ${Math.round(clamp(effSlip * 45, 1, 99))}% Skid` : '';
  const gripDetail =
    s.avgSlush >= 0.35
      ? `Heavy Slush · Grabby${skidStr}`
      : icePct < 4 && s.avgCrust < 0.2
        ? `Hero Grip${skidStr || ' · Easy'}`
        : icePct >= 25
          ? `${Math.round(icePct)}% Slick Ice · Expert`
          : s.avgCrust >= 0.32
            ? `Firm Crust · Edges Needed`
            : `Grippy · ${Math.round(icePct)}% Ice${skidStr}`;

  // 4. Weather, Wind & Visibility
  const gust = pt.windGustKmh ?? pt.summitWindKmh * 1.3;
  const effWind = Math.max(pt.summitWindKmh, gust * 0.78);
  const coldThresh = riderProfile === 'powder_freeride' ? -15 : -12;
  const tempPen =
    pt.midTempC < coldThresh
      ? clamp((coldThresh - pt.midTempC) * 0.14, 0, 1.4)
      : pt.baseTempC > 5
        ? clamp((pt.baseTempC - 5) * 0.18, 0, 1.5)
        : 0;
  const fearPen =
    effFear !== undefined
      ? clamp((effFear - 0.24) * (riderProfile === 'family_beginner' ? 1.55 : 1.15), 0, 1.1)
      : 0;
  const windThresh =
    riderProfile === 'family_beginner' ? 20 : riderProfile === 'powder_freeride' || riderProfile === 'mogul_expert' ? 35 : 26;
  const windSlope =
    riderProfile === 'family_beginner' ? 0.11 : riderProfile === 'powder_freeride' ? 0.065 : 0.09;
  const wxScore = round1(
    clamp(
      9.6 -
        (1 - pt.visibilityContrast) * 3.8 -
        Math.max(0, effWind - windThresh) * windSlope -
        (snap.isRainingAtBase ? 2.0 : 0) -
        tempPen -
        fearPen,
      1.2,
      9.9,
    ),
  );
  const wxDetail =
    pt.summitWindKmh >= 75 || gust >= 90
      ? 'Wind Hold Risk · Extreme'
      : pt.cloudCover >= 0.76
        ? `Flat Light · ${formatWind(pt.summitWindKmh, units)}`
        : `Clear Vis · ${formatWind(pt.summitWindKmh, units)}`;

  // 5. Lift Wait & Slope Flow (includes powder-morning rope-drop surge & avalanche control holds)
  const powMorningRush = snap.overrides.overnightFreshCm >= 18 && snap.selectedHour <= 10.5;
  const rawWaitSec = liveTelemetry
    ? liveTelemetry.liftWaitAvgSec
    : Math.round(Math.max(0, s.crowdFactor - 0.3) * 22);
  const waitSec = powMorningRush ? Math.round(rawWaitSec * 1.24 + 6) : rawWaitSec;
  const trackedPct = liveTelemetry?.trackedOutPct ?? Math.round((1 - s.avgCorduroy) * 30);
  const nearMiss = liveTelemetry?.nearMissPerMin ?? 0;
  const brakingPen = clamp(effBrakingShare * 0.06, 0, 1.2);
  const windHoldFlowPen = liveTelemetry?.windHoldActive ? 1.1 : snap.patrolDelayActive ? 0.75 : 0;
  const allLiftsClosed = liveTelemetry?.openLiftsCount === 0;
  // Piecewise lift-line penalty: walk-on (<25s) stays >8.5, normal 1–2 min lines stay ~7–8,
  // and crowded 5–10+ min queues drop steeply without equating a 2-min line to closed lifts.
  const liftWaitPen = Math.min(5.8, waitSec <= 25 ? waitSec * 0.035 : 0.875 + (waitSec - 25) * 0.018);
  const flowScore = allLiftsClosed ? 1.8 : round1(
    clamp(
      9.6 - liftWaitPen - trackedPct * 0.028 - Math.min(1.5, nearMiss * 0.01) - brakingPen - windHoldFlowPen,
      1.8,
      9.8,
    ),
  );
  const flowDetail = allLiftsClosed
    ? 'All Lifts Closed'
    : snap.patrolDelayActive
    ? `Avi Control · Upper Hold (${Math.round(waitSec)}s)`
    : liveTelemetry?.windHoldActive
      ? `Wind Hold · ${Math.round(waitSec)}s Wait`
      : powMorningRush && waitSec > 10
        ? `Pow Rush · ${Math.round(waitSec)}s Wait`
        : waitSec <= 5
          ? 'Walk-On Chair · Open'
          : waitSec <= 20
            ? `${Math.round(waitSec)}s Wait · Smooth Flow`
            : `${Math.round(waitSec)}s Wait · Crowded`;

  const factors: ExperienceFactorItem[] = [
    { id: 'powder_base', label: 'Snow & Base', score: powScore, tier: scoreTier(powScore), detail: powDetail },
    { id: 'smoothness', label: riderProfile === 'mogul_expert' ? 'Bump Line' : 'Bump Comfort', score: smoothScore, tier: scoreTier(smoothScore), detail: smoothDetail },
    { id: 'grip', label: 'Snow Grip', score: gripScore, tier: scoreTier(gripScore), detail: gripDetail },
    { id: 'weather', label: 'Sky & Wind', score: wxScore, tier: scoreTier(wxScore), detail: wxDetail },
    { id: 'flow', label: 'Crowds & Lifts', score: flowScore, tier: scoreTier(flowScore), detail: flowDetail },
  ];

  const weights =
    riderProfile === 'family_beginner'
      ? { pow: 0.18, smooth: 0.30, grip: 0.24, wx: 0.16, flow: 0.12 }
      : riderProfile === 'frontside_carver'
        ? { pow: 0.20, smooth: 0.24, grip: 0.32, wx: 0.12, flow: 0.12 }
        : riderProfile === 'powder_freeride'
          ? { pow: 0.42, smooth: 0.12, grip: 0.18, wx: 0.16, flow: 0.12 }
          : riderProfile === 'mogul_expert'
            ? { pow: 0.20, smooth: 0.34, grip: 0.22, wx: 0.12, flow: 0.12 }
            : { pow: 0.28, smooth: 0.22, grip: 0.22, wx: 0.16, flow: 0.12 };

  let overall =
    weights.pow * powScore +
    weights.smooth * smoothScore +
    weights.grip * gripScore +
    weights.wx * wxScore +
    weights.flow * flowScore;
  if (pt.summitWindKmh >= 75 || gust >= 90) {
    overall = Math.min(4.4, overall - 1.8);
  } else if (pt.summitWindKmh >= 55 || gust >= 65) {
    // Progressive wind-hold risk for exposed upper chairs before full mountain shutdown;
    // deep storm trees retain slightly higher upside for powder riders than frontside carvers.
    const holdFrac = clamp(Math.max((gust - 65) / 25, (pt.summitWindKmh - 55) / 20), 0, 1);
    const stormTreeBonus = riderProfile === 'powder_freeride' && snap.overrides.overnightFreshCm >= 25 ? 0.35 : 0;
    const cap = 7.2 - holdFrac * 2.4 + stormTreeBonus;
    overall = Math.min(cap, overall - (0.65 + holdFrac * 1.15 - stormTreeBonus * 0.5));
  }
  if (snap.baseDepthCm < 25) {
    overall = Math.min(4.8, overall - clamp((25 - snap.baseDepthCm) * 0.1, 0.4, 2.0));
  }
  const vertM = Math.max(0, snap.resort.summitElevationM - snap.resort.baseElevationM);
  if (riderProfile !== 'family_beginner' && vertM < 180) {
    const scalePenalty = riderProfile === 'frontside_carver' ? 0.55 : 0.75;
    overall -= clamp(((180 - vertM) / 180) * scalePenalty, 0, 0.75);
  }
  const overallScore = allLiftsClosed ? 1.2 : Number(clamp(overall, 1.2, 9.9).toFixed(1));
  const summaryLabel =
    overallScore >= 8.4
      ? 'Prime Alpine'
      : overallScore >= 7.4
        ? 'Great Riding'
        : overallScore >= 5.8
          ? 'Playable'
          : overallScore >= 4.2
            ? 'Challenging'
            : 'Storm / Hazard';

  return {
    overallScore,
    tier: scoreTier(overallScore),
    summaryLabel,
    factors,
  };
}

const RESORT_SCORE_CACHE = new Map<string, Record<string, number>>();
let COMPARISON_ENGINE: MountainConditionsEngine | null = null;

/**
 * Computes comparative daily overall ride scores across multiple resorts for the
 * selected scenario and season, cached cleanly for instant HUD switcher updates.
 */
export function computeResortComparisonScores(
  scenarioId: ScenarioId,
  season: SeasonId,
  resorts: ResortProfile[] = RESORT_LIST,
  equipmentMode: EquipmentMode = 'both',
  liveFeeds?: Record<string, LiveResortWeatherPayload>,
  terrainsByResort?: Record<string, TerrainSurfaceProvider>,
): Record<string, number> {
  const hasLiveFeeds = Boolean(liveFeeds && Object.keys(liveFeeds).length > 0);
  const hasCustomTerrains = Boolean(terrainsByResort);
  const isDefaultList = resorts === RESORT_LIST && !hasLiveFeeds;
  const cacheKey = `${scenarioId}:${season}:${equipmentMode}:${hasCustomTerrains ? 'sectors' : 'bowl'}`;
  if (isDefaultList) {
    const cached = RESORT_SCORE_CACHE.get(cacheKey);
    if (cached) return { ...cached };
  }

  if (!COMPARISON_ENGINE) {
    COMPARISON_ENGINE = new MountainConditionsEngine(resorts[0] ?? HEAVENLY_TAHOE_PROFILE);
  }

  const scores: Record<string, number> = {};
  for (const resort of resorts) {
    const tProv = terrainsByResort?.[resort.id] ?? DEFAULT_BOWL_TERRAIN_PROVIDER;
    const livePayload = liveFeeds?.[resort.id];
    const snap = COMPARISON_ENGINE.loadForComparison(
      resort,
      tProv,
      scenarioId,
      season,
      equipmentMode,
      undefined,
      livePayload,
    );
    scores[resort.id] = snap.verdict.overallScore;
  }

  if (isDefaultList) {
    RESORT_SCORE_CACHE.set(cacheKey, scores);
  }
  return { ...scores };
}

export interface RegionalRecommendationOptions {
  regionId: RegionId;
  customResortIds?: string[];
  customRegionName?: string;
  scenarioId: ScenarioId;
  season: SeasonId;
  equipmentMode?: EquipmentMode;
  riderProfile?: RiderProfile;
  liveFeeds?: Record<string, LiveResortWeatherPayload>;
  terrainsByResort?: Record<string, TerrainSurfaceProvider>;
  snapshotsByResort?: Record<string, MountainConditionsSnapshot>;
  telemetryByResort?: Record<string, SimulationTelemetry>;
  activeSnap?: MountainConditionsSnapshot;
  activeTelemetry?: SimulationTelemetry;
  units?: UnitSystem;
}

/** Computes user-applied What-If deltas relative to the active resort's baseline scenario or live station feed. */
export function computeActiveWeatherDeltas(
  activeSnap: MountainConditionsSnapshot,
  liveFeeds?: Record<string, LiveResortWeatherPayload>,
): Partial<WeatherOverrides> {
  const resort = activeSnap.resort;
  const livePayload =
    activeSnap.dataSource === 'live_api' || activeSnap.dataSource === 'live_modified'
      ? liveFeeds?.[resort.id]
      : undefined;
  let base: WeatherOverrides;
  if (livePayload && livePayload.hourlySlots.length > 0) {
    let peakBaseT = livePayload.currentBaseTempC;
    for (const s of livePayload.hourlySlots) {
      if (s.baseTempC > peakBaseT) peakBaseT = s.baseTempC;
    }
    const targetH = clamp(Math.round(livePayload.localHour * 4) / 4, 8.0, 16.0);
    let activeSlot = livePayload.hourlySlots[0];
    let bestDiff = Infinity;
    for (const s of livePayload.hourlySlots) {
      const diff = Math.abs(s.hour - targetH);
      if (diff < bestDiff) {
        bestDiff = diff;
        activeSlot = s;
      }
    }
    base = {
      ...liveSnowInputs(livePayload),
      basePeakTempC: clamp(Number(peakBaseT.toFixed(1)), -25, 22),
      relativeHumidityPct: Math.round(activeSlot.relativeHumidityPct),
      cloudCover: clamp(activeSlot.cloudCover, 0, 1),
      visibilityKm: Number(activeSlot.visibilityKm.toFixed(1)),
      snowfallCmHr: Number(activeSlot.snowfallCmHr.toFixed(1)),
      rainMmHr: Number(activeSlot.rainMmHr.toFixed(1)),
      summitWindKmh: Math.round(activeSlot.summitWindKmh),
      windGustKmh: Math.round(activeSlot.windGustKmh),
      windDirectionDeg: Math.round(activeSlot.windDirectionDeg),
    };
  } else {
    const spec = resort.scenarios?.[activeSnap.scenarioId] ?? DEFAULT_FORECAST_SCENARIOS[activeSnap.scenarioId];
    base = scenarioInputs(spec, 100, resort);
  }

  const o = activeSnap.overrides;
  const out: Partial<WeatherOverrides> = {};
  if (Math.abs(o.settledBaseCm - base.settledBaseCm) > 0.5) out.settledBaseCm = o.settledBaseCm - base.settledBaseCm;
  if (Math.abs(o.overnightFreshCm - base.overnightFreshCm) > 0.5) out.overnightFreshCm = o.overnightFreshCm - base.overnightFreshCm;
  if (Math.abs(o.basePeakTempC - base.basePeakTempC) > 0.15) out.basePeakTempC = o.basePeakTempC - base.basePeakTempC;
  if (Math.abs(o.summitWindKmh - base.summitWindKmh) > 0.5) out.summitWindKmh = o.summitWindKmh - base.summitWindKmh;
  if (Math.abs(o.snowfallCmHr - base.snowfallCmHr) > 0.05) out.snowfallCmHr = o.snowfallCmHr - base.snowfallCmHr;
  if (Math.abs((o.rainMmHr ?? 0) - (base.rainMmHr ?? 0)) > 0.05) out.rainMmHr = (o.rainMmHr ?? 0) - (base.rainMmHr ?? 0);
  if (Math.abs(o.cloudCover - base.cloudCover) > 0.02) out.cloudCover = o.cloudCover - base.cloudCover;
  return out;
}

const REGIONAL_EVAL_CACHE = new Map<string, { snap: MountainConditionsSnapshot; exp: ExperienceReport }>();

const RIDER_PROFILE_LABELS: Record<RiderProfile, string> = {
  family_beginner: 'Family / Novice',
  frontside_carver: 'Frontside Carver',
  powder_freeride: 'Powder / Freeride',
  mogul_expert: 'Mogul Expert',
};

/** Human-friendly summary of simulated slope feel & lift lines (replaces raw telemetry strings). */
export function formatSkierSimSummary(st: SimulationTelemetry, units: UnitSystem = 'metric'): string {
  const bumps =
    st.peakMogulReliefCm >= 26
      ? `${formatDepth(st.peakMogulReliefCm, units)} moguls`
      : st.peakMogulReliefCm >= 12
        ? 'light bumps'
        : 'smooth groomers';
  const grip =
    st.scrapedIcePct >= 26
      ? `${Math.round(st.scrapedIcePct)}% icy patches`
      : st.scrapedIcePct >= 10
        ? 'firm snow'
        : 'clean grip';
  const lift =
    st.openLiftsCount === 0
      ? 'lifts closed'
      : st.liftWaitAvgSec >= 45
        ? `~${Math.max(1, Math.round(st.liftWaitAvgSec / 60))} min lift lines`
        : st.totalSkiers >= 360
          ? 'busy lift lines'
          : st.totalSkiers >= 200
            ? 'short lift lines'
            : 'walk-on lifts';
  return `${bumps}, ${grip}, ${lift}`;
}

function computeResortHourlyScores(
  snap: MountainConditionsSnapshot,
  curScore: number,
  riderProfile?: RiderProfile,
): { hourlyScores: Array<{ hour: number; score: number }>; bestWindow: string } {
  const pts = snap.hourly;
  if (!pts || pts.length === 0) {
    const fallback = [8, 9, 10, 11, 12, 13, 14, 15, 16].map((hour) => ({ hour, score: curScore }));
    return { hourlyScores: fallback, bestWindow: snap.verdict.bestWindow || '09:00–12:00' };
  }

  const rawByHour = pts.map((p) => {
    let mod = 0;
    if (riderProfile === 'family_beginner') {
      mod -= clamp((p.summitWindKmh - 24) * 0.045, 0, 1.4) + Math.max(0, p.hour - 9) * 0.11;
    } else if (riderProfile === 'frontside_carver') {
      mod += clamp((12 - p.hour) * 0.09, -0.35, 0.45) - clamp((p.midTempC - 1.5) * 0.18, 0, 1.2);
    } else if (riderProfile === 'powder_freeride') {
      mod += clamp(p.snowfallCmHr * 0.34, 0, 1.15) - clamp((p.summitWindKmh - 48) * 0.04, 0, 1.1);
    } else if (riderProfile === 'mogul_expert') {
      mod += clamp((p.hour - 9) * 0.15, 0, 0.8) - clamp((-10 - p.midTempC) * 0.06, 0, 0.6);
    }
    return { hour: Math.round(p.hour), raw: clamp(p.rideScore + mod, 1.2, 9.9) };
  });

  // Anchor the hourly curve to the multi-factor headline score (curScore) at snap.selectedHour
  // so the hourly table and the Overall X.X/10 ranking badge always agree on the same scale.
  const selH = clamp(snap.selectedHour, rawByHour[0].hour, rawByHour[rawByHour.length - 1].hour);
  const loIdx = clamp(Math.floor(selH - rawByHour[0].hour), 0, rawByHour.length - 1);
  const hiIdx = clamp(loIdx + 1, 0, rawByHour.length - 1);
  const frac = clamp(selH - rawByHour[loIdx].hour, 0, 1);
  const rawAtSelected = rawByHour[loIdx].raw + (rawByHour[hiIdx].raw - rawByHour[loIdx].raw) * frac;
  const anchorShift = curScore - rawAtSelected;

  const hourlyScores = rawByHour.map(({ hour, raw }) => ({
    hour,
    score: Number(clamp(raw + anchorShift, 1.0, 9.9).toFixed(1)),
  }));

  let bestStartIdx = 0;
  let bestWindowAvg = -Infinity;
  for (let i = 0; i <= Math.max(0, hourlyScores.length - 3); i++) {
    const winSpan = Math.min(3, hourlyScores.length - i);
    let sum = 0;
    for (let k = 0; k < winSpan; k++) sum += hourlyScores[i + k].score;
    const avg = sum / winSpan;
    if (avg > bestWindowAvg) {
      bestWindowAvg = avg;
      bestStartIdx = i;
    }
  }
  const startH = hourlyScores[bestStartIdx]?.hour ?? 8;
  const endH = Math.min(16, startH + 3);
  const fmtH = (h: number): string => `${String(h).padStart(2, '0')}:00`;
  return {
    hourlyScores,
    bestWindow: `${fmtH(startH)}–${fmtH(endH)}`,
  };
}

/**
 * Ranks every resort in a driveable ski region by its multi-factor Experience Score
 * and explains why the #1 resort wins today given live/preset weather & wind shelter.
 */
export function computeRegionalRecommendation(opts: RegionalRecommendationOptions): RegionalRecommendation {
  const units = opts.units ?? 'metric';
  const isWatchlist = Boolean(opts.customResortIds && opts.customResortIds.length > 0);
  const baseRegion = getComparisonRegionSpec(opts.regionId);
  const region = isWatchlist
    ? { ...baseRegion, name: opts.customRegionName ?? 'My Mountains' }
    : baseRegion;
  const resorts = isWatchlist
    ? Array.from(new Set(opts.customResortIds!))
      .map((id) => getResortProfile(id))
      .filter((r, i, arr) => arr.findIndex((x) => x.id === r.id) === i)
    : getComparisonResorts(opts.regionId);
  const targetHour = opts.activeSnap?.selectedHour ?? 10.5;
  const qHour = Math.round(targetHour * 4) / 4;
  const equipMode = opts.equipmentMode ?? 'both';

  if (!COMPARISON_ENGINE) {
    COMPARISON_ENGINE = new MountainConditionsEngine(resorts[0] ?? HEAVENLY_TAHOE_PROFILE);
  }

  const entries: Array<{ row: RegionalResortRanking; exp: ExperienceReport }> = [];
  for (const resort of resorts) {
    let snap: MountainConditionsSnapshot;
    let exp: ExperienceReport;
    let simTelem: SimulationTelemetry | undefined;
    let dataSourceTag: 'live' | 'modified' | 'preset' = 'preset';
    if (opts.activeSnap && opts.activeSnap.resort.id === resort.id) {
      snap = opts.activeSnap;
      simTelem = opts.telemetryByResort?.[resort.id] ?? opts.activeTelemetry;
      exp = computeExperienceReport(snap, simTelem, units, opts.riderProfile);
      dataSourceTag =
        snap.dataSource === 'live_api' ? 'live' : snap.dataSource === 'live_modified' ? 'modified' : 'preset';
    } else if (opts.snapshotsByResort?.[resort.id]) {
      snap = opts.snapshotsByResort[resort.id];
      simTelem = opts.telemetryByResort?.[resort.id];
      exp = computeExperienceReport(snap, simTelem, units, opts.riderProfile);
      dataSourceTag =
        snap.dataSource === 'live_api' ? 'live' : snap.dataSource === 'live_modified' ? 'modified' : 'preset';
    } else {
      const tProv = opts.terrainsByResort?.[resort.id] ?? DEFAULT_BOWL_TERRAIN_PROVIDER;
      const livePayload = opts.liveFeeds?.[resort.id];
      dataSourceTag = livePayload ? 'live' : 'preset';
      const evalKey = `${resort.id}|${tProv.id}|${opts.scenarioId}|${opts.season}|${equipMode}|${opts.riderProfile ?? 'all'}|${qHour}|${units}|${livePayload ? `${livePayload.fetchedAtMs}:${livePayload.targetDay ?? 'today'}:${livePayload.forecastDate ?? ''}` : 'preset'}`;
      const cached = REGIONAL_EVAL_CACHE.get(evalKey);
      if (cached) {
        snap = cached.snap;
        exp = cached.exp;
      } else {
        snap = COMPARISON_ENGINE.loadForComparison(
          resort,
          tProv,
          opts.scenarioId,
          opts.season,
          equipMode,
          qHour,
          livePayload,
        );
        exp = computeExperienceReport(snap, undefined, units, opts.riderProfile);
        if (REGIONAL_EVAL_CACHE.size > 256) {
          REGIONAL_EVAL_CACHE.clear();
        }
        REGIONAL_EVAL_CACHE.set(evalKey, { snap, exp });
      }
    }

    const freshCm = Math.round(snap.overrides.overnightFreshCm);
    const baseCm = Math.round(snap.baseDepthCm);
    const windKmh = Math.round(snap.currentPoint.summitWindKmh);
    const midTempC = Math.round(snap.currentPoint.midTempC);
    const gripScore = exp.factors.find((f) => f.id === 'grip')?.score ?? 0;
    const wxScore = exp.factors.find((f) => f.id === 'weather')?.score ?? 0;
    const windHoldActive = Boolean(
      simTelem?.windHoldActive || windKmh >= 72 || (snap.currentPoint.windGustKmh ?? windKmh * 1.25) >= 90,
    );

    let standoutTag = 'Variable mountain';
    if (windHoldActive) {
      standoutTag = simTelem?.openLiftsCount === 0
        ? 'All lifts closed'
        : simTelem?.windHoldActive
          ? 'Partial wind hold'
          : 'Wind-hold risk';
    } else if (baseCm < 28) {
      standoutTag = 'Thin lower base';
    } else if (freshCm >= 15) {
      standoutTag = `${formatDepth(freshCm, units)} fresh pow`;
    } else if (gripScore >= 8.5 && windKmh <= 36) {
      standoutTag = 'Hero chalk grip';
    } else if (windKmh <= 34 && snap.currentPoint.cloudCover < 0.45) {
      standoutTag = 'Calm & sunny';
    } else if (wxScore >= 7.6) {
      standoutTag = 'Wind-sheltered';
    }

    const { hourlyScores, bestWindow } = computeResortHourlyScores(snap, exp.overallScore, opts.riderProfile);

    const ratingLabel = simTelem?.openLiftsCount === 0
      ? 'Lifts Closed'
      : exp.overallScore < 5.8
        ? (simTelem?.scrapedIcePct ?? 0) >= 26
          ? 'Firm / Icy'
          : windHoldActive
            ? 'Wind Hold'
            : 'Challenging'
        : exp.overallScore < 7.2 && /^prime go$/i.test(snap.verdict.ratingLabel)
          ? 'Fair Conditions'
          : snap.verdict.ratingLabel;

    entries.push({
      exp,
      row: {
        resort,
        rank: 1,
        score: exp.overallScore,
        tier: exp.tier,
        ratingLabel,
        freshCm,
        baseCm,
        windKmh,
        midTempC,
        standoutTag,
        dataSource: dataSourceTag,
        simTelemetry: simTelem,
        factors: exp.factors,
        hourlyScores,
        bestWindow,
        windHoldActive,
      },
    });
  }

  entries.sort(
    (a, b) =>
      Number(a.row.simTelemetry?.openLiftsCount === 0) - Number(b.row.simTelemetry?.openLiftsCount === 0) ||
      b.row.score - a.row.score ||
      b.row.freshCm - a.row.freshCm ||
      b.row.baseCm - a.row.baseCm,
  );

  const rankings = entries.map((e, i) => ({ ...e.row, rank: i + 1 }));
  if (rankings.length === 0) {
    const fallbackResort = opts.activeSnap?.resort ?? HEAVENLY_TAHOE_PROFILE;
    const fallbackRow: RegionalResortRanking = {
      rank: 1,
      resort: fallbackResort,
      score: 5.0,
      tier: 'warn',
      ratingLabel: 'Unavailable',
      standoutTag: 'No resorts in region',
      baseCm: 0,
      freshCm: 0,
      midTempC: 0,
      windKmh: 0,
      dataSource: 'preset',
    };
    return {
      region,
      winner: fallbackRow,
      winnerReason: `No modeled resorts found for ${region.name}.`,
      rankings: [],
      ...(isWatchlist ? { isWatchlist: true } : {}),
    };
  }
  const winner = rankings[0];
  const winExp = entries[0].exp;
  const runnerUp = rankings[1];
  const runExp = entries[1]?.exp;

  const profilePrefix = opts.riderProfile ? `${RIDER_PROFILE_LABELS[opts.riderProfile]} Pick — ` : '';
  let winnerReason = `${profilePrefix}${winner.standoutTag} (${winner.bestWindow ?? snapFallbackWindow(winner)}) · ${formatDepth(winner.baseCm, units)} base, ${formatWind(winner.windKmh, units)} wind.`;
  if (winner.simTelemetry?.openLiftsCount === 0) {
    winnerReason = `All simulated lifts are closed across ${region.name} at this hour.`;
  } else if (runnerUp?.simTelemetry?.openLiftsCount === 0) {
    winnerReason = `${winner.resort.shortName} has simulated lifts running. All lifts are closed at ${runnerUp.resort.shortName}.`;
  } else if (runnerUp && runExp) {
    const winSmooth = winExp.factors.find((x) => x.id === 'smoothness')?.score ?? 7;
    const edgeLabels: Record<string, string> = {
      powder_base: 'deeper powder & snowpack',
      smoothness:
        opts.riderProfile === 'mogul_expert'
          ? 'prime bump challenge'
          : winSmooth >= 7.2
            ? 'smoother groomed snow'
            : 'less mogul chop',
      grip: 'cleaner edge grip & lower ice',
      weather: 'calmer wind & visibility',
      flow: 'shorter lifts & fresher lines',
    };
    let bestKey = 'powder_base';
    let bestWeighted = -Infinity;
    for (const wf of winExp.factors) {
      const rf = runExp.factors.find((x) => x.id === wf.id);
      const diff = wf.score - (rf?.score ?? 0);
      const weighted = diff * (wf.score >= 6.5 ? 1.0 : 0.25);
      if (weighted > bestWeighted) {
        bestWeighted = weighted;
        bestKey = wf.id;
      }
    }
    const delta = (winner.score - runnerUp.score).toFixed(1);
    const runnerShort = runnerUp.resort.name.split(' ')[0];
    const condSummary =
      winner.freshCm >= 10
        ? `${formatDepth(winner.freshCm, units)} fresh, ${formatWind(winner.windKmh, units)} wind`
        : `${formatDepth(winner.baseCm, units)} base, ${formatWind(winner.windKmh, units)} wind`;
    const windowNote =
      winner.bestWindow && runnerUp.bestWindow && winner.bestWindow !== runnerUp.bestWindow
        ? ` (peak ${winner.bestWindow} vs ${runnerShort} ${runnerUp.bestWindow})`
        : winner.bestWindow
          ? ` (best ${winner.bestWindow})`
          : '';
    const simTelem = winner.simTelemetry;
    const simProof = simTelem
      ? ` · ${formatSkierSimSummary(simTelem, units)}`
      : '';
    winnerReason =
      Number(delta) >= 0.1
        ? `${profilePrefix}Leads ${region.name} (+${delta} vs ${runnerShort}) on ${edgeLabels[bestKey]} — ${condSummary}${windowNote}${simProof}.`
        : `${profilePrefix}Edges ${runnerShort} on ${edgeLabels[bestKey]} — ${condSummary}${windowNote}${simProof}.`;
  }

  return {
    region,
    winner,
    winnerReason,
    rankings,
    ...(isWatchlist ? { isWatchlist: true } : {}),
  };
}

function snapFallbackWindow(r: RegionalResortRanking): string {
  return r.hourlyScores?.[0] ? '09:00–12:00' : '08:00–12:00';
}

function classifyElevationSurfaceTier(label: string, tempC: number): ElevationSnowBand['stateTier'] {
  const lo = label.toLowerCase();
  if (lo.includes('slush') || lo.includes('wet') || lo.includes('rain')) return 'slush';
  if (lo.includes('ice') || lo.includes('slick')) return 'ice';
  if (lo.includes('crust') || lo.includes('firm') || lo.includes('frozen')) return 'crust';
  if (lo.includes('corn') || lo.includes('softening')) return 'corn';
  if (lo.includes('powder') || lo.includes('fresh') || lo.includes('blower') || lo.includes('storm')) return 'powder';
  if (tempC >= 3.0) return 'slush';
  if (tempC >= 0.8) return 'corn';
  return 'corduroy';
}

/**
 * Derives the live 3-band elevation stratigraphy (Summit / Mid / Base) and
 * normalized 0°C freezing-level position for the Snow-Layer Strip diagnostic.
 */
export function computeElevationSnowProfile(snap: MountainConditionsSnapshot): ElevationSnowProfile {
  const pt = snap.currentPoint;
  const baseElevM = snap.resort.baseElevationM;
  const midElevM = snap.resort.midElevationM;
  const summitElevM = snap.resort.summitElevationM;
  const spanM = Math.max(100, summitElevM - baseElevM);

  const zSum = snap.zones.find((z) => z.id === 'summit');
  const zMid = snap.zones.find((z) => z.id === 'mid');
  const zBase = snap.zones.find((z) => z.id === 'base');

  const resolveBand = (
    id: 'summit' | 'mid' | 'base',
    title: string,
    elevM: number,
    tempC: number,
    zoneLabel?: string,
  ): ElevationSnowBand => {
    const fallbackLabel =
      snap.overrides.overnightFreshCm >= 10 && tempC <= -1.5
        ? 'Dry Powder'
        : tempC >= 3.2
          ? 'Heavy Slush'
          : tempC >= 0.6 && snap.selectedHour >= 11.5
            ? 'Spring Corn'
            : snap.surfaceStats.avgCrust > 0.35 && tempC < 0
              ? 'Melt-Freeze Crust'
              : snap.surfaceStats.avgIce > 0.35
                ? 'Blue Ice'
                : snap.selectedHour <= 10.5 && snap.surfaceStats.avgCorduroy > 0.25
                  ? 'Corduroy'
                  : 'Packed Chalk';
    const rawLabel = zoneLabel && zoneLabel.trim().length > 0 ? zoneLabel : fallbackLabel;
    // Refine generic/morning labels when temperature/snowpack makes surface state physically explicit
    const isGenericDry = rawLabel === 'Packed Chalk' || rawLabel === 'Corduroy';
    const surfaceLabel =
      id === 'base' && snap.isRainingAtBase
        ? 'Wet Rain / Slush'
        : rawLabel === 'Blue Ice' && tempC >= 1.2
          ? tempC >= 3.5
            ? 'Heavy Slush'
            : 'Spring Corn'
          : isGenericDry && tempC >= 4.5 && snap.selectedHour >= 10.5
            ? 'Heavy Slush'
            : isGenericDry && tempC >= 1.5 && snap.selectedHour >= 10.5
              ? 'Spring Corn'
              : rawLabel === 'Packed Chalk' && tempC >= 3.0
                ? 'Heavy Slush'
                : rawLabel === 'Packed Chalk' && snap.overrides.overnightFreshCm >= 12 && tempC <= -2
                  ? 'Dry Powder'
                  : rawLabel;
    return {
      id,
      title,
      elevationM: Math.round(elevM),
      tempC: Number(tempC.toFixed(1)),
      surfaceLabel,
      stateTier: classifyElevationSurfaceTier(surfaceLabel, tempC),
    };
  };

  const summitBand = resolveBand('summit', 'Summit', zSum?.elevationM ?? summitElevM, zSum?.tempC ?? pt.summitTempC, zSum?.surfaceLabel);
  const midBand = resolveBand('mid', 'Mid', zMid?.elevationM ?? midElevM, zMid?.tempC ?? pt.midTempC, zMid?.surfaceLabel);
  const baseBand = resolveBand('base', 'Base', zBase?.elevationM ?? baseElevM, zBase?.tempC ?? pt.baseTempC, zBase?.surfaceLabel);

  const freezingLevelM = Math.round(pt.freezingLevelM);
  const freezingLevelFrac01 = clamp((freezingLevelM - baseElevM) / spanM, 0, 1);

  return {
    bands: [summitBand, midBand, baseBand],
    freezingLevelM,
    freezingLevelFrac01,
    baseElevM,
    summitElevM,
  };
}

export interface ConditionPhaseSummary {
  id: 'am' | 'mid' | 'pm';
  label: string;
  range: string;
  targetHour: number;
  state: string;
  score: number;
  tier: 'good' | 'warn' | 'low';
  isActive: boolean;
}

export interface HourlyConditionItem {
  hour: number;
  state: string;
  score: number;
  tier: 'good' | 'warn' | 'low';
  isBestWindow: boolean;
}

export interface ConditionOutlook {
  trend: 'improving' | 'steady' | 'declining';
  trendLabel: string;
  phases: [ConditionPhaseSummary, ConditionPhaseSummary, ConditionPhaseSummary];
  hourly: HourlyConditionItem[];
}

function classifyHourSurfaceTag(
  p: HourlyWeatherPoint,
  snap: MountainConditionsSnapshot,
): string {
  const gust = p.windGustKmh ?? p.summitWindKmh * 1.28;
  if (p.summitWindKmh >= 55 || gust >= 68) return 'Wind';
  if ((p.rainMmHr ?? 0) >= 0.25 || ((p.wetBulbTempC ?? p.baseTempC) > 0.8 && p.snowfallCmHr > 0.25)) {
    return 'Rain';
  }
  if (p.midTempC >= 3.2 || (p.baseTempC >= 5.5 && p.hour >= 12)) return 'Slush';
  if (
    (snap.overrides.overnightFreshCm >= 12 && p.midTempC <= -1.5 && p.hour <= 12) ||
    (p.snowfallCmHr >= 1.2 && p.midTempC <= -1.0)
  ) {
    return 'Pow';
  }
  if ((p.midTempC >= 0.8 && p.hour >= 10.5) || (p.baseTempC >= 2.8 && p.hour >= 11)) {
    return 'Corn';
  }
  if (
    p.hour <= 10 &&
    p.baseTempC < -1.5 &&
    snap.overrides.overnightFreshCm < 3 &&
    (snap.scenarioId === 'freeze_thaw_ice' || (p.avgCrust ?? snap.surfaceStats.avgCrust) >= 0.30)
  ) {
    return 'Ice';
  }
  if (p.hour <= 11) return 'Cord';
  return 'Chalk';
}

/**
 * Summarizes how ski conditions evolve across the day (AM / Mid / PM phases, per-hour state tags,
 * peak best-window hours, and next-2-hour directional trend) so users can read quality and change at a glance.
 */
export function computeConditionOutlook(
  snap: MountainConditionsSnapshot,
  riderProfile?: RiderProfile,
  anchoredScore?: number,
): ConditionOutlook {
  const pts = snap.hourly;
  const toTier = (sc: number): 'good' | 'warn' | 'low' =>
    sc >= 7.5 ? 'good' : sc >= 5.8 ? 'warn' : 'low';

  const unanchored = pts.map((p) => {
    let mod = 0;
    const gust = p.windGustKmh ?? p.summitWindKmh * 1.28;
    if (riderProfile === 'family_beginner') {
      mod -= clamp((p.summitWindKmh - 24) * 0.045, 0, 1.4) + Math.max(0, p.hour - 9) * 0.11;
    } else if (riderProfile === 'frontside_carver') {
      mod += clamp((12 - p.hour) * 0.09, -0.35, 0.45) - clamp((p.midTempC - 1.5) * 0.24, 0, 1.6);
    } else if (riderProfile === 'powder_freeride') {
      mod += clamp(p.snowfallCmHr * 0.34, 0, 1.15) - clamp((p.summitWindKmh - 48) * 0.04, 0, 1.1);
    } else if (riderProfile === 'mogul_expert') {
      mod += clamp((p.hour - 9) * 0.15, 0, 0.8) - clamp((-10 - p.midTempC) * 0.06, 0, 0.6);
    }
    let sc = clamp(p.rideScore + mod, 1.2, 9.9);
    if (p.summitWindKmh >= 75 || gust >= 90) sc = Math.min(4.4, sc);
    else if (p.summitWindKmh >= 55 || gust >= 65) sc = Math.min(6.6, sc);
    if (p.midTempC >= 3.5) sc = Math.min(sc, 5.8);
    return { p, hour: Math.round(p.hour), raw: sc };
  });

  // Anchor the hourly outlook curve to the multi-factor headline score at snap.selectedHour
  // so Hourly Forecast, Conditions, and Compare always report on the exact same 0..10 scale.
  const targetScore =
    anchoredScore !== undefined && Number.isFinite(anchoredScore)
      ? anchoredScore
      : computeExperienceReport(snap, undefined, 'metric', riderProfile).overallScore;
  let anchorShift = 0;
  if (unanchored.length > 0) {
    const selH = clamp(snap.selectedHour, unanchored[0].hour, unanchored[unanchored.length - 1].hour);
    const loIdx = clamp(Math.floor(selH - unanchored[0].hour), 0, unanchored.length - 1);
    const hiIdx = clamp(loIdx + 1, 0, unanchored.length - 1);
    const frac = clamp(selH - unanchored[loIdx].hour, 0, 1);
    const rawAtSelected = unanchored[loIdx].raw + (unanchored[hiIdx].raw - unanchored[loIdx].raw) * frac;
    anchorShift = targetScore - rawAtSelected;
  }

  const rawItems = unanchored.map(({ p, hour, raw }) => {
    const gust = p.windGustKmh ?? p.summitWindKmh * 1.28;
    let sc = clamp(raw + anchorShift, 1.0, 9.9);
    if (p.summitWindKmh >= 75 || gust >= 90) sc = Math.min(4.4, sc);
    const score = Number(sc.toFixed(1));
    return {
      hour,
      state: classifyHourSurfaceTag(p, snap),
      score,
      tier: toTier(score),
      isBestWindow: false,
    };
  });

  const maxScore = rawItems.reduce((m, it) => Math.max(m, it.score), 0);
  for (const it of rawItems) {
    if (it.score >= Math.max(6.4, maxScore - 0.5)) {
      it.isBestWindow = true;
    }
  }

  const summarizePhase = (
    id: 'am' | 'mid' | 'pm',
    label: string,
    range: string,
    targetHour: number,
    hLo: number,
    hHi: number,
    isActive: boolean,
  ): ConditionPhaseSummary => {
    const slice = rawItems.filter((it) => it.hour >= hLo && it.hour <= hHi);
    const rep = slice.find((it) => it.hour === targetHour) ?? slice[0] ?? {
      state: 'Cord',
      score: snap.experience.overallScore,
      tier: toTier(snap.experience.overallScore),
    };
    const avg =
      slice.length > 0
        ? Number((slice.reduce((acc, it) => acc + it.score, 0) / slice.length).toFixed(1))
        : rep.score;
    return {
      id,
      label,
      range,
      targetHour,
      state: rep.state,
      score: avg,
      tier: toTier(avg),
      isActive,
    };
  };

  const hr = snap.selectedHour;
  const phases: [ConditionPhaseSummary, ConditionPhaseSummary, ConditionPhaseSummary] = [
    summarizePhase('am', 'AM', '08–10', 9, 8, 10, hr < 10.5),
    summarizePhase('mid', 'Mid', '11–13', 12, 11, 13, hr >= 10.5 && hr < 13.5),
    summarizePhase('pm', 'PM', '14–16', 15, 14, 16, hr >= 13.5),
  ];

  // Compare current hour against 2-3 hours ahead (or earlier if already at end of day)
  const curIdx = clamp(Math.round(hr) - 8, 0, Math.max(0, rawItems.length - 1));
  const futureIdx = Math.min(rawItems.length - 1, curIdx + 2);
  const curItem = rawItems[curIdx];
  const futItem = rawItems[futureIdx];
  const delta = curItem && futItem ? futItem.score - curItem.score : 0;

  let trend: 'improving' | 'steady' | 'declining' = 'steady';
  let trendLabel = '→ Holding Steady';
  if (curIdx >= rawItems.length - 1) {
    trend = 'steady';
    trendLabel = '→ Last Chair';
  } else if (delta >= 0.4) {
    trend = 'improving';
    trendLabel =
      futItem.state === 'Corn'
        ? '↗ Softening to Corn'
        : futItem.state === 'Pow'
          ? '↗ Fresh Snow Building'
          : '↗ Improving';
  } else if (delta <= -0.4) {
    trend = 'declining';
    trendLabel =
      futItem.state === 'Slush' || futItem.state === 'Rain'
        ? '↘ Turning Slushy'
        : futItem.state === 'Wind'
          ? '↘ Wind Rising'
          : futItem.state === 'Corn'
            ? '↘ Softening Soon'
            : '↘ Tracking Out';
  }

  return { trend, trendLabel, phases, hourly: rawItems };
}

/**
 * Finds the peak riding hour (08:00–16:00) from the current resort's hourly forecast
 * tailored to the active rider persona (e.g., early corduroy for carvers/family, midday corn or afternoon bumps for mogul experts).
 */
export function findBestHourForProfile(
  snap: MountainConditionsSnapshot,
  profile: RiderProfile = 'frontside_carver',
): number {
  if (!snap.hourly || snap.hourly.length === 0) return 10.0;
  let bestHour = snap.hourly[0].hour;
  let bestScore = -Infinity;
  for (const pt of snap.hourly) {
    let sc = pt.rideScore;
    if (profile === 'frontside_carver' || profile === 'family_beginner') {
      // Morning corduroy & lower traffic bonus (08:00–11:00)
      sc += pt.hour <= 11 ? 0.55 : pt.hour >= 14 ? -0.45 : 0;
    } else if (profile === 'powder_freeride') {
      // Fresh snowfall & cold dry snow bonus
      sc += pt.snowfallCmHr * 0.45 + (pt.midTempC <= -2 ? 0.35 : -0.25);
    } else if (profile === 'mogul_expert') {
      // Midday-to-early-afternoon softening bumps sweet spot (11:00–14:00)
      sc += pt.hour >= 11 && pt.hour <= 14 ? 0.65 : 0;
    }
    if (sc > bestScore) {
      bestScore = sc;
      bestHour = pt.hour;
    }
  }
  return bestHour;
}

/**
 * Computes an exact simulated physics delta breakdown comparing two regional resorts
 * (Resort A minus Resort B) for the active rider persona and time of day.
 */
export function computeHeadToHeadComparison(
  a: RegionalResortRanking,
  b: RegionalResortRanking,
  riderProfile: RiderProfile = 'frontside_carver',
  units: UnitSystem = 'metric',
): HeadToHeadPhysicsDelta {
  const tA = a.simTelemetry;
  const tB = b.simTelemetry;
  const resolveMogul = (t?: SimulationTelemetry): number => {
    if (!t) return 0;
    return t.personaMogulReliefCm?.[riderProfile] ?? t.p90MogulReliefCm ?? t.peakMogulReliefCm;
  };
  const speedA = tA?.avgSpeedKmh ?? 32;
  const speedB = tB?.avgSpeedKmh ?? 32;
  const iceA = tA?.scrapedIcePct ?? 12;
  const iceB = tB?.scrapedIcePct ?? 12;
  const mogA = resolveMogul(tA);
  const mogB = resolveMogul(tB);
  const waitA = tA?.liftWaitAvgSec ?? 12;
  const waitB = tB?.liftWaitAvgSec ?? 12;
  const openLiftsA = tA?.openLiftsCount ?? (a.windHoldActive ? 1 : 2);
  const totalLiftsA = tA?.totalLiftsCount ?? 2;
  const openLiftsB = tB?.openLiftsCount ?? (b.windHoldActive ? 1 : 2);
  const totalLiftsB = tB?.totalLiftsCount ?? 2;

  const scoreDelta = Number((a.score - b.score).toFixed(1));
  const avgSpeedKmhDelta = Number((speedA - speedB).toFixed(1));
  const scrapedIcePctDelta = Math.round(iceA - iceB);
  const mogulCmDelta = Math.round(mogA - mogB);
  const liftWaitSecDelta = openLiftsA && openLiftsB ? Math.round(waitA - waitB) : null;

  const aLeads = scoreDelta >= 0;
  const win = aLeads ? a : b;
  const lose = aLeads ? b : a;
  const winShort = win.resort.name.replace(/ Mountain Resort| Resort| California| Mountain| Snow Resort| United/i, '');
  const loseShort = lose.resort.name.replace(/ Mountain Resort| Resort| California| Mountain| Snow Resort| United/i, '');
  const sgn = aLeads ? 1 : -1;
  const dSpd = avgSpeedKmhDelta * sgn;
  const dIce = scrapedIcePctDelta * sgn;
  const dMog = mogulCmDelta * sgn;
  const dWait = liftWaitSecDelta === null ? null : liftWaitSecDelta * sgn;

  const reasons: string[] = [];
  if (lose.windHoldActive && !win.windHoldActive) {
    reasons.push((aLeads ? openLiftsB : openLiftsA) === 0
      ? `all lifts closed at ${loseShort}`
      : `all lifts spinning while ${loseShort} has wind holds`);
  }
  if (dSpd >= 2.0) {
    const spdStr =
      units === 'imperial'
        ? `+${Math.round(dSpd * 0.621371)} mph`
        : `+${Math.round(dSpd)} km/h`;
    reasons.push(`${spdStr} faster glide`);
  }
  if (dIce <= -4) {
    reasons.push(`${Math.abs(dIce)}% less ice`);
  }
  if (riderProfile === 'mogul_expert' && dMog >= 4) {
    reasons.push(`+${formatDepth(dMog, units)} deeper bump lines`);
  } else if (riderProfile !== 'mogul_expert' && dMog <= -4) {
    reasons.push(`${formatDepth(Math.abs(dMog), units)} smoother runs`);
  }
  if (dWait !== null && dWait <= -4) {
    const absWait = Math.abs(dWait);
    reasons.push(absWait >= 45 ? `~${Math.max(1, Math.round(absWait / 60))} min shorter lift lines` : 'faster lift flow');
  }
  if (reasons.length === 0) {
    const freshDiff = win.freshCm - lose.freshCm;
    if (freshDiff >= 4) {
      reasons.push(`+${formatDepth(freshDiff, units)} fresher snowpack`);
    } else if (lose.windKmh - win.windKmh >= 8) {
      reasons.push(`${formatWind(lose.windKmh - win.windKmh, units)} calmer ridge wind`);
    } else {
      reasons.push(`stronger ${RIDER_PROFILE_LABELS[riderProfile].toLowerCase()} terrain match`);
    }
  }

  const absDelta = Math.abs(scoreDelta).toFixed(1);
  const verdictSummary =
    Math.abs(scoreDelta) < 0.05
      ? `${winShort} & ${loseShort} tie (${win.score.toFixed(1)}/10) — ${reasons.slice(0, 2).join(', ')}.`
      : `${winShort} beats ${loseShort} by +${absDelta} (${reasons.slice(0, 2).join(', ')}).`;

  return {
    resortA: a,
    resortB: b,
    winnerId: win.resort.id,
    scoreDelta,
    avgSpeedKmhDelta,
    scrapedIcePctDelta,
    mogulCmDelta,
    liftWaitSecDelta,
    openLiftsA,
    totalLiftsA,
    openLiftsB,
    totalLiftsB,
    verdictSummary,
  };
}

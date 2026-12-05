import type { DatedSolarTerms } from './datedSolarTerms.ts';
import { classifySurface } from './surfaceCalibration.ts';
import type {
  AspectBandCell,
  AspectElevationRose,
  CompassOctant,
  ElevationBandId,
  HourlyWeatherPoint,
  ResortProfile,
  SeasonId,
  VerticalMountainTelemetry,
} from './types.ts';

export type {
  AspectBandCell,
  AspectElevationRose,
  CompassOctant,
  ElevationBandId,
  VerticalMountainTelemetry,
};

export const COMPASS_OCTANTS: readonly CompassOctant[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export const ELEVATION_BANDS: readonly ElevationBandId[] = ['base', 'mid', 'top'] as const;
export const TOTAL_ROSE_WEDGES = 24 as const;
export const MIN_ASPECT_SLOPE_DEG = 3.0;
export const ROSE_EXCLUDED_BUCKET = 255;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const PISTE_THRESHOLD = 0.25;
const INVERSION_THRESHOLD_C = 0.5;
const APPARENT_HORIZON_DEG = -0.833;

const SEASON_DAY_OF_YEAR: Record<SeasonId, number> = {
  jan: 18,
  feb: 49,
  mar: 81,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Converts a local world-space slope normal `(nx, nz)` and the resort's downhill
 * compass bearing into true compass aspect in `[0, 360)` degrees clockwise from North.
 *
 * Matches `computeSolarPosition` in `MountainConditionsEngine.ts`, where a sun at
 * compass azimuth `az` has horizontal direction `(-sin(az - bearing), cos(az - bearing))`.
 */
export function compassAspectDeg(nx: number, nz: number, downhillCompassBearingDeg: number): number {
  const relAzDeg = Math.atan2(-nx, nz) * RAD_TO_DEG;
  return (((relAzDeg + downhillCompassBearingDeg) % 360) + 360) % 360;
}

export function octantIndexFromAspectDeg(aspectDeg: number): number {
  const norm = ((aspectDeg % 360) + 360) % 360;
  return Math.floor(((norm + 22.5) % 360) / 45) & 7;
}

export function octantFromAspectDeg(aspectDeg: number): CompassOctant {
  return COMPASS_OCTANTS[octantIndexFromAspectDeg(aspectDeg)];
}

export function elevationBandIndex(elevFrac: number): number {
  if (elevFrac < 1 / 3) return 0;
  if (elevFrac < 2 / 3) return 1;
  return 2;
}

export interface RoseBucketMap {
  cellRoseBucket: Uint8Array;
  bucketMeanElevM: Float32Array;
  bucketCellCount: Uint32Array;
}

/**
 * Precomputes each terrain cell's `(octantIdx * 3 + bandIdx)` rose bucket once per
 * static terrain LUT. Prioritizes on-piste cells when a bucket has piste coverage,
 * falling back to non-flat terrain cells (`slopeDeg > 3°`), and marks flat cells as 255.
 */
export function buildRoseBucketMap(
  cellNx: Float32Array,
  cellNz: Float32Array,
  cellSlopeDeg: Float32Array,
  cellElevFrac: Float32Array,
  cellElevM: Float32Array,
  cellPisteMask: Float32Array,
  downhillCompassBearingDeg: number,
  baseElevM: number,
  summitElevM: number,
): RoseBucketMap {
  const total = cellNx.length;
  const rawBucket = new Uint8Array(total);
  const pisteCount = new Uint32Array(TOTAL_ROSE_WEDGES);

  for (let i = 0; i < total; i++) {
    if (cellSlopeDeg[i] <= MIN_ASPECT_SLOPE_DEG) {
      rawBucket[i] = ROSE_EXCLUDED_BUCKET;
      continue;
    }
    const nx = cellNx[i];
    const nz = cellNz[i];
    if (nx * nx + nz * nz < 1e-6) {
      rawBucket[i] = ROSE_EXCLUDED_BUCKET;
      continue;
    }
    const aspect = compassAspectDeg(nx, nz, downhillCompassBearingDeg);
    const octIdx = octantIndexFromAspectDeg(aspect);
    const bandIdx = elevationBandIndex(cellElevFrac[i]);
    const bucket = octIdx * 3 + bandIdx;
    rawBucket[i] = bucket;
    if (cellPisteMask[i] > PISTE_THRESHOLD) {
      pisteCount[bucket]++;
    }
  }

  const cellRoseBucket = new Uint8Array(total);
  const bucketCellCount = new Uint32Array(TOTAL_ROSE_WEDGES);
  const elevSum = new Float64Array(TOTAL_ROSE_WEDGES);

  for (let i = 0; i < total; i++) {
    const b = rawBucket[i];
    if (b === ROSE_EXCLUDED_BUCKET) {
      cellRoseBucket[i] = ROSE_EXCLUDED_BUCKET;
      continue;
    }
    if (pisteCount[b] > 0 && cellPisteMask[i] <= PISTE_THRESHOLD) {
      cellRoseBucket[i] = ROSE_EXCLUDED_BUCKET;
      continue;
    }
    cellRoseBucket[i] = b;
    bucketCellCount[b]++;
    elevSum[b] += cellElevM[i];
  }

  const bucketMeanElevM = new Float32Array(TOTAL_ROSE_WEDGES);
  const spanM = summitElevM - baseElevM;
  for (let b = 0; b < TOTAL_ROSE_WEDGES; b++) {
    if (bucketCellCount[b] > 0) {
      bucketMeanElevM[b] = elevSum[b] / bucketCellCount[b];
    } else {
      const bandIdx = b % 3;
      bucketMeanElevM[b] = baseElevM + ((bandIdx + 0.5) / 3) * spanM;
    }
  }

  return { cellRoseBucket, bucketMeanElevM, bucketCellCount };
}

// Reusable scratch accumulators (single-threaded synchronous aggregation; <0.1ms per rose).
const scratchWet = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchPow = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchCrust = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchCord = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchMogul = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchIce = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchDepth = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchSun = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchTemp = new Float64Array(TOTAL_ROSE_WEDGES);
const scratchCount = new Uint32Array(TOTAL_ROSE_WEDGES);

function resetScratch(): void {
  scratchWet.fill(0);
  scratchPow.fill(0);
  scratchCrust.fill(0);
  scratchCord.fill(0);
  scratchMogul.fill(0);
  scratchIce.fill(0);
  scratchDepth.fill(0);
  scratchSun.fill(0);
  scratchTemp.fill(0);
  scratchCount.fill(0);
}

function finalizeRose(
  hour: number,
  baseElevM: number,
  midElevM: number,
  summitElevM: number,
  bucketMeanElevM: Float32Array,
): AspectElevationRose {
  const cells: AspectBandCell[] = new Array(TOTAL_ROSE_WEDGES);
  let modeledWedges = 0;

  for (let octIdx = 0; octIdx < COMPASS_OCTANTS.length; octIdx++) {
    const octant = COMPASS_OCTANTS[octIdx];
    for (let bandIdx = 0; bandIdx < ELEVATION_BANDS.length; bandIdx++) {
      const band = ELEVATION_BANDS[bandIdx];
      const b = octIdx * 3 + bandIdx;
      const count = scratchCount[b];
      if (count === 0) {
        cells[b] = {
          octant,
          band,
          cellCount: 0,
          coverage: 'none',
          surface: null,
          snowDepthCm: 0,
          sunExposure: 0,
          elevationM: Math.round(bucketMeanElevM[b]),
        };
        continue;
      }
      modeledWedges++;
      const inv = 1 / count;
      const wet = scratchWet[b] * inv;
      const pow = scratchPow[b] * inv;
      const crust = scratchCrust[b] * inv;
      const cord = scratchCord[b] * inv;
      const mogul = scratchMogul[b] * inv;
      const ice = scratchIce[b] * inv;
      const depth = scratchDepth[b] * inv;
      const sun = scratchSun[b] * inv;
      const temp = scratchTemp[b] * inv;
      cells[b] = {
        octant,
        band,
        cellCount: count,
        coverage: 'modeled',
        surface: classifySurface(temp, wet, pow, crust, ice, mogul, cord),
        snowDepthCm: Number(depth.toFixed(1)),
        sunExposure: Number(clamp(sun, 0, 1).toFixed(3)),
        elevationM: Math.round(bucketMeanElevM[b]),
      };
    }
  }

  return {
    hour,
    baseElevM,
    midElevM,
    summitElevM,
    cells,
    modeledWedges,
    totalWedges: TOTAL_ROSE_WEDGES,
  };
}

/**
 * Samples a 24-wedge aspect × elevation snow rose directly from the solver's
 * packed state at an hourly mark (e.g. 10:00 morning or 14:00 afternoon).
 */
export function sampleAspectRoseFromPackedState(
  hour: number,
  resort: Pick<ResortProfile, 'baseElevationM' | 'midElevationM' | 'summitElevationM'>,
  cellRoseBucket: Uint8Array,
  bucketMeanElevM: Float32Array,
  packedState: Float32Array,
  packedStatic: Float32Array,
  shadowLut: Uint8Array,
  shadowBase: number,
  beamScale: number,
  diffusePool: number,
  baseTempC: number,
  tempSpanC: number,
): AspectElevationRose {
  resetScratch();
  const total = cellRoseBucket.length;

  for (let i = 0; i < total; i++) {
    const b = cellRoseBucket[i];
    if (b === ROSE_EXCLUDED_BUCKET) continue;
    const so = i * 10;
    const ko = i * 8;
    const irrRaw = shadowLut[shadowBase + i] * beamScale + diffusePool * packedStatic[so + 5];
    const irr = irrRaw <= 0 ? 0 : irrRaw >= 1 ? 1 : irrRaw;

    scratchWet[b] += packedState[ko];
    scratchPow[b] += packedState[ko + 1];
    scratchCrust[b] += packedState[ko + 2];
    scratchCord[b] += packedState[ko + 3];
    scratchMogul[b] += Math.abs(packedState[ko + 4]);
    scratchIce[b] += packedState[ko + 5];
    scratchDepth[b] += packedState[ko + 6];
    scratchSun[b] += irr;
    scratchTemp[b] += baseTempC + packedStatic[so] * tempSpanC;
    scratchCount[b]++;
  }

  return finalizeRose(hour, resort.baseElevationM, resort.midElevationM, resort.summitElevationM, bucketMeanElevM);
}

/**
 * Samples a 24-wedge aspect × elevation snow rose from the engine's finalized
 * current-hour grids (including any custom grooming locks and difficulty caps).
 */
export function sampleAspectRoseFromGrids(
  hour: number,
  resort: Pick<ResortProfile, 'baseElevationM' | 'midElevationM' | 'summitElevationM'>,
  cellRoseBucket: Uint8Array,
  bucketMeanElevM: Float32Array,
  wetnessGrid: Float32Array,
  powderGrid: Float32Array,
  crustGrid: Float32Array,
  corduroyGrid: Float32Array,
  mogulGrid: Float32Array,
  iceGrid: Float32Array,
  depthGrid: Float32Array,
  sunGrid: Float32Array,
  airTemperatureGrid: Float32Array,
): AspectElevationRose {
  resetScratch();
  const total = cellRoseBucket.length;

  for (let i = 0; i < total; i++) {
    const b = cellRoseBucket[i];
    if (b === ROSE_EXCLUDED_BUCKET) continue;

    scratchWet[b] += wetnessGrid[i];
    scratchPow[b] += powderGrid[i];
    scratchCrust[b] += crustGrid[i];
    scratchCord[b] += corduroyGrid[i];
    scratchMogul[b] += Math.abs(mogulGrid[i]);
    scratchIce[b] += iceGrid[i];
    scratchDepth[b] += depthGrid[i];
    scratchSun[b] += sunGrid[i];
    scratchTemp[b] += airTemperatureGrid[i];
    scratchCount[b]++;
  }

  return finalizeRose(hour, resort.baseElevationM, resort.midElevationM, resort.summitElevationM, bucketMeanElevM);
}

export interface SolarDaylightWindow {
  sunriseHour: number | null;
  sunsetHour: number | null;
  solarPeakHour: number;
}

/**
 * Computes local sunrise, sunset, and solar noon (peak elevation) hours using
 * the exact same solar declination, longitude meridian, and equation-of-time
 * convention as `computeSolarPosition`. Returns `null` for sunrise/sunset under
 * polar night or midnight sun.
 */
export function computeSolarDaylight(
  latitudeDeg: number,
  season: SeasonId,
  longitudeDeg = -120,
  utcOffsetHours = -8,
  terms?: DatedSolarTerms,
): SolarDaylightWindow {
  const dayOfYear = SEASON_DAY_OF_YEAR[season];
  const declDeg = 23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81));
  const declRad = terms?.declinationRad ?? declDeg * DEG_TO_RAD;
  const latRad = latitudeDeg * DEG_TO_RAD;
  const standardMeridianDeg = (terms?.utcOffsetHours ?? utcOffsetHours) * 15;
  const rawSolarNoon = 12 + (standardMeridianDeg - longitudeDeg) / 15 - (terms?.equationOfTimeMinutes ?? 0) / 60;
  const solarPeakHour = Number((((rawSolarNoon % 24) + 24) % 24).toFixed(2));

  const denom = Math.cos(latRad) * Math.cos(declRad);
  if (Math.abs(denom) < 1e-8) {
    return { sunriseHour: null, sunsetHour: null, solarPeakHour };
  }
  const cosH0 = (Math.sin(APPARENT_HORIZON_DEG * DEG_TO_RAD) - Math.sin(latRad) * Math.sin(declRad)) / denom;
  if (cosH0 >= 1 || cosH0 <= -1) {
    return { sunriseHour: null, sunsetHour: null, solarPeakHour };
  }

  const halfDayHours = (Math.acos(cosH0) * RAD_TO_DEG) / 15;
  const sunriseHour = Number((((rawSolarNoon - halfDayHours) % 24 + 24) % 24).toFixed(2));
  const sunsetHour = Number((((rawSolarNoon + halfDayHours) % 24 + 24) % 24).toFixed(2));
  return { sunriseHour, sunsetHour, solarPeakHour };
}

/**
 * Builds vertical mountain telemetry directly from the solved daily hourly
 * profile, current-hour point, resort elevation band, and astronomical daylight.
 */
export function computeVerticalMountainTelemetry(
  resort: Pick<ResortProfile, 'baseElevationM' | 'midElevationM' | 'summitElevationM' | 'latitudeDeg' | 'longitudeDeg' | 'utcOffsetHours'>,
  hourly: readonly HourlyWeatherPoint[],
  currentPoint: HourlyWeatherPoint,
  windCompassLabel: string,
  season: SeasonId,
  solarTerms?: DatedSolarTerms,
): VerticalMountainTelemetry {
  const baseElevM = resort.baseElevationM;
  const midElevM = resort.midElevationM;
  const summitElevM = resort.summitElevationM;
  const freezingLevelM = currentPoint.freezingLevelM;
  const freezingLevelFrac01 = Number(
    clamp((freezingLevelM - baseElevM) / Math.max(1, summitElevM - baseElevM), 0, 1).toFixed(3),
  );

  let dayMinFreezeM = freezingLevelM;
  let dayMaxFreezeM = freezingLevelM;
  let inversionStartHour: number | null = null;
  let inversionHours = 0;

  for (const pt of hourly) {
    if (pt.freezingLevelM < dayMinFreezeM) dayMinFreezeM = pt.freezingLevelM;
    if (pt.freezingLevelM > dayMaxFreezeM) dayMaxFreezeM = pt.freezingLevelM;
    if (pt.summitTempC > pt.baseTempC + INVERSION_THRESHOLD_C) {
      inversionHours++;
      if (inversionStartHour === null) inversionStartHour = pt.hour;
    }
  }

  const inversionActive = currentPoint.summitTempC > currentPoint.baseTempC + INVERSION_THRESHOLD_C;
  const daylight = computeSolarDaylight(
    resort.latitudeDeg,
    season,
    resort.longitudeDeg ?? -120,
    resort.utcOffsetHours ?? -8,
    solarTerms,
  );

  return {
    baseElevM,
    midElevM,
    summitElevM,
    baseTempC: currentPoint.baseTempC,
    midTempC: currentPoint.midTempC,
    summitTempC: currentPoint.summitTempC,
    freezingLevelM,
    freezingLevelFrac01,
    dayMinFreezeM,
    dayMaxFreezeM,
    inversionActive,
    inversionStartHour,
    inversionHours,
    windSpeedKmh: currentPoint.summitWindKmh,
    windGustKmh: currentPoint.windGustKmh ?? currentPoint.summitWindKmh,
    windDirectionDeg: currentPoint.windDirectionDeg ?? 235,
    windCompassLabel,
    sunriseHour: daylight.sunriseHour,
    sunsetHour: daylight.sunsetHour,
    solarPeakHour: daylight.solarPeakHour,
  };
}

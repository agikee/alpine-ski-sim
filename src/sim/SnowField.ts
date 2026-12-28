import { classifySurface } from './surfaceCalibration.ts';
import { getBaseElevation, getSlopeAngleDeg, getSurfaceNormal, getTrailInfo } from './BowlTerrain.ts';
import type { EquipmentMode, PerceivedSurface, SnowConditionPreset, TerrainSurfaceProvider } from './types.ts';

export const SNOW_GRID_SIZE = 256;
export const SNOW_MIN_X = -150;
export const SNOW_MAX_X = 150;
export const SNOW_MIN_Z = -290;
export const SNOW_MAX_Z = 280;

export const SNOW_SPAN_X = SNOW_MAX_X - SNOW_MIN_X; // 300 m
export const SNOW_SPAN_Z = SNOW_MAX_Z - SNOW_MIN_Z; // 570 m

export const MOGUL_MIN_M = -0.45;
export const MOGUL_SPAN_M = 1.10; // [-0.45, +0.65]
export const MOGUL_RELIEF_M = 0.12;

export const TTC_GRID_SIZE = 128;

const BOARD_DEPOSIT_W = new Float32Array([0.16, 0.21, 0.26, 0.21, 0.16]);
const SKI_DEPOSIT_W = new Float32Array([0.16, 0.68, 0.16]);

export interface SnowSample {
  corduroy: number;      // 0..1 intact corduroy ribs
  mogulHeight: number;   // m in [-0.45, +0.65]
  ice: number;           // 0..1 exposed blue-grey ice
  carveGroove: number;   // -1..+1 lateral ski edge ridge
  slush: number;         // 0..1 wet melt/slush
  powder: number;        // 0..1 cold dry powder
  crust: number;         // 0..1 refrozen sun/wind crust
  breakableCrust: number; // 0..1 thin crust over soft subsurface (punch-through risk)
  localDepthCm: number;  // local terrain snowpack depth in cm
  mogulGradX: number;    // ∂mogul/∂x (dimensionless slope component)
  mogulGradZ: number;    // ∂mogul/∂z (dimensionless slope component)
  friction: number;      // effective kinetic snow friction
  hazardCost: number;    // 0..1 perceived risk score for beginner/carver steering
  surfaceLabel: PerceivedSurface;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

interface CachedSnowStaticLut {
  pisteWeights: Float32Array<ArrayBuffer>;
  cellElevNorm: Float32Array<ArrayBuffer>;
  cellMaxCrest: Float32Array<ArrayBuffer>;
  cellTrailIdx: Int16Array<ArrayBuffer>;
  skiMogulLut: Float32Array<ArrayBuffer>;
  boardWaveLut: Float32Array<ArrayBuffer>;
  cellNormX: Float32Array<ArrayBuffer>;
  cellNormZ: Float32Array<ArrayBuffer>;
  cellRidgeConvexity: Float32Array<ArrayBuffer>;
  activePisteIndices: Uint32Array<ArrayBuffer>;
  statsPisteIndices: Uint32Array<ArrayBuffer>;
}

const STATIC_SNOW_LUT_CACHE = new Map<string, CachedSnowStaticLut>();

export class SnowField {
  public readonly size = SNOW_GRID_SIZE;
  public readonly corduroy: Float32Array;
  public readonly mogul: Float32Array;
  public readonly ice: Float32Array;
  public readonly groove: Float32Array;
  /** Packed RGBA texture buffer synced incrementally for GPU Snow Shader */
  public readonly packedRgba: Uint8Array;
  public dirty = true;

  /** Precomputed boolean piste mask (1 inside groomable piste, 0 on rocky cliffs/island) */
  private readonly pisteWeights: Float32Array;
  private readonly cellElevNorm: Float32Array;
  private readonly cellMaxCrest: Float32Array;
  private readonly cellTrailIdx: Int16Array;
  private readonly skiMogulLut: Float32Array;
  private readonly boardWaveLut: Float32Array;
  private readonly cellNormX: Float32Array;
  private readonly cellNormZ: Float32Array;
  private readonly cellRidgeConvexity: Float32Array;
  private readonly cellWindDriftMult: Float32Array;
  private readonly cellWindScour: Float32Array;
  private readonly cellResidualMoisture: Float32Array;
  private activePisteIndices = new Uint32Array(0);
  private statsPisteIndices = new Uint32Array(0);
  private readonly lockedSmoothTrails = new Set<number>();
  private readonly trailPeakMogul = new Float32Array(16);
  private snowfallCursorIdx = 0;
  private creepCursorIdx = 0;

  // Optional live 128x128 weather grid links from MountainConditionsEngine
  private weatherSize = 0;
  private weatherWetness: Float32Array | null = null;
  private weatherPowder: Float32Array | null = null;
  private weatherCrust: Float32Array | null = null;
  private weatherAirTemperature: Float32Array | null = null;
  private weatherDepth: Float32Array | null = null;
  private weatherSun: Float32Array | null = null;

  /** 128x128 TTC Risk & Congestion Heatmap RGBA buffer */
  public readonly ttcGridSize = TTC_GRID_SIZE;
  private readonly ttcAccum: Float32Array;
  public readonly ttcRgba: Uint8Array;
  public ttcDirty = true;
  private ttcHasEnergy = false;
  // Half-open spans of marked pixels in each row. An end of zero means empty.
  private readonly ttcRowStart = new Uint8Array(TTC_GRID_SIZE);
  private readonly ttcRowEnd = new Uint8Array(TTC_GRID_SIZE);

  private terrain: TerrainSurfaceProvider = {
    id: 'bowl-default',
    localBaseY: 11.5,
    localSummitY: 162,
    worldBounds: { minX: -210, maxX: 210, minZ: -325, maxZ: 325 },
    snowBounds: { minX: SNOW_MIN_X, maxX: SNOW_MAX_X, minZ: SNOW_MIN_Z, maxZ: SNOW_MAX_Z },
    getElevation: getBaseElevation,
    getNormal: getSurfaceNormal,
    getSlopeDeg: getSlopeAngleDeg,
    getTrailInfo,
  };
  public minX = SNOW_MIN_X;
  public maxX = SNOW_MAX_X;
  public minZ = SNOW_MIN_Z;
  public maxZ = SNOW_MAX_Z;
  public spanX = SNOW_SPAN_X;
  public spanZ = SNOW_SPAN_Z;

  // Rolling global stats updated incrementally
  public scrapedIcePct = 0;
  public trackedOutPct = 0;
  public mogulIndex = 0;
  public peakMogulReliefM = 0;
  public p90MogulReliefM = 0;
  public maxDiurnalMogulPivotM = 0.65;
  public windScouredPct = 0;
  public leeLoadedPowderPct = 0;
  public strongestMogul: { x: number; z: number; heightM: number } | null = null;
  public slopesGroomed = false;
  public wearMultiplier = 1.0;
  private conditionPreset: SnowConditionPreset = 'corduroy';
  private readonly reliefHist = new Int32Array(64);
  private readonly trailReliefSum = new Float32Array(64);
  private readonly trailReliefCount = new Int32Array(64);
  private readonly trailRepMogul = new Float32Array(64);

  constructor(terrain?: TerrainSurfaceProvider) {
    const total = SNOW_GRID_SIZE * SNOW_GRID_SIZE;
    this.corduroy = new Float32Array(total);
    this.mogul = new Float32Array(total);
    this.ice = new Float32Array(total);
    this.groove = new Float32Array(total);
    this.packedRgba = new Uint8Array(total * 4);
    this.pisteWeights = new Float32Array(total);
    this.cellElevNorm = new Float32Array(total);
    this.cellMaxCrest = new Float32Array(total).fill(0.65);
    this.cellTrailIdx = new Int16Array(total).fill(-1);
    this.skiMogulLut = new Float32Array(total);
    this.boardWaveLut = new Float32Array(total);
    this.cellNormX = new Float32Array(total);
    this.cellNormZ = new Float32Array(total);
    this.cellRidgeConvexity = new Float32Array(total);
    this.cellWindDriftMult = new Float32Array(total).fill(1);
    this.cellWindScour = new Float32Array(total);
    this.cellResidualMoisture = new Float32Array(total);

    const ttcTotal = TTC_GRID_SIZE * TTC_GRID_SIZE;
    this.ttcAccum = new Float32Array(ttcTotal);
    this.ttcRgba = new Uint8Array(ttcTotal * 4);

    this.setTerrainProvider(terrain ?? this.terrain);
  }

  public setTerrainProvider(terrain: TerrainSurfaceProvider): void {
    this.terrain = terrain;
    this.minX = terrain.snowBounds.minX;
    this.maxX = terrain.snowBounds.maxX;
    this.minZ = terrain.snowBounds.minZ;
    this.maxZ = terrain.snowBounds.maxZ;
    this.spanX = Math.max(1e-3, this.maxX - this.minX);
    this.spanZ = Math.max(1e-3, this.maxZ - this.minZ);
    this.precomputePisteWeights();
    this.resetCondition(this.conditionPreset);
  }

  private precomputePisteWeights(): void {
    const cacheKey =
      this.terrain.id && this.terrain.id !== 'custom'
        ? `${this.terrain.id}:${this.minX}:${this.maxX}:${this.minZ}:${this.maxZ}`
        : '';
    if (cacheKey) {
      const hit = STATIC_SNOW_LUT_CACHE.get(cacheKey);
      if (hit) {
        this.pisteWeights.set(hit.pisteWeights);
        this.cellElevNorm.set(hit.cellElevNorm);
        this.cellMaxCrest.set(hit.cellMaxCrest);
        this.cellTrailIdx.set(hit.cellTrailIdx);
        this.skiMogulLut.set(hit.skiMogulLut);
        this.boardWaveLut.set(hit.boardWaveLut);
        this.cellNormX.set(hit.cellNormX);
        this.cellNormZ.set(hit.cellNormZ);
        this.cellRidgeConvexity.set(hit.cellRidgeConvexity);
        this.activePisteIndices = hit.activePisteIndices;
        this.statsPisteIndices = hit.statsPisteIndices;
        return;
      }
    }

    const n = SNOW_GRID_SIZE;
    const elevSpan = Math.max(1e-3, this.terrain.localSummitY - this.terrain.localBaseY);
    const cellDx = this.spanX / (n - 1);
    const cellDz = this.spanZ / (n - 1);
    const elevGrid = new Float32Array(n * n);
    const trailScratch = {
      outsidePisteDist: 0,
      pisteMask: 1,
      nearestCenterX: 0,
      corridorHalfWidth: 24,
      islandMask: 0,
      nearestTrailIdx: -1 as number | undefined,
    };
    const rawTrails = (this.terrain as { compiledTrails?: ReadonlyArray<{ spec: { difficulty: string } }> })
      .compiledTrails;
    const activeList: number[] = [];
    const statsList: number[] = [];
    for (let iz = 0; iz < n; iz++) {
      const z = this.minZ + ((iz + 0.5) / n) * this.spanZ;
      for (let ix = 0; ix < n; ix++) {
        const x = this.minX + ((ix + 0.5) / n) * this.spanX;
        const idx = iz * n + ix;
        if (this.terrain.getTrailInfoInto) {
          this.terrain.getTrailInfoInto(x, z, trailScratch);
        } else {
          const tv = this.terrain.getTrailInfo(x, z);
          trailScratch.pisteMask = tv.pisteMask;
          trailScratch.nearestTrailIdx = tv.nearestTrailIdx;
        }
        const slopeDeg = this.terrain.getSlopeDeg(x, z);
        const slopeGate = smoothstep(12, 22, slopeDeg);

        const tIdx = trailScratch.nearestTrailIdx ?? -1;
        let maxC = clamp(0.05 + smoothstep(8.0, 22.0, slopeDeg) * 0.60, 0.05, 0.65);
        if (rawTrails && tIdx >= 0 && tIdx < rawTrails.length) {
          const diff = rawTrails[tIdx].spec.difficulty;
          if (diff === 'easy') maxC = Math.min(maxC, 0.20);
          else if (diff === 'intermediate') maxC = Math.min(maxC, 0.40);
        }

        const elev = this.terrain.getElevation(x, z);
        elevGrid[idx] = elev;

        this.pisteWeights[idx] = trailScratch.pisteMask;
        if (trailScratch.pisteMask >= 0.08) activeList.push(idx);
        if (trailScratch.pisteMask >= 0.22) statsList.push(idx);
        this.cellElevNorm[idx] = clamp((elev - this.terrain.localBaseY) / elevSpan, 0, 1);
        this.cellMaxCrest[idx] = maxC;
        this.cellTrailIdx[idx] = tIdx;

        // Nyquist-safe domain-warped organic fall-line ski moguls (always >= 5 texels/wavelength to avoid checkerboard moiré)
        const cellStep = Math.max(this.spanX, this.spanZ) / (SNOW_GRID_SIZE - 1);
        const kBase = Math.min(0.46, 1.24 / Math.max(1.8, cellStep));
        const warpX =
          x +
          (3.4 / Math.max(0.25, kBase)) * 0.42 * Math.sin(z * kBase * 0.24 + x * kBase * 0.17) +
          (1.8 / Math.max(0.25, kBase)) * 0.35 * Math.cos(z * kBase * 0.43 - x * kBase * 0.31);
        const warpZ =
          z +
          (3.1 / Math.max(0.25, kBase)) * 0.42 * Math.cos(x * kBase * 0.26 - z * kBase * 0.19) +
          (1.6 / Math.max(0.25, kBase)) * 0.35 * Math.sin(x * kBase * 0.41 + z * kBase * 0.29);
        const waveA = Math.sin(warpX * kBase + warpZ * kBase * 0.26) * Math.cos(warpZ * kBase * 0.88 - warpX * kBase * 0.22);
        // Second rotated non-orthogonal wave breaks Cartesian grid alignment into natural staggered zipper-lines
        const uRot = warpX * 0.53 + warpZ * 0.85;
        const vRot = -warpX * 0.85 + warpZ * 0.53;
        const waveB = Math.sin(uRot * kBase * 0.78 + 1.3) * Math.cos(vRot * kBase * 0.72 - 0.7);
        const skiWave = clamp(waveA * 0.76 + waveB * 0.46, -1, 1);
        const skiShaped =
          skiWave >= 0 ? Math.pow(skiWave, 0.85) : -Math.pow(-skiWave, 0.90) * 0.65;
        const clusterMod = 0.74 + 0.26 * Math.sin(x * kBase * 0.22 - z * kBase * 0.16);
        this.skiMogulLut[idx] = slopeGate * clusterMod * skiShaped;

        // Wider organic transverse snowboard wave berms with lower relief
        const boardWave =
          Math.sin(warpZ * kBase * 0.68 + Math.sin(warpX * kBase * 0.34) * 1.25) *
          (0.65 + 0.35 * Math.cos(warpX * kBase * 0.52));
        this.boardWaveLut[idx] = slopeGate * boardWave * 0.60;
      }
    }
    // Derive terrain normal & Laplacian ridge convexity cleanly from elevGrid (zero extra lookups)
    const rStep = 2;
    for (let iz = 0; iz < n; iz++) {
      const izL = Math.max(0, iz - rStep);
      const izU = Math.min(n - 1, iz + rStep);
      const spanZ = Math.max(cellDz, (izU - izL) * cellDz);
      for (let ix = 0; ix < n; ix++) {
        const ixL = Math.max(0, ix - rStep);
        const ixR = Math.min(n - 1, ix + rStep);
        const spanX = Math.max(cellDx, (ixR - ixL) * cellDx);
        const idx = iz * n + ix;
        const eL = elevGrid[iz * n + ixL];
        const eR = elevGrid[iz * n + ixR];
        const eD = elevGrid[izL * n + ix];
        const eU = elevGrid[izU * n + ix];
        const nx = (eL - eR) / spanX;
        const nz = (eD - eU) / spanZ;
        const inv = 1 / Math.hypot(nx, 1, nz);
        this.cellNormX[idx] = nx * inv;
        this.cellNormZ[idx] = nz * inv;
        this.cellRidgeConvexity[idx] = clamp((elevGrid[idx] - 0.25 * (eL + eR + eD + eU)) / 0.85, -1, 1);
      }
    }
    this.activePisteIndices = Uint32Array.from(activeList);
    this.statsPisteIndices = Uint32Array.from(statsList);
    if (cacheKey) {
      STATIC_SNOW_LUT_CACHE.set(cacheKey, {
        pisteWeights: this.pisteWeights.slice(),
        cellElevNorm: this.cellElevNorm.slice(),
        cellMaxCrest: this.cellMaxCrest.slice(),
        cellTrailIdx: this.cellTrailIdx.slice(),
        skiMogulLut: this.skiMogulLut.slice(),
        boardWaveLut: this.boardWaveLut.slice(),
        cellNormX: this.cellNormX.slice(),
        cellNormZ: this.cellNormZ.slice(),
        cellRidgeConvexity: this.cellRidgeConvexity.slice(),
        activePisteIndices: this.activePisteIndices,
        statsPisteIndices: this.statsPisteIndices,
      });
    }
  }

  /** Fast bilinear upsample from 128x128 weather snowpack snapshot onto 256x256 SnowField (< 1 ms). */
  public applyWeatherSnapshot(
    cord128: Float32Array,
    mogul128: Float32Array,
    ice128: Float32Array,
    wetness128: Float32Array,
    powder128: Float32Array,
    crust128: Float32Array,
    wSize: number,
    depth128?: Float32Array,
    equipmentMode: EquipmentMode = 'both',
    sun128?: Float32Array,
    preserveLiveWear = false,
    airTemperature?: Float32Array,
  ): void {
    this.weatherSize = wSize;
    this.weatherWetness = wetness128;
    this.weatherPowder = powder128;
    this.weatherCrust = crust128;
    this.weatherDepth = depth128 ?? null;
    this.weatherSun = sun128 ?? null;
    this.weatherAirTemperature = airTemperature ?? null;
    if (!preserveLiveWear) this.cellResidualMoisture.fill(0);

    const n = SNOW_GRID_SIZE;
    const scale = (wSize - 1) / (n - 1);
    const wSki = equipmentMode === 'ski_only' ? 1.0 : equipmentMode === 'snowboard_only' ? 0.0 : 0.72;
    const wBoard = 1.0 - wSki;
    const bumpGain = 1 / Math.hypot(wSki, wBoard * 0.78);
    const skiLut = this.skiMogulLut;
    const boardLut = this.boardWaveLut;
    const pisteW = this.pisteWeights;
    const rgba = this.packedRgba;
    const invMogSpan = 1 / MOGUL_SPAN_M;

    for (let iz = 0; iz < n; iz++) {
      const fz = iz * scale;
      const iz0 = fz | 0;
      const iz1 = iz0 + 1 < wSize ? iz0 + 1 : iz0;
      const tz = fz - iz0;
      const row0 = iz0 * wSize;
      const row1 = iz1 * wSize;
      const dstRow = iz * n;

      for (let ix = 0; ix < n; ix++) {
        const idx = dstRow + ix;
        if (pisteW[idx] < 0.05) {
          this.corduroy[idx] = 0;
          this.mogul[idx] = 0;
          this.ice[idx] = 0;
          this.groove[idx] = 0;
          const o = idx << 2;
          rgba[o] = 0;
          rgba[o + 1] = ((0 - MOGUL_MIN_M) * invMogSpan * 255 + 0.5) | 0;
          rgba[o + 2] = 0;
          rgba[o + 3] = 128;
          continue;
        }

        const fx = ix * scale;
        const ix0 = fx | 0;
        const ix1 = ix0 + 1 < wSize ? ix0 + 1 : ix0;
        const tx = fx - ix0;

        const i00 = row0 + ix0;
        const i10 = row0 + ix1;
        const i01 = row1 + ix0;
        const i11 = row1 + ix1;

        const cA = cord128[i00] + (cord128[i10] - cord128[i00]) * tx;
        const cB = cord128[i01] + (cord128[i11] - cord128[i01]) * tx;
        let cVal = clamp(cA + (cB - cA) * tz, 0, 1);

        const mA = mogul128[i00] + (mogul128[i10] - mogul128[i00]) * tx;
        const mB = mogul128[i01] + (mogul128[i11] - mogul128[i01]) * tx;
        const mAmp = Math.max(0, mA + (mB - mA) * tz);
        const bump = (skiLut[idx] * wSki + boardLut[idx] * wBoard) * bumpGain;
        const maxCellC = this.cellMaxCrest[idx];
        let mVal = clamp(mAmp * bump, Math.max(MOGUL_MIN_M, -maxCellC * 0.65), maxCellC);

        const iA = ice128[i00] + (ice128[i10] - ice128[i00]) * tx;
        const iB = ice128[i01] + (ice128[i11] - ice128[i01]) * tx;
        let iVal = clamp(iA + (iB - iA) * tz, 0, 0.98);
        let grooveVal = (1 - cVal) * bump * 0.28;

        const isLockedSmooth = (this.slopesGroomed || this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) && pisteW[idx] >= 0.08;
        if (isLockedSmooth) {
          cVal = 0.98;
          mVal = 0.0;
          iVal = 0.0;
          grooveVal = 0.0;
        } else if (preserveLiveWear) {
          cVal = Math.min(this.corduroy[idx], cVal);
          iVal = Math.max(this.ice[idx], iVal);
          if (Math.abs(this.mogul[idx]) > Math.abs(mVal)) {
            mVal = this.mogul[idx];
          }
          if (Math.abs(this.groove[idx]) > Math.abs(grooveVal)) {
            grooveVal = this.groove[idx];
          }
        }

        this.corduroy[idx] = cVal;
        this.mogul[idx] = mVal;
        this.ice[idx] = iVal;
        this.groove[idx] = grooveVal;

        const o = idx << 2;
        rgba[o] = (cVal * 255 + 0.5) | 0;
        rgba[o + 1] = (clamp((mVal - MOGUL_MIN_M) * invMogSpan, 0, 1) * 255 + 0.5) | 0;
        rgba[o + 2] = (iVal * 255 + 0.5) | 0;
        rgba[o + 3] = (clamp((this.groove[idx] + 1) * 0.5, 0, 1) * 255 + 0.5) | 0;
      }
    }

    this.dirty = true;
    this.recomputeStats();
  }

  private packCell(idx: number): void {
    const o = idx << 2;
    this.packedRgba[o] = (clamp(this.corduroy[idx], 0, 1) * 255 + 0.5) | 0;
    this.packedRgba[o + 1] = (clamp((this.mogul[idx] - MOGUL_MIN_M) / MOGUL_SPAN_M, 0, 1) * 255 + 0.5) | 0;
    this.packedRgba[o + 2] = (clamp(this.ice[idx], 0, 1) * 255 + 0.5) | 0;
    this.packedRgba[o + 3] = (clamp((this.groove[idx] + 1) * 0.5, 0, 1) * 255 + 0.5) | 0;
  }

  public resetCondition(preset: SnowConditionPreset): void {
    this.conditionPreset = preset;
    const n = SNOW_GRID_SIZE;
    for (let iz = 0; iz < n; iz++) {
      const z = this.minZ + ((iz + 0.5) / n) * this.spanZ;
      const steepFactor = Math.exp(-((z - 25) * (z - 25)) / (46 * 46));
      for (let ix = 0; ix < n; ix++) {
        const idx = iz * n + ix;
        const w = this.pisteWeights[idx];
        const x = this.minX + ((ix + 0.5) / n) * this.spanX;
        const centerFactor = Math.exp(-(x * x) / (24 * 24));

        if (preset === 'corduroy') {
          this.corduroy[idx] = w > 0.15 ? 0.96 : 0.0;
          this.mogul[idx] = 0.0;
          this.ice[idx] = 0.0;
          this.groove[idx] = 0.0;
        } else if (preset === 'fresh_powder') {
          const drift = 0.03 * Math.sin(x * 0.14 + z * 0.09);
          this.corduroy[idx] = 0.08 * w;
          this.mogul[idx] = w * (0.06 + drift);
          this.ice[idx] = 0.0;
          this.groove[idx] = 0.0;
        } else {
          // 'afternoon_ice': central steep pitch has organic Nyquist-safe moguls + scraped glare ice corridors
          const wear = w * steepFactor * (0.35 + 0.65 * centerFactor);
          const mogulWave = this.skiMogulLut[idx] * 0.36;
          this.corduroy[idx] = clamp(w * (0.35 - wear * 0.35), 0, 1);
          this.mogul[idx] = clamp(wear * mogulWave, MOGUL_MIN_M, 0.58);
          this.ice[idx] = clamp(wear * (0.58 - 0.35 * Math.max(0, mogulWave)), 0, 0.92);
          this.groove[idx] = clamp(wear * 0.35 * Math.sin(x * 0.42 + z * 0.18), -1, 1);
        }
        this.packCell(idx);
      }
    }
    this.ttcAccum.fill(0);
    this.ttcRgba.fill(0);
    this.ttcHasEnergy = false;
    this.ttcRowEnd.fill(0);
    this.cellResidualMoisture.fill(0);
    this.dirty = true;
    this.p90MogulReliefM = 0;
    this.trailRepMogul.fill(0);
    this.ttcDirty = true;
    this.recomputeStats();
  }

  /** Return true peak physical mogul relief (m) recorded across a specific sector run. */
  public getTrailPeakMogulM(trailIdx: number): number {
    return trailIdx >= 0 && trailIdx < this.trailPeakMogul.length ? this.trailPeakMogul[trailIdx] : 0;
  }

  /** Return representative (outlier-filtered) mogul relief (m) across a specific sector run. */
  public getTrailRepresentativeMogulM(trailIdx: number): number {
    return trailIdx >= 0 && trailIdx < this.trailRepMogul.length ? this.trailRepMogul[trailIdx] : 0;
  }

  /** Lock smooth grooming state for either the full mountain or selected per-run overrides. */
  public setGroomingLocks(allLocked: boolean, lockedTrailIds: Iterable<number> = []): void {
    this.slopesGroomed = allLocked;
    this.lockedSmoothTrails.clear();
    for (const id of lockedTrailIds) {
      this.lockedSmoothTrails.add(id);
    }
  }

  /**
   * Instantly grooms every cell belonging to a single named run (`trailIdx`) into fresh corduroy.
   */
  public groomTrail(trailIdx: number): void {
    const active = this.activePisteIndices;
    for (let k = 0; k < active.length; k++) {
      const idx = active[k];
      if (this.cellTrailIdx[idx] !== trailIdx) continue;
      this.corduroy[idx] = 0.98;
      this.mogul[idx] = 0.0;
      this.ice[idx] = 0.0;
      this.groove[idx] = 0.0;
      this.packCell(idx);
    }
    this.dirty = true;
    this.recomputeStats();
  }

  /**
   * Instantly grooms every piste cell across all trails to smooth corduroy with zero moguls or glare ice.
   */
  public groomAllSlopes(): void {
    const active = this.activePisteIndices;
    for (let k = 0; k < active.length; k++) {
      const idx = active[k];
      this.corduroy[idx] = 0.98;
      this.mogul[idx] = 0.0;
      this.ice[idx] = 0.0;
      this.groove[idx] = 0.0;
      this.cellResidualMoisture[idx] = 0;
      this.packCell(idx);
    }
    this.p90MogulReliefM = 0;
    this.trailRepMogul.fill(0);
    this.dirty = true;
    this.recomputeStats();
  }

  /**
   * Couples compass wind vector, ridge convexity, and elevation into windward scouring
   * vs. leeward cross-loaded powder drifting (+20% to +42% deeper drifted bowls).
   */
  public applyWindTransport(
    windDirectionDeg: number,
    summitWindKmh: number,
    downhillBearingDeg: number,
    midTempC: number,
  ): void {
    const windStrength = clamp((summitWindKmh - 26) / 52, 0, 1);
    if (windStrength <= 0.001) {
      this.cellWindDriftMult.fill(1);
      this.cellWindScour.fill(0);
      return;
    }

    const relRad = ((windDirectionDeg - downhillBearingDeg) * Math.PI) / 180;
    const windFromX = -Math.sin(relRad);
    const windFromZ = Math.cos(relRad);
    const leeTempScale = midTempC < 1.5 ? 1.0 : 0.3;
    const total = SNOW_GRID_SIZE * SNOW_GRID_SIZE;
    let packDirty = false;

    for (let idx = 0; idx < total; idx++) {
      const windwardDot = this.cellNormX[idx] * windFromX + this.cellNormZ[idx] * windFromZ;
      const elevBoost = 0.35 + 0.65 * this.cellElevNorm[idx];
      const conv = this.cellRidgeConvexity[idx];
      const scour = windStrength * elevBoost * clamp(windwardDot * 0.65 + Math.max(0, conv) * 0.95, 0, 1.2);
      const lee =
        windStrength *
        leeTempScale *
        elevBoost *
        clamp(-windwardDot * 0.70 + Math.max(0, -conv) * 0.90, 0, 1.2);

      if (scour >= lee && scour > 0.04) {
        this.cellWindDriftMult[idx] = clamp(1 - scour * 0.38, 0.55, 1.0);
        this.cellWindScour[idx] = scour;
        if (this.pisteWeights[idx] >= 0.08 && !this.slopesGroomed && !this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) {
          const scourIceFloor = clamp(scour * 0.28, 0, 0.58);
          if (this.ice[idx] < scourIceFloor) {
            this.ice[idx] = scourIceFloor;
            this.packCell(idx);
            packDirty = true;
          }
        }
      } else if (lee > 0.04) {
        this.cellWindDriftMult[idx] = 1 + clamp(lee * 0.38, 0, 0.42);
        this.cellWindScour[idx] = 0;
        if (this.pisteWeights[idx] >= 0.08 && !this.slopesGroomed && !this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) {
          const softIce = Math.max(0, this.ice[idx] * (1 - 0.22 * clamp(lee, 0, 1)));
          if (softIce < this.ice[idx] - 0.005) {
            this.ice[idx] = softIce;
            this.packCell(idx);
            packDirty = true;
          }
        }
      } else {
        this.cellWindDriftMult[idx] = 1;
        this.cellWindScour[idx] = 0;
      }
    }
    if (packDirty) {
      this.dirty = true;
    }
  }

  /**
   * Advances cumulative diurnal piste wear for dtHours: melt/rain -> refreeze boiler-plate ice,
   * fresh snowfall burial, and sun-aspect differential mogul growth while respecting trail caps.
   */
  public evolveDiurnalStep(
    dtHours: number,
    opts: {
      baseTempC: number;
      summitTempC: number;
      snowfallCmHr: number;
      rainMmHr: number;
      cloudCover: number;
      crowdFactor: number;
      equipmentMode: EquipmentMode;
    },
  ): void {
    if (dtHours <= 1e-4) return;
    const active = this.activePisteIndices;
    const n = SNOW_GRID_SIZE;
    const ws = this.weatherSize;
    const wScale = ws > 0 ? (ws - 1) / (n - 1) : 0;
    const sunGrid = this.weatherSun;
    const equipW = opts.equipmentMode === 'snowboard_only' ? 0.0 : opts.equipmentMode === 'ski_only' ? 1.0 : 0.72;
    const cordEquipMult = opts.equipmentMode === 'snowboard_only' ? 1.2 : opts.equipmentMode === 'ski_only' ? 0.92 : 1.0;

    for (let k = 0; k < active.length; k++) {
      const idx = active[k];
      if (this.slopesGroomed || this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) continue;

      const iz = idx >> 8;
      const ix = idx & (n - 1);
      const tCell = opts.baseTempC + (opts.summitTempC - opts.baseTempC) * this.cellElevNorm[idx];
      let sunVal = 0.35 * (1 - opts.cloudCover * 0.75);
      if (sunGrid && ws > 0) {
        const wIdx = Math.round(iz * wScale) * ws + Math.round(ix * wScale);
        sunVal = sunGrid[wIdx];
      }

      // 1. Rain & sunny afternoon melt accumulate pore moisture, freezing into boiler-plate when < -0.4 C
      const rainInput = opts.rainMmHr + (tCell > 0.8 ? opts.snowfallCmHr * 0.35 : 0);
      const meltInput =
        Math.max(0, tCell - 0.5) * (0.045 + 0.065 * sunVal) * dtHours + rainInput * 0.065 * dtHours;
      if (meltInput > 0) {
        this.cellResidualMoisture[idx] = clamp(this.cellResidualMoisture[idx] + meltInput, 0, 1);
      }
      if (tCell < -0.4 && this.cellResidualMoisture[idx] > 0.06) {
        const freezeAmt = Math.min(this.cellResidualMoisture[idx], clamp((-0.4 - tCell) * 0.16 * dtHours, 0, 0.55));
        this.cellResidualMoisture[idx] -= freezeAmt;
        this.ice[idx] = clamp(this.ice[idx] + freezeAmt * 0.65, 0, 0.95);
        this.groove[idx] = clamp(
          this.groove[idx] + (this.skiMogulLut[idx] >= 0 ? 1 : -1) * freezeAmt * 0.24,
          -1,
          1,
        );
      }

      // 2. Fresh cold snowfall buries glare ice and softens mogul lips
      if (opts.snowfallCmHr > 0.3 && tCell < 0.8) {
        const iceBurial = Math.exp(-opts.snowfallCmHr * dtHours * 0.16);
        this.ice[idx] *= iceBurial;
        this.mogul[idx] *= 1 - Math.min(0.22, opts.snowfallCmHr * dtHours * 0.035);
        this.corduroy[idx] = Math.max(0, this.corduroy[idx] - opts.snowfallCmHr * dtHours * 0.08);
      }

      // 3. Sun-aspect differential mogul growth & skier/boarder corduroy breakdown
      const sunAspectMult =
        tCell > -2.5 && sunVal > 0.42 ? 1.38 : sunVal < 0.28 && tCell < -1.0 ? 0.76 : 1.0;
      const trafficWear = clamp(opts.crowdFactor * dtHours * 0.16 * Math.max(0.25, this.wearMultiplier), 0, 0.55);
      this.corduroy[idx] = Math.max(0, this.corduroy[idx] - trafficWear * 0.72 * cordEquipMult);
      const cellCap = this.cellMaxCrest[idx];
      const bumpShape = this.skiMogulLut[idx] * equipW + this.boardWaveLut[idx] * (1 - equipW);
      const diffScale = cellCap < 0.25 ? 0.42 : 1.0;
      const bumpDelta = trafficWear * 0.145 * sunAspectMult * diffScale * bumpShape;
      this.mogul[idx] = clamp(this.mogul[idx] + bumpDelta, Math.max(MOGUL_MIN_M, -cellCap * 0.65), cellCap);
      this.packCell(idx);
    }
    this.dirty = true;
  }

  /** Inspect instantaneous wind drift multiplier, wind scour, and ridge convexity at world (x, z). */
  public sampleWindTransportAt(x: number, z: number): { driftMult: number; scour: number; convexity: number } {
    const { fx, fz } = this.worldToGrid(x, z);
    const ix = clamp(Math.round(fx), 0, SNOW_GRID_SIZE - 1);
    const iz = clamp(Math.round(fz), 0, SNOW_GRID_SIZE - 1);
    const idx = iz * SNOW_GRID_SIZE + ix;
    return {
      driftMult: this.cellWindDriftMult[idx],
      scour: this.cellWindScour[idx],
      convexity: this.cellRidgeConvexity[idx],
    };
  }

  public getConditionPreset(): SnowConditionPreset {
    return this.conditionPreset;
  }

  public worldToGrid(x: number, z: number): { fx: number; fz: number } {
    const fx = ((x - this.minX) / this.spanX) * (SNOW_GRID_SIZE - 1);
    const fz = ((z - this.minZ) / this.spanZ) * (SNOW_GRID_SIZE - 1);
    return {
      fx: clamp(fx, 0, SNOW_GRID_SIZE - 1),
      fz: clamp(fz, 0, SNOW_GRID_SIZE - 1),
    };
  }

  /** Zero-allocation fast lookup of local mogul bump height (meters) for rendering. */
  public sampleMogulHeightFast(x: number, z: number): number {
    const fx = clamp(((x - this.minX) / this.spanX) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const fz = clamp(((z - this.minZ) / this.spanZ) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const ix0 = fx | 0;
    const iz0 = fz | 0;
    const ix1 = ix0 + 1 < SNOW_GRID_SIZE ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < SNOW_GRID_SIZE ? iz0 + 1 : iz0;
    const tx = fx - ix0;
    const tz = fz - iz0;
    const i00 = iz0 * SNOW_GRID_SIZE + ix0;
    const i01 = iz1 * SNOW_GRID_SIZE + ix0;
    const m0 = this.mogul[i00] + (this.mogul[iz0 * SNOW_GRID_SIZE + ix1] - this.mogul[i00]) * tx;
    const m1 = this.mogul[i01] + (this.mogul[iz1 * SNOW_GRID_SIZE + ix1] - this.mogul[i01]) * tx;
    return m0 + (m1 - m0) * tz;
  }

  /** Zero-allocation full bilinear snow sample writer for hot simulation & audio paths. */
  public sampleSnowInto(x: number, z: number, out: SnowSample): SnowSample {
    const fx = clamp(((x - this.minX) / this.spanX) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const fz = clamp(((z - this.minZ) / this.spanZ) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const ix0 = fx | 0;
    const iz0 = fz | 0;
    const ix1 = ix0 + 1 < SNOW_GRID_SIZE ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < SNOW_GRID_SIZE ? iz0 + 1 : iz0;
    const tx = fx - ix0;
    const tz = fz - iz0;

    const i00 = iz0 * SNOW_GRID_SIZE + ix0;
    const i10 = iz0 * SNOW_GRID_SIZE + ix1;
    const i01 = iz1 * SNOW_GRID_SIZE + ix0;
    const i11 = iz1 * SNOW_GRID_SIZE + ix1;

    const c0 = this.corduroy[i00] + (this.corduroy[i10] - this.corduroy[i00]) * tx;
    const c1 = this.corduroy[i01] + (this.corduroy[i11] - this.corduroy[i01]) * tx;
    const corduroy = c0 + (c1 - c0) * tz;

    const m00 = this.mogul[i00];
    const m10 = this.mogul[i10];
    const m01 = this.mogul[i01];
    const m11 = this.mogul[i11];
    const m0 = m00 + (m10 - m00) * tx;
    const m1 = m01 + (m11 - m01) * tx;
    const mogulHeight = m0 + (m1 - m0) * tz;
    const cellDx = this.spanX / (SNOW_GRID_SIZE - 1);
    const cellDz = this.spanZ / (SNOW_GRID_SIZE - 1);
    const mogulGradX = ((m10 - m00) * (1 - tz) + (m11 - m01) * tz) / cellDx;
    const mogulGradZ = ((m01 - m00) * (1 - tx) + (m11 - m10) * tx) / cellDz;

    const ic0 = this.ice[i00] + (this.ice[i10] - this.ice[i00]) * tx;
    const ic1 = this.ice[i01] + (this.ice[i11] - this.ice[i01]) * tx;
    const ice = ic0 + (ic1 - ic0) * tz;

    const g0 = this.groove[i00] + (this.groove[i10] - this.groove[i00]) * tx;
    const g1 = this.groove[i01] + (this.groove[i11] - this.groove[i01]) * tx;
    const carveGroove = g0 + (g1 - g0) * tz;

    let wetness = 0;
    let powder = 0;
    let crust = 0;
    let localDepthCm = 120;
    let airTempC: number | undefined;
    const ws = this.weatherSize;
    if (ws > 0 && this.weatherWetness && this.weatherPowder && this.weatherCrust) {
      const wScale = (ws - 1) / (SNOW_GRID_SIZE - 1);
      const wfx = fx * wScale;
      const wfz = fz * wScale;
      const wix0 = wfx | 0;
      const wiz0 = wfz | 0;
      const wix1 = wix0 + 1 < ws ? wix0 + 1 : wix0;
      const wiz1 = wiz0 + 1 < ws ? wiz0 + 1 : wiz0;
      const wtx = wfx - wix0;
      const wtz = wfz - wiz0;
      const wi00 = wiz0 * ws + wix0;
      const wi10 = wiz0 * ws + wix1;
      const wi01 = wiz1 * ws + wix0;
      const wi11 = wiz1 * ws + wix1;

      const w0 = this.weatherWetness[wi00] + (this.weatherWetness[wi10] - this.weatherWetness[wi00]) * wtx;
      const w1 = this.weatherWetness[wi01] + (this.weatherWetness[wi11] - this.weatherWetness[wi01]) * wtx;
      wetness = w0 + (w1 - w0) * wtz;

      const p0 = this.weatherPowder[wi00] + (this.weatherPowder[wi10] - this.weatherPowder[wi00]) * wtx;
      const p1 = this.weatherPowder[wi01] + (this.weatherPowder[wi11] - this.weatherPowder[wi01]) * wtx;
      powder = p0 + (p1 - p0) * wtz;

      const cr0 = this.weatherCrust[wi00] + (this.weatherCrust[wi10] - this.weatherCrust[wi00]) * wtx;
      const cr1 = this.weatherCrust[wi01] + (this.weatherCrust[wi11] - this.weatherCrust[wi01]) * wtx;
      crust = cr0 + (cr1 - cr0) * wtz;

      if (this.weatherAirTemperature) {
        const grid = this.weatherAirTemperature;
        const t0 = grid[wi00] + (grid[wi10] - grid[wi00]) * wtx;
        const t1 = grid[wi01] + (grid[wi11] - grid[wi01]) * wtx;
        airTempC = t0 + (t1 - t0) * wtz;
      }

      if (this.weatherDepth) {
        const d0 = this.weatherDepth[wi00] + (this.weatherDepth[wi10] - this.weatherDepth[wi00]) * wtx;
        const d1 = this.weatherDepth[wi01] + (this.weatherDepth[wi11] - this.weatherDepth[wi01]) * wtx;
        localDepthCm = d0 + (d1 - d0) * wtz;
      }
    }

    const dw0 = this.cellWindDriftMult[i00] + (this.cellWindDriftMult[i10] - this.cellWindDriftMult[i00]) * tx;
    const dw1 = this.cellWindDriftMult[i01] + (this.cellWindDriftMult[i11] - this.cellWindDriftMult[i01]) * tx;
    const driftMult = dw0 + (dw1 - dw0) * tz;
    const ws0 = this.cellWindScour[i00] + (this.cellWindScour[i10] - this.cellWindScour[i00]) * tx;
    const ws1 = this.cellWindScour[i01] + (this.cellWindScour[i11] - this.cellWindScour[i01]) * tx;
    const scourVal = ws0 + (ws1 - ws0) * tz;
    localDepthCm *= driftMult;
    powder = clamp(powder + Math.max(0, driftMult - 1) * 0.75 - scourVal * 0.45, 0, 1);
    crust = clamp(crust + scourVal * 0.35, 0, 1);

    const slush = clamp((wetness - 0.30) * 1.5, 0, 1);
    const supportable = smoothstep(0.72, 0.92, crust) * (1 - wetness);
    const subSoft = clamp(powder * 1.15 + wetness * 1.25 + (1 - crust) * 0.30, 0, 1);
    const breakableCrust = clamp(crust * subSoft * (1 - supportable) * 1.35, 0, 1);
    const thinPen = localDepthCm < 30 ? clamp((30 - localDepthCm) / 30, 0, 1) * 0.025 : 0;

    // Friction: cold-smoke powder glides faster than wet maritime powder; packed chalk gives optimal bite; ice is ultra-slick
    const baseDrag = this.conditionPreset === 'fresh_powder' ? 0.068 : 0.042;
    const powDragCoeff = 0.014 + clamp(wetness * 0.14, 0, 0.022);
    const chalkBonus =
      carveGroove > 0.08 && ice < 0.20 && wetness < 0.12 && Math.abs(mogulHeight) < 0.10 ? 0.004 : 0;
    const friction = clamp(
      baseDrag + slush * 0.052 + powder * powDragCoeff + breakableCrust * 0.034 - ice * 0.022 - crust * 0.008 - chalkBonus + Math.max(0, mogulHeight) * 0.038 + (1 - corduroy) * 0.008 + thinPen,
      0.015,
      0.18,
    );
    const hazardCost = clamp(
      ice * 0.85 + Math.max(0, mogulHeight - 0.08) * 1.45 + (crust > 0.45 ? (crust - 0.45) * 0.35 : 0) + breakableCrust * 0.62 + (slush > 0.55 ? (slush - 0.55) * 0.8 : 0) + thinPen * 6.0 - chalkBonus * 4.0,
      0,
      1,
    );

    let surfaceLabel: PerceivedSurface = 'Packed Chalk';
    if (airTempC !== undefined) {
      surfaceLabel = classifySurface(airTempC, wetness, powder, crust, ice, Math.abs(mogulHeight), corduroy);
    } else if (ice > 0.30) {
      surfaceLabel = 'Blue Ice';
    } else if (slush > 0.25) {
      surfaceLabel = 'Heavy Slush';
    } else if (crust > 0.36 && wetness < 0.08) {
      surfaceLabel = 'Sun Crust';
    } else if (wetness >= 0.08 && wetness <= 0.32) {
      surfaceLabel = 'Spring Corn';
    } else if (Math.abs(mogulHeight) > MOGUL_RELIEF_M) {
      surfaceLabel = 'Moguls';
    } else if (corduroy > 0.52) {
      surfaceLabel = 'Corduroy';
    } else if (this.conditionPreset === 'fresh_powder' || powder > 0.32) {
      surfaceLabel = 'Fresh Powder';
    }

    out.corduroy = corduroy;
    out.mogulHeight = mogulHeight;
    out.ice = ice;
    out.carveGroove = carveGroove;
    out.slush = slush;
    out.powder = powder;
    out.crust = crust;
    out.breakableCrust = breakableCrust;
    out.localDepthCm = localDepthCm;
    out.mogulGradX = mogulGradX;
    out.mogulGradZ = mogulGradZ;
    out.friction = friction;
    out.hazardCost = hazardCost;
    out.surfaceLabel = surfaceLabel;
    return out;
  }

  /** Stripped zero-allocation lookahead probe reading only hazardCost & powder for steering. */
  public sampleHazardAndPowderInto(
    x: number,
    z: number,
    out: { hazardCost: number; powder: number },
  ): void {
    const fx = clamp(((x - this.minX) / this.spanX) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const fz = clamp(((z - this.minZ) / this.spanZ) * (SNOW_GRID_SIZE - 1), 0, SNOW_GRID_SIZE - 1);
    const ix0 = fx | 0;
    const iz0 = fz | 0;
    const ix1 = ix0 + 1 < SNOW_GRID_SIZE ? ix0 + 1 : ix0;
    const iz1 = iz0 + 1 < SNOW_GRID_SIZE ? iz0 + 1 : iz0;
    const tx = fx - ix0;
    const tz = fz - iz0;

    const i00 = iz0 * SNOW_GRID_SIZE + ix0;
    const i10 = iz0 * SNOW_GRID_SIZE + ix1;
    const i01 = iz1 * SNOW_GRID_SIZE + ix0;
    const i11 = iz1 * SNOW_GRID_SIZE + ix1;

    const m0 = this.mogul[i00] + (this.mogul[i10] - this.mogul[i00]) * tx;
    const m1 = this.mogul[i01] + (this.mogul[i11] - this.mogul[i01]) * tx;
    const mogulHeight = m0 + (m1 - m0) * tz;

    const ic0 = this.ice[i00] + (this.ice[i10] - this.ice[i00]) * tx;
    const ic1 = this.ice[i01] + (this.ice[i11] - this.ice[i01]) * tx;
    const ice = ic0 + (ic1 - ic0) * tz;

    const g0 = this.groove[i00] + (this.groove[i10] - this.groove[i00]) * tx;
    const g1 = this.groove[i01] + (this.groove[i11] - this.groove[i01]) * tx;
    const carveGroove = g0 + (g1 - g0) * tz;

    let wetness = 0;
    let powder = 0;
    let crust = 0;
    let localDepthCm = 120;
    const ws = this.weatherSize;
    if (ws > 0 && this.weatherWetness && this.weatherPowder && this.weatherCrust) {
      const wScale = (ws - 1) / (SNOW_GRID_SIZE - 1);
      const wfx = fx * wScale;
      const wfz = fz * wScale;
      const wix0 = wfx | 0;
      const wiz0 = wfz | 0;
      const wix1 = wix0 + 1 < ws ? wix0 + 1 : wix0;
      const wiz1 = wiz0 + 1 < ws ? wiz0 + 1 : wiz0;
      const wtx = wfx - wix0;
      const wtz = wfz - wiz0;
      const wi00 = wiz0 * ws + wix0;
      const wi10 = wiz0 * ws + wix1;
      const wi01 = wiz1 * ws + wix0;
      const wi11 = wiz1 * ws + wix1;

      const w0 = this.weatherWetness[wi00] + (this.weatherWetness[wi10] - this.weatherWetness[wi00]) * wtx;
      const w1 = this.weatherWetness[wi01] + (this.weatherWetness[wi11] - this.weatherWetness[wi01]) * wtx;
      wetness = w0 + (w1 - w0) * wtz;

      const p0 = this.weatherPowder[wi00] + (this.weatherPowder[wi10] - this.weatherPowder[wi00]) * wtx;
      const p1 = this.weatherPowder[wi01] + (this.weatherPowder[wi11] - this.weatherPowder[wi01]) * wtx;
      powder = p0 + (p1 - p0) * wtz;

      const cr0 = this.weatherCrust[wi00] + (this.weatherCrust[wi10] - this.weatherCrust[wi00]) * wtx;
      const cr1 = this.weatherCrust[wi01] + (this.weatherCrust[wi11] - this.weatherCrust[wi01]) * wtx;
      crust = cr0 + (cr1 - cr0) * wtz;

      if (this.weatherDepth) {
        const d0 = this.weatherDepth[wi00] + (this.weatherDepth[wi10] - this.weatherDepth[wi00]) * wtx;
        const d1 = this.weatherDepth[wi01] + (this.weatherDepth[wi11] - this.weatherDepth[wi01]) * wtx;
        localDepthCm = d0 + (d1 - d0) * wtz;
      }
    }

    const dw0 = this.cellWindDriftMult[i00] + (this.cellWindDriftMult[i10] - this.cellWindDriftMult[i00]) * tx;
    const dw1 = this.cellWindDriftMult[i01] + (this.cellWindDriftMult[i11] - this.cellWindDriftMult[i01]) * tx;
    const driftMult = dw0 + (dw1 - dw0) * tz;
    const ws0 = this.cellWindScour[i00] + (this.cellWindScour[i10] - this.cellWindScour[i00]) * tx;
    const ws1 = this.cellWindScour[i01] + (this.cellWindScour[i11] - this.cellWindScour[i01]) * tx;
    const scourVal = ws0 + (ws1 - ws0) * tz;
    localDepthCm *= driftMult;
    powder = clamp(powder + Math.max(0, driftMult - 1) * 0.75 - scourVal * 0.45, 0, 1);
    crust = clamp(crust + scourVal * 0.35, 0, 1);

    const slush = clamp((wetness - 0.30) * 1.5, 0, 1);
    const supportable = smoothstep(0.72, 0.92, crust) * (1 - wetness);
    const subSoft = clamp(powder * 1.15 + wetness * 1.25 + (1 - crust) * 0.30, 0, 1);
    const breakableCrust = clamp(crust * subSoft * (1 - supportable) * 1.35, 0, 1);
    const thinPen = localDepthCm < 30 ? clamp((30 - localDepthCm) / 30, 0, 1) * 0.025 : 0;
    const chalkBonus =
      carveGroove > 0.08 && ice < 0.20 && wetness < 0.12 && Math.abs(mogulHeight) < 0.10 ? 0.004 : 0;

    out.powder = powder;
    out.hazardCost = clamp(
      ice * 0.85 + Math.max(0, mogulHeight - 0.08) * 1.45 + (crust > 0.45 ? (crust - 0.45) * 0.35 : 0) + breakableCrust * 0.62 + (slush > 0.55 ? (slush - 0.55) * 0.8 : 0) + thinPen * 6.0 - chalkBonus * 4.0,
      0,
      1,
    );
  }

  /** Fast bilinear lookup read by both skiers and tests (zero per-call closure allocations). */
  public sampleSnow(x: number, z: number): SnowSample {
    return this.sampleSnowInto(x, z, {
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
    });
  }

  /**
   * Persistent Snow-Carving Stigmergy with Ski vs. Snowboard Morphology & Weather Plasticity:
   *  - Skis cut dual rails (wider in snowplow) and focus plowed snow into taller, rhythmic diamond moguls.
   *  - Snowboards slice wide transverse sweeps on heelside/toeside skids, plane off high bump crests,
   *    scrape slightly more center/shelf glare ice, and deposit flatter wide transverse waves.
   *  - Moist snow builds cohesive bumps more readily with less exposed ice; cold crust shatters into ice/dust.
   */
  public stampSkiContact(
    x: number,
    z: number,
    vx: number,
    vz: number,
    slipIntensity: number,
    dt: number,
    slopeDeg?: number,
    isSnowboard = false,
    wedgeOrSlideAngle = 0,
    carveLean = 0,
  ): void {
    if (this.slopesGroomed || this.wearMultiplier <= 0.001) return;
    if (x < this.minX + 2 || x > this.maxX - 2 || z < this.minZ + 2 || z > this.maxZ - 2) {
      return;
    }
    const n = SNOW_GRID_SIZE;
    const invSpanX = (n - 1) / this.spanX;
    const invSpanZ = (n - 1) / this.spanZ;
    const cfx = clamp((x - this.minX) * invSpanX, 0, n - 1);
    const cfz = clamp((z - this.minZ) * invSpanZ, 0, n - 1);
    const cx = Math.round(cfx);
    const cz = Math.round(cfz);
    if (this.lockedSmoothTrails.size > 0) {
      const tIdx = this.cellTrailIdx[cz * n + cx];
      if (this.lockedSmoothTrails.has(tIdx)) return;
    }

    const speed = Math.hypot(vx, vz);
    if (speed < 0.4) return;
    const dirX = vx / speed;
    const dirZ = vz / speed;
    const perpX = -dirZ;
    const perpZ = dirX;

    const effSlope = slopeDeg ?? this.terrain.getSlopeDeg(x, z);
    const slopeMogulGate = smoothstep(8.0, 20.0, effSlope) * (0.78 + clamp((effSlope - 14) / 22, 0, 0.92));
    const maxCrestM = Math.min(
      this.maxDiurnalMogulPivotM,
      clamp(0.05 + smoothstep(8.0, 22.0, effSlope) * 0.60, 0.05, 0.65),
    );
    const minTroughM = -Math.min(
      Math.max(0.04, this.maxDiurnalMogulPivotM * 0.48),
      clamp(0.03 + smoothstep(8.0, 22.0, effSlope) * 0.27, 0.03, 0.30),
    );

    // Track cutting geometry: dual ski rails (snowplow widens stance) vs single board carve / wide slide (zero alloc)
    const scaleDt = clamp(dt, 0.004, 0.05) * clamp(this.wearMultiplier, 0.0, 4.0);
    const carveFade = clamp((0.35 + speed * 0.06) * scaleDt * 18, 0.04, 0.65);
    const carveCut = isSnowboard ? Math.min(0.95, carveFade * 1.45) : carveFade;
    const absAngle = Math.abs(wedgeOrSlideAngle);
    const railCount = isSnowboard ? (absAngle > 0.35 ? 3 : 1) : 2;
    const skiHalfStance = 0.22 + clamp(absAngle, 0, 0.5) * 0.36;
    const railBias = 1 + clamp(Math.abs(carveLean) * 0.35, 0, 0.25);

    for (let r = 0; r < railCount; r++) {
      const side = isSnowboard
        ? railCount === 1
          ? 0
          : (r - 1) * 0.48
        : r === 0
          ? -skiHalfStance
          : skiHalfStance;
      const sx = x + perpX * side;
      const sz = z + perpZ * side;
      const ix = Math.round(clamp((sx - this.minX) * invSpanX, 0, n - 1));
      const iz = Math.round(clamp((sz - this.minZ) * invSpanZ, 0, n - 1));
      const idx = iz * n + ix;
      if (this.pisteWeights[idx] < 0.08) continue;

      this.corduroy[idx] = Math.max(0, this.corduroy[idx] - carveCut);
      const groovePolarity = isSnowboard
        ? carveLean >= 0
          ? 0.94
          : -0.94
        : clamp((side < 0 ? -0.80 : 0.80) * railBias, -1, 1);
      this.groove[idx] = clamp(this.groove[idx] * 0.55 + groovePolarity * 0.45, -1, 1);
      this.packCell(idx);
    }

    // Skid / braking stigmergy mass displacement
    const skid = clamp(slipIntensity, 0, 1.5);
    if (skid > 0.20) {
      let localWet = 0.06;
      let localPow = 0.08;
      let localCrust = 0.0;
      let localDepth = 120;
      let localSun = 0.0;
      const ws = this.weatherSize;
      if (ws > 0 && this.weatherWetness && this.weatherPowder && this.weatherCrust) {
        const wu = clamp((x - this.minX) / this.spanX, 0, 1) * (ws - 1);
        const wv = clamp((z - this.minZ) / this.spanZ, 0, 1) * (ws - 1);
        const wIdx = Math.round(wv) * ws + Math.round(wu);
        localWet = this.weatherWetness[wIdx];
        localPow = this.weatherPowder[wIdx];
        localCrust = this.weatherCrust[wIdx];
        if (this.weatherDepth) localDepth = this.weatherDepth[wIdx];
        if (this.weatherSun) localSun = this.weatherSun[wIdx];
      }

      const moundCohesion = clamp(
        1.0 + localWet * 0.88 + localSun * 0.26 + localPow * 0.24 - localCrust * 0.42,
        0.42,
        1.85,
      );
      const iceExposeMod = clamp(
        (1.0 + localCrust * 0.55 - localWet * 0.55) *
          (1.0 - localPow * 0.55) *
          (localDepth < 45 ? 1.0 + ((45 - localDepth) / 45) * 0.65 : 1.0),
        0.25,
        1.85,
      );

      const centerIdx = cz >= 0 && cz < n && cx >= 0 && cx < n ? cz * n + cx : -1;
      const troughAmp =
        centerIdx >= 0 && this.mogul[centerIdx] < -0.01
          ? 1 + clamp(-this.mogul[centerIdx] * 1.1, 0, 0.24)
          : 1.0;

      const scrapeMult = isSnowboard ? 1.24 : 1.0;
      const scrapeVolume = skid * scrapeMult * slopeMogulGate * troughAmp * scaleDt * 0.36;
      const iceScrapeVol = skid * scrapeMult * (0.35 + 0.65 * slopeMogulGate) * scaleDt * 0.36;

      // Deposit zone sits one grid cell downhill along travel vector (scaled cleanly to cell size)
      const cellWorldX = this.spanX / (n - 1);
      const cellWorldZ = this.spanZ / (n - 1);
      const depDist = Math.min(2.35, Math.hypot(cellWorldX, cellWorldZ) * 0.95);
      const depX = x + dirX * depDist + perpX * (slipIntensity > 0.6 ? 0.35 : 0.15);
      const depZ = z + dirZ * depDist + perpZ * (slipIntensity > 0.6 ? 0.35 : 0.15);
      let dxCell = Math.round(clamp((depX - this.minX) * invSpanX, 0, n - 1));
      let dzCell = Math.round(clamp((depZ - this.minZ) * invSpanZ, 0, n - 1));
      const zDominant = Math.abs(dirZ) >= Math.abs(dirX);
      if (dzCell === cz && dxCell === cx) {
        if (zDominant) {
          dzCell = clamp(cz + (dirZ >= 0 ? 1 : -1), 0, n - 1);
        } else {
          dxCell = clamp(cx + (dirX >= 0 ? 1 : -1), 0, n - 1);
        }
      }

      const perpStepX = zDominant ? 1 : 0;
      const perpStepZ = zDominant ? 0 : 1;
      let removedVol = 0;
      if (cz >= 0 && cz < n && cx >= 0 && cx < n) {
        for (let o = -1; o <= 1; o++) {
          const gx = cx + o * perpStepX;
          const gz = cz + o * perpStepZ;
          if (gx < 0 || gx >= n || gz < 0 || gz >= n) continue;
          const weight = isSnowboard ? (o === 0 ? 1.04 : 0.76) : o === 0 ? 1.0 : 0.50;
          const idx = gz * n + gx;
          if (this.pisteWeights[idx] < 0.1) continue;

          // Snowboarders transversely plane pre-existing positive bump crests flatter;
          // skiers turn/brake in troughs and unweight over bump crests instead of bulldozing crests flat
          const prevM = this.mogul[idx];
          if (slopeMogulGate > 0.01) {
            const cellCap = Math.min(maxCrestM, this.cellMaxCrest[idx]);
            const cellFloor = Math.max(minTroughM, -cellCap * 0.65);
            const diffScale = cellCap < 0.25 ? 0.38 : 1.0;
            const crestFactor = isSnowboard
              ? prevM > 0.03
                ? 1.38
                : 1.0
              : prevM > 0.04
                ? clamp(1.0 - (prevM - 0.04) * 2.4, 0.14, 1.0)
                : 1.0 + clamp(-prevM * 1.5, 0, 0.42);
            const dh = Math.min(scrapeVolume * diffScale * weight * crestFactor, Math.max(0, prevM - cellFloor));
            this.mogul[idx] = clamp(prevM - dh * 0.85, cellFloor, cellCap);
            removedVol += Math.max(0, prevM - this.mogul[idx]);
          }
          this.corduroy[idx] = Math.max(0, this.corduroy[idx] - skid * scrapeMult * scaleDt * 5.2);

          const depthFactor = clamp((0.04 - this.mogul[idx]) * 2.8 + 0.45, 0.25, 1.35);
          const iceGain = iceScrapeVol * weight * 1.95 * (isSnowboard ? 1.12 : 1.0) * depthFactor * iceExposeMod;
          this.ice[idx] = clamp(this.ice[idx] + iceGain, 0, 0.98);
          this.packCell(idx);
        }
      }

      // Prevent crest-into-trough cancellation along primary travel axis
      if (dxCell >= 0 && dxCell < n && dzCell >= 0 && dzCell < n) {
        const dxCell2 = zDominant ? dxCell : clamp(dxCell + (dirX >= 0 ? 1 : -1), 0, n - 1);
        const dzCell2 = zDominant ? clamp(dzCell + (dirZ >= 0 ? 1 : -1), 0, n - 1) : dzCell;
        if (
          this.mogul[dzCell * n + dxCell] < -0.035 &&
          this.mogul[dzCell2 * n + dxCell2] > this.mogul[dzCell * n + dxCell] + 0.02
        ) {
          dxCell = dxCell2;
          dzCell = dzCell2;
        }
      }

      // Mass-conserving normalized downhill redistribution (focused ski diamond peaks vs wider 5-cell board berms)
      const effDeposit = removedVol * clamp((isSnowboard ? 0.84 : 0.98) * moundCohesion, 0.45, 1.22);
      if (effDeposit > 0 && dzCell >= 0 && dzCell < n && dxCell >= 0 && dxCell < n) {
        const halfSpread = isSnowboard ? 2 : 1;
        const wLut = isSnowboard ? BOARD_DEPOSIT_W : SKI_DEPOSIT_W;
        let wSum = 0;
        for (let o = -halfSpread; o <= halfSpread; o++) {
          const gx = dxCell + o * perpStepX;
          const gz = dzCell + o * perpStepZ;
          if (gx < 0 || gx >= n || gz < 0 || gz >= n) continue;
          const idx = gz * n + gx;
          if (this.pisteWeights[idx] < 0.1) continue;
          wSum += wLut[o + halfSpread];
        }
        if (wSum > 0) {
          for (let o = -halfSpread; o <= halfSpread; o++) {
            const gx = dxCell + o * perpStepX;
            const gz = dzCell + o * perpStepZ;
            if (gx < 0 || gx >= n || gz < 0 || gz >= n) continue;
            const idx = gz * n + gx;
            if (this.pisteWeights[idx] < 0.1) continue;
            const rawW = wLut[o + halfSpread];
            const share = (effDeposit * rawW) / wSum;
            const cellCap = Math.min(maxCrestM, this.cellMaxCrest[idx]);
            const cellFloor = Math.max(minTroughM, -cellCap * 0.65);
            this.mogul[idx] = clamp(this.mogul[idx] + share, cellFloor, cellCap);
            this.ice[idx] = Math.max(0, this.ice[idx] - share * 0.28);
            this.packCell(idx);
          }
        }
      }
    }

    this.dirty = true;
  }

  /** Stamp risk/near-miss intensity onto the 128x128 TTC Risk Heatmap texture. */
  public stampTtcRisk(x: number, z: number, intensity: number): void {
    const u = (x - this.minX) / this.spanX;
    const v = (z - this.minZ) / this.spanZ;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1) || !Number.isFinite(intensity)) return;
    const cx = Math.floor(u * TTC_GRID_SIZE);
    const cz = Math.floor(v * TTC_GRID_SIZE);
    const left = Math.max(0, cx - 1), end = Math.min(TTC_GRID_SIZE, cx + 2);
    for (let oz = -1; oz <= 1; oz++) {
      const gz = cz + oz;
      if (gz < 0 || gz >= TTC_GRID_SIZE) continue;
      this.ttcRowStart[gz] = this.ttcRowEnd[gz] ? Math.min(this.ttcRowStart[gz], left) : left;
      this.ttcRowEnd[gz] = Math.max(this.ttcRowEnd[gz], end);
      for (let gx = left; gx < end; gx++) {
        const w = gx === cx && oz === 0 ? 1.0 : 0.45;
        const idx = gz * TTC_GRID_SIZE + gx;
        this.ttcAccum[idx] = Math.min(1.5, this.ttcAccum[idx] + intensity * w);
      }
    }
    this.ttcHasEnergy = true;
  }

  public stepTtcHeatmap(dt: number): void {
    if (!this.ttcHasEnergy) return;
    const decay = Math.exp(-dt * 0.48);
    let anyActive = false;
    let anyVisible = false;
    for (let z = 0; z < TTC_GRID_SIZE; z++) {
      const end = this.ttcRowEnd[z];
      if (!end) continue;
      let nextStart = end, nextEnd = 0;
      for (let x = this.ttcRowStart[z]; x < end; x++) {
        const i = z * TTC_GRID_SIZE + x;
        const v = this.ttcAccum[i] * decay;
        this.ttcAccum[i] = v < 0.005 ? 0 : v;
        const norm = clamp(v, 0, 1);
        if (norm > 0.005) anyActive = true;
        const red = Math.round(norm * 255);
        const green = Math.round(clamp(norm * 1.4 - 0.35, 0, 1) * 180);
        const o = i * 4;
        if (this.ttcRgba[o] !== red || this.ttcRgba[o + 1] !== green) {
          this.ttcRgba[o] = this.ttcRgba[o + 3] = red;
          this.ttcRgba[o + 1] = green;
          this.ttcDirty = true;
        }
        // A value below the energy cutoff may still round to one visible byte.
        // Revisit that pixel once more so it fades while other rows remain active.
        if (red) {
          nextStart = Math.min(nextStart, x);
          nextEnd = x + 1;
        }
      }
      this.ttcRowStart[z] = nextStart;
      this.ttcRowEnd[z] = nextEnd;
      if (nextEnd) anyVisible = true;
    }
    this.ttcHasEnergy = anyActive;
    if (!anyActive && anyVisible) {
      this.ttcRgba.fill(0);
      this.ttcDirty = true;
    }
  }

  /** Snowcat 14m AlpinFlex tiller restoration pass: erases moguls & glare ice into fresh corduroy! */
  public applyGroomerSwath(x: number, z: number, headingYaw: number, width = 14): void {
    const fwdX = Math.sin(headingYaw);
    const fwdZ = Math.cos(headingYaw);
    const rightX = fwdZ;
    const rightZ = -fwdX;
    const halfW = width * 0.5;
    const n = SNOW_GRID_SIZE;

    const minX = Math.max(this.minX, x - halfW - 3);
    const maxX = Math.min(this.maxX, x + halfW + 3);
    const minZ = Math.max(this.minZ, z - halfW - 3);
    const maxZ = Math.min(this.maxZ, z + halfW + 3);

    const gMin = this.worldToGrid(minX, minZ);
    const gMax = this.worldToGrid(maxX, maxZ);
    const ix0 = Math.floor(gMin.fx);
    const ix1 = Math.ceil(gMax.fx);
    const iz0 = Math.floor(gMin.fz);
    const iz1 = Math.ceil(gMax.fz);

    for (let iz = iz0; iz <= iz1; iz++) {
      const wz = this.minZ + ((iz + 0.5) / n) * this.spanZ;
      const dz = wz - z;
      for (let ix = ix0; ix <= ix1; ix++) {
        const idx = iz * n + ix;
        if (this.pisteWeights[idx] < 0.08) continue;
        if (this.slopesGroomed || this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) continue;
        const wx = this.minX + ((ix + 0.5) / n) * this.spanX;
        const dx = wx - x;
        const along = dx * fwdX + dz * fwdZ;
        const across = dx * rightX + dz * rightZ;
        if (Math.abs(across) <= halfW && Math.abs(along) <= 3.6) {
          this.corduroy[idx] = 0.99;
          this.mogul[idx] = 0.0;
          this.ice[idx] = 0.0;
          this.groove[idx] = 0.0;
          this.packCell(idx);
        } else if (Math.abs(across) <= halfW + 0.85 && Math.abs(along) <= 2.4) {
          this.mogul[idx] = clamp(Math.max(this.mogul[idx], 0.024), MOGUL_MIN_M, 0.65);
          this.packCell(idx);
        }
      }
    }
    this.dirty = true;
  }

  /** Periodic incremental snowfall healing across compact activePisteIndices slice (~1/16th/frame -> zero GC / zero spikes). */
  public stepSnowfall(dt: number, snowfallRate: number, hasActiveRiders = false): void {
    if (snowfallRate <= 0.001) return;
    const active = this.activePisteIndices;
    const activeLen = active.length;
    if (activeLen === 0) return;
    const chunkLen = Math.max(1, Math.ceil(activeLen / 16));
    const fullCycleDt = dt * 16;
    const heal = clamp(snowfallRate * fullCycleDt * 0.28, 0, 0.35);
    const mogulBurial = hasActiveRiders && snowfallRate < 0.8 ? heal * 0.004 : heal * 0.025;

    let cursor = this.snowfallCursorIdx;
    for (let s = 0; s < chunkLen; s++) {
      if (cursor >= activeLen) cursor = 0;
      const idx = active[cursor++];
      const isTrough = this.mogul[idx] < 0;
      const troughMult = isTrough ? 1.32 : 0.76;
      this.ice[idx] = Math.max(0, this.ice[idx] - heal * (isTrough ? 1.28 : 1.15));
      this.mogul[idx] *= 1 - Math.min(0.08, mogulBurial * troughMult);
      this.groove[idx] *= 1 - heal * 1.25;
      this.corduroy[idx] = Math.max(0, this.corduroy[idx] - heal * 0.35);
      this.packCell(idx);
    }
    this.snowfallCursorIdx = cursor >= activeLen ? 0 : cursor;
    this.dirty = true;
  }

  /** Warm-day conservative creep softens fine grooves & slumps bumps only when untracked (elevation-aware, activePisteIndices sliced). */
  public stepThermalCreep(
    dt: number,
    baseTempC: number,
    cloudCover: number,
    summitTempC?: number,
    allowMogulSlump = true,
  ): void {
    if (Math.max(baseTempC, summitTempC ?? baseTempC) <= 1.5) return;
    const active = this.activePisteIndices;
    const activeLen = active.length;
    if (activeLen === 0) return;
    const n = SNOW_GRID_SIZE;
    const chunkLen = Math.max(1, Math.ceil(activeLen / 32));
    const fullCycleDt = dt * 32;
    const clearSkyScale = 1 - cloudCover * 0.35;

    const ws = this.weatherSize;
    const crustGrid = this.weatherCrust;
    const wScale = ws > 0 ? (ws - 1) / (n - 1) : 0;

    let changed = false;
    let cursor = this.creepCursorIdx;
    for (let s = 0; s < chunkLen; s++) {
      if (cursor >= activeLen) cursor = 0;
      const idx = active[cursor++];
      if (this.slopesGroomed || this.lockedSmoothTrails.has(this.cellTrailIdx[idx])) continue;
      const elevNorm = this.cellElevNorm[idx];
      const localTempC =
        summitTempC !== undefined ? baseTempC + (summitTempC - baseTempC) * elevNorm : baseTempC - elevNorm * 6.5;
      if (localTempC <= 1.5) continue;

      const soften = clamp(((localTempC - 1.5) * clearSkyScale) * fullCycleDt * 0.00035, 0, 0.006);
      if (soften <= 0.00001) continue;

      if (Math.abs(this.groove[idx]) > 0.01 || Math.abs(this.mogul[idx]) > 0.04) {
        const iz = idx >> 8;
        const ix = idx & (n - 1);
        const wRow = ws > 0 ? Math.round(iz * wScale) * ws : 0;
        const localCrust = crustGrid && ws > 0 ? crustGrid[wRow + Math.round(ix * wScale)] : 0;
        const crustGate = clamp(1 - localCrust * 0.85, 0.15, 1);
        this.groove[idx] *= 1 - Math.min(0.15, soften * 8.0 * crustGate);
        if (allowMogulSlump && iz > 0 && iz < n - 1 && ix > 0 && ix < n - 1 && Math.abs(this.mogul[idx]) > 0.04) {
          const avg4 =
            0.25 *
            (this.mogul[idx - 1] + this.mogul[idx + 1] + this.mogul[idx - n] + this.mogul[idx + n]);
          this.mogul[idx] = clamp(
            this.mogul[idx] + (avg4 - this.mogul[idx]) * soften * crustGate * 0.90,
            MOGUL_MIN_M,
            0.65,
          );
        }
        this.packCell(idx);
        changed = true;
      }
    }
    this.creepCursorIdx = cursor >= activeLen ? 0 : cursor;
    if (changed) this.dirty = true;
  }

  /** Computes aggregate Ice %, P90/P99 Mogul Relief, per-trail relief, and Mogul Index over groomable piste cells. */
  public recomputeStats(): void {
    const n = SNOW_GRID_SIZE;
    const statsCells = this.statsPisteIndices;
    let pisteCount = 0;
    let icyCount = 0;
    let trackedCount = 0;
    let scouredCount = 0;
    let leeCount = 0;
    let bumpedCount = 0;
    let mogulAbsSum = 0;
    let rawMaxRelief = 0;
    let maxRelief = MOGUL_RELIEF_M;
    this.trailPeakMogul.fill(0);
    this.reliefHist.fill(0);
    this.trailReliefSum.fill(0);
    this.trailReliefCount.fill(0);
    this.trailRepMogul.fill(0);
    this.strongestMogul = null;
    let peakIndex = -1;
    for (let k = 0; k < statsCells.length; k++) {
      const idx = statsCells[k];
      const w = this.pisteWeights[idx];
      const m = this.mogul[idx];
      const relief = m >= 0 ? m : -m * 0.72;
      const tIdx = this.cellTrailIdx[idx];
      if (tIdx >= 0 && tIdx < this.trailPeakMogul.length && relief > this.trailPeakMogul[tIdx]) {
        this.trailPeakMogul[tIdx] = relief;
      }
      if (w < 0.45) continue;
      pisteCount++;
      if (this.ice[idx] > 0.22) icyCount++;
      if (this.cellWindScour[idx] > 0.14) scouredCount++;
      if (this.cellWindDriftMult[idx] > 1.12) leeCount++;
      if (Math.abs(this.groove[idx]) > 0.14 || relief > 0.045 || this.ice[idx] > 0.14) trackedCount++;
      if (relief > 0.015) {
        bumpedCount++;
        const bin = clamp(Math.floor(relief * 100), 0, 63);
        this.reliefHist[bin]++;
        if (tIdx >= 0 && tIdx < 64) {
          this.trailReliefSum[tIdx] += relief;
          this.trailReliefCount[tIdx]++;
        }
      }
      mogulAbsSum += relief;
      if (relief > rawMaxRelief) rawMaxRelief = relief;
      if (relief > maxRelief) {
        maxRelief = relief;
        peakIndex = idx;
      }
    }

    const trailLimit = Math.min(64, this.trailPeakMogul.length);
    for (let t = 0; t < trailLimit; t++) {
      const cnt = this.trailReliefCount[t];
      if (cnt >= 6) {
        const trailMean = this.trailReliefSum[t] / cnt;
        const cappedPeak = Math.min(this.trailPeakMogul[t], trailMean * 2.1 + 0.04, 0.48);
        this.trailRepMogul[t] = trailMean * 0.68 + cappedPeak * 0.32;
      } else if (cnt > 0) {
        this.trailRepMogul[t] = (this.trailReliefSum[t] / cnt) * (cnt / 8);
      }
    }

    if (pisteCount >= 200 && bumpedCount >= 8) {
      const peakRank = 8; // 8th-tallest cell rejects 1–7 cell freak spikes while staying strictly monotonic
      const repRank = Math.max(24, Math.round(pisteCount * 0.035));
      let cumTop = 0;
      let peakM = 0;
      let repM = 0;
      let gotPeak = false;
      let gotRep = false;
      for (let b = 63; b >= 0; b--) {
        cumTop += this.reliefHist[b];
        if (!gotPeak && cumTop >= peakRank) {
          peakM = (b + 0.5) * 0.01;
          gotPeak = true;
        }
        if (!gotRep && cumTop >= repRank) {
          repM = (b + 0.5) * 0.01;
          gotRep = true;
          break;
        }
      }
      if (!gotPeak) peakM = rawMaxRelief;
      if (!gotRep) repM = bumpedCount > 0 ? Math.min(peakM, 0.04) : 0;
      this.peakMogulReliefM = Math.min(rawMaxRelief, peakM);
      this.p90MogulReliefM = Math.min(this.peakMogulReliefM, repM);
    } else {
      this.peakMogulReliefM = pisteCount === 0 ? 0 : rawMaxRelief;
      this.p90MogulReliefM = pisteCount >= 200 && bumpedCount < 8 ? 0 : this.peakMogulReliefM;
    }

    if (peakIndex >= 0) {
      this.strongestMogul = {
        x: this.minX + ((peakIndex % n + 0.5) / n) * this.spanX,
        z: this.minZ + ((Math.floor(peakIndex / n) + 0.5) / n) * this.spanZ,
        heightM: this.mogul[peakIndex],
      };
    }
    if (pisteCount === 0) {
      this.scrapedIcePct = 0;
      this.trackedOutPct = 0;
      this.mogulIndex = 0;
      this.windScouredPct = 0;
      this.leeLoadedPowderPct = 0;
      return;
    }
    this.scrapedIcePct = (icyCount / pisteCount) * 100;
    this.trackedOutPct = (trackedCount / pisteCount) * 100;
    this.mogulIndex = clamp((mogulAbsSum / pisteCount) * 100, 0, 100);
    this.windScouredPct = Number(((scouredCount / pisteCount) * 100).toFixed(1));
    this.leeLoadedPowderPct = Number(((leeCount / pisteCount) * 100).toFixed(1));
  }
}

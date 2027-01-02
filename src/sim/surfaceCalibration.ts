import active from './surface-calibration.json' with { type: 'json' };
import type { PerceivedSurface } from './types.ts';

export interface SurfaceCalibrationScales {
  wetness: number;
  powder: number;
  ice?: number;
}

export interface SurfaceCalibrationModel {
  version: number;
  validatedThrough: string;
  scales: { wetness: number; powder: number; ice: number };
  feedbackCandidateId?: string;
}

export const CALIBRATION_SCALE_MIN = 0.7;
export const CALIBRATION_SCALE_MAX = 1.35;

export const bundledCalibration: SurfaceCalibrationModel = {
  version: active.version,
  validatedThrough: active.validatedThrough,
  scales: {
    wetness: active.scales.wetness,
    powder: active.scales.powder,
    ice: active.scales.ice ?? 1,
  },
};

export const activeCalibration: SurfaceCalibrationModel = {
  version: bundledCalibration.version,
  validatedThrough: bundledCalibration.validatedThrough,
  scales: { ...bundledCalibration.scales },
};

export function isValidCalibrationModel(value: unknown): value is SurfaceCalibrationModel {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SurfaceCalibrationModel>;
  const s = candidate.scales as Partial<SurfaceCalibrationScales> | undefined;
  if (!Number.isInteger(candidate.version) || (candidate.version as number) < 1) return false;
  if (typeof candidate.validatedThrough !== 'string') return false;
  if (!s || typeof s !== 'object') return false;
  const dims = [s.wetness, s.powder, s.ice ?? 1];
  return dims.every(
    (v) => typeof v === 'number' && Number.isFinite(v) && v >= CALIBRATION_SCALE_MIN && v <= CALIBRATION_SCALE_MAX,
  );
}

/**
 * Safely apply a cloud-validated calibration update at runtime without mutating
 * the bundled JSON on disk. Enforces strict version monotonicity and physical scale bounds.
 */
export function applyRuntimeCalibration(candidate: unknown): boolean {
  if (!isValidCalibrationModel(candidate)) return false;
  if (candidate.version <= activeCalibration.version) return false;
  activeCalibration.version = candidate.version;
  activeCalibration.validatedThrough = candidate.validatedThrough;
  activeCalibration.scales.wetness = candidate.scales.wetness;
  activeCalibration.scales.powder = candidate.scales.powder;
  activeCalibration.scales.ice = candidate.scales.ice ?? 1;
  if (typeof candidate.feedbackCandidateId === 'string') {
    activeCalibration.feedbackCandidateId = candidate.feedbackCandidateId;
  }
  return true;
}

export function getActiveCalibration(): SurfaceCalibrationModel {
  return {
    version: activeCalibration.version,
    validatedThrough: activeCalibration.validatedThrough,
    scales: { ...activeCalibration.scales },
    ...(activeCalibration.feedbackCandidateId ? { feedbackCandidateId: activeCalibration.feedbackCandidateId } : {}),
  };
}

export function resetRuntimeCalibrationForTest(): void {
  activeCalibration.version = bundledCalibration.version;
  activeCalibration.validatedThrough = bundledCalibration.validatedThrough;
  activeCalibration.scales.wetness = bundledCalibration.scales.wetness;
  activeCalibration.scales.powder = bundledCalibration.scales.powder;
  activeCalibration.scales.ice = bundledCalibration.scales.ice;
  delete activeCalibration.feedbackCandidateId;
}
export interface SurfaceInputs {
  temp: number;
  wetness: number;
  powder: number;
  crust: number;
  ice: number;
  mogulM: number;
  corduroy: number;
}

export function classifySurface(tempC: number, wetness: number, powder: number, crust: number, ice: number, mog: number, cord: number): PerceivedSurface {
  // Corn requires meltwater. A warm air reading alone can coexist with a
  // frozen snow surface, especially in terrain shadow after an overnight freeze.
  if (wetness > 0.32) return 'Heavy Slush';
  if (wetness >= 0.08) return 'Spring Corn';
  const iceThresh = tempC <= -7.0 && powder > 0.08 ? 0.48 : 0.32;
  if (ice > iceThresh) return 'Blue Ice';
  if (crust > 0.34) return 'Sun Crust';
  if (powder > 0.38) return 'Fresh Powder';
  if (mog > 0.14) return 'Moguls';
  if (cord > 0.50) return 'Corduroy';
  return 'Packed Chalk';
}

export function predictTrailSurface(
  inputs: SurfaceInputs,
  calibration: { wetness: number; powder: number; ice?: number } = activeCalibration.scales,
) {
  const wetness = Math.max(0, Math.min(1, inputs.wetness * calibration.wetness));
  const powder = Math.max(0, Math.min(1, inputs.powder * calibration.powder));
  const ice = Math.max(0, Math.min(1, inputs.ice * (calibration.ice ?? 1)));
  const surface = classifySurface(inputs.temp, wetness, powder, inputs.crust, ice, inputs.mogulM, inputs.corduroy);
  return { surface, wetness, powder, ice };
}

export function simpleSurface(temp: number, groomed: boolean, hour: number, freshSnowCm: number) {
  if (temp >= 3) return 'wet';
  if (temp >= 0) return 'soft';
  if (groomed && hour <= 10) return 'groomed';
  return freshSnowCm >= 10 ? 'fresh' : 'firm';
}

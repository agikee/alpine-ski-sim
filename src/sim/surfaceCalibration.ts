import active from './surface-calibration.json' with { type: 'json' };
import type { PerceivedSurface } from './types.ts';

export const activeCalibration = active;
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

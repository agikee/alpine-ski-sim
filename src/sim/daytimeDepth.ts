import type { LiveResortWeatherPayload } from './liveResortFeed.ts';

export interface DepthChangeInputs {
  snowfallCm: number;
  positiveDegreeHours: number;
  gridChangeCm: number;
}

export interface DepthChangeWeights {
  snow: number;
  melt: number;
  grid: number;
}

// Rates describe the hour ending at the slot. The 08:00 slot is the first
// complete interval following a 07:00 measurement.
export function daytimeDepthInputs(feed: LiveResortWeatherPayload, stationFraction: number) {
  const hours = new Map<number, DepthChangeInputs>();
  if (!feed.completeForecast || !feed.depthTrendAvailable || !(stationFraction >= 0 && stationFraction <= 1)) return hours;
  let snowfallCm = 0;
  let positiveDegreeHours = 0;
  let openingGrid = 0;
  for (let hour = 8; hour <= 16; hour++) {
    const slot = feed.hourlySlots[hour - 8];
    if (slot?.hour !== hour) break;
    const { baseTempC, summitTempC, baseSnowDepthCm, summitSnowDepthCm, snowfallCmHr } = slot;
    if (![baseTempC, summitTempC, baseSnowDepthCm, summitSnowDepthCm, snowfallCmHr].every(Number.isFinite)
        || Math.min(baseSnowDepthCm, summitSnowDepthCm, snowfallCmHr) < 0) break;
    const grid = baseSnowDepthCm + stationFraction * (summitSnowDepthCm - baseSnowDepthCm);
    if (hour === 8) openingGrid = grid;
    snowfallCm += snowfallCmHr;
    positiveDegreeHours += Math.max(0, baseTempC + stationFraction * (summitTempC - baseTempC));
    hours.set(hour, { snowfallCm, positiveDegreeHours, gridChangeCm: grid - openingGrid });
  }
  return hours;
}

export function daytimeStationDepth(anchorCm: number, inputs: DepthChangeInputs, weights: DepthChangeWeights) {
  return Math.max(0, anchorCm + weights.snow * inputs.snowfallCm
    - weights.melt * inputs.positiveDegreeHours + weights.grid * inputs.gridChangeCm);
}

// Classify the issued forecast through the target hour. Tomorrow's weather and a
// snowfall expected after the target cannot change an already issued comparison.
export function depthWeatherRegimes(slots: LiveResortWeatherPayload['hourlySlots']) {
  const regimes = new Map<number, 'dry' | 'rain-only' | 'snow'>();
  let snow = false, rain = false;
  for (let hour = 8; hour <= 16; hour++) {
    const slot = slots[hour - 8];
    if (slot?.hour !== hour || ![slot.snowfallCmHr, slot.rainMmHr].every(v => Number.isFinite(v) && v >= 0)) break;
    snow ||= slot.snowfallCmHr > 0;
    rain ||= slot.rainMmHr > 0;
    regimes.set(hour, snow ? 'snow' : rain ? 'rain-only' : 'dry');
  }
  return regimes;
}

import type { LiveResortWeatherPayload } from './liveResortFeed.ts';

// Private comparison model. The gridded snow depths at base and summit span the resort
// elevation range even when its playable trails cover only the lower mountain.
export function projectedOpeningDepth(feed: LiveResortWeatherPayload, fraction: number,
  anchor?: { fraction: number; depthCm: number }) {
  if (!anchor || !feed.depthTrendAvailable || !(fraction >= 0 && fraction <= 1)) return;
  const opening = feed.hourlySlots.find(slot => slot.hour === 8);
  if (!opening) return;
  const interpolate = (base: number, summit: number, f: number) => base + f * (summit - base);
  const weather = interpolate(opening.baseSnowDepthCm, opening.summitSnowDepthCm, fraction);
  if (!(anchor.fraction >= 0 && anchor.fraction <= 1 && anchor.depthCm >= 0 && Number.isFinite(anchor.depthCm))) return;
  const correction = anchor.depthCm - interpolate(opening.baseSnowDepthCm, opening.summitSnowDepthCm, anchor.fraction);
  if (Number.isFinite(weather + correction)) return Math.max(0, weather + correction);
}

// Preserve the current engine's melt and accumulation since opening.
export function correctedDepth(opening: number | undefined, modelAtOpening: number, modelNow: number) {
  if (opening === undefined) return Number.isFinite(modelNow) ? modelNow : undefined;
  if ([opening, modelAtOpening, modelNow].every(Number.isFinite))
    return Math.max(0, opening + (modelNow - modelAtOpening));
}

import type { MountainConditionsSnapshot } from './MountainConditionsEngine.ts';
import type { TrailSnowForecast } from './types.ts';
import { LIVE_CACHE_TTL_MS } from './liveResortFeed.ts';
import { resortClock } from './trailReports.ts';

export const FORECAST_ENGINE_VERSION = 'dated-solar-surface-v4-operations';
export const PILOT_RESORT = 'heavenly-tahoe';
export const OPERATIONS_SOURCE = 'https://www.skiheavenly.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx';
export const OPERATIONS_MAX_AGE_MS = 60 * 60_000;
export type OperatingStatus = 'open' | 'closed' | 'unknown';
export type AtlasOperatingStatus = 'open' | 'closed' | 'hold' | 'scheduled';
export interface AtlasOperations {
  lifts: Record<string, AtlasOperatingStatus>;
  trails: Record<string, AtlasOperatingStatus>;
}
export interface OperationsObservation {
  resortId?: string;
  sectorId?: string;
  source?: string;
  date: string;
  hour: number;
  observedAt: string;
  lift?: OperatingStatus | 'scheduled';
  hours?: { open: number; close: number };
  trails: Record<string, OperatingStatus>;
  lifts?: Record<string, OperatingStatus | 'scheduled'>;
  groomed?: Record<string, boolean>;
  atlas?: AtlasOperations;
}

export function forecastSource(snap: MountainConditionsSnapshot, now = new Date()) {
  if (snap.weatherEdited || snap.dataSource === 'live_modified') return 'What-if weather';
  if (snap.dataSource !== 'live_api') return 'Weather preset';
  const observation = snap.weatherObservation;
  const age = now.getTime() - (observation?.fetchedAtMs ?? 0);
  const local = resortClock(snap.resort.regionId, now);
  const providerHour = Number(observation?.localTimeIso.slice(11, 13));
  if (!observation || observation.localTimeIso.slice(0, 10) !== local.date ||
      !Number.isFinite(providerHour) || providerHour > local.hour || local.hour - providerHour > 1 || observation.cached || age < 0 || age >= LIVE_CACHE_TTL_MS ||
      observation.forecastDate !== local.date) return 'Stale weather';
  return observation.complete ? 'Weather forecast' : 'Incomplete weather';
}

// Only call a live trail-hour favorable when it has cover and a favorable predicted surface.
export function goodSnowHour(snow: TrailSnowForecast) {
  return snow.minDepthCm >= 30 && snow.ice < 0.28 && snow.wetness < 0.32 && snow.mogulM < 0.20 &&
    (snow.surface === 'Corduroy' || snow.surface === 'Spring Corn' || snow.surface === 'Fresh Powder');
}

export function operationAt(ops: OperationsObservation | undefined, date: string | undefined, hour: number, trail: string): OperatingStatus {
  return ops && ops.date === date && ops.hour === hour ? ops.trails[trail] ?? 'unknown' : 'unknown';
}

export function currentOperations(ops: OperationsObservation | undefined, snap: MountainConditionsSnapshot, now = Date.now()) {
  if (!ops || snap.resort.id !== (ops.resortId ?? PILOT_RESORT) || snap.dataSource !== 'live_api' || snap.weatherEdited ||
      ops.date !== snap.weatherObservation?.forecastDate) return undefined;
  const age = now - Date.parse(ops.observedAt);
  return age >= 0 && age <= OPERATIONS_MAX_AGE_MS ? ops : undefined;
}

export function isOpeningGrooming(ops: OperationsObservation | undefined, resortId: string, sectorId: string, forecastDate: string | undefined) {
  return Boolean(ops?.groomed && Object.keys(ops.groomed).length && ops.date === forecastDate &&
    ops.hour < 8 && ops.resortId === resortId && ops.sectorId === sectorId);
}

import type { MountainConditionsSnapshot } from './MountainConditionsEngine.ts';
import type { TrailSnowForecast } from './types.ts';
import { LIVE_CACHE_TTL_MS } from './liveResortFeed.ts';
import { publicForecastMaxAge, publicForecastMaxHourLag } from './publicForecastCadence.ts';
import { resortClock, resortTimeZone } from './trailReports.ts';

export const FORECAST_ENGINE_VERSION = 'dated-solar-surface-v6-traffic-ice-cap';
export const PILOT_RESORT = 'heavenly-tahoe';
export const OPERATIONS_SOURCE = 'https://www.skiheavenly.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx';
export const OPERATIONS_MAX_AGE_MS = 60 * 60_000;

export function openingDepthDescription(snap: MountainConditionsSnapshot): string {
  if (snap.weatherEdited || snap.dataSource === 'live_modified') return 'Opening depth uses your simulation settings.';
  if (snap.dataSource === 'preset') return 'Opening depth comes from the weather preset.';
  const observation = snap.weatherObservation;
  const input = observation?.openingDepth;
  if (input?.kind === 'station') {
    const at = new Date(input.observedAt);
    if (Number.isFinite(+at)) {
      const local = new Intl.DateTimeFormat('en-US', { timeZone: resortTimeZone(snap.resort.regionId ?? 'lake_tahoe', at),
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
      return `Opening depth uses ${input.name} · ${local} resort time. Trail surfaces are modeled.`;
    }
  }
  if (observation?.snowmakingCoverInferred) {
    return observation.snowmakingCoverBasis === 'seasonal_cold'
      ? 'Natural weather depth is low, but sub-freezing winter temperatures support machine-made snowmaking on groomed runs (exact base unmeasured).'
      : 'Natural weather depth is low, but resort status confirms open runs · on-piste cover reflects snowmaking (exact base unmeasured).';
  }
  if (input?.kind === 'weather') return input.forecastTimeLocal
    ? `Opening depth uses weather alone · ${input.forecastTimeLocal.slice(0, 16).replace('T', ' ')} resort time.`
    : 'Opening depth uses weather alone. Forecast time unavailable.';
  if (input?.kind === 'fallback') return 'Opening depth is approximate. The opening weather data was incomplete.';
  return 'Opening depth source unavailable for this forecast.';
}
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
  const sourceTime = observation?.localTimeIso ?? '';
  const providerHour = /^\d{4}-\d\d-\d\dT\d\d:/.test(sourceTime) ? Number(sourceTime.slice(11, 13)) : NaN;
  const maxAge = publicForecastMaxAge(snap.resort.id, LIVE_CACHE_TTL_MS, snap.resort.regionId, local.hour);
  const maxHourLag = publicForecastMaxHourLag(snap.resort.id, snap.resort.regionId, local.hour);
  const [y, m, d] = local.date.split('-').map(Number);
  const nextLocalDate = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1)).toISOString().slice(0, 10);
  const expectedDate = observation?.targetDay === 'tomorrow' ? nextLocalDate : local.date;
  if (!observation || sourceTime.slice(0, 10) !== local.date ||
      !Number.isFinite(providerHour) || providerHour > local.hour || local.hour - providerHour > maxHourLag || observation.cached || age < 0 || age >= maxAge ||
      observation.forecastDate !== expectedDate) return 'Stale weather';
  return observation.complete ? 'Weather forecast' : 'Incomplete weather';
}

// Only call a live trail-hour favorable when it has cover and a favorable predicted surface.
export function goodSnowHour(snow: TrailSnowForecast) {
  return snow.minDepthCm >= 30 && snow.ice < 0.28 && snow.wetness < 0.32 && snow.mogulM < 0.20 &&
    (snow.surface === 'Corduroy' || snow.surface === 'Spring Corn' || snow.surface === 'Fresh Powder');
}

export function operationAppliesToHour(
  ops: OperationsObservation | undefined, date: string | undefined, hour: number, currentHour?: number,
): boolean {
  return Boolean(ops && ops.date === date && (ops.hour === hour || (currentHour !== undefined && hour === currentHour)));
}

/**
 * Same-day closures observed once lifts are open (or with open terrain reported) persist
 * for later hours of the same day so the planner does not recommend a closed run an hour later.
 * Pre-opening snapshots before published lift opening hours do not project onto the ski day.
 */
export function closureAppliesToHour(
  ops: OperationsObservation | undefined, date: string | undefined, hour: number, currentHour?: number,
): boolean {
  if (!ops || ops.date !== date) return false;
  if (operationAppliesToHour(ops, date, hour, currentHour)) return true;
  const activeHour = currentHour ?? ops.hour;
  if (hour < activeHour) return false;
  const hasOpenSignal = ops.lift === 'open' || Object.values(ops.trails ?? {}).includes('open');
  if (ops.hours && activeHour < ops.hours.open && !hasOpenSignal) return false;
  return true;
}

export function operationAt(
  ops: OperationsObservation | undefined, date: string | undefined, hour: number, trail: string, currentHour?: number,
): OperatingStatus {
  return operationAppliesToHour(ops, date, hour, currentHour) ? ops!.trails[trail] ?? 'unknown' : 'unknown';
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

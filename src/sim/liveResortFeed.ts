import { stationHourMs } from './stationClock.ts';
import { getResortTempBiasOffset } from './stationBiasCalibration.ts';
import { resortClock } from './trailReports.ts';
import type { DepthStationSpec, ForecastDay, HourlyWeatherPoint, ResortProfile, WeatherObservation } from './types.ts';
import type { OperationsObservation } from './forecastTrust.ts';
import type { OpeningDepthAnchor } from './openingDepth.ts';

export interface SnotelReading {
  triplet: string;
  stationName: string;
  snowDepthCm: number;
  sweMm?: number;
  densityPct?: number;
  observedDate: string;
  observedAt?: string;
}

export interface LiveHourlySlot {
  hour: number;
  baseTempC: number;
  summitTempC: number;
  relativeHumidityPct: number;
  wetBulbBaseC: number;
  wetBulbSummitC: number;
  snowfallCmHr: number;
  rainMmHr: number;
  baseSnowDepthCm: number;
  summitSnowDepthCm: number;
  freezingLevelM: number;
  cloudCover: number;
  visibilityKm: number;
  summitWindKmh: number;
  windGustKmh: number;
  windDirectionDeg: number;
  shortwaveWm2: number;
  // Private elevation trial. Amounts are for the hour ending at this slot.
  shortwaveMissing?: true;
  elevationPrecip?: { baseSnow: number; summitSnow: number; baseRain: number; summitRain: number };
}

export interface LiveNextDayForecast {
  forecastDate: string;
  openingSurface?: { base: OpeningSurface; summit: OpeningSurface };
  openingSnowpack: {
    baseDepthCm: number;
    summitDepthCm: number;
    freshSnowCm: number;
  };
  hourlySlots: LiveHourlySlot[];
}

export interface LiveDailyOutlookDay {
  date: string;
  /** 24h snowfall ending at 16:00 local (captures overnight storm + ski-day snow). */
  freshSnowCm: number;
  /** Snowfall falling specifically during 08:00–16:00 ski hours. */
  skiHoursSnowCm: number;
  /** Total base rain across the 24h window ending at 16:00 local (mm). */
  rainMm: number;
  baseTempMinC: number;
  baseTempMaxC: number;
  summitTempMaxC: number;
  maxWindKmh: number;
  maxGustKmh: number;
  avgCloudCover: number;
  minFreezingM: number;
  maxFreezingM: number;
  windHoldRisk: 'low' | 'moderate' | 'high';
  outlookScore: number;
}

export interface LiveResortWeatherPayload {
  openingSnowfallIncomplete?: true;
  resortId: string;
  fetchedAtMs: number;
  /** Receipt of the hourly weather series when current conditions were refreshed separately. */
  hourlyFetchedAtMs?: number;
  publication?: {
    revision: string;
    model: string;
    terrain: string;
    solveKey: string;
    trails: string[];
    hourly: HourlyWeatherPoint[];
  };
  localTimeIso: string;
  localHour: number;
  sourceLabel: string;
  isStaleFallback?: boolean;
  forecastDate?: string;
  targetDay?: ForecastDay;
  tomorrow?: LiveNextDayForecast;
  dailyOutlook?: LiveDailyOutlookDay[];
  completeForecast?: boolean;
  depthTrendAvailable?: boolean;
  operations?: OperationsObservation;
  openingGrooming?: OperationsObservation;
  elevationWeather?: { freshBaseCm: number; freshSummitCm: number };
  openingSurface?: { base: OpeningSurface; summit: OpeningSurface };
  snotel: SnotelReading | null;
  openingSnowpack?: {
    source?: WeatherObservation['openingDepth'];
    baseDepthCm: number;
    summitDepthCm: number;
    freshSnowCm: number;
    anchor?: OpeningDepthAnchor;
  };
  settledBaseCm: number;
  summitSnowDepthCm: number;
  past24hSnowCm: number;
  currentBaseTempC: number;
  currentSummitTempC: number;
  currentRhPct: number;
  currentWindKmh: number;
  currentWindGustKmh: number;
  currentWindDirDeg: number;
  currentVisibilityKm: number;
  hourlySlots: LiveHourlySlot[];
}

interface OpenMeteoBlock {
  elevation?: number;
  utc_offset_seconds?: number;
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    rain?: number;
    snowfall?: number;
    snow_depth?: number;
    cloud_cover?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    wind_gusts_10m?: number;
  };
  hourly?: {
    time?: string[];
    temperature_2m?: Array<number | null>;
    wet_bulb_temperature_2m?: Array<number | null>;
    relative_humidity_2m?: Array<number | null>;
    rain?: Array<number | null>;
    snowfall?: Array<number | null>;
    snow_depth?: Array<number | null>;
    freezing_level_height?: Array<number | null>;
    cloud_cover?: Array<number | null>;
    visibility?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
    wind_gusts_10m?: Array<number | null>;
    wind_direction_10m?: Array<number | null>;
    shortwave_radiation?: Array<number | null>;
  };
}

export const LIVE_CACHE_TTL_MS = 20 * 60 * 1000;
export const LIVE_STORAGE_KEY = 'alpine_sim_live_wx_v3';
const SNOTEL_DATA_UTC_OFFSET_HOURS = -8;
export const MAX_OPENING_STATION_AGE_MS = 12 * 3_600_000;
const liveWeatherCache = new Map<string, LiveResortWeatherPayload>();
const inFlightRevalidations = new Map<string, Promise<void>>();
let retryBaseDelayMs = 250;
const liveWeatherListeners = new Set<(feeds: Record<string, LiveResortWeatherPayload>) => void>();

export function subscribeToLiveWeatherUpdates(
  listener: (feeds: Record<string, LiveResortWeatherPayload>) => void,
): () => void {
  liveWeatherListeners.add(listener);
  return () => { liveWeatherListeners.delete(listener); };
}

function storeLiveWeather(feeds: Record<string, LiveResortWeatherPayload>): void {
  for (const [id, payload] of Object.entries(feeds)) liveWeatherCache.set(id, payload);
  persistLiveWeatherCacheToStorage();
  for (const listener of liveWeatherListeners) {
    try {
      listener(feeds);
    } catch (error) {
      console.error('Live weather update listener failed', error);
    }
  }
}

export function setLiveFetchRetryBaseDelayMsForTest(ms: number): void {
  retryBaseDelayMs = Math.max(0, ms);
}

function getSafeStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function isValidPayloadShape(v: unknown): v is LiveResortWeatherPayload {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Partial<LiveResortWeatherPayload>;
  return (
    typeof obj.resortId === 'string' &&
    typeof obj.fetchedAtMs === 'number' &&
    Number.isFinite(obj.fetchedAtMs) &&
    typeof obj.sourceLabel === 'string' &&
    Array.isArray(obj.hourlySlots) &&
    obj.hourlySlots.length > 0
  );
}

function hydrateLiveWeatherCacheFromStorage(): number {
  const storage = getSafeStorage();
  if (!storage) return 0;
  try {
    const raw = storage.getItem(LIVE_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return 0;
    let loaded = 0;
    for (const [id, payload] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidPayloadShape(payload) && payload.resortId === id) {
        liveWeatherCache.set(id, payload);
        loaded++;
      }
    }
    return loaded;
  } catch {
    return 0;
  }
}

export function rehydrateLiveWeatherCacheFromStorage(): number {
  return hydrateLiveWeatherCacheFromStorage();
}

function persistLiveWeatherCacheToStorage(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const obj: Record<string, LiveResortWeatherPayload> = {};
    liveWeatherCache.forEach((v, k) => {
      obj[k] = v;
    });
    storage.setItem(LIVE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota / privacy-mode errors cleanly
  }
}

hydrateLiveWeatherCacheFromStorage();

function ensureCacheHydrated(): void {
  if (liveWeatherCache.size === 0) {
    hydrateLiveWeatherCacheFromStorage();
  }
}

function toStaleFallbackPayload(cached: LiveResortWeatherPayload): LiveResortWeatherPayload {
  return {
    ...cached,
    isStaleFallback: true,
    sourceLabel: cached.sourceLabel.includes('(Cached)') ? cached.sourceLabel : `${cached.sourceLabel} (Cached)`,
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const DIRECT_OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
let customWeatherProxyBaseUrl: string | null = null;
let rateLimitCooldownUntilMs = 0;

function readEnvWeatherProxyUrl(): string | null {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const raw = env?.VITE_WEATHER_PROXY_URL?.trim();
    if (!raw) return null;
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function setWeatherProxyBaseUrl(url: string | null): void {
  customWeatherProxyBaseUrl = url ? url.trim().replace(/\/+$/, '') : null;
}

export function resolveWeatherForecastBaseUrl(): string {
  return customWeatherProxyBaseUrl || readEnvWeatherProxyUrl() || DIRECT_OPEN_METEO_FORECAST_URL;
}

export function isWeatherRateLimitCoolingDown(nowMs = Date.now()): boolean {
  return nowMs < rateLimitCooldownUntilMs;
}

function recordRateLimitCooldown(res: Response): void {
  const retryAfter = Number.parseInt(res.headers?.get?.('Retry-After') ?? '', 10);
  const cooldownMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 300_000) : 60_000;
  rateLimitCooldownUntilMs = Math.max(rateLimitCooldownUntilMs, Date.now() + cooldownMs);
}

async function fetchWithBackoff(url: string, signal: AbortSignal, maxRetries = 2): Promise<Response> {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const effectiveRetries = offline ? 0 : maxRetries;
  const attemptFetch = async (targetUrl: string, retries: number): Promise<Response> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(targetUrl, { signal });
        if (res.status === 429) {
          recordRateLimitCooldown(res);
          if (attempt < retries) {
            await sleepAbortable(retryBaseDelayMs * (2 ** attempt), signal);
            continue;
          }
          return res;
        }
        if (res.status >= 500 && attempt < retries) {
          await sleepAbortable(retryBaseDelayMs * (2 ** attempt), signal);
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (signal.aborted || attempt >= retries) {
          throw err;
        }
        await sleepAbortable(retryBaseDelayMs * (2 ** attempt), signal);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Open-Meteo fetch failed');
  };

  const proxyBase = customWeatherProxyBaseUrl || readEnvWeatherProxyUrl();
  const isProxyRequest = Boolean(proxyBase && url.startsWith(proxyBase));
  try {
    const res = await attemptFetch(url, effectiveRetries);
    if (isProxyRequest && res.status >= 500 && !offline) {
      const fallbackUrl = `${DIRECT_OPEN_METEO_FORECAST_URL}${url.slice(proxyBase!.length)}`;
      return await attemptFetch(fallbackUrl, 1);
    }
    return res;
  } catch (err) {
    if (isProxyRequest && !signal.aborted && !offline) {
      const fallbackUrl = `${DIRECT_OPEN_METEO_FORECAST_URL}${url.slice(proxyBase!.length)}`;
      return await attemptFetch(fallbackUrl, 1);
    }
    throw err;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function numAt(arr: Array<number | null> | undefined, idx: number, fallback: number): number {
  if (!arr || idx < 0 || idx >= arr.length) return fallback;
  const v = arr[idx];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Stull (2011) wet-bulb temperature approximation from air temp (°C) and RH (%). */
export function computeWetBulbTempC(t: number, rhRaw: number): number {
  const rh = clamp(rhRaw, 5, 100);
  return (
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035
  );
}

export function buildOpenMeteoResortUrl(resort: ResortProfile): string {
  return buildOpenMeteoBatchUrl([resort]);
}

export function buildOpenMeteoBatchUrl(resorts: ResortProfile[]): string {
  if (resorts.length === 0) {
    throw new Error('At least one resort is required to build a batch Open-Meteo URL');
  }
  const lats: string[] = [];
  const lons: string[] = [];
  const elevs: number[] = [];
  for (const r of resorts) {
    const center = { lat: r.latitudeDeg, lon: r.longitudeDeg };
    const { base, summit } = r.forecastPoints ?? { base: center, summit: center };
    lats.push(base.lat.toFixed(4), summit.lat.toFixed(4));
    lons.push(base.lon.toFixed(4), summit.lon.toFixed(4));
    elevs.push(Math.round(r.baseElevationM), Math.round(r.summitElevationM));
  }
  const params = new URLSearchParams({
    latitude: lats.join(','),
    longitude: lons.join(','),
    elevation: elevs.join(','),
    current:
      'temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,snow_depth,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    hourly:
      'temperature_2m,wet_bulb_temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,snow_depth,freezing_level_height,cloud_cover,visibility,wind_speed_10m,wind_gusts_10m,wind_direction_10m,shortwave_radiation',
    past_days: '1',
    forecast_days: '5',
    timezone: 'auto',
  });
  return `${resolveWeatherForecastBaseUrl()}?${params.toString()}`;
}

function toWeatherTimeMs(localTime: string, block: OpenMeteoBlock, resort: ResortProfile): number {
  const offsetSeconds = block.utc_offset_seconds ?? resort.utcOffsetHours * 3600;
  return Date.parse(localTime.slice(0, 16) + ':00Z') - offsetSeconds * 1000;
}

export function openingStationCutoff(block: OpenMeteoBlock, resort: ResortProfile, localTime: string): number {
  return Math.min(
    toWeatherTimeMs(localTime, block, resort),
    toWeatherTimeMs(`${localTime.slice(0, 10)}T08:00`, block, resort),
  );
}

interface OpeningSurface { wetness: number; crust: number; coldContent?: number }

// Carry liquid water forward chronologically. Cold hours can only refreeze water
// already present, and subsequent snowfall buries the exposed crust.
function openingSurface(hourly: NonNullable<OpenMeteoBlock['hourly']>, end: number): OpeningSurface | undefined {
  if (end < 23) return undefined;
  let wetness = 0;
  let crust = 0;
  let coldContent = 0;
  for (let i = end - 23; i <= end; i++) {
    const temp = hourly.temperature_2m?.[i], rain = hourly.rain?.[i], snow = hourly.snowfall?.[i];
    if (temp == null || rain == null || snow == null || rain < 0 || snow < 0 || ![temp, rain, snow].every(Number.isFinite)) return undefined;
    // Snow retains some of its overnight cooling when air warms quickly at first chair.
    const equilibriumCold = clamp((-temp - 0.5) / 11, 0, 1);
    coldContent += (equilibriumCold - coldContent) * 0.30;
    const melt = Math.max(0, temp) * 0.018;
    const frozen = Math.min(wetness, Math.max(0, -temp) * 0.08);
    const exposed = Math.exp(-Math.max(0, snow) / 6);
    wetness = clamp((wetness * 0.88 + Math.max(0, rain) / 8 + melt - frozen) * exposed, 0, 1);
    crust = clamp((crust + frozen - melt) * exposed, 0, 1);
  }
  return { wetness, crust, coldContent };
}

type HourlyBlock = NonNullable<OpenMeteoBlock['hourly']>;

function alignSummitHours(base: string[], summit: HourlyBlock): HourlyBlock {
  const times = summit.time!;
  if (base.length === times.length && base.every((time, i) => time === times[i])) return summit;
  const byTime = new Map<string, number>();
  for (const [i, time] of times.entries()) byTime.set(time, byTime.has(time) ? -1 : i);
  const indices = base.map(time => byTime.get(time) ?? -1);
  const aligned: HourlyBlock = { time: indices.map(i => times[i] ?? '') };
  for (const key of Object.keys(summit) as (keyof HourlyBlock)[]) {
    if (key !== 'time' && Array.isArray(summit[key])) aligned[key] = indices.map(i => summit[key]![i] ?? null);
  }
  return aligned;
}

function continuousOpening(time: string[], end: number, resort: ResortProfile) {
  if (end < 23) return false;
  const hourMs = 3600000;
  const wall = (at: number) => {
    const local = resortClock(resort.regionId, new Date(at));
    return local.date + 'T' + String(local.hour).padStart(2, '0') + ':00';
  };
  const opening = Date.parse(time[end] + ':00Z');
  if (!Number.isFinite(opening)) return false;
  let at = opening - resort.utcOffsetHours * hourMs;
  at += opening - Date.parse(wall(at) + ':00Z');
  const startAt = at - 23 * hourMs;
  if (wall(startAt) !== time[end - 23]) return false;
  const first = Date.parse(time[end - 23] + ':00Z');
  const uniformOffset = opening - first === 23 * hourMs;
  for (let i = 0; i < 24; i++) {
    const stamp = time[end - 23 + i];
    if (uniformOffset ? Date.parse(stamp + ':00Z') !== first + i * hourMs : stamp !== wall(startAt + i * hourMs)) return false;
  }
  return true;
}

export function parseOpenMeteoResortPayload(
  resort: ResortProfile,
  rawJson: unknown,
  snotel: SnotelReading | null = null,
  targetDate?: string,
  elevationTrial = false,
): LiveResortWeatherPayload {
  if (!Array.isArray(rawJson) || rawJson.length < 2) {
    throw new Error(`Invalid multi-elevation Open-Meteo response for ${resort.id}`);
  }
  const baseObj = rawJson[0] as OpenMeteoBlock;
  const summitObj = rawJson[1] as OpenMeteoBlock;
  const bh = baseObj.hourly;
  if (!bh?.time?.length || !summitObj.hourly?.time?.length) {
    throw new Error(`Missing hourly telemetry arrays for ${resort.id}`);
  }

  const sh = alignSummitHours(bh.time, summitObj.hourly);
  const summitCurrent = summitObj.current?.time === baseObj.current?.time ? summitObj.current : undefined;
  const localTimeIso = baseObj.current?.time ?? bh.time[Math.min(24, bh.time.length - 1)];
  const datePrefix = targetDate ?? localTimeIso.slice(0, 10);
  const timePart = localTimeIso.slice(11, 16);
  const [hhStr = '12', mmStr = '0'] = timePart.split(':');
  const hh = Number.parseInt(hhStr, 10) || 0;
  const mm = Number.parseInt(mmStr, 10) || 0;
  const localHour = hh + mm / 60;

  const currentHourPrefix = `${localTimeIso.slice(0, 10)}T${String(hh).padStart(2, '0')}:00`;
  let nowIdx = bh.time.indexOf(currentHourPrefix);
  if (nowIdx < 0) {
    nowIdx = 0;
    for (let i = 0; i < bh.time.length; i++) if (bh.time[i] <= currentHourPrefix) nowIdx = i;
  }

  // Hour-ending amounts include the current hour and exclude the hour ending 24 hours earlier.
  let past24hSnowCm = 0;
  const startPast = Math.max(0, nowIdx - 23);
  for (let k = startPast; k <= nowIdx; k++) {
    const sfBase = numAt(bh.snowfall, k, 0);
    const sfSum = numAt(sh.snowfall, k, 0);
    past24hSnowCm += Math.max(sfBase, sfSum);
  }
  past24hSnowCm = Math.round(past24hSnowCm * 10) / 10;

  let completeForecast = Boolean(baseObj.current?.time && bh.time[nowIdx] === currentHourPrefix);
  let depthTrendAvailable = true;
  const slots: LiveHourlySlot[] = [];
  for (let hour = 8; hour <= 16; hour++) {
    const stamp = `${datePrefix}T${String(hour).padStart(2, '0')}:00`;
    let idx = bh.time.indexOf(stamp);
    const aligned = idx >= 0 && idx === bh.time.lastIndexOf(stamp) && sh.time![idx] === stamp;
    if (targetDate && !aligned) throw new Error(`Missing requested forecast hour ${stamp}`);
    const hasDepth = aligned && [bh.snow_depth?.[idx], sh.snow_depth?.[idx]].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    depthTrendAvailable &&= hasDepth;
    completeForecast &&= hasDepth && [bh.temperature_2m?.[idx], sh.temperature_2m?.[idx]].every(Number.isFinite) &&
      [bh.snowfall?.[idx], sh.snowfall?.[idx], bh.rain?.[idx], sh.wind_speed_10m?.[idx]]
        .every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    if (idx < 0) {
      idx = clamp(nowIdx + (hour - hh), 0, bh.time.length - 1);
    }

    const baseTempC = numAt(bh.temperature_2m, idx, baseObj.current?.temperature_2m ?? 0);
    const summitTempC = numAt(sh.temperature_2m, idx, summitCurrent?.temperature_2m ?? baseTempC - 6);
    const relativeHumidityPct = clamp(
      numAt(bh.relative_humidity_2m, idx, baseObj.current?.relative_humidity_2m ?? 60),
      5,
      100,
    );
    const wetBulbBaseC = numAt(bh.wet_bulb_temperature_2m, idx, computeWetBulbTempC(baseTempC, relativeHumidityPct));
    const summitRh = clamp(numAt(sh.relative_humidity_2m, idx, relativeHumidityPct), 5, 100);
    const wetBulbSummitC = numAt(sh.wet_bulb_temperature_2m, idx, computeWetBulbTempC(summitTempC, summitRh));

    const sfBase = numAt(bh.snowfall, idx, 0);
    const sfSum = numAt(sh.snowfall, idx, 0);
    const snowfallCmHr = Math.max(0, sfBase, sfSum);
    const rainMmHr = Math.max(0, numAt(bh.rain, idx, 0));

    const baseSnowDepthCm = Math.max(0, Math.round(numAt(bh.snow_depth, idx, baseObj.current?.snow_depth ?? 0.5) * 100));
    const summitSnowDepthCm = Math.max(
      elevationTrial ? 0 : baseSnowDepthCm,
      Math.round(numAt(sh.snow_depth, idx, summitCurrent?.snow_depth ?? 0.8) * 100),
    );
    const freezingLevelM = Math.max(
      0,
      numAt(bh.freezing_level_height, idx, resort.baseElevationM + baseTempC / 0.0065),
    );
    const cloudCover = clamp(numAt(bh.cloud_cover, idx, baseObj.current?.cloud_cover ?? 20) / 100, 0, 1);
    const visibilityKm = clamp(numAt(bh.visibility, idx, 16000) / 1000, 0.2, 25);

    const summitWindKmh = Math.max(0, numAt(sh.wind_speed_10m, idx, summitCurrent?.wind_speed_10m ?? 20));
    const windGustKmh = Math.max(
      summitWindKmh,
      numAt(sh.wind_gusts_10m, idx, summitCurrent?.wind_gusts_10m ?? summitWindKmh * 1.35),
    );
    const windDirectionDeg =
      ((numAt(sh.wind_direction_10m, idx, summitCurrent?.wind_direction_10m ?? 235) % 360) + 360) % 360;
    const shortwaveWm2 = Math.max(0, numAt(sh.shortwave_radiation, idx, 0));

    slots.push({
      hour,
      baseTempC,
      summitTempC,
      relativeHumidityPct,
      wetBulbBaseC,
      wetBulbSummitC,
      snowfallCmHr,
      rainMmHr,
      ...(elevationTrial && [bh.snowfall?.[idx], sh.snowfall?.[idx], bh.rain?.[idx], sh.rain?.[idx]].every(v => typeof v === 'number' && v >= 0 && Number.isFinite(v))
        ? { elevationPrecip: { baseSnow: sfBase, summitSnow: sfSum, baseRain: rainMmHr, summitRain: sh.rain![idx]! } } : {}),
      baseSnowDepthCm,
      summitSnowDepthCm,
      freezingLevelM,
      cloudCover,
      visibilityKm,
      summitWindKmh,
      windGustKmh,
      windDirectionDeg,
      shortwaveWm2,
      ...(elevationTrial && !Number.isFinite(sh.shortwave_radiation?.[idx]) ? { shortwaveMissing: true as const } : {}),
    });
  }

  const settledBaseCm = Math.max(
    0,
    Math.round(
      (baseObj.current?.snow_depth ?? numAt(bh.snow_depth, nowIdx, 0)) * 100,
    ),
  );
  const summitSnowDepthCm = Math.max(
    elevationTrial ? 0 : settledBaseCm,
    Math.round(
      (summitCurrent?.snow_depth ?? numAt(sh.snow_depth, nowIdx, 0)) * 100,
    ),
  );

  const openingIdx = bh.time.indexOf(`${datePrefix}T08:00`);
  const hasOpeningDepth = openingIdx >= 0 && sh.time![openingIdx] === bh.time[openingIdx] &&
    [bh.snow_depth?.[openingIdx], sh.snow_depth?.[openingIdx]].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const contiguous = continuousOpening(bh.time, openingIdx, resort) && sh.time!.slice(openingIdx - 23, openingIdx + 1)
    .every((stamp, i) => stamp === bh.time![openingIdx - 23 + i]);
  const baseSurface = contiguous ? openingSurface(bh, openingIdx) : undefined;
  const summitSurface = contiguous ? openingSurface(sh, openingIdx) : undefined;
  // Planning depends on the overnight accumulation. An absent mountain-hour
  // cannot establish zero snowfall, even with a complete daytime forecast.
  let completeOpeningSnowfall = contiguous;
  let freshBaseCm = 0, freshSummitCm = 0;
  let openingFreshCm = 0;
  // Open-Meteo hourly snowfall is the accumulation ending at the stated hour.
  for (let index = Math.max(0, openingIdx - 23); index <= openingIdx; index++) {
    completeOpeningSnowfall &&= [bh.snowfall?.[index], sh.snowfall?.[index]]
      .every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    const baseSnow = Math.max(0, numAt(bh.snowfall, index, 0));
    const summitSnow = Math.max(0, numAt(sh.snowfall, index, 0));
    openingFreshCm += Math.max(baseSnow, summitSnow);
    freshBaseCm += baseSnow;
    freshSummitCm += summitSnow;
  }
  completeForecast &&= completeOpeningSnowfall;
  const observedMs = snotel?.observedAt ? Date.parse(snotel.observedAt) : NaN;
  const age = openingStationCutoff(baseObj, resort, localTimeIso) - observedMs;
  const depthStation = configuredDepthStation(resort);
  const stationElevation = depthStation?.elevationM;
  let baseDepthCm = slots[0].baseSnowDepthCm;
  let summitDepthCm = slots[0].summitSnowDepthCm;
  let sourceLabel = 'Open-Meteo Multi-Elev';
  let openingAnchor: OpeningDepthAnchor | undefined;
  let stationAdjustmentCm = 0;
  if ((!targetDate || targetDate === localTimeIso.slice(0, 10)) && snotel && depthStation &&
    snotel.triplet === depthStation.id && Number.isFinite(snotel.snowDepthCm) &&
    snotel.snowDepthCm >= 0 && snotel.snowDepthCm < 1500 &&
    stationElevation !== undefined && Number.isFinite(stationElevation) &&
    stationElevation >= resort.baseElevationM && stationElevation <= resort.summitElevationM &&
    age >= 0 && age <= MAX_OPENING_STATION_AGE_MS) {
    const fraction = clamp(
      (stationElevation - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM), 0, 1,
    );
    const modeledDepth = baseDepthCm + fraction * (summitDepthCm - baseDepthCm);
    const adjustment = snotel.snowDepthCm - modeledDepth;
    stationAdjustmentCm = adjustment;
    baseDepthCm = Math.max(0, baseDepthCm + adjustment);
    summitDepthCm = Math.max(0, summitDepthCm + adjustment);
    openingAnchor = { fraction, depthCm: snotel.snowDepthCm };
    sourceLabel = depthStation.provider === 'SNOTEL'
      ? `Open-Meteo + SNOTEL ${snotel.triplet.split(':')[0]}`
      : `Open-Meteo + ${depthStation.provider} ${snotel.triplet}`;
  } else {
    snotel = null;
  }

  // Extract tomorrow's ski window (08:00-16:00) from the same forecast_days=2 payload when available.
  let tomorrow: LiveNextDayForecast | undefined;
  if (!targetDate && !elevationTrial) {
    const nextDate = shiftDateIso(datePrefix, 1);
    const nextSlots: LiveHourlySlot[] = [];
    let nextComplete = true;
    for (let hour = 8; hour <= 16; hour++) {
      const stamp = `${nextDate}T${String(hour).padStart(2, '0')}:00`;
      const idx = bh.time.indexOf(stamp);
      if (idx < 0 || sh.time![idx] !== stamp) {
        nextComplete = false;
        break;
      }
      const bTemp = numAt(bh.temperature_2m, idx, 0);
      const sTemp = numAt(sh.temperature_2m, idx, bTemp - 6);
      const rh = clamp(numAt(bh.relative_humidity_2m, idx, 60), 5, 100);
      const sRh = clamp(numAt(sh.relative_humidity_2m, idx, rh), 5, 100);
      const sf = Math.max(0, numAt(bh.snowfall, idx, 0), numAt(sh.snowfall, idx, 0));
      const rain = Math.max(0, numAt(bh.rain, idx, 0));
      const bDepth = Math.max(0, Math.round(numAt(bh.snow_depth, idx, 0.5) * 100));
      const sDepth = Math.max(bDepth, Math.round(numAt(sh.snow_depth, idx, 0.8) * 100));
      const wind = Math.max(0, numAt(sh.wind_speed_10m, idx, 20));
      nextSlots.push({
        hour,
        baseTempC: bTemp,
        summitTempC: sTemp,
        relativeHumidityPct: rh,
        wetBulbBaseC: numAt(bh.wet_bulb_temperature_2m, idx, computeWetBulbTempC(bTemp, rh)),
        wetBulbSummitC: numAt(sh.wet_bulb_temperature_2m, idx, computeWetBulbTempC(sTemp, sRh)),
        snowfallCmHr: sf,
        rainMmHr: rain,
        baseSnowDepthCm: bDepth,
        summitSnowDepthCm: sDepth,
        freezingLevelM: Math.max(0, numAt(bh.freezing_level_height, idx, resort.baseElevationM + bTemp / 0.0065)),
        cloudCover: clamp(numAt(bh.cloud_cover, idx, 20) / 100, 0, 1),
        visibilityKm: clamp(numAt(bh.visibility, idx, 16000) / 1000, 0.2, 25),
        summitWindKmh: wind,
        windGustKmh: Math.max(wind, numAt(sh.wind_gusts_10m, idx, wind * 1.35)),
        windDirectionDeg: ((numAt(sh.wind_direction_10m, idx, 235) % 360) + 360) % 360,
        shortwaveWm2: Math.max(0, numAt(sh.shortwave_radiation, idx, 0)),
      });
    }
    if (nextComplete && nextSlots.length === 9) {
      const nextOpenIdx = bh.time.indexOf(`${nextDate}T08:00`);
      let nextFreshCm = 0;
      for (let k = Math.max(0, nextOpenIdx - 23); k <= nextOpenIdx; k++) {
        nextFreshCm += Math.max(0, numAt(bh.snowfall, k, 0), numAt(sh.snowfall, k, 0));
      }
      const nextContiguous = nextOpenIdx >= 23 && continuousOpening(bh.time, nextOpenIdx, resort);
      const nextBaseSurf = nextContiguous ? openingSurface(bh, nextOpenIdx) : undefined;
      const nextSumSurf = nextContiguous ? openingSurface(sh, nextOpenIdx) : undefined;
      const nextBaseDepth = Math.max(0, Math.round(nextSlots[0].baseSnowDepthCm + stationAdjustmentCm));
      const nextSumDepth = Math.max(nextBaseDepth, Math.round(nextSlots[0].summitSnowDepthCm + stationAdjustmentCm));
      tomorrow = {
        forecastDate: nextDate,
        openingSurface: nextBaseSurf && nextSumSurf ? { base: nextBaseSurf, summit: nextSumSurf } : undefined,
        openingSnowpack: {
          baseDepthCm: nextBaseDepth,
          summitDepthCm: nextSumDepth,
          freshSnowCm: Math.round(nextFreshCm * 10) / 10,
        },
        hourlySlots: nextSlots,
      };
    }
  }

  // Extract compact 5-day storm & powder outlook (Today through Day +4) from the same forecast_days=5 payload.
  const dailyOutlook: LiveDailyOutlookDay[] = [];
  if (!targetDate && !elevationTrial) {
    const tempBiasC = getResortTempBiasOffset(resort.id);
    for (let dayOffset = 0; dayOffset < 5; dayOffset++) {
      const dStr = shiftDateIso(datePrefix, dayOffset);
      const idx08 = bh.time.indexOf(`${dStr}T08:00`);
      const idx16 = bh.time.indexOf(`${dStr}T16:00`);
      if (idx08 < 0 || idx16 < idx08 || idx16 >= bh.time.length) break;
      const winStart = Math.max(0, idx16 - 23);
      let freshSnowCm = 0;
      let rainMm = 0;
      for (let k = winStart; k <= idx16; k++) {
        freshSnowCm += Math.max(0, numAt(bh.snowfall, k, 0), numAt(sh.snowfall, k, 0));
        rainMm += Math.max(0, numAt(bh.rain, k, 0));
      }
      let skiHoursSnowCm = 0;
      let baseTempMinC = Infinity;
      let baseTempMaxC = -Infinity;
      let summitTempMaxC = -Infinity;
      let maxWindKmh = 0;
      let maxGustKmh = 0;
      let cloudSum = 0;
      let minFreezingM = Infinity;
      let maxFreezingM = 0;
      let count = 0;
      for (let k = idx08; k <= idx16; k++) {
        const bT = numAt(bh.temperature_2m, k, 0) + tempBiasC;
        const sT = numAt(sh.temperature_2m, k, bT - 6) + tempBiasC;
        const wind = Math.max(0, numAt(sh.wind_speed_10m, k, 18));
        const gust = Math.max(wind, numAt(sh.wind_gusts_10m, k, wind * 1.32));
        const fl = Math.max(0, numAt(bh.freezing_level_height, k, resort.baseElevationM + bT / 0.0065));
        skiHoursSnowCm += Math.max(0, numAt(bh.snowfall, k, 0), numAt(sh.snowfall, k, 0));
        if (bT < baseTempMinC) baseTempMinC = bT;
        if (bT > baseTempMaxC) baseTempMaxC = bT;
        if (sT > summitTempMaxC) summitTempMaxC = sT;
        if (wind > maxWindKmh) maxWindKmh = wind;
        if (gust > maxGustKmh) maxGustKmh = gust;
        if (fl < minFreezingM) minFreezingM = fl;
        if (fl > maxFreezingM) maxFreezingM = fl;
        cloudSum += clamp(numAt(bh.cloud_cover, k, 25) / 100, 0, 1);
        count++;
      }
      if (count === 0) continue;
      const avgCloudCover = Number((cloudSum / count).toFixed(2));
      const windHoldRisk: LiveDailyOutlookDay['windHoldRisk'] =
        maxWindKmh >= 65 || maxGustKmh >= 85
          ? 'high'
          : maxWindKmh >= 48 || maxGustKmh >= 65
            ? 'moderate'
            : 'low';
      const freshR = Math.round(freshSnowCm * 10) / 10;
      const rainR = Math.round(rainMm * 10) / 10;
      const snowBonus = clamp(freshR / 10, 0, 2.3);
      const rainPen = rainR >= 1 ? clamp(rainR * 0.45, 0.6, 3.2) : 0;
      const warmPen = baseTempMaxC > 3 ? clamp((baseTempMaxC - 3) * 0.35, 0, 2.2) : 0;
      const coldPen = summitTempMaxC < -20 ? clamp((-20 - summitTempMaxC) * 0.14, 0, 1.2) : 0;
      const windPen =
        windHoldRisk === 'high'
          ? 2.8
          : windHoldRisk === 'moderate'
            ? 1.1
            : clamp((maxWindKmh - 26) * 0.04, 0, 0.6);
      const sunBonus = freshR < 3 && avgCloudCover < 0.35 ? 0.55 : avgCloudCover > 0.85 && freshR < 2 ? -0.35 : 0;
      const outlookScore = Number(
        clamp(7.5 + snowBonus + sunBonus - rainPen - warmPen - coldPen - windPen, 1.5, 9.9).toFixed(1),
      );
      dailyOutlook.push({
        date: dStr,
        freshSnowCm: freshR,
        skiHoursSnowCm: Math.round(skiHoursSnowCm * 10) / 10,
        rainMm: rainR,
        baseTempMinC: Number(baseTempMinC.toFixed(1)),
        baseTempMaxC: Number(baseTempMaxC.toFixed(1)),
        summitTempMaxC: Number(summitTempMaxC.toFixed(1)),
        maxWindKmh: Math.round(maxWindKmh),
        maxGustKmh: Math.round(maxGustKmh),
        avgCloudCover,
        minFreezingM: Math.round(minFreezingM),
        maxFreezingM: Math.round(maxFreezingM),
        windHoldRisk,
        outlookScore,
      });
    }
  }

  if (elevationTrial && (!completeForecast || !baseSurface || !summitSurface || slots.some(slot => !slot.elevationPrecip))) {
    throw new Error('Incomplete elevation weather for ' + resort.id + ' on ' + datePrefix);
  }
  const currentBaseTempC = baseObj.current?.temperature_2m ?? numAt(bh.temperature_2m, nowIdx, 0);
  const currentSummitTempC = summitCurrent?.temperature_2m ?? numAt(sh.temperature_2m, nowIdx, currentBaseTempC - 6);
  const currentRhPct = clamp(
    baseObj.current?.relative_humidity_2m ?? numAt(bh.relative_humidity_2m, nowIdx, 60),
    5,
    100,
  );
  const currentWindKmh = Math.max(0, summitCurrent?.wind_speed_10m ?? numAt(sh.wind_speed_10m, nowIdx, 20));
  const currentWindGustKmh = Math.max(
    currentWindKmh,
    summitCurrent?.wind_gusts_10m ?? numAt(sh.wind_gusts_10m, nowIdx, currentWindKmh * 1.35),
  );
  const currentWindDirDeg =
    ((summitCurrent?.wind_direction_10m ?? numAt(sh.wind_direction_10m, nowIdx, 235)) % 360 + 360) % 360;
  const currentVisibilityKm = clamp(numAt(bh.visibility, nowIdx, 16000) / 1000, 0.2, 25);

  return {
    resortId: resort.id,
    fetchedAtMs: Date.now(),
    forecastDate: datePrefix,
    completeForecast: completeForecast && Boolean(baseSurface && summitSurface),
    depthTrendAvailable,
    ...(elevationTrial ? { elevationWeather: { freshBaseCm, freshSummitCm } } : {}),
    ...(!completeOpeningSnowfall && { openingSnowfallIncomplete:true as const }),
    openingSurface: baseSurface && summitSurface ? { base: baseSurface, summit: summitSurface } : undefined,
    localTimeIso,
    localHour,
    sourceLabel,
    snotel,
    openingSnowpack: { baseDepthCm, summitDepthCm, freshSnowCm: openingFreshCm,
      ...(openingAnchor ? { anchor: openingAnchor } : {}),
      source: snotel ? { kind: 'station', name: snotel.stationName, observedAt: snotel.observedAt! }
        : hasOpeningDepth ? { kind: 'weather', forecastTimeLocal: baseObj.current?.time } : { kind: 'fallback' } },
    settledBaseCm,
    summitSnowDepthCm,
    past24hSnowCm,
    currentBaseTempC,
    currentSummitTempC,
    currentRhPct,
    currentWindKmh,
    currentWindGustKmh,
    currentWindDirDeg,
    currentVisibilityKm,
    hourlySlots: slots,
    ...(tomorrow ? { tomorrow } : {}),
    ...(dailyOutlook.length >= 2 ? { dailyOutlook } : {}),
  };
}

/** Project a multi-day live weather payload onto today's or tomorrow's 08:00-16:00 ski window. */
export function projectLiveFeedToDay(
  feed: LiveResortWeatherPayload,
  day: ForecastDay,
): LiveResortWeatherPayload {
  if (day !== 'tomorrow' || !feed.tomorrow?.hourlySlots?.length) {
    return feed.targetDay === 'tomorrow' ? { ...feed, targetDay: 'today' } : feed;
  }
  const next = feed.tomorrow;
  const morning = next.hourlySlots[1] ?? next.hourlySlots[0];
  const openingAnchor = feed.openingSnowpack?.anchor;
  const anchorDepthDelta = next.openingSnowpack.baseDepthCm - (feed.openingSnowpack?.baseDepthCm ?? feed.settledBaseCm);
  return {
    ...feed,
    targetDay: 'tomorrow',
    forecastDate: next.forecastDate,
    publication: undefined,
    operations: undefined,
    openingGrooming: undefined,
    openingSurface: next.openingSurface ?? feed.openingSurface,
    openingSnowpack: {
      source: feed.openingSnowpack?.source,
      baseDepthCm: next.openingSnowpack.baseDepthCm,
      summitDepthCm: next.openingSnowpack.summitDepthCm,
      freshSnowCm: next.openingSnowpack.freshSnowCm,
      ...(openingAnchor ? { anchor: { ...openingAnchor, depthCm: Math.max(0, Math.round(openingAnchor.depthCm + anchorDepthDelta)) } } : {}),
    },
    settledBaseCm: next.openingSnowpack.baseDepthCm,
    summitSnowDepthCm: next.openingSnowpack.summitDepthCm,
    past24hSnowCm: next.openingSnowpack.freshSnowCm,
    currentBaseTempC: morning.baseTempC,
    currentSummitTempC: morning.summitTempC,
    currentRhPct: morning.relativeHumidityPct,
    currentWindKmh: morning.summitWindKmh,
    currentWindGustKmh: morning.windGustKmh,
    currentWindDirDeg: morning.windDirectionDeg,
    currentVisibilityKm: morning.visibilityKm,
    hourlySlots: next.hourlySlots,
  };
}

// Promoted from 31-day prospective japan-jma-depth-v1 validation (521 h: 5.38 -> 1.20 cm MAE).
const PROMOTED_JMA_DEPTH_STATIONS: Record<string, DepthStationSpec> = {
  'niseko-jp': { provider: 'JMA', id: '16286', name: 'Kimobetsu', elevationM: 264 },
  'furano-jp': { provider: 'JMA', id: '12691', name: 'Ikutora', elevationM: 350 },
  'rusutsu-jp': { provider: 'JMA', id: '16281', name: 'Makkari', elevationM: 440 },
};

export function configuredDepthStation(resort: ResortProfile): DepthStationSpec | undefined {
  if (resort.snotelTriplet) {
    if (resort.snotelElevationM === undefined || !Number.isFinite(resort.snotelElevationM)) return undefined;
    return {
      provider: 'SNOTEL',
      id: resort.snotelTriplet,
      name: resort.snotelName ?? resort.snotelTriplet,
      elevationM: resort.snotelElevationM,
    };
  }
  return resort.depthStation ?? PROMOTED_JMA_DEPTH_STATIONS[resort.id];
}

function shiftDateIso(dateIso: string, daysDelta: number): string {
  const [y, m, d] = dateIso.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + daysDelta));
  return dt.toISOString().slice(0, 10);
}

export interface AwdbStationPayload {
  stationTriplet?: string;
  data?: Array<{
    stationElement?: { elementCode?: string; storedUnitCode?: string; ordinal?: number; durationName?: string };
    values?: Array<{ date?: string; value?: number | null; qcFlag?: string }>;
  }>;
}

export function parseSnotelPayload(
  resort: ResortProfile,
  json: AwdbStationPayload[],
  cutoffMs: number,
): SnotelReading | null {
  if (!resort.snotelTriplet || !Array.isArray(json)) return null;
  const elements = json.find(station => station.stationTriplet === resort.snotelTriplet)?.data;
  if (!Array.isArray(elements) || elements.length === 0) return null;

  const depths = new Map<number, { value: number; date: string }>();
  const waterEquivalents = new Map<number, number>();
  const offsetHours = resort.snotelUtcOffsetHours ?? SNOTEL_DATA_UTC_OFFSET_HOURS;
  for (const el of elements) {
    const sensor = el.stationElement;
    if (sensor?.ordinal !== 1 || sensor.durationName !== 'HOURLY' || sensor.storedUnitCode !== 'in') continue;
    const code = sensor.elementCode;
    const vals = el.values;
    for (const { date, value, qcFlag } of vals ?? []) {
      if (qcFlag === 'S' || qcFlag === 'M') continue;
      if (!date || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 400) continue;
      const observedMs = stationHourMs(date, offsetHours);
      if (!Number.isFinite(observedMs) || observedMs > cutoffMs) continue;
      if (code === 'SNWD') depths.set(observedMs, { value, date });
      if (code === 'WTEQ') waterEquivalents.set(observedMs, value);
    }
  }
  const latestMs = Math.max(...depths.keys());
  const depth = depths.get(latestMs);
  if (!depth) return null;
  const wteqIn = waterEquivalents.get(latestMs);
  const snowDepthCm = depth.value * 2.54;
  const sweMm = wteqIn !== undefined ? Math.round(wteqIn * 25.4) : undefined;
  const densityPct =
    sweMm !== undefined && snowDepthCm > 2 ? Math.round((sweMm / (snowDepthCm * 10)) * 100) : undefined;

  return {
    triplet: resort.snotelTriplet,
    stationName: resort.snotelName ?? resort.snotelTriplet,
    snowDepthCm,
    sweMm,
    densityPct,
    observedDate: depth.date,
    observedAt: new Date(latestMs).toISOString(),
  };
}

export async function fetchSnotelTelemetry(
  resort: ResortProfile,
  anchorDateIso: string,
  cutoffMs = Date.now(),
  options?: { timeoutMs?: number; request?: typeof fetch },
): Promise<SnotelReading | null> {
  if (!resort.snotelTriplet) return null;
  const timeoutMs = options?.timeoutMs ?? 3200;
  const request = options?.request ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const beginDate = shiftDateIso(anchorDateIso, -2);
    const endDate = shiftDateIso(anchorDateIso, 1);
    const url =
      `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data` +
      `?stationTriplets=${encodeURIComponent(resort.snotelTriplet)}` +
      `&elements=SNWD,WTEQ&duration=HOURLY&beginDate=${beginDate}&endDate=${endDate}&periodRef=END&returnFlags=true&returnSuspectData=false`;
    const res = await request(url, { signal: controller.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as AwdbStationPayload[];
    return parseSnotelPayload(resort, json, cutoffMs);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchStationForWeather(resort: ResortProfile, block?: OpenMeteoBlock): Promise<SnotelReading | null> {
  const times = block?.hourly?.time;
  const time = block?.current?.time ?? times?.[Math.min(24, times.length - 1)];
  if (!block || !time) return Promise.resolve(null);
  const cutoff = Math.min(Date.now(), openingStationCutoff(block, resort, time));
  if (!Number.isFinite(cutoff)) return Promise.resolve(null);
  return fetchSnotelTelemetry(resort, time.slice(0, 10), cutoff);
}

async function fetchSingleResortFromNetwork(resort: ResortProfile): Promise<LiveResortWeatherPayload> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const omRes = await fetchWithBackoff(buildOpenMeteoResortUrl(resort), controller.signal);
    if (!omRes.ok) {
      throw new Error(`Open-Meteo HTTP ${omRes.status} for ${resort.id}`);
    }
    const rawJson = await omRes.json();
    const snotel = await fetchStationForWeather(resort, Array.isArray(rawJson) ? rawJson[0] : undefined);
    const parsed = parseOpenMeteoResortPayload(resort, rawJson, snotel);
    storeLiveWeather({ [resort.id]: parsed });
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function triggerBackgroundRevalidateSingle(resort: ResortProfile): void {
  if (inFlightRevalidations.has(resort.id) || isWeatherRateLimitCoolingDown()) return;
  const task = fetchSingleResortFromNetwork(resort)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      inFlightRevalidations.delete(resort.id);
    });
  inFlightRevalidations.set(resort.id, task);
}

export async function fetchLiveResortWeather(
  resort: ResortProfile,
  forceRefresh = false,
): Promise<LiveResortWeatherPayload> {
  ensureCacheHydrated();
  const cached = getWeatherCacheForResort(resort);
  const ageMs = cached ? Date.now() - cached.fetchedAtMs : Infinity;
  if (!forceRefresh && cached) {
    if (ageMs < LIVE_CACHE_TTL_MS) {
      return cached;
    }
    triggerBackgroundRevalidateSingle(resort);
    return toStaleFallbackPayload(cached);
  }

  try {
    return await fetchSingleResortFromNetwork(resort);
  } catch (err) {
    if (cached) {
      return toStaleFallbackPayload(cached);
    }
    throw err;
  }
}

export function parseOpenMeteoBatchPayload(
  resorts: ResortProfile[],
  rawJson: unknown,
  snotelsByResort: Record<string, SnotelReading | null> = {},
): Record<string, LiveResortWeatherPayload> {
  if (!Array.isArray(rawJson) || rawJson.length < resorts.length * 2) {
    throw new Error(`Invalid batch Open-Meteo response (expected ${resorts.length * 2} blocks)`);
  }
  const out: Record<string, LiveResortWeatherPayload> = {};
  for (let i = 0; i < resorts.length; i++) {
    const resort = resorts[i];
    const pair = [rawJson[i * 2], rawJson[i * 2 + 1]];
    out[resort.id] = parseOpenMeteoResortPayload(resort, pair, snotelsByResort[resort.id] ?? null);
  }
  return out;
}

async function fetchBatchResortsFromNetwork(
  resorts: ResortProfile[],
): Promise<Record<string, LiveResortWeatherPayload>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  try {
    const omRes = await fetchWithBackoff(buildOpenMeteoBatchUrl(resorts), controller.signal);
    if (!omRes.ok) {
      throw new Error(`Open-Meteo Batch HTTP ${omRes.status}`);
    }
    const rawJson = await omRes.json();
    const snotelsByResort: Record<string, SnotelReading | null> = {};
    await Promise.allSettled(
      resorts.map(async (resort, index) => {
        if (!resort.snotelTriplet) return;
        snotelsByResort[resort.id] = await fetchStationForWeather(resort, Array.isArray(rawJson) ? rawJson[index * 2] : undefined);
      }),
    );

    const parsed = parseOpenMeteoBatchPayload(resorts, rawJson, snotelsByResort);
    storeLiveWeather(parsed);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function triggerBackgroundRevalidateBatch(resorts: ResortProfile[]): void {
  if (isWeatherRateLimitCoolingDown()) return;
  const pending = resorts.filter((r) => !inFlightRevalidations.has(r.id));
  if (pending.length === 0) return;
  if (pending.length === 1) {
    triggerBackgroundRevalidateSingle(pending[0]);
    return;
  }
  const job = fetchBatchResortsFromNetwork(pending)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      for (const r of pending) {
        inFlightRevalidations.delete(r.id);
      }
    });
  for (const r of pending) {
    inFlightRevalidations.set(r.id, job);
  }
}

export async function fetchLiveResortsBatch(
  resorts: ResortProfile[],
  forceRefresh = false,
): Promise<Record<string, LiveResortWeatherPayload>> {
  ensureCacheHydrated();
  const result: Record<string, LiveResortWeatherPayload> = {};
  const uncached: ResortProfile[] = [];
  const staleToRevalidate: ResortProfile[] = [];
  const now = Date.now();
  for (const r of resorts) {
    const cached = getWeatherCacheForResort(r);
    if (!forceRefresh && cached) {
      if (now - cached.fetchedAtMs >= LIVE_CACHE_TTL_MS) {
        result[r.id] = toStaleFallbackPayload(cached);
        staleToRevalidate.push(r);
      } else {
        result[r.id] = cached;
      }
    } else {
      uncached.push(r);
    }
  }
  if (staleToRevalidate.length > 0) {
    triggerBackgroundRevalidateBatch(staleToRevalidate);
  }
  if (uncached.length === 0) return result;
  if (uncached.length === 1) {
    result[uncached[0].id] = await fetchLiveResortWeather(uncached[0], forceRefresh);
    return result;
  }

  try {
    const parsed = await fetchBatchResortsFromNetwork(uncached);
    Object.assign(result, parsed);
    return result;
  } catch (err) {
    // If the combined batch failed for a non-rate-limit reason, salvage healthy resorts individually.
    if (!isWeatherRateLimitCoolingDown() && uncached.length <= 6) {
      const settled = await Promise.allSettled(
        uncached.map(async (r) => [r.id, await fetchSingleResortFromNetwork(r)] as const),
      );
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          result[item.value[0]] = item.value[1];
        }
      }
    }
    let anyMissing = false;
    for (const r of uncached) {
      if (result[r.id]) continue;
      const cached = getWeatherCacheForResort(r);
      if (cached) {
        result[r.id] = toStaleFallbackPayload(cached);
      } else {
        anyMissing = true;
      }
    }
    if (!anyMissing || Object.keys(result).length > 0) return result;
    throw err;
  }
}

function getWeatherCacheForResort(resort: ResortProfile): LiveResortWeatherPayload | undefined {
  const cached = liveWeatherCache.get(resort.id);
  if (cached?.snotel && cached.snotel.triplet !== resort.snotelTriplet) {
    liveWeatherCache.delete(resort.id);
    return undefined;
  }
  return cached;
}

export function getCachedLiveResortWeather(resortId: string): LiveResortWeatherPayload | null {
  ensureCacheHydrated();
  return liveWeatherCache.get(resortId) ?? null;
}

export function clearLiveWeatherCache(clearStorage = true): void {
  liveWeatherCache.clear();
  inFlightRevalidations.clear();
  rateLimitCooldownUntilMs = 0;
  if (clearStorage) {
    const storage = getSafeStorage();
    try {
      storage?.removeItem(LIVE_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors
    }
  }
}

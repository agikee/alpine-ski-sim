import type { HourlyWeatherPoint, ResortProfile } from './types.ts';
import type { OperationsObservation } from './forecastTrust.ts';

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
}

export interface LiveResortWeatherPayload {
  resortId: string;
  fetchedAtMs: number;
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
  completeForecast?: boolean;
  depthTrendAvailable?: boolean;
  operations?: OperationsObservation;
  openingGrooming?: OperationsObservation;
  openingSurface?: { base: OpeningSurface; summit: OpeningSurface };
  snotel: SnotelReading | null;
  openingSnowpack?: {
    baseDepthCm: number;
    summitDepthCm: number;
    freshSnowCm: number;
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
const SNOTEL_STANDARD_OFFSET = '-08:00';
const MAX_OPENING_STATION_AGE_MS = 12 * 3_600_000;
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
      if (isValidPayloadShape(payload)) {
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
    const res = await attemptFetch(url, maxRetries);
    if (isProxyRequest && res.status >= 500) {
      const fallbackUrl = `${DIRECT_OPEN_METEO_FORECAST_URL}${url.slice(proxyBase!.length)}`;
      return await attemptFetch(fallbackUrl, 1);
    }
    return res;
  } catch (err) {
    if (isProxyRequest && !signal.aborted) {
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
    forecast_days: '2',
    timezone: 'auto',
  });
  return `${resolveWeatherForecastBaseUrl()}?${params.toString()}`;
}

function toWeatherTimeMs(localTime: string, block: OpenMeteoBlock, resort: ResortProfile): number {
  const offsetSeconds = block.utc_offset_seconds ?? resort.utcOffsetHours * 3600;
  return Date.parse(localTime.slice(0, 16) + ':00Z') - offsetSeconds * 1000;
}

function openingStationCutoff(block: OpenMeteoBlock, resort: ResortProfile, localTime: string): number {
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
    if (temp == null || rain == null || snow == null || ![temp, rain, snow].every(Number.isFinite)) return undefined;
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

export function parseOpenMeteoResortPayload(
  resort: ResortProfile,
  rawJson: unknown,
  snotel: SnotelReading | null = null,
  targetDate?: string,
): LiveResortWeatherPayload {
  if (!Array.isArray(rawJson) || rawJson.length < 2) {
    throw new Error(`Invalid multi-elevation Open-Meteo response for ${resort.id}`);
  }
  const baseObj = rawJson[0] as OpenMeteoBlock;
  const summitObj = rawJson[1] as OpenMeteoBlock;
  const bh = baseObj.hourly;
  const sh = summitObj.hourly;
  if (!bh?.time?.length || !sh?.time?.length) {
    throw new Error(`Missing hourly telemetry arrays for ${resort.id}`);
  }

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
    nowIdx = Math.min(24, bh.time.length - 1);
  }

  // Compute past 24h mountain new snow total (cm) prior to current local hour
  let past24hSnowCm = 0;
  const startPast = Math.max(0, nowIdx - 24);
  for (let k = startPast; k < nowIdx; k++) {
    const sfBase = numAt(bh.snowfall, k, 0);
    const sfSum = numAt(sh.snowfall, k, 0);
    past24hSnowCm += Math.max(sfBase, sfSum);
  }
  past24hSnowCm = Math.round(past24hSnowCm * 10) / 10;

  let completeForecast = Boolean(baseObj.current?.time);
  let depthTrendAvailable = true;
  const slots: LiveHourlySlot[] = [];
  for (let hour = 8; hour <= 16; hour++) {
    const stamp = `${datePrefix}T${String(hour).padStart(2, '0')}:00`;
    let idx = bh.time.indexOf(stamp);
    const aligned = idx >= 0 && sh.time[idx] === stamp;
    if (targetDate && !aligned) throw new Error(`Missing requested forecast hour ${stamp}`);
    const hasDepth = aligned && [bh.snow_depth?.[idx], sh.snow_depth?.[idx]].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    depthTrendAvailable &&= hasDepth;
    completeForecast &&= hasDepth && [bh.temperature_2m?.[idx], sh.temperature_2m?.[idx],
      bh.snowfall?.[idx], sh.snowfall?.[idx], bh.rain?.[idx], sh.wind_speed_10m?.[idx]].every(Number.isFinite);
    if (idx < 0) {
      idx = clamp(nowIdx + (hour - hh), 0, bh.time.length - 1);
    }

    const baseTempC = numAt(bh.temperature_2m, idx, baseObj.current?.temperature_2m ?? 0);
    const summitTempC = numAt(sh.temperature_2m, idx, summitObj.current?.temperature_2m ?? baseTempC - 6);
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
      baseSnowDepthCm,
      Math.round(numAt(sh.snow_depth, idx, summitObj.current?.snow_depth ?? 0.8) * 100),
    );
    const freezingLevelM = Math.max(
      0,
      numAt(bh.freezing_level_height, idx, resort.baseElevationM + baseTempC / 0.0065),
    );
    const cloudCover = clamp(numAt(bh.cloud_cover, idx, baseObj.current?.cloud_cover ?? 20) / 100, 0, 1);
    const visibilityKm = clamp(numAt(bh.visibility, idx, 16000) / 1000, 0.2, 25);

    const summitWindKmh = Math.max(0, numAt(sh.wind_speed_10m, idx, summitObj.current?.wind_speed_10m ?? 20));
    const windGustKmh = Math.max(
      summitWindKmh,
      numAt(sh.wind_gusts_10m, idx, summitObj.current?.wind_gusts_10m ?? summitWindKmh * 1.35),
    );
    const windDirectionDeg =
      ((numAt(sh.wind_direction_10m, idx, summitObj.current?.wind_direction_10m ?? 235) % 360) + 360) % 360;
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
      baseSnowDepthCm,
      summitSnowDepthCm,
      freezingLevelM,
      cloudCover,
      visibilityKm,
      summitWindKmh,
      windGustKmh,
      windDirectionDeg,
      shortwaveWm2,
    });
  }

  const settledBaseCm = Math.max(
    0,
    Math.round(
      (baseObj.current?.snow_depth ?? numAt(bh.snow_depth, nowIdx, 0)) * 100,
    ),
  );
  const summitSnowDepthCm = Math.max(
    settledBaseCm,
    Math.round(
      (summitObj.current?.snow_depth ?? numAt(sh.snow_depth, nowIdx, 0)) * 100,
    ),
  );

  const openingIdx = bh.time.indexOf(`${datePrefix}T08:00`);
  const baseSurface = openingSurface(bh, openingIdx);
  const summitSurface = openingSurface(sh, openingIdx);
  let openingFreshCm = 0;
  // Open-Meteo hourly snowfall is the accumulation ending at the stated hour.
  for (let index = Math.max(0, openingIdx - 23); index <= openingIdx; index++) {
    openingFreshCm += Math.max(0, numAt(bh.snowfall, index, 0), numAt(sh.snowfall, index, 0));
  }
  const observedMs = snotel?.observedAt ? Date.parse(snotel.observedAt) : NaN;
  const age = openingStationCutoff(baseObj, resort, localTimeIso) - observedMs;
  const stationElevation = resort.snotelElevationM;
  let baseDepthCm = slots[0].baseSnowDepthCm;
  let summitDepthCm = slots[0].summitSnowDepthCm;
  let sourceLabel = 'Open-Meteo Multi-Elev';
  if ((!targetDate || targetDate === localTimeIso.slice(0, 10)) && snotel && snotel.triplet === resort.snotelTriplet && Number.isFinite(snotel.snowDepthCm) &&
    snotel.snowDepthCm >= 0 && stationElevation !== undefined && Number.isFinite(stationElevation) &&
    age >= 0 && age <= MAX_OPENING_STATION_AGE_MS) {
    const fraction = clamp(
      (stationElevation - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM), 0, 1,
    );
    const modeledDepth = baseDepthCm + fraction * (summitDepthCm - baseDepthCm);
    const adjustment = snotel.snowDepthCm - modeledDepth;
    baseDepthCm = Math.max(0, baseDepthCm + adjustment);
    summitDepthCm = Math.max(0, summitDepthCm + adjustment);
    sourceLabel = `Open-Meteo + SNOTEL ${snotel.triplet.split(':')[0]}`;
  } else {
    snotel = null;
  }

  const currentBaseTempC = baseObj.current?.temperature_2m ?? numAt(bh.temperature_2m, nowIdx, 0);
  const currentSummitTempC = summitObj.current?.temperature_2m ?? numAt(sh.temperature_2m, nowIdx, currentBaseTempC - 6);
  const currentRhPct = clamp(
    baseObj.current?.relative_humidity_2m ?? numAt(bh.relative_humidity_2m, nowIdx, 60),
    5,
    100,
  );
  const currentWindKmh = Math.max(0, summitObj.current?.wind_speed_10m ?? numAt(sh.wind_speed_10m, nowIdx, 20));
  const currentWindGustKmh = Math.max(
    currentWindKmh,
    summitObj.current?.wind_gusts_10m ?? numAt(sh.wind_gusts_10m, nowIdx, currentWindKmh * 1.35),
  );
  const currentWindDirDeg =
    ((summitObj.current?.wind_direction_10m ?? numAt(sh.wind_direction_10m, nowIdx, 235)) % 360 + 360) % 360;
  const currentVisibilityKm = clamp(numAt(bh.visibility, nowIdx, 16000) / 1000, 0.2, 25);

  return {
    resortId: resort.id,
    fetchedAtMs: Date.now(),
    forecastDate: datePrefix,
    completeForecast: completeForecast && Boolean(baseSurface && summitSurface),
    depthTrendAvailable,
    openingSurface: baseSurface && summitSurface ? { base: baseSurface, summit: summitSurface } : undefined,
    localTimeIso,
    localHour,
    sourceLabel,
    snotel,
    openingSnowpack: { baseDepthCm, summitDepthCm, freshSnowCm: openingFreshCm },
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
  };
}

function shiftDateIso(dateIso: string, daysDelta: number): string {
  const [y, m, d] = dateIso.split('-').map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + daysDelta));
  return dt.toISOString().slice(0, 10);
}

export async function fetchSnotelTelemetry(
  resort: ResortProfile,
  anchorDateIso: string,
  cutoffMs = Date.now(),
): Promise<SnotelReading | null> {
  if (!resort.snotelTriplet) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3200);
  try {
    const beginDate = shiftDateIso(anchorDateIso, -2);
    const endDate = shiftDateIso(anchorDateIso, 1);
    const url =
      `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data` +
      `?stationTriplets=${encodeURIComponent(resort.snotelTriplet)}` +
      `&elements=SNWD,WTEQ&duration=HOURLY&beginDate=${beginDate}&endDate=${endDate}&periodRef=END&returnSuspectData=false`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as Array<{
      data?: Array<{
        stationElement?: { elementCode?: string };
        values?: Array<{ date?: string; value?: number | null }>;
      }>;
    }>;
    const elements = json?.[0]?.data;
    if (!Array.isArray(elements) || elements.length === 0) return null;

    const depths = new Map<number, { value: number; date: string }>();
    const waterEquivalents = new Map<number, number>();
    for (const el of elements) {
      const code = el.stationElement?.elementCode;
      const vals = el.values;
      for (const { date, value } of vals ?? []) {
        if (!date || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 400) continue;
        const observedMs = Date.parse(date.replace(' ', 'T') + ':00' + SNOTEL_STANDARD_OFFSET);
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
    let anyMissing = false;
    for (const r of uncached) {
      const cached = getWeatherCacheForResort(r);
      if (cached) {
        result[r.id] = toStaleFallbackPayload(cached);
      } else {
        anyMissing = true;
      }
    }
    if (!anyMissing) return result;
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

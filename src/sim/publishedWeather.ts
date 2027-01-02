import {
  fetchLiveResortsBatch,
  fetchLiveResortWeather,
  isValidPayloadShape,
  isWeatherRateLimitCoolingDown,
  LIVE_CACHE_TTL_MS,
  type LiveResortWeatherPayload,
} from './liveResortFeed.ts';
import type { ResortProfile } from './types.ts';
import { publicForecastMaxAge } from './publicForecastCadence.ts';
import { resortClock } from './trailReports.ts';
import { hasPublishedForecastRoute } from '../deployment.ts';

interface PendingPublishedRequest {
  job: Promise<LiveResortWeatherPayload>;
  force: boolean;
  abort: AbortController;
}

const requests = new Map<string, PendingPublishedRequest>();
const recent = new Map<string, LiveResortWeatherPayload>();
const inFlightBatchEnrich = new Map<string, Promise<Record<string, LiveResortWeatherPayload>>>();
const storageKey = (id: string) => `alpine.publication.v1.${id}`;

function fetchMissingBatchSafe(missing: ResortProfile[]): Promise<Record<string, LiveResortWeatherPayload>> {
  if (
    missing.length === 0 ||
    (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    isWeatherRateLimitCoolingDown()
  ) {
    return Promise.resolve({});
  }
  const key = missing.map((r) => r.id).sort().join(',');
  const existing = inFlightBatchEnrich.get(key);
  if (existing) return existing;
  const job = fetchLiveResortsBatch(missing, false)
    .catch(() => ({}))
    .finally(() => {
      inFlightBatchEnrich.delete(key);
    });
  inFlightBatchEnrich.set(key, job);
  return job;
}

function cached(id: string) {
  if (recent.has(id)) return recent.get(id);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null');
    if (isValidPayloadShape(saved) && saved.resortId === id && saved.publication?.revision) return saved;
  } catch { /* Storage is optional. */ }
}

export function getCachedPublishedWeather(id: string): LiveResortWeatherPayload | undefined {
  return cached(id);
}

export function clearPublishedWeatherCache(clearStorage = false): void {
  for (const pending of requests.values()) pending.abort.abort();
  requests.clear();
  recent.clear();
  if (clearStorage) {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith('alpine.publication.v1.')) localStorage.removeItem(key);
      }
    } catch { /* Storage is optional. */ }
  }
}

function combinedTimeoutSignal(controller: AbortController, timeoutMs: number): { signal: AbortSignal; clear: () => void } {
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

export async function fetchPublishedWeather(resort: ResortProfile, force = false): Promise<LiveResortWeatherPayload> {
  const id = resort.id;
  if (!hasPublishedForecastRoute(id)) {
    return fetchLiveResortWeather(resort, force);
  }
  const saved = cached(id);
  const previous = saved && saved.fetchedAtMs <= Date.now() ? saved : undefined;
  const age = previous ? Date.now() - previous.fetchedAtMs : Infinity;
  if (typeof navigator !== 'undefined' && navigator.onLine === false && previous) {
    const fallback = { ...previous, isStaleFallback: true };
    recent.set(id, fallback);
    return fallback;
  }
  if (!force && previous && age >= 0 && age < LIVE_CACHE_TTL_MS && !previous.isStaleFallback) return previous;
  const pending = requests.get(id);
  if (pending) {
    if (!force || pending.force) return pending.job;
    // A manual refresh or post-reconnect retry should supersede a slow/stale non-forced fetch.
    pending.abort.abort();
  }
  const abort = new AbortController();
  const { signal, clear } = combinedTimeoutSignal(abort, 8000);
  const job = (async () => {
    try {
      const res = await fetch(`/forecasts/${encodeURIComponent(id)}/latest.json`, { signal });
      if (!res.ok) throw new Error(`Forecast HTTP ${res.status}`);
      const feed: unknown = await res.json();
      if (!isValidPayloadShape(feed) || feed.resortId !== id || !feed.publication?.revision ||
          !Array.isArray(feed.publication.hourly) || !Array.isArray(feed.publication.trails)) throw new Error('Invalid published forecast');
      if (feed.fetchedAtMs > Date.now() || (previous && previous.fetchedAtMs > feed.fetchedAtMs)) throw new Error('Invalid forecast issue time');
      recent.set(id, feed);
      try { localStorage.setItem(storageKey(id), JSON.stringify(feed)); } catch { /* Quota or private browsing. */ }
      const localHour = resortClock(resort.regionId).hour;
      return Date.now() - feed.fetchedAtMs >= publicForecastMaxAge(id, LIVE_CACHE_TTL_MS, resort.regionId, localHour)
        ? { ...feed, isStaleFallback: true }
        : feed;
    } catch (error) {
      if (previous) {
        const fallback = { ...previous, isStaleFallback: true };
        recent.set(id, fallback);
        return fallback;
      }
      throw error;
    } finally {
      clear();
    }
  })();
  const entry: PendingPublishedRequest = { job, force, abort };
  requests.set(id, entry);
  void job.catch(() => undefined).finally(() => {
    if (requests.get(id) === entry) requests.delete(id);
  });
  return job;
}

export async function fetchPublishedRegion(resorts: ResortProfile[], force = false) {
  const results = await Promise.allSettled(resorts.map(resort => fetchPublishedWeather(resort, force)));
  const feeds: Record<string, LiveResortWeatherPayload> = {};
  for (const result of results) if (result.status === 'fulfilled') feeds[result.value.resortId] = result.value;
  return feeds;
}

/**
 * Ensures a live feed includes tomorrow's 08:00-16:00 hourly slots.
 * Fresh publications include `.tomorrow` inline; older cached editions fall back to a
 * single Open-Meteo `forecast_days=2` read so Tomorrow mode works immediately across all resorts.
 */
export async function ensureTomorrowForecast(
  resort: ResortProfile,
  feed: LiveResortWeatherPayload,
): Promise<LiveResortWeatherPayload> {
  if (feed.tomorrow?.hourlySlots?.length) return feed;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return feed;
  if (isWeatherRateLimitCoolingDown()) return feed;
  try {
    const fresh = await fetchLiveResortWeather(resort, false);
    if (!fresh.tomorrow?.hourlySlots?.length) return feed;
    const enriched: LiveResortWeatherPayload = {
      ...feed,
      tomorrow: fresh.tomorrow,
      ...(fresh.dailyOutlook?.length ? { dailyOutlook: fresh.dailyOutlook } : {}),
    };
    recent.set(resort.id, enriched);
    return enriched;
  } catch {
    return feed;
  }
}

/**
 * Hydrates `.tomorrow` for all resorts in a comparison region missing it using a single
 * batched Open-Meteo call so multi-mountain Tomorrow comparisons stay fast and rate-limit safe.
 */
export async function ensureTomorrowForRegion(
  resorts: ResortProfile[],
  feeds: Record<string, LiveResortWeatherPayload>,
): Promise<Record<string, LiveResortWeatherPayload>> {
  const missing = resorts.filter((r) => feeds[r.id] && !feeds[r.id].tomorrow?.hourlySlots?.length);
  if (missing.length === 0) return {};
  const batch = await fetchMissingBatchSafe(missing);
  const updates: Record<string, LiveResortWeatherPayload> = {};
  for (const resort of missing) {
    const fresh = batch[resort.id];
    const base = feeds[resort.id];
    if (fresh?.tomorrow?.hourlySlots?.length && base) {
      const enriched: LiveResortWeatherPayload = {
        ...base,
        tomorrow: fresh.tomorrow,
        ...(fresh.dailyOutlook?.length ? { dailyOutlook: fresh.dailyOutlook } : {}),
      };
      recent.set(resort.id, enriched);
      updates[resort.id] = enriched;
    }
  }
  return updates;
}

/**
 * Hydrates 5-day `.dailyOutlook` for any resort missing it (e.g., cached editions published
 * before the 5-day upgrade) in a single batched Open-Meteo read.
 */
export async function ensureDailyOutlookForRegion(
  resorts: ResortProfile[],
  feeds: Record<string, LiveResortWeatherPayload>,
): Promise<Record<string, LiveResortWeatherPayload>> {
  const missing = resorts.filter((r) => !feeds[r.id]?.dailyOutlook || feeds[r.id].dailyOutlook!.length < 3);
  if (missing.length === 0) return {};
  const batch = await fetchMissingBatchSafe(missing);
  const updates: Record<string, LiveResortWeatherPayload> = {};
  for (const resort of missing) {
    const fresh = batch[resort.id];
    const base = feeds[resort.id];
    if (fresh?.dailyOutlook?.length) {
      const enriched: LiveResortWeatherPayload = base
        ? {
            ...base,
            dailyOutlook: fresh.dailyOutlook,
            ...(!base.tomorrow?.hourlySlots?.length && fresh.tomorrow ? { tomorrow: fresh.tomorrow } : {}),
          }
        : fresh;
      recent.set(resort.id, enriched);
      updates[resort.id] = enriched;
    }
  }
  return updates;
}

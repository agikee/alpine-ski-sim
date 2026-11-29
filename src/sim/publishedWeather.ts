import { isValidPayloadShape, LIVE_CACHE_TTL_MS, type LiveResortWeatherPayload } from './liveResortFeed.ts';
import type { ResortProfile } from './types.ts';
import { publicForecastMaxAge } from './publicForecastCadence.ts';

const requests = new Map<string, Promise<LiveResortWeatherPayload>>();
const recent = new Map<string, LiveResortWeatherPayload>();
const storageKey = (id: string) => `alpine.publication.v1.${id}`;

function cached(id: string) {
  if (recent.has(id)) return recent.get(id);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null');
    if (isValidPayloadShape(saved) && saved.resortId === id && saved.publication?.revision) return saved;
  } catch { /* Storage is optional. */ }
}

export async function fetchPublishedWeather(resort: ResortProfile, force = false): Promise<LiveResortWeatherPayload> {
  const id = resort.id;
  const saved = cached(id);
  const previous = saved && saved.fetchedAtMs <= Date.now() ? saved : undefined;
  const age = previous ? Date.now() - previous.fetchedAtMs : Infinity;
  if (!force && previous && age >= 0 && age < LIVE_CACHE_TTL_MS && !previous.isStaleFallback) return previous;
  const pending = requests.get(id);
  if (pending) return pending;
  const job = (async () => {
    try {
      const res = await fetch(`/forecasts/${encodeURIComponent(id)}/latest.json`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`Forecast HTTP ${res.status}`);
      const feed: unknown = await res.json();
      if (!isValidPayloadShape(feed) || feed.resortId !== id || !feed.publication?.revision ||
          !Array.isArray(feed.publication.hourly) || !Array.isArray(feed.publication.trails)) throw new Error('Invalid published forecast');
      if (feed.fetchedAtMs > Date.now() || (previous && previous.fetchedAtMs > feed.fetchedAtMs)) throw new Error('Invalid forecast issue time');
      recent.set(id, feed);
      try { localStorage.setItem(storageKey(id), JSON.stringify(feed)); } catch { /* Quota or private browsing. */ }
      return Date.now() - feed.fetchedAtMs >= publicForecastMaxAge(id, LIVE_CACHE_TTL_MS) ? { ...feed, isStaleFallback: true } : feed;
    } catch (error) {
      if (previous) {
        const fallback = { ...previous, isStaleFallback: true };
        recent.set(id, fallback);
        return fallback;
      }
      throw error;
    }
  })().finally(() => requests.delete(id));
  requests.set(id, job);
  return job;
}

export async function fetchPublishedRegion(resorts: ResortProfile[], force = false) {
  const results = await Promise.allSettled(resorts.map(resort => fetchPublishedWeather(resort, force)));
  const feeds: Record<string, LiveResortWeatherPayload> = {};
  for (const result of results) if (result.status === 'fulfilled') feeds[result.value.resortId] = result.value;
  return feeds;
}

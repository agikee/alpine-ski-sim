import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCanonicalUpstreamUrl } from '../edge/weather-proxy/worker.ts';
import { buildSnapshotFilename } from '../src/render/SnapshotCardExporter.ts';
import {
  buildOpenMeteoResortUrl,
  clearLiveWeatherCache,
  fetchLiveResortWeather,
  isWeatherRateLimitCoolingDown,
  resolveWeatherForecastBaseUrl,
  setLiveFetchRetryBaseDelayMsForTest,
  setWeatherProxyBaseUrl,
} from '../src/sim/liveResortFeed.ts';
import { HEAVENLY_TAHOE_PROFILE } from '../src/sim/resorts/heavenlyTahoe.ts';
import {
  clearUserPreferences,
  loadUserPreferences,
  saveUserPreferencesPatch,
  type StorageLike,
} from '../src/sim/userPreferences.ts';

function createMemStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Sprint 2 Scale & Retention: Edge Weather Proxy, User Preferences & Snapshot Card', () => {
  afterEach(() => {
    setWeatherProxyBaseUrl(null);
    clearLiveWeatherCache(false);
    vi.restoreAllMocks();
  });

  it('canonicalizes edge weather proxy URLs, strips non-allowlisted params, and supports commercial API key', () => {
    const reqUrl = new URL(
      'https://proxy.example.com/v1/forecast?timezone=auto&latitude=38.93,38.93&longitude=-119.93,-119.93&evil=1&elevation=2607,2915',
    );
    const pub = buildCanonicalUpstreamUrl(reqUrl);
    expect(pub.origin).toBe('https://api.open-meteo.com');
    expect(pub.searchParams.has('evil')).toBe(false);
    expect(Array.from(pub.searchParams.keys())).toEqual(['elevation', 'latitude', 'longitude', 'timezone']);

    const commercial = buildCanonicalUpstreamUrl(reqUrl, 'secret-key-123');
    expect(commercial.origin).toBe('https://customer-api.open-meteo.com');
    expect(commercial.searchParams.get('apikey')).toBe('secret-key-123');
  });

  it('routes client weather through configured proxy, falls back on 5xx, and activates 429 cooldown', async () => {
    setLiveFetchRetryBaseDelayMsForTest(0);
    setWeatherProxyBaseUrl('https://weather.example.workers.dev/v1/forecast');
    expect(resolveWeatherForecastBaseUrl()).toBe('https://weather.example.workers.dev/v1/forecast');
    expect(buildOpenMeteoResortUrl(HEAVENLY_TAHOE_PROFILE)).toContain(
      'https://weather.example.workers.dev/v1/forecast?',
    );

    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      calledUrls.push(u);
      if (u.startsWith('https://weather.example.workers.dev')) {
        return new Response('Bad Gateway', { status: 502 });
      }
      return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '45' } });
    });

    await expect(fetchLiveResortWeather(HEAVENLY_TAHOE_PROFILE, true)).rejects.toThrow(/429/);
    expect(calledUrls.some((u) => u.startsWith('https://weather.example.workers.dev'))).toBe(true);
    expect(calledUrls.some((u) => u.startsWith('https://api.open-meteo.com/v1/forecast'))).toBe(true);
    expect(isWeatherRateLimitCoolingDown()).toBe(true);
  });

  it('persists, validates, and unpins user preferences cleanly in storage', () => {
    const store = createMemStorage();
    expect(loadUserPreferences(store)).toEqual({});

    const saved = saveUserPreferencesPatch(
      {
        homeResortId: 'palisades-tahoe',
        units: 'imperial',
        riderProfile: 'powder_freeride',
        performanceMode: 'high',
      },
      store,
    );
    expect(saved).toEqual({
      homeResortId: 'palisades-tahoe',
      units: 'imperial',
      riderProfile: 'powder_freeride',
      performanceMode: 'high',
    });
    expect(loadUserPreferences(store)).toEqual(saved);

    // Invalid values are ignored safely
    store.setItem(
      'alpineski_user_prefs_v1',
      JSON.stringify({ homeResortId: 'fake-resort', units: 'imperial', riderProfile: 'bad' }),
    );
    expect(loadUserPreferences(store)).toEqual({ units: 'imperial' });

    // Unpinning clears homeResortId while keeping units
    saveUserPreferencesPatch({ homeResortId: 'niseko-jp' }, store);
    expect(loadUserPreferences(store).homeResortId).toBe('niseko-jp');
    saveUserPreferencesPatch({ homeResortId: undefined }, store);
    expect(loadUserPreferences(store).homeResortId).toBeUndefined();
    expect(loadUserPreferences(store).units).toBe('imperial');

    clearUserPreferences(store);
    expect(loadUserPreferences(store)).toEqual({});
  });

  it('generates clean dated snapshot filenames', () => {
    const dt = new Date(2026, 10, 21); // Nov 21, 2026
    expect(buildSnapshotFilename('heavenly-tahoe', dt)).toBe('snow-on-the-slopes-heavenly-tahoe-2026-11-21.png');
    expect(buildSnapshotFilename('Niseko Grand Hirafu!', dt)).toBe('snow-on-the-slopes-niseko-grand-hirafu--2026-11-21.png');
  });
});

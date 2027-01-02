import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearPublishedWeatherCache,
  fetchPublishedRegion,
  fetchPublishedWeather,
  getCachedPublishedWeather,
} from '../src/sim/publishedWeather.ts';
import {
  clearLiveWeatherCache,
  fetchLiveResortWeather,
  parseOpenMeteoResortPayload,
  setLiveFetchRetryBaseDelayMsForTest,
  type LiveResortWeatherPayload,
} from '../src/sim/liveResortFeed.ts';
import { clearNetworkCache, loadNetwork, loadNetworkTerrain } from '../src/sim/resorts/resortNetwork.ts';
import { BenchmarkRequestCoordinator, type BenchmarkComparisonContext } from '../src/sim/ResortPhysicsBenchmark.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import type { RegionalRecommendation } from '../src/sim/types.ts';

function buildPublishedFeed(resortId: string, fetchedAtMs: number, revision = 'a'.repeat(24)): LiveResortWeatherPayload {
  const resort = getResortProfile(resortId);
  const times = ['2026-02-13', '2026-02-14'].flatMap((day) =>
    Array.from({ length: 24 }, (_, h) => `${day}T${String(h).padStart(2, '0')}:00`),
  );
  const block = {
    elevation: resort.baseElevationM,
    current: { time: '2026-02-14T09:00', temperature_2m: -4, snow_depth: 1.2, wind_speed_10m: 12 },
    hourly: {
      time: times,
      temperature_2m: times.map(() => -4),
      snow_depth: times.map(() => 1.2),
      rain: times.map(() => 0),
      snowfall: times.map(() => 0),
      wind_speed_10m: times.map(() => 12),
    },
  };
  return {
    ...parseOpenMeteoResortPayload(resort, [block, block]),
    fetchedAtMs,
    publication: {
      revision,
      model: 'test',
      terrain: 'test',
      solveKey: 'test',
      trails: [],
      hourly: [],
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearPublishedWeatherCache(true);
  clearLiveWeatherCache(true);
  clearNetworkCache();
  setLiveFetchRetryBaseDelayMsForTest(250);
});

describe('offline trip planning & network resilience', () => {
  it('publishedWeather serves cached stale fallback offline, supersedes hanging non-forced requests on force refresh, and recovers', async () => {
    const resort = getResortProfile('heavenly-tahoe');
    const now = Date.now();
    const first = buildPublishedFeed(resort.id, now - 60_000, '1'.repeat(24));

    // 1. Cold offline with no cache fails cleanly without poisoning cache
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(fetchPublishedWeather(resort)).rejects.toThrow();
    expect(getCachedPublishedWeather(resort.id)).toBeUndefined();

    // 2. Online load populates cache
    fetchMock.mockResolvedValueOnce(Response.json(first));
    const loaded = await fetchPublishedWeather(resort);
    expect(loaded.isStaleFallback).toBeUndefined();
    expect(loaded.publication?.revision).toBe('1'.repeat(24));

    // 3. Offline force refresh falls back to cached edition labeled isStaleFallback
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const offlineFallback = await fetchPublishedWeather(resort, true);
    expect(offlineFallback.isStaleFallback).toBe(true);
    expect(offlineFallback.fetchedAtMs).toBe(first.fetchedAtMs);

    // 4. Slow/hanging non-forced fetch is cleanly aborted and superseded by a forced refresh after reconnect
    let nonForcedAborted = false;
    const updated = buildPublishedFeed(resort.id, now - 5_000, '2'.repeat(24));
    fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        nonForcedAborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
    }));
    fetchMock.mockResolvedValueOnce(Response.json(updated));

    const hangingJob = fetchPublishedWeather(resort, false);
    const forcedJob = fetchPublishedWeather(resort, true);
    const recovered = await forcedJob;
    // Hanging job degrades cleanly to previous cached fallback instead of causing an unhandled rejection
    const superseded = await hangingJob;
    expect(nonForcedAborted).toBe(true);
    expect(recovered.isStaleFallback).toBeUndefined();
    expect(recovered.publication?.revision).toBe('2'.repeat(24));
    expect(superseded.isStaleFallback).toBe(true);

    // 5. When navigator.onLine === false, returns cached stale edition immediately with zero network fetch
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try {
      const callsBefore = fetchMock.mock.calls.length;
      const instantOffline = await fetchPublishedWeather(resort, true);
      expect(fetchMock.mock.calls.length).toBe(callsBefore);
      expect(instantOffline.isStaleFallback).toBe(true);
      expect(instantOffline.publication?.revision).toBe('2'.repeat(24));
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it('fetchPublishedRegion preserves cached resorts during partial regional outages', async () => {
    const heavenly = getResortProfile('heavenly-tahoe');
    const kirkwood = getResortProfile('kirkwood-tahoe');
    const now = Date.now();
    const heavenlyFeed = buildPublishedFeed(heavenly.id, now - 30_000);

    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(heavenlyFeed))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const regionFeeds = await fetchPublishedRegion([heavenly, kirkwood], true);
    expect(Object.keys(regionFeeds)).toEqual(['heavenly-tahoe']);
    expect(regionFeeds['heavenly-tahoe'].isStaleFallback).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('resortNetwork caches validated map and DEM in memory for offline revisits without caching failures', async () => {
    const networkPayload = {
      resortId: 'heavenly-tahoe',
      snapshot: '2026-11-23',
      origin: [-119.95, 38.95] as [number, number],
      metersPerDegreeLon: 86500,
      size: [100, 100] as [number, number],
      features: [{
        id: 'run-1', name: 'Ridge Run', ref: '', kind: 'run' as const, grade: 'intermediate', area: false,
        paths: [[[10, 10, 2800], [50, 80, 2600]]],
      }],
      listings: [] as Array<['run' | 'lift', string, string]>,
      sources: [],
    };
    const gridBytes = new Uint8Array(4 * 4 * 2);
    const view = new DataView(gridBytes.buffer);
    for (let i = 0; i < 16; i++) view.setInt16(i * 2, 2500, true);
    const terrainPayload = {
      origin: networkPayload.origin,
      cols: 4,
      rows: 4,
      step: 64,
      margin: 32,
      elevations: Buffer.from(gridBytes).toString('base64'),
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json(networkPayload))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json(terrainPayload));

    // Initial offline failure is NOT cached
    await expect(loadNetwork('heavenly-tahoe')).rejects.toThrow();

    // Online load succeeds and caches network
    const net = await loadNetwork('heavenly-tahoe');
    expect(net.resortId).toBe('heavenly-tahoe');

    // Terrain fails once offline (not cached), then succeeds on retry and caches terrain
    await expect(loadNetworkTerrain(net)).rejects.toThrow();
    const dem = await loadNetworkTerrain(net);
    expect(dem.height(20, 20)).toBe(2500);

    // Subsequent offline revisit hits in-memory cache with zero network requests
    fetchMock.mockRejectedValue(new TypeError('Offline'));
    expect(await loadNetwork('heavenly-tahoe')).toBe(net);
    expect(await loadNetworkTerrain(net)).toBe(dem);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('BenchmarkRequestCoordinator surfaces offline errors and drops stale results/errors on rapid switches', async () => {
    let resolveSlow!: (v: RegionalRecommendation) => void;
    let rejectSlow!: (err: unknown) => void;
    let call = 0;

    const fakeRec = (name: string) => ({ region: { id: 'lake_tahoe', name } }) as unknown as RegionalRecommendation;
    const dummyCtx = {} as BenchmarkComparisonContext;

    const coord = new BenchmarkRequestCoordinator(
      () => new Promise<RegionalRecommendation>((resolve, reject) => {
        call++;
        if (call === 1) {
          resolveSlow = resolve;
          rejectSlow = reject;
        } else if (call === 2) {
          resolve(fakeRec('Second'));
        } else {
          reject(new Error('Chunk failed offline'));
        }
      }),
    );

    const results: string[] = [];
    const errors: string[] = [];

    // Schedule slow A, immediately supersede with B
    coord.schedule('picker', dummyCtx, (r) => results.push(r.region.name), () => errors.push('stale-A'));
    coord.schedule('picker', dummyCtx, (r) => results.push(r.region.name), () => errors.push('err-B'));

    // Even if slow A rejects later, its stale onError is suppressed and B's result wins
    rejectSlow(new Error('Aborted A'));
    await new Promise((r) => setTimeout(r, 15));
    expect(results).toEqual(['Second']);
    expect(errors).toEqual([]);

    // Unsuperseded offline failure invokes onError so UI exits loading state cleanly
    coord.schedule('picker', dummyCtx, (r) => results.push(r.region.name), (e) => errors.push(String(e)));
    await new Promise((r) => setTimeout(r, 15));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Chunk failed offline');
    void resolveSlow;
  });

  it('liveResortFeed skips backoff retries and returns cached fallback immediately when navigator.onLine is false', async () => {
    setLiveFetchRetryBaseDelayMsForTest(5000);
    const resort = getResortProfile('heavenly-tahoe');
    const now = Date.now();
    const feed = buildPublishedFeed(resort.id, now - 60_000);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // Seed via localStorage and hydrate
    const store = new Map<string, string>([
      ['alpine_sim_live_wx_v3', JSON.stringify({ [resort.id]: feed })],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    vi.stubGlobal('navigator', { onLine: false });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const t0 = Date.now();
    const res = await fetchLiveResortWeather(resort, true);
    const elapsedMs = Date.now() - t0;
    expect(res.isStaleFallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(elapsedMs).toBeLessThan(1000);
  });
});

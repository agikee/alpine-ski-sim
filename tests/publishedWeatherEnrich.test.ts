import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLiveWeatherCache,
  isWeatherRateLimitCoolingDown,
  setLiveFetchRetryBaseDelayMsForTest,
  type LiveHourlySlot,
  type LiveResortWeatherPayload,
} from '../src/sim/liveResortFeed.ts';
import {
  clearPublishedWeatherCache,
  ensureDailyOutlookForRegion,
  ensureTomorrowForecast,
  ensureTomorrowForRegion,
} from '../src/sim/publishedWeather.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function makeBasePayload(resortId: string): LiveResortWeatherPayload {
  const hourlySlots: LiveHourlySlot[] = Array.from({ length: 9 }, (_, i) => ({
    hour: 8 + i,
    baseTempC: -3,
    midTempC: -5,
    summitTempC: -7,
    wetBulbBaseC: -4,
    wetBulbSummitC: -8,
    baseSnowDepthCm: 120,
    summitSnowDepthCm: 170,
    freezingLevelM: 1800,
    cloudCover: 0.3,
    snowfallCmHr: 0,
    rainMmHr: 0,
    summitWindKmh: 20,
    windGustKmh: 30,
    windDirectionDeg: 270,
    relativeHumidityPct: 55,
    visibilityKm: 16,
    shortwaveWm2: 320,
  }));
  return {
    resortId,
    sourceLabel: 'Open-Meteo Live',
    fetchedAtMs: Date.now(),
    localTimeIso: '2026-02-14T08:00',
    localHour: 8,
    forecastDate: '2026-02-14',
    snotel: null,
    settledBaseCm: 120,
    summitSnowDepthCm: 170,
    past24hSnowCm: 5,
    currentBaseTempC: -3,
    currentSummitTempC: -7,
    currentRhPct: 55,
    currentWindKmh: 20,
    currentWindGustKmh: 30,
    currentWindDirDeg: 270,
    currentVisibilityKm: 16,
    hourlySlots,
  };
}

function makeOpenMeteoBlock(elevM: number) {
  const times: string[] = [];
  for (let d = 0; d < 6; d++) {
    const day = `2026-02-${String(13 + d).padStart(2, '0')}`;
    for (let h = 0; h < 24; h++) {
      times.push(`${day}T${String(h).padStart(2, '0')}:00`);
    }
  }
  const zeros = times.map(() => 0);
  return {
    elevation: elevM,
    current: {
      time: '2026-02-14T08:00',
      temperature_2m: -3,
      relative_humidity_2m: 55,
      rain: 0,
      snowfall: 0,
      snow_depth: 1.2,
      cloud_cover: 30,
      wind_speed_10m: 20,
      wind_direction_10m: 270,
      wind_gusts_10m: 30,
    },
    hourly: {
      time: times,
      temperature_2m: times.map(() => -3),
      wet_bulb_temperature_2m: times.map(() => -5),
      relative_humidity_2m: times.map(() => 55),
      precipitation: zeros,
      rain: zeros,
      snowfall: times.map((_, i) => (i >= 30 && i <= 36 ? 2 : 0)),
      snow_depth: times.map(() => 1.2),
      freezing_level_height: times.map(() => 1800),
      cloud_cover: times.map(() => 30),
      visibility: times.map(() => 16000),
      wind_speed_10m: times.map(() => 20),
      wind_gusts_10m: times.map(() => 30),
      wind_direction_10m: times.map(() => 270),
      shortwave_radiation: times.map(() => 300),
    },
  };
}

describe('publishedWeather batch enrichment resilience', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    clearLiveWeatherCache(true);
    clearPublishedWeatherCache(true);
    setLiveFetchRetryBaseDelayMsForTest(250);
  });

  it('deduplicates concurrent batch enrichments and reuses the 20-min cache afterward', async () => {
    clearLiveWeatherCache(true);
    clearPublishedWeatherCache(true);
    setLiveFetchRetryBaseDelayMsForTest(0);

    const r1 = getResortProfile('heavenly-tahoe');
    const r2 = getResortProfile('kirkwood-tahoe');
    const feeds: Record<string, LiveResortWeatherPayload> = {
      [r1.id]: makeBasePayload(r1.id),
      [r2.id]: makeBasePayload(r2.id),
    };

    let fetchCount = 0;
    const batchJson = [
      makeOpenMeteoBlock(r1.baseElevationM),
      makeOpenMeteoBlock(r1.summitElevationM),
      makeOpenMeteoBlock(r2.baseElevationM),
      makeOpenMeteoBlock(r2.summitElevationM),
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('open-meteo.com')) {
        fetchCount++;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify(batchJson), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const [tomorrowUpdates, dailyUpdates] = await Promise.all([
      ensureTomorrowForRegion([r1, r2], feeds),
      ensureDailyOutlookForRegion([r1, r2], feeds),
    ]);

    expect(fetchCount).toBe(1);
    expect(tomorrowUpdates[r1.id]?.tomorrow?.hourlySlots?.length).toBeGreaterThan(0);
    expect(dailyUpdates[r1.id]?.dailyOutlook?.length).toBeGreaterThanOrEqual(3);

    // Subsequent calls with un-enriched input feeds hit the 20-min live cache (forceRefresh=false)
    const repeat = await ensureDailyOutlookForRegion([r1, r2], feeds);
    expect(fetchCount).toBe(1);
    expect(repeat[r1.id]?.dailyOutlook?.length).toBeGreaterThanOrEqual(3);
  });

  it('short-circuits enrichment immediately while HTTP 429 cooldown is active', async () => {
    clearLiveWeatherCache(true);
    clearPublishedWeatherCache(true);
    setLiveFetchRetryBaseDelayMsForTest(0);

    const r1 = getResortProfile('heavenly-tahoe');
    const r2 = getResortProfile('kirkwood-tahoe');
    const feeds: Record<string, LiveResortWeatherPayload> = {
      [r1.id]: makeBasePayload(r1.id),
      [r2.id]: makeBasePayload(r2.id),
    };

    let fetchCount = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCount++;
      return new Response('Too Many Requests', {
        status: 429,
        headers: { 'Retry-After': '60' },
      });
    }) as typeof fetch;

    const first = await ensureDailyOutlookForRegion([r1, r2], feeds);
    expect(first).toEqual({});
    expect(isWeatherRateLimitCoolingDown()).toBe(true);
    const countAfterFirst = fetchCount;
    expect(countAfterFirst).toBeGreaterThan(0);

    const second = await ensureTomorrowForRegion([r1, r2], feeds);
    const third = await ensureDailyOutlookForRegion([r1, r2], feeds);
    const single = await ensureTomorrowForecast(r1, feeds[r1.id]);

    expect(second).toEqual({});
    expect(third).toEqual({});
    expect(single).toBe(feeds[r1.id]);
    expect(fetchCount).toBe(countAfterFirst);
  });
});

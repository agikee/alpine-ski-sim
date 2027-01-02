import { describe, expect, it, vi } from 'vitest';
import {
  buildOpenMeteoBatchUrl,
  clearLiveWeatherCache,
  fetchLiveResortWeather,
  fetchLiveResortsBatch,
  LIVE_CACHE_TTL_MS,
  subscribeToLiveWeatherUpdates,
  buildOpenMeteoResortUrl,
  computeWetBulbTempC,
  parseOpenMeteoBatchPayload,
  parseOpenMeteoResortPayload,
  type LiveHourlySlot,
  type LiveResortWeatherPayload,
} from '../src/sim/liveResortFeed.ts';
import { DEFAULT_BOWL_TERRAIN_PROVIDER, MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { HEAVENLY_TAHOE_PROFILE } from '../src/sim/resorts/heavenlyTahoe.ts';
import { getResortProfile, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

function buildSyntheticOpenMeteoResponse(): [Record<string, unknown>, Record<string, unknown>] {
  // Build 48 consecutive hourly points covering 2026-02-13 00:00 .. 2026-02-14 23:00
  const times: string[] = [];
  const baseTemp: number[] = [];
  const summitTemp: number[] = [];
  const baseRh: number[] = [];
  const summitRh: number[] = [];
  const baseSnow: number[] = [];
  const summitSnow: number[] = [];
  const rain: number[] = [];
  const baseDepth: number[] = [];
  const summitDepth: number[] = [];
  const freezeLvl: number[] = [];
  const clouds: number[] = [];
  const visibility: number[] = [];
  const sumWind: number[] = [];
  const sumGust: number[] = [];
  const sumDir: number[] = [];
  const swRad: number[] = [];

  for (let d = 0; d < 2; d++) {
    const dayStr = d === 0 ? '2026-02-13' : '2026-02-14';
    for (let h = 0; h < 24; h++) {
      const idx = d * 24 + h;
      times.push(`${dayStr}T${String(h).padStart(2, '0')}:00`);
      // Thermal inversion on morning of 2026-02-14: cold -4C base, milder +1.5C ridge
      const inv = d === 1 && h >= 8 && h <= 12;
      baseTemp.push(inv ? -4.0 : -1.0 + Math.sin((h / 24) * Math.PI) * 3.0);
      summitTemp.push(inv ? 1.5 : -5.5);
      baseRh.push(48);
      summitRh.push(42);
      // Hour-ending snow stops at 10:00. The 24-hour window ending at 11:00 includes 23 snowy hours.
      const in24hWindow = idx >= 11 && idx < 35;
      baseSnow.push(in24hWindow ? 0.4 : 0);
      summitSnow.push(in24hWindow ? 0.8 : 0);
      rain.push(0);
      baseDepth.push(0.95);
      summitDepth.push(1.45);
      freezeLvl.push(2450);
      clouds.push(25);
      visibility.push(18000);
      sumWind.push(24);
      sumGust.push(38);
      sumDir.push(240);
      swRad.push(h >= 8 && h <= 16 ? 520 : 0);
    }
  }

  const baseBlock = {
    elevation: HEAVENLY_TAHOE_PROFILE.baseElevationM,
    current: {
      time: '2026-02-14T11:00',
      temperature_2m: -4.0,
      relative_humidity_2m: 48,
      rain: 0,
      snowfall: 0,
      snow_depth: 0.95,
      cloud_cover: 25,
      wind_speed_10m: 14,
      wind_direction_10m: 230,
      wind_gusts_10m: 24,
    },
    hourly: {
      time: times,
      temperature_2m: baseTemp,
      relative_humidity_2m: baseRh,
      rain,
      snowfall: baseSnow,
      snow_depth: baseDepth,
      freezing_level_height: freezeLvl,
      cloud_cover: clouds,
      visibility,
      wind_speed_10m: sumWind.map((w) => w * 0.6),
      wind_gusts_10m: sumGust.map((g) => g * 0.6),
      wind_direction_10m: sumDir,
      shortwave_radiation: swRad,
    },
  };

  const summitBlock = {
    elevation: HEAVENLY_TAHOE_PROFILE.summitElevationM,
    current: {
      time: '2026-02-14T11:00',
      temperature_2m: 1.5,
      relative_humidity_2m: 42,
      rain: 0,
      snowfall: 0,
      snow_depth: 1.45,
      cloud_cover: 25,
      wind_speed_10m: 24,
      wind_direction_10m: 240,
      wind_gusts_10m: 38,
    },
    hourly: {
      time: times,
      temperature_2m: summitTemp,
      relative_humidity_2m: summitRh,
      rain,
      snowfall: summitSnow,
      snow_depth: summitDepth,
      freezing_level_height: freezeLvl,
      cloud_cover: clouds,
      visibility,
      wind_speed_10m: sumWind,
      wind_gusts_10m: sumGust,
      wind_direction_10m: sumDir,
      shortwave_radiation: swRad,
    },
  };

  return [baseBlock, summitBlock];
}

function makeControlledLiveFeed(
  overrides: Partial<LiveHourlySlot> & { settledBaseCm?: number; past24hSnowCm?: number } = {},
): LiveResortWeatherPayload {
  const slots: LiveHourlySlot[] = [];
  for (let hour = 8; hour <= 16; hour++) {
    slots.push({
      hour,
      baseTempC: overrides.baseTempC ?? -2.0,
      summitTempC: overrides.summitTempC ?? -7.5,
      relativeHumidityPct: overrides.relativeHumidityPct ?? 52,
      wetBulbBaseC: overrides.wetBulbBaseC ?? -4.5,
      wetBulbSummitC: overrides.wetBulbSummitC ?? -9.5,
      snowfallCmHr: overrides.snowfallCmHr ?? 0,
      rainMmHr: overrides.rainMmHr ?? 0,
      baseSnowDepthCm: overrides.baseSnowDepthCm ?? 140,
      summitSnowDepthCm: overrides.summitSnowDepthCm ?? 210,
      freezingLevelM: overrides.freezingLevelM ?? 2200,
      cloudCover: overrides.cloudCover ?? 0.12,
      visibilityKm: overrides.visibilityKm ?? 22,
      summitWindKmh: overrides.summitWindKmh ?? 22,
      windGustKmh: overrides.windGustKmh ?? 32,
      windDirectionDeg: overrides.windDirectionDeg ?? 240,
      shortwaveWm2: overrides.shortwaveWm2 ?? 580,
    });
  }

  const slot11 = slots[3];
  return {
    resortId: HEAVENLY_TAHOE_PROFILE.id,
    fetchedAtMs: Date.now(),
    localTimeIso: '2026-02-14T11:00',
    localHour: 11,
    sourceLabel: 'Open-Meteo + SNOTEL 518',
    snotel: {
      triplet: '518:CA:SNTL',
      stationName: 'Heavenly Valley SNOTEL',
      snowDepthCm: 190,
      sweMm: 520,
      densityPct: 27,
      observedDate: '2026-02-14',
    },
    settledBaseCm: overrides.settledBaseCm ?? 140,
    summitSnowDepthCm: 215,
    past24hSnowCm: overrides.past24hSnowCm ?? 18,
    currentBaseTempC: slot11.baseTempC,
    currentSummitTempC: slot11.summitTempC,
    currentRhPct: slot11.relativeHumidityPct,
    currentWindKmh: slot11.summitWindKmh,
    currentWindGustKmh: slot11.windGustKmh,
    currentWindDirDeg: slot11.windDirectionDeg,
    currentVisibilityKm: slot11.visibilityKm,
    hourlySlots: slots,
  };
}

describe('Live Resort API Feed & Coupled Snow/Weather Physics', () => {
  it('computes realistic Stull wet-bulb cooling in dry alpine air vs humid fog', () => {
    const drySierraWb = computeWetBulbTempC(4.0, 18);
    const humidFogWb = computeWetBulbTempC(4.0, 98);
    expect(drySierraWb).toBeLessThan(0);
    expect(humidFogWb).toBeGreaterThan(3.0);
    expect(humidFogWb - drySierraWb).toBeGreaterThan(3.5);
  });

  it('builds a dual-elevation Open-Meteo query URL matching resort elevations and required variables', () => {
    const rawUrl = buildOpenMeteoResortUrl(HEAVENLY_TAHOE_PROFILE);
    const decoded = decodeURIComponent(rawUrl);
    expect(decoded).toContain('https://api.open-meteo.com/v1/forecast');
    expect(decoded).toContain('elevation=1993,3068');
    expect(decoded).toContain('wet_bulb_temperature_2m');
    expect(decoded).toContain('relative_humidity_2m');
    expect(decoded).toContain('rain');
    expect(decoded).toContain('snowfall');
    expect(decoded).toContain('snow_depth');
    expect(decoded).toContain('freezing_level_height');
    expect(decoded).toContain('visibility');
    expect(decoded).toContain('wind_gusts_10m');
    expect(decoded).toContain('wind_direction_10m');
    expect(decoded).toContain('shortwave_radiation');
    expect(decoded).toContain('past_days=1');
    expect(decoded).toContain('forecast_days=5');
    expect(decoded).toContain('timezone=auto');
  });

  it('extracts a 5-day storm and powder dailyOutlook with wind-hold risk and rain warnings', () => {
    const dates = ['2026-02-13', '2026-02-14', '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18'];
    const times = dates.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
    const makeBlock = (isSummit: boolean) => ({
      utc_offset_seconds: -28800,
      current: { time: '2026-02-14T09:00', temperature_2m: isSummit ? -8 : -2, snow_depth: 1.5 },
      hourly: {
        time: times,
        temperature_2m: times.map((t) => (t.startsWith('2026-02-17') ? (isSummit ? 1 : 6) : (isSummit ? -9 : -3))),
        relative_humidity_2m: times.map(() => 65),
        rain: times.map((t) => (!isSummit && t.startsWith('2026-02-17') ? 1.5 : 0)),
        snowfall: times.map((t) => (t.startsWith('2026-02-16') ? 1.2 : 0)),
        snow_depth: times.map(() => 1.5),
        freezing_level_height: times.map((t) => (t.startsWith('2026-02-17') ? 2700 : 1400)),
        cloud_cover: times.map((t) => (t.startsWith('2026-02-15') ? 15 : 70)),
        visibility: times.map(() => 18000),
        wind_speed_10m: times.map((t) => (t.startsWith('2026-02-18') ? 72 : 18)),
        wind_gusts_10m: times.map((t) => (t.startsWith('2026-02-18') ? 94 : 24)),
        wind_direction_10m: times.map(() => 240),
        shortwave_radiation: times.map(() => 260),
      },
    });
    const parsed = parseOpenMeteoResortPayload(HEAVENLY_TAHOE_PROFILE, [makeBlock(false), makeBlock(true)]);
    expect(parsed.dailyOutlook).toHaveLength(5);
    expect(parsed.dailyOutlook![0].date).toBe('2026-02-14');
    // Day 2 (2026-02-16) gets heavy storm snowfall
    expect(parsed.dailyOutlook![2].freshSnowCm).toBeGreaterThanOrEqual(18);
    expect(parsed.dailyOutlook![2].windHoldRisk).toBe('low');
    // Day 3 (2026-02-17) flags base rain and scores lower than powder day
    expect(parsed.dailyOutlook![3].rainMm).toBeGreaterThan(5);
    expect(parsed.dailyOutlook![3].outlookScore).toBeLessThan(parsed.dailyOutlook![2].outlookScore);
    // Day 4 (2026-02-18) flags high wind-hold risk
    expect(parsed.dailyOutlook![4].windHoldRisk).toBe('high');
  });

  it('uses a timely station depth to initialize the opening snowpack at its elevation', () => {
    const raw = buildSyntheticOpenMeteoResponse();
    const snotel = {
      triplet: '518:CA:SNTL',
      stationName: 'Heavenly Valley SNOTEL',
      snowDepthCm: 190,
      sweMm: 540,
      densityPct: 28,
      observedDate: '2026-02-14',
      observedAt: '2026-02-14T15:00:00Z',
    };

    const parsed = parseOpenMeteoResortPayload(HEAVENLY_TAHOE_PROFILE, raw, snotel);
    expect(parsed.hourlySlots).toHaveLength(9);
    expect(parsed.hourlySlots[0].hour).toBe(8);
    expect(parsed.hourlySlots[8].hour).toBe(16);

    expect(parsed.past24hSnowCm).toBeCloseTo(23 * 0.8, 1);

    // Thermal inversion at 11:00 preserved (summit warmer than base)
    const slot11 = parsed.hourlySlots.find((s) => s.hour === 11)!;
    expect(slot11.summitTempC).toBeCloseTo(1.5, 2);
    expect(slot11.baseTempC).toBeCloseTo(-4.0, 2);
    expect(slot11.summitTempC).toBeGreaterThan(slot11.baseTempC);

    const opening = parsed.openingSnowpack!;
    const fraction = (HEAVENLY_TAHOE_PROFILE.snotelElevationM! - HEAVENLY_TAHOE_PROFILE.baseElevationM) /
      (HEAVENLY_TAHOE_PROFILE.summitElevationM - HEAVENLY_TAHOE_PROFILE.baseElevationM);
    expect(opening.summitDepthCm - opening.baseDepthCm).toBeCloseTo(50);
    expect(opening.baseDepthCm + fraction * (opening.summitDepthCm - opening.baseDepthCm)).toBeCloseTo(190);
    expect(parsed.sourceLabel).toBe('Open-Meteo + SNOTEL 518');
    expect(opening.source).toEqual({ kind: 'station', name: snotel.stationName, observedAt: snotel.observedAt });
    const snap = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE).setLiveFeed(parsed, 8);
    expect(snap.baseDepthCm).toBeCloseTo(opening.baseDepthCm);
    expect(snap.overrides.settledBaseCm + snap.overrides.overnightFreshCm).toBeCloseTo(opening.baseDepthCm);
    expect(snap.overrides.overnightFreshCm).toBeGreaterThan(0);
  });

  it.each(RESORT_LIST)('starts $name from its 08:00 weather depths and counts fresh snow once', (resort) => {
    const raw = buildSyntheticOpenMeteoResponse();
    (raw[0].current as { snow_depth: number }).snow_depth = 1.8;
    const feed = parseOpenMeteoResortPayload(resort, raw);
    expect(feed.openingSnowpack).toMatchObject({ baseDepthCm: 95, summitDepthCm: 145 });
    expect(feed.openingSnowpack?.freshSnowCm).toBeCloseTo(17.6);
    const snap = new MountainConditionsEngine(resort).setLiveFeed(feed, 8);
    expect(snap.baseDepthCm).toBe(95);
    // The summit summary averages the upper terrain band.
    expect(snap.summitDepthCm).toBeGreaterThan(snap.baseDepthCm);
    expect(snap.summitDepthCm).toBeLessThanOrEqual(145);
    expect(snap.overrides.overnightFreshCm + snap.overrides.settledBaseCm).toBeCloseTo(95);
  });

  it.each(RESORT_LIST.filter((resort) => resort.snotelTriplet))(
    'adjusts $name at its own station elevation and discards stale or mismatched readings', (resort) => {
      const raw = buildSyntheticOpenMeteoResponse();
      const observedAt = new Date(Date.UTC(2026, 1, 14, 7 - resort.utcOffsetHours)).toISOString();
      const staleAt = new Date(Date.UTC(2026, 1, 13, 7 - resort.utcOffsetHours)).toISOString();
      const reading = {
        triplet: resort.snotelTriplet!, stationName: resort.snotelName!, snowDepthCm: 85,
        observedDate: '2026-02-14', observedAt,
      };
      const elevationFraction = (resort.snotelElevationM! - resort.baseElevationM) /
        (resort.summitElevationM - resort.baseElevationM);
      const feed = parseOpenMeteoResortPayload(resort, raw, reading);
      expect(feed.snotel).toEqual(reading);
      expect(feed.openingSnowpack?.baseDepthCm).toBeCloseTo(85 - elevationFraction * 50);
      for (const rejected of [{ ...reading, observedAt: staleAt }, { ...reading, triplet: 'other' }]) {
        const fallback = parseOpenMeteoResortPayload(resort, raw, rejected);
        expect(fallback.snotel).toBeNull();
        expect(fallback.openingSnowpack?.baseDepthCm).toBe(95);
      }
    },
  );

  it('uses the same live snow forecast in the resort view and the regional comparison', () => {
    const resort = getResortProfile('niseko-jp');
    const feed = parseOpenMeteoResortPayload(resort, buildSyntheticOpenMeteoResponse());
    const direct = new MountainConditionsEngine(resort);
    direct.setScenario('cold_powder');
    const expected = direct.setLiveFeed(feed, 12);
    const comparison = new MountainConditionsEngine();
    const result = comparison.loadForComparison(resort, DEFAULT_BOWL_TERRAIN_PROVIDER, 'cold_powder', 'jan', 'both', 12, feed);
    expect(result.scenarioId).toBe(expected.scenarioId);
    expect(result.baseDepthCm).toBe(expected.baseDepthCm);
    expect(result.surfaceStats).toEqual(expected.surfaceStats);
    expect(result.hourly).toEqual(expected.hourly);
  });

  it('selects the opening station reading using resort clock time and USDA fixed standard time', async () => {
    clearLiveWeatherCache(false);
    const resort = getResortProfile('kirkwood-tahoe');
    const raw = buildSyntheticOpenMeteoResponse();
    raw[0].utc_offset_seconds = -7 * 3600;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (!String(url).includes('wcc.sc.egov.usda.gov')) return Response.json(raw);
      const sensor = { ordinal: 1, durationName: 'HOURLY', storedUnitCode: 'in' };
      return Response.json([{ stationTriplet: 'wrong:CA:SNTL', data: [
        { stationElement: { ...sensor, elementCode: 'SNWD' }, values: [{ date: '2026-02-14 07:00', value: 300 }] },
      ] }, { stationTriplet: resort.snotelTriplet, data: [
        { stationElement: { ...sensor, elementCode: 'SNWD' }, values: [
          { date: '2026-02-14 07:00', value: 60 },
          { date: '2026-02-14 08:00', value: 80 },
        ] },
        { stationElement: { ...sensor, elementCode: 'SNWD' }, values: [{ date: '2026-02-14 07:00', value: 120, qcFlag: 'S' }] },
        { stationElement: { ...sensor, storedUnitCode: 'cm', elementCode: 'SNWD' }, values: [{ date: '2026-02-14 07:00', value: 200 }] },
        { stationElement: { ...sensor, elementCode: 'WTEQ' }, values: [
          { date: '2026-02-14 08:00', value: 30 },
        ] },
      ] }]);
    });
    try {
      const weather = await fetchLiveResortWeather(resort);
      expect(weather.snotel?.snowDepthCm).toBeCloseTo(152.4);
      expect(weather.snotel?.observedAt).toBe('2026-02-14T15:00:00.000Z');
      expect(weather.snotel?.sweMm).toBeUndefined();
      const pastOpening = { ...weather.snotel!, observedAt: '2026-02-14T16:00:00.000Z' };
      const unanchored = parseOpenMeteoResortPayload(resort, raw, pastOpening);
      expect(unanchored.snotel).toBeNull();
      expect(unanchored.openingSnowpack?.baseDepthCm).toBe(95);
    } finally {
      fetchMock.mockRestore();
      clearLiveWeatherCache(false);
    }
  });

  it('applies live feed inversions to MountainConditionsEngine, triggers gust WIND HOLDs, and tracks live_modified transitions', () => {
    const engine = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);

    // 1. Live thermal inversion feed
    const invFeed = makeControlledLiveFeed({ baseTempC: -3.5, summitTempC: 1.8 });
    const snap = engine.setLiveFeed(invFeed);
    expect(snap.dataSource).toBe('live_api');
    expect(snap.currentPoint.summitTempC).toBeGreaterThan(snap.currentPoint.baseTempC);
    expect(snap.snotelSummary).toContain('Heavenly Valley SNOTEL');
    expect(snap.verdict.ratingLabel).not.toBe('WIND HOLD');

    // 2. Moderate sustained wind (46 km/h) but severe gusts (98 km/h >= 90/95) trigger WIND HOLD
    const gustyFeed = makeControlledLiveFeed({ summitWindKmh: 46, windGustKmh: 98 });
    const gustSnap = engine.setLiveFeed(gustyFeed);
    expect(gustSnap.verdict.ratingLabel).toBe('WIND HOLD');
    expect(gustSnap.liftWindFactor).toBe(0.15);

    // 3. Manual slider override transitions live_api -> live_modified, and null feed restores preset
    const modSnap = engine.setOverrides({ basePeakTempC: 7.0 });
    expect(modSnap.dataSource).toBe('live_modified');
    expect(modSnap.overrides.basePeakTempC).toBe(7.0);

    const presetSnap = engine.setLiveFeed(null);
    expect(presetSnap.dataSource).toBe('preset');
    expect(presetSnap.snotelSummary).toBeNull();
  });

  it('couples relative-humidity latent cooling (qLatent) and directional wind scour across bowl walls', () => {
    // A. Dry vs. humid air at +2.5C & clear afternoon sun
    const dryEngine = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    dryEngine.setLiveFeed(
      makeControlledLiveFeed({
        baseTempC: 2.5,
        summitTempC: -1.5,
        relativeHumidityPct: 18,
        cloudCover: 0.15,
      }),
    );
    dryEngine.solveAtHour(14.5);

    const humidEngine = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    humidEngine.setLiveFeed(
      makeControlledLiveFeed({
        baseTempC: 2.5,
        summitTempC: -1.5,
        relativeHumidityPct: 95,
        cloudCover: 0.15,
      }),
    );
    humidEngine.solveAtHour(14.5);

    const meanWetDry =
      dryEngine.wetnessGrid.reduce((acc, v) => acc + v, 0) / dryEngine.wetnessGrid.length;
    const meanWetHumid =
      humidEngine.wetnessGrid.reduce((acc, v) => acc + v, 0) / humidEngine.wetnessGrid.length;
    expect(meanWetHumid).toBeGreaterThan(meanWetDry + 0.01);

    // B. Directional wind scour vs. leeward drift across left/right bowl walls (180° flip)
    const dirA = (HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg + 90) % 360;
    const dirB = (HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg + 270) % 360;

    const windEngineA = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    windEngineA.setLiveFeed(
      makeControlledLiveFeed({
        baseTempC: -5.0,
        summitTempC: -10.0,
        snowfallCmHr: 2.0,
        summitWindKmh: 72,
        windGustKmh: 84,
        windDirectionDeg: dirA,
      }),
    );
    windEngineA.solveAtHour(15.0);

    const windEngineB = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    windEngineB.setLiveFeed(
      makeControlledLiveFeed({
        baseTempC: -5.0,
        summitTempC: -10.0,
        snowfallCmHr: 2.0,
        summitWindKmh: 72,
        windGustKmh: 84,
        windDirectionDeg: dirB,
      }),
    );
    windEngineB.solveAtHour(15.0);

    const n = windEngineA.gridSize;
    const leftMinusRight = (grid: Float32Array): number => {
      let left = 0;
      let right = 0;
      for (let z = 0; z < n; z++) {
        for (let x = 0; x < n; x++) {
          const v = grid[z * n + x];
          if (x < n / 2) left += v;
          else right += v;
        }
      }
      return left - right;
    };

    const asymA = leftMinusRight(windEngineA.depthGrid);
    const asymB = leftMinusRight(windEngineB.depthGrid);
    expect(Math.abs(asymA - asymB)).toBeGreaterThan(20);
  });

  it('batches multiple resorts into one Open-Meteo URL and parses paired base/summit responses', () => {
    const palisades = getResortProfile('palisades-tahoe');
    const batchResorts = [HEAVENLY_TAHOE_PROFILE, palisades];
    const url = decodeURIComponent(buildOpenMeteoBatchUrl(batchResorts));
    expect(url).toContain('elevation=1993,3068,1890,2499');
    expect(url).toContain('38.9350,38.9350,39.1910,39.1910');

    const [hBase, hSum] = buildSyntheticOpenMeteoResponse();
    const [pBase, pSum] = buildSyntheticOpenMeteoResponse();
    (pBase.current as Record<string, unknown>).snow_depth = 1.25;
    (pSum.current as Record<string, unknown>).wind_speed_10m = 36;

    const parsed = parseOpenMeteoBatchPayload(batchResorts, [hBase, hSum, pBase, pSum], {
      'heavenly-tahoe': {
        triplet: '518:CA:SNTL',
        stationName: 'Heavenly Valley SNOTEL',
        snowDepthCm: 190,
        sweMm: 540,
        densityPct: 28,
        observedDate: '2026-02-14',
        observedAt: '2026-02-14T15:00:00Z',
      },
      'palisades-tahoe': null,
    });

    expect(Object.keys(parsed)).toEqual(['heavenly-tahoe', 'palisades-tahoe']);
    expect(parsed['heavenly-tahoe'].sourceLabel).toBe('Open-Meteo + SNOTEL 518');
    expect(parsed['palisades-tahoe'].sourceLabel).toBe('Open-Meteo Multi-Elev');
    expect(parsed['palisades-tahoe'].settledBaseCm).toBe(125);
    expect(parsed['palisades-tahoe'].currentWindKmh).toBe(36);
  });
});

it('publishes the new payload when a stale batch is refreshed in the background', async () => {
  clearLiveWeatherCache(false);
  const resort = { ...HEAVENLY_TAHOE_PROFILE, snotelTriplet: undefined };
  const response = buildSyntheticOpenMeteoResponse();
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(response));
  const now = Date.now();
  const dateMock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const onUpdate = vi.fn();
  const unsubscribe = subscribeToLiveWeatherUpdates(onUpdate);
  try {
    await fetchLiveResortsBatch([resort]);
    onUpdate.mockClear();
    dateMock.mockReturnValue(now + LIVE_CACHE_TTL_MS);
    const cached = await fetchLiveResortsBatch([resort]);
    expect(cached[resort.id]).toMatchObject({ fetchedAtMs: now, isStaleFallback: true });
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith({
      [resort.id]: expect.objectContaining({ fetchedAtMs: now + LIVE_CACHE_TTL_MS }),
    }));
    const fresh = await fetchLiveResortsBatch([resort]);
    expect(fresh[resort.id].isStaleFallback).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    fetchMock.mockRestore();
    dateMock.mockRestore();
    clearLiveWeatherCache(false);
  }
});

it('carries overnight cooling into an above-freezing opening at both elevations', () => {
  const raw = buildSyntheticOpenMeteoResponse();
  for (const block of raw) {
    const hourly = block.hourly as { temperature_2m: number[] };
    hourly.temperature_2m.fill(-7, 0, 32);
    hourly.temperature_2m.fill(4, 32);
  }
  const feed = parseOpenMeteoResortPayload(HEAVENLY_TAHOE_PROFILE, raw);
  expect(feed.hourlySlots[0].baseTempC).toBe(4);
  expect(feed.openingSurface?.base.coldContent).toBeGreaterThan(0.2);
  expect(feed.openingSurface?.summit.coldContent).toBeGreaterThan(0.2);
});

it('withholds complete status when either elevation has an unknown opening snowfall hour or invalid daytime forcing', () => {
  const resort = HEAVENLY_TAHOE_PROFILE;
  for (const [elevation, hour, value] of [[0, 23, null], [1, 27, -1], [0, 36, -2]] as const) {
    const raw = buildSyntheticOpenMeteoResponse();
    const hourly = raw[elevation].hourly as { snowfall: (number | null)[] };
    hourly.snowfall[hour] = value;
    const feed = parseOpenMeteoResortPayload(resort, raw);
    expect(feed.completeForecast).toBe(false);
    expect(Boolean(feed.openingSnowfallIncomplete)).toBe(hour <= 32);
    const observation = new MountainConditionsEngine(resort, DEFAULT_BOWL_TERRAIN_PROVIDER, {feed, hour:8}).snapshot.weatherObservation;
    expect(Boolean(observation?.openingSnowfallIncomplete)).toBe(hour <= 32);
  }
  const dry = buildSyntheticOpenMeteoResponse();
  for (const block of dry) (block.hourly as { snowfall:number[] }).snowfall.fill(0);
  expect(parseOpenMeteoResortPayload(resort, dry)).toMatchObject({completeForecast:true, openingSnowpack:{freshSnowCm:0}});
});

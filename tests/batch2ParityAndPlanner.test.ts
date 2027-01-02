import { describe, expect, it, vi } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { buildDayPlan, planTiming } from '../src/sim/dayPlan.ts';
import { forecastSource, openingDepthDescription } from '../src/sim/forecastTrust.ts';
import { parseOpenMeteoResortPayload, projectLiveFeedToDay } from '../src/sim/liveResortFeed.ts';
import type { OperationsObservation } from '../src/sim/forecastTrust.ts';

function makeDryOpenMeteoPair(baseDepthM: number) {
  const times = Array.from({ length: 24 }, (_, h) => `2026-12-28T${String(h).padStart(2, '0')}:00`);
  const block = (tempOffset: number) => ({
    utc_offset_seconds: -18000,
    current: {
      time: '2026-12-28T10:00',
      temperature_2m: -4 + tempOffset,
      relative_humidity_2m: 55,
      cloud_cover: 25,
      snowfall: 0,
      rain: 0,
      wind_speed_10m: 16,
      wind_gusts_10m: 24,
      wind_direction_10m: 270,
      visibility: 18000,
      snow_depth: baseDepthM,
    },
    hourly: {
      time: times,
      temperature_2m: times.map((_, h) => -4 + tempOffset + (h >= 11 && h <= 14 ? 2 : 0)),
      relative_humidity_2m: times.map(() => 55),
      cloud_cover: times.map(() => 25),
      snowfall: times.map(() => 0),
      rain: times.map(() => 0),
      wind_speed_10m: times.map(() => 16),
      wind_gusts_10m: times.map(() => 24),
      wind_direction_10m: times.map(() => 270),
      visibility: times.map(() => 18000),
      snow_depth: times.map(() => baseDepthM),
      freezing_level_height: times.map(() => 400),
    },
  });
  return [block(0), block(-3)];
}

describe('Batch 2 — 3D Scene Parity, Eastern Snowmaking Cover & Day Planner', () => {
  it('syncs 3D SnowField directly to MountainConditionsEngine on setTimeOfDay without double diurnal wear', async () => {
    const resort = getResortProfile('heavenly-tahoe');
    const sector = new ResortSectorTerrain(await loadBakedSectorSpec('heavenly-tahoe'));
    const sim = new SkierSimulation({ resort, sector });
    sim.setScenario('freeze_thaw_ice');
    const snap15 = sim.setTimeOfDay(15);
    const field = sim.snowField as unknown as {
      activePisteIndices: Uint32Array;
      ice: Float32Array;
      corduroy: Float32Array;
    };
    const active = field.activePisteIndices;
    let sumIce = 0;
    let sumCord = 0;
    for (let k = 0; k < active.length; k++) {
      const idx = active[k];
      sumIce += field.ice[idx];
      sumCord += field.corduroy[idx];
    }
    const sceneIce = sumIce / active.length;
    const sceneCord = sumCord / active.length;

    // Previously double-wear wiped corduroy to ~0 and spiked scene ice far above forecast avgIce.
    expect(Math.abs(sceneIce - snap15.surfaceStats.avgIce)).toBeLessThan(0.06);
    expect(Math.abs(sceneCord - snap15.surfaceStats.avgCorduroy)).toBeLessThan(0.08);
    // Repeatedly scrubbing back and forth must stay deterministic (no residual moisture leak).
    sim.setTimeOfDay(10);
    sim.setTimeOfDay(15);
    let sumIce2 = 0;
    for (let k = 0; k < active.length; k++) sumIce2 += field.ice[active[k]];
    expect(sumIce2 / active.length).toBeCloseTo(sceneIce, 5);
  });

  it('infers on-piste snowmaking cover for unstationed Eastern resorts with confirmed open runs and rejects 2 cm unconfirmed cover', async () => {
    const resort = getResortProfile('ikon-srv');
    const sector = new ResortSectorTerrain(await loadBakedSectorSpec('ikon-srv'));
    const openTrail = sector.trailSummaries[0];
    const nowMs = Date.parse('2026-12-28T15:00:00Z');

    // 1. Unconfirmed 2 cm natural depth -> thin cover, Day Plan rejects (< 15 cm cutoff).
    const bareFeed = { ...parseOpenMeteoResortPayload(resort, makeDryOpenMeteoPair(0.02)), fetchedAtMs: nowMs };
    const bareSnap = new MountainConditionsEngine(resort, sector).setLiveFeed(bareFeed, 10);
    expect(bareSnap.weatherObservation?.snowmakingCoverInferred).toBeUndefined();
    const timing = planTiming(sector, undefined, 'intermediate');
    const barePlan = buildDayPlan(bareSnap, sector, 'frontside_carver', 'intermediate', 8, undefined, timing, 10);
    expect(barePlan.every(leg => leg.pause === 'cover')).toBe(true);

    // 2. Operator confirms open trail on unstationed resort -> on-piste snowmaking floor (>= 30 cm), honest description, working Day Plan.
    const ops: OperationsObservation = {
      resortId: 'ikon-srv',
      sectorId: sector.id,
      date: '2026-12-28',
      hour: 10,
      observedAt: '2026-12-28T15:00:00Z',
      lift: 'open',
      hours: { open: 8, close: 16 },
      trails: { [openTrail.id]: 'open' },
    };
    const openFeed = { ...bareFeed, operations: ops };
    const openSnap = new MountainConditionsEngine(resort, sector).setLiveFeed(openFeed, 10);
    expect(openSnap.weatherObservation?.snowmakingCoverInferred).toBe(true);
    expect(openingDepthDescription(openSnap)).toContain('snowmaking');
    expect(openSnap.hourly.find(h => h.hour === 10)?.trailSnow?.[openTrail.trailIdx]?.minDepthCm).toBeGreaterThanOrEqual(29);
    const openPlan = buildDayPlan(openSnap, sector, 'frontside_carver', 'intermediate', 8, ops, timing, 10);
    expect(openPlan.some(leg => leg.trail?.id === openTrail.id)).toBe(true);
  });

  it('plans multi-trail junction loops, selects difficulty-matching pod lifts, and handles unverified-return or advanced-only pods honestly', async () => {
    // 1. Multi-trail junction loop on Northstar unlocks intermediate runs
    const ns = getResortProfile('northstar-tahoe');
    const nsSector = new ResortSectorTerrain(await loadBakedSectorSpec('northstar-tahoe'));
    const nsSnap = new MountainConditionsEngine(ns, nsSector).setScenario('bluebird_corn');
    const nsTiming = planTiming(nsSector, undefined, 'intermediate');
    expect(nsTiming.liftReturnVerified).toBe(true);
    const nsPlan = buildDayPlan(nsSnap, nsSector, 'frontside_carver', 'intermediate', 8, undefined, nsTiming);
    expect(nsPlan.some(leg => leg.trail && leg.trail.difficulty === 'intermediate')).toBe(true);

    // 2. Difficulty-aware pod lift selection on Park City picks Lift 1 (easy/intermediate loops) instead of Lift 0 (advanced only)
    const pc = getResortProfile('epic-park-city-ut');
    const pcSector = new ResortSectorTerrain(await loadBakedSectorSpec('epic-park-city-ut'));
    const pcSnap = new MountainConditionsEngine(pc, pcSector).setScenario('bluebird_corn');
    const pcTiming = planTiming(pcSector, undefined, 'intermediate');
    expect(pcTiming.liftIdx).toBe(1);
    const pcPlan = buildDayPlan(pcSnap, pcSector, 'frontside_carver', 'intermediate', 8, undefined, pcTiming);
    expect(pcPlan.some(leg => leg.trail)).toBe(true);

    // 3. Palisades Tahoe (returnToLift: false) plans mapped descents honestly with liftReturnVerified === false
    const pal = getResortProfile('palisades-tahoe');
    const palSector = new ResortSectorTerrain(await loadBakedSectorSpec('palisades-tahoe'));
    const palSnap = new MountainConditionsEngine(pal, palSector).setScenario('bluebird_corn');
    const palTiming = planTiming(palSector, undefined, 'intermediate');
    expect(palTiming.liftReturnVerified).toBe(false);
    const palPlan = buildDayPlan(palSnap, palSector, 'frontside_carver', 'intermediate', 8, undefined, palTiming);
    expect(palPlan.some(leg => leg.trail)).toBe(true);

    // 4. Vail Earl's Express (connected pod loop is advanced-only) reports difficulty pause with actionable reason at intermediate
    const vail = getResortProfile('epic-vail-co');
    const vailSector = new ResortSectorTerrain(await loadBakedSectorSpec('epic-vail-co'));
    const vailSnap = new MountainConditionsEngine(vail, vailSector).setScenario('bluebird_corn');
    const vailTiming = planTiming(vailSector, undefined, 'intermediate');
    const vailPlan = buildDayPlan(vailSnap, vailSector, 'frontside_carver', 'intermediate', 8, undefined, vailTiming);
    expect(vailPlan[0]).toMatchObject({ pause: 'difficulty', reason: expect.stringContaining('advanced or harder') });
  });

  it('extracts and projects Tomorrow forecasts cleanly with 09:00 opening default and fresh provenance', async () => {
    const resort = getResortProfile('heavenly-tahoe');
    const sector = new ResortSectorTerrain(await loadBakedSectorSpec('heavenly-tahoe'));
    const days = ['2026-12-27', '2026-12-28', '2026-12-29'];
    const times = days.flatMap(d => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
    const block = (tempOffset: number) => ({
      utc_offset_seconds: -28800,
      current: {
        time: '2026-12-28T20:00',
        temperature_2m: -2 + tempOffset,
        relative_humidity_2m: 60,
        cloud_cover: 40,
        snowfall: 0,
        rain: 0,
        wind_speed_10m: 15,
        wind_gusts_10m: 22,
        wind_direction_2m: 260,
        visibility: 16000,
        snow_depth: 0.9,
      },
      hourly: {
        time: times,
        // Today warmer (-1°C), tomorrow noticeably colder (-6°C) with 12 cm overnight snow before 08:00
        temperature_2m: times.map(t => (t.startsWith('2026-12-29') ? -6 : -1) + tempOffset),
        relative_humidity_2m: times.map(() => 60),
        cloud_cover: times.map(t => (t.startsWith('2026-12-29') ? 15 : 60)),
        snowfall: times.map(t => (t >= '2026-12-29T00:00' && t <= '2026-12-29T05:00' ? 2.0 : 0)),
        rain: times.map(() => 0),
        wind_speed_10m: times.map(() => 14),
        wind_gusts_10m: times.map(() => 20),
        wind_direction_10m: times.map(() => 260),
        visibility: times.map(() => 20000),
        snow_depth: times.map(t => (t.startsWith('2026-12-29') ? 1.02 : 0.9)),
        freezing_level_height: times.map(() => 1200),
      },
    });
    const nowMs = Date.parse('2026-12-29T04:05:00Z'); // 20:05 PST on 2026-12-28
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    try {
      const todayFeed = { ...parseOpenMeteoResortPayload(resort, [block(0), block(-4)]), fetchedAtMs: nowMs };
      expect(todayFeed.forecastDate).toBe('2026-12-28');
      expect(todayFeed.tomorrow?.forecastDate).toBe('2026-12-29');
      expect(todayFeed.tomorrow?.hourlySlots).toHaveLength(9);
      expect(todayFeed.tomorrow?.openingSnowpack.freshSnowCm).toBeGreaterThanOrEqual(10);

      const tomorrowFeed = projectLiveFeedToDay(todayFeed, 'tomorrow');
      expect(tomorrowFeed.targetDay).toBe('tomorrow');
      expect(tomorrowFeed.forecastDate).toBe('2026-12-29');
      expect(tomorrowFeed.hourlySlots[1].baseTempC).toBeLessThan(-4);

      const snap = new MountainConditionsEngine(resort, sector).setLiveFeed(tomorrowFeed);
      expect(snap.selectedHour).toBe(9);
      expect(snap.weatherObservation?.targetDay).toBe('tomorrow');
      expect(snap.weatherObservation?.forecastDate).toBe('2026-12-29');
      expect(forecastSource(snap)).toBe('Weather forecast');
    } finally {
      vi.useRealTimers();
    }
  });

  it('infers seasonal cold-weather snowmaking cover on unmonitored Korean winter resorts and skips it in warm rain/spring weather', async () => {
    const resort = getResortProfile('kr-phoenix-pyeongchang');
    const sector = new ResortSectorTerrain(await loadBakedSectorSpec('kr-phoenix-pyeongchang'));
    const times = Array.from({ length: 24 }, (_, h) => `2027-01-02T${String(h).padStart(2, '0')}:00`);
    const makePair = (baseTempC: number, summitTempC: number) => [
      {
        utc_offset_seconds: 32400,
        current: { time: '2027-01-02T10:00', temperature_2m: baseTempC, snow_depth: 0.01, wind_speed_10m: 12 },
        hourly: {
          time: times,
          temperature_2m: times.map(() => baseTempC),
          snow_depth: times.map(() => 0.01),
          rain: times.map(() => 0),
          snowfall: times.map(() => 0),
          wind_speed_10m: times.map(() => 12),
          cloud_cover: times.map(() => 20),
        },
      },
      {
        utc_offset_seconds: 32400,
        current: { time: '2027-01-02T10:00', temperature_2m: summitTempC, snow_depth: 0.02, wind_speed_10m: 18 },
        hourly: {
          time: times,
          temperature_2m: times.map(() => summitTempC),
          snow_depth: times.map(() => 0.02),
          rain: times.map(() => 0),
          snowfall: times.map(() => 0),
          wind_speed_10m: times.map(() => 18),
          cloud_cover: times.map(() => 20),
        },
      },
    ];

    // Deep winter sub-freezing Pyeongchang (-9°C base, -12°C summit, 1 cm natural depth) -> snowmaking floor active
    const coldFeed = {
      ...parseOpenMeteoResortPayload(resort, makePair(-9, -12)),
      fetchedAtMs: Date.parse('2027-01-02T01:00:00Z'),
    };
    const coldSnap = new MountainConditionsEngine(resort, sector).setLiveFeed(coldFeed, 10);
    expect(coldSnap.weatherObservation?.snowmakingCoverInferred).toBe(true);
    expect(coldSnap.weatherObservation?.snowmakingCoverBasis).toBe('seasonal_cold');
    expect(coldSnap.baseDepthCm).toBeGreaterThanOrEqual(36);
    expect(openingDepthDescription(coldSnap)).toContain('snowmaking');
    const timing = planTiming(sector, undefined, 'intermediate');
    const coldPlan = buildDayPlan(coldSnap, sector, 'frontside_carver', 'intermediate', 8, undefined, timing, 10);
    expect(coldPlan.some(leg => leg.trail !== undefined)).toBe(true);

    // Warm above-freezing temperatures (+5°C / +2°C, 1 cm natural depth) -> NO seasonal snowmaking floor
    const warmFeed = {
      ...parseOpenMeteoResortPayload(resort, makePair(5, 2)),
      fetchedAtMs: Date.parse('2027-01-02T01:00:00Z'),
    };
    const warmSnap = new MountainConditionsEngine(resort, sector).setLiveFeed(warmFeed, 10);
    expect(warmSnap.weatherObservation?.snowmakingCoverInferred).toBeUndefined();
    expect(warmSnap.baseDepthCm).toBeLessThan(10);
  });
});

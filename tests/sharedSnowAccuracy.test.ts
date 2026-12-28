import { describe, expect, it } from 'vitest';
import { computeSolarPosition, MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { REGION_TIME_ZONES } from '../src/sim/trailReports.ts';
import { datedSolarTerms } from '../src/sim/datedSolarTerms.ts';
import { getResortProfile, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { classifySurface } from '../src/sim/surfaceCalibration.ts';
import { SnowField } from '../src/sim/SnowField.ts';

describe('shared dated snow physics', () => {
  it('uses the local forecast date and daylight-saving offset for every modeled resort', () => {
    const expectedOffsets: Record<string, [number, number]> = {
      'America/Denver': [-7, -6], 'America/Edmonton': [-7, -6], 'America/Los_Angeles': [-8, -7],
      'America/Vancouver': [-8, -7], 'Asia/Tokyo': [9, 9],
      'America/Chicago': [-6, -5], 'America/Detroit': [-5, -4],
      'America/New_York': [-5, -4], 'America/Toronto': [-5, -4],
    };
    for (const resort of RESORT_LIST) {
      const winter = datedSolarTerms('2026-01-18', resort.regionId)!;
      const spring = datedSolarTerms('2026-04-18', resort.regionId)!;
      const elevation = (terms: typeof spring) => computeSolarPosition(
        resort.latitudeDeg, 'mar', 12, resort.downhillCompassBearingDeg,
        resort.longitudeDeg, resort.utcOffsetHours, terms,
      ).elevationDeg;
      expect(elevation(spring) - elevation(winter), resort.id).toBeGreaterThan(23);
      const zone = REGION_TIME_ZONES[resort.regionId ?? 'lake_tahoe'];
      expect([winter.utcOffsetHours, spring.utcOffsetHours], resort.id).toEqual(expectedOffsets[zone]);
    }
    expect(datedSolarTerms('2026-11-23', 'bc_coast')?.utcOffsetHours).toBe(-7);
    expect(datedSolarTerms('2025-11-23', 'bc_rockies')?.utcOffsetHours).toBe(-7);
    expect(datedSolarTerms('2026-11-23', 'bc_rockies')?.utcOffsetHours).toBe(-6);
    expect(datedSolarTerms('2026-11-23', 'colorado')?.utcOffsetHours).toBe(-7);
    expect(datedSolarTerms('2026-11-23', 'lake_tahoe')?.utcOffsetHours).toBe(-8);
    expect(datedSolarTerms('2026-02-29', 'hokkaido')).toBeUndefined();
  });

  it('preserves a dry frozen surface in warm air and follows modeled meltwater', () => {
    expect(classifySurface(5, 0.03, 0, 0.1, 0.60, 0, 0.85)).toBe('Blue Ice');
    expect(classifySurface(5, 0.03, 0, 0.50, 0.15, 0, 0.85)).toBe('Sun Crust');
    expect(classifySurface(5, 0.19, 0, 0.08, 0.25, 0, 0.85)).toBe('Spring Corn');
    expect(classifySurface(0.5, 0.44, 0, 0.08, 0.25, 0, 0.85)).toBe('Heavy Slush');
  });

  it('uses the forecast surface rule for rider samples with an attached weather grid', () => {
    const field = new SnowField();
    const grid = (value: number) => new Float32Array(16).fill(value);
    field.applyWeatherSnapshot(grid(0), grid(0), grid(0.60), grid(0.18), grid(0), grid(0),
      4, grid(150), 'both', undefined, false, grid(5));
    expect(field.sampleSnow(0, 0).surfaceLabel).toBe('Spring Corn');
  });

  it('caps traffic scraping below Blue Ice on deep cold dry days while preserving thin-cover ice and preventing preset headline leaks', async () => {
    const buildBlock = (tempC: number, depthM: number) => {
      const times = ['2026-12-19', '2026-12-20'].flatMap((d) =>
        Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`),
      );
      return {
        current: {
          time: '2026-12-20T08:00', temperature_2m: tempC, relative_humidity_2m: 45,
          snow_depth: depthM, cloud_cover: 15, wind_speed_10m: 8, wind_direction_10m: 270, wind_gusts_10m: 12,
        },
        hourly: {
          time: times,
          temperature_2m: times.map(() => tempC),
          wet_bulb_temperature_2m: times.map(() => tempC - 2),
          relative_humidity_2m: times.map(() => 45),
          rain: times.map(() => 0),
          snowfall: times.map(() => 0),
          snow_depth: times.map(() => depthM),
          freezing_level_height: times.map(() => 400),
          cloud_cover: times.map(() => 15),
          visibility: times.map(() => 24000),
          wind_speed_10m: times.map(() => 8),
          wind_gusts_10m: times.map(() => 12),
          wind_direction_10m: times.map(() => 270),
          shortwave_radiation: times.map((_, i) => {
            const h = i % 24;
            return h >= 8 && h <= 16 ? 300 * Math.sin(((h - 7) / 10) * Math.PI) : 0;
          }),
        },
      };
    };

    for (const id of ['epic-vail-co', 'ikon-wp', 'epic-park-city-ut']) {
      const resort = getResortProfile(id);
      const sector = await loadResortSectorTerrain(id);
      const dryCold = parseOpenMeteoResortPayload(resort, [buildBlock(-12, 1.2), buildBlock(-16, 1.5)]);
      const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed: dryCold, hour: 15 });
      const h15 = engine.snapshot.hourly.find((h) => h.hour === 15)!;
      const trailSnow = h15.trailSnow ?? [];
      expect(trailSnow.length, id).toBeGreaterThan(0);
      expect(trailSnow.filter((t) => t.surface === 'Blue Ice'), id).toHaveLength(0);
      expect(Math.max(...trailSnow.map((t) => t.ice)), id).toBeLessThan(0.32);

      // Switching from cold_powder preset to dry live weather must not keep POWDER DAY headline
      engine.setScenario('cold_powder');
      const liveSnap = engine.setLiveFeed(dryCold, 12);
      expect(liveSnap.verdict.ratingLabel, id).not.toBe('POWDER DAY');
    }

    // Thin-cover slopes (18 cm base) still scrape down to Blue Ice under afternoon traffic
    const vail = getResortProfile('epic-vail-co');
    const vailSector = await loadResortSectorTerrain('epic-vail-co');
    const thinFeed = parseOpenMeteoResortPayload(vail, [buildBlock(-6, 0.18), buildBlock(-9, 0.22)]);
    const thinEngine = new MountainConditionsEngine(vailSector.resortProfile(vail), vailSector, { feed: thinFeed, hour: 15 });
    const thin15 = thinEngine.snapshot.hourly.find((h) => h.hour === 15)!;
    expect((thin15.trailSnow ?? []).some((t) => t.surface === 'Blue Ice')).toBe(true);
  });
});

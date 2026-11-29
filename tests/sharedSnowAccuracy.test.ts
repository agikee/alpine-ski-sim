import { describe, expect, it } from 'vitest';
import { computeSolarPosition } from '../src/sim/MountainConditionsEngine.ts';
import { REGION_TIME_ZONES } from '../src/sim/trailReports.ts';
import { datedSolarTerms } from '../src/sim/datedSolarTerms.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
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
});

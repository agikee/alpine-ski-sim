import { describe, expect, it } from 'vitest';
import {
  MountainConditionsEngine,
  computeConditionOutlook,
  computeExperienceReport,
} from '../src/sim/MountainConditionsEngine.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

describe('Intuitive Condition Clarity Outlook & Per-Trail Status Tiers', () => {
  it('produces AM/Mid/PM phases, 9 hourly items, peak window, and accurate trends for warm spring corn', () => {
    const resort = getResortProfile('heavenly-tahoe');
    const engine = new MountainConditionsEngine(resort);
    engine.setScenario('bluebird_corn');
    engine.solveAtHour(9.0);

    const outlook = computeConditionOutlook(engine.snapshot, 'frontside_carver');

    expect(outlook.phases).toHaveLength(3);
    expect(outlook.phases.map((p) => p.id)).toEqual(['am', 'mid', 'pm']);
    expect(outlook.phases[0].isActive).toBe(true);
    expect(outlook.phases[1].isActive).toBe(false);
    expect(outlook.phases[2].isActive).toBe(false);

    expect(outlook.hourly).toHaveLength(9);
    expect(outlook.hourly[0].hour).toBe(8);
    expect(outlook.hourly[8].hour).toBe(16);
    expect(outlook.hourly.some((h) => h.isBestWindow)).toBe(true);

    // Every hourly item has a valid short state & bounded 0..10 score
    for (const h of outlook.hourly) {
      expect(h.state.length).toBeGreaterThan(0);
      expect(h.score).toBeGreaterThanOrEqual(1);
      expect(h.score).toBeLessThanOrEqual(10);
      expect(['good', 'warn', 'low']).toContain(h.tier);
    }

    // Morning corduroy -> afternoon softening should give AM >= PM score
    expect(outlook.phases[0].score).toBeGreaterThanOrEqual(outlook.phases[2].score);

    // Late-day check at 16:00 reports Last Chair
    engine.solveAtHour(16.0);
    const lateOutlook = computeConditionOutlook(engine.snapshot, 'frontside_carver');
    expect(lateOutlook.trendLabel).toBe('→ Last Chair');
    expect(lateOutlook.phases[2].isActive).toBe(true);
  });

  it('recognizes cold powder conditions with high scores and powder states', () => {
    const resort = getResortProfile('niseko-jp');
    const engine = new MountainConditionsEngine(resort);
    engine.setScenario('cold_powder');
    engine.solveAtHour(10.0);

    const outlook = computeConditionOutlook(engine.snapshot, 'powder_freeride');
    expect(outlook.phases[0].score).toBeGreaterThanOrEqual(7.0);
    expect(outlook.hourly.some((h) => h.state === 'Pow')).toBe(true);
    expect(outlook.hourly.some((h) => h.tier === 'good')).toBe(true);
  });

  it('flags warm spring softening/slush states on a hot afternoon freeze-thaw day', () => {
    const resort = getResortProfile('heavenly-tahoe');
    const engine = new MountainConditionsEngine(resort);
    engine.setScenario('bluebird_corn');
    engine.setOverrides({ basePeakTempC: 11.5, cloudCover: 0.05 });
    expect(engine.overrides.basePeakTempC).toBe(11.5);
    engine.solveAtHour(12.0);

    const outlook = computeConditionOutlook(engine.snapshot, 'frontside_carver');
    expect(outlook.hourly.some((h) => h.state === 'Slush' || h.state === 'Corn')).toBe(true);
    expect(['declining', 'steady']).toContain(outlook.trend);
  });

  it('computes live per-trail good/warn/low tiers in SkierSimulation and flips to Wind Hold on gale gusts', () => {
    const resort = getResortProfile('heavenly-tahoe');
    const sector = getResortSectorTerrain('heavenly-tahoe');
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);

    // Prime cold morning corduroy -> majority good
    sim.setScenario('bluebird_corn');
    sim.setWeatherOverrides({ basePeakTempC: -2.0, summitWindKmh: 12, windGustKmh: 16 });
    expect(sim.conditions.overrides.basePeakTempC).toBe(-2.0);
    sim.setTimeOfDay(8.5);

    const morningTiers = sim.getAllTrailConditionTiers();
    expect(morningTiers.length).toBe(sector.compiledTrails.length);
    expect(morningTiers.length).toBeGreaterThan(4);
    expect(morningTiers.some((t) => t.tier === 'good')).toBe(true);

    // Severe summit gale -> trails flip to low / Wind Hold
    sim.setWeatherOverrides({ summitWindKmh: 88, windGustKmh: 108 });
    sim.setTimeOfDay(12.0);

    const galeTiers = sim.getAllTrailConditionTiers();
    expect(galeTiers.every((t) => t.tier === 'low' && t.shortState === 'Wind Hold')).toBe(true);
  });
});

it('keeps the modeled day identical across timeline positions and invalidates it after a weather edit', () => {
  const resort = getResortProfile('kirkwood-tahoe');
  const engine = new MountainConditionsEngine(resort, getResortSectorTerrain(resort.id));
  const opening = engine.solveAtHour(8);
  const closing = engine.solveAtHour(16);
  expect(closing.hourly).toEqual(opening.hourly);
  expect(closing.hourly[8].rideScore).toBeLessThan(opening.hourly[0].rideScore);
  expect(closing.surfaceStats.avgCorduroy).toBeLessThan(opening.surfaceStats.avgCorduroy);
  expect(engine.solveAtHour(11.37).hourly).toEqual(opening.hourly);
  expect(engine.solveAtHour(8).surfaceStats).toEqual(opening.surfaceStats);

  engine.setOverrides({ basePeakTempC: 16 });
  expect(engine.solveAtHour(8).hourly).not.toEqual(opening.hourly);
});

it('anchors the hourly outlook curve to the multi-factor experience score at the selected hour', () => {
  const resort = getResortProfile('heavenly-tahoe');
  const engine = new MountainConditionsEngine(resort, getResortSectorTerrain(resort.id));
  engine.setScenario('bluebird_corn');
  const snap = engine.solveAtHour(9.0);
  const exp = computeExperienceReport(snap, undefined, 'metric', 'frontside_carver');
  const outlook = computeConditionOutlook(snap, 'frontside_carver', exp.overallScore);
  const atNine = outlook.hourly.find((h) => h.hour === 9)!;
  expect(Math.abs(atNine.score - exp.overallScore)).toBeLessThanOrEqual(0.11);
});

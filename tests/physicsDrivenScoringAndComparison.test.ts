import { describe, expect, it } from 'vitest';
import {
  HEAVENLY_TAHOE_PROFILE,
  MountainConditionsEngine,
  computeExperienceReport,
  computeHeadToHeadComparison,
  computeRegionalRecommendation,
} from '../src/sim/MountainConditionsEngine.ts';
import { evaluateRegionalPhysicsRecommendation } from '../src/sim/ResortPhysicsBenchmark.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { DEFAULT_SIMULATION_FACTORS, SkierSimulation } from '../src/sim/SkierSimulation.ts';
import {
  getComparisonRegionForResort,
  getComparisonResorts,
  getResortProfile,
} from '../src/sim/resorts/resortRegistry.ts';
import type { SimulationTelemetry } from '../src/sim/types.ts';

describe('Physics-driven live scoring & multi-resort comparison', () => {
  it('emits finite biomechanical & kinematic telemetry and couples all metrics monotonically into computeExperienceReport', () => {
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);
    for (let i = 0; i < 45; i++) {
      sim.step(1 / 24);
    }
    const liveTel = sim.getTelemetry();

    expect(liveTel.activeSkiers).toBeGreaterThan(0);
    expect(Number.isFinite(liveTel.avgSpeedRatio)).toBe(true);
    expect(Number.isFinite(liveTel.avgSlipIntensity)).toBe(true);
    expect(Number.isFinite(liveTel.avgCarveG)).toBe(true);
    expect(Number.isFinite(liveTel.avgFatigue)).toBe(true);
    expect(Number.isFinite(liveTel.avgFear)).toBe(true);
    expect(Number.isFinite(liveTel.wipeoutRatePerMin)).toBe(true);
    expect(Number.isFinite(liveTel.brakingSharePct)).toBe(true);
    expect(liveTel.avgSpeedRatio!).toBeGreaterThan(0);
    expect(liveTel.avgSpeedRatio!).toBeLessThanOrEqual(1.25);

    const eng = new MountainConditionsEngine();
    eng.setScenario('bluebird_corn');
    const snap = eng.setResort(HEAVENLY_TAHOE_PROFILE, sector);

    const factorScore = (rep: ReturnType<typeof computeExperienceReport>, id: string): number =>
      rep.factors.find((f) => f.id === id)!.score;

    const baselineTel: SimulationTelemetry = {
      ...liveTel,
      peakMogulReliefCm: 7,
      scrapedIcePct: 8,
      nearMissPerMin: 0,
      wipeoutCount: 0,
      wipeoutRatePerMin: 0,
      liftWaitAvgSec: 18,
      avgSpeedKmh: 46,
      avgSpeedRatio: 0.92,
      avgSlipIntensity: 0.08,
      avgCarveG: 0.85,
      avgFatigue: 0.08,
      avgFear: 0.06,
      brakingSharePct: 8,
    };

    const baseExp = computeExperienceReport(snap, baselineTel);

    const slowWipedExp = computeExperienceReport(snap, {
      ...baselineTel,
      avgSpeedRatio: 0.34,
      avgFatigue: 0.85,
      wipeoutRatePerMin: 12,
      brakingSharePct: 58,
    });
    expect(slowWipedExp.overallScore).toBeLessThan(baseExp.overallScore - 0.5);
    expect(factorScore(slowWipedExp, 'smoothness')).toBeLessThan(factorScore(baseExp, 'smoothness'));
    expect(factorScore(slowWipedExp, 'powder_base')).toBeLessThan(factorScore(baseExp, 'powder_base'));
    expect(factorScore(slowWipedExp, 'flow')).toBeLessThan(factorScore(baseExp, 'flow'));

    const icySkidExp = computeExperienceReport(snap, {
      ...baselineTel,
      scrapedIcePct: 52,
      avgSlipIntensity: 0.65,
      avgCarveG: 0.12,
      avgFear: 0.78,
    });
    expect(icySkidExp.overallScore).toBeLessThan(baseExp.overallScore - 0.5);
    expect(factorScore(icySkidExp, 'grip')).toBeLessThan(factorScore(baseExp, 'grip'));
    expect(factorScore(icySkidExp, 'weather')).toBeLessThan(factorScore(baseExp, 'weather'));
  });

  it('populates real headless SkierSimulation telemetry on every Lake Tahoe comparison card and cites Sim stats', () => {
    const rec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'jan',
      selectedHour: 11,
      equipmentMode: 'both',
      skierCount: 220,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: DEFAULT_SIMULATION_FACTORS,
    });

    expect(rec.rankings).toHaveLength(4);
    expect(rec.winnerReason).not.toContain('— Sim:');
    expect(rec.winnerReason).toMatch(/lift|grip|groomers|moguls|bumps/i);
    for (const r of rec.rankings) {
      expect(r.simTelemetry).toBeDefined();
      expect(r.simTelemetry!.activeSkiers).toBeGreaterThan(0);
      expect(r.simTelemetry!.avgSpeedKmh).toBeGreaterThan(0);
      expect(r.simTelemetry!.avgSpeedRatio!).toBeGreaterThan(0);
      // Hourly score at selected hour (11:00) must reconcile with the headline Overall score
      const h11 = r.hourlyScores?.find((p) => p.hour === 11)?.score;
      expect(h11).toBeDefined();
      expect(Math.abs((h11 ?? 0) - r.score)).toBeLessThanOrEqual(0.15);
    }
  });

  it('provides multi-resort comparison regions for South Korea, European Alps, and nearby fallback for solo regions', () => {
    const gangwon = getComparisonResorts('south_korea_gangwon');
    expect(gangwon.length).toBeGreaterThanOrEqual(5);
    expect(gangwon.some((r) => r.id === 'kr-phoenix-pyeongchang')).toBe(true);
    expect(getComparisonRegionForResort(gangwon[0])).toBe('south_korea_gangwon');

    const swiss = getComparisonResorts('swiss_alps');
    expect(swiss.length).toBeGreaterThanOrEqual(4);
    expect(swiss.some((r) => r.id === 'epic-verbier-ch')).toBe(true);

    // Solo scheduled region (Tohoku / Zao Onsen) expands to nearby Japanese resorts for comparison
    const tohokuCompare = getComparisonResorts('tohoku');
    expect(tohokuCompare.length).toBeGreaterThanOrEqual(2);
    expect(tohokuCompare[0].id).toBe('zao-onsen-jp');
  });

  it('propagates crowd, singles-line, and warm What-If overrides into non-active sibling resorts via physics benchmarks', () => {
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    const eng = new MountainConditionsEngine();
    eng.setScenario('bluebird_corn');
    eng.solveAtHour(13);
    const coolHeavenlySnap = eng.setResort(HEAVENLY_TAHOE_PROFILE, sector);

    const openSinglesRec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'jan',
      selectedHour: 13,
      equipmentMode: 'both',
      skierCount: 80,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: DEFAULT_SIMULATION_FACTORS,
      activeSnap: coolHeavenlySnap,
    });

    const packedNoSinglesRec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'jan',
      selectedHour: 13,
      equipmentMode: 'both',
      skierCount: 340,
      skillMix: 'beginner_holiday',
      singlesLineOpen: false,
      factors: DEFAULT_SIMULATION_FACTORS,
      activeSnap: coolHeavenlySnap,
    });

    const siblingOpen = openSinglesRec.rankings.find((r) => r.resort.id !== HEAVENLY_TAHOE_PROFILE.id)!;
    const siblingPacked = packedNoSinglesRec.rankings.find((r) => r.resort.id === siblingOpen.resort.id)!;
    expect(siblingPacked.simTelemetry!.liftWaitAvgSec).toBeGreaterThan(
      siblingOpen.simTelemetry!.liftWaitAvgSec,
    );
    expect(siblingPacked.score).toBeLessThan(siblingOpen.score);

    const engWarm = new MountainConditionsEngine();
    engWarm.setScenario('bluebird_corn');
    engWarm.solveAtHour(13);
    engWarm.setResort(HEAVENLY_TAHOE_PROFILE, sector);
    const warmHeavenlySnap = engWarm.setOverrides({
      basePeakTempC: engWarm.overrides.basePeakTempC + 9,
    });

    const warmRec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'jan',
      selectedHour: 13,
      equipmentMode: 'both',
      skierCount: 80,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: DEFAULT_SIMULATION_FACTORS,
      activeSnap: warmHeavenlySnap,
    });

    const siblingWarm = warmRec.rankings.find((r) => r.resort.id === siblingOpen.resort.id)!;
    expect(siblingWarm.midTempC - siblingOpen.midTempC).toBeGreaterThan(7);
    expect(siblingWarm.score).toBeLessThan(siblingOpen.score);
  });
});

it('reports a full wind closure and favors resorts with a lift running', () => {
  const resort = getResortProfile('kirkwood-tahoe');
  const sim = new SkierSimulation();
  sim.setResortWithSector(resort, getResortSectorTerrain(resort.id));
  const snap = sim.setWeatherOverrides({ summitWindKmh: 120, windGustKmh: 150 });
  const telemetry = sim.getTelemetry();
  expect(telemetry.openLiftsCount).toBe(0);
  const report = computeExperienceReport(snap, telemetry);
  expect(report.factors.find((factor) => factor.id === 'flow')?.detail).toBe('All Lifts Closed');

  const rec = computeRegionalRecommendation({
    regionId: 'lake_tahoe',
    scenarioId: snap.scenarioId,
    season: snap.season,
    activeSnap: snap,
    activeTelemetry: telemetry,
  });
  const closed = rec.rankings.find((row) => row.resort.id === resort.id)!;
  expect(closed.standoutTag).toBe('All lifts closed');
  expect(rec.winner.resort.id).not.toBe(resort.id);
  expect(computeHeadToHeadComparison(rec.winner, closed).liftWaitSecDelta).toBeNull();
});

it('keeps full alpine mountains ahead of <180m micro-hills for carving while keeping beginner hills competitive for families', async () => {
  const { loadRegionalPhysicsRecommendation } = await import('../src/sim/ResortPhysicsBenchmark.ts');
  const { loadResortSectorTerrain } = await import('../src/sim/ResortSectorTerrain.ts');
  const anchor = getResortProfile('kr-phoenix-pyeongchang');
  const sector = await loadResortSectorTerrain(anchor.id);
  const snap = new MountainConditionsEngine(anchor, sector).setScenario('bluebird_corn');

  const carverRec = await loadRegionalPhysicsRecommendation({
    regionId: 'south_korea_gangwon',
    scenarioId: 'bluebird_corn',
    season: snap.season,
    selectedHour: 9.5,
    equipmentMode: 'both',
    riderProfile: 'frontside_carver',
    skierCount: 140,
    skillMix: 'balanced',
    singlesLineOpen: true,
    activeSnap: snap,
    units: 'metric',
  });
  const high1 = carverRec.rankings.find((r) => r.resort.id === 'kr-high1')!;
  const phoenix = carverRec.rankings.find((r) => r.resort.id === 'kr-phoenix-pyeongchang')!;
  const welli = carverRec.rankings.find((r) => r.resort.id === 'kr-welli-hilli-park')!;
  expect(high1.score).toBeGreaterThan(welli.score);
  expect(phoenix.score).toBeGreaterThan(welli.score);

  const familyRec = await loadRegionalPhysicsRecommendation({
    regionId: 'south_korea_gangwon',
    scenarioId: 'bluebird_corn',
    season: snap.season,
    selectedHour: 9.5,
    equipmentMode: 'both',
    riderProfile: 'family_beginner',
    skierCount: 140,
    skillMix: 'balanced',
    singlesLineOpen: true,
    activeSnap: snap,
    units: 'metric',
  });
  const welliFamily = familyRec.rankings.find((r) => r.resort.id === 'kr-welli-hilli-park')!;
  expect(welliFamily.score).toBeGreaterThanOrEqual(8.5);
});

import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { runnerTimeout } from './runnerTimeout.ts';
import {
  HEAVENLY_TAHOE_PROFILE,
  MountainConditionsEngine,
  computeExperienceReport,
  computeRegionalRecommendation,
  computeResortComparisonScores,
  computeSolarPosition,
} from '../src/sim/MountainConditionsEngine.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import {
  REGION_LIST,
  RESORT_LIST,
  RESORT_REGISTRY,
  getResortProfile,
  getResortsByRegion,
} from '../src/sim/resorts/resortRegistry.ts';
import type { ResortProfile } from '../src/sim/types.ts';

describe('MountainConditionsEngine (Solar, Lapse Rate, Wind & Snowpack Physics)', () => {
  it('rebuilds base depth from settled snow, overnight snow and snowfall through the selected time', () => {
    const eng = new MountainConditionsEngine();
    eng.setScenario('cold_powder');
    eng.setOverrides({ settledBaseCm: 80, overnightFreshCm: 12, basePeakTempC: -6, snowfallCmHr: 2 });
    expect(eng.solveAtHour(8).baseDepthCm).toBe(92);
    expect(eng.solveAtHour(9.25).baseDepthCm).toBeCloseTo(94.5);
    expect(eng.solveAtHour(8).baseDepthCm).toBe(92);
    expect(eng.setScenario('bluebird_corn').baseDepthCm).toBe(80);
    eng.setOverrides({ settledBaseCm: 0, basePeakTempC: 10, snowfallCmHr: 0 });
    expect(eng.solveAtHour(16).baseDepthCm).toBe(0);
  });

  it('computes accurate astronomical solar elevation and East-to-West sweep at Heavenly Tahoe (38.935°N)', () => {
    const janNoon = computeSolarPosition(HEAVENLY_TAHOE_PROFILE.latitudeDeg, 'jan', 12.15, HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg);
    const febNoon = computeSolarPosition(HEAVENLY_TAHOE_PROFILE.latitudeDeg, 'feb', 12.15, HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg);
    const marNoon = computeSolarPosition(HEAVENLY_TAHOE_PROFILE.latitudeDeg, 'mar', 12.15, HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg);

    expect(marNoon.elevationDeg).toBeGreaterThan(febNoon.elevationDeg + 8);
    expect(febNoon.elevationDeg).toBeGreaterThan(janNoon.elevationDeg + 5);
    expect(marNoon.azimuthDeg).toBeGreaterThan(170);
    expect(marNoon.azimuthDeg).toBeLessThan(190);

    const am = computeSolarPosition(HEAVENLY_TAHOE_PROFILE.latitudeDeg, 'mar', 9.0, HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg);
    const pm = computeSolarPosition(HEAVENLY_TAHOE_PROFILE.latitudeDeg, 'mar', 15.5, HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg);
    expect(am.azimuthDeg).toBeLessThan(140);
    expect(pm.azimuthDeg).toBeGreaterThan(225);
    expect(am.sunDir.x).toBeLessThan(-0.4); // Morning East sky
    expect(pm.sunDir.x).toBeGreaterThan(0.4); // Afternoon West sky
  });

  it('enforces alpine elevation lapse rate between California Base (1,993m) and Sky Summit (3,068m)', () => {
    const eng = new MountainConditionsEngine();
    const snap = eng.solveAtHour(13.5);
    expect(snap.currentPoint.summitTempC).toBeLessThan(snap.currentPoint.midTempC - 2.5);
    expect(snap.currentPoint.midTempC).toBeLessThan(snap.currentPoint.baseTempC - 2.5);

    // Zero-degree freezing level must sit meaningfully between base (1993m) and summit (3068m)
    expect(snap.currentPoint.freezingLevelM).toBeGreaterThan(HEAVENLY_TAHOE_PROFILE.baseElevationM);
    expect(snap.currentPoint.freezingLevelM).toBeLessThan(HEAVENLY_TAHOE_PROFILE.summitElevationM);
  });

  it('produces morning-east vs afternoon-west slope solar asymmetry across Sky Canyon and Ridge Run', () => {
    const eng = new MountainConditionsEngine();
    eng.solveAtHour(9.0);
    const eastWallAm = eng.sampleWeatherAtWorld(82, -165).sun;
    const westWallAm = eng.sampleWeatherAtWorld(-82, -165).sun;
    expect(eastWallAm).toBeGreaterThan(westWallAm + 0.08);

    eng.solveAtHour(15.25);
    const eastWallPm = eng.sampleWeatherAtWorld(82, -165).sun;
    const westWallPm = eng.sampleWeatherAtWorld(-82, -165).sun;
    expect(westWallPm).toBeGreaterThan(eastWallPm + 0.08);
  });

  it('models melt->slush->shadow-refreeze in Bluebird Corn and wind/flat-light slowdown in storms', () => {
    const sim = new SkierSimulation();

    // 1. Bluebird Spring Corn warms base snow into wetness by afternoon, then refreezes shaded areas
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(8.5);
    const baseAmWet = sim.conditions.sampleWeatherAtWorld(12, 210).wetness;
    sim.setTimeOfDay(14.5);
    const basePmWet = sim.conditions.sampleWeatherAtWorld(12, 210).wetness;
    expect(basePmWet).toBeGreaterThan(baseAmWet + 0.15);

    // 2. Cold Tahoe Blower Pow yields high morning powder freshness, POWDER DAY verdict & preserves edge stashes later
    sim.setTimeOfDay(9.5);
    const powSnap = sim.setScenario('cold_powder');
    const powMidMorning = sim.conditions.sampleWeatherAtWorld(-6, -90).powder;
    expect(powMidMorning).toBeGreaterThan(0.50);
    expect(powSnap.currentPoint.summitTempC).toBeLessThan(-5);
    expect(powSnap.verdict.ratingLabel).toBe('POWDER DAY');
    sim.setTimeOfDay(14.5);
    const trackedCenterPow = sim.conditions.sampleWeatherAtWorld(-6, -90).powder;
    const edgeStashPow = sim.conditions.sampleWeatherAtWorld(-42, -165).powder;
    expect(edgeStashPow).toBeGreaterThan(trackedCenterPow);

    // Thermal guard: sub-zero Sky Summit must never classify as Heavy Slush in afternoon sun
    sim.setScenario('bluebird_corn');
    const pmCorn = sim.setTimeOfDay(14.5);
    expect(pmCorn.zones[0].tempC).toBeLessThan(0);
    expect(pmCorn.zones[0].surfaceLabel).not.toBe('Heavy Slush');

    // 3. Overcast Flat Light & Wind severely reduces visibility contrast and slows chairlift haul speed
    const windSnap = sim.setScenario('flat_light_wind');
    expect(windSnap.currentPoint.visibilityContrast).toBeLessThan(0.42);
    expect(windSnap.liftWindFactor).toBeLessThanOrEqual(0.55);
    expect(sim.lift.windSpeedScale).toBe(windSnap.liftWindFactor);
  });

  it('decouples solar timezone, compass aspect, elevation band, and vista flags across different resort profiles', () => {
    const nisekoProfile: ResortProfile = {
      id: 'niseko-united',
      name: 'Niseko United',
      shortName: 'NISEKO JAPAN',
      region: 'Hokkaido, Japan',
      latitudeDeg: 42.86,
      longitudeDeg: 140.68,
      utcOffsetHours: 9,
      lapseRateCPerKm: 6.2,
      baseElevationM: 260,
      midElevationM: 730,
      summitElevationM: 1200,
      downhillCompassBearingDeg: 135,
      westTrailName: 'Hanazono Bowl',
      eastTrailName: 'Hirafu Chute',
      steepPitchName: 'King Pitch',
      summitZoneName: 'Annupuri Peak',
      baseZoneName: 'Hirafu Base',
      hasDistantLakeVista: false,
    };

    const sim = new SkierSimulation();
    const heavenlySnap = sim.conditions.snapshot;
    const nisekoSnap = sim.setResort(nisekoProfile);

    expect(nisekoSnap.resort.id).toBe('niseko-united');
    expect(nisekoSnap.resort.hasDistantLakeVista).toBe(false);
    expect(nisekoSnap.zones[0].title).toBe('Annupuri Peak');
    expect(nisekoSnap.zones[0].elevationM).toBe(1200);
    expect(nisekoSnap.zones[2].title).toBe('Hirafu Base');
    expect(nisekoSnap.zones[2].elevationM).toBe(260);
    expect(nisekoSnap.verdict.headline).not.toContain('Heavenly');
    expect(['Hanazono Bowl', 'Hirafu Chute'].some((t) => nisekoSnap.verdict.bestZone.includes(t))).toBe(true);

    // Clear dry-chalk override triggers resort-named PRIME GO headline cleanly
    const primeSnap = sim.setWeatherOverrides({ basePeakTempC: 1.0, cloudCover: 0.08, snowfallCmHr: 0, summitWindKmh: 15 });
    expect(primeSnap.verdict.headline).toContain('Niseko United');

    // Longitude/timezone solar noon in Niseko (140.68°E vs 135°E UTC+9 meridian => ~11:37 JST)
    const nisekoNoon = computeSolarPosition(42.86, 'jan', 11.62, 135, 140.68, 9);
    expect(nisekoNoon.azimuthDeg).toBeGreaterThan(172);
    expect(nisekoNoon.azimuthDeg).toBeLessThan(188);

    // Contrasting downhill compass bearing (SE 135° vs NNW 355°) rotates world sunDir significantly
    expect(
      Math.hypot(
        nisekoSnap.solar.sunDir.x - heavenlySnap.solar.sunDir.x,
        nisekoSnap.solar.sunDir.z - heavenlySnap.solar.sunDir.z,
      ),
    ).toBeGreaterThan(1.0);
  });

  it('registers all modeled resorts by region and computes comparative scores', async () => {
    const ids = [
      'heavenly-tahoe',
      'palisades-tahoe',
      'kirkwood-tahoe',
      'northstar-tahoe',
      'mammoth-ca',
      'june-ca',
      'whistler-bc',
      'cypress-bc',
      'niseko-jp',
      'rusutsu-jp',
      'furano-jp',
      'zao-onsen-jp',
      'epic-breckenridge-co',
      'ikon-wp',
      'epic-keystone-co',
      'ikon-bri',
      'ikon-sol',
      'epic-vail-co',
      'ikon-aba',
      'epic-beaver-creek-co',
      'ikon-cop',
      'ikon-sb',
      'epic-stevens-pass-wa',
      'ikon-crm',
      'epic-afton-alps-mn',
      'epic-mount-snow-vt',
      'epic-okemo-vt',
      'epic-park-city-ut',
      'ikon-bbm-bm',
      'ikon-bbm-ss',
      'ikon-bhr',
      'ikon-big',
      'ikon-blm',
      'ikon-bmr',
      'ikon-loo',
      'ikon-slf',
      'ikon-sno',
      'ikon-snq',
      'ikon-snq-alp',
      'ikon-srv',
      'ikon-str',
      'ikon-sug',
      'epic-fernie-alpine-resort-bc',
      'epic-kicking-horse-bc',
      'ikon-trb',
      'epic-wildcat-nh',
      'epic-nakiska-ab',
      'epic-stowe-vt',
      'epic-crested-butte-co',
      'ikon-szm',
      'ikon-svmr',
      'ikon-asn-ajax',
      'ikon-asn-hil',
      'ikon-asn-btm',
      'ikon-asn-sm',
    ];
    expect(RESORT_LIST.map((r) => r.id)).toEqual(ids);
    expect(REGION_LIST.map((r) => r.id)).toEqual(['lake_tahoe', 'eastern_sierra', 'bc_coast', 'hokkaido', 'tohoku', 'colorado', 'utah', 'washington_cascades', 'minnesota', 'vermont', 'san_bernardino', 'michigan', 'montana', 'ontario', 'new_hampshire', 'maine', 'west_virginia', 'bc_rockies', 'quebec', 'alberta', 'idaho_panhandle']);
    expect(getResortsByRegion('washington_cascades').map(r => r.id)).toEqual(['epic-stevens-pass-wa', 'ikon-crm', 'ikon-snq', 'ikon-snq-alp']);
    expect(getResortsByRegion('lake_tahoe').length).toBe(4);
    expect(getResortsByRegion('eastern_sierra').length).toBe(2);
    expect(getResortsByRegion('bc_coast').length).toBe(2);
    expect(getResortsByRegion('hokkaido').length).toBe(3);
    expect(getResortsByRegion('tohoku').map(resort => resort.id)).toEqual(['zao-onsen-jp']);
    for (const id of ids) {
      expect(RESORT_REGISTRY[id]).toBeDefined();
      expect(getResortProfile(id).id).toBe(id);
    }

    expect(getResortProfile('palisades-tahoe').snotelTriplet).toBe('784:CA:SNTL');
    expect(getResortProfile('palisades-tahoe').hasDistantLakeVista).toBe(true);
    expect(getResortProfile('mammoth-ca').hasDistantLakeVista).toBe(false);
    expect(getResortProfile('heavenly-tahoe').hasDistantLakeVista).toBe(true);

    // Let the runner process messages between regions during the first catalog comparison.
    const regionalPowScores: Record<string, number> = {};
    for (const region of REGION_LIST) {
      const resorts = getResortsByRegion(region.id);
      Object.assign(regionalPowScores, computeResortComparisonScores('cold_powder', 'jan', resorts));
      await setImmediate();
    }
    const powScores = computeResortComparisonScores('cold_powder', 'jan');
    expect(powScores).toEqual(regionalPowScores);
    const cornScores = computeResortComparisonScores('bluebird_corn', 'mar');

    for (const id of ids) {
      expect(powScores[id]).toBeGreaterThanOrEqual(1.0);
      expect(powScores[id]).toBeLessThanOrEqual(10.0);
      expect(cornScores[id]).toBeGreaterThanOrEqual(1.0);
      expect(cornScores[id]).toBeLessThanOrEqual(10.0);
    }
    // Cold Powder JaPow in Niseko beats heavy/low-base storms or differs cleanly from Whistler coastal base
    expect(powScores['niseko-jp']).not.toBe(powScores['whistler-bc']);
  }, runnerTimeout(30_000, 120_000));

  it('couples clear-sky longwave cooling, rain-on-snow elevation line, thin base wear, and discipline mogul build', () => {
    // 1. Clear-sky longwave cooling keeps low-angle winter morning snow firmer than warm overcast cloud cover
    const clearEng = new MountainConditionsEngine();
    clearEng.setScenario('sierra_cement');
    clearEng.setSeason('jan');
    clearEng.setOverrides({ basePeakTempC: 4.5, cloudCover: 0.05, snowfallCmHr: 0, summitWindKmh: 15, overnightFreshCm: 0 });
    const clearSnap = clearEng.solveAtHour(9.5);

    const cloudyEng = new MountainConditionsEngine();
    cloudyEng.setScenario('sierra_cement');
    cloudyEng.setSeason('jan');
    cloudyEng.setOverrides({ basePeakTempC: 4.5, cloudCover: 0.95, snowfallCmHr: 0, summitWindKmh: 15, overnightFreshCm: 0 });
    const cloudySnap = cloudyEng.solveAtHour(9.5);

    const clearWest = clearEng.sampleWeatherAtWorld(-52, 140);
    const cloudyWest = cloudyEng.sampleWeatherAtWorld(-52, 140);
    expect(clearSnap.currentPoint.cloudCover).toBeLessThan(0.15);
    expect(cloudySnap.currentPoint.cloudCover).toBeGreaterThan(0.90);
    expect(clearWest.wetness).toBeLessThan(cloudyWest.wetness);

    // 2. Warm maritime storm produces Rain-on-Snow mass loss at warm base while sub-zero summit builds powder depth
    const stormEng = new MountainConditionsEngine();
    stormEng.setScenario('sierra_cement');
    stormEng.setOverrides({ settledBaseCm: 100, overnightFreshCm: 0, basePeakTempC: 5.5, snowfallCmHr: 3.0 });
    const stormSnap = stormEng.solveAtHour(15.0);
    expect(stormSnap.isRainingAtBase).toBe(true);
    expect(stormSnap.baseDepthCm).toBeLessThan(100);
    expect(stormSnap.summitDepthCm).toBeGreaterThan(100);
    expect(stormEng.sampleWeatherAtWorld(18, -242).powder).toBeGreaterThan(0.30);

    // 3. Thin settled base (< 25cm) degrades rideability score, raises steep ice, and triggers THIN COVER verdict
    const thinEng = new MountainConditionsEngine();
    thinEng.setScenario('bluebird_corn');
    thinEng.setOverrides({ settledBaseCm: 15, overnightFreshCm: 0, summitWindKmh: 15 });
    const thinSnap = thinEng.solveAtHour(14.0);
    expect(thinSnap.verdict.ratingLabel).toBe('THIN COVER');

    const deepEng = new MountainConditionsEngine();
    deepEng.setScenario('bluebird_corn');
    deepEng.setOverrides({ settledBaseCm: 180, overnightFreshCm: 0, summitWindKmh: 15 });
    const deepSnap = deepEng.solveAtHour(14.0);
    expect(thinSnap.verdict.overallScore).toBeLessThan(deepSnap.verdict.overallScore);
    const midIdx = 64 * 128 + 64; // center steep pitch cell
    expect(thinEng.iceGrid[midIdx]).toBeGreaterThan(deepEng.iceGrid[midIdx]);

    // 4. Ski Only mode generates deeper afternoon macro mogul amplitude than Snowboard Only mode
    deepEng.setEquipmentMode('ski_only');
    deepEng.solveAtHour(14.5);
    const skiMogulAmp = deepEng.mogulGrid[midIdx];
    deepEng.setEquipmentMode('snowboard_only');
    deepEng.solveAtHour(14.5);
    const boardMogulAmp = deepEng.mogulGrid[midIdx];
    expect(skiMogulAmp).toBeGreaterThan(boardMogulAmp * 1.4);
  });

  it('computes multi-factor ExperienceReport rewarding powder, low moguls, and low ice while penalizing wear and thin base', () => {
    const powEng = new MountainConditionsEngine(getResortProfile('palisades-tahoe'));
    powEng.setScenario('cold_powder');
    powEng.setSeason('jan');
    powEng.setOverrides({ settledBaseCm: 140, overnightFreshCm: 34 });
    const powSnap = powEng.solveAtHour(10);

    const iceEng = new MountainConditionsEngine(getResortProfile('palisades-tahoe'));
    iceEng.setScenario('freeze_thaw_ice');
    iceEng.setSeason('jan');
    const iceSnap = iceEng.solveAtHour(10);

    const thinEng = new MountainConditionsEngine(getResortProfile('palisades-tahoe'));
    thinEng.setScenario('bluebird_corn');
    thinEng.setOverrides({ settledBaseCm: 12, overnightFreshCm: 0 });
    const thinSnap = thinEng.solveAtHour(10);

    expect(powSnap.experience.factors.map((f) => f.id)).toEqual([
      'powder_base',
      'smoothness',
      'grip',
      'weather',
      'flow',
    ]);
    for (const f of powSnap.experience.factors) {
      expect(f.score).toBeGreaterThanOrEqual(1);
      expect(f.score).toBeLessThanOrEqual(10);
    }

    const powFactor = powSnap.experience.factors.find((f) => f.id === 'powder_base')!;
    const thinPowFactor = thinSnap.experience.factors.find((f) => f.id === 'powder_base')!;
    expect(powSnap.experience.overallScore).toBeGreaterThan(iceSnap.experience.overallScore);
    expect(powSnap.experience.overallScore).toBeGreaterThan(thinSnap.experience.overallScore);
    expect(powFactor.score).toBeGreaterThan(thinPowFactor.score);

    const baseTelemetry = {
      activeSkiers: 200,
      totalSkiers: 250,
      avgSpeedKmh: 36,
      scrapedIcePct: 1,
      mogulIndex: 2,
      peakMogulReliefCm: 2,
      nearMissPerMin: 1,
      wipeoutCount: 0,
      liftOccupancyAvg: 4.5,
      liftOccupancyPct: 75,
      liftQueueGroups: 4,
      liftQueueSingles: 2,
      liftWaitAvgSec: 5,
      singlesEfficiencyDeltaPct: 28,
      snowcatActive: false,
      trackedOutPct: 5,
    };
    const wornTelemetry = {
      ...baseTelemetry,
      scrapedIcePct: 42,
      mogulIndex: 55,
      peakMogulReliefCm: 48,
      trackedOutPct: 78,
    };

    const freshExp = computeExperienceReport(powSnap, baseTelemetry, 'metric');
    const wornExp = computeExperienceReport(powSnap, wornTelemetry, 'metric');
    expect(freshExp.factors.find((f) => f.id === 'smoothness')!.score).toBeGreaterThan(
      wornExp.factors.find((f) => f.id === 'smoothness')!.score + 2,
    );
    expect(freshExp.factors.find((f) => f.id === 'grip')!.score).toBeGreaterThan(
      wornExp.factors.find((f) => f.id === 'grip')!.score + 3,
    );
    expect(freshExp.overallScore).toBeGreaterThan(wornExp.overallScore);
  });

  it('computes RegionalRecommendation with descending ranks and shifts Tahoe #1 pick under wind vs cold powder', () => {
    const tahoePow = computeRegionalRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'cold_powder',
      season: 'jan',
    });
    expect(tahoePow.rankings.length).toBe(4);
    expect(tahoePow.winner.rank).toBe(1);
    expect(tahoePow.winnerReason.length).toBeGreaterThan(10);
    for (let i = 1; i < tahoePow.rankings.length; i++) {
      expect(tahoePow.rankings[i - 1].score).toBeGreaterThanOrEqual(tahoePow.rankings[i].score);
      expect(tahoePow.rankings[i].rank).toBe(i + 1);
    }
    expect(['kirkwood-tahoe', 'palisades-tahoe']).toContain(tahoePow.winner.resort.id);

    const tahoeWind = computeRegionalRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'flat_light_wind',
      season: 'feb',
    });
    const northstarRank = tahoeWind.rankings.find((r) => r.resort.id === 'northstar-tahoe')!;
    const palisadesRank = tahoeWind.rankings.find((r) => r.resort.id === 'palisades-tahoe')!;
    expect(northstarRank.score).toBeGreaterThan(palisadesRank.score);
  });
});

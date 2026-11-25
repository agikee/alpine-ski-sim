import { describe, expect, it } from 'vitest';
import { checkLocalSolveTarget } from './solveLatency.ts';
import { getSlopeAngleDeg } from '../src/sim/BowlTerrain.ts';
import { ChairliftSystem } from '../src/sim/ChairliftSystem.ts';
import {
  HEAVENLY_TAHOE_PROFILE,
  MountainConditionsEngine,
  classifyFreshSnow,
  classifyMogulScale,
  classifyWindImpact,
  formatDepth,
  formatElev,
  formatSnowRate,
  formatTemp,
  formatWind,
  lerpAngleDeg,
} from '../src/sim/MountainConditionsEngine.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';

describe('20-Iteration Engine Deep Physics Verification', () => {
  it('wraps wind direction shortest-arc across North (350° -> 10°) and applies wet-bulb phase partitioning', () => {
    const midNorth = lerpAngleDeg(350, 10, 0.5);
    expect(midNorth < 1 || midNorth > 359).toBe(true);
    expect(lerpAngleDeg(10, 350, 0.5) < 1 || lerpAngleDeg(10, 350, 0.5) > 359).toBe(true);

    // Dry air (+2.2°C @ 18% RH) cools hydrometeors below freezing, whereas humid air (96% RH) rains at base
    const dryEng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    dryEng.setOverrides({ basePeakTempC: 2.2, relativeHumidityPct: 18, snowfallCmHr: 3.0, rainMmHr: 0 });
    const drySnap = dryEng.solveAtHour(13.5);

    const wetEng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    wetEng.setOverrides({ basePeakTempC: 2.2, relativeHumidityPct: 96, snowfallCmHr: 3.0, rainMmHr: 0 });
    const wetSnap = wetEng.solveAtHour(13.5);

    expect(drySnap.isRainingAtBase).toBe(false);
    expect(wetSnap.isRainingAtBase).toBe(true);
    expect(drySnap.snowLineM).toBeLessThan(wetSnap.snowLineM);
  });

  it('models conifer canopy shade on tree islands, sky-view diffuse light, and orographic summit snowfall boost', () => {
    const eng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    eng.setScenario('bluebird_corn');
    const snap = eng.solveAtHour(12.2);

    // Tree island at (0, -155) receives less direct solar burn than open adjacent East run (55, -155)
    const treeSun = eng.sampleWeatherAtWorld(0, -155).sun;
    const openSun = eng.sampleWeatherAtWorld(55, -155).sun;
    expect(openSun).toBeGreaterThan(treeSun + 0.12);

    // Shaded overcast sky still delivers non-zero diffuse sky-view illumination
    eng.setOverrides({ cloudCover: 0.92 });
    eng.solveAtHour(12.2);
    expect(eng.sampleWeatherAtWorld(-90, -165).sun).toBeGreaterThan(0.01);

    // Orographic storm accumulates greater snow depth toward summit than base
    const stormEng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    stormEng.setScenario('cold_powder');
    stormEng.setOverrides({ settledBaseCm: 100, overnightFreshCm: 0, basePeakTempC: -4, snowfallCmHr: 3.5 });
    const stormSnap = stormEng.solveAtHour(15.0);
    expect(stormSnap.summitDepthCm).toBeGreaterThan(stormSnap.baseDepthCm + 8);
    expect(snap.meanPackDensityKgM3).toBeGreaterThan(95);
  });

  it('drains excess funicular slush faster on steep pitches than flat aprons (Colbeck two-regime hydrology)', () => {
    // Isolate slope drainage from elevation temperature differences using zero lapse rate
    const flatLapseResort = { ...HEAVENLY_TAHOE_PROFILE, id: 'colbeck-test', lapseRateCPerKm: 0 };
    const eng = new MountainConditionsEngine(flatLapseResort);
    eng.setScenario('bluebird_corn');
    eng.setOverrides({ basePeakTempC: 9.0, cloudCover: 0.05, snowfallCmHr: 0, summitWindKmh: 15 });
    eng.solveAtHour(15.0);

    // Mid steep wall (~25 deg) at (0, 28) vs gentle base apron (<6.5 deg) at (0, 258)
    expect(getSlopeAngleDeg(0, 28)).toBeGreaterThan(22);
    expect(getSlopeAngleDeg(0, 258)).toBeLessThan(6.5);
    const steepWet = eng.sampleWeatherAtWorld(0, 28).wetness;
    const flatWet = eng.sampleWeatherAtWorld(0, 258).wetness;
    expect(steepWet).toBeLessThan(flatWet);
  });

  it('distinguishes breakable crust over soft snow, crust-gated thermal creep, and outer Snowcat seam', () => {
    const field = new SnowField();
    const n128 = 128 * 128;
    const cord = new Float32Array(n128).fill(0.5);
    const zeros = new Float32Array(n128);
    const powSoft = new Float32Array(n128).fill(0.55);
    const crustThin = new Float32Array(n128).fill(0.45);
    const crustBoiler = new Float32Array(n128).fill(0.88);

    // Thin crust over loose powder -> high breakableCrust & punch-through drag
    field.applyWeatherSnapshot(cord, zeros, zeros, zeros, powSoft, crustThin, 128);
    const breakable = field.sampleSnow(0, 30);
    expect(breakable.breakableCrust).toBeGreaterThan(0.25);

    // Thick supportable melt-freeze boiler (no soft layer beneath)
    field.applyWeatherSnapshot(cord, zeros, zeros, zeros, zeros, crustBoiler, 128);
    const supportable = field.sampleSnow(0, 30);
    expect(supportable.breakableCrust).toBeLessThan(breakable.breakableCrust * 0.4);
    expect(breakable.friction).toBeGreaterThan(supportable.friction);
    expect(breakable.hazardCost).toBeGreaterThan(supportable.hazardCost);

    // Snowcat grooms interior deck cleanly while leaving a subtle 0.024m outer tiller lip
    field.resetCondition('corduroy');
    field.applyGroomerSwath(0, 30, 0, 14.0);
    expect(field.sampleSnow(0, 30).mogulHeight).toBeCloseTo(0, 2);
    expect(field.sampleSnow(7.45, 30).mogulHeight).toBeGreaterThanOrEqual(0.012);

    // Conservative crust-gated thermal creep smooths soft un-crusted bumps faster than refrozen crust bumps
    const uncrusted = new SnowField();
    const encrusted = new SnowField();
    for (let i = 0; i < 30; i++) {
      uncrusted.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, 24);
      encrusted.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, 24);
    }
    encrusted.applyWeatherSnapshot(cord, encrusted.mogul.slice(0, n128), zeros, zeros, zeros, crustBoiler, 128);
    for (let i = 0; i < 30; i++) {
      uncrusted.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, 24);
      encrusted.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, 24);
    }
    const uBefore = uncrusted.sampleSnow(0, 32.35).mogulHeight;
    const eBefore = encrusted.sampleSnow(0, 32.35).mogulHeight;
    for (let k = 0; k < 48; k++) {
      uncrusted.stepThermalCreep(0.05, 8.0, 0.1);
      encrusted.stepThermalCreep(0.05, 8.0, 0.1);
    }
    const uDrop = uBefore - uncrusted.sampleSnow(0, 32.35).mogulHeight;
    const eDrop = eBefore - encrusted.sampleSnow(0, 32.35).mogulHeight;
    expect(uDrop).toBeGreaterThan(eDrop);
  });

  it('couples 3D wind vector drag, headwind tuck advantage, chairlift fatigue recovery, and summit snowboard strap-in', () => {
    // 1. Uphill headwind slows exposed skiers while downhill tailwind & tucked stance speed them up
    const makeWindSim = (
      windDirectionDeg: number,
      archetype: 'carver' | 'tucker',
    ) => {
      const sim = new SkierSimulation();
      sim.setSkierCount(1);
      sim.setWeatherOverrides({ summitWindKmh: 85, windDirectionDeg });
      const a = sim.agents[0];
      a.equipment = 'ski';
      a.archetype = archetype;
      a.x = -52;
      a.z = -180;
      a.yaw = 0;
      a.speed = 15;
      a.targetSpeed = 24;
      a.skill = 0.88;
      a.turnAmp = 0;
      a.state = 'skiing';
      return { sim, a };
    };

    // Meteorological windDirectionDeg is "wind FROM": downhill bearing blows upslope (headwind),
    // while downhill + 180 blows downslope from summit (tailwind).
    const headDir = HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg;
    const tailDir = (HEAVENLY_TAHOE_PROFILE.downhillCompassBearingDeg + 180) % 360;
    const { sim: simHead, a: sHead } = makeWindSim(headDir, 'carver');
    const { sim: simTuck, a: tHead } = makeWindSim(headDir, 'tucker');
    const { sim: simTail, a: sTail } = makeWindSim(tailDir, 'carver');

    for (let i = 0; i < 40; i++) {
      simHead.step(1 / 30);
      simTuck.step(1 / 30);
      simTail.step(1 / 30);
    }
    expect(sHead.speed).toBeGreaterThan(8);
    expect(sTail.speed).toBeGreaterThan(sHead.speed);
    expect(tHead.speed).toBeGreaterThan(sHead.speed);

    // 2. Chairlift recovers quad fatigue while ascending
    const simLift = new SkierSimulation();
    const rider = simLift.agents[0];
    const chair = new ChairliftSystem();
    const ascChair = chair.chairs.find((c) => c.s > 0.05 && c.s < 0.25) ?? chair.chairs[0];
    rider.fatigue = 0.9;
    rider.state = 'riding_lift';
    ascChair.riders[0] = rider.id;
    for (let i = 0; i < 60; i++) {
      chair.step(0.1, simLift.agents, i * 0.1);
    }
    expect(rider.fatigue).toBeLessThan(0.8);

    // 3. Summit unloading transitions adult snowboarders through binding 'strapping_in' before 'skiing'
    const simBoard = new SkierSimulation();
    simBoard.setEquipmentMode('snowboard_only');
    const b = simBoard.agents.find((a) => a.archetype === 'carver')!;
    b.state = 'unloading';
    b.stateTimer = 0.03;
    b.x = 32;
    b.z = -255;
    b.vx = 0;
    b.vz = 4;
    simBoard.step(0.045);
    expect(b.state).toBe('strapping_in');
    for (let i = 0; i < 70; i++) simBoard.step(0.045);
    expect(b.state).toBe('skiing');
  });

  it('reports smooth gust lift derating, discipline scoring, glaciology diagnostics, and warm solve latency', () => {
    const eng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    eng.setScenario('cold_powder');
    eng.solveAtHour(11.0);
    eng.solveAtHour(12.0);
    eng.solveAtHour(12.5);
    const samples: number[] = [];
    let calmSnap = eng.snapshot;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      calmSnap = eng.solveAtHour(13.0);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    checkLocalSolveTarget('cold-powder repeat hour', samples[2]);

    // Glaciology diagnostics bounded and finite
    expect(Number.isFinite(calmSnap.meanPackDensityKgM3)).toBe(true);
    expect(calmSnap.meanPackDensityKgM3).toBeGreaterThan(100);
    expect(calmSnap.meanPackDensityKgM3).toBeLessThan(650);
    expect(calmSnap.coldContentPct).toBeGreaterThan(15);
    expect(calmSnap.windSlabIndex).toBeGreaterThanOrEqual(0);
    expect(calmSnap.windSlabIndex).toBeLessThanOrEqual(1);

    // Continuous wind lift factor across calm -> moderate gust -> hold
    const modSnap = eng.setOverrides({ summitWindKmh: 46, windGustKmh: 62 });
    const warnSnap = eng.setOverrides({ summitWindKmh: 58, windGustKmh: 76 });
    const holdSnap = eng.setOverrides({ summitWindKmh: 76, windGustKmh: 105 });
    expect(modSnap.liftWindFactor).toBeGreaterThan(warnSnap.liftWindFactor);
    expect(warnSnap.liftWindFactor).toBeLessThanOrEqual(0.55);
    expect(holdSnap.liftWindFactor).toBe(0.15);
    expect(holdSnap.windSlabIndex).toBeGreaterThan(calmSnap.windSlabIndex);
  });

  it('formats US ski units (inches with sub-4in tenth precision, ft, F, mph) and metric units accurately', () => {
    expect(formatDepth(0, 'imperial')).toBe('0 in');
    expect(formatDepth(6, 'imperial')).toBe('2.4 in');
    expect(formatDepth(100, 'imperial')).toBe('39 in');
    expect(formatDepth(100, 'metric')).toBe('100 cm');
    expect(formatSnowRate(2.54, 'imperial')).toBe('1.0 in/h');
    expect(formatElev(3048, 'imperial')).toBe('10,000 ft');
    expect(formatTemp(0, 'imperial')).toBe('32°F');
    expect(formatWind(100, 'imperial')).toBe('62 mph');
  });

  it('classifies human-scale mogul comfort, fresh snow, wind impact & exposes peakMogulReliefCm telemetry', () => {
    expect(classifyMogulScale(0).tier).toBe('smooth');
    expect(classifyMogulScale(0).bandIndex).toBe(0);
    expect(classifyMogulScale(0).hudBadge).toBe('Smooth · Easy');

    expect(classifyMogulScale(18).tier).toBe('comfy');
    expect(classifyMogulScale(18).bandIndex).toBe(1);
    expect(classifyMogulScale(18).shortLabel).toBe('Comfy');
    expect(classifyMogulScale(18).hudBadge).toBe('Comfy · Easy');

    expect(classifyMogulScale(32).tier).toBe('medium');
    expect(classifyMogulScale(32).bandIndex).toBe(2);
    expect(classifyMogulScale(32).hudBadge).toBe('Moderate · Int');

    expect(classifyMogulScale(45).tier).toBe('deep');
    expect(classifyMogulScale(45).bandIndex).toBe(3);
    expect(classifyMogulScale(45).hudBadge).toBe('Hard · Expert');

    expect(classifyMogulScale(65).tier).toBe('deep');
    expect(classifyMogulScale(65).bandIndex).toBe(4);
    expect(classifyMogulScale(65).skillLevel).toBe('Expert');
    expect(classifyMogulScale(65).hudBadge).toBe('Very Hard · Expert');

    expect(classifyFreshSnow(0)).toBe('None');
    expect(classifyFreshSnow(3)).toBe('Dusting');
    expect(classifyFreshSnow(10)).toBe('Refill');
    expect(classifyFreshSnow(22)).toBe('Pow Day');
    expect(classifyFreshSnow(36)).toBe('Deep Storm');

    expect(classifyWindImpact(20).tier).toBe('calm');
    expect(classifyWindImpact(40).tier).toBe('breezy');
    expect(classifyWindImpact(60).tier).toBe('slow');
    expect(classifyWindImpact(80).tier).toBe('hold');

    const sim = new SkierSimulation();
    sim.snowField.resetCondition('corduroy');
    expect(sim.getTelemetry().peakMogulReliefCm).toBe(0);
    sim.snowField.resetCondition('afternoon_ice');
    expect(sim.getTelemetry().peakMogulReliefCm).toBeGreaterThanOrEqual(20);
  });
});

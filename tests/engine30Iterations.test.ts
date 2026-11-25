import { describe, expect, it } from 'vitest';
import { HEAVENLY_TAHOE_PROFILE, MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField, SNOW_GRID_SIZE } from '../src/sim/SnowField.ts';

describe('Iterations 21–30 Engine Performance, 360° Spatial Grid, Biomechanics & Weather Verification', () => {
  it('supports East-West perpendicular berm deposition and active-piste sliced snowfall/thermal creep healing', () => {
    const sf = new SnowField();
    sf.resetCondition('corduroy');

    // Stamp Eastbound (+X, vx=11, vz=0) skids at (0, -40) on a 22° pitch -> berm deposits downwind (+X)
    for (let k = 0; k < 14; k++) {
      sf.stampSkiContact(0, -40, 11, 0, 1.0, 0.22, 22, false, 0, 0.5);
    }
    const gDep = sf.worldToGrid(2.35, -40);
    const depIdx = Math.round(gDep.fz) * SNOW_GRID_SIZE + Math.round(gDep.fx);
    const center = sf.worldToGrid(0, -40);
    const cenIdx = Math.round(center.fz) * SNOW_GRID_SIZE + Math.round(center.fx);
    expect(sf.mogul[cenIdx]).toBeLessThan(0);
    expect(sf.mogul[depIdx]).toBeGreaterThan(0);
    expect(sf.ice[cenIdx]).toBeGreaterThan(0.05);

    // 16 active-piste slices cycle full healed snowpack; 32 thermal creep slices remain finite on warm days
    const iceBefore = sf.ice[cenIdx];
    for (let i = 0; i < 16; i++) {
      sf.stepSnowfall(0.5, 1.2, false);
    }
    expect(sf.ice[cenIdx]).toBeLessThan(iceBefore);

    for (let i = 0; i < 32; i++) {
      sf.stepThermalCreep(0.5, 6.0, 0.0, 4.0, true);
    }
    expect(Number.isFinite(sf.mogul[cenIdx])).toBe(true);
    expect(Number.isFinite(sf.groove[cenIdx])).toBe(true);
  });

  it('detects collision TTC across all 360° compass headings (Northbound -Z and Westbound -X) in flat spatial grid', () => {
    // Northbound (-Z) catch test (>10m separation in -Z which previously exceeded fixed oz >= -1 bucket scan)
    const simN = new SkierSimulation();
    simN.setSkierCount(40);
    for (const a of simN.agents) a.state = 'queued';

    const chaserN = simN.agents[0];
    const leadN = simN.agents[1];
    chaserN.state = 'skiing';
    chaserN.archetype = 'carver';
    chaserN.x = 0;
    chaserN.z = 40;
    chaserN.yaw = Math.PI; // -Z heading
    chaserN.speed = 14;
    chaserN.vx = 0;
    chaserN.vz = -14;
    chaserN.targetSpeed = 16;
    chaserN.turnAmp = 0;

    leadN.state = 'skiing';
    leadN.archetype = 'beginner';
    leadN.x = 0;
    leadN.z = 26; // 14m ahead along -Z
    leadN.yaw = Math.PI;
    leadN.speed = 4;
    leadN.vx = 0;
    leadN.vz = -4;
    leadN.targetSpeed = 4;
    leadN.turnAmp = 0;

    simN.step(1 / 30);
    expect(chaserN.nearestTtc).toBeLessThan(3.4);
    expect(chaserN.alertLevel).toBeGreaterThanOrEqual(1);

    // Westbound (-X) catch test (15m separation along -X)
    const simW = new SkierSimulation();
    simW.setSkierCount(40);
    for (const a of simW.agents) a.state = 'queued';

    const chaserW = simW.agents[0];
    const leadW = simW.agents[1];
    chaserW.state = 'skiing';
    chaserW.archetype = 'carver';
    chaserW.x = 30;
    chaserW.z = -40;
    chaserW.yaw = -Math.PI / 2; // -X heading
    chaserW.speed = 14;
    chaserW.vx = -14;
    chaserW.vz = 0;
    chaserW.targetSpeed = 16;
    chaserW.turnAmp = 0;

    leadW.state = 'skiing';
    leadW.archetype = 'beginner';
    leadW.x = 15; // 15m ahead along -X
    leadW.z = -40;
    leadW.yaw = -Math.PI / 2;
    leadW.speed = 4;
    leadW.vx = -4;
    leadW.vz = 0;
    leadW.targetSpeed = 4;
    leadW.turnAmp = 0;

    simW.step(1 / 30);
    expect(chaserW.nearestTtc).toBeLessThan(3.4);
    expect(chaserW.alertLevel).toBeGreaterThanOrEqual(1);
  });

  it('tracks carveG apparent load factor, cold-wind/tuck muscular fatigue, and clean airborne zero G-load', () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(40);
    for (let i = 1; i < sim.agents.length; i++) sim.agents[i].state = 'queued';

    const r = sim.agents[0];
    r.state = 'skiing';
    r.archetype = 'carver';
    r.skill = 0.88;
    r.turnAmp = 0.92;
    r.turnFreq = 0.65;
    r.turnPhase = Math.PI * 0.5;
    r.x = 2;
    r.z = -50;
    r.yaw = 0;
    r.speed = 16;
    r.targetSpeed = 17;
    r.airborne = false;

    let maxG = 0;
    for (let f = 0; f < 25; f++) {
      sim.step(1 / 30);
      maxG = Math.max(maxG, r.carveG ?? 0);
    }
    expect(maxG).toBeGreaterThan(1.05);

    // Mid-flight airborne clears apparent snow G-load to 0
    r.airborne = true;
    r.vy = 1.5;
    r.y = sim.getElevationAt(r.x, r.z) + 1.5;
    sim.step(1 / 30);
    expect(r.carveG).toBe(0);

    // Isometric tucker + bitter wind-chill burns fatigue faster than mild low-wind glide
    const coldSim = new SkierSimulation();
    coldSim.setScenario('cold_powder');
    coldSim.setWeatherOverrides({ basePeakTempC: -12, summitWindKmh: 48 });
    coldSim.setSkierCount(40);
    const tCold = coldSim.agents[0];
    tCold.archetype = 'tucker';
    tCold.state = 'skiing';
    tCold.fatigue = 0.1;
    tCold.speed = 17;
    tCold.targetSpeed = 18;
    tCold.x = 0;
    tCold.z = -60;
    for (let f = 0; f < 30; f++) coldSim.step(1 / 30);

    const mildSim = new SkierSimulation();
    mildSim.setScenario('bluebird_corn');
    mildSim.setWeatherOverrides({ basePeakTempC: 2, summitWindKmh: 5 });
    mildSim.setSkierCount(40);
    const tMild = mildSim.agents[0];
    tMild.archetype = 'carver';
    tMild.state = 'skiing';
    tMild.fatigue = 0.1;
    tMild.speed = 11;
    tMild.targetSpeed = 12;
    tMild.x = 0;
    tMild.z = -60;
    for (let f = 0; f < 30; f++) mildSim.step(1 / 30);

    expect(tCold.fatigue).toBeGreaterThan(tMild.fatigue);
  });

  it('matches zero-alloc sampleWeatherAtWorldInto to sampleWeatherAtWorld & models diurnal afternoon refreeze crust', () => {
    const eng = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    eng.setScenario('bluebird_corn');
    eng.solveAtHour(15.75);

    const wScratch = { sun: 0, wetness: 0, powder: 0, crust: 0 };
    for (const [x, z] of [
      [-60, -140],
      [0, -20],
      [42, 85],
      [18, 160],
    ]) {
      const ref = eng.sampleWeatherAtWorld(x, z);
      eng.sampleWeatherAtWorldInto(x, z, wScratch);
      expect(wScratch.sun).toBeCloseTo(ref.sun, 6);
      expect(wScratch.wetness).toBeCloseTo(ref.wetness, 6);
      expect(wScratch.powder).toBeCloseTo(ref.powder, 6);
      expect(wScratch.crust).toBeCloseTo(ref.crust, 6);
    }

    // Late-day freeze-thaw cooling produces refrozen crust along high exposed pistes
    eng.setScenario('freeze_thaw_ice');
    eng.solveAtHour(16.0);
    const upperRef = eng.sampleWeatherAtWorld(0, -180);
    expect(Number.isFinite(upperRef.crust)).toBe(true);
    expect(upperRef.crust).toBeGreaterThan(0);
  });
});

import { describe, expect, it } from 'vitest';
import { getSurfaceNormal, getSurfaceNormalInto, getTrailInfo, getTrailInfoInto } from '../src/sim/BowlTerrain.ts';
import { ChairliftSystem } from '../src/sim/ChairliftSystem.ts';
import { HEAVENLY_TAHOE_PROFILE, MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField, type SnowSample } from '../src/sim/SnowField.ts';

function makeScratchSnow(): SnowSample {
  return {
    corduroy: 0,
    mogulHeight: 0,
    ice: 0,
    carveGroove: 0,
    slush: 0,
    powder: 0,
    crust: 0,
    breakableCrust: 0,
    localDepthCm: 120,
    mogulGradX: 0,
    mogulGradZ: 0,
    friction: 0.042,
    hazardCost: 0,
    surfaceLabel: 'Packed Chalk',
  };
}

describe('20-Iteration Engine Optimization, Physics & Feature Verification', () => {
  it('matches zero-allocation ...Into terrain, trail, normal & snow methods identically to object-allocating getters', () => {
    const bowlN = { x: 0, y: 1, z: 0 };
    const bowlT = {
      outsidePisteDist: 0,
      pisteMask: 0,
      nearestCenterX: 0,
      corridorHalfWidth: 24,
      islandMask: 0,
    };
    for (const [x, z] of [
      [-12, -160],
      [18, -20],
      [4, 140],
    ]) {
      const refN = getSurfaceNormal(x, z);
      getSurfaceNormalInto(x, z, bowlN);
      expect(bowlN.x).toBeCloseTo(refN.x, 5);
      expect(bowlN.y).toBeCloseTo(refN.y, 5);
      expect(bowlN.z).toBeCloseTo(refN.z, 5);

      const refT = getTrailInfo(x, z);
      getTrailInfoInto(x, z, bowlT);
      expect(bowlT.pisteMask).toBeCloseTo(refT.pisteMask, 5);
      expect(bowlT.nearestCenterX).toBeCloseTo(refT.nearestCenterX, 5);
      expect(bowlT.outsidePisteDist).toBeCloseTo(refT.outsidePisteDist, 5);
    }

    const sector = getResortSectorTerrain('niseko-jp');
    const secN = { x: 0, y: 1, z: 0 };
    const secT = {
      outsidePisteDist: 0,
      pisteMask: 0,
      nearestCenterX: 0,
      corridorHalfWidth: 22,
      islandMask: 0,
      nearestTrailIdx: 0,
    };
    const pt = sector.samplePointAtProgress(0, 0.42);
    const refSecN = sector.getNormal(pt.x, pt.z);
    sector.getNormalInto(pt.x, pt.z, secN);
    expect(secN.x).toBeCloseTo(refSecN.x, 4);
    expect(secN.y).toBeCloseTo(refSecN.y, 4);
    expect(secN.z).toBeCloseTo(refSecN.z, 4);

    const refSecT = sector.getTrailInfo(pt.x, pt.z);
    sector.getTrailInfoInto(pt.x, pt.z, secT);
    expect(secT.pisteMask).toBeCloseTo(refSecT.pisteMask, 5);
    expect(secT.nearestTrailIdx).toBe(refSecT.nearestTrailIdx);

    const gScratch = {
      centerX: 0,
      centerZ: 0,
      lookX: 0,
      lookZ: 0,
      tangentX: 0,
      tangentZ: 1,
      rightX: -1,
      rightZ: 0,
      halfWidth: 22,
      distFromCenter: 0,
      progress01: 0,
      segIdx: 0,
    };
    const gRef = sector.sampleTrailGuidance(0, pt.x, pt.z, 14);
    sector.sampleTrailGuidanceInto(0, pt.x, pt.z, 14, gScratch, gRef.segIdx);
    expect(gScratch.lookX).toBeCloseTo(gRef.lookX, 4);
    expect(gScratch.lookZ).toBeCloseTo(gRef.lookZ, 4);
    expect(gScratch.progress01).toBeCloseTo(gRef.progress01, 4);

    const sim = new SkierSimulation();
    sim.setTimeOfDay(11.0);
    const snScratch = makeScratchSnow();
    const probe = { hazardCost: 0, powder: 0 };
    const refSn = sim.snowField.sampleSnow(10, -40);
    sim.snowField.sampleSnowInto(10, -40, snScratch);
    sim.snowField.sampleHazardAndPowderInto(10, -40, probe);
    expect(snScratch.friction).toBeCloseTo(refSn.friction, 6);
    expect(snScratch.surfaceLabel).toBe(refSn.surfaceLabel);
    expect(probe.hazardCost).toBeCloseTo(refSn.hazardCost, 5);
    expect(probe.powder).toBeCloseTo(refSn.powder, 5);

    const nAtRef = sim.getNormalAt(10, -40);
    const nAtScratch = { x: 0, y: 1, z: 0 };
    sim.getNormalAtInto(10, -40, nAtScratch);
    expect(nAtScratch.y).toBeCloseTo(nAtRef.y, 5);
  });

  it('unloads chairs downhill on tilted compass bearings, increments runsCompleted & applies crosswind roll on spans only', () => {
    const lift = new ChairliftSystem();
    lift.reconfigureLift({
      baseX: 36,
      baseZ: 90,
      summitX: -28,
      summitZ: -70,
      worldUnitsPerMeter: 0.5,
      getElevation: () => 50,
      getCordHeightAtT: (t) => 12 + t * 80,
    });
    lift.crosswindNorm = 0.85;

    const sim = new SkierSimulation();
    sim.setSkierCount(40);
    const rider = sim.agents[0];
    rider.airborne = true;
    rider.vy = 2.0;
    lift.enqueueAgent(rider, sim.agents, 10);
    expect(rider.state).toBe('queued');
    expect(rider.airborne).toBe(false);
    expect(rider.vy).toBe(0);

    // Put rider directly onto chair crossing s=0.470 summit unload
    const ch = lift.chairs[5];
    ch.s = 0.469;
    ch.riders[0] = rider.id;
    rider.state = 'riding_lift';
    rider.runsCompleted = 1;

    lift.step(0.5, sim.agents, 12.5);
    expect(rider.state).toBe('unloading');
    expect(rider.runsCompleted).toBe(2);
    expect(rider.lastCrestPauseRun).toBe(-1);

    // Velocity points downhill from summit (-28,-70) toward base (36,90) => +vx, +vz
    const axes = lift.getLiftAxes();
    const downDot = rider.vx * -axes.dirX + rider.vz * -axes.dirZ;
    expect(downDot).toBeGreaterThan(2.5);

    // Crosswind roll sway occurs on mid-cable haul spans and zeroes at bullwheel turns
    let hasSpanSway = false;
    for (const c of lift.chairs) {
      const inTurn = c.s <= 0.025 || c.s >= 0.975 || (c.s >= 0.475 && c.s <= 0.525);
      if (inTurn) {
        expect(c.roll ?? 0).toBe(0);
      } else if (Math.abs(c.roll ?? 0) > 0.002) {
        hasSpanSway = true;
      }
    }
    expect(hasSpanSway).toBe(true);
  });

  it('tracks signed mogul trough elevation, airborne ballistic landing, session verticalMeters/peakSpeed & O(1) groupSpanMap', () => {
    const sf = new SnowField();
    const sim = new SkierSimulation(sf);
    sim.setSkierCount(40);

    // Carve an authentic negative mogul trough & adjacent crest
    for (let k = 0; k < 12; k++) {
      sf.stampSkiContact(6, -45, 0, 11, 1.0, 0.25, 22, false, 0, 0.45);
    }
    let troughX = 6;
    let troughZ = -45;
    let minMog = 0;
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        const m = sf.sampleSnow(6 + dx, -45 + dz).mogulHeight;
        if (m < minMog) {
          minMog = m;
          troughX = 6 + dx;
          troughZ = -45 + dz;
        }
      }
    }
    expect(minMog).toBeLessThan(-0.02);

    const a = sim.agents[0];
    a.archetype = 'carver';
    a.state = 'skiing';
    a.x = troughX;
    a.z = troughZ;
    a.yaw = 0;
    a.speed = 6;
    a.airborne = false;
    a.verticalMeters = 0;
    a.peakSpeedKmh = 0;
    sim.step(1 / 60);
    expect(a.y).toBeLessThan(sim.getElevationAt(a.x, a.z));

    // Airborne ballistic arc -> stays airborne briefly, then lands cleanly onto snow & accumulates verticalMeters/peakSpeedKmh
    a.x = 4;
    a.z = 85;
    a.yaw = 0;
    a.speed = 13.5;
    a.targetSpeed = 15;
    a.airborne = true;
    a.vy = 0.8;
    a.y = sim.getElevationAt(a.x, a.z) + 0.9;
    a.airTimeSec = 0;
    let sawFlight = false;
    for (let f = 0; f < 65; f++) {
      sim.step(1 / 30);
      if (a.airborne) sawFlight = true;
    }
    expect(sawFlight).toBe(true);
    expect(a.airborne).toBe(false);
    expect(a.airTimeSec ?? 0).toBeGreaterThan(0.15);
    expect(a.verticalMeters ?? 0).toBeGreaterThan(2);
    expect(a.peakSpeedKmh ?? 0).toBeGreaterThan(40);

    // Friend waiting triggers on >32m separation via O(1) groupSpanMap and reunites within 16m
    const lead = sim.agents[1];
    const mate = sim.agents[2];
    lead.archetype = 'group_member';
    mate.archetype = 'group_member';
    lead.groupId = 888;
    mate.groupId = 888;
    lead.state = 'skiing';
    mate.state = 'skiing';
    mate.z = -40;
    lead.z = 5;
    lead.x = sim.getTrailInfoAt(lead.x, lead.z).nearestCenterX + 26;
    sim.step(1 / 30);
    expect(lead.state).toBe('waiting_friend');

    mate.z = 2;
    sim.step(1 / 30);
    expect(lead.state).toBe('skiing');
  });

  it('distinguishes cold-smoke vs damp powder drag, preserves 4-slot backward solveAtHour determinism & populates profiler telemetry', () => {
    // 1. Glaciology wetness drag comparison: cold dry powder vs wet spring storm snow
    const sfCold = new SnowField();
    const sfDamp = new SnowField();
    const gSize = 64 * 64;
    const cordZero = new Float32Array(gSize).fill(0.5);
    const mogZero = new Float32Array(gSize);
    const iceZero = new Float32Array(gSize);
    const wetZero = new Float32Array(gSize);
    const wetHigh = new Float32Array(gSize).fill(0.35);
    const powDeep = new Float32Array(gSize).fill(0.65);
    const crustZero = new Float32Array(gSize);
    const sunMid = new Float32Array(gSize).fill(0.5);
    const depthDeep = new Float32Array(gSize).fill(150);
    sfCold.applyWeatherSnapshot(cordZero, mogZero, iceZero, wetZero, powDeep, crustZero, 64, depthDeep, 'both', sunMid, false);
    sfDamp.applyWeatherSnapshot(cordZero, mogZero, iceZero, wetHigh, powDeep, crustZero, 64, depthDeep, 'both', sunMid, false);
    expect(sfCold.sampleSnow(0, 0).friction).toBeLessThan(sfDamp.sampleSnow(0, 0).friction);

    // 2. Multi-checkpoint 4-slot backward solveAtHour equivalence
    const engFresh = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    const engScrub = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE);
    engScrub.setScenario('bluebird_corn');
    engFresh.setScenario('bluebird_corn');

    // Populate forward checkpoints to 15:30 then jump back to 11:15
    engScrub.solveAtHour(15.5);
    const backSnap = engScrub.solveAtHour(11.25);
    const refSnap = engFresh.solveAtHour(11.25);

    expect(backSnap.verdict.overallScore).toBeCloseTo(refSnap.verdict.overallScore, 6);
    expect(backSnap.baseDepthCm).toBeCloseTo(refSnap.baseDepthCm, 6);
    expect(backSnap.currentPoint.rideScore).toBeCloseTo(refSnap.currentPoint.rideScore, 6);
    expect(engScrub.mogulGrid[2000]).toBeCloseTo(engFresh.mogulGrid[2000], 6);
    expect(engScrub.iceGrid[2000]).toBeCloseTo(engFresh.iceGrid[2000], 6);
    expect(engScrub.wetnessGrid[2000]).toBeCloseTo(engFresh.wetnessGrid[2000], 6);

    // 3. Multi-run sector attributes, fatigue scoring & telemetry profiler
    const sim = new SkierSimulation();
    const whistler = getResortSectorTerrain('whistler-bc');
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, whistler);
    for (const tr of whistler.compiledTrails) {
      expect(tr.avgSlopeDeg).toBeGreaterThan(0);
      expect(tr.treeShelter).toBeGreaterThanOrEqual(0);
      expect(tr.treeShelter).toBeLessThanOrEqual(1);
    }

    const carver = sim.agents.find((x) => x.archetype === 'carver') ?? sim.agents[0];
    carver.fatigue = 0.05;
    const blackIdx = whistler.compiledTrails.findIndex((t) => t.spec.difficulty === 'expert' || t.spec.difficulty === 'advanced');
    if (blackIdx >= 0) {
      const freshBlackScore = sim.scoreTrailForArchetype('carver', blackIdx, carver);
      carver.fatigue = 0.92;
      const tiredBlackScore = sim.scoreTrailForArchetype('carver', blackIdx, carver);
      expect(tiredBlackScore).toBeLessThan(freshBlackScore);
    }

    sim.step(1 / 30);
    const telem = sim.getTelemetry();
    expect(telem.simStepMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(telem.simStepMs)).toBe(true);
    expect(telem.airborneSkiers).toBeGreaterThanOrEqual(0);
  });
});

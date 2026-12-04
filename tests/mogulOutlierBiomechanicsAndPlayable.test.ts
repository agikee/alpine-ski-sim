import { runnerTimeout } from './runnerTimeout.ts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import { computeExperienceReport } from '../src/sim/MountainConditionsEngine.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { computeAsymmetricTurnWave, SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SNOW_GRID_SIZE } from '../src/sim/SnowField.ts';

describe('P90/Persona Mogul Scoring, Hip Angulation Biomechanics & Playable Rider Mode', () => {
  it('rejects single-cell mogul outliers via P90/persona trail relief and enforces morning diurnal + paused-clock wear caps', () => {
    const heavenly = getResortProfile('heavenly-tahoe');
    const sector = getResortSectorTerrain(heavenly.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(heavenly, sector);
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(10.0);

    expect(sim.snowField.maxDiurnalMogulPivotM).toBeLessThanOrEqual(0.28);

    // Inject an isolated single-cell 0.60m mogul spike onto a steep cell inside an intermediate/advanced run
    const pt = sector.samplePointAtProgress(0, 0.45);
    const sf = sim.snowField;
    const gx = Math.round(((pt.x - sf.minX) / sf.spanX) * (SNOW_GRID_SIZE - 1));
    const gz = Math.round(((pt.z - sf.minZ) / sf.spanZ) * (SNOW_GRID_SIZE - 1));
    sf.mogul[gz * SNOW_GRID_SIZE + gx] = 0.60;
    sf.recomputeStats();

    const tel = sim.getTelemetry();
    expect(tel.p90MogulReliefCm).toBeDefined();
    expect(tel.p90MogulReliefCm!).toBeLessThan(20);
    expect(tel.personaMogulReliefCm?.frontside_carver).toBeDefined();
    expect(tel.personaMogulReliefCm!.frontside_carver!).toBeLessThan(20);

    const carverReport = computeExperienceReport(
      sim.conditions.snapshot,
      tel,
      'metric',
      'frontside_carver',
    );
    const bumpFactor = carverReport.factors.find((f) => f.id === 'smoothness')!;
    expect(bumpFactor.score).toBeGreaterThanOrEqual(7.8);

    // Paused timeline tapers wear accumulation after the initial dwell window compared to unpaused
    const makeTrackEnergy = (paused: boolean): number => {
      const s = new SkierSimulation();
      s.setResortWithSector(heavenly, sector);
      s.setTimeOfDay(10.0);
      s.snowField.groomAllSlopes();
      s.setTimelinePaused(paused);
      for (let i = 0; i < 25 * 30; i++) {
        s.step(1 / 30);
      }
      let sum = 0;
      for (let k = 0; k < s.snowField.mogul.length; k++) {
        sum += Math.abs(s.snowField.mogul[k]);
      }
      return sum;
    };

    const pausedEnergy = makeTrackEnergy(true);
    const activeEnergy = makeTrackEnergy(false);
    expect(pausedEnergy).toBeLessThan(activeEnergy * 0.85);
  }, runnerTimeout(15_000, 60_000));

  it('shapes asymmetric GS vs beginner turns, triggers situational speed checks, and renders zero-gap hip angulation + pole plants', async () => {
    // 1. Asymmetric wave: carver builds slowly at phase=0 then hooks crisply through edge change at phase=PI
    const dPhase = 0.05;
    const carverInitSlope =
      Math.abs(computeAsymmetricTurnWave(dPhase, 0.88, 'carver') - computeAsymmetricTurnWave(-dPhase, 0.88, 'carver')) /
      (2 * dPhase);
    const carverFinishSlope =
      Math.abs(
        computeAsymmetricTurnWave(Math.PI + dPhase, 0.88, 'carver') -
          computeAsymmetricTurnWave(Math.PI - dPhase, 0.88, 'carver'),
      ) /
      (2 * dPhase);
    expect(carverFinishSlope).toBeGreaterThan(carverInitSlope * 1.4);

    const begInitSlope =
      Math.abs(computeAsymmetricTurnWave(dPhase, 0.30, 'beginner') - computeAsymmetricTurnWave(-dPhase, 0.30, 'beginner')) /
      (2 * dPhase);
    const begFinishSlope =
      Math.abs(
        computeAsymmetricTurnWave(Math.PI + dPhase, 0.30, 'beginner') -
          computeAsymmetricTurnWave(Math.PI - dPhase, 0.30, 'beginner'),
      ) /
      (2 * dPhase);
    expect(begInitSlope).toBeGreaterThan(begFinishSlope * 1.3);

    // 2. Situational speed check upstream of a SLOW sign raises cadence vs open slope
    const simCheck = new SkierSimulation();
    simCheck.setSkierCount(40);
    for (const a of simCheck.agents) a.state = 'queued';
    const checkCarver = simCheck.agents[0];
    checkCarver.archetype = 'carver';
    checkCarver.equipment = 'ski';
    checkCarver.state = 'skiing';
    checkCarver.turnFreq = 0.22;
    checkCarver.turnAmp = 0.50;
    checkCarver.laneBias = 0;
    checkCarver.x = 22;
    checkCarver.z = 130;
    checkCarver.y = simCheck.getElevationAt(22, 130);
    checkCarver.yaw = 0;
    checkCarver.speed = 13.0;
    checkCarver.vx = 0;
    checkCarver.vz = 13.0;
    simCheck.addObstacle('slow_sign', 22, 140, 0);

    const openCarver = simCheck.agents[1];
    openCarver.archetype = 'carver';
    openCarver.equipment = 'ski';
    openCarver.state = 'skiing';
    openCarver.turnFreq = 0.22;
    openCarver.turnAmp = 0.50;
    openCarver.laneBias = 0;
    openCarver.x = -22;
    openCarver.z = 130;
    openCarver.y = simCheck.getElevationAt(-22, 130);
    openCarver.yaw = 0;
    openCarver.speed = 13.0;
    openCarver.vx = 0;
    openCarver.vz = 13.0;

    const pCheck0 = checkCarver.turnPhase;
    const pOpen0 = openCarver.turnPhase;
    let sawActiveCheck = false;
    for (let s = 0; s < 45; s++) {
      simCheck.step(1 / 30);
      if (checkCarver.speedCheckActive) sawActiveCheck = true;
    }
    expect(sawActiveCheck).toBe(true);
    expect(checkCarver.turnPhase - pCheck0).toBeGreaterThan((openCarver.turnPhase - pOpen0) * 1.25);

    // 3. 3D Hip Angulation + zero hip seam gap + rhythmic pole plants
    const scene = new THREE.Scene();
    const sim3d = new SkierSimulation();
    sim3d.setSkierCount(40);
    for (const a of sim3d.agents) a.state = 'queued';
    const r = sim3d.agents[0];
    r.state = 'skiing';
    r.archetype = 'carver';
    r.equipment = 'ski';
    r.x = 0;
    r.z = 40;
    r.y = sim3d.getElevationAt(0, 40);
    r.yaw = 0;
    r.carveLean = 0.65;
    r.headYaw = 0;
    r.airborne = false;
    r.turnFreq = 0.52;
    r.turnPhase = 0;
    sim3d.resetPhysicsAccumulator();

    const renderer3d = new InstancedMountainRenderer(scene);
    await renderer3d.loadAssets();
    renderer3d.update(sim3d, 1 / 60, false, false, 1, -1);
    const bioInit = renderer3d.getFirstSkierBiomechanicsForTest();

    const n = sim3d.getNormalAtInto(0, 40, { x: 0, y: 1, z: 0 });
    const slopeUp = new THREE.Vector3(n.x, n.y, n.z).normalize();
    const pantsUp = new THREE.Vector3(
      bioInit.pants.elements[4],
      bioInit.pants.elements[5],
      bioInit.pants.elements[6],
    ).normalize();
    const torsoUp = new THREE.Vector3(
      bioInit.torso.elements[4],
      bioInit.torso.elements[5],
      bioInit.torso.elements[6],
    ).normalize();
    // Hip angulation keeps torso upright closer to slopeUp than banked legs
    expect(torsoUp.dot(slopeUp)).toBeGreaterThan(pantsUp.dot(slopeUp) + 0.05);

    // Zero seam gap at hip joint (0, 0.84, 0)
    const hipTorsoWorld = new THREE.Vector3(0, 0.84, 0).applyMatrix4(bioInit.torso);
    const hipPantsWorld = new THREE.Vector3(0, 0.84, 0).applyMatrix4(bioInit.pants);
    expect(hipTorsoWorld.distanceTo(hipPantsWorld)).toBeLessThan(1e-3);

    // Pole plant matrix moves cleanly between turn initiation (phase = 0) and mid-carve apex (phase = PI/2)
    r.turnPhase = Math.PI * 0.5;
    renderer3d.update(sim3d, 1 / 60, false, false, 1, -1);
    const bioApex = renderer3d.getFirstSkierBiomechanicsForTest();
    let maxPoleDiff = 0;
    for (let k = 0; k < 16; k++) {
      maxPoleDiff = Math.max(maxPoleDiff, Math.abs(bioInit.poles.elements[k] - bioApex.poles.elements[k]));
    }
    expect(maxPoleDiff).toBeGreaterThan(0.08);
  });

  it('supports Playable Rider Mode with screen-accurate steering, tuck boost, hockey-stop braking & equipment swap', () => {
    const heavenly = getResortProfile('heavenly-tahoe');
    const sector = getResortSectorTerrain(heavenly.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(heavenly, sector);
    sim.setSkierCount(60);

    // Starting on a queued rider drops them immediately on the upper mountain in skiing state
    const queuedRider = sim.agents.find((a) => a.state === 'queued') ?? sim.agents[0];
    queuedRider.state = 'queued';
    const player = sim.startPlayerRide(queuedRider.id);
    expect(player).not.toBeNull();
    expect(sim.isPlayerRiding()).toBe(true);
    expect(player!.state).toBe('skiing');
    expect(player!.z).toBeLessThan(sim.lift.baseZ - 60);

    // Screen-left (steer: -1 at yaw = 0) steers +yaw (+X), screen-right (steer: +1) steers -yaw (-X)
    const testTurn = (steerVal: number): { dyaw: number; dx: number } => {
      sim.placeAgentAtUpperDropIn(player!);
      player!.yaw = 0;
      player!.speed = 11;
      player!.vx = 0;
      player!.vz = 11;
      const x0 = player!.x;
      sim.setPlayerInput({ steer: steerVal, tuck: false, brake: false });
      for (let f = 0; f < 30; f++) {
        sim.step(1 / 30);
      }
      return { dyaw: player!.yaw, dx: player!.x - x0 };
    };

    const leftRes = testTurn(-1);
    const rightRes = testTurn(1);
    expect(leftRes.dyaw).toBeGreaterThan(0.15);
    expect(leftRes.dx).toBeGreaterThan(0.3);
    expect(rightRes.dyaw).toBeLessThan(-0.15);
    expect(rightRes.dx).toBeLessThan(-0.3);

    // Tuck accelerates faster than neutral; Brake triggers hockey_stop and slows down
    sim.placeAgentAtUpperDropIn(player!);
    player!.speed = 9.0;
    sim.setPlayerInput({ steer: 0, tuck: false, brake: false });
    for (let f = 0; f < 60; f++) sim.step(1 / 30);
    const neutralSpd = player!.speed;

    sim.placeAgentAtUpperDropIn(player!);
    player!.speed = 9.0;
    sim.setPlayerInput({ steer: 0, tuck: true, brake: false });
    for (let f = 0; f < 60; f++) sim.step(1 / 30);
    const tuckSpd = player!.speed;
    expect(tuckSpd).toBeGreaterThan(neutralSpd);

    sim.setPlayerInput({ steer: 0, tuck: false, brake: true });
    let sawHockeyStop = false;
    for (let f = 0; f < 30; f++) {
      sim.step(1 / 30);
      if (player!.state === 'hockey_stop') sawHockeyStop = true;
    }
    expect(sawHockeyStop).toBe(true);
    expect(player!.speed).toBeLessThan(tuckSpd - 2.5);

    // Equipment toggle switches ski <-> snowboard cleanly
    const prevEquip = player!.equipment;
    const swappedEquip = sim.togglePlayerEquipment();
    expect(swappedEquip).toBe(prevEquip === 'ski' ? 'snowboard' : 'ski');

    // Arrival at base stops the player and increments runsCompleted.
    const prevRuns = player!.runsCompleted ?? 1;
    player!.x = sim.lift.baseX;
    player!.z = sim.lift.baseZ + 2;
    sim.setPlayerInput({ steer: 0, tuck: false, brake: false });
    sim.step(1 / 30);
    expect(player!.runsCompleted).toBe(prevRuns + 1);
    expect(player!.state).toBe('skiing');
    expect(player!.speed).toBe(0);

    sim.stopPlayerRide();
    expect(sim.isPlayerRiding()).toBe(false);
  }, 15_000);
});

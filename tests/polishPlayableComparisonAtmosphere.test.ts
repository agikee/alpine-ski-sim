import { runnerTimeout } from './runnerTimeout.ts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AlpineAudio } from '../src/audio/AlpineAudio.ts';
import { AlpineCameraRig } from '../src/render/AlpineCameraRig.ts';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import {
  HEAVENLY_TAHOE_PROFILE,
  computeElevationSnowProfile,
  computeExperienceReport,
  computeHeadToHeadComparison,
} from '../src/sim/MountainConditionsEngine.ts';
import { evaluateRegionalPhysicsRecommendation } from '../src/sim/ResortPhysicsBenchmark.ts';
import { getResortSectorTerrain, loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function makeMockCanvasDom(): HTMLElement {
  return {
    addEventListener: () => {},
    removeEventListener: () => {},
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    clientWidth: 1280,
    clientHeight: 800,
    style: {},
    ownerDocument: {
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    getRootNode: () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  } as unknown as HTMLElement;
}

describe('Milestones 1–4: Glide Realism, Upgraded Playable Mode, Comparison Diagnostics & Mountain Life', () => {
  it('1. Sustains realistic 10:00 corduroy glide efficiency and drops noticeably in warm afternoon slush', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);
    sim.setTimeOfDay(10.0, false);

    // Run 45 seconds of live physics to verify steady-state on-piste glide does not collapse
    for (let i = 0; i < 45 * 60; i++) {
      sim.step(1 / 60);
    }
    const morningTel = sim.getTelemetry();
    expect(morningTel.avgSpeedRatio!).toBeGreaterThanOrEqual(0.75);
    expect(morningTel.avgSpeedKmh).toBeGreaterThanOrEqual(27);

    // Switch to warm afternoon Sierra Cement slush -> glide efficiency drops cleanly
    sim.setScenario('sierra_cement');
    sim.setTimeOfDay(15.0, false);
    for (let i = 0; i < 600; i++) {
      sim.step(1 / 60);
    }
    const slushTel = sim.getTelemetry();
    expect(slushTel.avgSpeedRatio!).toBeLessThan(morningTel.avgSpeedRatio! - 0.12);

    // Persona relief aligns with Bump Comfort (carver/family groomer relief <= expert peak)
    const exp = computeExperienceReport(sim.conditions.snapshot, morningTel, 'metric', 'frontside_carver');
    const carverCm = morningTel.personaMogulReliefCm?.frontside_carver ?? morningTel.peakMogulReliefCm;
    expect(carverCm).toBeLessThanOrEqual(morningTel.peakMogulReliefCm);
    expect(exp.factors.find((f) => f.id === 'smoothness')!.score).toBeGreaterThanOrEqual(7.0);
  }, runnerTimeout(15_000, 60_000));

  it('2a. Supports named-run drop-in, ollies, and a run summary with an explicit retry', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);
    sim.setTimeOfDay(10.0, false);

    // Drop In directly onto named trail index 2
    const targetTrailIdx = Math.min(2, sector.compiledTrails.length - 1);
    const player = sim.startPlayerRide(undefined, targetTrailIdx);
    expect(player).not.toBeNull();
    expect(player!.assignedTrailIdx).toBe(targetTrailIdx);
    const trail = sector.compiledTrails[targetTrailIdx];
    const dropPt = sector.samplePointAtProgress(targetTrailIdx, trail.coreStartP + 0.04 * trail.coreEndP);
    expect(Math.hypot(player!.x - dropPt.x, player!.z - dropPt.z)).toBeLessThan(2.5);

    // Build speed then pop an ollie (Space -> jump: true)
    player!.speed = 13.5;
    sim.setPlayerInput({ steer: 0, tuck: false, brake: false, jump: true });
    sim.step(1 / 60);
    expect(player!.airborne).toBe(true);
    expect(player!.vy).toBeGreaterThan(0);

    // Release jump and let rider fly & land cleanly
    sim.setPlayerInput({ jump: false });
    let landed = false;
    for (let i = 0; i < 150; i++) {
      sim.step(1 / 60);
      if (!player!.airborne) {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    expect(player!.airTimeSec ?? 0).toBeGreaterThan(0.05);

    // Quick tap (keydown + keyup before next physics tick) still launches via Ollie input buffer
    for (let i = 0; i < 45; i++) sim.step(1 / 60); // clear 0.65s cooldown
    player!.speed = 12.0;
    sim.setPlayerInput({ jump: true });
    sim.setPlayerInput({ jump: false });
    sim.step(1 / 60);
    expect(player!.airborne).toBe(true);
    for (let i = 0; i < 150 && player!.airborne; i++) sim.step(1 / 60);

    // Cross into the base corral and stop at the finish.
    const seqBefore = sim.playerLapSeq;
    player!.x = sim.lift.baseX;
    player!.z = sim.lift.baseZ + 2;
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seqBefore + 1);
    const lap = sim.getLastPlayerLapSummary();
    expect(lap).not.toBeNull();
    expect(lap!.trailName).toBe(sector.compiledTrails[targetTrailIdx].spec.name);
    expect(lap!.peakSpeedKmh).toBeGreaterThan(20);
    expect(lap!.airTimeSec).toBeGreaterThan(0.05);
    expect(player!.speed).toBe(0);
    expect(player!.z).toBeGreaterThanOrEqual(sim.lift.baseZ);
    const finish = { x: player!.x, z: player!.z };
    sim.setPlayerInput({ tuck: true });
    for (let i = 0; i < 30; i++) sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seqBefore + 1);
    expect({ x: player!.x, z: player!.z }).toEqual(finish);

    // Retry the starting trail even if the rider traversed onto another trail.
    player!.assignedTrailIdx = (targetTrailIdx + 1) % sector.compiledTrails.length;
    expect(sim.retryPlayerRun()).toBe(player);
    expect(player!.assignedTrailIdx).toBe(targetTrailIdx);
    expect(Math.hypot(player!.x - dropPt.x, player!.z - dropPt.z)).toBeLessThan(2.5);
  });

  it('lets the player leave and return to a lift zone that overlaps the drop-in', async () => {
    const resort = getResortProfile('ikon-isch-s');
    const sector = await loadResortSectorTerrain(resort.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    const trail = sector.trailSummaries.find((run) => run.name === 'Zeiniswaldabfahrt')!;
    const player = sim.startPlayerRide(undefined, trail.trailIdx)!;
    const start = { x: player.x, z: player.z };
    expect(sim.secondaryLifts.some(l => Math.hypot(start.x - l.baseX, start.z - l.baseZ) < 20 * Math.max(0.6, sector.spec.worldUnitsPerMeter))).toBe(true);
    const seq = sim.playerLapSeq;
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seq);
    expect(player.speed).toBeGreaterThan(0);

    const middle = sector.samplePointAtProgress(trail.trailIdx, 0.8);
    player.x = middle.x;
    player.z = middle.z;
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seq);

    Object.assign(player, start);
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seq + 1);
    expect(sim.getLastPlayerLapSummary()?.trailName).toBe(trail.name);
  });

  it('completes a player lap at trail end and at wind-held secondary lift bases', async () => {
    const resort = getResortProfile('ikon-isch-s');
    const sector = await loadResortSectorTerrain(resort.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    const trail = sector.trailSummaries.find((run) => run.name === 'Zeiniswaldabfahrt')!;
    const player = sim.startPlayerRide(undefined, trail.trailIdx)!;
    const seq0 = sim.playerLapSeq;

    // 1. Secondary lift on wind hold still completes player lap once rider leaves start zone and returns
    const mid = sector.samplePointAtProgress(trail.trailIdx, 0.75);
    player.x = mid.x;
    player.z = mid.z;
    sim.step(1 / 60);
    sim.secondaryLifts.forEach((l) => { l.onWindHold = true; });
    const secLift = sim.secondaryLifts[0]!;
    player.x = secLift.baseX;
    player.z = secLift.baseZ;
    player.airborne = false;
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seq0 + 1);

    // 2. Reaching the bottom end of a regular Heavenly trail after descending completes the lap cleanly
    const hvSector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, hvSector);
    const p2 = sim.startPlayerRide(undefined, 0)!;
    const seq1 = sim.playerLapSeq;
    const ct = hvSector.compiledTrails[0]!;
    // Descend midway first so vertical drop >= 12 m, then arrive at the trail end point
    const midway = hvSector.samplePointAtProgress(0, 0.55);
    p2.x = midway.x;
    p2.z = midway.z;
    p2.y = sim.getElevationAt(p2.x, p2.z);
    sim.step(1 / 60);
    const endPt = ct.spec.points[ct.spec.points.length - 1]!;
    p2.x = endPt.x;
    p2.z = endPt.z;
    p2.y = sim.getElevationAt(p2.x, p2.z);
    p2.airborne = false;
    sim.step(1 / 60);
    expect(sim.playerLapSeq).toBe(seq1 + 1);
  });

  it('2b. Couples tactile carving audio to player G-load/braking and drives eye-level ski_pov helmet-cam rumble', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);
    const player = sim.startPlayerRide(undefined, 0)!;

    // Verify AlpineAudio gives full proximity in ski_pov and scales carve freq/gain with live G-load & brake
    const audio = new AlpineAudio();
    const camPos = { x: player.x, y: player.y + 1.5, z: player.z };
    const camRight = { x: 1, z: 0 };

    player.speed = 14.0;
    player.carveLean = 0.25;
    player.carveG = 1.05;
    player.state = 'skiing';
    const gentleDiag = audio.computeCarveAcoustics(sim, 'ski_pov', camPos, camRight, 0.05);
    expect(gentleDiag.proximity).toBe(1.0);

    player.carveLean = 0.72;
    player.carveG = 2.15;
    const hardCarveDiag = audio.computeCarveAcoustics(sim, 'ski_pov', camPos, camRight, 0.05);
    expect(hardCarveDiag.carveFreqHz).toBeGreaterThan(gentleDiag.carveFreqHz + 200);
    expect(hardCarveDiag.carveGain).toBeGreaterThan(gentleDiag.carveGain);

    player.state = 'hockey_stop';
    const brakeDiag = audio.computeCarveAcoustics(sim, 'ski_pov', camPos, camRight, 0.05);
    expect(brakeDiag.surfaceMode).toBe('hockey_stop');
    expect(brakeDiag.iceScrapeGain).toBeGreaterThan(0.05);

    // Verify AlpineCameraRig actually runs eye-level ski_pov during update() (not 3rd-person follow)
    // and generates non-zero rumble over glare ice / moguls while zeroing rumble when airborne
    const camera = new THREE.PerspectiveCamera(50, 1280 / 800, 0.2, 2000);
    const rig = new AlpineCameraRig(camera, makeMockCanvasDom());
    rig.setMode('ski_pov', sim);

    player.state = 'skiing';
    player.airborne = false;
    player.snowIce = 0.82;
    player.carveLean = 0.65;
    player.slipIntensity = 0.55;
    player.speed = 14.5;
    sim.simTime = 1.23;
    rig.update(sim, 1 / 60, 1);

    const distToRider = Math.hypot(
      camera.position.x - player.x,
      camera.position.z - player.z,
    );
    expect(distToRider).toBeLessThan(2.5); // Eye-level helmet cam, not 8m behind in follow cam!
    expect(rig.getLastPovRumbleForTest()).toBeGreaterThan(0.015);

    // While airborne, helmet-cam surface rumble drops cleanly to 0
    player.airborne = true;
    rig.update(sim, 1 / 60, 1);
    expect(rig.getLastPovRumbleForTest()).toBe(0);
    rig.dispose();
  });

  it('3. Computes Head-to-Head regional physics deltas and live 3-band Elevation Snow-Layer stratigraphy', () => {
    const rec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'feb',
      selectedHour: 13.0,
      equipmentMode: 'both',
      skierCount: 220,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: { simSpeed: 1, snowWearRate: 1, recklessness: 1, powderAffinity: 0.5, liftSpeed: 1 },
      units: 'metric',
      riderProfile: 'frontside_carver',
    });
    expect(rec.rankings.length).toBeGreaterThanOrEqual(2);
    const h2h = computeHeadToHeadComparison(rec.rankings[0], rec.rankings[1], 'frontside_carver', 'metric');
    expect(h2h.winnerId).toBe(rec.rankings[0].resort.id);
    expect(h2h.scoreDelta).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(h2h.avgSpeedKmhDelta)).toBe(true);
    expect(Number.isFinite(h2h.scrapedIcePctDelta)).toBe(true);
    expect(Number.isFinite(h2h.liftWaitSecDelta)).toBe(true);
    expect(h2h.verdictSummary.length).toBeGreaterThan(15);

    // Elevation Snow-Layer Strip responds dynamically to temperature shifts
    const sim = new SkierSimulation();
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id));
    const coldSnap = sim.setWeatherOverrides({ basePeakTempC: -8 });
    const coldProf = computeElevationSnowProfile(coldSnap);
    expect(coldProf.bands).toHaveLength(3);
    expect(coldProf.bands[0].id).toBe('summit');
    expect(coldProf.bands[2].id).toBe('base');
    expect(coldProf.freezingLevelFrac01).toBeLessThan(0.2);

    sim.setTimeOfDay(14.5, false);
    const warmSnap = sim.setWeatherOverrides({ basePeakTempC: 10 });
    const warmProf = computeElevationSnowProfile(warmSnap);
    expect(warmProf.freezingLevelM).toBeGreaterThan(coldProf.freezingLevelM + 500);
    expect(warmProf.freezingLevelFrac01).toBeGreaterThan(coldProf.freezingLevelFrac01);
    expect(['slush', 'corn']).toContain(warmProf.bands[2].stateTier);
  });

  it('4. Drives crosswind chair sway, animated RFID loading gates, watchable snowcat pass & snowboarder upper/lower separation', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);

    // 4a. Crosswind pendulum chair sway
    sim.lift.crosswindNorm = 0;
    sim.step(1 / 30);
    const calmMaxRoll = Math.max(...sim.lift.chairs.map((c) => Math.abs(c.roll ?? 0)));
    expect(calmMaxRoll).toBe(0);

    sim.lift.crosswindNorm = 0.92;
    sim.step(1 / 30);
    const windyMaxRoll = Math.max(...sim.lift.chairs.map((c) => Math.abs(c.roll ?? 0)));
    expect(windyMaxRoll).toBeGreaterThan(0.06);

    // 4b. Animated RFID loading wicket gates open smoothly as a chair crosses the base loading zone
    sim.lift.chairs[0].s = 0.020;
    for (let i = 0; i < 12; i++) {
      sim.lift.step(1 / 30, sim.agents, sim.simTime + i / 30);
    }
    expect(sim.lift.loadingGateOpen).toBeGreaterThan(0.25);

    const scene = new THREE.Scene();
    const renderer = new InstancedMountainRenderer(scene);
    renderer.loadAssets();
    renderer.rebuildSectorProps(sector);

    // Force first snowboarder into a clean carving pose to verify hip-pinned separation & zero waist gap
    sim.setEquipmentMode('snowboard_only');
    const boarder = sim.agents.find((a) => a.state === 'skiing')!;
    boarder.carveLean = 0.68;
    boarder.boardSlideAngle = 0.05;
    boarder.airborne = false;
    boarder.archetype = 'carver';

    renderer.update(sim, 1 / 60, false, false, 1, -1);
    expect(renderer.getRfidGateOpenAngleForTest()).toBeGreaterThan(0.2);

    const bm = renderer.getFirstBoarderBiomechanicsForTest();
    const hipLocal = new THREE.Vector3(0, 0.86, 0);
    const torsoHipWorld = hipLocal.clone().applyMatrix4(bm.torso);
    const legsHipWorld = hipLocal.clone().applyMatrix4(bm.legs);
    expect(torsoHipWorld.distanceTo(legsHipWorld)).toBeLessThan(1e-3);

    // Upper body forward axis should be rotated relative to lower body forward axis (shoulder separation)
    const torsoFwd = new THREE.Vector3().setFromMatrixColumn(bm.torso, 2).normalize();
    const legsFwd = new THREE.Vector3().setFromMatrixColumn(bm.legs, 2).normalize();
    expect(torsoFwd.angleTo(legsFwd)).toBeGreaterThan(0.12);

    // 4c. Watchable Snowcat Grooming Pass runs live, restores corduroy behind tiller, and completes cleanly
    sim.setTimeOfDay(15.0, false);
    expect(sim.snowcat.active).toBe(false);
    sim.dispatchWatchableSnowcat(sector.primaryGroomTrailIdx);
    expect(sim.snowcat.active).toBe(true);
    const startZ = sim.snowcat.z;
    for (let i = 0; i < 60; i++) {
      sim.step(1 / 30);
    }
    expect(Math.hypot(sim.snowcat.z - startZ, sim.snowcat.x)).toBeGreaterThan(10);
    const behindSnow = sim.snowField.sampleSnow(sim.snowcat.x, sim.snowcat.z);
    expect(behindSnow.corduroy).toBeGreaterThan(0.8);
    expect(Math.abs(behindSnow.mogulHeight)).toBeLessThan(0.03);

    // Advance until pass completes cleanly
    for (let i = 0; i < 900 && sim.snowcat.active; i++) {
      sim.step(1 / 30);
    }
    expect(sim.snowcat.active).toBe(false);
  });
});

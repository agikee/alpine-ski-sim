import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AlpineAudio } from '../src/audio/AlpineAudio.ts';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import {
  HEAVENLY_TAHOE_PROFILE,
  findBestHourForProfile,
} from '../src/sim/MountainConditionsEngine.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

describe('20-Iteration Polish: Best-Run/Hour Recommenders, Take-Over, Surface Spray, Spinning Bullwheels & Snowcat Audio', () => {
  it('recommends distinct trails for family_beginner vs mogul_expert and shifts best hour by persona', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(13.5, false);

    const famBest = sim.getBestTrailForProfile('family_beginner');
    const mogBest = sim.getBestTrailForProfile('mogul_expert');
    expect(famBest).not.toBeNull();
    expect(mogBest).not.toBeNull();
    const famDiff = sector.compiledTrails[famBest!.trailIdx].spec.difficulty;
    const mogDiff = sector.compiledTrails[mogBest!.trailIdx].spec.difficulty;
    expect(['easy', 'intermediate']).toContain(famDiff);
    expect(['advanced', 'expert']).toContain(mogDiff);
    expect(famBest!.trailIdx).not.toBe(mogBest!.trailIdx);

    const carverHour = findBestHourForProfile(sim.conditions.snapshot, 'frontside_carver');
    const mogulHour = findBestHourForProfile(sim.conditions.snapshot, 'mogul_expert');
    expect(carverHour).toBeGreaterThanOrEqual(8);
    expect(carverHour).toBeLessThanOrEqual(11);
    expect(mogulHour).toBeGreaterThanOrEqual(11);
    expect(mogulHour).toBeLessThanOrEqual(14);
  });

  it('takes over any active 3D skier in-place while preserving ID, equipment & position', () => {
    const sim = new SkierSimulation();
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id));
    const target = sim.agents.find((a) => a.state === 'skiing' && a.equipment === 'snowboard')!;
    expect(target).toBeDefined();
    const x0 = target.x;
    const z0 = target.z;
    const taken = sim.takeOverSkierInPlace(target.id);
    expect(taken).not.toBeNull();
    expect(sim.isPlayerRiding()).toBe(true);
    expect(sim.playerAgentId).toBe(target.id);
    expect(taken!.equipment).toBe('snowboard');
    expect(Math.hypot(taken!.x - x0, taken!.z - z0)).toBeLessThan(0.01);
  });

  it('emits surface-typed snow spray (powder vs ice) and computes snowcat proximity acoustics', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);

    // Cold powder storm -> emits 'powder' spray
    sim.setScenario('cold_powder');
    sim.setWeatherOverrides({ overnightFreshCm: 40, snowfallCmHr: 4 });
    sim.sprayQueue.length = 0;
    for (let i = 0; i < 45; i++) sim.step(1 / 30);
    const powSprays = sim.sprayQueue.filter((s) => s.surfaceKind === 'powder');
    expect(powSprays.length).toBeGreaterThan(0);

    // Audio snowcat proximity gain activates when live snowcat is nearby
    const audio = new AlpineAudio();
    const offDiag = audio.computeCarveAcoustics(sim, 'drone', { x: 0, y: 40, z: 0 }, { x: 1, z: 0 }, 0.05);
    expect(offDiag.snowcatGain ?? 0).toBe(0);

    sim.dispatchWatchableSnowcat(sector.primaryGroomTrailIdx);
    const catCam = { x: sim.snowcat.x + 10, y: sim.snowcat.y + 8, z: sim.snowcat.z + 10 };
    const onDiag = audio.computeCarveAcoustics(sim, 'drone', catCam, { x: 1, z: 0 }, 0.05);
    expect(onDiag.snowcatGain ?? 0).toBeGreaterThan(0.08);
  });

  it('spins lift terminal bullwheels while running and pauses them during a wind hold', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain(HEAVENLY_TAHOE_PROFILE.id);
    sim.setResortWithSector(HEAVENLY_TAHOE_PROFILE, sector);

    const scene = new THREE.Scene();
    const renderer = new InstancedMountainRenderer(scene);
    renderer.loadAssets();
    renderer.rebuildSectorProps(sector);

    const bullwheel = scene.getObjectByName('LiftBullwheel');
    expect(bullwheel).toBeDefined();
    const rot0 = bullwheel!.rotation.y;
    sim.lift.onWindHold = false;
    renderer.update(sim, 0.25, false, false, 1, -1);
    const rot1 = bullwheel!.rotation.y;
    expect(rot1).toBeGreaterThan(rot0 + 0.15);

    sim.lift.onWindHold = true;
    renderer.update(sim, 0.25, false, false, 1, -1);
    expect(bullwheel!.rotation.y).toBeCloseTo(rot1, 5);
  });
});

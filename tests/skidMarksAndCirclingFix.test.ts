import { setImmediate } from 'node:timers/promises';
import { runnerTimeout } from './runnerTimeout.ts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

describe('Mid-Map Circling Fix & Physics-Accurate Skid Marks', () => {
  it('exhibits zero circling loops across major resorts and default bowl terrain over 45s', async () => {
    const scenarios = [
      undefined,
      'heavenly-tahoe',
      'palisades-tahoe',
      'kirkwood-tahoe',
      'mammoth-ca',
      'whistler-bc',
      'niseko-jp',
      'rusutsu-jp',
    ] as const;

    const dt = 1 / 25;
    for (const resortId of scenarios) {
      // Let the worker process Vitest messages between independent simulations.
      await setImmediate();
      const sim = new SkierSimulation();
      const sector = resortId ? getResortSectorTerrain(resortId) : null;
      if (resortId && sector) {
        sim.setResortWithSector(getResortProfile(resortId), sector);
      }

      const spinAccum = new Float64Array(sim.agents.length);
      const startProgress = new Float64Array(sim.agents.length);
      const lastTrail = new Int32Array(sim.agents.length);
      const prevYaw = new Float64Array(sim.agents.length);

      for (let step = 0; step < 45 * 25; step++) {
        sim.step(dt);
        if (step === 15 * 25) {
          for (let i = 0; i < sim.agents.length; i++) {
            spinAccum[i] = 0;
            prevYaw[i] = sim.agents[i].yaw;
            startProgress[i] = sim.agents[i].lastTrailProgM ?? sim.agents[i].z;
            lastTrail[i] = sim.agents[i].assignedTrailIdx ?? -1;
          }
        } else if (step > 15 * 25 && step <= 42 * 25) {
          for (let i = 0; i < sim.agents.length; i++) {
            const a = sim.agents[i];
            const trail = a.assignedTrailIdx ?? -1;
            const progress = a.lastTrailProgM ?? a.z;
            // A switchback can rotate a progressing rider through a full turn.
            // Accumulate winding while the rider stays on one stretch of trail.
            if ((a.state === 'skiing' || a.state === 'hesitating' || a.state === 'hockey_stop') &&
                trail === lastTrail[i] && progress < startProgress[i] + 12) {
              spinAccum[i] += wrapAngle(a.yaw - prevYaw[i]);
            } else {
              spinAccum[i] = 0;
              startProgress[i] = progress;
            }
            lastTrail[i] = trail;
            prevYaw[i] = a.yaw;
          }
        }
      }

      let circlers = 0;
      for (let i = 0; i < sim.agents.length; i++) {
        if (Math.abs(spinAccum[i]) > 4.2) {
          circlers++;
        }
      }
      expect(circlers, `${resortId ?? 'bowl-default'} had ${circlers} circling riders`).toBe(0);
    }
  }, runnerTimeout(45_000, 120_000));

  it('keeps snake_kids skiing downhill even when snake_leader enters queued/riding_lift', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain('heavenly-tahoe');
    sim.setResortWithSector(getResortProfile('heavenly-tahoe'), sector);

    const kids = sim.agents.filter((a) => a.archetype === 'snake_kid' && a.leaderId >= 0);
    expect(kids.length).toBeGreaterThan(0);

    const kid = kids[0];
    const leader = sim.agents[kid.leaderId];
    const trailIdx = kid.assignedTrailIdx ?? 0;

    // Force leader into lift queue while kid is mid-mountain
    const midPt = sector.samplePointAtProgress(trailIdx, 0.42);
    kid.state = 'skiing';
    kid.x = midPt.x;
    kid.z = midPt.z;
    kid.y = sim.getElevationAt(kid.x, kid.z);
    kid.yaw = Math.atan2(midPt.tangentX, midPt.tangentZ);
    kid.speed = 6.5;
    leader.state = 'riding_lift';
    leader.x = sector.spec.lift.baseX;
    leader.z = sector.spec.lift.baseZ;

    for (let s = 0; s < 90; s++) {
      sim.step(1 / 30);
    }

    const guidance = sector.sampleTrailGuidance(trailIdx, kid.x, kid.z, 18);
    const vLen = Math.hypot(kid.vx, kid.vz) || 1;
    const downhillAlignment = (kid.vx * guidance.tangentX + kid.vz * guidance.tangentZ) / vLen;
    expect(downhillAlignment).toBeGreaterThan(0.25);
  });

  it('renders 16384-segment Uint32 tracks matching ski carves, snowplows, hockey stops, and board skids', async () => {
    const scene = new THREE.Scene();
    const sim = new SkierSimulation();
    const renderer3d = new InstancedMountainRenderer(scene);
    await renderer3d.loadAssets();

    // Isolate one carver for deterministic track width inspection
    sim.setSkierCount(40);
    for (const a of sim.agents) {
      a.state = 'queued';
    }

    const rider = sim.agents[0];
    rider.airborne = false;
    rider.speed = 11.0;

    // 1. Clean single-edge snowboard carve (boardSlideAngle = 0)
    rider.equipment = 'snowboard';
    rider.stance = 'regular';
    rider.state = 'skiing';
    rider.yaw = 0;
    rider.boardSlideAngle = 0;
    rider.carveLean = 0.55;
    rider.slipIntensity = 0.08;
    rider.x = 0;
    rider.z = 10;
    rider.y = sim.getElevationAt(0, 10);
    rider.vx = 0;
    rider.vz = 11.0;
    sim.simTime = 1.0;
    renderer3d.update(sim, 1 / 30, false, false);

    rider.z = 12.2;
    rider.y = sim.getElevationAt(0, 12.2);
    sim.simTime = 1.2;
    renderer3d.update(sim, 1 / 30, false, false);
    const boardCarveStats = renderer3d.getTrackSegmentStats(sim.simTime);
    expect(boardCarveStats.maxSegments).toBe(16384);
    expect(boardCarveStats.usesUint32Indices).toBe(true);
    expect(boardCarveStats.lastQuadWidth).toBeCloseTo(0.56, 1);

    // 2. Broadside snowboard heelside skid (boardSlideAngle = 0.95)
    rider.boardSlideAngle = 0.95;
    rider.slipIntensity = 1.05;
    rider.z = 14.4;
    rider.y = sim.getElevationAt(0, 14.4);
    sim.simTime = 1.4;
    renderer3d.update(sim, 1 / 30, false, false);
    const boardSkidStats = renderer3d.getTrackSegmentStats(sim.simTime);
    expect(boardSkidStats.lastQuadWidth).toBeGreaterThan(boardCarveStats.lastQuadWidth * 2.2);

    // 3. Clean parallel ski carve vs snowplow wedge vs sideways hockey stop
    renderer3d.clearSnowTracks();
    rider.equipment = 'ski';
    rider.state = 'skiing';
    rider.yaw = 0;
    rider.wedgeAngle = 0;
    rider.carveLean = 0.48;
    rider.slipIntensity = 0.05;
    rider.x = 5;
    rider.z = 20;
    rider.y = sim.getElevationAt(5, 20);
    sim.simTime = 2.0;
    renderer3d.update(sim, 1 / 30, false, false);
    rider.z = 22.0;
    rider.y = sim.getElevationAt(5, 22);
    sim.simTime = 2.2;
    renderer3d.update(sim, 1 / 30, false, false);
    const skiCarveW = renderer3d.getTrackSegmentStats(sim.simTime).lastQuadWidth;

    rider.wedgeAngle = 0.44;
    rider.slipIntensity = 0.55;
    rider.z = 24.0;
    rider.y = sim.getElevationAt(5, 24);
    sim.simTime = 2.4;
    renderer3d.update(sim, 1 / 30, false, false);
    const snowplowW = renderer3d.getTrackSegmentStats(sim.simTime).lastQuadWidth;
    expect(snowplowW).toBeGreaterThan(skiCarveW * 1.4);

    rider.state = 'hockey_stop';
    rider.wedgeAngle = 0;
    rider.yaw = 1.15;
    rider.slipIntensity = 1.25;
    rider.speed = 3.6;
    rider.z = 25.0;
    rider.y = sim.getElevationAt(5, 25);
    sim.simTime = 2.55;
    renderer3d.update(sim, 1 / 30, false, false);
    const hockeyStopStats = renderer3d.getTrackSegmentStats(sim.simTime);
    expect(hockeyStopStats.activeCount).toBe(3);
    expect(hockeyStopStats.lastQuadWidth).toBeGreaterThan(skiCarveW * 2.2);
  });
});

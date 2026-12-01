import { runnerTimeout } from './runnerTimeout.ts';
import { describe, expect, it } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

describe('Turn-Radius Diversity & Natural Sweeping Cadence', () => {
  it('favors medium and long GS sweeps for the vast majority of skiers & snowboarders while preserving a valid short-turn minority', () => {
    const heavenly = getResortProfile('heavenly-tahoe');
    const sector = getResortSectorTerrain(heavenly.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(heavenly, sector);
    sim.setSkierCount(280);
    sim.setSkillMix('balanced');
    sim.setTimeOfDay(10.0);

    // Warm up 5s
    for (let s = 0; s < 150; s++) {
      sim.step(1 / 30);
    }

    const n = sim.agents.length;
    const prevPhase = new Float64Array(n);
    const prevRelYaw = new Float64Array(n);
    const phaseAccum = new Float64Array(n);
    const skiingTime = new Float64Array(n);
    const yawFlips = new Int32Array(n);
    const hasPrev = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      prevPhase[i] = sim.agents[i].turnPhase;
    }

    // Track 36s at 1/30s
    const dt = 1 / 30;
    for (let s = 0; s < 36 * 30; s++) {
      sim.step(dt);
      for (let i = 0; i < n; i++) {
        const a = sim.agents[i];
        const curPhase = a.turnPhase;
        const dPhase = curPhase - prevPhase[i];
        prevPhase[i] = curPhase;

        const activeOnPiste =
          a.state === 'skiing' &&
          !a.inBaseApproach &&
          a.assignedTrailIdx !== undefined &&
          a.archetype !== 'tucker' &&
          a.archetype !== 'snake_kid';
        if (!activeOnPiste) {
          hasPrev[i] = 0;
          continue;
        }
        const g = sector.sampleTrailGuidance(a.assignedTrailIdx!, a.x, a.z, 18);
        if (g.progress01 <= 0.10 || g.progress01 >= 0.85) {
          hasPrev[i] = 0;
          continue;
        }
        if (dPhase > 0 && dPhase < 1.5) {
          phaseAccum[i] += dPhase;
          skiingTime[i] += dt;
        }
        const tanYaw = Math.atan2(g.tangentX, g.tangentZ);
        const relYaw = wrapAngle(a.yaw - tanYaw);
        if (hasPrev[i] === 1 && Math.abs(relYaw) > 0.04) {
          if (Math.sign(relYaw) !== Math.sign(prevRelYaw[i]) && Math.abs(prevRelYaw[i]) > 0.04) {
            yawFlips[i]++;
          }
          prevRelYaw[i] = relYaw;
        } else if (hasPrev[i] === 0 && Math.abs(relYaw) > 0.04) {
          prevRelYaw[i] = relYaw;
          hasPrev[i] = 1;
        }
      }
    }

    const allTurnDurations: number[] = [];
    const skiTurnDurations: number[] = [];
    const boardTurnDurations: number[] = [];
    let longMedCount = 0;
    let shortTurnCount = 0;
    let boardShortTurnCount = 0;

    for (let i = 0; i < n; i++) {
      if (skiingTime[i] < 4.0) continue;
      const halfCycles = phaseAccum[i] / Math.PI;
      if (halfCycles < 0.4) continue;
      const meanTurnSec = skiingTime[i] / halfCycles;
      allTurnDurations.push(meanTurnSec);
      if (meanTurnSec >= 1.5) longMedCount++;
      if (meanTurnSec < 1.45) {
        shortTurnCount++;
        if (sim.agents[i].equipment === 'snowboard') boardShortTurnCount++;
      }
      if (sim.agents[i].equipment === 'snowboard') {
        boardTurnDurations.push(meanTurnSec);
      } else {
        skiTurnDurations.push(meanTurnSec);
      }
    }

    expect(allTurnDurations.length).toBeGreaterThanOrEqual(40);
    const sortedAll = [...allTurnDurations].sort((a, b) => a - b);
    const sortedSki = [...skiTurnDurations].sort((a, b) => a - b);
    const sortedBoard = [...boardTurnDurations].sort((a, b) => a - b);
    const medianAll = sortedAll[Math.floor(sortedAll.length * 0.5)];
    const medianSki = sortedSki[Math.floor(sortedSki.length * 0.5)];
    const medianBoard = sortedBoard[Math.floor(sortedBoard.length * 0.5)];
    const longMedShare = longMedCount / allTurnDurations.length;
    const shortShare = shortTurnCount / allTurnDurations.length;
    const boardShortShare = boardTurnDurations.length > 0 ? boardShortTurnCount / boardTurnDurations.length : 0;

    expect(longMedShare).toBeGreaterThanOrEqual(0.80);
    expect(medianAll).toBeGreaterThanOrEqual(2.2);
    expect(shortShare).toBeGreaterThanOrEqual(0.03);
    expect(shortShare).toBeLessThanOrEqual(0.18);
    expect(medianBoard).toBeGreaterThan(medianSki);
    expect(boardShortShare).toBeLessThanOrEqual(0.08);
  }, runnerTimeout(15_000, 60_000));

  it('adapts mogulist turn cadence to terrain demand and prevents short-wavelength wiggling on big-mountain worldScale sectors', () => {
    // Part A: Steep bumpy pitch vs gentle smooth groomer mogulist comparison
    const simMog = new SkierSimulation();
    simMog.setSkierCount(40);
    for (const a of simMog.agents) a.state = 'queued';

    // Steep zone at z = -15..+35 (bowl steep pitch > 20 deg) with ~0.22m bumps
    const steepMog = simMog.agents[0];
    steepMog.archetype = 'mogulist';
    steepMog.equipment = 'ski';
    steepMog.state = 'skiing';
    steepMog.turnFreq = 0.9;
    steepMog.turnAmp = 0.34;
    steepMog.laneBias = 0;
    steepMog.x = 2;
    steepMog.z = 5;
    steepMog.y = simMog.getElevationAt(2, 5);
    steepMog.yaw = 0;
    steepMog.speed = 10.5;
    steepMog.vx = 0;
    steepMog.vz = 10.5;
    for (let z = 5; z <= 65; z += 1.0) {
      for (let i = 0; i < 32; i++) {
        simMog.snowField.stampSkiContact(2, z, 0, 5.2, 1.15, 0.04, 24, false, 0, 0.35);
      }
    }

    // Gentle groomed apron at z = 140..190 (< 12 deg, 0cm bumps)
    const gentleMog = simMog.agents[1];
    gentleMog.archetype = 'mogulist';
    gentleMog.equipment = 'ski';
    gentleMog.state = 'skiing';
    gentleMog.turnFreq = 0.9;
    gentleMog.turnAmp = 0.34;
    gentleMog.laneBias = 0;
    gentleMog.x = 22;
    gentleMog.z = 140;
    gentleMog.y = simMog.getElevationAt(22, 140);
    gentleMog.yaw = 0;
    gentleMog.speed = 10.5;
    gentleMog.vx = 0;
    gentleMog.vz = 10.5;
    simMog.snowField.applyGroomerSwath(22, 165, 0, 40);

    expect(simMog.getSlopeDegAt(steepMog.x, steepMog.z)).toBeGreaterThan(20);
    expect(simMog.getSlopeDegAt(gentleMog.x, gentleMog.z)).toBeLessThan(12);

    const startSteepPhase = steepMog.turnPhase;
    const startGentlePhase = gentleMog.turnPhase;
    for (let s = 0; s < 180; s++) {
      simMog.step(1 / 30);
    }
    const steepDelta = steepMog.turnPhase - startSteepPhase;
    const gentleDelta = gentleMog.turnPhase - startGentlePhase;
    expect(steepDelta).toBeGreaterThan(gentleDelta * 1.45);

    // Part B: Keep the displacement check across both original compressed scales and the remapped Ace Gondola.
    for (const [resortId, maxScale] of [
      ['whistler-bc', 0.35],
      ['rusutsu-jp', 0.25],
      ['niseko-jp', 0.35],
    ] as const) {
      const resort = getResortProfile(resortId);
      const sec = getResortSectorTerrain(resort.id);
      expect(sec.spec.worldUnitsPerMeter).toBeLessThan(maxScale);
      const wSim = new SkierSimulation();
      wSim.setResortWithSector(resort, sec);
      wSim.setSkierCount(40);
      for (const a of wSim.agents) a.state = 'queued';

      const carver = wSim.agents[0];
      const trailIdx = 0;
      const startPt = sec.samplePointAtProgress(trailIdx, 0.25);
      carver.archetype = 'carver';
      carver.equipment = 'ski';
      carver.state = 'skiing';
      carver.assignedTrailIdx = trailIdx;
      carver.lastTrailSeg = undefined;
      carver.turnFreq = 0.20;
      carver.turnAmp = 0.52;
      carver.laneBias = 0;
      carver.targetSpeed = 14.0;
      carver.speed = 14.0;
      carver.x = startPt.x;
      carver.z = startPt.z;
      carver.y = wSim.getElevationAt(startPt.x, startPt.z);
      carver.yaw = Math.atan2(startPt.tangentX, startPt.tangentZ);
      carver.vx = Math.sin(carver.yaw) * 14.0;
      carver.vz = Math.cos(carver.yaw) * 14.0;

      const p0 = carver.turnPhase;
      const x0 = carver.x;
      const z0 = carver.z;
      for (let s = 0; s < 300; s++) {
        wSim.step(1 / 30);
        if (carver.turnPhase - p0 >= Math.PI) break;
      }
      expect(carver.turnPhase - p0).toBeGreaterThanOrEqual(Math.PI * 0.98);
      const worldDist = Math.hypot(carver.x - x0, carver.z - z0);
      expect(worldDist).toBeGreaterThanOrEqual(8.0);
    }
  });
});

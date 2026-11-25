import { describe, expect, it } from 'vitest';
import { getEastTrailCenterX } from '../src/sim/BowlTerrain.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

describe('Lateral Trail Spread & Proactive Side Passing', () => {
  it('steers faster skiers into open side corridors to overtake slow center riders instead of queueing behind them', () => {
    // 1. Default Bowl overtaking scenario
    const simBowl = new SkierSimulation();
    simBowl.setSkierCount(40);
    for (const a of simBowl.agents) a.state = 'queued';

    const slowBowl = simBowl.agents[0];
    slowBowl.archetype = 'beginner';
    slowBowl.equipment = 'ski';
    slowBowl.state = 'skiing';
    slowBowl.trailChoice = 'east';
    slowBowl.laneBias = 0;
    slowBowl.targetSpeed = 4.6;
    slowBowl.turnAmp = 0.22;
    slowBowl.x = getEastTrailCenterX(-40);
    slowBowl.z = -40;
    slowBowl.y = simBowl.getElevationAt(slowBowl.x, slowBowl.z);
    slowBowl.yaw = 0;
    slowBowl.speed = 4.6;
    slowBowl.vx = 0;
    slowBowl.vz = 4.6;
    slowBowl.lastCrestPauseRun = 99;

    const fastBowl = simBowl.agents[1];
    fastBowl.archetype = 'carver';
    fastBowl.equipment = 'ski';
    fastBowl.state = 'skiing';
    fastBowl.trailChoice = 'east';
    fastBowl.laneBias = 0;
    fastBowl.targetSpeed = 16.5;
    fastBowl.turnAmp = 0.25;
    fastBowl.x = getEastTrailCenterX(-54);
    fastBowl.z = -54; // 14m uphill directly in line behind slowBowl
    fastBowl.y = simBowl.getElevationAt(fastBowl.x, fastBowl.z);
    fastBowl.yaw = 0;
    fastBowl.speed = 15.0;
    fastBowl.vx = 0;
    fastBowl.vz = 15.0;

    let hockeyStopTicks = 0;
    for (let s = 0; s < 210; s++) {
      simBowl.step(1 / 30);
      if ((fastBowl.state as string) === 'hockey_stop') hockeyStopTicks++;
    }

    expect(Math.abs(fastBowl.laneBias)).toBeGreaterThan(0.25);
    expect(Math.abs(fastBowl.x - slowBowl.x)).toBeGreaterThan(2.5);
    expect(fastBowl.z).toBeGreaterThan(slowBowl.z + 5);
    expect(fastBowl.speed).toBeGreaterThan(9.5);
    expect(hockeyStopTicks).toBeLessThan(15);

    // 2. Real OSM Sector Trail overtaking scenario (Heavenly Ridge Run)
    const heavenly = RESORT_LIST[0];
    const sector = getResortSectorTerrain(heavenly.id);
    const simSector = new SkierSimulation();
    simSector.setResortWithSector(heavenly, sector);
    simSector.setSkierCount(40);
    for (const a of simSector.agents) a.state = 'queued';

    const ridgeIdx = sector.trailSummaries.findIndex((t) => t.name === 'Ridge Run');
    expect(ridgeIdx).toBeGreaterThanOrEqual(0);
    const slowPt = sector.samplePointAtProgress(ridgeIdx, 0.36);
    const fastPt = sector.samplePointAtProgress(ridgeIdx, 0.335);

    const slowSec = simSector.agents[0];
    slowSec.archetype = 'beginner';
    slowSec.state = 'skiing';
    slowSec.assignedTrailIdx = ridgeIdx;
    slowSec.laneBias = 0;
    slowSec.targetSpeed = 4.4;
    slowSec.turnAmp = 0.20;
    slowSec.x = slowPt.x;
    slowSec.z = slowPt.z;
    slowSec.y = simSector.getElevationAt(slowSec.x, slowSec.z);
    slowSec.yaw = Math.atan2(slowPt.tangentX, slowPt.tangentZ);
    slowSec.speed = 4.4;
    slowSec.vx = Math.sin(slowSec.yaw) * 4.4;
    slowSec.vz = Math.cos(slowSec.yaw) * 4.4;
    slowSec.lastTrailSeg = undefined;
    slowSec.lastCrestPauseRun = 99;

    const fastSec = simSector.agents[1];
    fastSec.archetype = 'tucker';
    fastSec.state = 'skiing';
    fastSec.assignedTrailIdx = ridgeIdx;
    fastSec.laneBias = 0;
    fastSec.targetSpeed = 19.5;
    fastSec.turnAmp = 0.14;
    fastSec.x = fastPt.x;
    fastSec.z = fastPt.z;
    fastSec.y = simSector.getElevationAt(fastSec.x, fastSec.z);
    fastSec.yaw = Math.atan2(fastPt.tangentX, fastPt.tangentZ);
    fastSec.speed = 16.0;
    fastSec.vx = Math.sin(fastSec.yaw) * 16.0;
    fastSec.vz = Math.cos(fastSec.yaw) * 16.0;
    fastSec.lastTrailSeg = undefined;

    for (let s = 0; s < 240; s++) {
      simSector.step(1 / 30);
    }

    const slowProg = sector.sampleTrailGuidance(ridgeIdx, slowSec.x, slowSec.z, 15).progress01;
    const fastProg = sector.sampleTrailGuidance(ridgeIdx, fastSec.x, fastSec.z, 15).progress01;
    expect(Math.abs(fastSec.laneBias)).toBeGreaterThan(0.24);
    expect(fastProg).toBeGreaterThan(slowProg + 0.025);
    expect(fastSec.state).toBe('skiing');
    expect(fastSec.speed).toBeGreaterThan(10.0);
  });

  it('distributes crowded 320-rider populations across full trail width with minimal braking pileups', () => {
    const heavenly = RESORT_LIST[0];
    const sector = getResortSectorTerrain(heavenly.id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(heavenly, sector);
    sim.setSkierCount(320);

    for (let s = 0; s < 300; s++) {
      sim.step(1 / 30);
    }

    const normLats: number[] = [];
    const signedLats: number[] = [];
    let outerLaneCount = 0;
    let hockeyStopCount = 0;
    let activeOnRunCount = 0;

    for (const a of sim.agents) {
      if (a.state === 'queued' || a.state === 'riding_lift' || a.inBaseApproach) continue;
      if (a.state === 'hockey_stop') hockeyStopCount++;
      if (a.assignedTrailIdx === undefined) continue;
      const g = sector.sampleTrailGuidance(a.assignedTrailIdx, a.x, a.z, 18);
      if (g.progress01 <= 0.08 || g.progress01 >= 0.86) continue;
      activeOnRunCount++;
      const signedLat = ((a.x - g.centerX) * g.rightX + (a.z - g.centerZ) * g.rightZ) / Math.max(4, g.halfWidth);
      const absLat = Math.abs(signedLat);
      signedLats.push(signedLat);
      normLats.push(absLat);
      if (absLat >= 0.35 && absLat <= 1.05) {
        outerLaneCount++;
      }
    }

    expect(activeOnRunCount).toBeGreaterThan(80);
    const outerShare = outerLaneCount / activeOnRunCount;
    const meanSigned = signedLats.reduce((acc, v) => acc + v, 0) / signedLats.length;
    const variance = signedLats.reduce((acc, v) => acc + (v - meanSigned) * (v - meanSigned), 0) / signedLats.length;
    const stdSigned = Math.sqrt(variance);
    const sortedAbs = [...normLats].sort((a, b) => a - b);
    const medianAbs = sortedAbs[Math.floor(sortedAbs.length * 0.5)];
    const hockeyShare = hockeyStopCount / Math.max(1, activeOnRunCount);

    expect(outerShare).toBeGreaterThanOrEqual(0.32);
    expect(stdSigned).toBeGreaterThanOrEqual(0.28);
    expect(medianAbs).toBeLessThanOrEqual(0.85);
    expect(hockeyShare).toBeLessThan(0.05);
  });
});

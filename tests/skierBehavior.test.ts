import { describe, expect, it } from 'vitest';
import { getSlopeAngleDeg, isSightlineOccluded } from '../src/sim/BowlTerrain.ts';
import { ChairliftSystem } from '../src/sim/ChairliftSystem.ts';
import { SkierSimulation, computeCentripetalCarveLean } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';
import type { SkierAgent } from '../src/sim/types.ts';

function makeDummyAgent(id: number, groupId: number): SkierAgent {
  return {
    id,
    archetype: groupId > 0 ? 'group_member' : 'carver',
    equipment: 'ski',
    stance: 'regular',
    x: 0,
    y: 12,
    z: 250,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 0,
    yaw: 0,
    headYaw: 0,
    carveLean: 0,
    wedgeAngle: 0,
    boardSlideAngle: 0,
    curvature: 0,
    turnPhase: 0,
    turnFreq: 0.5,
    turnAmp: 0.5,
    targetSpeed: 10,
    fear: 0,
    patience: 0.5,
    fatigue: 0,
    skill: 0.6,
    perceivedSurface: 'Corduroy',
    nearestTtc: 99,
    alertLevel: 0,
    state: 'skiing',
    stateTimer: 0,
    groupId,
    leaderId: -1,
    trailChoice: 'east',
    laneBias: 0,
    jacketColor: 0xffffff,
    pathHistory: new Float32Array(32),
    pathHead: 0,
    assignedChairIdx: -1,
    seatSlot: -1,
    queueEnterTime: 0,
    lastCrestPauseRun: -1,
    lastNearMissTime: -10,
  };
}

describe('Human Behavior, Sightlines, Stigmergy Rerouting & Lift Queues', () => {
  it('computes physical centripetal carve bank angle atan(v^2 * kappa / g)', () => {
    expect(computeCentripetalCarveLean(15, 0)).toBe(0);
    const expected = Math.atan2(15 * 15 * 0.04, 9.81);
    expect(computeCentripetalCarveLean(15, 0.04)).toBeCloseTo(expected, 5);
    expect(computeCentripetalCarveLean(30, 0.25)).toBeCloseTo(0.88, 5);
  });

  it('produces true convex blind-crest line-of-sight occlusion above the 27-deg pitch', () => {
    expect(getSlopeAngleDeg(0, 30)).toBeGreaterThan(22);
    // Uphill viewer at z = -40 cannot see hesitant beginner below crest at z = +42
    expect(isSightlineOccluded(0, -40, 0, 42)).toBe(true);
    // Open line-of-sight on gentle lower runout apron
    expect(isSightlineOccluded(0, 120, 0, 185)).toBe(false);
  });

  it('triggers beginner hesitation and fear at the blind steep roll-over crest', () => {
    const sim = new SkierSimulation();
    const beginner = sim.agents.find((a) => a.archetype === 'beginner' && a.state === 'skiing')!;
    beginner.z = -17;
    beginner.x = 0;
    beginner.lastCrestPauseRun = -999;

    let sawHesitating = false;
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 30);
      if (beginner.state === 'hesitating') {
        sawHesitating = true;
        break;
      }
    }
    expect(sawHesitating).toBe(true);
    expect(beginner.fear).toBeGreaterThan(0.5);
  });

  it('drives stigmergy rerouting: cautious beginners steer out of central ice toward soft snow edges', () => {
    const field = new SnowField();
    // Scrape wide central ice streak between x in [-5, +5] along z in [-5, +55] matching grid cell pitch
    for (let z = -5; z <= 55; z += 0.6) {
      for (let x = -5.0; x <= 5.0; x += 0.35) {
        for (let rep = 0; rep < 18; rep++) {
          field.stampSkiContact(x, z, 0, 6.0, 1.2, 0.04, 25);
        }
      }
    }
    expect(field.sampleSnow(0, 22).ice).toBeGreaterThan(0.35);
    expect(field.sampleSnow(22, 22).ice).toBe(0);

    const sim = new SkierSimulation(field);
    // Keep only one isolated beginner approaching central scraped patch
    sim.setSkierCount(1);
    const b = sim.agents[0];
    b.archetype = 'beginner';
    b.skill = 0.25;
    b.x = 2.0; // slightly east of center so right/left probe sees unscraped snow
    b.z = -12;
    b.laneBias = 0.05;
    b.yaw = 0;
    b.speed = 5.0;
    b.lastCrestPauseRun = 1; // skip pause so we measure pure path steering

    for (let step = 0; step < 180; step++) {
      sim.step(1 / 30);
    }
    // Beginner must have actively shifted laneBias outward toward unscraped edge corridor!
    expect(Math.abs(b.laneBias)).toBeGreaterThan(0.28);
  });

  it('maintains coherent ski school instructor snake chains with kids following', () => {
    const sim = new SkierSimulation();
    const leader = sim.agents.find((a) => a.archetype === 'snake_leader')!;
    const kids = sim.agents.filter((a) => a.archetype === 'snake_kid' && a.leaderId === leader.id);
    expect(kids.length).toBeGreaterThanOrEqual(4);

    leader.state = 'skiing';
    leader.x = 12;
    leader.z = -60;
    for (let k = 0; k < kids.length; k++) {
      kids[k].state = 'skiing';
      kids[k].x = 12;
      kids[k].z = -60 - (k + 1) * 2.0;
    }

    for (let s = 0; s < 150; s++) {
      sim.step(1 / 30);
    }

    const avgGap =
      kids.reduce((acc, k) => acc + Math.hypot(k.x - leader.x, k.z - leader.z), 0) / kids.length;
    expect(avgGap).toBeLessThan(20);
  });

  it('boosts 6-seat chairlift occupancy when Singles Line is open vs closed', () => {
    const runQueueScenario = (singlesOpen: boolean): number => {
      const lift = new ChairliftSystem();
      lift.setSinglesLineOpen(singlesOpen);
      const agents: SkierAgent[] = [];
      let id = 0;
      // Alternating 4-friend groups + 2 solo skiers -> without Singles Line, groups of 4 refuse to share with next 4-group!
      for (let batch = 0; batch < 10; batch++) {
        const gid = 500 + batch;
        for (let m = 0; m < 4; m++) {
          const a = makeDummyAgent(id++, gid);
          agents.push(a);
          lift.enqueueAgent(a, agents, 0);
        }
        for (let s = 0; s < 2; s++) {
          const solo = makeDummyAgent(id++, 0);
          agents.push(solo);
          lift.enqueueAgent(solo, agents, 0);
        }
      }
      for (let i = 0; i < 650; i++) {
        lift.step(0.05, agents, i * 0.05);
      }
      return lift.liftOccupancyAvg;
    };

    const occClosed = runQueueScenario(false);
    const occOpen = runQueueScenario(true);
    expect(occOpen).toBeGreaterThan(occClosed + 0.5);
    expect(occOpen).toBeGreaterThan(5.1);
  });

  it('supports live equipment toggling (ski_only / both / snowboard_only) in-place with uniform snake squads and stances', () => {
    const sim = new SkierSimulation();
    expect(sim.equipmentMode).toBe('both');

    const skiCount = sim.agents.filter((a) => a.equipment === 'ski').length;
    const boardCount = sim.agents.filter((a) => a.equipment === 'snowboard').length;
    expect(skiCount).toBeGreaterThan(80);
    expect(boardCount).toBeGreaterThan(60);

    const regularCount = sim.agents.filter((a) => a.equipment === 'snowboard' && a.stance === 'regular').length;
    const goofyCount = sim.agents.filter((a) => a.equipment === 'snowboard' && a.stance === 'goofy').length;
    expect(regularCount).toBeGreaterThan(15);
    expect(goofyCount).toBeGreaterThan(5);

    for (const leader of sim.agents.filter((a) => a.archetype === 'snake_leader')) {
      const kids = sim.agents.filter((a) => a.archetype === 'snake_kid' && a.groupId === leader.groupId);
      for (const k of kids) {
        expect(k.equipment).toBe(leader.equipment);
      }
    }

    const tracked = sim.agents[0];
    const origX = tracked.x;
    const origZ = tracked.z;

    sim.setEquipmentMode('snowboard_only');
    expect(sim.equipmentMode).toBe('snowboard_only');
    expect(tracked.x).toBe(origX);
    expect(tracked.z).toBe(origZ);
    for (const a of sim.agents) {
      expect(a.equipment).toBe('snowboard');
      expect(a.wedgeAngle).toBe(0);
    }

    sim.setEquipmentMode('ski_only');
    expect(sim.equipmentMode).toBe('ski_only');
    expect(tracked.x).toBe(origX);
    expect(tracked.z).toBe(origZ);
    for (const a of sim.agents) {
      expect(a.equipment).toBe('ski');
      expect(a.boardSlideAngle).toBe(0);
    }
  });

  it('keeps snowboard wedgeAngle at zero, induces heelside slide check on steep pitch, and scrapes harder centerline groove', () => {
    const sim = new SkierSimulation();
    sim.setEquipmentMode('snowboard_only');
    const b = sim.agents.find((a) => a.archetype === 'beginner' && a.state === 'skiing')!;
    b.x = 0;
    b.z = 12;
    b.speed = 9.0;
    b.yaw = 0;
    b.lastCrestPauseRun = 999; // skip pause to exercise active falling-leaf descent

    let maxSlideAbs = 0;
    for (let i = 0; i < 45; i++) {
      sim.step(1 / 30);
      expect(b.wedgeAngle).toBe(0);
      maxSlideAbs = Math.max(maxSlideAbs, Math.abs(b.boardSlideAngle));
    }
    expect(maxSlideAbs).toBeGreaterThan(0.5);

    const skiField = new SnowField();
    const boardField = new SnowField();
    for (let rep = 0; rep < 6; rep++) {
      skiField.stampSkiContact(0, 12, 0, 10, 0.9, 0.04, 24, false);
      boardField.stampSkiContact(0, 12, 0, 10, 0.9, 0.04, 24, true);
    }
    expect(boardField.sampleSnow(0, 12).ice).toBeGreaterThan(skiField.sampleSnow(0, 12).ice);
  });

  it('models snowboard powder float advantage and flat heavy-slush runout suction drag', () => {
    const sim = new SkierSimulation();
    sim.setScenario('cold_powder');
    sim.setTimeOfDay(9.5);
    sim.setSkierCount(2);

    const skier = sim.agents[0];
    const boarder = sim.agents[1];
    skier.equipment = 'ski';
    boarder.equipment = 'snowboard';
    skier.archetype = 'carver';
    boarder.archetype = 'carver';
    skier.skill = 0.85;
    boarder.skill = 0.85;
    skier.targetSpeed = 16;
    boarder.targetSpeed = 16;

    // Place side-by-side in deep fresh powder section
    skier.x = -20;
    skier.z = -120;
    skier.yaw = 0;
    skier.speed = 9.0;
    skier.state = 'skiing';

    boarder.x = 20;
    boarder.z = -120;
    boarder.yaw = 0;
    boarder.speed = 9.0;
    boarder.state = 'skiing';

    for (let s = 0; s < 45; s++) {
      sim.step(1 / 30);
    }
    expect(boarder.speed).toBeGreaterThanOrEqual(skier.speed);

    // Lower apron flat runout slows riders significantly more in afternoon heavy slush than crisp morning
    const slushSim = new SkierSimulation();
    slushSim.setScenario('bluebird_corn');
    slushSim.setTimeOfDay(8.25);
    slushSim.setSkierCount(1);
    const r = slushSim.agents[0];
    r.archetype = 'carver';
    r.equipment = 'snowboard';
    r.skill = 0.8;
    r.targetSpeed = 15;
    r.x = 4;
    r.z = 148;
    r.yaw = 0;
    r.speed = 11.0;
    r.state = 'skiing';
    for (let s = 0; s < 35; s++) slushSim.step(1 / 30);
    const amSpeed = r.speed;

    slushSim.setTimeOfDay(15.25);
    r.x = 4;
    r.z = 148;
    r.yaw = 0;
    r.speed = 11.0;
    r.state = 'skiing';
    for (let s = 0; s < 35; s++) slushSim.step(1 / 30);
    const pmSlushSpeed = r.speed;
    expect(pmSlushSpeed).toBeLessThan(amSpeed);
  });
});

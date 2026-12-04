import { describe, expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function traffic(sim: SkierSimulation) {
  return {
    riders: sim.agents.map(({ id, equipment, state, x, y, z }) => ({ id, equipment, state, x, y, z })),
    lifts: sim.getAllLifts().map(lift => lift.captureTraffic()),
  };
}

describe('interactive resort time', () => {
  it.each(['kirkwood-tahoe', 'kr-high1'])('opens %s with the same snow, riders and chairs as loading that sector in the simulator', async id => {
    const resort = getResortProfile(id);
    const sector = await loadResortSectorTerrain(id);
    const direct = new SkierSimulation({ resort, sector, skierCount: 64 });
    const switched = new SkierSimulation();
    switched.spawnPopulation(64, 'balanced');
    switched.setResortWithSector(resort, sector);
    for (const hour of [8, 10.25]) {
      for (const sim of [direct, switched]) sim.seekTimeOfDay(hour, false, true);
      expect(direct.conditions.snapshot).toEqual(switched.conditions.snapshot);
      expect(direct.getAllTrailConditionTiers()).toEqual(switched.getAllTrailConditionTiers());
      expect(traffic(direct)).toEqual(traffic(switched));
    }
  });

  it('brings a Heavenly mid-slope rider to the lift within three minutes of movement', async () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(100);
    const id = 'heavenly-tahoe';
    sim.setResortWithSector(getResortProfile(id), await loadResortSectorTerrain(id));
    const rider = sim.agents.find(agent =>
      agent.archetype === 'carver' && agent.state === 'skiing' && agent.z > -50 && agent.z < 50);
    if (!rider) throw new Error('No carver started near mid-slope');
    const reachedLift = () => rider.state === 'queued' || rider.state === 'riding_lift';
    const start = sim.simTime;
    while (sim.simTime - start < 180 && !reachedLift()) sim.step(1 / 30);
    expect(reachedLift()).toBe(true);
  });

  it('follows the mapped Lower Ridge Run traverse before turning into the lift queue', async () => {
    const id = 'heavenly-tahoe';
    const sector = await loadResortSectorTerrain(id);
    const trailIndex = sector.compiledTrails.findIndex(trail => trail.spec.name === 'Ridge Bowl');
    const trail = sector.compiledTrails[trailIndex];
    const atJunction = sector.samplePointAtProgress(trailIndex, trail.coreEndP);
    expect(atJunction.z).toBeGreaterThan(sector.spec.lift.baseZ);
    expect(sector.reachedLiftApproach(trailIndex, trail.coreEndP, atJunction.z)).toBe(false);

    const sim = new SkierSimulation();
    sim.setSkierCount(1);
    sim.setResortWithSector(getResortProfile(id), sector);
    sim.getAllLifts().forEach(lift => lift.clearAllRidersAndQueues());
    const [rider] = sim.agents;
    Object.assign(rider, {
      ...atJunction, y: sector.getElevation(atJunction.x, atJunction.z),
      state: 'skiing', stateTimer: 0, archetype: 'carver', equipment: 'ski', groupId: 0,
      yaw: Math.atan2(atJunction.tangentX, atJunction.tangentZ), speed: 7, targetSpeed: 13,
      assignedTrailIdx: trailIndex, lastTrailSeg: undefined, inBaseApproach: false, laneBias: 0,
    });
    let visitedEnd = false;
    const end = sector.samplePointAtProgress(trailIndex, 1);
    for (let i = 0; i < 90 * 30 && rider.state !== 'queued'; i++) {
      sim.step(1 / 30);
      visitedEnd ||= Math.hypot(rider.x - end.x, rider.z - end.z) < 9;
    }
    expect(visitedEnd).toBe(true);
    expect(rider.state).toBe('queued');
    expect(rider.assignedLiftIdx).toBe(sim.lift.liftIndex);
  });

  it('moves both equipment types from their visible positions and restores the whole scene on rewind', async () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(100);
    const id = 'kirkwood-tahoe';
    sim.setResortWithSector(getResortProfile(id), await loadResortSectorTerrain(id));
    sim.seekTimeOfDay(8);
    for (let i = 0; i < 30; i++) sim.stepFixed(1 / 60);
    const start = traffic(sim);
    const startTime = sim.simTime;
    const follow = sim.selectedSkierId;

    sim.seekTimeOfDay(8.25);
    const later = traffic(sim);
    expect(sim.simTime - startTime).toBeCloseTo(900, 8);
    for (const equipment of ['ski', 'snowboard']) {
      expect(later.riders.some((r, i) => r.equipment === equipment && r.state === 'skiing'
        && Math.hypot(r.x - start.riders[i].x, r.z - start.riders[i].z) > 0.1)).toBe(true);
    }
    expect(later.lifts.length).toBeGreaterThan(1);
    later.lifts.forEach((lift, i) => {
      expect(lift.chairs[0].s).not.toEqual(start.lifts[i].chairs[0].s);
    });
    const passengers = sim.agents.filter(a => a.state === 'riding_lift');
    expect(passengers.length).toBeGreaterThan(0);
    for (const a of passengers) {
      const chair = sim.getAllLifts()[a.assignedLiftIdx ?? 0].chairs[a.assignedChairIdx];
      expect(chair.riders[a.seatSlot]).toBe(a.id);
      expect(Math.hypot(a.x - chair.x, a.z - chair.z)).toBeLessThan(2);
    }

    sim.seekTimeOfDay(8);
    expect(traffic(sim)).toEqual(start);
    sim.seekTimeOfDay(8.25);
    expect(traffic(sim)).toEqual(later);
    expect(sim.selectedSkierId).toBe(follow);
  });

  it('uses two physics seconds per wall second at 1×, with time-lapse reserved for day playback', () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(8);
    const elapsed = (playing: boolean) => {
      const before = sim.simTime;
      for (let frame = 0; frame < 30; frame++) sim.stepFixed(1 / 60, playing);
      return sim.simTime - before;
    };
    expect(elapsed(false)).toBeCloseTo(1);
    expect(elapsed(true)).toBeCloseTo(4);
    expect(sim.startPlayerRide()).toBeTruthy();
    expect(elapsed(true)).toBeCloseTo(1);
  });

  it('doubles every playback speed at 20 fps while a quarter-hour seek covers the same mountain time', () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(8);
    for (const speed of [0.5, 1, 2, 4]) {
      sim.setSimulationFactors({ simSpeed: speed });
      for (const dayPlayback of [false, true]) {
        sim.resetPhysicsAccumulator();
        let traveled = 0;
        for (let frame = 0; frame < 20; frame++) traveled += sim.stepFixed(0.05, dayPlayback).seconds;
        expect(traveled).toBeCloseTo(speed * (dayPlayback ? 8 : 2), 1);
      }
      const before = sim.simTime;
      sim.seekTimeOfDay(sim.conditions.selectedHour + 0.25);
      expect(sim.simTime - before).toBeCloseTo(900, 8);
    }
  });

  it('replays the same chairs, queues and rider poses across speeds and a pause', () => {
    let reference: ReturnType<typeof traffic> | undefined;
    for (const speed of [0.5, 1, 2, 4]) for (const day of [false, true]) {
      const sim = new SkierSimulation();
      sim.setSkierCount(12);
      sim.setSimulationFactors({simSpeed:speed});
      const frames = 480 / (speed * (day ? 4 : 1));
      for (let i = 0; i < frames; i++) {
        if (i === frames / 2) {
          sim.setTimelinePaused(true);
          const frozen = traffic(sim);
          for (let j = 0; j < 10; j++) expect(sim.stepFixed(0.1, day).seconds).toBe(0);
          expect(traffic(sim)).toEqual(frozen);
          sim.setTimelinePaused(false);
        }
        sim.stepFixed(1 / 60, day);
      }
      if (!reference) reference = traffic(sim);
      else expect(traffic(sim)).toEqual(reference);
    }
  });

  it('keeps a player on their run and uses the new population after settings change', () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(60);
    const player = sim.startPlayerRide();
    expect(player).toBeTruthy();
    const start = [player!.x, player!.z];
    sim.seekTimeOfDay(9.25);
    expect(sim.isPlayerRiding()).toBe(true);
    expect([sim.agents[player!.id].x, sim.agents[player!.id].z]).toEqual(start);
    sim.stopPlayerRide();
    sim.setSkierCount(18);
    sim.setEquipmentMode('snowboard_only');
    sim.seekTimeOfDay(8);
    sim.seekTimeOfDay(9.25);
    expect(sim.agents).toHaveLength(18);
    expect(sim.agents.every(a => a.equipment === 'snowboard')).toBe(true);
  });

  it.each(['kr-phoenix-pyeongchang', 'cypress-bc'])(
    'pre-seeds ascending chairs and keeps riders circulating without dead-end stalls on %s',
    async (id) => {
      const sim = new SkierSimulation();
      sim.setResortWithSector(getResortProfile(id), await loadResortSectorTerrain(id));
      expect(sim.agents.filter(a => a.state === 'riding_lift').length).toBeGreaterThanOrEqual(40);
      expect(sim.agents.filter(a => a.state === 'route_complete')).toHaveLength(0);

      for (const targetSec of [60, 150, 240]) {
        while (sim.simTime < targetSec) sim.step(1 / 15);
        expect(sim.agents.filter(a => a.state === 'skiing').length).toBeGreaterThanOrEqual(15);
        expect(sim.agents.filter(a => a.state === 'riding_lift').length).toBeGreaterThanOrEqual(40);
        expect(sim.agents.filter(a => a.state === 'route_complete')).toHaveLength(0);
      }
    },
    30_000,
  );

  it('simulates surrounding slopes and mid-mountain lifts on Phoenix Pyeongchang Panorama', async () => {
    const { readFileSync } = await import('node:fs');
    const { NetworkTerrain } = await import('../src/sim/resorts/resortNetwork.ts');
    const { buildNetworkSector } = await import('../src/sim/resorts/networkSector.ts');
    const { ResortSectorTerrain } = await import('../src/sim/ResortSectorTerrain.ts');

    const net = JSON.parse(readFileSync('public/resort-networks/kr-phoenix-pyeongchang.json', 'utf8'));
    const grid = JSON.parse(readFileSync('public/resort-networks/terrain/kr-phoenix-pyeongchang.json', 'utf8'));
    const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
    const panorama = net.features.find((f: { kind: string; name: string }) => f.kind === 'run' && /panorama/i.test(f.name));
    const resort = getResortProfile('kr-phoenix-pyeongchang');
    const sector = new ResortSectorTerrain(buildNetworkSector(net, terrain, panorama, resort));

    // Panorama view includes surrounding runs and mid-mountain lifts (not isolated to 1 trail)
    expect(sector.compiledTrails.length).toBeGreaterThanOrEqual(10);
    expect(sector.podLifts.length).toBeGreaterThanOrEqual(5);

    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    while (sim.simTime < 180) sim.step(1 / 15);

    // Riders actively ride multiple lifts (including mid-mountain chairs) and ski across slopes
    const liftsWithRiders = new Set(
      sim.agents.filter(a => a.state === 'riding_lift').map(a => a.assignedLiftIdx ?? 0),
    );
    expect(liftsWithRiders.size).toBeGreaterThanOrEqual(4);
    expect(sim.agents.filter(a => a.state === 'skiing').length).toBeGreaterThanOrEqual(20);
  }, 30_000);

  it.each(['cypress-bc', 'kr-alpensia', 'kr-muju-deogyusan', 'kr-vivaldi-park'])(
    'connects secondary and mid-mountain lifts with valid trail vertical drops on %s',
    async (id) => {
      const sector = await loadResortSectorTerrain(id);
      expect(sector.podLifts.length).toBeGreaterThanOrEqual(2);
      for (const lift of sector.podLifts) {
        expect(sector.liftExits[lift.index].length, `${id} ${lift.name} exits`).toBeGreaterThan(0);
        expect(sector.liftEntries[lift.index].length, `${id} ${lift.name} entries`).toBeGreaterThan(0);
      }
      for (const summary of sector.trailSummaries) {
        expect(Number.isFinite(summary.verticalDropM)).toBe(true);
        expect(summary.verticalDropM).toBeGreaterThan(0);
      }
    },
    20_000,
  );
});

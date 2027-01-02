import { describe, expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { ChairliftSystem } from '../src/sim/ChairliftSystem.ts';
import { planTiming } from '../src/sim/dayPlan.ts';
import { ResortSectorTerrain, loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { acceptedLiftRideSec, liftTiming } from '../src/sim/liftTiming.ts';

describe('Canyon Express calibration', () => {
  it('boards four passengers per chair and measures the nominal ride from boarding to unloading', async () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(10);
    const id = 'heavenly-tahoe';
    sim.setResortWithSector(getResortProfile(id), await loadResortSectorTerrain(id));
    const lift = sim.lift;
    expect(lift.seatsPerChair).toBe(4);
    expect(3600 * 4 / lift.getChairIntervalSec()).toBeCloseTo(2600, -1);
    lift.clearAllRidersAndQueues();
    lift.windSpeedScale = 0.8;
    for (const agent of sim.agents) agent.groupId = 17;
    for (const agent of sim.agents) {
      lift.enqueueAgent(agent, sim.agents, 0);
    }
    expect(lift.groupQueue.map(q => q.length)).toEqual([4, 4, 2]);
    expect(lift.typicalWaitRangeSec).toBeUndefined();
    const boarded = new Map<number, number>(), rides = new Map<number, number>();
    for (let tick = 1; tick <= 3800; tick++) {
      lift.step(0.1, sim.agents, tick / 10);
      const assigned = [...lift.groupQueue.flat(), ...lift.singlesQueue, ...lift.chairs.flatMap(c => c.riders.filter(id => id >= 0))];
      expect(new Set(assigned).size).toBe(assigned.length);
      expect(assigned.length + sim.agents.filter(a => a.state === 'unloading').length).toBe(sim.agents.length);
      for (const agent of sim.agents) {
        if (agent.state === 'riding_lift' && !boarded.has(agent.id)) boarded.set(agent.id, tick / 10);
        if (agent.state === 'unloading' && !rides.has(agent.id)) rides.set(agent.id, tick / 10 - boarded.get(agent.id)!);
      }
    }
    expect(rides.size).toBe(10);
    const range = lift.typicalWaitRangeSec!;
    expect(range[1]).toBeGreaterThan(range[0]);
    const span = Math.max(...boarded.values()) - Math.min(...boarded.values());
    expect(boarded.size).toBeLessThanOrEqual(lift.seatsPerChair * (1 + Math.round(span / (lift.getChairIntervalSec() / 0.8))));
    for (const seconds of rides.values()) expect(Math.abs(seconds - 275 / 0.8)).toBeLessThan(0.11);

    sim.setResortWithSector(getResortProfile('mammoth-ca'), await loadResortSectorTerrain('mammoth-ca'));
    expect(sim.lift.seatsPerChair).toBe(4);
    sim.lift.windSpeedScale = 1;
    expect(sim.lift.getChairIntervalSec()).toBeLessThanOrEqual(15);
    expect(liftTiming('mammoth-ca', 'Canyon Express')).toBeUndefined();
    expect(liftTiming(id, 'Canyon Express Lower Pod')).toBeUndefined();
  });
});

describe('mapped lift timing', () => {
  it('rejects only grossly implausible unsourced map durations and keeps long linked rides', () => {
    expect(acceptedLiftRideSec(43_200, 867)).toBeUndefined();
    expect(acceptedLiftRideSec(8_400, 1_249)).toBeUndefined();
    expect(liftTiming('ikon-vnv', 'Ballicas', 43_200, { cableMeters: 867, type: 'platter' }))
      .toMatchObject({ source: 'estimated', nominalRideSec: 434 });
    expect(liftTiming('ikon-vald-cou', 'Val Veny', 8_400, { cableMeters: 1_249, type: 'cable_car' }))
      .toMatchObject({ source: 'estimated', nominalRideSec: 337 });

    expect(acceptedLiftRideSec(1_320, 2_700, 'published')).toBe(1_320);
    expect(acceptedLiftRideSec(1_200, 4_120, 'published')).toBe(1_200);
    expect(liftTiming('heavenly-tahoe', 'Canyon Express', undefined, { cableMeters: 1_000, type: 'chair_lift' }))
      .toMatchObject({ source: 'recorded', nominalRideSec: 275 });
  });

  it('keeps supplied and observed durations ahead of geometry estimates', () => {
    const mapped = { type: 'chair_lift', cableMeters: 1000 };
    expect(liftTiming('heavenly-tahoe', 'Canyon Express', 250, mapped)).toMatchObject({
      nominalRideSec: 275, source: 'recorded', seats: 4, capacityPerHour: 2600,
    });
    expect(liftTiming('mammoth-ca', 'Canyon Express', 250, mapped)).toEqual({ nominalRideSec: 250, source: 'supplied' });
    expect(liftTiming('mammoth-ca', 'Canyon Express', undefined, mapped)).toMatchObject({ nominalRideSec: 250, source: 'estimated' });
    expect(liftTiming('mammoth-ca', 'Unidentified chair', 0, mapped)).toMatchObject({ nominalRideSec: 319, source: 'estimated' });
    expect(liftTiming('mammoth-ca', 'Gondola', undefined, { ...mapped, type: 'gondola' })?.nominalRideSec).toBe(237);
    expect(liftTiming('mammoth-ca', 'Carpet', undefined, { type: 'magic_carpet', cableMeters: 70 })?.nominalRideSec).toBe(100);
    expect(new ChairliftSystem().getPassengerRideSec()).toBeCloseTo(28.416, 5);
  });

  it('uses the bent boarding cable in metres and shares nominal timing with every simulated pod', async () => {
    const id = 'kr-konjiam';
    const { spec } = await loadResortSectorTerrain(id);
    const { lift, worldUnitsPerMeter: scale } = spec;
    const bend = { x: lift.baseX + 120, z: (lift.baseZ + lift.summitZ) / 2 };
    const sector = new ResortSectorTerrain({ ...spec, lift: { ...lift, via: [bend] } });
    const horizontalM = (Math.hypot(bend.x - lift.baseX, bend.z - lift.baseZ) +
      Math.hypot(lift.summitX - bend.x, lift.summitZ - bend.z)) / scale;
    const cableM = Math.hypot(horizontalM, spec.realSummitElevM - spec.realBaseElevM);
    expect(sector.podLifts[0].timing).toMatchObject({ nominalRideSec: Math.round(500 / 2.6 + (cableM - 500) / 4.2 + 8), source: 'estimated' });

    const sim = new SkierSimulation();
    sim.setSkierCount(1);
    sim.setResortWithSector(getResortProfile(id), sector);
    expect(sim.secondaryLifts.length).toBeGreaterThan(0);
    for (const [index, chair] of sim.getAllLifts().entries()) {
      chair.windSpeedScale = 1;
      expect(sector.podLifts[index].timing?.source).toBe('estimated');
      expect(chair.getPassengerRideSec()).toBeCloseTo(sector.podLifts[index].timing!.nominalRideSec, 9);
      expect(chair.getChairIntervalSec()).toBeLessThanOrEqual(15);
    }
    const plan = planTiming(sector);
    expect(plan.liftTimeSource).toBe('estimated');
    expect(sim.getAllLifts()[plan.liftIdx!].getPassengerRideSec()).toBeCloseTo(plan.liftSec, 9);

    sim.lift.clearAllRidersAndQueues();
    sim.setSimulationFactors({ liftSpeed: 1.25 });
    sim.lift.windSpeedScale = 0.8;
    const [rider] = sim.agents;
    sim.lift.enqueueAgent(rider, sim.agents, 0);
    const rideSec = sim.lift.getPassengerRideSec();
    const step = 0.25;
    let boardedAt: number | undefined;
    let unloadedAt: number | undefined;
    for (let elapsed = step; elapsed <= rideSec + sim.lift.getChairIntervalSec() + step; elapsed += step) {
      sim.lift.step(step, sim.agents, elapsed);
      if (rider.state === 'riding_lift') boardedAt ??= elapsed;
      if (rider.state === 'unloading') {
        unloadedAt = elapsed;
        break;
      }
    }
    expect(boardedAt).toBeGreaterThan(0);
    expect(boardedAt).toBeLessThanOrEqual(sim.lift.getChairIntervalSec() + step);
    expect(unloadedAt).toBeDefined();
    expect(Math.abs(unloadedAt! - boardedAt! - rideSec)).toBeLessThanOrEqual(step);
    expect(sim.lift.getQueueCounts().total).toBe(0);
  });

  it('maintains realistic alpine chair/gondola dispatch headways on international and supplied-timing lifts', async () => {
    const sim = new SkierSimulation();
    sim.setSkierCount(10);

    sim.setResortWithSector(getResortProfile('kr-phoenix-pyeongchang'), await loadResortSectorTerrain('kr-phoenix-pyeongchang'));
    sim.lift.windSpeedScale = 1;
    expect(sim.lift.getChairIntervalSec()).toBeLessThanOrEqual(8);

    sim.setResortWithSector(getResortProfile('niseko-jp'), await loadResortSectorTerrain('niseko-jp'));
    sim.lift.windSpeedScale = 1;
    expect(sim.lift.getChairIntervalSec()).toBeLessThanOrEqual(11);
  });
});

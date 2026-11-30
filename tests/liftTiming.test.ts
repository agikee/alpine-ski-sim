import { describe, expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { liftTiming } from '../src/sim/liftTiming.ts';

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
    expect(sim.lift.seatsPerChair).toBe(6);
    expect(sim.lift.chairs.length).toBe(28);
    expect(liftTiming('mammoth-ca', 'Canyon Express')).toBeUndefined();
    expect(liftTiming(id, 'Canyon Express Lower Pod')).toBeUndefined();
  });
});

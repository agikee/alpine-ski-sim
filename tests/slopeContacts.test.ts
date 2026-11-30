import { expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { ChairliftSystem } from '../src/sim/ChairliftSystem.ts';
import { resolveRiderContact, TerminalFootprint } from '../src/sim/SlopeContacts.ts';
import { getEastTrailCenterX } from '../src/sim/BowlTerrain.ts';

it('keeps a fast skier and snowboarder on their own side of a head-on contact in a simulation step', () => {
  const sim = new SkierSimulation();
  sim.setSkierCount(2);
  const [a, b] = sim.agents;
  for (const rider of [a, b]) {
    rider.state = 'fallen'; // Sliding bodies bypass AI steering and travel along their existing heading.
    rider.archetype = 'carver';
    rider.stateTimer = 2;
    rider.x = getEastTrailCenterX(-40);
    rider.z = rider === a ? -40.85 : -39.15;
    rider.y = sim.getElevationAt(rider.x, rider.z);
    rider.speed = 24;
    rider.yaw = rider === a ? 0 : Math.PI;
    rider.equipment = rider === a ? 'ski' : 'snowboard';
  }
  sim.step(0.045);
  expect(b.z - a.z).toBeGreaterThanOrEqual(0.959);
  expect(a.speed).toBeLessThan(1);
  expect(b.speed).toBeLessThan(1);
});

it('preserves sliding velocity and leaves a queued rider in place, with separate clearance for a jumping rider', () => {
  const sim = new SkierSimulation();
  const [a, b] = sim.agents;
  Object.assign(a, { archetype: 'carver', x: 0.5, z: 0.3, y: 0, vx: 20, vz: 6 });
  Object.assign(b, { archetype: 'carver', x: 0, z: 0, y: 0, vx: 0, vz: 0 });
  expect(resolveRiderContact(a, b, -2, 0.3, false, true)).toBeGreaterThan(0);
  expect(a.x).toBeLessThan(b.x);
  expect(a.vx).toBeLessThan(5);
  expect(a.vz).toBeGreaterThan(6);
  expect([b.x, b.z]).toEqual([0, 0]);
  Object.assign(a, { x: 0, z: 0, y: 3, airborne: true });
  expect(resolveRiderContact(a, b, -1, 0, false, true)).toBe(-1);
});

it('blocks the rotated terminal deck while allowing a glancing rider to continue along its face', () => {
  const sim = new SkierSimulation();
  const rider = sim.agents[0];
  const terminal = new TerminalFootprint(0, 0, 0, Math.PI / 2, 0.84);
  Object.assign(rider, { x: -4.7, z: 0.2, y: 0, airborne: false, vx: 20, vz: 4 });
  expect(terminal.resolve(rider, -5.8, 0)).toBe(true);
  expect(rider.x).toBeLessThan(-5.18);
  expect(rider.vx).toBeCloseTo(0);
  expect(rider.vz).toBeCloseTo(4);
});

it('keeps sliding riders outside the summit in normal simulation and waiting riders outside the base on a rotated lift', () => {
  const lift = new ChairliftSystem(4);
  lift.reconfigureLift({ baseX: -90, baseZ: -40, summitX: 0, summitZ: -40,
    getElevation: () => 0, getCordHeightAtT: () => 5 });
  const sim = new SkierSimulation(undefined, lift);
  sim.setSkierCount(2);
  const [sliding, waiting] = sim.agents;
  Object.assign(sliding, { x: 6.5, z: -40, yaw: -Math.PI / 2, speed: 24, state: 'fallen', stateTimer: 30 });
  lift.enqueueAgent(waiting, sim.agents, 0);
  for (let i = 0; i < 12; i++) sim.step(1 / 30);
  expect(sliding.x).toBeGreaterThanOrEqual(6.079);
  expect(sliding.speed).toBeLessThan(0.1);
  expect(waiting.state).toBe('queued');
  expect(waiting.x).toBeLessThan(lift.baseX - 6);
});

it('gives a player and an oncoming rider a wipeout on a hard impact', () => {
  const sim = new SkierSimulation();
  sim.setSkierCount(2);
  const [player, other] = sim.agents;
  sim.playerAgentId = player.id;
  for (const rider of [player, other]) {
    const direction = rider === player ? 1 : -1;
    Object.assign(rider, { archetype: 'carver', state: 'skiing', stateTimer: 0, airborne: false,
      equipment: rider === player ? 'snowboard' : 'ski', speed: 20, vx: 0, vz: 20 * direction,
      yaw: direction > 0 ? 0 : Math.PI, x: getEastTrailCenterX(-40), z: -40 - direction * 0.7 });
    rider.y = sim.getElevationAt(rider.x, rider.z);
  }
  sim.stepFixed(1 / 60);
  expect(other.z - player.z).toBeGreaterThan(0.95);
  expect([player.state, other.state]).toEqual(['fallen', 'fallen']);
});

it('leaves the same physical clearance beside a compressed transfer station', () => {
  for (const scale of [0.18, 0.25, 1]) {
    const lift = new ChairliftSystem(4);
    lift.reconfigureLift({baseX:0, baseZ:0, summitX:0, summitZ:100*scale,
      terminalScale:scale, getElevation:()=>0, getCordHeightAtT:()=>5*scale});
    const [base] = lift.terminals;
    // Front edge at 5.6 m, rider radius 0.48 m, on either side of the contact boundary.
    expect(base.contains({x:0, z:6.23*scale})).toBe(false);
    expect(base.contains({x:0, z:5.93*scale})).toBe(true);
  }
});

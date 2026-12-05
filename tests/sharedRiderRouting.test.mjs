import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { liftReachability, liftTrailAccess, remainingTrailChanges } from '../src/sim/trailRouting.ts';
import { replayResortLap } from '../scripts/lap-timing/resort.mjs';
import { checkDeclaredGeometry, returnGeometry } from '../scripts/resort-import/return-geometry.mjs';
import { validateGrid } from '../scripts/resort-import/validate-grid.mjs';

const read = path => JSON.parse(readFileSync('public/resort-networks/' + path + '.json'));
const mapped = id => {
  const net = read(id);
  return { net, terrain: validateGrid(read('terrain/' + id), net).terrain };
};

it('retains downhill connections through several junctions and respects open lifts and passed exits', () => {
  const junction = (a, start, b, end) => ({ branches: [{ trailIdx: a, progress01: start }, { trailIdx: b, progress01: end }],
    exits: [{ fromTrailIdx: a, trailIdx: b, progress01: end }] });
  const graph = [junction(0, 0.4, 1, 0.2), junction(1, 0.6, 2, 0.5), junction(2, 0.9, 0, 0.5)];
  const entries = [[{ trailIdx: 2, progress01: 0.8 }], [{ trailIdx: 1, progress01: 0.9 }]];
  const routes = liftReachability(3, graph, entries, 1);
  expect(remainingTrailChanges(routes, 0, 0.1)).toBe(2);
  expect(remainingTrailChanges(routes, 0, 0.5)).toBe(Infinity);
  expect(remainingTrailChanges(routes, 2, 0.9)).toBe(Infinity);
  expect(remainingTrailChanges(liftReachability(3, graph, entries, 2), 0, 0.1)).toBe(1);
  expect(remainingTrailChanges(liftReachability(3, graph, entries, 0), 0, 0)).toBe(Infinity);
});

it('allows a bounded approach to a mapped station pin when its drawn queue is on the far side', () => {
  const lift = { index: 1, baseX: 0, baseZ: 0, summitX: 0, summitZ: 200 };
  const access = (end, elevation) => {
    const points = [{ x: 0, z: 200 }, { x: 0, z: end }];
    const trail = { spec: { points }, cumDist: [0, 200 - end], totalLen: 200 - end };
    return liftTrailAccess([trail], lift, 1, elevation, false, 1, true);
  };
  expect(access(49, () => 0)).toMatchObject([{ trailIdx: 0, progress01: 1, distanceM: 49 }]);
  expect(access(51, () => 0)).toEqual([]);
  expect(access(49, (_, z) => z / 2)).toEqual([]);
});

it.each([['furano-jp', 'Furano Zone'], ['niseko-jp', 'Grand Hirafu'], ['niseko-jp', 'Niseko Village']])(
  'rejoins the queue via mapped choices at %s • %s', (id, name) => {
    const { net, terrain } = mapped(id);
    const areas = net.areas.map(a => a.name === name ? { ...a, returnToLift: undefined } : a);
    const area = areas.find(a => a.name === name);
    const result = replayResortLap({ ...net, areas }, terrain, area, getResortProfile(id), false, { counts: [8], diagnostics: true });
    expect(result.passed).toBe(true);
    const group = result.cohorts[0];
    expect(group).toMatchObject({ returned: 8, remoteEnqueues: 0, skippedApproaches: 0, stalledRiders: 0 });
    expect(group.traces.some(t => t.events.some(e => e.type === 'junction'))).toBe(true);
    for (const t of group.traces) expect(t.events.at(-1)).toMatchObject({ type: 'queue', value: 0 });
  }, 30_000);

it('keeps undeclared maps untested and rejects disconnected or unreachable declared returns', () => {
  const { net, terrain } = mapped('zao-onsen-jp');
  expect(returnGeometry({ ...net, areas: [] }, terrain)).toEqual({ status: 'untested', areas: [] });
  const descents = net.areas.filter(area => !area.returnToLift);
  expect(returnGeometry({ ...net, areas: descents }, terrain).status).toBe('untested');
  const area = net.areas.find(a => a.name === 'Juhyo Summit');
  const audit = a => returnGeometry({ ...net, areas: [{ ...a, returnToLift: true }] }, terrain);
  const bad = audit(area);
  expect(bad.status).toBe('invalid');
  expect(bad.areas[0].issues).toContain('unreachable-base');
  expect(() => checkDeclaredGeometry(net.resortId, bad)).toThrow(/Juhyo Summit.*unreachable-base/);
  const descent = { id: 'bad', name: 'Broken', sections: [{ runId: area.runId }, { runId: net.areas[0].runId }] };
  expect(audit({ ...area, descent }).areas[0].issues).toContain('Transfer sections are disconnected.');
});

it('follows the Koguma merge and physically rejoins its chair when time is advanced in four-second steps', async () => {
  const { SkierSimulation } = await import('../src/sim/SkierSimulation.ts');
  const { ResortSectorTerrain } = await import('../src/sim/ResortSectorTerrain.ts');
  const { buildNetworkSector } = await import('../src/sim/resorts/networkSector.ts');
  const { net, terrain } = mapped('niseko-jp');
  const area = net.areas.find(a => a.name === 'Niseko Village');
  const resort = getResortProfile(net.resortId);
  const sector = new ResortSectorTerrain(buildNetworkSector(net, terrain, net.features.find(f => f.id === area.liftId), resort));
  const sim = new SkierSimulation();
  sim.setSkierCount(1);
  sim.setResortWithSector(resort, sector);
  sim.lift.clearAllRidersAndQueues();
  const a = sim.agents[0];
  const trail = sector.compiledTrails.findIndex(t => t.spec.name === 'Koguma');
  const point = sector.samplePointAtProgress(trail, 0.32);
  Object.assign(a, { x: point.x, z: point.z, y: sector.getElevation(point.x, point.z), state: 'skiing',
    assignedTrailIdx: trail, assignedLiftIdx: undefined, pendingTrailEntry: undefined, stateTimer: 0, targetSpeed: 14 });
  let merged = false, approached = false;
  for (let step = 0; step < 100 && a.state !== 'queued' && a.state !== 'riding_lift'; step++) {
    sim.stepSeekTraffic(4);
    merged ||= a.assignedTrailIdx === 0;
    approached ||= a.inBaseApproach && a.approachLiftIdx === 0;
  }
  expect({ merged, approached, lift: a.assignedLiftIdx }).toEqual({ merged: true, approached: true, lift: 0 });
  expect(['queued', 'riding_lift']).toContain(a.state);
});

it('lets a group clear the same Lunkerville entry without a stall or station collision', () => {
  const {net, terrain} = mapped('ikon-asn-sm');
  const area = net.areas.find(a => a.name === 'Alpine Springs · Lunkerville');
  const lap = replayResortLap(net, terrain, area, getResortProfile(net.resortId), true, {counts:[8], diagnostics:true});
  expect(lap.passed).toBe(true);
  expect(lap.cohorts[0]).toMatchObject({returned:8, passedTrailCheckpoints:8, stalledRiders:0,
    stationPenetrations:0, sustainedOverlaps:0, remoteEnqueues:0});
}, 30_000);

it.each([
  ['niseko-jp', 'Hanazono'],
  ['niseko-jp', 'Annupuri'],
  ['zao-onsen-jp', 'Utopia'],
  ['zao-onsen-jp', 'Yokokura & Omori'],
])('completes 1-, 8-, and 16-rider declared returns on %s • %s', (id, name) => {
  const { net, terrain } = mapped(id);
  const area = net.areas.find(a => a.name === name);
  expect(area?.returnToLift).toBe(true);
  expect(area?.descent?.sections?.length).toBeGreaterThanOrEqual(2);
  const lap = replayResortLap(net, terrain, area, getResortProfile(id), true, { counts: [1, 8, 16], diagnostics: true });
  expect(lap.passed).toBe(true);
  for (const [idx, count] of [1, 8, 16].entries()) {
    expect(lap.cohorts[idx]).toMatchObject({
      attempted: count,
      returned: count,
      passedTrailCheckpoints: count,
      stalledRiders: 0,
      remoteEnqueues: 0,
      skippedApproaches: 0,
    });
  }
}, 30_000);

it('keeps genuine map-gap areas exploratory across Zao Onsen and Higashitateyama', () => {
  const zao = mapped('zao-onsen-jp').net;
  for (const name of ['Uwanodai', 'Paradise', 'Juhyo Summit']) {
    expect(zao.areas.find(a => a.name === name)?.returnToLift).toBeUndefined();
  }
  const hsy = mapped('ikon-shig-hsy').net;
  const olympic = hsy.areas.find(a => a.name.includes('Higashitateyama Olympic Course'));
  expect(olympic?.returnToLift).toBeUndefined();
});

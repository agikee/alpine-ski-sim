import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NetworkTerrain, type ResortNetwork } from '../src/sim/resorts/resortNetwork.ts';
import { buildNetworkSector, canModel } from '../src/sim/resorts/networkSector.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function loadNetworkAndTerrain(resortId: string): { net: ResortNetwork; terrain: NetworkTerrain } {
  const net = JSON.parse(readFileSync(`public/resort-networks/${resortId}.json`, 'utf8')) as ResortNetwork;
  const grid = JSON.parse(readFileSync(`public/resort-networks/terrain/${resortId}.json`, 'utf8'));
  const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  return { net, terrain };
}

function earliestReachOnTrail0(sector: ResortSectorTerrain): number {
  let bestOverall = Infinity;
  for (const exits of sector.liftExits) {
    const best = new Float64Array(sector.compiledTrails.length).fill(Infinity);
    const queue: number[] = [];
    for (const e of exits) {
      if (e.progress01 < best[e.trailIdx]) {
        best[e.trailIdx] = e.progress01;
        queue.push(e.trailIdx);
      }
    }
    while (queue.length > 0) {
      const t = queue.shift()!;
      const p = best[t];
      for (const j of sector.junctions) {
        const br = j.branches.find(b => b.trailIdx === t);
        if (!br || br.progress01 < p - 1e-6) continue;
        for (const ex of j.exits) {
          if (ex.fromTrailIdx === t && ex.progress01 < best[ex.trailIdx] - 1e-6) {
            best[ex.trailIdx] = ex.progress01;
            queue.push(ex.trailIdx);
          }
        }
      }
    }
    if (best[0] < bestOverall) bestOverall = best[0];
  }
  return bestOverall;
}

describe('reachability-aware serving lift and upstream feeder selection', () => {
  it.each([
    ['epic-folgarida-marilleva-it', 'Mastellina', 'Mastellina'],
    ['epic-brandywine-oh', 'Regulator Johnston', 'Lift 5'],
    ['epic-disentis-gr', 'Gendusas', 'Caischavedra-Gendusas'],
  ] as const)(
    'picks the summit-serving lift %s -> %s (%s) instead of a closer-base unreachable lift',
    (resortId, runName, expectedLift) => {
      const { net, terrain } = loadNetworkAndTerrain(resortId);
      const run = net.features.find(f => f.kind === 'run' && canModel(f) && f.name === runName);
      expect(run).toBeDefined();
      const spec = buildNetworkSector(net, terrain, run!, { baseElevationM: 1000, summitElevationM: 2000 });
      const sector = new ResortSectorTerrain(spec);

      expect(spec.lift.name).toBe(expectedLift);
      expect(spec.trails[0].id).toBe(run!.id);
      expect(earliestReachOnTrail0(sector)).toBeLessThanOrEqual(0.25);
    },
  );

  it('connects every Grand Tsaï section at Bruson to a lift reaching its first quarter', () => {
    const { net, terrain } = loadNetworkAndTerrain('epic-bruson-ch');
    const runs = net.features.filter(f => f.kind === 'run' && canModel(f) && f.name === 'Grand Tsaï');
    expect(runs.length).toBeGreaterThanOrEqual(2);
    for (const run of runs) {
      const spec = buildNetworkSector(net, terrain, run, { baseElevationM: 1000, summitElevationM: 2000 });
      const sector = new ResortSectorTerrain(spec);
      expect(spec.trails[0].id).toBe(run.id);
      expect(earliestReachOnTrail0(sector)).toBeLessThanOrEqual(0.25);
    }
  });

  it('includes the upstream feeder chain for mid-mountain runs like Cypress Bowen Face', () => {
    const { net, terrain } = loadNetworkAndTerrain('cypress-bc');
    const run = net.features.find(f => f.kind === 'run' && canModel(f) && f.name === 'Bowen Face');
    expect(run).toBeDefined();
    const spec = buildNetworkSector(net, terrain, run!, getResortProfile('cypress-bc'));
    const sector = new ResortSectorTerrain(spec);

    expect(spec.lift.name).toBe('Lions Express Quad');
    expect(spec.trails[0].id).toBe(run!.id);
    expect(spec.trails.some(t => t.name === 'Upper Bowen')).toBe(true);
    expect(earliestReachOnTrail0(sector)).toBeLessThanOrEqual(0.25);
  });

  it('connects Phoenix Pyeongchang Mogul via Falcon Lift + Dove feeder and sustains live crowd circulation', () => {
    const { net, terrain } = loadNetworkAndTerrain('kr-phoenix-pyeongchang');
    const resort = getResortProfile('kr-phoenix-pyeongchang');
    const mogul = net.features.find(f => f.kind === 'run' && canModel(f) && f.name.includes('Mogul'));
    expect(mogul).toBeDefined();
    const spec = buildNetworkSector(net, terrain, mogul!, resort);
    const sector = new ResortSectorTerrain(spec);

    expect(spec.lift.name).toBe('팔콘리프트');
    expect(spec.trails[0].id).toBe(mogul!.id);
    expect(spec.trails.some(t => t.name === '도브')).toBe(true);
    expect(earliestReachOnTrail0(sector)).toBeLessThanOrEqual(0.25);

    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    sim.setSkierCount(120);
    while (sim.simTime < 180) sim.step(1 / 15);

    const active = sim.agents.filter(a => a.state === 'skiing' || a.state === 'riding_lift').length;
    const stalled = sim.agents.filter(a => a.state === 'route_complete').length;
    expect(active).toBeGreaterThanOrEqual(40);
    expect(stalled).toBeLessThanOrEqual(12);
  }, 30_000);

  it('serves all ordinary runs on Phoenix Pyeongchang and nearly all on Mona Yongpyong without overriding surveyed serving lifts', () => {
    for (const [id, minServedRatio, minReturnRatio] of [
      ['kr-phoenix-pyeongchang', 1.0, 0.75],
      ['ikon-mnyp', 0.92, 0.85],
    ] as const) {
      const { net, terrain } = loadNetworkAndTerrain(id);
      const resort = getResortProfile(id);
      const reviewed = new Set([
        ...(net.courses ?? []).map(c => c.runId),
        ...(net.areas ?? []).map(a => a.runId),
      ]);
      const ordinary = net.features.filter(f => f.kind === 'run' && canModel(f) && !reviewed.has(f.id));
      let served = 0;
      let returning = 0;
      for (const run of ordinary) {
        const spec = buildNetworkSector(net, terrain, run, resort);
        const sector = new ResortSectorTerrain(spec);
        if (earliestReachOnTrail0(sector) <= 0.25) served++;
        const openMask = (1 << sector.podLifts.length) - 1;
        const latest = sector.routesToOpenLifts(openMask).at(-1);
        if (latest && latest[0] > 0.08) returning++;
      }
      expect(served / ordinary.length, `${id} served`).toBeGreaterThanOrEqual(minServedRatio);
      expect(returning / ordinary.length, `${id} returning`).toBeGreaterThanOrEqual(minReturnRatio);
    }

    // Operator-surveyed servingLiftIds remain honored on Yongpyong Gold Valley.
    const { net, terrain } = loadNetworkAndTerrain('ikon-mnyp');
    const goldParts = net.features.filter(f => f.kind === 'run' && canModel(f) && f.name.includes('Gold Valley'));
    expect(goldParts).toHaveLength(2);
    for (const part of goldParts) {
      expect(buildNetworkSector(net, terrain, part, getResortProfile('ikon-mnyp')).lift.name).toBe('골드, Gold');
    }
  }, 30_000);
});

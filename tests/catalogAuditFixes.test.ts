import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadResortSectorTerrain, ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { NetworkTerrain, type ResortNetwork } from '../src/sim/resorts/resortNetwork.ts';
import { buildNetworkSector } from '../src/sim/resorts/networkSector.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
// @ts-expect-error untyped Node lap-timing harness module
import { replayResortLap } from '../scripts/lap-timing/resort.mjs';

function loadNetworkAndDem(id: string): { network: ResortNetwork; dem: NetworkTerrain } {
  const network = JSON.parse(readFileSync(`public/resort-networks/${id}.json`, 'utf8')) as ResortNetwork;
  const grid = JSON.parse(readFileSync(`public/resort-networks/terrain/${id}.json`, 'utf8'));
  const dem = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  return { network, dem };
}

describe('catalog-wide simulation and map-sync regression suite', () => {
  it.each([
    ['epic-kicking-horse-bc', 'Golden Eagle Express', 'switchback lookahead'],
    ['ikon-isch-g', '19 → 10', 'compressed-scale base-station clearance'],
  ])('completes the solo return lap at %s (%s — %s)', (id, areaMatch) => {
    const { network, dem } = loadNetworkAndDem(id);
    const resort = getResortProfile(id);
    const area = network.areas?.find(a => a.name.includes(areaMatch))!;
    expect(area).toBeDefined();

    const result = replayResortLap(network, dem, area, resort, false, { counts: [1] });
    expect(result.passed).toBe(true);
    expect(result.cohorts[0].returned).toBe(1);
    expect(result.cohorts[0].passedTrailCheckpoints).toBe(1);
    expect(result.cohorts[0].remoteEnqueues).toBe(0);
    expect(result.cohorts[0].skippedApproaches).toBe(0);
  }, 30_000);

  it.each([
    ['epic-crotched-nh', undefined],
    ['ikon-devils-head-resort', undefined],
    ['epic-courchevel-fr', undefined],
    ['ikon-sno', 'Flying Eagle'],
    ['epic-afton-alps-mn', "Barbi's Challenge"],
  ])('keeps %s (%s) free of reachable route_complete seek stalls across the day', async (id, areaName) => {
    const resort = getResortProfile(id);
    let sector: ResortSectorTerrain;
    if (!areaName) {
      sector = await loadResortSectorTerrain(id);
    } else {
      const { network, dem } = loadNetworkAndDem(id);
      const area = network.areas?.find(a => a.name.includes(areaName))!;
      const lift = network.features.find(f => f.id === area.liftId)!;
      sector = new ResortSectorTerrain(buildNetworkSector(network, dem, lift, resort));
    }

    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    sim.setScenario('bluebird_corn');
    for (const hour of [9, 10, 12, 14]) {
      sim.seekTimeOfDay(hour, false, true);
      expect(
        sim.agents.filter(a => a.state === 'route_complete').length,
        `${id} (${areaName ?? 'default'}) at hour ${hour}`,
      ).toBe(0);
    }
  }, 30_000);

  it.each([
    ['epic-saint-martin-de-belleville-fr', 'summit-terminal junction bypass'],
    ['kr-konjiam', 'adjacent summit-terminal trail-entry bypass'],
  ])('bypasses summit terminals cleanly on %s (%s) with zero stuck skiers', async (id) => {
    const resort = getResortProfile(id);
    const sector = await loadResortSectorTerrain(id);
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    sim.setScenario('bluebird_corn');
    sim.seekTimeOfDay(10, false, true);

    const scale = sector.spec.worldUnitsPerMeter;
    const anchors = new Map<number, { t: number; x: number; z: number }>();
    let stuckWindows = 0;

    for (let step = 1; step <= 15 * 60; step++) {
      sim.step(1 / 15);
      if (step % (15 * 5) !== 0) continue;
      const t = step / 15;
      for (const a of sim.agents) {
        if (a.state !== 'skiing' && a.state !== 'unloading') {
          anchors.delete(a.id);
          continue;
        }
        const prev = anchors.get(a.id);
        if (!prev) {
          anchors.set(a.id, { t, x: a.x, z: a.z });
        } else if (t - prev.t >= 14.9) {
          if (Math.hypot(a.x - prev.x, a.z - prev.z) / scale < 1.0) stuckWindows++;
          prev.t = t;
          prev.x = a.x;
          prev.z = a.z;
        }
      }
    }

    expect(stuckWindows).toBe(0);
  }, 20_000);

  it('emits exact lift sourceId for duplicate-named lifts and dynamic sectors', async () => {
    for (const id of ['ikon-vald-cer', 'epic-andermatt-sedrun-ur', 'kr-konjiam']) {
      const { network } = loadNetworkAndDem(id);
      const sector = await loadResortSectorTerrain(id);
      const defaultArea = network.areas?.find(a => a.name === network.defaultArea) ?? network.areas?.[0];
      expect(sector.spec.lift.sourceId, `${id} default lift sourceId`).toBe(defaultArea?.liftId);
    }

    // Dynamic sector selection emits sourceId on both primary and secondary lifts
    const { network, dem } = loadNetworkAndDem('epic-kicking-horse-bc');
    const resort = getResortProfile('epic-kicking-horse-bc');
    const area = network.areas?.find(a => a.name.includes('Golden Eagle Express'))!;
    const lift = network.features.find(f => f.id === area.liftId)!;
    const dynamicSpec = buildNetworkSector(network, dem, lift, resort);
    expect(dynamicSpec.lift.sourceId).toBe(lift.id);
    for (const sec of dynamicSpec.secondaryLifts ?? []) {
      expect(sec.sourceId).toBeTruthy();
    }
  });

  it('scales carrier counts on supplied-duration and secondary lifts so headway stays below 30s', async () => {
    for (const id of ['epic-attitash-nh', 'epic-afton-alps-mn', 'epic-alpe-cimbra-it']) {
      const resort = getResortProfile(id);
      const sector = await loadResortSectorTerrain(id);
      const sim = new SkierSimulation();
      sim.setSkierCount(10);
      sim.setResortWithSector(resort, sector);
      for (const lift of sim.getAllLifts()) {
        lift.windSpeedScale = 1;
        const capSec = lift.liftIndex > 0 ? 18 : 28;
        expect(
          lift.getChairIntervalSec(),
          `${id} lift ${lift.liftName} (${lift.chairs.length} carriers, loop=${lift.getLoopSec().toFixed(1)}s)`,
        ).toBeLessThanOrEqual(capSec);
      }
    }
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { ResortSectorTerrain, loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { NetworkTerrain } from '../src/sim/resorts/resortNetwork.ts';
import { buildNetworkSector } from '../src/sim/resorts/networkSector.ts';

describe('signature starter slope selection and slope summary metadata', () => {
  it.each(['kirkwood-tahoe', 'heavenly-tahoe', 'cypress-bc'])(
    'selects a valid signature starter slope with positive vertical drop on %s',
    async (resortId) => {
      const resort = getResortProfile(resortId);
      const sector = await loadResortSectorTerrain(resortId);
      const sim = new SkierSimulation();
      sim.setResortWithSector(resort, sector);

      const starterIdx = sim.getStarterTrailIndex();
      expect(starterIdx).toBeGreaterThanOrEqual(0);
      expect(starterIdx).toBeLessThan(sector.trailSummaries.length);

      for (const summary of sector.trailSummaries) {
        expect(Number.isFinite(summary.verticalDropM)).toBe(true);
        expect(summary.verticalDropM).toBeGreaterThanOrEqual(10);
        expect(summary.lengthM).toBeGreaterThan(0);
      }

      if (sector.spec.courseRide || sector.spec.returnToLift) {
        expect(starterIdx).toBe(0);
      } else {
        // Must pick the highest-scoring run (groomed > approachable > longest).
        const expectedBest = sector.trailSummaries.reduce((best, trail) => {
          const score = (t: typeof trail) =>
            (sim.conditions.isTrailGroomed(t.trailIdx) ? 2000 : 0) +
            (t.difficulty === 'easy' || t.difficulty === 'intermediate' ? 1000 : 0) +
            t.lengthM;
          return score(trail) > score(best) ? trail : best;
        }, sector.trailSummaries[0]);
        expect(starterIdx).toBe(expectedBest.trailIdx);
      }
    },
    20_000,
  );

  it('prefers another groomed approachable run when the starter run is switched to natural', async () => {
    const resort = getResortProfile('kirkwood-tahoe');
    const sector = await loadResortSectorTerrain('kirkwood-tahoe');
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    sim.setTimeOfDay(8, false);

    const initialIdx = sim.getStarterTrailIndex();
    expect(sim.conditions.isTrailGroomed(initialIdx)).toBe(true);

    const otherGroomedApproachable = sector.trailSummaries.filter(
      (t) =>
        t.trailIdx !== initialIdx &&
        (t.difficulty === 'easy' || t.difficulty === 'intermediate') &&
        sim.conditions.isTrailGroomed(t.trailIdx),
    );
    expect(otherGroomedApproachable.length).toBeGreaterThan(0);

    sim.toggleTrailGroomed(initialIdx);
    expect(sim.conditions.isTrailGroomed(initialIdx)).toBe(false);

    const nextIdx = sim.getStarterTrailIndex();
    expect(nextIdx).not.toBe(initialIdx);
    expect(sim.conditions.isTrailGroomed(nextIdx)).toBe(true);
  }, 20_000);

  it('always picks trail 0 on mapped course-ride sectors', () => {
    const net = JSON.parse(readFileSync('public/resort-networks/kr-phoenix-pyeongchang.json', 'utf8'));
    const grid = JSON.parse(readFileSync('public/resort-networks/terrain/kr-phoenix-pyeongchang.json', 'utf8'));
    const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
    const panorama = net.features.find((f: { kind: string; name: string }) => f.kind === 'run' && /panorama/i.test(f.name));
    const resort = getResortProfile('kr-phoenix-pyeongchang');
    const sector = new ResortSectorTerrain(buildNetworkSector(net, terrain, panorama, resort));
    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);

    expect(sector.spec.courseRide).toBeTruthy();
    expect(sector.trailSummaries.length).toBeGreaterThan(1);
    expect(sim.getStarterTrailIndex()).toBe(0);
  });
});

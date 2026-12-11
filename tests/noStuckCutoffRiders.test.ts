import { describe, expect, it } from 'vitest';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

describe('No stuck cutoff-trail riders across resorts', () => {
  it('circulates riders continuously on Palisades Tahoe instead of piling up at GS Bowl cutoff', async () => {
    const resort = getResortProfile('palisades-tahoe');
    const sector = await loadResortSectorTerrain('palisades-tahoe');
    const sim = new SkierSimulation({ resort, sector });

    sim.seekTimeOfDay(11.0, false, false);
    expect(sim.agents.filter(a => a.state === 'route_complete')).toHaveLength(0);

    // Step 45 seconds of live 30 Hz simulation and verify riders stay moving and reach Easy Street
    const prev = sim.agents.map(a => ({ x: a.x, z: a.z, state: a.state }));
    for (let i = 0; i < 30 * 45; i++) sim.step(1 / 30);

    expect(sim.agents.filter(a => a.state === 'route_complete')).toHaveLength(0);
    const activeSkiersOnEasyStreet = sim.agents.filter(
      a => a.state === 'skiing' && a.assignedTrailIdx === 0,
    ).length;
    expect(activeSkiersOnEasyStreet).toBeGreaterThan(0);

    // Ensure no large motionless pile forms anywhere outside lift queues/rides
    const buckets = new Map<string, number>();
    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i];
      if (a.state === 'riding_lift' || a.state === 'queued') continue;
      if (Math.hypot(a.x - prev[i].x, a.z - prev[i].z) < 2.0) {
        const key = `${Math.round(a.x / 12) * 12},${Math.round(a.z / 12) * 12}`;
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
    }
    const maxFrozenPile = Math.max(0, ...buckets.values());
    expect(maxFrozenPile).toBeLessThanOrEqual(4);
  });

  it('prevents route_complete crowd freezes across all 55 curated resorts and unreturned mapped sectors', async () => {
    const unreturnedSample = ['ikon-shig-hsy', 'kr-o2', 'kr-welli-hilli-park'];
    const ids = [...RESORT_LIST.map(r => r.id), ...unreturnedSample];
    for (const id of ids) {
      const resort = getResortProfile(id);
      const sector = await loadResortSectorTerrain(id);
      const sim = new SkierSimulation({ resort, sector });
      sim.seekTimeOfDay(11.0, false, false);
      expect(
        sim.agents.filter(a => a.state === 'route_complete').length,
        `${id} had riders frozen in route_complete after seekTimeOfDay(11)`,
      ).toBe(0);
    }
  }, 60_000);
});

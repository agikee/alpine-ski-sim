import { describe, it, expect } from 'vitest';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

describe('Serpentine lift corral maze keeps queued skiers inside terrain bounds', () => {
  it('never pushes queued skiers outside worldBounds on heavy-queue resorts', async () => {
    const resorts = ['epic-vail-co', 'ikon-crm', 'ikon-trb', 'epic-wildcat-nh', 'furano-jp'];
    const violations = [];

    for (const id of resorts) {
      const spec = await loadBakedSectorSpec(id);
      const sector = new ResortSectorTerrain(spec);
      const sim = new SkierSimulation();
      sim.setResortWithSector(getResortProfile(id), sector);
      for (let step = 0; step < 260; step++) {
        sim.step(1 / 20);
      }
      const wb = sector.worldBounds;
      for (const a of sim.agents) {
        if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)) {
          violations.push(`${id} agent ${a.id} NaN`);
          continue;
        }
        if (a.x < wb.minX - 10 || a.x > wb.maxX + 10 || a.z < wb.minZ - 10 || a.z > wb.maxZ + 10) {
          violations.push(
            `${id} agent ${a.id} (${a.state}) OOB (${Math.round(a.x)}, ${Math.round(a.z)}) outside [${Math.round(wb.minX)}..${Math.round(wb.maxX)}, ${Math.round(wb.minZ)}..${Math.round(wb.maxZ)}]`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  }, 60_000);
});

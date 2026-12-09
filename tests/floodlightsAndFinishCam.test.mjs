import { describe, it, expect } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import {
  computeSectorFloodlightPlacements,
  computeRidgeAnchorBounds,
  NIGHT_FLOODLIGHT_INTENSITY,
} from '../src/render/AlpineAtmosphere.ts';

describe('Night floodlights and spindrift ridge bounds across all resorts', () => {
  it('places every night floodlight pole strictly off-piste and anchors spindrift above lift base elevation', async () => {
    expect(NIGHT_FLOODLIGHT_INTENSITY).toBeGreaterThanOrEqual(1800);

    const poleViolations = [];
    const ridgeViolations = [];

    for (const resort of RESORT_LIST) {
      const spec = await loadBakedSectorSpec(resort.id);
      if (!spec) continue;
      const sector = new ResortSectorTerrain(spec);

      const placements = computeSectorFloodlightPlacements(sector);
      if (placements.length < 3) {
        poleViolations.push(`${resort.id}: only ${placements.length} floodlight poles placed`);
      }
      for (let i = 0; i < placements.length; i++) {
        const p = placements[i];
        const info = sector.getTrailInfo(p.x, p.z);
        const dist = info.outsidePisteDist ?? 0;
        if (dist < 1.0) {
          poleViolations.push(`${resort.id} pole[${i}] inside piste (outsidePisteDist=${dist.toFixed(2)})`);
        }
      }

      const ridge = computeRidgeAnchorBounds(sector);
      const liftBaseY = sector.getElevation(spec.lift.baseX, spec.lift.baseZ);
      const liftSummitY = sector.getElevation(spec.lift.summitX, spec.lift.summitZ);
      const lowY = Math.min(liftBaseY, liftSummitY);
      if (ridge.minY < lowY - 0.5 || ridge.maxY < ridge.minY) {
        ridgeViolations.push(
          `${resort.id}: ridge [${ridge.minY.toFixed(1)}, ${ridge.maxY.toFixed(1)}] below lift lowY=${lowY.toFixed(1)}`,
        );
      }
    }

    expect(poleViolations).toEqual([]);
    expect(ridgeViolations).toEqual([]);
  }, 60_000);
});

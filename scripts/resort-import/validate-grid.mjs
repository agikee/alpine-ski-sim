import { NetworkTerrain } from '../../src/sim/resorts/resortNetwork.ts';
import { check } from './manifest.mjs';

export function validateGrid(grid, network) {
  const { origin, cols, rows, step, margin, elevations } = grid;
  check(origin?.length === 2 && origin.every((value, i) => value === network.origin[i]), 'Terrain grid origin does not match the atlas');
  check(Number.isInteger(cols) && Number.isInteger(rows) && Number.isFinite(step) && step > 0 &&
    Number.isFinite(margin) && margin >= 768 && cols * rows <= 10_000_000 &&
    (cols - 1) * step >= network.size[0] + margin + 768 &&
    (rows - 1) * step >= network.size[1] + margin + 768, 'Terrain grid does not cover the atlas and its 768 m apron');
  check(typeof elevations === 'string', 'Missing terrain elevations');
  const terrain = new NetworkTerrain(cols, rows, step, margin, elevations);
  return { terrain, grid: { origin, cols, rows, step, margin, elevations } };
}

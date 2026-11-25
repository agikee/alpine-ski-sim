import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';

/** Draw successive cross-sections of the loaded elevation grid, from the back edge to the front. */
export function terrainRelief(sector: ResortSectorTerrain): string {
  const { minX, maxX, minZ, maxZ } = sector.worldBounds;
  const { minY, maxY } = sector.spec;
  const strips: string[] = [];
  for (let row = 0; row <= 30; row++) {
    const depth = row / 30;
    const z = minZ + depth * (maxZ - minZ);
    const left = 7 + (1 - depth) * 64;
    const floor = 79 + depth * 39;
    const ridge: string[] = [];
    for (let col = 0; col <= 44; col++) {
      const across = col / 44;
      const height = (sector.getElevation(minX + across * (maxX - minX), z) - minY) / Math.max(1, maxY - minY);
      ridge.push(`${(left + across * 172).toFixed(1)},${(floor - across * 16 - height * 62).toFixed(1)}`);
    }
    const line = ridge.join(' ');
    strips.push(`<polygon points="${line} ${left + 172},${floor - 16} ${left},${floor}" />
      <polyline points="${line}" />`);
  }
  return strips.join('');
}

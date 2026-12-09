import { describe, it, expect } from 'vitest';
import { computeAlpineReliefColor } from '../src/render/MappedMountain.ts';
import { buildSnowBirchAsset } from '../src/render/ProceduralDioramaAssets.ts';

describe('Winter-alpine mapped mountain relief & silver birch geometry', () => {
  it('grades mapped terrain relief from alpine pine valleys to snow-capped peaks with rocky cliffs', () => {
    const base = computeAlpineReliefColor(0.0, 0.96);
    const mid = computeAlpineReliefColor(0.55, 0.95);
    const summit = computeAlpineReliefColor(1.0, 0.96);
    const cliff = computeAlpineReliefColor(0.95, 0.45);

    // Monotonic winter snow brightening from base -> mid -> summit
    expect(summit[0]).toBeGreaterThan(mid[0]);
    expect(mid[0]).toBeGreaterThan(base[0]);
    expect(summit[0]).toBeGreaterThan(0.9);
    expect(summit[2]).toBeGreaterThan(0.95);
    // Lower valley stays cool winter pine-slate rather than bright white
    expect(base[0]).toBeLessThan(0.55);
    // Steep alpine cliff faces expose darker granite slate
    expect(cliff[0]).toBeLessThan(summit[0] - 0.15);
  });

  it('builds a grounded, multi-layered snow birch asset without NaN vertices', () => {
    const birch = buildSnowBirchAsset();
    const pos = birch.geometry.getAttribute('position');
    const col = birch.geometry.getAttribute('color');
    expect(pos.count).toBeGreaterThan(200);
    expect(col.count).toBe(pos.count);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      expect(Number.isFinite(y)).toBe(true);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    expect(minY).toBeLessThanOrEqual(0.05);
    expect(maxY).toBeGreaterThan(5.4);
    birch.geometry.dispose();
    birch.material.dispose();
  });
});

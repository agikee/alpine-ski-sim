import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { buildReliefPlinthGeometry, computeAlpineReliefColor } from '../src/render/MappedMountain.ts';
import {
  buildLowPolyPineAsset,
  buildSnowBirchAsset,
  buildSubalpineFirAsset,
} from '../src/render/ProceduralDioramaAssets.ts';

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
    expect(minY).toBeLessThan(0);
    expect(maxY).toBeGreaterThan(5.4);
    birch.geometry.dispose();
    birch.material.dispose();

    for (const builder of [buildLowPolyPineAsset, buildSubalpineFirAsset]) {
      const tree = builder();
      const tPos = tree.geometry.getAttribute('position');
      let tMinY = Infinity;
      let tMaxY = -Infinity;
      for (let i = 0; i < tPos.count; i++) {
        const y = tPos.getY(i);
        expect(Number.isFinite(y)).toBe(true);
        if (y < tMinY) tMinY = y;
        if (y > tMaxY) tMaxY = y;
      }
      expect(tMinY).toBeLessThan(0);
      expect(tMaxY).toBeGreaterThan(6.5);
      tree.geometry.dispose();
      tree.material.dispose();
    }
  });

  it('builds a closed outward-facing slate-granite relief plinth around terrain perimeter edges', () => {
    const cols = 4;
    const rows = 3;
    const geo = new THREE.PlaneGeometry(400, 300, cols, rows);
    const pos = geo.getAttribute('position');
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        pos.setXYZ(j * (cols + 1) + i, i * 100, 1200 + i * 25 + j * 15, j * 100);
      }
    }
    const baseY = 1050;
    const plinth = buildReliefPlinthGeometry(pos, cols, rows, baseY);
    const pPos = plinth.getAttribute('position');
    const pNorm = plinth.getAttribute('normal');
    const pCol = plinth.getAttribute('color');
    const expectedVerts = (2 * (cols + rows) * 2 + 2) * 3;
    expect(pPos.count).toBe(expectedVerts);
    expect(pCol.count).toBe(expectedVerts);
    expect(pNorm.count).toBe(expectedVerts);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < pPos.count; k++) {
      const y = pPos.getY(k);
      expect(Number.isFinite(y)).toBe(true);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    expect(minY).toBeCloseTo(baseY, 3);
    expect(maxY).toBeGreaterThan(1300);
    // South wall (first segment) faces outward +Z
    expect(pNorm.getZ(0)).toBeGreaterThan(0.95);

    geo.dispose();
    plinth.dispose();
  });
});

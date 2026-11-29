import { expect, it } from 'vitest';
import { BowlTerrainMesh } from '../src/render/BowlTerrainMesh.ts';
import { SnowField, TTC_GRID_SIZE } from '../src/sim/SnowField.ts';

it('matches full-grid decay through overlapping stamps, clipping, faint pixels, expiration and reset', () => {
  const field = new SnowField();
  const size = TTC_GRID_SIZE;
  const energy = new Float32Array(size * size);
  const expected = new Uint8Array(size * size * 4);

  function stamp(x: number, z: number, strength: number) {
    field.stampTtcRisk(field.minX + (x + 0.5) / size * field.spanX, field.minZ + (z + 0.5) / size * field.spanZ, strength);
    if (x < 0 || x >= size || z < 0 || z >= size) return;
    for (let j = Math.max(0, z - 1); j <= Math.min(size - 1, z + 1); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(size - 1, x + 1); i++) {
        const k = j * size + i;
        energy[k] = Math.min(1.5, energy[k] + strength * (i === x && j === z ? 1 : 0.45));
      }
    }
  }

  function step(dt: number) {
    field.stepTtcHeatmap(dt);
    const decay = Math.exp(-dt * 0.48);
    let active = false;
    for (let i = 0; i < energy.length; i++) {
      const v = energy[i] * decay;
      energy[i] = v < 0.005 ? 0 : v;
      const norm = Math.max(0, Math.min(1, v));
      if (norm > 0.005) active = true;
      expected[i * 4] = expected[i * 4 + 3] = Math.round(norm * 255);
      expected[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, norm * 1.4 - 0.35)) * 180);
    }
    if (!active) expected.fill(0);
    expect(Buffer.from(field.ttcRgba).equals(expected)).toBe(true);
  }

  stamp(0, 0, 0.0048);
  stamp(size - 1, 0, 1.2);
  stamp(size - 1, 0, 1.2);
  stamp(-1, 0, 1);
  stamp(size - 1, size - 1, 0.4);
  field.stampTtcRisk(NaN, field.minZ, 1);
  step(1 / 30);
  step(1 / 30);
  for (let t = 0; t < 55; t++) {
    if (t % 5 === 0) stamp(t, (t * 71) % size, 0.6);
    step(0.12);
  }
  step(30);
  step(1);
  for (let z = 0; z < size; z += 3) {
    for (let x = 0; x < size; x += 3) stamp(x, z, 0.8);
  }
  step(1 / 30);
  stamp(120, 15, 0.7);
  step(0.1);
  field.resetCondition('fresh_powder');
  energy.fill(0);
  stamp(1, 1, 0.6);
  step(0.1);
});

it('refreshes fading risk at the texture cadence while the snow is clean and skips unchanged pixels', () => {
  const field = new SnowField();
  const mesh = new BowlTerrainMesh(field);
  mesh.syncTextures(0, true);
  const start = mesh.ttcTexture.version;
  const snow = mesh.snowTexture.version;
  field.stampTtcRisk(0, 0, 1);
  field.stepTtcHeatmap(1 / 30);
  mesh.syncTextures(0.04);
  expect(mesh.ttcTexture.version).toBe(start);
  mesh.syncTextures(0.05);
  expect(mesh.ttcTexture.version).toBe(start + 1);
  field.stepTtcHeatmap(0);
  mesh.syncTextures(0.1);
  expect(mesh.ttcTexture.version).toBe(start + 1);
  field.stepTtcHeatmap(30);
  mesh.syncTextures(0.1);
  expect(mesh.ttcTexture.version).toBe(start + 2);
  expect(field.ttcRgba.some(Boolean)).toBe(false);
  expect(mesh.snowTexture.version).toBe(snow);
});

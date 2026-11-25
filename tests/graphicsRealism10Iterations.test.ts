import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BowlTerrainMesh } from '../src/render/BowlTerrainMesh.ts';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import {
  buildAlpineRockAsset,
  buildLowPolyPineAsset,
  buildSnowBirchAsset,
} from '../src/render/ProceduralDioramaAssets.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

describe('Graphics Realism 10 Iterations Regression Suite', () => {
  it('configures PBR MeshStandardMaterial, 304x384 adaptive mesh & 64x64 flowTexture across resort sectors', () => {
    const snowField = new SnowField();
    const terrainMesh = new BowlTerrainMesh(snowField);
    const mat = terrainMesh.mesh.material as THREE.MeshStandardMaterial;

    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(typeof mat.customProgramCacheKey).toBe('function');
    expect(mat.customProgramCacheKey()).toContain('alpine-snow-pbr');

    const geo = terrainMesh.mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const piste = geo.attributes.aPisteMask as THREE.BufferAttribute;
    const uv = geo.attributes.aSnowUv as THREE.BufferAttribute;

    expect(pos.count).toBe(305 * 385);
    expect(norm.count).toBe(pos.count);
    expect(piste.count).toBe(pos.count);
    expect(uv.count).toBe(pos.count);

    // Flow texture has 64x64 unit trail tangents + concavity
    const img = terrainMesh.flowTexture.image as { width: number; height: number; data: Uint8Array };
    expect(img.width).toBe(64);
    expect(img.height).toBe(64);

    // Check sector adaptation on Palisades Tahoe & Whistler Blackcomb
    for (const resortId of ['palisades-tahoe', 'whistler-bc', 'niseko-jp']) {
      const sector = getResortSectorTerrain(resortId);
      terrainMesh.setTerrainProvider(sector);
      terrainMesh.setWindVector(0.8, -0.6, 48);

      expect(geo.boundingBox).not.toBeNull();
      expect(geo.boundingBox!.min.x).toBeCloseTo(sector.worldBounds.minX, 2);
      expect(geo.boundingBox!.max.x).toBeCloseTo(sector.worldBounds.maxX, 2);
      expect(geo.boundingBox!.min.z).toBeCloseTo(sector.worldBounds.minZ, 2);
      expect(geo.boundingBox!.max.z).toBeCloseTo(sector.worldBounds.maxZ, 2);

      let finiteTanSamples = 0;
      for (let i = 0; i < 64 * 64; i += 67) {
        const tx = (img.data[i * 4] / 255) * 2 - 1;
        const tz = (img.data[i * 4 + 1] / 255) * 2 - 1;
        const len = Math.hypot(tx, tz);
        expect(len).toBeGreaterThan(0.85);
        expect(len).toBeLessThan(1.15);
        finiteTanSamples++;
      }
      expect(finiteTanSamples).toBeGreaterThan(50);
    }
  }, 15_000);

  it('builds valid MeshStandardMaterial AO conifers, snow birches & frosted alpine rock outcrops', () => {
    const pine = buildLowPolyPineAsset();
    const birch = buildSnowBirchAsset();
    const rock = buildAlpineRockAsset();

    for (const asset of [pine, birch, rock]) {
      expect(asset.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      const pos = asset.geometry.attributes.position as THREE.BufferAttribute;
      const norm = asset.geometry.attributes.normal as THREE.BufferAttribute;
      const col = asset.geometry.attributes.color as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(60);
      expect(norm.count).toBe(pos.count);
      expect(col.count).toBe(pos.count);
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
        expect(nLen).toBeGreaterThan(0.95);
        expect(nLen).toBeLessThan(1.05);
      }
    }
  });

  it('populates >300 forest trees + >25 rock crags and emits/clears 3D carved snow track ribbons headlessly', async () => {
    const scene = new THREE.Scene();
    const sim = new SkierSimulation();
    const heavenly = getResortSectorTerrain('heavenly-tahoe');
    sim.setResortWithSector(getResortProfile('heavenly-tahoe'), heavenly);

    const renderer3d = new InstancedMountainRenderer(scene);
    await renderer3d.loadAssets();
    renderer3d.rebuildSectorProps(heavenly);

    // Count instanced environmental meshes (>300 trees + >25 rock crags) without NaN transforms
    let envInstanceTotal = 0;
    const mat4 = new THREE.Matrix4();
    scene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.count > 10 && obj.count <= 540) {
        envInstanceTotal += obj.count;
        for (let i = 0; i < Math.min(obj.count, 40); i++) {
          obj.getMatrixAt(i, mat4);
          expect(mat4.elements.every((v) => Number.isFinite(v))).toBe(true);
        }
      }
    });
    expect(envInstanceTotal).toBeGreaterThan(330);

    // Warm simulation & verify real-time 3D carved snow tracks accumulate and reset cleanly
    for (let s = 0; s < 140; s++) {
      sim.step(1 / 30);
      renderer3d.update(sim, 1 / 30, false, true);
    }
    const activeSegs = renderer3d.getActiveTrackSegmentCount(sim.simTime);
    expect(activeSegs).toBeGreaterThan(10);

    renderer3d.clearSnowTracks();
    expect(renderer3d.getActiveTrackSegmentCount(sim.simTime)).toBe(0);
  });
});

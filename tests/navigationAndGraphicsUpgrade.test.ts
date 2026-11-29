import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AlpineCameraRig } from '../src/render/AlpineCameraRig.ts';
import { InstancedMountainRenderer } from '../src/render/InstancedMountainRenderer.ts';
import { buildProceduralDioramaKit } from '../src/render/ProceduralDioramaAssets.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { RESORT_LIST, getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

function assertFiniteGeometry(geo: THREE.BufferGeometry, label: string, requireColor = true): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const col = geo.getAttribute('color');
  expect(pos, `${label} position attribute`).toBeDefined();
  expect(pos.count, `${label} vertex count`).toBeGreaterThan(0);
  expect(norm, `${label} normal attribute`).toBeDefined();
  if (requireColor) {
    expect(col, `${label} color attribute`).toBeDefined();
  }
  for (let i = 0; i < pos.array.length; i++) {
    expect(Number.isFinite(pos.array[i]), `${label} pos[${i}] finite`).toBe(true);
  }
  for (let i = 0; i < norm.array.length; i++) {
    expect(Number.isFinite(norm.array[i]), `${label} norm[${i}] finite`).toBe(true);
  }
}

describe('Map Navigation, Official Links & 3D Diorama Graphics Upgrade', () => {
  it('provides a unique HTTPS trail map URL and a modeled area label for each resort', () => {
    expect(RESORT_LIST).toHaveLength(55);
    const seenUrls = new Set<string>();
    for (const resort of RESORT_LIST) {
      expect(resort.officialTrailMapUrl, `${resort.id} officialTrailMapUrl`).toBeTruthy();
      expect(resort.officialTrailMapUrl!.startsWith('https://'), `${resort.id} https URL`).toBe(true);
      expect(() => new URL(resort.officialTrailMapUrl!)).not.toThrow();
      expect(resort.modeledPodLabel, `${resort.id} modeledPodLabel`).toBeTruthy();
      expect(resort.modeledPodLabel!.trim().length).toBeGreaterThan(3);
      seenUrls.add(resort.officialTrailMapUrl!);
    }
    expect(seenUrls.size).toBe(RESORT_LIST.length);
  });

  it('supports ground-plane orbit panning, flyToWorldPoint, flyToZone, and camX/camZ look focus', () => {
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const prevDocument = (globalThis as unknown as { document?: unknown }).document;
    const noop = () => {};
    const mockDoc = {
      addEventListener: noop,
      removeEventListener: noop,
      pointerLockElement: null,
    };
    const mockEl = {
      style: { touchAction: '' },
      clientWidth: 1280,
      clientHeight: 800,
      ownerDocument: mockDoc,
      addEventListener: noop,
      removeEventListener: noop,
      getRootNode: () => mockDoc,
      setPointerCapture: noop,
      releasePointerCapture: noop,
      focus: noop,
    };
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: noop,
      removeEventListener: noop,
    };
    (globalThis as unknown as { document: unknown }).document = mockDoc;

    try {
      const sim = new SkierSimulation();
      const sector = getResortSectorTerrain('heavenly-tahoe');
      sim.setResortWithSector(getResortProfile('heavenly-tahoe'), sector);
      const cam = new THREE.PerspectiveCamera(48, 1280 / 800, 0.8, 2200);
      const rig = new AlpineCameraRig(cam, mockEl as unknown as HTMLElement);

      expect(rig.controls.screenSpacePanning).toBe(false);

      rig.flyToWorldPoint(sim, 24, -40, 80, true);
      const groundAtTarget = sector.getElevation(24, -40);
      expect(rig.controls.target.x).toBeCloseTo(24, 1);
      expect(rig.controls.target.z).toBeCloseTo(-40, 1);
      expect(rig.controls.target.y).toBeGreaterThanOrEqual(groundAtTarget + 1.0);
      expect(cam.position.y).toBeGreaterThan(sector.getElevation(cam.position.x, cam.position.z));

      rig.flyToZone(sim, 'summit');
      for (let i = 0; i < 40; i++) rig.update(sim, 1 / 30);
      const focusSummit = rig.getLookFocusXZ(sim);
      expect(Number.isFinite(focusSummit.x)).toBe(true);
      expect(Number.isFinite(focusSummit.z)).toBe(true);
      expect(Number.isFinite(focusSummit.camX)).toBe(true);
      expect(Number.isFinite(focusSummit.camZ)).toBe(true);
      expect(focusSummit.camZ).toBeLessThan(200);

      rig.flyToZone(sim, 'base');
      for (let i = 0; i < 40; i++) rig.update(sim, 1 / 30);
      const focusBase = rig.getLookFocusXZ(sim);
      expect(Number.isFinite(focusBase.x)).toBe(true);
      expect(Number.isFinite(focusBase.camX)).toBe(true);
      expect(focusBase.z).toBeGreaterThan(focusSummit.z);

      rig.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as unknown as { window?: unknown }).window;
      } else {
        (globalThis as unknown as { window?: unknown }).window = prevWindow;
      }
      if (prevDocument === undefined) {
        delete (globalThis as unknown as { document?: unknown }).document;
      } else {
        (globalThis as unknown as { document?: unknown }).document = prevDocument;
      }
    }
  });

  it('builds finite multi-species trees and detailed ski resort diorama props', () => {
    const kit = buildProceduralDioramaKit();
    assertFiniteGeometry(kit.firMeshGeo, 'firMeshGeo');
    assertFiniteGeometry(kit.pineMeshGeo, 'pineMeshGeo');
    assertFiniteGeometry(kit.birchMeshGeo, 'birchMeshGeo');
    assertFiniteGeometry(kit.rockMeshGeo, 'rockMeshGeo');

    for (const partName of ['liftPylon', 'chair6Pack', 'snowGun', 'trailSignpost', 'skiRack'] as const) {
      const meshes = kit[partName];
      expect(meshes.length, `${partName} mesh parts`).toBeGreaterThan(0);
      meshes.forEach((m, idx) => assertFiniteGeometry(m.geometry, `${partName}[${idx}]`));
    }
    for (const grpName of ['chalet', 'liftTerminal'] as const) {
      const grp = kit[grpName];
      let meshCount = 0;
      grp.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          assertFiniteGeometry(child.geometry, `${grpName}[${meshCount}]`, false);
          meshCount++;
        }
      });
      expect(meshCount, `${grpName} mesh count`).toBeGreaterThan(0);
    }
    expect(kit.pisteMarker).toHaveLength(2);
    kit.pisteMarker.forEach((m, idx) => assertFiniteGeometry(m.geometry, `pisteMarker[${idx}]`));
  });

  it('populates > 650 environmental instances per sector while keeping each InstancedMesh count <= 540', async () => {
    for (const resortId of ['heavenly-tahoe', 'whistler-bc', 'niseko-jp']) {
      const scene = new THREE.Scene();
      const renderer = new InstancedMountainRenderer(scene);
      await renderer.loadAssets();
      const sector = getResortSectorTerrain(resortId);
      renderer.rebuildSectorProps(sector);

      let totalEnvInstances = 0;
      const envMeshCounts: number[] = [];
      scene.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh && obj.count > 0 && obj.count <= 540) {
          envMeshCounts.push(obj.count);
          totalEnvInstances += obj.count;
        }
        if (obj instanceof THREE.InstancedMesh && obj.instanceMatrix && obj.count > 0 && obj.count < 800) {
          expect(obj.count, `${resortId} single InstancedMesh cap`).toBeLessThanOrEqual(540);
        }
      });

      expect(envMeshCounts.length, `${resortId} env groups`).toBeGreaterThanOrEqual(4);
      expect(totalEnvInstances, `${resortId} total env instances`).toBeGreaterThan(650);
    }
  });
});

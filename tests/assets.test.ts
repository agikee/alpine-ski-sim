import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MODELS_DIR = path.resolve(process.cwd(), 'public/assets/models');

function readGlbNodeNames(filename: string): { sizeBytes: number; nodeNames: string[] } {
  const fullPath = path.join(MODELS_DIR, filename);
  const buf = fs.readFileSync(fullPath);
  expect(buf.readUInt32LE(0)).toBe(0x46546c67); // "glTF"
  const jsonLen = buf.readUInt32LE(12);
  const jsonChunkType = buf.readUInt32LE(16);
  expect(jsonChunkType).toBe(0x4e4f534a); // "JSON"
  const jsonText = buf.subarray(20, 20 + jsonLen).toString('utf8');
  const gltf = JSON.parse(jsonText) as { nodes?: Array<{ name?: string }> };
  const nodeNames = (gltf.nodes ?? []).map((n) => n.name ?? '').filter(Boolean);
  return { sizeBytes: buf.byteLength, nodeNames };
}

describe('Headless Blender .glb asset pipeline', () => {
  const expected: Record<string, string[]> = {
    'skier_kit.glb': [
      'SkierTorso',
      'SkierPantsBoots',
      'SkierHelmetGoggles',
      'SkiBlade',
      'SkiPolesPair',
      'SnowboardDeck',
      'BoarderTorso',
      'BoarderLegsBoots',
    ],
    'chairlift_system.glb': ['LiftStationTerminal', 'LiftTower', 'SixPackChair'],
    'snowcat_groomer.glb': ['SnowcatGroomer'],
    'alpine_props.glb': ['FrostedSpruce', 'OrangeSafetyNet', 'SlowBannerSign', 'RfidCorralGate', 'PisteMarkerPole'],
    'mountain_lodge.glb': ['AlpineChalet'],
  };

  for (const [file, requiredNodes] of Object.entries(expected)) {
    it(`contains valid binary glTF nodes in ${file}`, () => {
      const fullPath = path.join(MODELS_DIR, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const { sizeBytes, nodeNames } = readGlbNodeNames(file);
      expect(sizeBytes).toBeGreaterThan(10_000);
      for (const req of requiredNodes) {
        expect(nodeNames).toContain(req);
      }
    });
  }
});

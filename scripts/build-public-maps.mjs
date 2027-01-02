import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import coverage from '../config/mapped-resorts.json' with { type: 'json' };
import profiles from '../src/sim/resorts/generated/mapped-profiles.json' with { type: 'json' };
import directory from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };

const repo = fileURLToPath(new URL('../', import.meta.url));

// Directory-only destinations retain their links and member choices. Mountain
// packages are copied individually so unregistered local data cannot enter a release.
export async function buildPublicMaps(outDir) {
  const ids = new Set([...Object.keys(profiles), ...Object.keys(directory).filter(id => directory[id].profile)]);
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id) || !directory[id]?.catalog || !(directory[id].profile || coverage.areas[id]))
      throw Error('Missing mapped resort registration for ' + id);
  }
  await build({ root: repo, configFile: join(repo, 'vite.config.ts'), publicDir: false, mode: 'heavenly-beta', build: { outDir } });
  const copyPublic = (path, options) => cp(join(repo, 'public', path), join(outDir, path), options);
  for (const asset of ['assets', 'favicon.svg', 'og-preview.png', 'status.html']) await copyPublic(asset, { recursive: true });
  for (const [id, evidence] of Object.entries(coverage.unmapped)) {
    if (!evidence.terrainGuide) continue;
    if (!directory[id]?.catalog || !/^[a-z0-9-]+$/.test(id)) throw Error('Unregistered terrain guide ' + id);
    await copyPublic(join('terrain-guides', id + '.json'));
  }
  const folder = 'resort-networks';
  await mkdir(join(outDir, folder, 'terrain'), { recursive: true });
  for (const id of ids) {
    for (const part of [folder, join(folder, 'terrain')]) {
      await cp(join(repo, 'public', part, id + '.json'), join(outDir, part, id + '.json'));
    }
  }
}

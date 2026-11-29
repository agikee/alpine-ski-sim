import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import approved from '../config/public-resorts.json' with { type: 'json' };
import coverage from '../config/mapped-resorts.json' with { type: 'json' };
import profiles from '../src/sim/resorts/generated/mapped-profiles.json' with { type: 'json' };
import directory from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { sectorRegistrations } from './resort-import/sector-registrations.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));

// Limit both the public files and Vite's dynamic module discovery to the released maps.
// Build from a fresh input directory so a local resort import cannot expand a release.
export async function buildPublicMaps(outDir) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ski-public-maps-'));
  const select = records => Object.fromEntries(approved.filter(id => records[id]).map(id => [id, records[id]]));
  const records = select(directory);
  const areas = select(coverage.areas);
  try {
    if (new Set(approved).size !== approved.length || !approved.includes('heavenly-tahoe')) throw Error('Invalid public resort list');
    for (const id of approved) {
      if (!/^[a-z0-9-]+$/.test(id) || !records[id] || !(records[id].profile || (areas[id] && profiles[id])))
        throw Error('Missing public simulator profile for ' + id);
    }
    const copy = (path, options) => cp(join(repo, path), join(root, path), options);
    await copy('src', { recursive: true, filter: path => !['sectors', 'mapped-sectors', 'generated'].includes(basename(path)) });
    await copy('public', { recursive: true, filter: path => basename(path) !== 'resort-networks' });
    await copy('index.html');
    await copy('tsconfig.json');
    await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    const sectorDir = 'src/sim/resorts';
    for (const path of ['config', 'public/resort-networks/terrain', ...['generated', 'sectors', 'mapped-sectors'].map(d => join(sectorDir, d))])
      await mkdir(join(root, path), { recursive: true });
    const generated = join(root, sectorDir, 'generated');
    await writeFile(join(generated, 'imported-resorts.json'), JSON.stringify(records));
    await writeFile(join(generated, 'mapped-profiles.json'), JSON.stringify(select(profiles)));
    await writeFile(join(root, 'config/mapped-resorts.json'), JSON.stringify({
      snapshot: coverage.snapshot, areas, groups: {}, links: {}, unmapped: {},
    }));
    for (const [name, source] of Object.entries(sectorRegistrations(records)))
      await writeFile(join(generated, name), source);
    for (const id of approved) {
      const directory = records[id].profile ? 'sectors' : 'mapped-sectors';
      await copy(join(sectorDir, directory, id + '.ts'));
      await copy('public/resort-networks/' + id + '.json');
      await copy('public/resort-networks/terrain/' + id + '.json');
    }
    await build({ root, configFile: join(repo, 'vite.config.ts'), mode: 'heavenly-beta', build: { outDir } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

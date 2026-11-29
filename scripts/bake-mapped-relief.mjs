import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { buildTerrariumGrid } from './resort-import/terrain.mjs';
import bindings from '../config/mapped-resorts.json' with { type: 'json' };

const root = 'public/resort-networks';
const folder = join(root, 'terrain');
await mkdir(folder, { recursive: true });
const pending = Object.keys(bindings.areas);
async function worker() {
  for (let id; (id = pending.shift());) {
    const path = join(folder, id + '.json');
    const network = JSON.parse(await readFile(join(root, id + '.json'), 'utf8'));
    const step = Math.max(32, Math.ceil(Math.max(...network.size) / 256));
    const margin = 768;
    if (!process.argv.includes('--refresh') && await access(path).then(() => true, () => false)) {
      const grid = JSON.parse(await readFile(path, 'utf8'));
      if (grid.origin.every((v, i) => v === network.origin[i]) && grid.step === step &&
          grid.cols === Math.ceil((network.size[0] + 2*margin)/step)+1 && grid.rows === Math.ceil((network.size[1]+2*margin)/step)+1 &&
          Buffer.from(grid.elevations, 'base64').byteLength === 2*grid.rows*grid.cols) continue;
    }
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const grid = await buildTerrariumGrid(network, { zoom: 12, step, margin });
        await writeFile(path + '.tmp', JSON.stringify(grid) + '\n');
        await rename(path + '.tmp', path);
        console.log(id, grid.cols, grid.rows);
        break;
      } catch (error) {
        console.error(id, attempt, error.message);
        if (attempt === 3) process.exitCode = 1;
        else await delay(1500 * attempt);
      }
    }
  }
}
await Promise.all([worker(), worker()]);

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { buildPublicMaps } from '../scripts/build-public-maps.mjs';

it('ships every simulator map and loads only a regional comparison’s terrain on first use', async () => {
  const out = await mkdtemp(join(tmpdir(), 'ski-public-release-test-'));
  try {
    await buildPublicMaps(out);
    const expected = Object.keys(SIMULATOR_REGISTRY).map(id => id + '.json').sort();
    for (const folder of ['resort-networks', 'resort-networks/terrain']) {
      const files = await readdir(join(out, folder));
      expect(files.filter(name => name.endsWith('.json')).sort()).toEqual(expected);
    }
    const assets = join(out,'assets'), entry = (await readdir(assets)).find(name => name.startsWith('resortBenchmark.worker-'));
    const worker = new Worker(new URL('./fixtures/public-comparison-worker.mjs', import.meta.url), {
      execArgv: [], workerData: { entry: pathToFileURL(join(assets,entry)).href, assets: pathToFileURL(assets+'/').href },
    });
    try {
      const result = await new Promise((resolve,reject) => { worker.once('message',resolve); worker.once('error',reject); });
      expect(result.ids).toEqual(['cypress-bc','whistler-bc']);
      // The eager public worker used 678,085 gzip bytes before any region-specific transfers.
      expect(result.gzipBytes).toBeLessThan(339043);
    } finally { await worker.terminate(); }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 30_000);

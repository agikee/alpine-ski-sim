import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';

// Run the built module in a cold worker, outside Vitest's preloaded terrain registry.
const loaded = new Map();
registerHooks({ load(url, context, next) {
  if (url.startsWith(workerData.assets) && !loaded.has(url)) {
    loaded.set(url, gzipSync(readFileSync(new URL(url))).length);
  }
  return next(url,context);
} });
globalThis.self = { postMessage({ rec, error }) {
  if (error) throw Error(error);
  parentPort.postMessage({ ids: rec.rankings.map(row => row.resort.id).sort(),
    gzipBytes: [...loaded.values()].reduce((total, size) => total + size, 0) });
} };
await import(workerData.entry);
await self.onmessage({ data: { reqId:1, key:'cold', ctx: { regionId:'bc_coast',
  scenarioId:'bluebird_corn', season:'mar', selectedHour:12, equipmentMode:'both', skierCount:80 } } });

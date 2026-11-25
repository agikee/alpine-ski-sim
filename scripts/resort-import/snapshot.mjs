import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { json, optionalJson } from './files.mjs';

const exportUrl = 'https://tiles.openskimap.org/geojson/';
const exportFiles = { areas: 'ski_areas', runs: 'runs', lifts: 'lifts' };

export async function prepareSnapshot(path, withMap, capture) {
  const snapshotPath = join(path, 'snapshot.json');
  const existing = await optionalJson(snapshotPath);
  if (!capture || (existing && (existing.map || !withMap))) return existing;
  await mkdir(path, { recursive: true });
  const capturedAt = new Date().toISOString();
  const snapshot = { ...existing, version: 1, asOf: capturedAt };
  if (withMap) {
    snapshot.map = { capturedAt, source: 'https://www.openskidata.org/', export: exportUrl };
    const files = Object.entries(exportFiles).map(([local, upstream]) => ({
      url: exportUrl + upstream + '.geojson', target: join(path, local + '.geojson'), temp: join(path, local + '.download-' + process.pid),
    }));
    try {
      const downloads = await Promise.allSettled(files.map(async ({ url, temp }) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
        if (!response.ok || !response.body) throw new Error('OpenSkiData HTTP ' + response.status + ' for ' + url);
        await pipeline(Readable.fromWeb(response.body), createWriteStream(temp));
      }));
      const failed = downloads.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      for (const { target, temp } of files) await rename(temp, target);
    } finally {
      await Promise.all(files.map(({ temp }) => rm(temp, { force: true })));
    }
  }
  await writeFile(snapshotPath, json(snapshot));
  return snapshot;
}

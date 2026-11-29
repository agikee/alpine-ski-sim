import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { archiveMaps, restoreMaps } from '../scripts/resort-import/map-archive.mjs';

const date = '2026-11-23';
const snapshot = { version: 1, map: { source: 'https://www.openskidata.org/',
  export: 'https://tiles.openskimap.org/geojson/', capturedAt: date } };
let root, input, dest, objects, store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'test-map-archive-'));
  input = join(root, 'source');
  dest = join(root, 'restore');
  await mkdir(input);
  await writeFile(join(input, 'snapshot.json'), JSON.stringify({ ...snapshot, operator: 'separate metadata' }));
  for (const name of ['areas', 'lifts', 'runs']) await writeFile(join(input, name + '.geojson'), JSON.stringify({ name }) + '\n');
  objects = new Map();
  store = {
    async open(key) { if (objects.has(key)) return Readable.from([objects.get(key)]); },
    async head(key) { if (objects.has(key)) return { size: objects.get(key).length }; },
    async putFile(key, path) {
      if (objects.has(key)) return false;
      objects.set(key, await readFile(path));
      return true;
    },
  };
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('restores importer-ready files and map provenance, reuses blobs and rejects conflicting dated snapshots', async () => {
  const { key, newObjects, storedBytes } = await archiveMaps(store, input);
  expect(newObjects).toBe(4);
  expect(storedBytes).toBeGreaterThan(0);
  const manifest = objects.get(key);
  expect(manifest.toString()).not.toContain('separate metadata');
  expect((await archiveMaps(store, input)).newObjects).toBe(0);
  await writeFile(join(input, 'runs.geojson'), 'changed');
  await expect(archiveMaps(store, input)).rejects.toThrow('Conflicting map snapshot');
  expect(objects.get(key)).toEqual(manifest);
  expect(await restoreMaps(store, date, dest)).toMatchObject({ files: 3 });
  expect(await readFile(join(dest, 'runs.geojson'), 'utf8')).toBe('{"name":"runs"}\n');
  expect(JSON.parse(await readFile(join(dest, 'snapshot.json')))).toEqual({ ...snapshot, asOf: date });
  await expect(restoreMaps(store, date, dest)).rejects.toThrow('already exists');
});

it('keeps interrupted uploads unpublished and exposes no partial restore after corruption', async () => {
  const broken = { ...store, async open() { return Readable.from([Buffer.from('bad gzip')]); } };
  await expect(archiveMaps(broken, input)).rejects.toThrow();
  expect([...objects.keys()].some(key => key.endsWith('/manifest.json'))).toBe(false);
  const { members } = await archiveMaps(store, input);
  const key = [...objects.keys()].find(key => key.includes(members[1].sha256));
  const other = [...objects.keys()].find(key => key.includes(members[0].sha256));
  objects.set(key, objects.get(other));
  await expect(restoreMaps(store, date, dest)).rejects.toThrow('differs');
  expect(await readdir(root)).toEqual(['source']);
});

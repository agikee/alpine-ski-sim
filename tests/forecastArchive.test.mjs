import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { memoryForecastStore, mirrorForecastArchive } from '../server/forecast-archive.mjs';

const resort = 'heavenly-tahoe';
const prefix = `forecast-archive/v1/${resort}/`;
const latestKey = prefix + 'latest.json';
const first = 'a'.repeat(24);
const second = 'b'.repeat(24);
let root;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ski-forecast-mirror-'));
  await mkdir(join(root, resort));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function publish(revision, fetchedAtMs) {
  const body = Buffer.from(JSON.stringify({ resortId: resort, fetchedAtMs, completeForecast: true,
    publication: { revision, hourly: [{ hour: 8, snow: Array(100).fill('packed') }] } }, null, 2) + '\n');
  await writeFile(join(root, resort, revision + '.json'), body);
  await writeFile(join(root, resort, 'latest.json'), body);
  return body;
}

it('recovers publication bytes exactly, skips other data, and does no writes on retry', async () => {
  const body = await publish(first, 10);
  await mkdir(join(root, 'weather'));
  await writeFile(join(root, 'weather', first + '.json'), 'directory weather');
  await writeFile(join(root, 'pilot.json'), 'pilot summary');
  await writeFile(join(root, 'feedback.sqlite'), 'private reports');
  const store = memoryForecastStore();

  const mirrored = await mirrorForecastArchive(root, store);
  expect(mirrored).toMatchObject({ newEditions: 1, verifiedEditions: 1, putAttempts: 2,
    latestWritten: 1, latestVerified: 1, rawBytes: body.length });
  expect(mirrored.compressedBytes).toBeLessThan(body.length / 4);
  expect(gunzipSync((await store.get(prefix + first + '.json')).body)).toEqual(body);
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(body);
  expect(await mirrorForecastArchive(root, store)).toMatchObject({ newEditions: 0,
    verifiedEditions: 1, latestWritten: 0, latestVerified: 1, putAttempts: 0 });
});

it.each([prefix + second + '.json', latestKey])('preserves the last forecast when a write fails at %s', async failKey => {
  const initial = await publish(first, 10);
  const store = memoryForecastStore();
  await mirrorForecastArchive(root, store);
  const updated = await publish(second, 20);
  const interrupted = { ...store, async put(key, object, etag) {
    if (key === failKey) throw new Error('simulated upload failure');
    return store.put(key, object, etag);
  } };
  await expect(mirrorForecastArchive(root, interrupted)).rejects.toThrow('simulated upload failure');
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(initial);

  const revisionStored = failKey === latestKey;
  expect(await mirrorForecastArchive(root, store)).toMatchObject({ newEditions: revisionStored ? 0 : 1,
    putAttempts: revisionStored ? 1 : 2, latestWritten: 1, latestVerified: 1 });
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(updated);

  await publish(first, 10);
  expect(await mirrorForecastArchive(root, store)).toMatchObject({ latestWritten: 0, putAttempts: 0 });
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(updated);
});

it('keeps latest when the destination revision cannot be recovered byte for byte', async () => {
  const initial = await publish(first, 10);
  const store = memoryForecastStore();
  await mirrorForecastArchive(root, store);
  await publish(second, 20);
  const corrupt = { ...store, async get(key) {
    const object = await store.get(key);
    if (key === prefix + second + '.json') return { ...object, body: (await store.get(latestKey)).body };
    return object;
  } };
  await expect(mirrorForecastArchive(root, corrupt)).rejects.toThrow('Forecast archive failed verification');
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(initial);
});

it('leaves latest intact when a newer writer advances it during a compare-and-swap', async () => {
  const store = memoryForecastStore();
  await publish(first, 10);
  await mirrorForecastArchive(root, store);
  await publish(second, 20);
  const racing = { ...store, async put(key, object, etag) {
    if (key === latestKey) {
      await publish('c'.repeat(24), 30);
      await mirrorForecastArchive(root, store);
    }
    return store.put(key, object, etag);
  } };
  const result = await mirrorForecastArchive(root, racing);
  expect(result.latestWritten).toBe(0);
  expect((await store.head(latestKey)).fetchedAtMs).toBe(30);
});

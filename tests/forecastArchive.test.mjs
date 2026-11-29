import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryForecastStore, mirrorForecastArchive } from '../server/forecast-archive.mjs';

import { publishedFiles } from '../server/published-files.mjs';
import { configuredArchivedEdition, readArchivedEdition } from '../server/forecast-edition.mjs';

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

it('mirrors old JSON and new Brotli editions together and rejects conflicting local copies', async () => {
  await publish(first, 10);
  const body = await publish(second, 20);
  const legacy = join(root, resort, second + '.json');
  await writeFile(legacy + '.br', brotliCompressSync(body));
  const store = memoryForecastStore();
  expect(await mirrorForecastArchive(root, store)).toMatchObject({ verifiedEditions: 2, newEditions: 2, latestVerified: 1 });
  expect(gunzipSync((await store.get(latestKey)).body)).toEqual(body);
  await rm(legacy);
  expect(await mirrorForecastArchive(root, store)).toMatchObject({ verifiedEditions: 2, putAttempts: 0 });
  await writeFile(legacy, 'conflicting edition');
  await expect(mirrorForecastArchive(root, store)).rejects.toThrow('Conflicting local copies');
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

it('serves a verified offloaded revision at its original URL and keeps the latest edition local', async () => {
  const original = await publish(first, 10);
  const current = await publish(second, 20);
  const store = memoryForecastStore();
  const archive = vi.fn(async (resort, revision) => (await readArchivedEdition(store, resort, revision))?.bytes);
  const handler = publishedFiles(root, archive);
  const serve = async (file, method = 'GET', probe) => {
    const response = { writeHead: vi.fn(), end: vi.fn() };
    await handler({ method, url: '/forecasts/' + file, headers: { 'x-alpine-archive-check': probe }, socket: { remoteAddress: '127.0.0.1' } }, response, () => { throw new Error('Unexpected next'); });
    return { status: response.writeHead.mock.calls[0][0], headers: response.writeHead.mock.calls[0][1],
      body: response.end.mock.calls[0][0] };
  };
  await writeFile(join(root, resort, first + '.json.br'), brotliCompressSync(original));
  const token = '1'.repeat(32);
  await writeFile(join(root, '.offload-check'), token);
  expect((await serve(resort + '/' + first + '.json', 'GET', '0'.repeat(32))).status).toBe(403);
  const verifyOffload = async (slug, filename, bytes) => {
    const response = await serve(slug + '/' + filename, 'GET', token);
    expect(response).toMatchObject({ body: bytes, status: 200, headers: { 'X-Alpine-Archive': 'verified', 'Cache-Control': 'no-store' } });
  };
  await expect(mirrorForecastArchive(root, store, { verifyOffload() { throw new Error('old origin'); } })).rejects.toThrow('old origin');
  expect(await readFile(join(root, resort, first + '.json'))).toEqual(original);
  expect(await mirrorForecastArchive(root, store, { verifyOffload })).toMatchObject({ verifiedEditions: 2, offloadedFiles: 2 });
  expect((await readdir(join(root, resort))).sort()).toEqual(['latest.json', second + '.json'].sort());
  archive.mockClear();
  expect((await serve(resort + '/latest.json')).body).toEqual(current);
  expect((await serve(resort + '/' + second + '.json')).body).toEqual(current);
  expect(archive).not.toHaveBeenCalled();
  const file = resort + '/' + first + '.json';
  expect(await serve(file)).toMatchObject({ status: 200, body: original });
  expect(await serve(file, 'HEAD')).toMatchObject({ status: 200, body: undefined, headers: { 'Content-Length': original.length } });
  expect((await serve(resort + '/' + 'c'.repeat(24) + '.json')).status).toBe(404);
  archive.mockRejectedValue(new Error('Storage unavailable'));
  expect(await serve(file)).toMatchObject({ status: 503, headers: { 'Cache-Control': 'no-store' } });
  archive.mockClear();
  expect((await serve('unknown/' + first + '.json')).status).toBe(404);
  expect((await serve('weather/' + first + '.json')).status).toBe(503);
  expect(archive).not.toHaveBeenCalled();
});

it('preserves the local edition if a cold read fails its digest check', async () => {
  const original = await publish(first, 10);
  await publish(second, 20);
  const store = memoryForecastStore();
  const damaged = { ...store, async get(key) {
    const object = await store.get(key);
    return key === prefix + first + '.json' ? { ...object, sha256: 'bad' } : object;
  } };
  await expect(mirrorForecastArchive(root, damaged, { verifyOffload: vi.fn() })).rejects.toThrow('failed verification');
  expect(await readFile(join(root, resort, first + '.json'))).toEqual(original);
});

it('signals a configuration failure if offload is enabled and the bucket credentials are missing', async () => {
  try {
    for (const key of ['ACCOUNT_ID', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY']) vi.stubEnv('ALPINE_R2_' + key, '');
    vi.stubEnv('ALPINE_R2_OFFLOAD', '1');
    await expect(configuredArchivedEdition(resort, first)).rejects.toThrow('Configure ALPINE_R2');
  } finally {
    vi.unstubAllEnvs();
  }
});

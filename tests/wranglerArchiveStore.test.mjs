import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { boundArchiveStore } from '../server/wrangler-r2-store.mjs';

it('uses conditional R2 writes for revisions, pointers and dated map manifests', async () => {
  const bucket = { put: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce(null).mockResolvedValueOnce({}) };
  const store = boundArchiveStore(bucket);
  const edition = { body: Buffer.from('edition'), sha256: 'digest', fetchedAtMs: 10 };
  expect(await store.put('revision', edition)).toBe(true);
  expect(await store.put('latest', edition, '"old"')).toBe(false);
  expect(bucket.put.mock.calls[0][2].onlyIf.get('if-none-match')).toBe('*');
  expect(bucket.put.mock.calls[0][2].customMetadata).toEqual({ sha256: 'digest', 'fetched-at-ms': '10' });
  expect(bucket.put.mock.calls[1][2].onlyIf.get('if-match')).toBe('"old"');
  const dir = await mkdtemp(join(tmpdir(), 'ski-manifest-'));
  try {
    const file = join(dir, 'manifest.json');
    await writeFile(file, '{}');
    await store.putFile('date/manifest.json', file, { size: 2, md5: createHash('md5').update('{}').digest('base64'),
      contentType: 'application/json' });
    const [, bytes, opts] = bucket.put.mock.calls[2];
    expect(Buffer.from(bytes).toString()).toBe('{}');
    expect(opts.onlyIf.get('if-none-match')).toBe('*');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('uploads large blobs in bounded parts and aborts an incomplete or conflicting upload', async () => {
  const chunks = [];
  const upload = { uploadPart: vi.fn(async (partNumber, bytes) => { chunks.push(Buffer.from(bytes)); return { partNumber }; }),
    complete: vi.fn().mockResolvedValue(undefined), abort: vi.fn().mockResolvedValue(undefined) };
  const bucket = { head: vi.fn().mockResolvedValue(null), createMultipartUpload: vi.fn().mockResolvedValue(upload) };
  const store = boundArchiveStore(bucket);
  const dir = await mkdtemp(join(tmpdir(), 'ski-multipart-'));
  try {
    const file = join(dir, 'map.gz'), bytes = randomBytes(8 * 1024 * 1024 + 1000);
    await writeFile(file, bytes);
    const key = 'resort-sources/v1/openskidata/blobs/' + 'a'.repeat(64) + '.geojson.gz';
    const params = { size: bytes.length, md5: createHash('md5').update(bytes).digest('base64'), contentType: 'application/gzip' };
    expect(await store.putFile(key, file, params)).toBe(true);
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    expect(upload.complete).toHaveBeenCalledWith([{ partNumber: 1 }, { partNumber: 2 }]);
    await expect(store.putFile(key, file, { ...params, md5: 'wrong' })).rejects.toThrow('checksum');
    expect(upload.abort).toHaveBeenCalledTimes(1);
    bucket.head.mockResolvedValueOnce(null).mockResolvedValueOnce({ size: bytes.length });
    expect(await store.putFile(key, file, params)).toBe(false);
    expect(upload.abort).toHaveBeenCalledTimes(2);
    expect(upload.complete).toHaveBeenCalledTimes(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

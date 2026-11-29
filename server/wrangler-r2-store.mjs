import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';

// Used on an operator's machine. The hosted reader uses the S3 client instead.
export async function wranglerR2Store(directory, accountId, bucketName) {
  if (!isAbsolute(directory) || !/^[a-f0-9]{32}$/.test(accountId ?? '') ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucketName ?? '')) throw new Error('Invalid local Wrangler R2 configuration.');
  const { getPlatformProxy } = createRequire(join(directory, 'package.json'))('wrangler');
  const scratch = await mkdtemp(join(tmpdir(), 'ski-r2-binding-'));
  const configPath = join(scratch, 'wrangler.json');
  let proxy;
  try {
    await writeFile(configPath, JSON.stringify({ name: 'snow-on-the-slopes-r2-maintenance', account_id: accountId,
      compatibility_date: '2026-11-01', workers_dev: false, preview_urls: false,
      r2_buckets: [{ binding: 'ARCHIVE', bucket_name: bucketName, remote: true }] }));
    proxy = await getPlatformProxy({ configPath, remoteBindings: true, persist: false, envFiles: [] });
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }

  return boundArchiveStore(proxy.env.ARCHIVE, async () => {
    try { await proxy.dispose(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
}

export function boundArchiveStore(bucket, close) {
  const props = value => ({ etag: value.httpEtag, size: value.size, sha256: value.customMetadata?.sha256,
    fetchedAtMs: Number(value.customMetadata?.['fetched-at-ms']) });
  const precondition = etag => new Headers(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' });
  return {
    async head(key) {
      const obj = await bucket.head(key);
      return obj && props(obj);
    },
    async get(key) {
      const obj = await bucket.get(key);
      return obj && { ...props(obj), body: Buffer.from(await obj.arrayBuffer()) };
    },
    async open(key) {
      const obj = await bucket.get(key);
      return obj && Readable.fromWeb(obj.body);
    },
    async put(key, { body, sha256, fetchedAtMs }, etag) {
      return Boolean(await bucket.put(key, body, { onlyIf: precondition(etag),
        customMetadata: { sha256, 'fetched-at-ms': String(fetchedAtMs) },
        httpMetadata: { contentType: 'application/gzip' } }));
    },
    async putFile(key, path, { size, contentType, md5 }) {
      const file = await openAsBlob(path);
      if (file.size !== size) throw new Error('Map archive input changed');
      const partSize = 8 * 1024 * 1024;
      if (size <= partSize) {
        return Boolean(await bucket.put(key, await file.arrayBuffer(), { onlyIf: precondition(),
          md5: Buffer.from(md5, 'base64').toString('hex'), httpMetadata: { contentType } }));
      }

      // Multipart completion has no CAS. Use it only for content-addressed map blobs.
      // Dated manifests and forecast revisions always use conditional single PUTs.
      if (!/^resort-sources\/v1\/openskidata\/blobs\/[a-f0-9]{64}\.geojson\.gz$/.test(key)) {
        throw new Error('Multipart upload requires a map content hash');
      }
      if (await bucket.head(key)) return false;
      const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
      const parts = [];
      const checksum = createHash('md5');
      try {
        for (let start = 0; start < size; start += partSize) {
          const bytes = await file.slice(start, start + partSize).arrayBuffer();
          checksum.update(new Uint8Array(bytes));
          parts.push(await upload.uploadPart(parts.length + 1, bytes));
        }
        if (checksum.digest('base64') !== md5) throw new Error('Map archive input checksum changed');
        if (await bucket.head(key)) {
          await upload.abort();
          return false;
        }
        await upload.complete(parts);
        return true;
      } catch (error) {
        await upload.abort().catch(() => {});
        throw error;
      }
    },
    close,
  };
}

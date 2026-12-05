import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export function r2ForecastStore(env = process.env) {
  const { ALPINE_R2_ACCOUNT_ID: accountId, ALPINE_R2_BUCKET: bucket,
    ALPINE_R2_ACCESS_KEY_ID: accessKeyId, ALPINE_R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!/^[a-f0-9]{32}$/.test(accountId ?? '') || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '') ||
      !accessKeyId || !secretAccessKey) throw new Error('Configure ALPINE_R2_ACCOUNT_ID, ALPINE_R2_BUCKET and scoped R2 access keys.');
  const client = new S3Client({ endpoint: `https://${accountId}.r2.cloudflarestorage.com`, region: 'auto',
    forcePathStyle: true, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 2,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });

  async function object(Command, key, timeout = 15_000) {
    try { return await client.send(new Command({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(timeout) }); }
    catch (error) { if (error.$metadata?.httpStatusCode !== 404) throw error; }
  }

  async function put(params, timeout) {
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, StorageClass: 'STANDARD', ...params }),
        { abortSignal: AbortSignal.timeout(timeout) });
      return true;
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 412) return false;
      throw error;
    }
  }

  const properties = value => ({ etag: value.ETag, size: value.ContentLength, sha256: value.Metadata?.sha256, fetchedAtMs: Number(value.Metadata?.['fetched-at-ms']) });

  return {
    async head(key) {
      const value = await object(HeadObjectCommand, key);
      return value && properties(value);
    },
    async get(key) {
      const value = await object(GetObjectCommand, key);
      return value && { ...properties(value), body: Buffer.from(await value.Body.transformToByteArray()) };
    },
    async open(key) {
      return (await object(GetObjectCommand, key, 600_000))?.Body;
    },
    async putFile(key, path, { size, md5, contentType }) {
      const stream = createReadStream(path);
      try {
        return await put({ Key: key, Body: stream, ContentLength: size, ContentType: contentType,
          ContentMD5: md5, IfNoneMatch: '*' }, 600_000);
      } finally {
        stream.destroy();
      }
    },
    put(key, { body, sha256, fetchedAtMs }, etag) {
      return put({ Key: key, Body: body, ContentType: 'application/gzip',
        ContentMD5: createHash('md5').update(body).digest('base64'),
        Metadata: { sha256, 'fetched-at-ms': String(fetchedAtMs) },
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }) }, 15_000);
    },
    close() { client.destroy(); },
  };
}

export async function openR2ArchiveStore(env = process.env) {
  if ((env.ALPINE_R2_ACCESS_KEY_ID && env.ALPINE_R2_SECRET_ACCESS_KEY) || !env.ALPINE_R2_WRANGLER_DIR) {
    return r2ForecastStore(env);
  }
  const { wranglerR2Store } = await import('./wrangler-r2-store.mjs');
  return wranglerR2Store(env.ALPINE_R2_WRANGLER_DIR, env.ALPINE_R2_ACCOUNT_ID, env.ALPINE_R2_BUCKET);
}

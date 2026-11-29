import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { memoryForecastStore, mirrorForecastArchive } from '../server/forecast-archive.mjs';
import { forecastDirectory } from '../server/published-files.mjs';

const { values } = parseArgs({
  options: { source: { type: 'string' }, cloud: { type: 'boolean' }, backfill: { type: 'boolean' }, offload: { type: 'boolean' }, 'verify-retry': { type: 'boolean' } },
});
const root = resolve(values.source ?? forecastDirectory());
let store, lock, probeToken;
const probePath = join(root, '.offload-check');
try {
  if (values.offload && (!values.cloud || !values.backfill)) throw new Error('--offload requires --cloud --backfill.');
  if (values.cloud) {
    if (values['verify-retry']) throw new Error('Use --verify-retry on a local snapshot.');
    const { openR2ArchiveStore } = await import('../server/r2-forecast-store.mjs');
    store = await openR2ArchiveStore();
    if (values.offload) {
      lock = new DatabaseSync(join(root, '.offload.sqlite'));
      lock.exec('BEGIN IMMEDIATE');
      probeToken = randomBytes(16).toString('hex');
      await writeFile(probePath, probeToken, { mode: 0o600 });
    }
  } else {
    store = memoryForecastStore();
  }
  const port = Number(process.env.ALPINE_FEEDBACK_PORT || process.env.PORT || 5191);
  async function verifyOrigin(resort, filename, original) {
    const response = await fetch(`http://127.0.0.1:${port}/forecasts/${resort}/${filename}`, {
      headers: { 'X-Alpine-Archive-Check': probeToken }, signal: AbortSignal.timeout(30_000), redirect: 'error',
    });
    if (response.status !== 200 || response.headers.get('x-alpine-archive') !== 'verified' ||
        !Buffer.from(await response.arrayBuffer()).equals(original)) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Origin could not serve the cold edition at ${resort}/${filename}. Retaining local files.`);
    }
  }
  const result = await mirrorForecastArchive(root, store, {
    concurrency: values.cloud ? 12 : 1,
    limit: values.cloud && !values.backfill ? 100 : undefined, verifyOffload: values.offload ? verifyOrigin : undefined,
  });
  if (!result.verifiedEditions) throw new Error('No modeled-resort forecast editions found.');
  const savedPercent = 100 * (1 - result.compressedBytes / result.rawBytes);
  let retry;
  if (values['verify-retry']) {
    retry = await mirrorForecastArchive(root, store);
    if (retry.putAttempts !== 0 || retry.verifiedEditions !== result.verifiedEditions ||
        retry.latestVerified !== result.latestVerified) {
      throw new Error('Replay changed on retry. Use a fixed snapshot of the forecast directory.');
    }
  }
  console.log(JSON.stringify({ target: values.cloud ? (values.backfill ? 'R2 backfill' : 'R2 smoke test') : 'local replay',
    ...result, savedPercent, retry }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (probeToken) await rm(probePath, { force: true });
  lock?.close();
  await store?.close?.();
}

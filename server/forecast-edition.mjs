import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const REVISION_FILE = /^([a-f0-9]{24})\.json$/;
export const PREFIX = 'forecast-archive/v1';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function editionFrom(resort, filename, bytes) {
  const invalid = () => new Error(`Invalid forecast publication at ${resort}/${filename}`);
  let forecast;
  try { forecast = JSON.parse(bytes); }
  catch { throw invalid(); }
  const { resortId, publication, fetchedAtMs, completeForecast, isStaleFallback } = forecast ?? {};
  const revision = publication?.revision;
  if (resortId !== resort || completeForecast !== true || isStaleFallback ||
      !Number.isSafeInteger(fetchedAtMs) || fetchedAtMs <= 0 ||
      typeof revision !== 'string' || !REVISION_FILE.test(`${revision}.json`) ||
      (filename !== 'latest.json' && filename !== `${revision}.json`) ||
      !Array.isArray(publication.hourly) || !publication.hourly.length) {
    throw invalid();
  }
  return { revision, fetchedAtMs, sha256: sha256(bytes), bytes };
}

// Only immutable resort forecasts are eligible for the public read-through.
export async function readArchivedEdition(store, resort, revision) {
  if (!/^[a-z0-9-]+$/.test(resort) || !REVISION_FILE.test(revision + '.json')) return;
  const filename = revision + '.json';
  const stored = await store.get(`${PREFIX}/${resort}/${filename}`);
  if (!stored) return;
  try {
    const bytes = gunzipSync(stored.body);
    const edition = editionFrom(resort, filename, bytes);
    if (edition.sha256 !== stored.sha256 || edition.fetchedAtMs !== stored.fetchedAtMs) throw new Error('Metadata mismatch');
    return { bytes, compressedBytes: stored.body.length };
  } catch (cause) {
    throw new Error(`Forecast archive failed verification at ${resort}/${filename}`, { cause });
  }
}

let reader;
export async function configuredArchivedEdition(resort, revision) {
  const configured = ['ACCOUNT_ID', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'WRANGLER_DIR'].some(key => process.env['ALPINE_R2_' + key]);
  if (!configured && process.env.ALPINE_R2_OFFLOAD !== '1') return;
  const { openR2ArchiveStore } = await import('./r2-forecast-store.mjs');
  reader ??= openR2ArchiveStore().catch(error => { reader = undefined; throw error; });
  return (await readArchivedEdition(await reader, resort, revision))?.bytes;
}

export async function closeArchivedReader() {
  const pending = reader;
  reader = undefined;
  const store = await pending;
  await store?.close();
}

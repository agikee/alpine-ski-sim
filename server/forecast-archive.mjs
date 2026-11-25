import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

const REVISION_FILE = /^([a-f0-9]{24})\.json$/;
const PREFIX = 'forecast-archive/v1';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function editionFrom(resort, filename, bytes) {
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

async function publicationFiles(root, limit) {
  const publications = [];
  const latest = new Map();
  for (const { id: resort } of RESORT_LIST) {
    const dir = join(root, resort);
    const directory = await lstat(dir).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!directory?.isDirectory()) continue;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const filename = entry.name;
      const path = join(dir, filename);
      if (filename === 'latest.json') {
        latest.set(resort, editionFrom(resort, filename, await readFile(path)));
      } else if (REVISION_FILE.test(filename)) {
        publications.push({ resort, filename, path, modified: limit ? (await lstat(path)).mtimeMs : 0 });
      }
    }
  }
  // For a limited smoke test, select recent editions before sending any remote requests.
  if (limit) publications.sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));
  return { latest, publications: limit ? publications.slice(0, limit) : publications };
}

async function verifyStored(store, key, edition) {
  const stored = await store.get(key);
  if (!stored || stored.sha256 !== edition.sha256 || stored.fetchedAtMs !== edition.fetchedAtMs ||
      !gunzipSync(stored.body).equals(edition.bytes)) {
    throw new Error(`Forecast archive failed verification at ${key}`);
  }
  return stored.body.length;
}

async function storeRevision(store, key, edition, body) {
  let existing = await store.head(key);
  if (!existing) {
    const inserted = await store.put(key, { body, sha256: edition.sha256, fetchedAtMs: edition.fetchedAtMs });
    if (inserted) return true;
    existing = await store.head(key);
  }
  if (existing?.sha256 !== edition.sha256) throw new Error(`Immutable forecast conflict at ${key}`);
  return false;
}

async function advanceLatest(store, key, edition, body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const prior = await store.head(key);
    if (prior) {
      if (!prior.etag || !Number.isSafeInteger(prior.fetchedAtMs)) throw new Error(`Missing forecast metadata at ${key}`);
      if (prior.fetchedAtMs > edition.fetchedAtMs) return 'newer';
      if (prior.fetchedAtMs === edition.fetchedAtMs) {
        if (prior.sha256 !== edition.sha256) throw new Error(`Conflicting forecasts from the same fetch at ${key}`);
        return 'unchanged';
      }
    }
    const written = await store.put(key, { body, sha256: edition.sha256, fetchedAtMs: edition.fetchedAtMs }, prior?.etag);
    if (written) return 'written';
  }
  throw new Error(`Forecast pointer changed during every retry at ${key}`);
}

// Read only the publisher's modeled-resort editions. Raw reports, station tables,
// pilot aggregates and locks never enter this job.
export async function mirrorForecastArchive(root, store, { limit } = {}) {
  const { latest, publications } = await publicationFiles(root, limit);
  const result = { verifiedEditions: 0, newEditions: 0, rawBytes: 0, compressedBytes: 0,
    latestWritten: 0, latestVerified: 0, putAttempts: 0, headRequests: 0, getRequests: 0 };
  const counted = {
    head(key) { result.headRequests++; return store.head(key); },
    get(key) { result.getRequests++; return store.get(key); },
    put(key, object, etag) { result.putAttempts++; return store.put(key, object, etag); },
  };
  for (const { resort, filename, path } of publications) {
    const edition = editionFrom(resort, filename, await readFile(path));
    const body = gzipSync(edition.bytes);
    const key = `${PREFIX}/${resort}/${filename}`;
    if (await storeRevision(counted, key, edition, body)) result.newEditions++;
    result.rawBytes += edition.bytes.length;
    result.compressedBytes += await verifyStored(counted, key, edition);
    result.verifiedEditions++;

    // Advance latest only to the local pointer observed for this run, and only
    // after the exact compressed revision is recoverable from the destination.
    const pointer = latest.get(resort);
    if (pointer?.revision === edition.revision && pointer.sha256 === edition.sha256) {
      const latestKey = `${PREFIX}/${resort}/latest.json`;
      const status = await advanceLatest(counted, latestKey, edition, body);
      if (status === 'written') result.latestWritten++;
      if (status !== 'newer') {
        try {
          await verifyStored(counted, latestKey, edition);
          result.latestVerified++;
        } catch (error) {
          // Another writer may advance latest after our write or read.
          const current = await counted.head(latestKey);
          if (!(current?.fetchedAtMs > edition.fetchedAtMs)) throw error;
        }
      }
    }
  }
  return result;
}

export function memoryForecastStore() {
  const objects = new Map();
  let version = 0;
  return {
    async head(key) {
      const { etag, sha256, fetchedAtMs } = objects.get(key) ?? {};
      return etag && { etag, sha256, fetchedAtMs };
    },
    async get(key) { return objects.get(key); },
    async put(key, object, etag) {
      if (objects.get(key)?.etag !== etag) return false;
      objects.set(key, { ...object, etag: String(++version) });
      return true;
    },
  };
}

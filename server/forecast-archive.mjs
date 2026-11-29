import { editionFrom, PREFIX, REVISION_FILE, readArchivedEdition } from './forecast-edition.mjs';
import { lstat, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';

async function publicationFiles(root, limit) {
  const publications = [];
  const latest = new Map();
  for (const { id: resort } of Object.values(SIMULATOR_REGISTRY)) {
    const dir = join(root, resort);
    const directory = await lstat(dir).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!directory?.isDirectory()) continue;
    const files = (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isFile());
    const filenames = new Set(files.map(entry => entry.name));
    for (const entry of files) {
      const filename = entry.name;
      const path = join(dir, filename);
      if (filename === 'latest.json') {
        latest.set(resort, editionFrom(resort, filename, await readFile(path)));
      } else {
        const jsonName = filename.replace(/\.br$/, '');
        if (!REVISION_FILE.test(jsonName)) continue;
        if (filename === jsonName && filenames.has(jsonName + '.br')) continue;
        publications.push({ resort, filename: jsonName, path,
          legacyPath: filename !== jsonName && filenames.has(jsonName) ? join(dir, jsonName) : undefined,
          modified: limit ? (await lstat(path)).mtimeMs : 0 });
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

async function mirrorPointer(store, resort, edition, body) {
  const key = `${PREFIX}/${resort}/latest.json`;
  const status = await advanceLatest(store, key, edition, body);
  if (status === 'newer') return status;
  try {
    await verifyStored(store, key, edition);
  } catch (error) {
    const current = await store.head(key);
    if (!(current?.fetchedAtMs > edition.fetchedAtMs)) throw error;
    return 'newer';
  }
  return status;
}

// The public publisher already has the exact latest bytes from the Mac. Only
// advance the pointer once its immutable edition has round-tripped through R2.
export async function mirrorCurrentEdition(store, resort, bytes) {
  const edition = editionFrom(resort, 'latest.json', bytes);
  if (edition.fetchedAtMs > Date.now()) throw Error('Forecast issue time is in the future');
  const body = gzipSync(bytes);
  const key = `${PREFIX}/${resort}/${edition.revision}.json`;
  await storeRevision(store, key, edition, body);
  await verifyStored(store, key, edition);
  return { revision: edition.revision, fetchedAtMs: edition.fetchedAtMs,
    pointer: await mirrorPointer(store, resort, edition, body) };
}

// Read only the publisher's modeled-resort editions. Raw reports, station tables,
// pilot aggregates and locks never enter this job.
export async function mirrorForecastArchive(root, store, { limit, verifyOffload, concurrency = 1 } = {}) {
  const { latest, publications } = await publicationFiles(root, limit);
  const result = { verifiedEditions: 0, newEditions: 0, rawBytes: 0, compressedBytes: 0,
    offloadedFiles: 0, offloadedBytes: 0, latestWritten: 0, latestVerified: 0, putAttempts: 0, headRequests: 0, getRequests: 0 };
  const counted = {
    head(key) { result.headRequests++; return store.head(key); },
    get(key) { result.getRequests++; return store.get(key); },
    put(key, object, etag) { result.putAttempts++; return store.put(key, object, etag); },
  };
  async function mirrorEdition({ resort, filename, path, legacyPath }) {
    const source = await readFile(path);
    const edition = editionFrom(resort, filename, path.endsWith('.br') ? brotliDecompressSync(source) : source);
    if (legacyPath && !edition.bytes.equals(await readFile(legacyPath))) {
      throw new Error(`Conflicting local copies of ${resort}/${filename}`);
    }
    const body = gzipSync(edition.bytes);
    const key = `${PREFIX}/${resort}/${filename}`;
    if (await storeRevision(counted, key, edition, body)) result.newEditions++;
    result.rawBytes += edition.bytes.length;
    const restored = await readArchivedEdition(counted, resort, edition.revision);
    if (!restored?.bytes.equals(edition.bytes)) throw new Error(`Forecast archive failed verification at ${key}`);
    result.compressedBytes += restored.compressedBytes;
    result.verifiedEditions++;

    // Advance latest only to the local pointer observed for this run, and only
    // after the exact compressed revision is recoverable from the destination.
    const pointer = latest.get(resort);
    if (verifyOffload && pointer && edition.fetchedAtMs < pointer.fetchedAtMs && pointer.revision !== edition.revision) {
      await verifyOffload(resort, filename, edition.bytes);
      // Publisher revisions are immutable. Recheck local bytes before discarding a redundant copy.
      for (const [file, expected] of [[path, source], [legacyPath, edition.bytes]]) {
        if (!file) continue;
        if (!(await readFile(file)).equals(expected)) throw new Error(`Edition changed during offload at ${file}`);
        await unlink(file);
        result.offloadedFiles++;
        result.offloadedBytes += expected.length;
      }
    }
    if (pointer?.revision === edition.revision && pointer.sha256 === edition.sha256) {
      const status = await mirrorPointer(counted, resort, edition, body);
      if (status === 'written') result.latestWritten++;
      if (status !== 'newer') result.latestVerified++;
    }
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Invalid archive concurrency');
  for (let start = 0; start < publications.length; start += concurrency) {
    const batch = publications.slice(start, start + concurrency);
    const results = await Promise.allSettled(batch.map(mirrorEdition));
    const failure = results.find(row => row.status === 'rejected');
    if (failure) throw failure.reason;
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

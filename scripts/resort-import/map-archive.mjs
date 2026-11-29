import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

const prefix = 'resort-sources/v1/openskidata';
const names = ['areas', 'lifts', 'runs'];
const source = 'https://www.openskidata.org/';
const exportUrl = 'https://tiles.openskimap.org/geojson/';
const blobKey = member => `${prefix}/blobs/${member.sha256}.geojson.gz`;

function manifestKey(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toJSON()?.slice(0, 10) !== date) throw new Error('Invalid snapshot date');
  return `${prefix}/${date}/manifest.json`;
}

function mapPin(snapshot) {
  const { capturedAt } = snapshot?.map ?? {};
  if (snapshot?.version !== 1 || snapshot.map?.source !== source || snapshot.map?.export !== exportUrl ||
      typeof capturedAt !== 'string' || !Number.isFinite(Date.parse(capturedAt))) {
    throw new Error('Expected a dated OpenSkiData map snapshot');
  }
  manifestKey(capturedAt.slice(0, 10));
  // Only the public map provenance belongs in this archive.
  return { version: 1, asOf: capturedAt, map: { capturedAt, source, export: exportUrl } };
}

function meter(algorithm) {
  const hash = createHash(algorithm);
  let size = 0;
  const stream = new Transform({ transform(chunk, encoding, done) {
    hash.update(chunk);
    size += chunk.length;
    done(null, chunk);
  } });
  return { stream, size: () => size, digest: encoding => hash.digest(encoding) };
}

async function readManifest(store, key) {
  const body = await store.open(key);
  if (!body) throw new Error('Missing ' + key);
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > 16_384) throw new Error('Oversize map manifest');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function recover(store, member, target) {
  const stream = await store.open(blobKey(member));
  if (!stream) throw new Error('Missing archived map ' + member.name);
  const raw = meter('sha256');
  const sink = target ? createWriteStream(target, { flags: 'wx' }) : new Writable({ write(chunk, encoding, done) { done(); } });
  await pipeline(stream, createGunzip(), raw.stream, sink);
  if (raw.size() !== member.bytes || raw.digest('hex') !== member.sha256) {
    throw new Error('Restored map differs from source: ' + member.name);
  }
}

export async function archiveMaps(store, directory) {
  const snapshot = mapPin(JSON.parse(await readFile(join(directory, 'snapshot.json'), 'utf8')));
  const key = manifestKey(snapshot.map.capturedAt.slice(0, 10));
  const stage = await mkdtemp(join(tmpdir(), 'ski-map-upload-'));
  const members = [];
  let newObjects = 0, storedBytes = 0;
  try {
    for (const name of names) {
      const raw = meter('sha256'), compressed = meter('md5');
      const gzipFile = join(stage, name + '.gz');
      const input = join(directory, name + '.geojson');
      await pipeline(createReadStream(input), raw.stream, createGzip(), compressed.stream, createWriteStream(gzipFile));
      if (!raw.size()) throw new Error('Empty map export: ' + name);
      const member = { name, sha256: raw.digest('hex'), bytes: raw.size() };
      const blob = blobKey(member);
      const existing = await store.head(blob);
      if (!existing && await store.putFile(blob, gzipFile, {
        size: compressed.size(), md5: compressed.digest('base64'), contentType: 'application/gzip',
      })) newObjects++;
      storedBytes += (existing ?? await store.head(blob)).size;
      await recover(store, member);
      members.push(member);
      await rm(gzipFile);
    }
    const manifest = Buffer.from(JSON.stringify({ snapshot, members }) + '\n');
    const file = join(stage, 'manifest.json');
    await writeFile(file, manifest);
    if (await store.putFile(key, file, { size: manifest.length, md5: createHash('md5').update(manifest).digest('base64'),
      contentType: 'application/json' })) newObjects++;
    if (!(await readManifest(store, key)).equals(manifest)) throw new Error('Conflicting map snapshot at ' + key);
    return { key, members, newObjects, storedBytes };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function restoreMaps(store, date, destination) {
  const key = manifestKey(date);
  const { snapshot, members } = JSON.parse(await readManifest(store, key));
  const pin = mapPin(snapshot);
  if (pin.map.capturedAt.slice(0, 10) !== date || !Array.isArray(members) || members.length !== names.length ||
      !members.every((m, i) => m?.name === names[i] && /^[a-f0-9]{64}$/.test(m.sha256) && Number.isSafeInteger(m.bytes) && m.bytes > 0)) {
    throw new Error('Invalid map archive manifest at ' + key);
  }
  // Publish the restored importer directory only after all three files verify.
  try { await lstat(destination); throw new Error('Restore destination already exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(destination + '.restore-');
  try {
    for (const member of members) await recover(store, member, join(stage, member.name + '.geojson'));
    await writeFile(join(stage, 'snapshot.json'), JSON.stringify(pin, null, 2) + '\n');
    await rename(stage, destination);
    return { files: members.length, restoredBytes: members.reduce((sum, m) => sum + m.bytes, 0) };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

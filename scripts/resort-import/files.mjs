import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const json = value => JSON.stringify(value, null, 2) + '\n';

export async function optionalJson(path) {
  try {
    const content = await readFile(path);
    return JSON.parse((path.endsWith('.gz') ? gunzipSync(content) : content).toString('utf8'));
  }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new Error(path + ': ' + error.message, { cause: error });
  }
}

export async function pinnedFile(path) {
  for (const candidate of [path, path + '.gz']) {
    try {
      await access(candidate);
      return candidate;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// Stage every file before touching the live paths. Restore earlier files if a rename fails.
export async function replaceFiles(files) {
  const temp = path => path + '.import-' + process.pid;
  const staged = [];
  const replaced = [];
  try {
    for (const [path, content] of files) {
      await mkdir(dirname(path), { recursive: true });
      let old;
      try { old = await readFile(path); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await writeFile(temp(path), content);
      staged.push({ path, old });
    }
    for (const { path, old } of staged) {
      await rename(temp(path), path);
      replaced.push({ path, old });
    }
  } catch (error) {
    for (const { path, old } of replaced.reverse()) {
      if (old) {
        await writeFile(temp(path), old);
        await rename(temp(path), path);
      } else {
        await rm(path);
      }
    }
    throw error;
  } finally {
    for (const path of files.keys()) await rm(temp(path), { force: true });
  }
}

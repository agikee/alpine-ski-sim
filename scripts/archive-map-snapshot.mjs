import { createReadStream } from 'node:fs';
import { copyFile, constants, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { archiveMaps, restoreMaps } from './resort-import/map-archive.mjs';
import { openR2ArchiveStore } from '../server/r2-forecast-store.mjs';

const { values } = parseArgs({ options: { snapshot: { type: 'string' }, cloud: { type: 'boolean' },
  restore: { type: 'string' }, output: { type: 'string' } } });
let scratch, store;
try {
  if (Boolean(values.snapshot) === Boolean(values.restore) || Boolean(values.output) !== Boolean(values.restore) ||
      (values.restore && !values.cloud)) throw new Error('Use --snapshot DIR [--cloud], or --cloud --restore YYYY-MM-DD --output NEW_DIR.');
  if (values.cloud) {
    store = await openR2ArchiveStore();
  } else {
    scratch = await mkdtemp(join(tmpdir(), 'ski-map-replay-'));
    store = {
      async head(key) {
        try { return await stat(join(scratch, key)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      },
      async putFile(key, file) {
        const path = join(scratch, key);
        await mkdir(dirname(path), { recursive: true });
        try { await copyFile(file, path, constants.COPYFILE_EXCL); return true; }
        catch (error) { if (error.code === 'EEXIST') return false; throw error; }
      },
      async open(key) { if (await this.head(key)) return createReadStream(join(scratch, key)); },
    };
  }
  if (values.restore) {
    console.log(JSON.stringify(await restoreMaps(store, values.restore, resolve(values.output))));
  } else {
    const result = await archiveMaps(store, resolve(values.snapshot));
    const date = result.key.split('/').at(-2);
    const replay = scratch && await restoreMaps(store, date, join(scratch, 'restored'));
    console.log(JSON.stringify({ target: scratch ? 'local replay' : 'private R2', ...result, replay }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await store?.close?.();
  if (scratch) await rm(scratch, { recursive: true, force: true });
}

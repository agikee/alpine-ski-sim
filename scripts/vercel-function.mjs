import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeVercelFunction(output, name, handler, entry, scheduled = false) {
  const dir = join(output, 'functions', name + '.func');
  await mkdir(dir, { recursive: true });
  await build({
    stdin: { contents: `export { ${handler} as default } from ${JSON.stringify(entry)};`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', target: 'node24', format: 'esm', outfile: join(dir, 'index.mjs'),
    banner: { js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);' },
  });
  const config = { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', maxDuration: 45,
    ...(scheduled ? { experimentalTriggers: [{ type: 'schedule/v1beta' }] } : {}),
  };
  await writeFile(join(dir, '.vc-config.json'), JSON.stringify(config));
}

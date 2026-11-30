import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function writeVercelFunction(output, name, handler, entry, scheduled = false) {
  const dir = join(output, 'functions', name + '.func');
  const bundle = join(dir, 'index.mjs');
  await mkdir(dir, { recursive: true });
  await build({
    stdin: { contents: `export { ${handler} as default } from ${JSON.stringify(entry)};`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', target: 'node24', format: 'esm', outfile: bundle,
    banner: { js: 'const require = process.getBuiltinModule("node:module").createRequire(import.meta.url);' },
  });
  const entrypoint = await import(pathToFileURL(bundle).href);
  if (typeof entrypoint.default !== 'function') throw new Error(`Missing Vercel handler for ${name}`);
  const config = { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', maxDuration: 45,
    ...(scheduled ? { experimentalTriggers: [{ type: 'schedule/v1beta' }] } : {}),
  };
  await writeFile(join(dir, '.vc-config.json'), JSON.stringify(config));
}

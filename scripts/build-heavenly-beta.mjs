import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const stage = process.argv[2];
if (!stage) throw new Error('Provide a fresh Vercel staging directory.');
const output = resolve(stage, '.vercel/output');
await mkdir(resolve(stage, '.vercel'), { recursive: true });
await mkdir(output);
execFileSync('pnpm', ['exec', 'vite', 'build', '--mode', 'heavenly-beta', '--outDir', join(output, 'static')], { stdio: 'inherit' });

const functions = [
  ['api/heavenly-weather', 'betaWeatherHandler', false],
  ['api/trail-reports', 'betaReportHandler', false],
  ['_vercel/heavenly-publish', 'publishBetaHandler', true],
];
await Promise.all(functions.map(async ([name, handler, scheduled]) => {
  const dir = join(output, 'functions', name + '.func');
  await mkdir(dir, { recursive: true });
  await build({
    stdin: { contents: `export { ${handler} as default } from "./server/heavenly-beta-http.mjs";`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', target: 'node24', format: 'esm', outfile: join(dir, 'index.mjs'),
    banner: { js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);' },
  });
  const config = { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', maxDuration: 45,
    ...(scheduled ? { experimentalTriggers: [{ type: 'schedule/v1beta' }] } : {}),
  };
  await writeFile(join(dir, '.vc-config.json'), JSON.stringify(config));
}));
await writeFile(join(output, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '^/$', dest: '/index.html' },
    { src: '^/forecasts/heavenly-tahoe/(latest|[a-f0-9]{24})\\.json$', dest: '/api/heavenly-weather?edition=$1' },
    { handle: 'filesystem' },
  ],
  schedules: {
    'heavenly-publish': {
      schedule: '*/15 5-18 * * *', timezone: 'America/Los_Angeles', function: '_vercel/heavenly-publish',
    },
  },
}, null, 2) + '\n');

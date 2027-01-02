import { buildPublicMaps } from './build-public-maps.mjs';
import { writeVercelFunction } from './vercel-function.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const stage = process.argv[2];
if (!stage) throw new Error('Provide a fresh Vercel staging directory.');
if (!process.env.ALPINE_REPORT_BACKEND_ORIGIN) throw new Error('Set ALPINE_REPORT_BACKEND_ORIGIN to the separate HTTPS reporting backend.');
const backend = new URL(process.env.ALPINE_REPORT_BACKEND_ORIGIN);
if (backend.protocol !== 'https:' || backend.username || backend.password || backend.href !== backend.origin + '/') {
  throw new Error('ALPINE_REPORT_BACKEND_ORIGIN must be an HTTPS origin.');
}
const output = resolve(stage, '.vercel/output');
await mkdir(resolve(stage, '.vercel'), { recursive: true });
await mkdir(output);
await buildPublicMaps(join(output, 'static'));

const functions = [
  ['api/heavenly-weather', 'betaWeatherHandler', false],
  ['_vercel/heavenly-publish', 'publishBetaHandler', true],
];
await Promise.all(functions.map(([name, handler, scheduled]) =>
  writeVercelFunction(output, name, handler, './server/heavenly-beta-http.mjs', scheduled)));
await writeVercelFunction(output, 'api/mapped-weather', 'mappedWeatherHandler', './server/public-mapped-forecasts.mjs');
const healthFunctions = [
  ['api/health', 'healthHandler', false],
  ['api/model-status', 'modelStatusHandler', false],
];
const cronFunctions = [
  ['_vercel/mapped-publish', 'mappedPublishHandler', true],
  ['_vercel/feedback-nightly', 'nightlyCalibrationHandler', true],
];
await Promise.all([
  ...healthFunctions.map(([name, handler, scheduled]) =>
    writeVercelFunction(output, name, handler, './server/system-health.mjs', scheduled)),
  ...cronFunctions.map(([name, handler, scheduled]) =>
    writeVercelFunction(output, name, handler, './server/cloud-crons.mjs', scheduled)),
]);
await writeFile(join(output, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '^/assets/.*$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/(?:index\\.html)?$', headers: { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin' }, continue: true },
    { src: '^/$', dest: '/index.html' },
    { src: '^/status$', headers: { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin' }, dest: '/status.html' },
    { src: '^/api/health$', dest: '/api/health' },
    { src: '^/api/model-status$', dest: '/api/model-status' },
    { src: '^/forecasts/heavenly-tahoe/(latest|[a-f0-9]{24})\\.json$', dest: '/api/heavenly-weather?edition=$1' },
    { src: '^/forecasts/([a-z0-9-]+)/(latest|[a-f0-9]{24})\\.json$', dest: '/api/mapped-weather?resort=$1&edition=$2' },
    ...['/api/report-auth', '/api/auth/google/start', '/api/auth/google/callback', '/api/trail-reports']
      .map(path => ({ src: '^' + path + '$', dest: backend.origin + path })),
    { handle: 'filesystem' },
  ],
  schedules: {
    'heavenly-publish': {
      schedule: '*/15 * * * *', timezone: 'America/Los_Angeles', function: '_vercel/heavenly-publish',
    },
    'mapped-publish': {
      schedule: '*/15 * * * *', timezone: 'UTC', function: '_vercel/mapped-publish',
    },
    'feedback-nightly': {
      schedule: '15 8 * * *', timezone: 'UTC', function: '_vercel/feedback-nightly',
    },
  },
}, null, 2) + '\n');

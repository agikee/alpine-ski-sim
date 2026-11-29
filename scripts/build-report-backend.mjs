import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { writeVercelFunction } from './vercel-function.mjs';

const stage = process.argv[2];
if (!stage) throw new Error('Provide a fresh Vercel staging directory for the reporting backend.');
const output = resolve(stage, '.vercel/output');
await mkdir(resolve(stage, '.vercel'), { recursive: true });
await mkdir(output);
const auth = ['api/report-auth', 'api/auth/google/start', 'api/auth/google/callback'];
await Promise.all([
  ...auth.map(name => writeVercelFunction(output, name, 'googleAuthHandler', './server/report-auth.mjs')),
  writeVercelFunction(output, 'api/trail-reports', 'betaReportHandler', './server/heavenly-beta-http.mjs'),
]);
await writeFile(join(output, 'config.json'), JSON.stringify({ version: 3, routes: [{ handle: 'filesystem' }] }) + '\n');

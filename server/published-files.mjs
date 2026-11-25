import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const forecastDirectory = () => process.env.ALPINE_FORECAST_DIR || join(homedir(), '.alpine-ski-sim', 'public-forecasts');
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

export async function writeJson(dir, name, value) {
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, join(dir, name));
}

export function publishedFiles(root = forecastDirectory()) {
  return async (req, res, next) => {
    const path = req.url?.split('?')[0] ?? '';
    const pilot = path === '/api/forecast-pilot';
    if (!pilot && !path.startsWith('/forecasts/')) return next();
    const file = path.slice('/forecasts/'.length);
    const valid = /^(?:[a-z0-9-]+\/(?:latest|[a-f0-9]{24})|weather\/[a-z0-9-]+)\.json$/.test(file);
    if (!pilot && !valid) { res.writeHead(404); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
    try {
      const bytes = await readFile(join(root, pilot ? 'pilot.json' : file));
      const immutable = /\/[a-f0-9]{24}\.json$/.test(file);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=60, s-maxage=60',
        'Content-Length': bytes.length });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      const pending = pilot || path.endsWith('/latest.json') || path.startsWith('/forecasts/weather/');
      const status = error.code === 'ENOENT' && !pending ? 404 : 503;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '60' });
      res.end(JSON.stringify({ error: 'Forecast publication unavailable' }));
    }
  };
}

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configuredArchivedEdition } from './forecast-edition.mjs';
import mapped from '../config/mapped-resorts.json' with { type: 'json' };
import importedResorts from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { homedir } from 'node:os';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

export const forecastDirectory = () => process.env.ALPINE_FORECAST_DIR || join(homedir(), '.alpine-ski-sim', 'public-forecasts');
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const brotliOptions = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };

export async function writeJson(dir, name, value) {
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  const json = JSON.stringify(value);
  try {
    const bytes = name.endsWith('.br') ? brotliCompressSync(json, brotliOptions) : json;
    await writeFile(temp, bytes);
    await rename(temp, join(dir, name));
  } finally {
    await rm(temp, { force: true });
  }
}

// The public edition URL is the same for legacy JSON and compressed editions.
async function readEdition(path) {
  try { return brotliDecompressSync(await readFile(path + '.br')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return readFile(path);
}

export function publishedFiles(root = forecastDirectory(), archived = configuredArchivedEdition, onDemand) {
  return async (req, res, next) => {
    const path = req.url?.split('?')[0] ?? '';
    const pilot = path === '/api/forecast-pilot';
    if (!pilot && !path.startsWith('/forecasts/')) return next();
    const file = path.slice('/forecasts/'.length);
    const valid = /^(?:[a-z0-9-]+\/(?:latest|[a-f0-9]{24})|weather\/[a-z0-9-]+)\.json$/.test(file);
    if (!pilot && !valid) { res.writeHead(404); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
    try {
      const revision = /^([a-z0-9-]+)\/([a-f0-9]{24})\.json$/.exec(file);
      const immutable = Boolean(revision && revision[1] !== 'weather');
      const target = join(root, pilot ? 'pilot.json' : file);
      let bytes;
      const probe = req.headers?.['x-alpine-archive-check'];
      if (probe) {
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
        if (!immutable || !local || !/^[a-f0-9]{32}$/.test(probe) ||
            probe !== await readFile(join(root, '.offload-check'), 'utf8').catch(() => '')) {
          res.writeHead(403, { 'Cache-Control': 'no-store' }); res.end(); return;
        }
      }
      const selected = /^([a-z0-9-]+)\/latest\.json$/.exec(file)?.[1];
      if (!probe && selected && req.method === 'GET' && onDemand && Object.hasOwn(mapped.areas, selected) && !importedResorts[selected]?.profile) {
        bytes = await onDemand(selected);
        if (!bytes) throw Object.assign(new Error('Awaiting mapped forecast'), { code: 'ENOENT' });
      }
      if (!probe && !bytes) {
        try { bytes = immutable ? await readEdition(target) : await readFile(target); }
        catch (error) { if (!immutable || error.code !== 'ENOENT') throw error; }
      }
      if (!bytes) {
        const [, resort, id] = revision;
        if ((Object.hasOwn(importedResorts, resort) && importedResorts[resort].profile) || Object.hasOwn(mapped.areas, resort)) bytes = await archived(resort, id);
        if (!bytes) throw Object.assign(new Error('Missing edition'), { code: 'ENOENT' });
      }
      const cache = immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=60, s-maxage=60';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': probe ? 'no-store' : cache,
        ...(probe ? { 'X-Alpine-Archive': 'verified' } : {}),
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

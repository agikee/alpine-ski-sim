import { gzipSync, gunzipSync } from 'node:zlib';
import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { openPostgresFeedbackStore } from './feedback-postgres.mjs';

// The Mac has already verified these bytes against the permanent R2 edition.
// Rotate only the serving copies. Holding the resort lock makes retries and
// overlapping publishers safe without replacing a newer public issue.
export async function cachePublicEdition(db, resort, edition, bytes) {
  if (!resorts.includes(resort)) throw Error('Resort is outside public forecast coverage');
  return db.transaction(async client => {
    const { rows: [last] } = await client.query(
      'SELECT slot, revision, fetched_at FROM public_mapped_forecasts WHERE resort=$1 ORDER BY fetched_at DESC LIMIT 1', [resort]);
    if (last && Number(last.fetched_at) >= edition.fetchedAtMs) {
      if (Number(last.fetched_at) === edition.fetchedAtMs && last.revision !== edition.revision) throw Error('Conflicting public forecast');
      return false;
    }
    const slot = last ? (last.slot + 1) % 48 : 0;
    await client.query(`INSERT INTO public_mapped_forecasts (resort,slot,revision,fetched_at,payload)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (resort,slot) DO UPDATE SET revision=excluded.revision,
      fetched_at=excluded.fetched_at, payload=excluded.payload`, [resort, slot, edition.revision, edition.fetchedAtMs, gzipSync(bytes)]);
    return true;
  }, { lock: 'public-forecast-' + resort });
}

let pooledReadDbPromise;
let pooledReadDbUrl;

async function getPooledReadDb() {
  const url = process.env.ALPINE_BETA_DATABASE_URL;
  if (!pooledReadDbPromise || pooledReadDbUrl !== url) {
    pooledReadDbUrl = url;
    pooledReadDbPromise = openPostgresFeedbackStore(url, { initialize: false }).catch((err) => {
      pooledReadDbPromise = undefined;
      throw err;
    });
  }
  return pooledReadDbPromise;
}

export async function readPublicEdition(resort, edition) {
  const db = await getPooledReadDb();
  const latest = edition === 'latest';
  const { rows: [row] } = await db.query('SELECT revision,payload FROM public_mapped_forecasts WHERE resort=$1 ' +
    (latest ? 'ORDER BY fetched_at DESC LIMIT 1' : 'AND revision=$2'), latest ? [resort] : [resort, edition]);
  return row && { revision: row.revision, bytes: gunzipSync(row.payload) };
}

const LATEST_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  return String(ifNoneMatch)
    .split(',')
    .some(tag => tag.trim().replace(/^W\//, '') === etag);
}

export async function mappedWeatherHandler(req, res, read = readPublicEdition) {
  const error = (status, extra = {}) => { res.writeHead(status, { 'Cache-Control': 'no-store', ...extra }); res.end(); };
  if (!['GET', 'HEAD'].includes(req.method)) return error(405, { Allow: 'GET, HEAD' });
  const url = new URL(req.url, 'https://forecast.invalid');
  const path = /^\/forecasts\/([a-z0-9-]+)\/(latest|[a-f0-9]{24})\.json$/.exec(url.pathname);
  // Redirect unexpected query strings on canonical /forecasts/* paths so random params cannot bypass CDN caching.
  if (path) {
    for (const key of url.searchParams.keys()) {
      if (key !== 'resort' && key !== 'edition') {
        res.writeHead(308, { Location: url.pathname, 'Cache-Control': 'public, max-age=3600' });
        res.end();
        return;
      }
    }
  }
  const resort = path?.[1] ?? url.searchParams.get('resort'), edition = path?.[2] ?? url.searchParams.get('edition');
  if (!resorts.includes(resort) || !/^(?:latest|[a-f0-9]{24})$/.test(edition ?? '')) return error(404);
  try {
    const record = await read(resort, edition);
    if (!record) return error(edition === 'latest' ? 503 : 404);
    const cache = edition === 'latest' ? LATEST_CACHE_CONTROL : IMMUTABLE_CACHE_CONTROL;
    const etag = '"' + record.revision + '"';
    if (etagMatches(req.headers?.['if-none-match'], etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': record.bytes.length,
      ETag: etag, 'Cache-Control': cache });
    res.end(req.method === 'HEAD' ? undefined : record.bytes);
  } catch (err) {
    console.error('Public forecast read unavailable', err.code ?? err.name);
    error(503);
  }
}

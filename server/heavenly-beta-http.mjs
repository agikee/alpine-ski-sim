import { configuredArchivedEdition } from './forecast-edition.mjs';
import { openPostgresFeedbackStore } from './feedback-postgres.mjs';
import { receiveReport, reporterVoteId } from './feedback-api.mjs';
import { googleReportAuth } from './report-auth.mjs';
import { readBetaForecastRecord, refreshHeavenlyBeta } from './heavenly-beta.mjs';

const noStore = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const LATEST_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
function reply(res, status, body, headers = {}) {
  res.writeHead(status, { ...noStore, ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  return String(ifNoneMatch)
    .split(',')
    .some(tag => tag.trim().replace(/^W\//, '') === etag);
}

let pooledBetaDbPromise;
let pooledBetaDbUrl;

async function getPooledBetaDb() {
  const url = process.env.ALPINE_BETA_DATABASE_URL;
  if (!pooledBetaDbPromise || pooledBetaDbUrl !== url) {
    pooledBetaDbUrl = url;
    pooledBetaDbPromise = openPostgresFeedbackStore(url, { initialize: false }).catch((err) => {
      pooledBetaDbPromise = undefined;
      throw err;
    });
  }
  return pooledBetaDbPromise;
}

async function withBetaStore(run) {
  const db = await openPostgresFeedbackStore(process.env.ALPINE_BETA_DATABASE_URL, { initialize: false });
  try { return await run(db); }
  finally { await db.close(); }
}

async function defaultBetaRead(edition) {
  const db = await getPooledBetaDb();
  const current = await readBetaForecastRecord(db, edition);
  if (current) return current;
  if (edition === 'latest') return undefined;
  const archived = await configuredArchivedEdition('heavenly-tahoe', edition);
  return archived ? { revision: edition, bytes: archived } : undefined;
}

export async function betaWeatherHandler(req, res, read = defaultBetaRead) {
  if (!['GET', 'HEAD'].includes(req.method)) return reply(res, 405, undefined, { Allow: 'GET, HEAD' });
  const url = new URL(req.url, 'https://forecast.invalid');
  const pathMatch = /^\/forecasts\/heavenly-tahoe\/(latest|[a-f0-9]{24})\.json$/.exec(url.pathname);
  if (pathMatch) {
    for (const key of url.searchParams.keys()) {
      if (key !== 'edition') {
        res.writeHead(308, { Location: url.pathname, 'Cache-Control': 'public, max-age=3600' });
        res.end();
        return;
      }
    }
  }
  const edition = pathMatch?.[1] ?? url.searchParams.get('edition');
  if (!edition || !/^(?:latest|[a-f0-9]{24})$/.test(edition)) return reply(res, 404);
  try {
    const record = await read(edition);
    if (!record?.bytes) return reply(res, edition === 'latest' ? 503 : 404, { error: 'Forecast edition unavailable.' });
    const cache = edition === 'latest' ? LATEST_CACHE_CONTROL : IMMUTABLE_CACHE_CONTROL;
    const etag = record.revision ? '"' + record.revision + '"' : undefined;
    if (etag && etagMatches(req.headers?.['if-none-match'], etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
      res.end();
      return;
    }
    const headers = { 'Content-Type': noStore['Content-Type'], 'Cache-Control': cache, 'Content-Length': record.bytes.length };
    if (etag) headers.ETag = etag;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : record.bytes);
  } catch (error) {
    console.error('Heavenly forecast read unavailable', error.code ?? error.name);
    reply(res, 503, { error: 'Forecast edition unavailable.' });
  }
}

export async function betaReportHandler(req, res, auth = googleReportAuth(), storeRunner = withBetaStore) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Submit reports with POST.' }, { Allow: 'POST' });
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(res, 415, { error: 'Expected a JSON report.' });
  const identity = await auth.identity(req);
  if (identity.status !== 200) return reply(res, identity.status, { error: identity.error, code: identity.code });
  if (Number(req.headers['content-length']) > 2048) return reply(res, 413, { error: 'Report too large.' });
  let payload;
  try {
    let body = '';
    for await (const chunk of req) {
      if (Buffer.byteLength(body) + chunk.length > 2048) return reply(res, 413, { error: 'Report too large.' });
      body += chunk;
    }
    payload = JSON.parse(body);
  } catch { return reply(res, 400, { error: 'Invalid report.' }); }
  try {
    const id = reporterVoteId(identity.subject, payload);
    const { status, ...result } = await storeRunner(db => receiveReport(db, { ...payload, id }));
    reply(res, status, result);
  } catch (error) {
    console.error('Trail report storage unavailable', error.code ?? error.name);
    reply(res, 503, { error: 'Reports are temporarily unavailable. Please try again.' });
  }
}

export async function publishBetaHandler(_req, res) {
  try {
    const result = await withBetaStore(db => refreshHeavenlyBeta(db));
    console.info('Heavenly publication', result);
    reply(res, 200, result);
  } catch (error) {
    console.error('Heavenly publication failed', error.code ?? error.message);
    reply(res, 503, { error: 'Heavenly forecast update failed.' });
  }
}

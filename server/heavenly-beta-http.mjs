import { configuredArchivedEdition } from './forecast-edition.mjs';
import { openPostgresFeedbackStore } from './feedback-postgres.mjs';
import { googleReportAuth } from './report-auth.mjs';
import { readBetaForecast, receiveBetaReport, refreshHeavenlyBeta } from './heavenly-beta.mjs';

const noStore = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
function reply(res, status, body, headers = {}) {
  res.writeHead(status, { ...noStore, ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

async function withBetaStore(run) {
  const db = await openPostgresFeedbackStore(process.env.ALPINE_BETA_DATABASE_URL, { initialize: false });
  try { return await run(db); }
  finally { await db.close(); }
}

export async function betaWeatherHandler(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return reply(res, 405, undefined, { Allow: 'GET, HEAD' });
  const url = new URL(req.url, 'https://forecast.invalid');
  const edition = url.pathname.match(/^\/forecasts\/heavenly-tahoe\/(latest|[a-f0-9]{24})\.json$/)?.[1]
    ?? url.searchParams.get('edition');
  if (!edition || !/^(?:latest|[a-f0-9]{24})$/.test(edition)) return reply(res, 404);
  try {
    const current = await withBetaStore(db => readBetaForecast(db, edition));
    const bytes = current ?? (edition === 'latest' ? undefined : await configuredArchivedEdition('heavenly-tahoe', edition));
    if (!bytes) return reply(res, edition === 'latest' ? 503 : 404, { error: 'Forecast edition unavailable.' });
    const cache = edition === 'latest' ? 'public, max-age=30, s-maxage=60' : 'public, max-age=31536000, immutable';
    res.writeHead(200, { 'Content-Type': noStore['Content-Type'], 'Cache-Control': cache, 'Content-Length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch (error) {
    console.error('Heavenly forecast read unavailable', error.code ?? error.name);
    reply(res, 503, { error: 'Forecast edition unavailable.' });
  }
}

export async function betaReportHandler(req, res, auth = googleReportAuth()) {
  if (req.method !== 'POST') return reply(res, 405, { error: 'Submit reports with POST.' }, { Allow: 'POST' });
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(res, 415, { error: 'Expected a JSON report.' });
  const identity = await auth.identity(req);
  if (identity.status !== 200) return reply(res, identity.status, { error: identity.error, code: identity.code });
  const code = req.headers['x-heavenly-invite'];
  if (typeof code !== 'string') return reply(res, 403, { error: 'Enter a valid Heavenly beta invite code.' });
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
    const hashes = (process.env.ALPINE_BETA_INVITE_HASHES ?? '').split(',');
    const { status, ...result } = await withBetaStore(db => receiveBetaReport(db, payload, code, hashes));
    reply(res, status, result);
  } catch (error) {
    console.error('Heavenly report storage unavailable', error.code ?? error.name);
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

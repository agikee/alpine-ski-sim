import { createServer } from 'node:http';
import { closeArchivedReader } from './forecast-edition.mjs';
import { mappedForecastReader } from './mapped-forecast.mjs';
import { forecastDirectory, publishedFiles } from './published-files.mjs';
import { feedbackMiddleware, reportPath } from './feedback-api.mjs';
import { googleReportAuth, isReportAuthPath } from './report-auth.mjs';
import { betaReportHandler } from './heavenly-beta-http.mjs';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { scheduleFeedbackMaintenance } from './forecast-schedule.mjs';
import { healthHandler, modelStatusHandler } from './system-health.mjs';

const mode = process.env.ALPINE_REPORT_MODE || (process.env.NODE_ENV === 'production' ? 'heavenly-beta' : 'local');
if (!['local', 'heavenly-beta'].includes(mode)) throw new Error('Unknown ALPINE_REPORT_MODE.');
const auth = googleReportAuth();
let db, stopSchedule;
const getDb = () => (db ??= openConfiguredFeedbackStore().catch((err) => { db = undefined; throw err; }));
const handler = feedbackMiddleware(getDb, auth);
const publications = publishedFiles(forecastDirectory(), undefined, mappedForecastReader(forecastDirectory()));
const server = createServer(async (req, res) => {
  const missing = () => { res.writeHead(404); res.end(); };
  try {
    const path = req.url?.split('?')[0];
    if (path === '/api/health') return await healthHandler(req, res, () => getDb().catch(() => null));
    if (path === '/api/model-status') return await modelStatusHandler(req, res, () => getDb().catch(() => null));
    if (mode === 'heavenly-beta') {
      if (isReportAuthPath(path)) return await auth.handle(req, res);
      if (path === reportPath) return await betaReportHandler(req, res, auth);
      return missing();
    }
    await publications(req, res, () => handler(req, res, missing));
  } catch {
    if (!res.headersSent) res.writeHead(503, { 'Cache-Control': 'no-store' });
    res.end();
  }
});
const port = Number(process.env.ALPINE_FEEDBACK_PORT || process.env.PORT || 5191);
server.listen(port, process.env.ALPINE_FEEDBACK_HOST || '127.0.0.1', () => {
  if (mode === 'local') stopSchedule = scheduleFeedbackMaintenance();
});
function shutdown() {
  stopSchedule?.();
  server.close(() => { void Promise.allSettled([db?.then(store => store.close()), closeArchivedReader()]); });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

import { openPostgresFeedbackStore } from './feedback-postgres.mjs';
import { runNightlyCloudCalibration } from './cloud-calibration.mjs';
import { refreshCloudMappedBatch } from './cloud-mapped-publisher.mjs';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function replyJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

async function withWriteDb(run) {
  const url = process.env.ALPINE_BETA_DATABASE_URL;
  if (!url) throw new Error('ALPINE_BETA_DATABASE_URL is not configured.');
  const db = await openPostgresFeedbackStore(url, { initialize: false });
  try {
    return await run(db);
  } finally {
    await db.close();
  }
}

export async function mappedPublishHandler(_req, res, runner = withWriteDb) {
  try {
    const result = await runner((db) => refreshCloudMappedBatch(db));
    console.info('Cloud mapped forecast refresh', {
      attempted: result.attempted,
      refreshed: result.refreshed,
      failed: result.failed,
      skippedFresh: result.skippedFresh,
      activeCalibrationVersion: result.activeCalibrationVersion,
    });
    replyJson(res, 200, result);
  } catch (error) {
    console.error('Cloud mapped forecast refresh failed', error.code ?? error.message);
    replyJson(res, 503, { error: 'Mapped forecast refresh failed.' });
  }
}

export async function nightlyCalibrationHandler(_req, res, runner = withWriteDb) {
  try {
    const result = await runner((db) => runNightlyCloudCalibration(db));
    console.info('Nightly cloud calibration', result);
    replyJson(res, 200, result);
  } catch (error) {
    console.error('Nightly cloud calibration failed', error.code ?? error.message);
    replyJson(res, 503, { error: 'Nightly calibration run failed.' });
  }
}

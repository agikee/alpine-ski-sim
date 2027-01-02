import { openPostgresFeedbackStore } from './feedback-postgres.mjs';
import { runNightlyCloudCalibration } from './cloud-calibration.mjs';
import { refreshCloudMappedBatch } from './cloud-mapped-publisher.mjs';
import { runNightlyStationBiasCalibration } from './station-bias-calibration.mjs';
import { collectStationObservations } from './station-observations.mjs';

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
    const result = await runner(async (db) => {
      const now = new Date();
      let stationIngest = { status: 'skipped' };
      try {
        // Refresh ground-truth mountain weather gauges in Neon so cloud learning stays autonomous even without a Mac.
        const stored = await Promise.race([
          collectStationObservations(db, now),
          new Promise((_, reject) => setTimeout(() => reject(new Error('station-ingest-timeout')), 22_000)),
        ]);
        stationIngest = { status: 'ok', ...stored };
      } catch (err) {
        stationIngest = { status: 'partial-or-skipped', reason: err?.message ?? 'unavailable' };
      }

      const [stationBias, trailSurface] = await Promise.allSettled([
        runNightlyStationBiasCalibration(db, { now }),
        runNightlyCloudCalibration(db, { now }),
      ]);
      return {
        ranAt: now.toISOString(),
        stationIngest,
        stationBias: stationBias.status === 'fulfilled'
          ? stationBias.value
          : { error: stationBias.reason?.message ?? 'failed' },
        trailSurface: trailSurface.status === 'fulfilled'
          ? trailSurface.value
          : { error: trailSurface.reason?.message ?? 'failed' },
      };
    });
    console.info('Nightly cloud calibration', result);
    replyJson(res, 200, result);
  } catch (error) {
    console.error('Nightly cloud calibration failed', error.code ?? error.message);
    replyJson(res, 503, { error: 'Nightly calibration run failed.' });
  }
}

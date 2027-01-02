import { afterEach, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import {
  buildModelStatusReport,
  readActiveCloudCalibration,
  runNightlyCloudCalibration,
} from '../server/cloud-calibration.mjs';
import { inspectPublicMappedFleet, selectCloudRefreshBatch } from '../server/fleet-health.mjs';
import { refreshCloudMappedBatch } from '../server/cloud-mapped-publisher.mjs';
import { buildSystemHealthReport, healthHandler, modelStatusHandler } from '../server/system-health.mjs';
import {
  applyRuntimeCalibration,
  getActiveCalibration,
  isValidCalibrationModel,
  predictTrailSurface,
  resetRuntimeCalibrationForTest,
} from '../src/sim/surfaceCalibration.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';

afterEach(() => {
  resetRuntimeCalibrationForTest();
});

const baseInputs = (hour) => ({
  temp: -2,
  wetness: hour === 8 ? 0 : 0.075,
  powder: 0,
  crust: 0,
  ice: 0,
  mogulM: 0,
  corduroy: 0.7,
});

function mockResponse() {
  let status = 0;
  let headers = {};
  let body = '';
  return {
    writeHead(code, hdrs = {}) { status = code; headers = hdrs; },
    end(chunk = '') { body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'); },
    get status() { return status; },
    get headers() { return headers; },
    json() { return body ? JSON.parse(body) : null; },
  };
}

describe('Self-improving runtime calibration and validation guards', () => {
  it('enforces strict physics bounds and monotonic versions on runtime promotion', () => {
    expect(isValidCalibrationModel({ version: 2, validatedThrough: '2026-01-01', scales: { wetness: 1.08, powder: 1, ice: 1 } })).toBe(true);
    expect(isValidCalibrationModel({ version: 2, validatedThrough: '2026-01-01', scales: { wetness: 2.5, powder: 1, ice: 1 } })).toBe(false);
    expect(isValidCalibrationModel({ version: 2, validatedThrough: '2026-01-01', scales: { wetness: 0.2, powder: 1, ice: 1 } })).toBe(false);

    expect(predictTrailSurface(baseInputs(9)).surface).toBe('Corduroy');
    expect(applyRuntimeCalibration({ version: 1, validatedThrough: '2026-01-01', scales: { wetness: 1.16, powder: 1, ice: 1 } })).toBe(false);
    expect(applyRuntimeCalibration({ version: 2, validatedThrough: '2026-01-01', scales: { wetness: 1.08, powder: 1, ice: 1 } })).toBe(true);
    expect(getActiveCalibration().version).toBe(2);
    expect(predictTrailSurface(baseInputs(9)).surface).toBe('Spring Corn');

    // Reject downgrade after promotion
    expect(applyRuntimeCalibration({ version: 2, validatedThrough: '2026-01-02', scales: { wetness: 1, powder: 1, ice: 1 } })).toBe(false);
  });

  it('runs autonomous nightly cloud calibration, promotes verified improvements, and serves model-status', async () => {
    const db = openFeedbackStore(':memory:');
    try {
      const home = 'heavenly-tahoe';
      const heldOut = 'furano-jp';
      const trails = {
        [home]: (await loadBakedSectorSpec(home)).trails[0].id,
        [heldOut]: (await loadBakedSectorSpec(heldOut)).trails[0].id,
      };

      const initial = await runNightlyCloudCalibration(db, { now: new Date('2025-02-02T09:00:00Z') });
      expect(initial.promoted).toBe(false);
      expect(initial.status).toBe('waiting-for-evidence');

      // Seed 6 days of verified home resort + 2 days of held-out resort observations
      let voteNum = 0;
      const seedResort = (resortId, fromDay, toDay) => {
        for (let day = fromDay; day <= toDay; day++) {
          const date = `2025-02-${String(day).padStart(2, '0')}`;
          const capturedAt = new Date(Date.parse(date) - 86_400_000).toISOString();
          for (let hour = 8; hour < 13; hour++) {
            const surface = hour === 8 ? 'groomed' : 'soft';
            const payload = JSON.stringify({
              inputs: baseInputs(hour),
              surface: 'Corduroy',
              baseline: 'firm',
              modelVersion: 'self-improve/1',
              publicationRevision: 'rev-1',
            });
            db.prepare('INSERT OR IGNORE INTO forecasts VALUES (?,?,?,?,?,?)')
              .run(resortId, trails[resortId], date, hour, capturedAt, payload);
            voteNum++;
            const id = `00000000-0000-4000-8000-${String(voteNum).padStart(12, '0')}`;
            db.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)')
              .run(id, resortId, trails[resortId], date, hour, surface);
          }
        }
      };
      seedResort(home, 1, 6);
      seedResort(heldOut, 5, 6);

      const promoted = await runNightlyCloudCalibration(db, {
        now: new Date('2025-02-07T09:00:00Z'),
        throughSkiDate: '2025-02-06',
      });
      expect(promoted.promoted).toBe(true);
      expect(promoted.status).toBe('promoted');
      expect(promoted.activeVersion).toBe(2);
      expect(promoted.scales).toEqual({ wetness: 1.08, powder: 1, ice: 1 });

      const active = await readActiveCloudCalibration(db);
      expect(active.source).toBe('cloud-promoted');
      expect(active.version).toBe(2);
      expect(active.candidateId).toMatch(/^[a-f0-9]{64}$/);

      // Re-running same closed day reuses cleanly without duplicate promotion
      const rerun = await runNightlyCloudCalibration(db, { now: new Date('2025-02-07T09:30:00Z') });
      expect(rerun.reused).toBe(true);
      expect(rerun.promoted).toBe(false);
      expect(rerun.activeVersion).toBe(2);

      // /api/model-status reflects auto-calibrated state and live counts
      const statusReport = await buildModelStatusReport(db, { now: new Date('2025-02-07T10:00:00Z') });
      expect(statusReport.activeCalibration.version).toBe(2);
      expect(statusReport.activeCalibration.source).toBe('cloud-promoted');
      expect(statusReport.learning.status).toBe('auto-calibrated');
      expect(statusReport.learning.receivedReports).toBe(40);
      expect(statusReport.learning.asIssuedAccuracy).toMatchObject({ correct: 8, total: 40 });
    } finally {
      db.close();
    }
  });
});

describe('Self-healing cloud fleet prioritization and health endpoints', () => {
  it('prioritizes missing > missing-tomorrow > stale > proactive-due resorts and skips fresh ones', async () => {
    const db = openFeedbackStore(':memory:');
    db.exec(`
      CREATE TABLE public_mapped_forecasts (
        resort TEXT NOT NULL,
        slot INTEGER NOT NULL,
        revision TEXT NOT NULL,
        fetched_at BIGINT NOT NULL,
        payload BLOB NOT NULL,
        PRIMARY KEY (resort, slot)
      );
    `);
    const now = new Date('2026-01-15T18:00:00Z'); // 10:00 PST (ski hours in Lake Tahoe -> maxAge = 75 min)
    const put = (resort, ageMin, hasTomorrow) => {
      const fetchedAtMs = now.getTime() - ageMin * 60_000;
      const body = {
        resortId: resort,
        fetchedAtMs,
        forecastDate: '2026-01-15',
        tomorrow: hasTomorrow ? { forecastDate: '2026-01-16', hourlySlots: [{ hour: 8 }] } : undefined,
        publication: { revision: 'aaaaaaaaaaaaaaaaaaaaaaaa', model: 'm/1' },
      };
      db.prepare('INSERT INTO public_mapped_forecasts VALUES (?,?,?,?,?)')
        .run(resort, 0, 'aaaaaaaaaaaaaaaaaaaaaaaa', fetchedAtMs, gzipSync(JSON.stringify(body)));
    };
    try {
      // palisades-tahoe: missing (tier 0)
      put('kirkwood-tahoe', 15, false); // fresh age, missing tomorrow (tier 1)
      put('northstar-tahoe', 110, true); // stale (tier 2)
      put('mammoth-ca', 60, true); // 80% of 75m maxAge -> proactive refresh (tier 3)
      put('june-ca', 10, true); // fresh (tier 4 -> skipped)

      const statuses = await inspectPublicMappedFleet(db, now, [
        'palisades-tahoe',
        'kirkwood-tahoe',
        'northstar-tahoe',
        'mammoth-ca',
        'june-ca',
      ]);
      const batch = selectCloudRefreshBatch(statuses, 6);
      expect(batch.map((b) => b.id)).toEqual([
        'palisades-tahoe',
        'kirkwood-tahoe',
        'northstar-tahoe',
        'mammoth-ca',
      ]);

      // Verify resilience when batch weather request fails and per-resort fallback also fails cleanly
      const result = await refreshCloudMappedBatch(db, {
        now,
        batchSize: 2,
        resortIds: ['palisades-tahoe', 'kirkwood-tahoe'],
        requestWeather: async () => { throw new Error('upstream 429'); },
        captureValidation: false,
      });
      expect(result.attempted).toBe(2);
      expect(result.refreshed).toBe(0);
      expect(result.failed).toBe(2);
    } finally {
      db.close();
    }
  });

  it('serves /api/health and /api/model-status cleanly and rejects non-GET methods', async () => {
    const db = openFeedbackStore(':memory:');
    db.exec(`
      CREATE TABLE heavenly_beta_editions (
        revision TEXT PRIMARY KEY,
        fetched_at BIGINT NOT NULL,
        payload BLOB NOT NULL
      );
      CREATE TABLE public_mapped_forecasts (
        resort TEXT NOT NULL,
        slot INTEGER NOT NULL,
        revision TEXT NOT NULL,
        fetched_at BIGINT NOT NULL,
        payload BLOB NOT NULL,
        PRIMARY KEY (resort, slot)
      );
    `);
    try {
      const now = new Date('2026-01-15T18:00:00Z');
      const heavenlyPayload = {
        resortId: 'heavenly-tahoe',
        fetchedAtMs: now.getTime() - 10 * 60_000,
        forecastDate: '2026-01-15',
        tomorrow: { forecastDate: '2026-01-16', hourlySlots: [{ hour: 8 }] },
        publication: { revision: '111111111111111111111111', model: 'm/1' },
      };
      db.prepare('INSERT INTO heavenly_beta_editions VALUES (?,?,?)')
        .run('111111111111111111111111', heavenlyPayload.fetchedAtMs, gzipSync(JSON.stringify(heavenlyPayload)));

      const palPayload = {
        resortId: 'palisades-tahoe',
        fetchedAtMs: now.getTime() - 15 * 60_000,
        forecastDate: '2026-01-15',
        tomorrow: { forecastDate: '2026-01-16', hourlySlots: [{ hour: 8 }] },
        publication: { revision: '222222222222222222222222', model: 'm/1' },
      };
      db.prepare('INSERT INTO public_mapped_forecasts VALUES (?,?,?,?,?)')
        .run('palisades-tahoe', 0, '222222222222222222222222', palPayload.fetchedAtMs, gzipSync(JSON.stringify(palPayload)));

      const report = await buildSystemHealthReport(db, now, ['palisades-tahoe']);
      expect(report.status).toBe('healthy');
      expect(report.alerts).toEqual([]);
      expect(report.fleet).toMatchObject({ totalResorts: 2, freshCount: 2, tomorrowReadyCount: 2 });

      const resHealth = mockResponse();
      await healthHandler({ method: 'GET' }, resHealth, async () => db);
      expect(resHealth.status).toBe(200);
      expect(resHealth.json()).toMatchObject({ heavenly: { available: true, hasTomorrow: true } });

      const resModel = mockResponse();
      await modelStatusHandler({ method: 'GET' }, resModel, async () => db);
      expect(resModel.status).toBe(200);
      expect(resModel.json()).toMatchObject({ activeCalibration: { version: 1, source: 'bundled' } });

      const resPost = mockResponse();
      await healthHandler({ method: 'POST' }, resPost, async () => db);
      expect(resPost.status).toBe(405);
    } finally {
      db.close();
    }
  });
});

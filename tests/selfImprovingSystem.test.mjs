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
import {
  applyRuntimeStationBiases,
  getResortTempBiasOffset,
  resetRuntimeStationBiasesForTest,
} from '../src/sim/stationBiasCalibration.ts';
import {
  detectStationAnomalies,
  readActiveStationBiasCalibration,
  readRollingStationScorecard,
  runNightlyStationBiasCalibration,
  trainStationBiasFromPairs,
} from '../server/station-bias-calibration.mjs';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';

afterEach(() => {
  resetRuntimeCalibrationForTest();
  resetRuntimeStationBiasesForTest();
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

describe('Oscillation-free holdout-gated station bias self-calibration', () => {
  it('accepts persistent resort bias that cuts unseen holdout MAE and rejects noisy zero-gain resorts', () => {
    const rows = [];
    for (let day = 1; day <= 12; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      for (let hour = 8; hour <= 15; hour++) {
        // Resort A: persistent -2.0°C cold bias across fit and unseen holdout
        rows.push({ resort: 'epic-kicking-horse-bc', date, hour, weatherValue: -10, obs: -8 });
        // Resort B: bias flips sign on holdout (must be rejected!)
        const obsB = day <= 9 ? -5 : -9;
        rows.push({ resort: 'palisades-tahoe', date, hour, weatherValue: -7, obs: obsB });
      }
    }
    const trained = trainStationBiasFromPairs(rows);
    expect(trained.evaluatedResorts).toBe(2);
    expect(trained.acceptedCount).toBe(1);
    expect(trained.resorts['epic-kicking-horse-bc']).toMatchObject({
      tempOffsetC: expect.any(Number),
      rawHoldoutMaeC: 2,
    });
    expect(trained.resorts['epic-kicking-horse-bc'].tempOffsetC).toBeGreaterThan(1.2);
    expect(trained.resorts['epic-kicking-horse-bc'].correctedHoldoutMaeC).toBeLessThan(0.8);
    expect(trained.resorts['palisades-tahoe']).toBeUndefined();
  });

  it('persists validated station biases in DB, avoids duplicate versions, and enforces runtime bounds', async () => {
    const db = openFeedbackStore(':memory:');
    try {
      for (let day = 1; day <= 12; day++) {
        const date = `2026-12-${String(day).padStart(2, '0')}`;
        const issuedAt = `${date}T06:00:00Z`;
        const observedAt = `${date}T18:00:00Z`;
        for (let hour = 8; hour <= 15; hour++) {
          db.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)')
            .run('furano-jp', 'jma-1', date, hour, 'tempC', issuedAt, 'm/1', 'rev', 800, -4, -4);
          db.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)')
            .run('furano-jp', 'jma-1', date, hour, 'tempC', observedAt, -6);
        }
      }
      const first = await runNightlyStationBiasCalibration(db, { now: new Date('2026-12-13T09:00:00Z') });
      expect(first.updated).toBe(true);
      expect(first.version).toBe(1);
      expect(first.acceptedCount).toBe(1);
      expect(getResortTempBiasOffset('furano-jp')).toBeLessThan(-1);

      // Re-running with identical data does not bump version
      const second = await runNightlyStationBiasCalibration(db, { now: new Date('2026-12-13T10:00:00Z') });
      expect(second.updated).toBe(false);
      expect(second.version).toBe(1);

      const stored = await readActiveStationBiasCalibration(db);
      expect(stored.version).toBe(1);
      expect(stored.resorts['furano-jp'].tempOffsetC).toBe(first.resorts['furano-jp'].tempOffsetC);

      const scorecard = await readRollingStationScorecard(db, new Date('2026-12-13T10:00:00Z'));
      expect(scorecard.tempC).toMatchObject({ pairs: 96, resorts: 1, modelMae: 2, weatherMae: 2 });

      // Runtime bounds reject out-of-range offsets (> 2.5°C)
      resetRuntimeStationBiasesForTest();
      applyRuntimeStationBiases({
        version: 2,
        generatedAt: '2026-12-13T10:00:00Z',
        resorts: {
          'furano-jp': { tempOffsetC: -9.5, rawHoldoutMaeC: 2, correctedHoldoutMaeC: 1, holdoutGainC: 1, fitPairs: 50, holdoutPairs: 20 },
          'epic-kicking-horse-bc': { tempOffsetC: 1.8, rawHoldoutMaeC: 4, correctedHoldoutMaeC: 2.2, holdoutGainC: 1.8, fitPairs: 50, holdoutPairs: 20 },
        },
      });
      expect(getResortTempBiasOffset('furano-jp')).toBe(0);
      expect(getResortTempBiasOffset('epic-kicking-horse-bc')).toBe(1.8);

      // Station anomaly detector catches silent gauges and high-error depth sensors
      db.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)')
        .run('northstar-tahoe', 'snotel-1', '2026-12-01', 10, 'depthCm', '2026-12-01T18:00:00Z', 120);
      for (let day = 7; day <= 12; day++) {
        const date = `2026-12-${String(day).padStart(2, '0')}`;
        for (let hour = 8; hour <= 11; hour++) {
          db.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)')
            .run('june-ca', 'cdec-1', date, hour, 'depthCm', `${date}T06:00:00Z`, 'm/1', 'rev', 2200, 150, 140);
          db.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)')
            .run('june-ca', 'cdec-1', date, hour, 'depthCm', `${date}T18:00:00Z`, 125);
        }
      }
      const anomalies = await detectStationAnomalies(db, new Date('2026-12-13T10:00:00Z'));
      expect(anomalies.some((a) => a.type === 'silent-station' && a.resort === 'northstar-tahoe')).toBe(true);
      expect(anomalies.some((a) => a.type === 'high-depth-error' && a.resort === 'june-ca' && a.severity === 'critical')).toBe(true);
    } finally {
      db.close();
    }
  });
});

import {
  applyRuntimeStationBiases,
  MAX_STATION_TEMP_BIAS_C,
  MIN_STATION_TEMP_BIAS_C,
} from '../src/sim/stationBiasCalibration.ts';
import { feedbackTransaction, insertFeedbackBatches, queryFeedback } from './feedback-store.mjs';
import { shiftDate } from './opening-journal.mjs';

export const STATION_BIAS_WINDOW_DAYS = 21;
export const STATION_SCORECARD_WINDOW_DAYS = 14;
const MIN_FIT_PAIRS = 36;
const MIN_HOLDOUT_PAIRS = 18;
const MIN_DISTINCT_DATES = 8;
const SHRINKAGE_PRIOR_PAIRS = 24;
const MIN_HOLDOUT_MAE_GAIN_C = 0.15;
const MAX_P90_REGRESSION_C = 0.2;

export const stationBiasSchema = `
  CREATE TABLE IF NOT EXISTS station_bias_calibrations (
    version INTEGER PRIMARY KEY,
    generated_at TEXT NOT NULL,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    resorts_json TEXT NOT NULL
  );
`;

export async function ensureStationBiasTable(db) {
  if (db.exec) {
    db.exec(stationBiasSchema);
    return;
  }
  try {
    await db.query('SELECT 1 FROM station_bias_calibrations LIMIT 0');
    return;
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
  await db.query(stationBiasSchema);
}

function isMissingTableError(error) {
  const code = error?.code ?? '';
  const msg = String(error?.message ?? '');
  return code === '42P01' || msg.includes('no such table') || msg.includes('does not exist');
}

function percentile90(sortedAbsErrors) {
  if (!sortedAbsErrors.length) return 0;
  const idx = Math.min(sortedAbsErrors.length - 1, Math.floor(sortedAbsErrors.length * 0.9));
  return sortedAbsErrors[idx];
}

/**
 * Train holdout-gated per-resort temperature offsets directly against raw Open-Meteo
 * station temperatures (`weatherValue`) so repeated nightly runs are strictly oscillation-free.
 */
export function trainStationBiasFromPairs(rows) {
  const byResort = new Map();
  for (const row of rows) {
    const pred = Number(row.weatherValue ?? row.pred);
    const obs = Number(row.obs);
    if (!Number.isFinite(pred) || !Number.isFinite(obs)) continue;
    const list = byResort.get(row.resort) ?? [];
    list.push({ date: row.date, hour: Number(row.hour), pred, obs });
    byResort.set(row.resort, list);
  }

  const resorts = {};
  let evaluatedResorts = 0;
  let totalHoldoutPairs = 0;
  let rawAbsSum = 0;
  let corrAbsSum = 0;

  for (const [resortId, list] of [...byResort.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const dates = [...new Set(list.map((r) => r.date))].sort();
    if (dates.length < MIN_DISTINCT_DATES) continue;
    const holdCount = Math.max(3, Math.ceil(dates.length * 0.25));
    const cutoff = dates[dates.length - holdCount];
    const fit = list.filter((r) => r.date < cutoff);
    const hold = list.filter((r) => r.date >= cutoff);
    if (fit.length < MIN_FIT_PAIRS || hold.length < MIN_HOLDOUT_PAIRS) continue;

    evaluatedResorts++;
    const fitBias = fit.reduce((s, r) => s + (r.pred - r.obs), 0) / fit.length;
    const shrink = fit.length / (fit.length + SHRINKAGE_PRIOR_PAIRS);
    const clamped = Math.max(-MAX_STATION_TEMP_BIAS_C, Math.min(MAX_STATION_TEMP_BIAS_C, -fitBias * shrink));
    const tempOffsetC = Math.round(clamped * 10) / 10;

    const rawErrs = hold.map((r) => Math.abs(r.pred - r.obs)).sort((a, b) => a - b);
    const corrErrs = hold.map((r) => Math.abs((r.pred + tempOffsetC) - r.obs)).sort((a, b) => a - b);
    const rawMae = rawErrs.reduce((s, v) => s + v, 0) / hold.length;
    const corrMae = corrErrs.reduce((s, v) => s + v, 0) / hold.length;
    const rawP90 = percentile90(rawErrs);
    const corrP90 = percentile90(corrErrs);
    const gain = rawMae - corrMae;

    rawAbsSum += rawErrs.reduce((s, v) => s + v, 0);
    totalHoldoutPairs += hold.length;

    const passes =
      Math.abs(tempOffsetC) >= MIN_STATION_TEMP_BIAS_C &&
      gain >= MIN_HOLDOUT_MAE_GAIN_C &&
      corrP90 <= rawP90 + MAX_P90_REGRESSION_C;

    if (passes) {
      corrAbsSum += corrErrs.reduce((s, v) => s + v, 0);
      resorts[resortId] = {
        tempOffsetC,
        rawHoldoutMaeC: Math.round(rawMae * 100) / 100,
        correctedHoldoutMaeC: Math.round(corrMae * 100) / 100,
        holdoutGainC: Math.round(gain * 100) / 100,
        fitPairs: fit.length,
        holdoutPairs: hold.length,
      };
    } else {
      corrAbsSum += rawErrs.reduce((s, v) => s + v, 0);
    }
  }

  const acceptedCount = Object.keys(resorts).length;
  return {
    evaluatedResorts,
    acceptedCount,
    totalHoldoutPairs,
    overallHoldoutRawMaeC: totalHoldoutPairs ? Math.round((rawAbsSum / totalHoldoutPairs) * 100) / 100 : null,
    overallHoldoutCorrectedMaeC: totalHoldoutPairs ? Math.round((corrAbsSum / totalHoldoutPairs) * 100) / 100 : null,
    resorts,
  };
}

export async function readRollingStationScorecard(db, now = new Date(), days = STATION_SCORECARD_WINDOW_DAYS) {
  if (!db) return null;
  const endDate = now.toISOString().slice(0, 10);
  const startDate = shiftDate(endDate, -days);
  try {
    const rows = await queryFeedback(
      db,
      `SELECT f.metric,
        CAST(count(*) AS INTEGER) AS pairs,
        CAST(count(DISTINCT f.resort) AS INTEGER) AS resorts,
        CAST(count(DISTINCT f.date) AS INTEGER) AS days,
        avg(abs(f.value - o.value)) AS model_mae,
        avg(f.value - o.value) AS model_bias,
        avg(abs(f.weatherValue - o.value)) AS weather_mae
       FROM station_forecasts f
       JOIN station_observations o
         ON o.resort=f.resort AND o.station=f.station AND o.date=f.date
        AND o.hour=f.hour AND o.metric=f.metric AND o.observedAt > f.issuedAt
       WHERE f.date BETWEEN ? AND ?
       GROUP BY f.metric`,
      startDate,
      endDate,
    );
    const out = { windowDays: days, startDate, endDate, depthCm: null, tempC: null };
    for (const row of rows) {
      const entry = {
        pairs: Number(row.pairs ?? 0),
        resorts: Number(row.resorts ?? 0),
        days: Number(row.days ?? 0),
        modelMae: Number.isFinite(Number(row.model_mae)) ? Math.round(Number(row.model_mae) * 100) / 100 : null,
        modelBias: Number.isFinite(Number(row.model_bias)) ? Math.round(Number(row.model_bias) * 100) / 100 : null,
        weatherMae: Number.isFinite(Number(row.weather_mae)) ? Math.round(Number(row.weather_mae) * 100) / 100 : null,
      };
      if (row.metric === 'depthCm') out.depthCm = entry;
      else if (row.metric === 'tempC') out.tempC = entry;
    }
    return out;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    console.error('Rolling station scorecard read failed', error.code ?? error.message);
    return null;
  }
}

export async function readActiveStationBiasCalibration(db) {
  if (!db) return null;
  try {
    const [row] = await queryFeedback(
      db,
      `SELECT version, generated_at, window_start, window_end, summary_json, resorts_json
       FROM station_bias_calibrations
       ORDER BY version DESC LIMIT 1`,
    );
    if (!row) return null;
    return {
      version: Number(row.version),
      generatedAt: row.generated_at,
      windowStart: row.window_start,
      windowEnd: row.window_end,
      summary: JSON.parse(row.summary_json),
      resorts: JSON.parse(row.resorts_json),
    };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    console.error('Station bias read failed', error.code ?? error.message);
    return null;
  }
}

export async function runNightlyStationBiasCalibration(db, { now = new Date(), windowDays = STATION_BIAS_WINDOW_DAYS } = {}) {
  await ensureStationBiasTable(db);
  const windowEnd = now.toISOString().slice(0, 10);
  const windowStart = shiftDate(windowEnd, -windowDays);

  return feedbackTransaction(
    db,
    async (connection) => {
      const rows = await queryFeedback(
        connection,
        `SELECT f.resort, f.date, f.hour, f.weatherValue AS "weatherValue", o.value AS obs
         FROM station_forecasts f
         JOIN station_observations o
           ON o.resort=f.resort AND o.station=f.station AND o.date=f.date
          AND o.hour=f.hour AND o.metric=f.metric AND o.observedAt > f.issuedAt
         WHERE f.metric = ? AND f.date BETWEEN ? AND ?
         ORDER BY f.resort, f.date, f.hour`,
        'tempC',
        windowStart,
        windowEnd,
      );

      const trained = trainStationBiasFromPairs(rows);
      const latest = await readActiveStationBiasCalibration(connection);
      const prevResorts = latest?.resorts ?? {};
      const sameOffsets =
        latest !== null &&
        Object.keys(prevResorts).length === Object.keys(trained.resorts).length &&
        Object.entries(trained.resorts).every(([id, entry]) => prevResorts[id]?.tempOffsetC === entry.tempOffsetC);

      if (sameOffsets) {
        applyRuntimeStationBiases({ version: latest.version, generatedAt: latest.generatedAt, resorts: latest.resorts });
        return {
          updated: false,
          version: latest.version,
          evaluatedResorts: trained.evaluatedResorts,
          acceptedCount: trained.acceptedCount,
          overallHoldoutRawMaeC: trained.overallHoldoutRawMaeC,
          overallHoldoutCorrectedMaeC: trained.overallHoldoutCorrectedMaeC,
        };
      }

      const nextVersion = (latest?.version ?? 0) + 1;
      const generatedAt = now.toISOString();
      const summary = {
        evaluatedResorts: trained.evaluatedResorts,
        acceptedCount: trained.acceptedCount,
        totalHoldoutPairs: trained.totalHoldoutPairs,
        overallHoldoutRawMaeC: trained.overallHoldoutRawMaeC,
        overallHoldoutCorrectedMaeC: trained.overallHoldoutCorrectedMaeC,
      };

      await insertFeedbackBatches(connection, [
        {
          table: 'station_bias_calibrations',
          columns: ['version', 'generated_at', 'window_start', 'window_end', 'summary_json', 'resorts_json'],
          rows: [[
            nextVersion,
            generatedAt,
            windowStart,
            windowEnd,
            JSON.stringify(summary),
            JSON.stringify(trained.resorts),
          ]],
          conflict: 'ON CONFLICT (version) DO NOTHING',
        },
      ]);

      applyRuntimeStationBiases({ version: nextVersion, generatedAt, resorts: trained.resorts });
      return {
        updated: true,
        version: nextVersion,
        ...summary,
        resorts: trained.resorts,
      };
    },
    { lock: 'alpine-station-bias-calibration' },
  );
}

export async function detectStationAnomalies(db, now = new Date(), { silentHours = 72, depthMaeAlertCm = 12, tempMaeAlertC = 4.2 } = {}) {
  if (!db) return [];
  const anomalies = [];
  const endDate = now.toISOString().slice(0, 10);
  const weekStart = shiftDate(endDate, -7);
  const silentCutoffDate = shiftDate(endDate, -Math.ceil(silentHours / 24));
  const recentActiveStart = shiftDate(endDate, -30);

  try {
    // 1. Recently active gauges that went silent (> 72h with no new readings)
    const silentRows = await queryFeedback(
      db,
      `SELECT resort, metric, max(date) AS last_date
       FROM station_observations
       WHERE date >= ?
       GROUP BY resort, metric
       HAVING max(date) < ?
       ORDER BY last_date ASC
       LIMIT 10`,
      recentActiveStart,
      silentCutoffDate,
    );
    for (const row of silentRows) {
      anomalies.push({
        type: 'silent-station',
        resort: row.resort,
        metric: row.metric,
        lastDate: row.last_date,
        severity: 'warn',
      });
    }

    // 2. High 7-day rolling forecast error (catches ultrasonic sensor drift or severe model drift)
    const activeBias = await readActiveStationBiasCalibration(db);
    const errRows = await queryFeedback(
      db,
      `SELECT f.resort, f.metric, CAST(count(*) AS INTEGER) AS pairs,
        avg(abs(f.value - o.value)) AS model_mae,
        avg(f.value - o.value) AS model_bias
       FROM station_forecasts f
       JOIN station_observations o
         ON o.resort=f.resort AND o.station=f.station AND o.date=f.date
        AND o.hour=f.hour AND o.metric=f.metric AND o.observedAt > f.issuedAt
       WHERE f.date BETWEEN ? AND ?
       GROUP BY f.resort, f.metric
       HAVING count(*) >= 18`,
      weekStart,
      endDate,
    );
    for (const row of errRows) {
      const mae = Number(row.model_mae);
      const bias = Number(row.model_bias);
      if (!Number.isFinite(mae)) continue;
      if (row.metric === 'depthCm' && mae > depthMaeAlertCm) {
        anomalies.push({
          type: 'high-depth-error',
          resort: row.resort,
          metric: 'depthCm',
          pairs: Number(row.pairs),
          mae: Math.round(mae * 100) / 100,
          bias: Math.round(bias * 100) / 100,
          severity: mae > 20 ? 'critical' : 'warn',
        });
      } else if (row.metric === 'tempC') {
        const offset = activeBias?.resorts?.[row.resort]?.tempOffsetC ?? 0;
        const effectiveMae = Math.max(0, mae - Math.min(Math.abs(offset), Math.abs(bias)));
        if (effectiveMae > tempMaeAlertC) {
          anomalies.push({
            type: 'high-temp-error',
            resort: row.resort,
            metric: 'tempC',
            pairs: Number(row.pairs),
            mae: Math.round(effectiveMae * 100) / 100,
            bias: Math.round(bias * 100) / 100,
            severity: 'warn',
          });
        }
      }
    }
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.error('Station anomaly detection failed', error.code ?? error.message);
    }
  }

  return anomalies;
}


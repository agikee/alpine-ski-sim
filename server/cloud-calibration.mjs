import { isDeepStrictEqual } from 'node:util';
import { FORECAST_ENGINE_VERSION } from '../src/sim/forecastTrust.ts';
import {
  applyRuntimeCalibration,
  bundledCalibration,
  isValidCalibrationModel,
} from '../src/sim/surfaceCalibration.ts';
import { feedbackBatchWindow } from './feedback-batch-clock.mjs';
import { calibrationCandidate } from './feedback-candidate.mjs';
import { feedbackTransaction, insertFeedbackBatches, queryFeedback } from './feedback-store.mjs';
import { feedbackHoldout, issuedBefore, matchedReports, replayable, trainCalibration } from './train-feedback.mjs';
import { closedDayEvidence } from './daily-validation.mjs';
import { shiftDate } from './opening-journal.mjs';
import { readActiveStationBiasCalibration, readRollingStationScorecard } from './station-bias-calibration.mjs';

export const calibrationPromotionSchema = `
  CREATE TABLE IF NOT EXISTS calibration_promotions (
    version INTEGER PRIMARY KEY,
    candidate_id TEXT NOT NULL UNIQUE,
    promoted_at TEXT NOT NULL,
    validated_through TEXT NOT NULL,
    model_json TEXT NOT NULL,
    evidence_summary_json TEXT NOT NULL
  );
`;

export async function ensureCalibrationPromotionsTable(db) {
  if (db.exec) {
    db.exec(calibrationPromotionSchema);
    return;
  }
  try {
    await db.query('SELECT 1 FROM calibration_promotions LIMIT 0');
    return;
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
  await db.query(calibrationPromotionSchema);
}

function isMissingTableError(error) {
  const code = error?.code ?? '';
  const msg = String(error?.message ?? '');
  return code === '42P01' || msg.includes('no such table') || msg.includes('does not exist');
}

export async function readActiveCloudCalibration(db) {
  const base = {
    ...bundledCalibration,
    scales: { ...bundledCalibration.scales },
    source: 'bundled',
    candidateId: null,
    promotedAt: null,
  };
  if (!db) return base;
  try {
    const [row] = await queryFeedback(
      db,
      `SELECT version, candidate_id, promoted_at, validated_through, model_json
       FROM calibration_promotions ORDER BY version DESC LIMIT 1`,
    );
    if (!row) return base;
    const parsed = JSON.parse(row.model_json);
    if (isValidCalibrationModel(parsed) && parsed.version > base.version) {
      return {
        version: parsed.version,
        validatedThrough: parsed.validatedThrough,
        scales: {
          wetness: parsed.scales.wetness,
          powder: parsed.scales.powder,
          ice: parsed.scales.ice ?? 1,
        },
        feedbackCandidateId: row.candidate_id,
        source: 'cloud-promoted',
        candidateId: row.candidate_id,
        promotedAt: row.promoted_at,
      };
    }
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.error('Could not read cloud calibration promotion', error.code ?? error.message);
    }
  }
  return base;
}

export async function readPromotionHistory(db, limit = 10) {
  if (!db) return [];
  try {
    const rows = await queryFeedback(
      db,
      `SELECT version, candidate_id, promoted_at, validated_through, model_json, evidence_summary_json
       FROM calibration_promotions ORDER BY version DESC LIMIT ?`,
      limit,
    );
    return rows.map((row) => ({
      version: Number(row.version),
      candidateId: row.candidate_id,
      promotedAt: row.promoted_at,
      validatedThrough: row.validated_through,
      model: JSON.parse(row.model_json),
      evidence: JSON.parse(row.evidence_summary_json),
    }));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function runNightlyCloudCalibration(
  db,
  { now = new Date(), throughSkiDate, holdoutResort = feedbackHoldout } = {},
) {
  const closedEnd = feedbackBatchWindow(now).throughSkiDate;
  const targetDate = throughSkiDate ?? closedEnd;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || targetDate > closedEnd) {
    throw new Error('The ski date must be closed before cloud calibration assessment.');
  }
  await ensureCalibrationPromotionsTable(db);

  return feedbackTransaction(
    db,
    async (connection) => {
      const [latestEvalRow] = await queryFeedback(connection, 'SELECT assessedAt AS "assessedAt", result FROM evaluation WHERE id=1');
      const latestEval = latestEvalRow?.result ? JSON.parse(latestEvalRow.result) : null;
      const lastDate = latestEval?.batch?.throughSkiDate;
      if (lastDate && lastDate >= targetDate && !throughSkiDate) {
        const active = await readActiveCloudCalibration(connection);
        return {
          reused: true,
          promoted: false,
          status: latestEval.status ?? 'waiting-for-evidence',
          throughSkiDate: lastDate,
          activeVersion: active.version,
          candidateId: latestEval.candidateId ?? null,
        };
      }

      const startDate = lastDate && !throughSkiDate ? shiftDate(lastDate, 1) : targetDate;
      let finalSummary = null;
      for (let date = startDate; date <= targetDate; date = shiftDate(date, 1)) {
        const active = await readActiveCloudCalibration(connection);
        const currentModel = {
          version: active.version,
          validatedThrough: active.validatedThrough,
          scales: { ...active.scales },
        };
        const { examples, ...coverage } = await matchedReports(connection, ['0000-01-01', date]);
        const timely = examples.filter(issuedBefore);
        const usable = timely.filter(replayable);
        const result = trainCalibration(usable, currentModel, holdoutResort);
        const candidate = result.eligible ? calibrationCandidate(currentModel, result, usable) : null;
        const at = now.toISOString();

        let promoted = false;
        let promotedVersion = currentModel.version;
        if (candidate && result.eligible && result.model && isValidCalibrationModel(result.model)) {
          // Deterministic in-memory replay guard before autonomous promotion.
          const replay = trainCalibration(usable, currentModel, result.holdoutResort ?? undefined);
          if (replay.eligible && isDeepStrictEqual(replay.model, result.model)) {
            const promotedModel = { ...result.model, feedbackCandidateId: candidate.id };
            const evidenceSummary = {
              usableTrailHours: usable.length,
              holdoutResort: result.holdoutResort,
              laterDates: {
                currentCorrect: result.current?.correct ?? 0,
                candidateCorrect: result.candidate?.correct ?? 0,
                total: result.candidate?.total ?? 0,
                missedFirmCurrent: result.current?.missedFirm ?? 0,
                missedFirmCandidate: result.candidate?.missedFirm ?? 0,
              },
              unseenResort: result.unseenResort
                ? {
                    resort: result.unseenResort.resort,
                    currentCorrect: result.unseenResort.current?.correct ?? 0,
                    candidateCorrect: result.unseenResort.candidate?.correct ?? 0,
                    total: result.unseenResort.candidate?.total ?? 0,
                  }
                : null,
            };
            const [inserted = 0] = await insertFeedbackBatches(connection, [
              {
                table: 'calibration_promotions',
                columns: ['version', 'candidate_id', 'promoted_at', 'validated_through', 'model_json', 'evidence_summary_json'],
                rows: [[
                  promotedModel.version,
                  candidate.id,
                  at,
                  promotedModel.validatedThrough,
                  JSON.stringify(promotedModel),
                  JSON.stringify(evidenceSummary),
                ]],
                conflict: 'ON CONFLICT (version) DO NOTHING',
              },
            ]);
            if (inserted > 0) {
              promoted = true;
              promotedVersion = promotedModel.version;
              applyRuntimeCalibration(promotedModel);
            }
          }
        }

        const batch = {
          throughSkiDate: date,
          processedAt: at,
          newReports: Math.max(0, coverage.received - (latestEval?.received ?? 0)),
          autoPromoted: promoted,
        };
        const closedDay = await closedDayEvidence(connection, date, now);
        const receipt = {
          batch,
          closedDay,
          ...coverage,
          rejectedPairs: examples.length - timely.length,
          invalidInputs: timely.length - usable.length,
          usableTrailHours: usable.length,
          activeVersion: promotedVersion,
          candidateId: candidate?.id ?? null,
          ...result,
        };
        const dateId = Number(date.replaceAll('-', ''));
        const serialized = JSON.stringify(receipt, null, 2);
        await insertFeedbackBatches(connection, [
          {
            table: 'evaluation',
            rows: [[dateId, at, serialized]],
            conflict: 'ON CONFLICT (id) DO NOTHING',
          },
          {
            table: 'evaluation',
            rows: [[1, at, serialized]],
            conflict: 'ON CONFLICT (id) DO UPDATE SET assessedAt=excluded.assessedAt, result=excluded.result',
          },
        ]);

        finalSummary = {
          reused: false,
          promoted,
          status: promoted ? 'promoted' : (result.status ?? 'waiting-for-evidence'),
          throughSkiDate: date,
          activeVersion: promotedVersion,
          candidateId: candidate?.id ?? null,
          usableTrailHours: usable.length,
          receivedReports: coverage.received,
          scales: promoted ? result.model.scales : currentModel.scales,
          reason: promoted
            ? `Auto-promoted v${promotedVersion} after beating v${currentModel.version} on unseen dates with zero resort regressions.`
            : result.reason,
        };
      }

      return finalSummary;
    },
    { lock: 'alpine-cloud-calibration' },
  );
}

export async function buildModelStatusReport(db, { now = new Date(), fleet = null } = {}) {
  const [active, promotions, stationValidation, stationBiasCalibration] = await Promise.all([
    readActiveCloudCalibration(db),
    readPromotionHistory(db, 5),
    readRollingStationScorecard(db, now),
    readActiveStationBiasCalibration(db),
  ]);

  let evaluation = null;
  let liveReportCount = 0;
  let liveForecastCount = 0;
  let distinctReportDates = 0;

  if (db) {
    try {
      const [evalRow] = await queryFeedback(db, 'SELECT assessedAt AS "assessedAt", result FROM evaluation WHERE id=1');
      if (evalRow?.result) {
        const parsed = JSON.parse(evalRow.result);
        evaluation = { assessedAt: evalRow.assessedAt, ...parsed };
      }
    } catch (error) {
      if (!isMissingTableError(error)) console.error('Model status eval read failed', error.code ?? error.message);
    }

    try {
      const [counts] = await queryFeedback(
        db,
        'SELECT CAST(count(*) AS INTEGER) AS total, CAST(count(DISTINCT date) AS INTEGER) AS dates FROM reports',
      );
      liveReportCount = Number(counts?.total ?? 0);
      distinctReportDates = Number(counts?.dates ?? 0);
    } catch (error) {
      if (!isMissingTableError(error)) console.error('Model status reports count failed', error.code ?? error.message);
    }

    try {
      const [fc] = await queryFeedback(db, 'SELECT CAST(count(*) AS INTEGER) AS total FROM forecasts');
      liveForecastCount = Number(fc?.total ?? 0);
    } catch (error) {
      if (!isMissingTableError(error)) console.error('Model status forecasts count failed', error.code ?? error.message);
    }
  }

  const fit = evaluation?.splits?.fit ?? {
    hours: 0,
    dates: distinctReportDates,
    categories: [],
    requiredHours: 20,
    requiredDates: 4,
    requiredCategories: 2,
    ready: false,
  };
  const laterDates = evaluation?.splits?.laterDates ?? {
    hours: 0,
    dates: 0,
    categories: [],
    requiredHours: 10,
    requiredDates: 2,
    requiredCategories: 2,
    ready: false,
  };

  // Compute as-issued accuracy aggregate across active/recorded model versions.
  const asIssued = evaluation?.asIssuedByVersion ?? {};
  let issuedCorrect = 0;
  let issuedTotal = 0;
  for (const metric of Object.values(asIssued)) {
    issuedCorrect += Number(metric?.correct ?? 0);
    issuedTotal += Number(metric?.total ?? 0);
  }

  return {
    generatedAt: now.toISOString(),
    engineVersion: FORECAST_ENGINE_VERSION,
    bundledVersion: bundledCalibration.version,
    activeCalibration: {
      version: active.version,
      validatedThrough: active.validatedThrough,
      scales: active.scales,
      source: active.source,
      candidateId: active.candidateId,
      promotedAt: active.promotedAt,
    },
    promotionsCount: promotions.length,
    learning: {
      status: active.source === 'cloud-promoted'
        ? 'auto-calibrated'
        : (evaluation?.status ?? 'waiting-for-evidence'),
      lastAssessedAt: evaluation?.assessedAt ?? null,
      throughSkiDate: evaluation?.batch?.throughSkiDate ?? null,
      receivedReports: Math.max(liveReportCount, Number(evaluation?.received ?? 0)),
      archivedTrailHours: liveForecastCount,
      usableTrailHours: Number(evaluation?.usableTrailHours ?? 0),
      disagreements: Number(evaluation?.disagreements ?? 0),
      asIssuedAccuracy: issuedTotal > 0 ? { correct: issuedCorrect, total: issuedTotal, rate: issuedCorrect / issuedTotal } : null,
      asIssuedByVersion: asIssued,
      fit: {
        hours: fit.hours,
        requiredHours: fit.requiredHours ?? 20,
        dates: fit.dates,
        requiredDates: fit.requiredDates ?? 4,
        ready: Boolean(fit.ready),
      },
      laterDates: {
        hours: laterDates.hours,
        requiredHours: laterDates.requiredHours ?? 10,
        dates: laterDates.dates,
        requiredDates: laterDates.requiredDates ?? 2,
        ready: Boolean(laterDates.ready),
      },
      reason: evaluation?.reason ?? 'Collecting verified skier reports matched to pre-opening forecasts for automatic self-calibration.',
    },
    fleet,
    stationValidation,
    stationBiasCalibration,
  };
}

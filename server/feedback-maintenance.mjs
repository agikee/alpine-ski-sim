import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { feedbackTransaction, insertFeedbackBatches, queryFeedback } from './feedback-store.mjs';
import { feedbackHoldout, issuedBefore, matchedReports, replayable, trainCalibration } from './train-feedback.mjs';
import { calibrationCandidate, candidateDirectory, readCandidate, replayCandidate, saveCandidate } from './feedback-candidate.mjs';
import { feedbackBatchWindow } from './feedback-batch-clock.mjs';
import { closedDayEvidence } from './daily-validation.mjs';
import { shiftDate } from './opening-journal.mjs';

const bundledModel = new URL('../src/sim/surface-calibration.json', import.meta.url);

export async function readFeedbackBatch(db, date) {
  if (date !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
    throw new Error('Use a ski date in YYYY-MM-DD format.');
  }
  const id = date === undefined ? 1 : Number(date.replaceAll('-', ''));
  const [row] = await queryFeedback(db, 'SELECT result FROM evaluation WHERE id=?', id);
  const saved = row?.result && JSON.parse(row.result);
  return saved?.batch ? saved : null;
}

async function applyBatch(last, current, modelFile, candidateDir, expectedCandidate) {
  const requested = expectedCandidate ?? last?.candidateId;
  if (requested && requested === current.feedbackCandidateId) {
    const saved = await readCandidate(candidateDir, requested);
    const { feedbackCandidateId, ...calibration } = current;
    if (!isDeepStrictEqual(saved.evaluation.model, calibration)) throw new Error('The active calibration differs from the saved candidate.');
    return { applied: false, report: JSON.stringify({ status: 'already-applied', activeVersion: current.version, candidateId: feedbackCandidateId }) };
  }
  if (expectedCandidate && last?.candidateId !== expectedCandidate) {
    throw new Error('The selected candidate no longer matches the latest completed batch.');
  }
  if (!last?.candidateId) return { applied: false, report: JSON.stringify(last ?? { status: 'awaiting-first-batch', eligible: false }) };
  const replay = await replayCandidate(candidateDir, last.candidateId);
  if (!isDeepStrictEqual(replay.parent, current)) throw new Error('The candidate was trained against a different active calibration.');
  if (!isDeepStrictEqual(replay.model, last.model)) throw new Error('The saved candidate differs from the batch assessment.');
  const temp = new URL(`surface-calibration.${randomUUID()}.tmp`, modelFile);
  try {
    await writeFile(temp, JSON.stringify({ ...replay.model, feedbackCandidateId: last.candidateId }, null, 2) + '\n', { flag: 'wx' });
    await rename(temp, modelFile);
  } finally { await rm(temp, { force: true }); }
  return { applied: true, report: JSON.stringify(last) };
}

export async function evaluateFeedback(db, { persist = false, apply = false, holdoutResort = feedbackHoldout,
  expectedCandidate, now = new Date(), modelFile = bundledModel, candidateDir = candidateDirectory,
  throughSkiDate = feedbackBatchWindow(now).throughSkiDate } = {}) {
  if (expectedCandidate !== undefined && (!apply || !/^[a-f0-9]{64}$/.test(expectedCandidate))) {
    throw new Error('Use --candidate with --apply and the full calibration candidate ID.');
  }
  if ((apply || persist) && holdoutResort !== feedbackHoldout) {
    throw new Error('The shared feedback pipeline uses the designated holdout resort ' + feedbackHoldout + '.');
  }
  if (!/^\d{4}-\d\d-\d\d$/.test(throughSkiDate) || throughSkiDate > feedbackBatchWindow(now).throughSkiDate) {
    throw new Error('The ski date must be closed before assessment.');
  }
  return feedbackTransaction(db, async connection => {
    // This check, candidate staging and both result rows share the maintenance writer lock.
    const last = persist || apply ? await readFeedbackBatch(connection) : null;
    if (!apply && persist && last?.batch.throughSkiDate >= throughSkiDate) {
      return { applied: false, reused: true, report: JSON.stringify(last, null, 2) };
    }
    const current = JSON.parse(await readFile(modelFile, 'utf8'));
    if (apply) return applyBatch(last, current, modelFile, candidateDir, expectedCandidate);

    // Rescan completed ski dates so a report submitted days after the ride still gets counted.
    const { examples, ...coverage } = await matchedReports(connection, ['0000-01-01', throughSkiDate]);
    const timely = examples.filter(issuedBefore);
    const usable = timely.filter(replayable);
    const result = trainCalibration(usable, current, holdoutResort);
    const candidate = result.eligible ? calibrationCandidate(current, result, usable) : null;
    if (candidate && persist) await saveCandidate(candidateDir, candidate);
    const at = now.toISOString();
    const batch = persist ? { throughSkiDate, processedAt: at, newReports: coverage.received - (last?.received ?? 0) } : undefined;
    const closedDay = persist ? await closedDayEvidence(connection, throughSkiDate, now) : undefined;
    const report = JSON.stringify({ batch, closedDay, ...coverage, rejectedPairs: examples.length - timely.length,
      invalidInputs: timely.length - usable.length, usableTrailHours: usable.length,
      activeVersion: current.version, candidateId: candidate?.id ?? null, ...result }, null, 2);
    if (persist) {
      // Keep the existing latest pointer at ID 1 and an immutable YYYYMMDD receipt for each completed batch.
      const dateId = Number(throughSkiDate.replaceAll('-', ''));
      await insertFeedbackBatches(connection, [
        { table: 'evaluation', rows: [[dateId, at, report]] },
        { table: 'evaluation', rows: [[1, at, report]],
          conflict: 'ON CONFLICT (id) DO UPDATE SET assessedAt=excluded.assessedAt, result=excluded.result' },
      ]);
    }
    return { report, applied: false };
  }, { readOnly: !persist && !apply, lock: persist || apply ? 'alpine-feedback-maintenance' : undefined });
}

export async function runClosedSkiDays(db, now = new Date()) {
  const end = feedbackBatchWindow(now).throughSkiDate;
  const last = await readFeedbackBatch(db);
  if (last?.batch.throughSkiDate >= end) return { reused: true, report: JSON.stringify(last, null, 2) };
  // After downtime issue each missed receipt in order, with its real processing time.
  let result;
  for (let date = last ? shiftDate(last.batch.throughSkiDate, 1) : end; date <= end; date = shiftDate(date, 1)) {
    result = await evaluateFeedback(db, { now, persist: true, throughSkiDate: date });
  }
  return result;
}

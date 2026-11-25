import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { feedbackTransaction, insertFeedbackBatches } from './feedback-store.mjs';
import { issuedBefore, matchedReports, trainCalibration } from './train-feedback.mjs';
import { collectStationObservations } from './station-observations.mjs';

export async function evaluateFeedback(db, { persist = false, apply = false, holdoutResort, now = new Date() } = {}) {
  return feedbackTransaction(db, async connection => {
    const modelFile = new URL('../src/sim/surface-calibration.json', import.meta.url);
    const current = JSON.parse(await readFile(modelFile, 'utf8'));
    const { examples, ...coverage } = await matchedReports(connection);
    const eligible = examples.filter(issuedBefore);
    const result = trainCalibration(eligible, current, holdoutResort);
    const report = JSON.stringify({ ...coverage, rejectedPairs: examples.length - eligible.length, ...result }, null, 2);
    if (persist) {
      await insertFeedbackBatches(connection, [{ table: 'evaluation', rows: [[1, now.toISOString(), report]],
        conflict: `ON CONFLICT (id) DO UPDATE SET assessedAt=excluded.assessedAt, result=excluded.result
          WHERE evaluation.assessedAt IS NULL OR evaluation.assessedAt <= excluded.assessedAt`,
      }]);
    }
    if (apply && result.eligible) {
      const temp = new URL(`surface-calibration.${randomUUID()}.tmp`, modelFile);
      await writeFile(temp, JSON.stringify(result.model, null, 2) + '\n', { flag: 'wx' });
      await rename(temp, modelFile);
    }
    return { report, applied: apply && result.eligible };
  }, { readOnly: !persist && !apply, lock: persist || apply ? 'alpine-feedback-maintenance' : undefined });
}

export async function maintainFeedback(db, { now = new Date(), request = fetch, ...options } = {}) {
  const result = await evaluateFeedback(db, { ...options, persist: true, now });
  const stationChanges = await collectStationObservations(db, now, request);
  return { ...result, stationChanges };
}

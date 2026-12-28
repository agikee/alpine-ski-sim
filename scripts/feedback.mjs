import { capturePilot, pilotReport } from '../server/forecast-pilot.mjs';
import { candidateDirectory, replayCandidate } from '../server/feedback-candidate.mjs';
import { parseArgs } from 'node:util';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { captureForecasts } from '../server/capture-forecasts.mjs';
import { evaluateFeedback, readFeedbackBatch, runClosedSkiDays } from '../server/feedback-maintenance.mjs';
import { feedbackHoldout } from '../server/train-feedback.mjs';
import { collectStationObservations } from '../server/station-observations.mjs';
import { collectOperatorDepth } from '../server/operator-depth.mjs';
import { collectJapanDepthInputs } from '../server/japan-depth-trial.mjs';
import { collectJuneTrialInput, saveOpeningDepthInputs } from '../server/station-depth-shadow.mjs';
import { collectNwsWeatherShadow } from '../server/nws-weather-shadow.mjs';
import { collectEcccWeatherShadow } from '../server/eccc-weather-shadow.mjs';
import { collectJmaWeatherShadow } from '../server/jma-weather-shadow.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { engineValidationReport } from '../server/engine-validation.mjs';
import { failureLabel, openJournal, recordPoll } from '../server/opening-journal.mjs';
import { refreshDailyReport } from '../server/mac-validation-run.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  apply: { type: 'boolean' }, date: { type: 'string' }, candidate: { type: 'string' }, 'holdout-resort': { type: 'string' },
  summary: { type: 'boolean' },
} });
const action = positionals[0];
if (values.summary && action !== 'pipeline') throw new Error('Use --summary with the daily pipeline.');
const holdoutResort = values['holdout-resort'];
if (values.date !== undefined && action !== 'batch-report') throw new Error('Choose batch-report to read a dated assessment.');
if (holdoutResort && holdoutResort !== 'auto' && !Object.hasOwn(SIMULATOR_REGISTRY, holdoutResort)) throw new Error('Unknown held-out resort');
if (values.candidate && !['train', 'replay'].includes(action)) throw new Error('Choose train --apply or replay for a candidate.');
if (values.apply && action !== 'train') throw new Error('Applying a calibration requires the train command.');
let db, journal;
try {
  if (action === 'maintain') {
    try { journal = openJournal(); }
    catch (error) { console.error('Station poll journal unavailable:', error.message); process.exitCode = 1; }
    if (journal) {
      try { await collectOperatorDepth(journal); }
      catch (error) { console.error('Operator depth journal unavailable:', error.message); process.exitCode = 1; }
      try { await collectJapanDepthInputs(journal); }
      catch (error) { console.error('Japan comparison readings unavailable:', error.message); process.exitCode = 1; }
      try { await collectJuneTrialInput(journal); }
      catch (error) { console.error('June comparison input unavailable:', error.message); process.exitCode = 1; }
      try { await collectNwsWeatherShadow(journal); }
      catch (error) { console.error('NWS weather shadow unavailable:', error.message); }
      try { await collectEcccWeatherShadow(journal); }
      catch (error) { console.error('ECCC weather shadow unavailable:', error.message); }
      try { await collectJmaWeatherShadow(journal); }
      catch (error) { console.error('JMA weather shadow unavailable:', error.message); }
    }
  }
  if (action !== 'replay') db = await openConfiguredFeedbackStore(process.env, { readOnly: action === 'batch-report' || (action === 'train' && !values.apply) });
  const onStationPoll = journal && ((resort, error) => recordPoll(journal, resort, 'station',
    error ? failureLabel('station', error) : 'poll-complete', new Date()));
  if (action === 'replay') {
    console.log(JSON.stringify(await replayCandidate(candidateDirectory, values.candidate), null, 2));
  } else if (action === 'status') {
    console.log(JSON.stringify({ backend: db.prepare ? 'SQLite' : 'Neon' }));
  } else if (action === 'pilot') {
    console.log(JSON.stringify(await pilotReport(db), null, 2));
  } else if (action === 'trail-accuracy') {
    console.log(JSON.stringify(await trailAccuracyReport(db, holdoutResort), null, 2));
  } else if (action === 'validation') {
    console.log(JSON.stringify(await engineValidationReport(db), null, 2));
  } else if (action === 'maintain') {
    await collectStationObservations(db, new Date(), fetch, onStationPoll, journal && ((...args) => {
      try { saveOpeningDepthInputs(journal, ...args); }
      catch (error) { console.error('Opening depth input journal unavailable:', error.message); process.exitCode = 1; }
    }));
  } else if (action === 'batch-report' || (action === 'train' && !values.apply && (!holdoutResort || holdoutResort === feedbackHoldout))) {
    const batch = await readFeedbackBatch(db, values.date);
    if (!batch && values.date) throw new Error('No completed batch for ' + values.date);
    console.log(JSON.stringify(batch ?? { status: 'awaiting-first-batch', eligible: false }, null, 2));
  } else if (action === 'train' || action === 'pipeline') {
    if (action === 'pipeline' && holdoutResort && holdoutResort !== feedbackHoldout) throw new Error('The daily pipeline uses ' + feedbackHoldout);
    const { report, applied, reused } = action === 'pipeline' ? await runClosedSkiDays(db)
      : await evaluateFeedback(db, { holdoutResort, apply: values.apply, expectedCandidate: values.candidate });
    if (values.summary) {
      const { batch, closedDay, status, candidateId } = JSON.parse(report);
      console.log(JSON.stringify({ batch, assessedResorts: closedDay?.resortCount, status, candidateId, reused: Boolean(reused) }));
    } else console.log(report);
    if (applied) console.log('Shared calibration updated. Rebuild the app to ship this version.');
  } else if (action === 'capture') {
    const results = await Promise.allSettled([capturePilot(db), captureForecasts(db), collectStationObservations(db)]);
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') { console.error(result.reason); process.exitCode = 1; }
      else console.log(`${['Pilot records', 'New trail forecasts', 'Station readings added or revised'][i]}: ${result.value}`);
    }
  } else {
    throw new Error('Unknown feedback command: ' + action);
  }
} finally {
  try { await db?.close(); } finally { journal?.close(); }
  if (action === 'maintain' || action === 'validation') {
    const summary = await refreshDailyReport({ onlyIfDue: true });
    if (action === 'validation' || !summary.reused) console.error('Daily resort validation', JSON.stringify(summary));
  }
}

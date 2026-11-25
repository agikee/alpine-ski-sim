import { capturePilot, pilotReport } from '../server/forecast-pilot.mjs';
import { parseArgs } from 'node:util';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { captureForecasts } from '../server/capture-forecasts.mjs';
import { evaluateFeedback, maintainFeedback } from '../server/feedback-maintenance.mjs';
import { collectStationObservations } from '../server/station-observations.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { engineValidationReport } from '../server/engine-validation.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { apply: { type: 'boolean' }, 'holdout-resort': { type: 'string' } } });
const action = positionals[0];
const holdoutResort = values['holdout-resort'];
if (holdoutResort && !Object.hasOwn(RESORT_REGISTRY, holdoutResort)) throw new Error('Unknown held-out resort');
const db = await openConfiguredFeedbackStore();
try {
  if (action === 'status') {
    console.log(JSON.stringify({ backend: db.prepare ? 'SQLite' : 'Neon' }));
  } else if (action === 'pilot') {
    console.log(JSON.stringify(await pilotReport(db), null, 2));
  } else if (action === 'trail-accuracy') {
    console.log(JSON.stringify(await trailAccuracyReport(db, holdoutResort), null, 2));
  } else if (action === 'validation') {
    console.log(JSON.stringify(await engineValidationReport(db), null, 2));
  } else if (action === 'train' || action === 'maintain') {
    const run = action === 'train' ? evaluateFeedback : maintainFeedback;
    const { report, applied } = await run(db, { holdoutResort, apply: values.apply });
    if (action === 'train') console.log(report);
    if (applied) console.log('Shared calibration updated. Rebuild the app to ship this version.');
  } else if (action === 'capture') {
    const results = await Promise.allSettled([capturePilot(db), captureForecasts(db), collectStationObservations(db)]);
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') { console.error(result.reason); process.exitCode = 1; }
      else console.log(`${['Pilot records', 'New trail forecasts', 'Station readings added or revised'][i]}: ${result.value}`);
    }
  } else {
    throw new Error('Choose train, capture or maintain.');
  }
} finally { await db.close(); }

import { parseArgs } from 'node:util';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { heavenlyBetaTrialReport, trialWindow } from '../server/heavenly-beta-trial.mjs';

const { values } = parseArgs({ options: { from: { type: 'string' }, days: { type: 'string', default: '3' } } });
const window = trialWindow(values.from, Number(values.days));
const db = await openConfiguredFeedbackStore();
try {
  if (db.prepare) throw new Error('The Heavenly trial needs the configured Neon database.');
  console.log(JSON.stringify(await heavenlyBetaTrialReport(db, window), null, 2));
} finally { await db.close(); }

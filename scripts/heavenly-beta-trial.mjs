import { parseArgs } from 'node:util';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { heavenlyBetaTrialReport, trialWindow } from '../server/heavenly-beta-trial.mjs';

const { values } = parseArgs({ options: {
  from: { type: 'string' }, days: { type: 'string', default: '3' }, comparisons: { type: 'boolean' },
} });
const window = trialWindow(values.from, Number(values.days));
const db = await openConfiguredFeedbackStore(process.env, { readOnly: true });
try {
  if (db.prepare) throw new Error('The Heavenly trial needs the configured Neon database.');
  console.log(JSON.stringify(await heavenlyBetaTrialReport(db, window, { includeComparisons: values.comparisons }), null, 2));
} finally { await db.close(); }

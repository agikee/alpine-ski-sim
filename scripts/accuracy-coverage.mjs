import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { accuracyCoverageReport } from '../server/accuracy-coverage.mjs';
import { crowdEvidence } from '../server/crowd-validation.mjs';
import { feedbackTransaction, openConfiguredFeedbackStore } from '../server/feedback-store.mjs';

const { values } = parseArgs({ options: { visits: { type: 'string' }, 'cloud-heavenly': { type: 'boolean' } } });
const visits = values.visits ? crowdEvidence(JSON.parse(await readFile(values.visits, 'utf8'))) : [];
const db = await openConfiguredFeedbackStore(process.env, { readOnly: true });
try {
  if (values['cloud-heavenly'] && db.prepare) throw new Error('The Heavenly beta archive requires the configured Neon database.');
  const report = await feedbackTransaction(db, connection => accuracyCoverageReport(connection, {
    visits, cloudHeavenly: values['cloud-heavenly'],
  }), { readOnly: true });
  console.log(JSON.stringify(report, null, 2));
} finally { await db.close(); }

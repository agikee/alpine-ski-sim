import assert from 'node:assert/strict';
import { backup, DatabaseSync } from 'node:sqlite';
import { access, link, mkdir, mkdtemp, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { engineValidationReport } from '../server/engine-validation.mjs';
import { defaultFeedbackFile, feedbackCutoverLock, feedbackDirectory, postgresFeedbackFile } from '../server/feedback-store.mjs';
import { neonConnectionString, openPostgresFeedbackStore } from '../server/feedback-postgres.mjs';
import { fingerprintFeedback, readFeedbackSnapshot, restoreFeedbackSnapshot } from '../server/feedback-snapshot.mjs';
import { pilotReport } from '../server/forecast-pilot.mjs';
import { trailAccuracyReport } from '../server/trail-accuracy.mjs';

const { values } = parseArgs({ options: { 'credential-file': { type: 'string' }, activate: { type: 'boolean' } } });

async function validation(db) {
  const result = {
    station: await engineValidationReport(db),
    trails: await trailAccuracyReport(db, 'furano-jp'),
    pilot: await pilotReport(db),
  };
  // Databases can add floating-point terms in a different order during aggregation.
  return JSON.parse(JSON.stringify(result, (_key, value) =>
    typeof value === 'number' && !Number.isInteger(value) ? Number(value.toFixed(10)) : value));
}

async function migrate(uri, activate) {
  await access(feedbackCutoverLock);
  const session = await mkdtemp(join(feedbackDirectory, 'neon-cutover-'));
  const backupFile = join(session, 'feedback.sqlite');
  const guard = new DatabaseSync(defaultFeedbackFile);
  const source = new DatabaseSync(defaultFeedbackFile, { readOnly: true });
  let copied, target;
  try {
    guard.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    assert.equal(source.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    const snapshot = await readFeedbackSnapshot(source);
    const hashes = fingerprintFeedback(snapshot);
    const tables = source.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
      .map(row => row.name).filter(name => !name.startsWith('sqlite_'));
    assert.deepEqual(tables, Object.keys(snapshot).sort());
    const expected = await validation(source);
    await (await open(backupFile, 'wx', 0o600)).close();
    await backup(source, backupFile);
    copied = new DatabaseSync(backupFile, { readOnly: true });
    assert.equal(copied.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(fingerprintFeedback(await readFeedbackSnapshot(copied)), hashes);
    console.log(JSON.stringify({ backupFile, tables: Object.fromEntries(Object.entries(hashes).map(([table, item]) => [table, item.rows])) }));
    target = await openPostgresFeedbackStore(uri);
    const current = fingerprintFeedback(await readFeedbackSnapshot(target));
    const empty = Object.values(current).every(table => table.rows === 0);
    if (empty) await restoreFeedbackSnapshot(target, snapshot);
    assert.deepEqual(fingerprintFeedback(await readFeedbackSnapshot(target)), hashes);
    assert.deepEqual(await validation(target), expected);
    await writeFile(join(session, 'manifest.json'), JSON.stringify({ capturedAt: new Date().toISOString(), hashes }, null, 2) + '\n', { mode: 0o600 });
    if (activate) {
      // Publish the credential only after the complete reconciliation. An existing config is an error.
      const pending = join(session, '.feedback-postgres.url');
      await writeFile(pending, uri + '\n', { mode: 0o600, flag: 'wx' });
      try { await link(pending, postgresFeedbackFile); }
      finally { await unlink(pending); }
    }
    console.log(JSON.stringify({ reconciled: true, activeConfigWritten: activate, reportCount: hashes.reports.rows,
      totalRows: Object.values(hashes).reduce((sum, table) => sum + table.rows, 0) }));
  } finally {
    await target?.close();
    copied?.close();
    source.close();
    guard.close();
  }
}

try {
  if (!values['credential-file']) throw new Error('Pass --credential-file with the private Neon connection file.');
  const uri = neonConnectionString((await readFile(values['credential-file'], 'utf8')).trim());
  await mkdir(feedbackDirectory, { recursive: true, mode: 0o700 });
  await migrate(uri, values.activate === true);
} catch (error) {
  // Do not log rows, connection options, or fields from a failed parity comparison.
  console.error('Neon cutover failed', error.code ?? error.name,
    error.code === 'ERR_ASSERTION' ? 'Database verification differed.' : 'See the failed stage and retained SQLite backup.');
  process.exitCode = 1;
}

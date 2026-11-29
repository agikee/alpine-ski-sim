import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { forecastDirectory } from '../server/published-files.mjs';

const path = join(forecastDirectory(), '.weather-inputs.sqlite');
const report = { dailyRequests: [], providerWindows: [] };
if (existsSync(path)) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    if (exists.get('request_counts')) report.dailyRequests = db.prepare(
      "SELECT * FROM request_counts WHERE date>=date('now','-6 days') ORDER BY date DESC,provider,kind").all();
    if (exists.get('rate_windows')) report.providerWindows = db.prepare(
      'SELECT * FROM rate_windows ORDER BY provider,seconds').all().map(({ observed,reset,...row }) =>
      ({ ...row, observedAt: new Date(observed).toISOString(), resetsAt: new Date(reset).toISOString() }));
  } finally { db.close(); }
}
console.log(JSON.stringify(report, null, 2));

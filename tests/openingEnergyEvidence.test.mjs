import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openFeedbackStore } from '../server/feedback-store.mjs';

it('scores a firsthand majority against its own earlier paired forecast without a production edition', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alpine-paired-report-'));
  const database = join(directory, 'feedback.sqlite');
  const db = openFeedbackStore(database);
  try {
    const resort = 'ikon-bri', trail = 'sunshine', date = '2026-11-26';
    const folder = join(directory, resort);
    mkdirSync(folder);
    // Captured at 08:05 in Utah. Only later local hours can be scored.
    writeFileSync(join(folder, date + '.json'), JSON.stringify({
      version: 'opening-energy-v1', resort, date, capturedAt: '2026-11-26T15:05:00Z',
      rows: [8, 9, 10, 11].map(hour => ({ trail, hour, model: 'Spring Corn', candidate: 'Blue Ice', baseline: 'soft' })),
    }));
    const add = db.prepare('INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?)');
    for (const [hour, surface] of [[8, 'firm'], [9, 'firm'], [9, 'soft'], [9, 'firm'],
      [10, 'firm'], [10, 'soft'], [12, 'firm']]) {
      add.run(randomUUID(), resort, trail, date, hour, surface);
    }
    const output = execFileSync(process.execPath, ['scripts/opening-energy-evidence.mjs', 'report', '--directory', directory], {
      encoding: 'utf8', env: { ...process.env, ALPINE_FEEDBACK_PG_URL: '', ALPINE_FEEDBACK_DB: database },
    });
    const { result } = JSON.parse(output);
    expect(result.firsthandReports).toBe(7);
    expect(result.resorts.find(row => row.resort === resort)).toMatchObject({
      pairedTrailHours: 4, dates: 1, model: { scored: 1, correct: 0, missedFirm: 1 },
      baseline: { scored: 1, correct: 0 }, candidate: { scored: 1, correct: 1 },
    });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

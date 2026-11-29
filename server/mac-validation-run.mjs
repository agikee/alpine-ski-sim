import { access, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { operatorDepthReport } from './operator-depth.mjs';
import { dailyScorecard } from './daily-scorecard.mjs';
import { japanDepthVersion } from './japan-depth-trial.mjs';
import { depthShadowReport, daytimeDepthVersion, juneStationTrial } from './station-depth-shadow.mjs';
import { join } from 'node:path';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { writeJson } from './published-files.mjs';
import { dailyValidation, fixedTrialComparison } from './daily-validation.mjs';
import { openJournal, validationDirectory, shiftDate } from './opening-journal.mjs';

function pacific(iso) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

export function reportDue(last, now) {
  if (!last || last.evidenceStatus !== 'available' || last.trialComparisonPending ||
      ['unavailable','partial'].includes(last.daytimeDepth?.status) ||
      [last.depthShadow,last.juneStationTrial,last.japanDepthTrial].some(section => section?.status === 'unavailable')) return true;
  const [date, time] = pacific(now).split(' ');
  const due = (time >= '16:45' ? date : shiftDate(date, -1)) + ' 16:45';
  return pacific(last.generatedAt) < due;
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function latestReport(dir) {
  try { return JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function summary(dir, report) {
  return { report: join(dir, 'latest.md'), asOf: report.generatedAt, resorts: report.resortCount,
    currentOpenings: report.currentOpenings, trial: [report.trial.firstDate, report.trial.lastDate],
    settledDays: report.trial.settledDays };
}

// Both the validator and the half-hour Mac maintenance worker use this gate.
export async function refreshDailyReport({ onlyIfDue = false } = {}) {
  const dir = validationDirectory();
  const now = new Date();
  if (onlyIfDue) {
    const last = await latestReport(dir);
    if (!reportDue(last, now)) return { ...summary(dir, last), reused: true };
  }
  const journal = openJournal(dir, now);
  let db;
  try {
    try { db = await openConfiguredFeedbackStore(process.env, { readOnly: true }); }
    catch (error) { console.error('Feedback connection unavailable:', error.code ?? error.name); }
    const report = await dailyValidation(journal, db, now);
    report.operatorDepth = operatorDepthReport(journal, now);
    try { report.japanDepthTrial = await depthShadowReport(journal, db, now, { experiment: japanDepthVersion }); }
    catch (error) {
      report.japanDepthTrial = { status: 'unavailable' };
      console.error('Japan depth comparison unavailable:', error.code ?? error.name);
    }
    try {
      report.depthShadow = await depthShadowReport(journal, db, now);
      report.juneStationTrial = await depthShadowReport(journal, db, now, { experiment: juneStationTrial.version });
    }
    catch (error) {
      report.depthShadow = { status: 'unavailable' };
      console.error('Opening depth comparison unavailable:', error.code ?? error.name);
    }
    try { report.daytimeDepth = await depthShadowReport(journal, db, now, { experiment: daytimeDepthVersion }); }
    catch (error) {
      report.daytimeDepth = { status: 'unavailable' };
      console.error('Daytime depth comparison unavailable:', error.code ?? error.name);
    }
    const date = pacific(now).slice(0, 10);
    const trialFile = 'trial-' + report.trial.firstDate + '.json';
    let finalComparison;
    if (report.evidenceStatus === 'available' && report.trial.settledDays === 7 &&
        report.trial.endOfSkiDayPassed && !await exists(join(dir, trialFile))) {
      finalComparison = await fixedTrialComparison(db, report.trial, report.generatedAt, journal);
      if (finalComparison.daytimeDepth.status !== 'available') {
        finalComparison = null;
        report.trialComparisonPending = true;
      }
    }
    // Two workers may finish out of order. Only the newest report may replace latest.
    journal.exec('BEGIN IMMEDIATE');
    try {
      if (finalComparison && !await exists(join(dir, trialFile))) await writeJson(dir, trialFile, finalComparison);
      const prior = await latestReport(dir);
      if (!prior || prior.generatedAt <= report.generatedAt) {
        if (report.evidenceStatus === 'available') await writeJson(dir, date + '.json', report);
        const temp = join(dir, randomUUID() + '.tmp');
        try {
          await writeFile(temp, dailyScorecard(report), { mode: 0o600 });
          await rename(temp, join(dir, 'latest.md'));
        } finally { await rm(temp, { force: true }); }
        await writeJson(dir, 'latest.json', report);
      }
      journal.exec('COMMIT');
    } catch (error) { journal.exec('ROLLBACK'); throw error; }
    if (report.evidenceStatus !== 'available') throw new Error('Opening coverage saved; station and trail evidence unavailable. Next maintenance retries.');
    return summary(dir, report);
  } finally { try { await db?.close(); } finally { journal.close(); } }
}

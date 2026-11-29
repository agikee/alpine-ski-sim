import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { failureLabel, openJournal, openingCoverage, publicationEvidence, recordPoll } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { dailyValidation, fixedTrialComparison } from '../server/daily-validation.mjs';
import { reportDue } from '../server/mac-validation-run.mjs';
import { dailyScorecard } from '../server/daily-scorecard.mjs';

const ca = RESORT_REGISTRY['heavenly-tahoe'], jp = RESORT_REGISTRY['furano-jp'], bc = RESORT_REGISTRY['cypress-bc'];
const cleanup = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function journal(at) {
  const dir = mkdtempSync(join(tmpdir(), 'ski-day-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const db = openJournal(dir, at);
  cleanup.push(() => db.close());
  return { db, dir };
}

it('requires a full, fresh, locally dated edition with an independently timed weather input', () => {
  const now = new Date('2026-11-27T15:50Z');
  const revision = 'abc';
  const edition = { resortId: ca.id, forecastDate: '2026-11-27', fetchedAtMs: +now, completeForecast: true,
    publication: { revision, trails: ['ridge'], hourly: Array.from({ length: 8 }, (_, i) => ({ hour: i + 8, trailSnow: [{ surface: 'Blue Ice' }] })) },
    operations: { resortId: ca.id, date: '2026-11-27', hours: { open: 8.5 }, observedAt: now.toISOString() } };
  expect(publicationEvidence(ca, edition, now, +now)).toEqual(['saved', { revision, sourceTime: now.toISOString(), opening: 510 }]);
  expect(publicationEvidence(ca, edition, now, +now - 3600001)[0]).toBe('stale-or-unverifiable-weather');
  expect(publicationEvidence(ca, edition, now, +now + 1)[0]).toBe('stale-or-unverifiable-weather');
  expect(publicationEvidence(ca, { ...edition, forecastDate: '2026-11-26' }, now, +now)[0]).toBe('wrong-forecast-date');
  expect(publicationEvidence(ca, { ...edition, publication: { revision, hourly: [{ hour: 8 }] } }, now, +now)[0]).toBe('incomplete-edition');
  expect(publicationEvidence(ca, { ...edition, publication: { ...edition.publication, trails: ['ridge', 'glades'] } }, now, +now)[0]).toBe('incomplete-edition');
  expect(failureLabel('weather', new Error('Weather provider HTTP 429 at https://private/?key=secret'))).toBe('weather-http-429');
});

it('preserves first completion across a restart and never credits a retry at the cutoff', () => {
  const start = new Date('2026-11-27T12:00Z'), { db, dir } = journal(start);
  recordPoll(db, ca, 'publication', 'weather-http-429', new Date('2026-11-27T15:00Z'));
  recordPoll(db, ca, 'publication', 'saved', new Date('2026-11-27T16:30Z'), { opening: 510, revision: 'late' });
  const reopened = openJournal(dir, new Date('2026-11-27T17:00Z'));
  cleanup.push(() => reopened.close());
  recordPoll(reopened, ca, 'publication', 'saved', new Date('2026-11-27T17:00Z'), { opening: 510, revision: 'later' });
  const rows = reopened.prepare('SELECT * FROM polls').all();
  expect(openingCoverage(ca, '2026-11-27', rows, start, new Date('2026-11-27T18:00Z'))).toMatchObject({
    status: 'missed', reason: 'weather-http-429', cutoffLocal: '08:30', revision: 'late', attempts: 3 });
  expect(openingCoverage(bc, '2026-11-27', [], start, new Date('2026-11-27T15:00Z')).reason).toBe('no-recorded-preopening-publisher-attempt');
  expect(openingCoverage(ca, '2026-11-27', [], start, new Date('2026-11-27T15:00Z')).status).toBe('pending');
  expect(openingCoverage(jp, '2026-11-27', [], start, new Date('2026-11-27T15:00Z')).status).toBe('unmonitored');
});

it('compares identical future station hours, keeps firsthand reports separate and never fabricates seven monitored days', async () => {
  const start = new Date('2026-11-27T11:00Z'), { db } = journal(start), feedback = openFeedbackStore(':memory:');
  cleanup.push(() => feedback.close());
  const station = ca.snotelTriplet, at = '2026-11-27T15:00:00.000Z', date = '2026-11-27';
  recordPoll(db, ca, 'publication', 'saved', new Date(at), { revision: 'a' });
  const issue = feedback.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const observe = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
  for (const [hour, issuedAt] of [[8, at], [9, '2026-11-27T17:01:00.000Z'], [10, at]]) {
    issue.run(ca.id, station, date, hour, 'depthCm', issuedAt, 'v1', 'a', 2500, 30, 20);
    if (hour < 10) observe.run(ca.id, station, date, hour, 'depthCm', '2026-11-27T' + (hour + 8) + ':00:00.000Z', 28);
  }
  feedback.prepare('INSERT INTO forecasts VALUES (?,?,?,?,?,?)').run(ca.id,'trail',date,9,at,
    JSON.stringify({ surface: 'Blue Ice', baseline: 'soft', modelVersion: 'v1' }));
  feedback.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)').run('one',ca.id,'trail',date,9,'firm');
  feedback.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)').run('two',ca.id,'elsewhere',date,9,'soft');
  const report = await dailyValidation(db, feedback, new Date('2026-11-27T19:00Z'), [ca, jp]);
  expect(report.trial).toMatchObject({ firstDate: '2026-11-28', lastDate: '2026-12-04', settledDays: 0 });
  const r = report.resorts[0];
  expect(r.days).toHaveLength(7);
  expect(r.stationMetrics.depthCm).toMatchObject({ issued: 3, matched: 1, modelMae: 2, weatherBaselineMae: 8 });
  expect(r.stationMetrics.tempC.modelMae).toBeNull();
  expect(r.lastIndependentReading.depthCm).toBe('2026-11-27T17:00:00.000Z');
  expect(r.trailSurfaces).toMatchObject({ firsthandReports: 2, matchedTrailHours: 1, model: { accuracy: 1 }, weatherBaseline: { accuracy: 0 } });
  expect(r.days.at(-1).trailForecastArchive).toMatchObject({ firstIssuedAt: at, beforeOpening: true });
  expect(report.resorts[1].trailSurfaces).toMatchObject({ firsthandReports: 0, model: { accuracy: null } });
  expect(dailyScorecard(report)).toContain('1 · 2.00 / 8.00');
  const offline = await dailyValidation(db, null, new Date('2026-11-27T19:00Z'), [ca]);
  expect(offline.evidenceStatus).toBe('feedback-read-unavailable');
  expect(offline.resorts[0].trailSurfaces).toBeNull();
  expect(offline.currentOpenings.timely).toBe(1);
});

it('catches up after downtime and reruns after a database outage or the Pacific daily cutoff', () => {
  const prior = { generatedAt: '2026-11-27T00:46:00Z', evidenceStatus: 'available' };
  expect(reportDue(prior, '2026-11-28T00:44:00Z')).toBe(false);
  expect(reportDue(prior, '2026-11-28T00:45:00Z')).toBe(true);
  expect(reportDue(prior, '2026-11-30T18:00:00Z')).toBe(true);
  expect(reportDue({ ...prior, trialComparisonPending:true }, '2026-11-27T00:47:00Z')).toBe(true);
  expect(reportDue({ ...prior, daytimeDepth:{status:'partial'} }, '2026-11-27T00:47:00Z')).toBe(true);
  expect(reportDue({ ...prior, evidenceStatus: 'feedback-read-unavailable' }, '2026-11-27T00:47:00Z')).toBe(true);
});

it('waits for the last local deadline and freezes scores for the actual trial dates even on a later restart', async () => {
  const start = new Date('2026-11-27T12:00Z'), { db } = journal(start), feedback = openFeedbackStore(':memory:');
  cleanup.push(() => feedback.close());
  const finalMorning = new Date('2026-12-03T14:00Z');
  recordPoll(db, ca, 'publication', 'saved', finalMorning, { revision: 'early' });
  const early = await dailyValidation(db, feedback, finalMorning, [ca]);
  expect(early.trial).toMatchObject({ firstDate: '2026-11-27', lastDate: '2026-12-03', settledDays: 6, endOfSkiDayPassed: false });
  const later = new Date('2027-01-01T20:00Z');
  const late = await dailyValidation(db, feedback, later, [ca]);
  expect(late.trial).toMatchObject({ settledDays: 7, endOfSkiDayPassed: true });
  expect(late.trial.days[0].counts.missed).toBe(1);
  const expanded = await dailyValidation(db, feedback, later, [ca, jp]);
  expect(expanded.resortCount).toBe(2);
  expect(expanded.trial.members.map(r => r.id)).toEqual([ca.id]);
  const put = feedback.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)');
  put.run('one',ca.id,'trail','2026-11-27',9,'soft');
  put.run('two',ca.id,'trail','2026-12-04',9,'soft');
  const comparison = await fixedTrialComparison(feedback, late.trial, later.toISOString(), db);
  expect(comparison.resorts[0].trailSurfaces.firsthandReports).toBe(1);
  expect(comparison.depthShadow).toMatchObject({ firstDate: '2026-11-27', lastDate: '2026-12-03', status: 'available' });
  expect(comparison.days).toHaveLength(7);
  expect(comparison.days[0].resorts[0].morningDepth.status).toBe('no-recorded-eligible-reading');
});

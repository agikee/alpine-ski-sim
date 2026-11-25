import { SURFACE_CATEGORY, resortClock } from '../src/sim/trailReports.ts';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { activeCalibration, predictTrailSurface } from '../src/sim/surfaceCalibration.ts';
import { queryFeedback } from './feedback-store.mjs';

export function issuedBefore(row) {
  const resort = RESORT_REGISTRY[row.resort];
  const when = new Date(row.capturedAt);
  if (!resort || !Number.isFinite(when.getTime())) return false;
  const local = resortClock(resort.regionId, when);
  return local.date < row.date || (local.date === row.date && local.hour < row.hour);
}

// Each trail-hour contributes one example, irrespective of how often it was reported.
export async function matchedReports(db) {
  const rows = await queryFeedback(db, `
    SELECT resort, trail, date, hour, surface, CAST(count(*) AS INTEGER) AS votes, inputs, forecasts.capturedAt AS "capturedAt" FROM reports
    JOIN forecasts USING (resort, trail, date, hour)
    GROUP BY resort, trail, date, hour, surface, inputs, forecasts.capturedAt
    ORDER BY date, resort, trail, hour, votes DESC
  `);
  const examples = [];
  let disagreements = 0;
  const asIssuedByVersion = {};
  const totals = await queryFeedback(db, 'SELECT resort, CAST(count(*) AS INTEGER) AS received FROM reports GROUP BY resort ORDER BY resort');
  const received = totals.reduce((sum, row) => sum + row.received, 0);
  const byResort = Object.fromEntries(totals.map(row => [row.resort,
    { received: row.received, matchedHours: 0, disputedHours: 0, asIssuedByVersion: {} }]));
  for (let i = 0; i < rows.length;) {
    const first = rows[i++];
    let total = first.votes;
    while (i < rows.length && rows[i].date === first.date && rows[i].resort === first.resort &&
      rows[i].trail === first.trail && rows[i].hour === first.hour) total += rows[i++].votes;
    if (first.votes * 2 <= total) {
      disagreements++;
      byResort[first.resort].disputedHours++;
      continue;
    }
    const archived = JSON.parse(first.inputs);
    byResort[first.resort].matchedHours++;
    examples.push({ ...first, inputs: archived.inputs ?? archived, issuedSurface: archived.surface,
      version: archived.modelVersion, baseline: archived.baseline });
    if (archived.modelVersion !== undefined) {
      for (const scores of [asIssuedByVersion, byResort[first.resort].asIssuedByVersion]) {
        const metric = scores[archived.modelVersion] ??= { correct: 0, total: 0 };
        metric.total++;
        if (SURFACE_CATEGORY[archived.surface] === first.surface) metric.correct++;
      }
    }
  }
  return { examples, received, unmatched: received - rows.reduce((sum, row) => sum + row.votes, 0), disagreements, asIssuedByVersion, byResort };
}

function score(examples, scales) {
  let correct = 0, missedFirm = 0;
  const byResort = {};
  for (const row of examples) {
    const prediction = SURFACE_CATEGORY[predictTrailSurface(row.inputs, scales).surface];
    byResort[row.resort] ??= { correct: 0, total: 0 };
    byResort[row.resort].total++;
    if (row.surface === prediction) {
      correct++;
      byResort[row.resort].correct++;
    } else if (row.surface === 'firm') missedFirm++;
  }
  return { correct, total: examples.length, missedFirm, byResort };
}

export function trainCalibration(examples, active = activeCalibration, holdoutResort) {
  const allExamples = examples;
  if (holdoutResort) examples = examples.filter(row => row.resort !== holdoutResort);
  const dates = [...new Set(examples.map((row) => row.date))].sort();
  const freshDates = dates.filter((day) => day > active.validatedThrough);
  const holdoutDates = freshDates.slice(-Math.max(2, Math.ceil(dates.length * 0.25)));
  const cutoff = holdoutDates[0];
  const train = cutoff ? examples.filter((row) => row.date < cutoff) : examples;
  const test = cutoff ? examples.filter((row) => row.date >= cutoff) : [];
  const report = { trainingWindows: train.length, holdoutWindows: test.length, firstHoldoutDate: cutoff ?? null };
  const diverse = (rows) => new Set(rows.map((r) => r.surface)).size >= 2;
  if (holdoutDates.length < 2 || new Set(train.map((r) => r.date)).size < 4 ||
      train.length < 20 || test.length < 10 || !diverse(train) || !diverse(test)) {
    return { ...report, eligible: false, reason: 'Waiting for more independent trail-hours, ski days and surface types.' };
  }
  let scales = active.scales;
  const trainingBaseline = score(train, scales);
  let best = trainingBaseline;
  for (const wetness of [1, 0.8, 1.2]) {
    for (const powder of [1, 0.8, 1.2]) {
      const candidate = { wetness, powder };
      const fit = score(train, candidate);
      if (fit.correct > best.correct && fit.missedFirm <= trainingBaseline.missedFirm) {
        scales = candidate;
        best = fit;
      }
    }
  }
  const current = score(test, active.scales);
  const candidate = score(test, scales);
  const unseen = holdoutResort ? allExamples.filter(row => row.resort === holdoutResort && row.date >= cutoff) : [];
  const unseenCurrent = score(unseen, active.scales), unseenCandidate = score(unseen, scales);
  const unseenReport = holdoutResort ? { resort: holdoutResort, current: unseenCurrent, candidate: unseenCandidate } : undefined;
  const passesUnseen = !holdoutResort || (unseen.length >= 10 && new Set(unseen.map(row => row.date)).size >= 2 &&
    diverse(unseen) && unseenCandidate.correct >= unseenCurrent.correct && unseenCandidate.missedFirm <= unseenCurrent.missedFirm);
  const eligible = passesUnseen && candidate.correct > current.correct && candidate.missedFirm <= current.missedFirm &&
    Object.keys(current.byResort).every((resort) => candidate.byResort[resort].correct >= current.byResort[resort].correct);
  return {
    ...report, current, candidate, unseenResort: unseenReport, eligible, scales,
    reason: eligible ? 'Improved agreement on held-out dates.' : 'The candidate did not pass the held-out comparison.',
    model: eligible ? { version: active.version + 1, validatedThrough: dates.at(-1), scales } : undefined,
  };
}

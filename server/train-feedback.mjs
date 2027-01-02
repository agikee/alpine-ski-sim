import { SURFACES, SURFACE_CATEGORY, resortClock } from '../src/sim/trailReports.ts';
import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { activeCalibration, predictTrailSurface } from '../src/sim/surfaceCalibration.ts';
import { queryFeedback } from './feedback-store.mjs';

export function issuedBefore(row) {
  const resort = SIMULATOR_REGISTRY[row.resort];
  const when = new Date(row.capturedAt);
  if (!resort || !Number.isFinite(when.getTime())) return false;
  const local = resortClock(resort.regionId, when);
  return local.date < row.date || (local.date === row.date && local.hour < row.hour);
}

export function archivedForecast(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

// Each trail-hour contributes one example, irrespective of how often it was reported.
export async function matchedReports(db, dates) {
  const filter = dates ? 'WHERE reports.date BETWEEN ? AND ?' : '';
  const bounds = dates ?? [];
  const rows = await queryFeedback(db, `
    SELECT resort, trail, date, hour, surface, CAST(count(*) AS INTEGER) AS votes, inputs, forecasts.capturedAt AS "capturedAt" FROM reports
    LEFT JOIN forecasts USING (resort, trail, date, hour)
    ${filter}
    GROUP BY resort, trail, date, hour, surface, inputs, forecasts.capturedAt
    ORDER BY date, resort, trail, hour, votes DESC, surface
  `, ...bounds);
  const examples = [];
  let received = 0, unmatched = 0, disagreements = 0;
  const asIssuedByVersion = {};
  const byResort = {};
  for (let i = 0; i < rows.length;) {
    const first = rows[i++];
    let total = first.votes;
    while (i < rows.length && rows[i].date === first.date && rows[i].resort === first.resort &&
      rows[i].trail === first.trail && rows[i].hour === first.hour) total += rows[i++].votes;
    const summary = byResort[first.resort] ??= { received: 0, matchedHours: 0, disputedHours: 0, asIssuedByVersion: {} };
    summary.received += total;
    received += total;
    if (first.capturedAt === null) { unmatched += total; continue; }
    if (first.votes * 2 <= total) {
      disagreements++;
      summary.disputedHours++;
      continue;
    }
    const archived = archivedForecast(first.inputs);
    summary.matchedHours++;
    const example = { ...first, totalVotes: total, inputs: archived?.inputs ?? archived, issuedSurface: archived?.surface,
      version: archived?.modelVersion, revision: archived?.publicationRevision, baseline: archived?.baseline };
    examples.push(example);
    if (example.version && Object.hasOwn(SURFACE_CATEGORY, example.issuedSurface) && issuedBefore(example)) {
      for (const scores of [asIssuedByVersion, summary.asIssuedByVersion]) {
        const metric = scores[example.version] ??= { correct: 0, total: 0 };
        metric.total++;
        if (SURFACE_CATEGORY[example.issuedSurface] === first.surface) metric.correct++;
      }
    }
  }
  return { examples, received, unmatched, disagreements, asIssuedByVersion, byResort };
}

export const feedbackHoldout = 'auto';
export const featureNames = ['temp', 'wetness', 'powder', 'crust', 'ice', 'mogulM', 'corduroy'];
const isFirmOrIcy = surface => surface === 'firm' || surface === 'icy';

export function replayable(row) {
  return Object.hasOwn(SURFACES, row.surface) && featureNames.every(name => Number.isFinite(row.inputs?.[name]));
}

function score(examples, predict) {
  let correct = 0, missedFirm = 0, firm = 0, total = 0;
  const byResort = {};
  for (const row of examples) {
    const prediction = predict(row);
    if (!Object.hasOwn(SURFACES, prediction)) continue;
    const local = byResort[row.resort] ??= { correct: 0, total: 0, missedFirm: 0 };
    local.total++;
    total++;
    if (isFirmOrIcy(row.surface)) firm++;
    if (row.surface === prediction) { correct++; local.correct++; }
    else if (isFirmOrIcy(row.surface) && !isFirmOrIcy(prediction)) { missedFirm++; local.missedFirm++; }
  }
  return { correct, total, accuracy: total ? correct / total : null, missedFirm, firm, byResort };
}

function scoreScales(rows, scales) {
  return score(rows, row => SURFACE_CATEGORY[predictTrailSurface(row.inputs, scales).surface]);
}

function sample(rows, requiredHours, requiredDates) {
  const hours = rows.length, dates = new Set(rows.map(row => row.date)).size;
  const categories = [...new Set(rows.map(row => row.surface))].sort();
  return { hours, dates, categories, requiredHours, requiredDates, requiredCategories: 2,
    ready: hours >= requiredHours && dates >= requiredDates && categories.length >= 2 };
}

function compare(rows, current, candidate) {
  // Some legacy forecasts lack a weather baseline. All three paired scores use the identical subset.
  const paired = rows.filter(row => Object.hasOwn(SURFACES, row.baseline));
  return { current: scoreScales(rows, current), candidate: scoreScales(rows, candidate),
    baselineComparison: { current: scoreScales(paired, current), candidate: scoreScales(paired, candidate),
      weather: score(paired, row => row.baseline) } };
}

function resortRegressions(split, { current, candidate }) {
  const failures = [];
  for (const [resort, before] of Object.entries(current.byResort)) {
    const after = candidate.byResort[resort];
    if (after.correct < before.correct) failures.push({ split, resort, metric: 'correct', current: before.correct, candidate: after.correct });
    if (after.missedFirm > before.missedFirm) failures.push({ split, resort, metric: 'missedFirm', current: before.missedFirm, candidate: after.missedFirm });
  }
  return failures;
}

function splitByDate(examples, active, holdoutResort) {
  const pool = holdoutResort ? examples.filter(row => row.resort !== holdoutResort) : examples;
  const dates = [...new Set(pool.map(row => row.date))].sort();
  const freshDates = dates.filter(day => day > active.validatedThrough);
  const holdoutDates = freshDates.slice(-Math.max(2, Math.ceil(dates.length * 0.25)));
  const cutoff = holdoutDates[0];
  const train = cutoff ? pool.filter(row => row.date < cutoff) : pool;
  const test = cutoff ? pool.filter(row => row.date >= cutoff) : [];
  const unseen = cutoff && holdoutResort ? examples.filter(row => row.resort === holdoutResort && row.date >= cutoff) : [];
  return { dates, cutoff, train, test, unseen };
}

function resolveHoldoutResort(examples, active, requestedHoldout) {
  if (!requestedHoldout) return undefined;
  if (requestedHoldout !== 'auto') return requestedHoldout;
  const counts = new Map();
  for (const row of examples) counts.set(row.resort, (counts.get(row.resort) ?? 0) + 1);
  if (counts.size < 2) return undefined;
  // Prefer holding out a secondary reporting resort with enough later-date evidence
  // while keeping the primary reporting resort(s) in the fitting pool.
  const candidates = [...counts.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  for (const [resort] of candidates) {
    const { train, test, unseen } = splitByDate(examples, active, resort);
    if (sample(train, 20, 4).ready && sample(test, 10, 2).ready && sample(unseen, 10, 2).ready) {
      return resort;
    }
  }
  return undefined;
}

export function trainCalibration(examples, active = activeCalibration, requestedHoldout) {
  const holdoutResort = resolveHoldoutResort(examples, active, requestedHoldout);
  const { dates, cutoff, train, test, unseen } = splitByDate(examples, active, holdoutResort);
  const splits = { fit: sample(train, 20, 4), laterDates: sample(test, 10, 2) };
  if (holdoutResort) splits.heldOutResort = sample(unseen, 10, 2);
  const report = { trainingWindows: train.length, holdoutWindows: test.length, firstHoldoutDate: cutoff ?? null,
    holdoutResort: holdoutResort ?? null, splits };
  if (!splits.fit.ready || !splits.laterDates.ready) {
    return { ...report, status: 'waiting-for-evidence', eligible: false, reason: 'Waiting for fitting and later-date observations.' };
  }
  const baseScales = { wetness: active.scales.wetness, powder: active.scales.powder, ice: active.scales.ice ?? 1 };
  let scales = baseScales;
  const trainingBaseline = scoreScales(train, baseScales);
  let best = trainingBaseline;
  const driftFromUnit = s => Math.hypot(s.wetness - 1, s.powder - 1, (s.ice ?? 1) - 1);
  let bestDrift = driftFromUnit(baseScales);
  const grid = [1, 0.92, 1.08, 0.85, 1.16, 0.8, 1.2, 0.75, 1.25];
  for (const wetness of grid) {
    for (const powder of grid) {
      for (const ice of grid) {
        const candidate = { wetness, powder, ice };
        const fit = scoreScales(train, candidate);
        if (fit.missedFirm > trainingBaseline.missedFirm) continue;
        const drift = driftFromUnit(candidate);
        const strictlyBetter =
          fit.correct > best.correct ||
          (fit.correct === best.correct && fit.missedFirm < best.missedFirm) ||
          (fit.correct === best.correct && fit.missedFirm === best.missedFirm && drift + 1e-9 < bestDrift);
        if (strictlyBetter) {
          scales = candidate;
          best = fit;
          bestDrift = drift;
        }
      }
    }
  }
  const later = compare(test, baseScales, scales);
  const unseenResort = holdoutResort ? { resort: holdoutResort, ...compare(unseen, baseScales, scales) } : undefined;
  const comparison = { ...report, ...later, unseenResort, scales };
  if (holdoutResort && !splits.heldOutResort.ready) {
    return { ...comparison, status: 'waiting-for-evidence', eligible: false, reason: 'Waiting for independent dates and surfaces at the held-out resort.' };
  }
  const failedChecks = resortRegressions('laterDates', later);
  if (later.candidate.correct <= later.current.correct) {
    failedChecks.push({ split: 'laterDates', metric: 'overallImprovement', current: later.current.correct, candidate: later.candidate.correct });
  }
  if (unseenResort) failedChecks.push(...resortRegressions('heldOutResort', unseenResort));
  const eligible = failedChecks.length === 0;
  const validatedThrough = [dates.at(-1), ...unseen.map(row => row.date)].sort().at(-1);
  return { ...comparison, failedChecks, status: eligible ? 'candidate-ready' : 'candidate-rejected', eligible,
    reason: eligible ? 'Improved agreement on later dates and passed the resort checks.' : 'The candidate did not pass the held-out comparison.',
    model: eligible ? { version: active.version + 1, validatedThrough, scales } : undefined };
}

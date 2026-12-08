import { RESORT_LIST, SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback, feedbackTransaction } from './feedback-store.mjs';
import { scoringStation } from './engine-validation.mjs';
import { validationStation } from './station-observations.mjs';
import { matchedReports, issuedBefore } from './train-feedback.mjs';
import { scoreTrailHours } from './trail-accuracy.mjs';
import { openingCoverage, operationsStatusCoverage, shiftDate, wallTime } from './opening-journal.mjs';
import { morningDepthCoverage } from './morning-depth.mjs';
import { operatorDepthReport } from './operator-depth.mjs';
import { japanDepthVersion } from './japan-depth-trial.mjs';
import { depthShadowReport, daytimeDepthVersion, juneStationTrial } from './station-depth-shadow.mjs';
import { nwsWeatherShadowReport } from './nws-weather-shadow.mjs';
import { ecccWeatherShadowReport } from './eccc-weather-shadow.mjs';
import { jmaWeatherShadowReport } from './jma-weather-shadow.mjs';

const week = start => Array.from({ length: 7 }, (_, i) => shiftDate(start, i));
const metricNames = ['depthCm', 'tempC'];

async function readWindow(db, from, to, now) {
  const scores = await queryFeedback(db, `SELECT f.resort, f.station, f.date, f.metric,
    CAST(count(*) AS INTEGER) issued, CAST(count(o.value) AS INTEGER) matched,
    sum(abs(f.value-o.value)) AS "modelError", sum(abs(f.weatherValue-o.value)) AS "baselineError"
    FROM station_forecasts f LEFT JOIN station_observations o ON o.resort=f.resort AND o.station=f.station
    AND o.date=f.date AND o.hour=f.hour AND o.metric=f.metric AND o.observedAt>f.issuedAt AND o.observedAt<=?
    WHERE f.date BETWEEN ? AND ? AND f.issuedAt<=? GROUP BY f.resort,f.station,f.date,f.metric`, now, from, to, now);
  const observations = await queryFeedback(db, `SELECT resort,station,date,metric,CAST(count(*) AS INTEGER) samples,
    max(observedAt) latest FROM station_observations WHERE date BETWEEN ? AND ? AND observedAt<=?
    GROUP BY resort,station,date,metric`, from, to, now);
  const trailCounts = await queryFeedback(db, `SELECT resort,date,CAST(count(*) AS INTEGER) received
    FROM reports WHERE date BETWEEN ? AND ? GROUP BY resort,date`, from, to);
  const trailForecasts = await queryFeedback(db, `SELECT resort,date,min(capturedAt) AS "firstIssuedAt",
    CAST(count(*) AS INTEGER) AS "issuedTrailHours" FROM forecasts WHERE date BETWEEN ? AND ? AND capturedAt<=?
    GROUP BY resort,date`, from, to, now);
  const { examples } = await matchedReports(db, [from, to]);
  return { scores, observations, trailCounts, trailForecasts, examples: examples.filter(issuedBefore) };
}

async function readEvidence(db, from, to, now) {
  const window = await readWindow(db, from, to, now);
  const latest = await queryFeedback(db, `SELECT resort,station,metric,max(observedAt) latest
    FROM station_observations WHERE observedAt<=? GROUP BY resort,station,metric`, now);
  const [evaluation] = await queryFeedback(db, 'SELECT assessedAt AS "assessedAt", result FROM evaluation WHERE id=1 AND assessedAt<=?', now);
  let learning = null;
  if (evaluation) {
    let saved;
    try { saved = JSON.parse(evaluation.result); } catch { /* A legacy evaluation may lack a readable learning summary. */ }
    if (saved?.splits?.fit && saved.splits.laterDates) {
      const { status, received, usableTrailHours, rejectedPairs, invalidInputs, unmatched, disagreements,
        activeVersion, holdoutResort, splits, candidateId, reason, failedChecks } = saved;
      learning = { assessedAt: evaluation.assessedAt, batch: saved.batch, status, received, usableTrailHours, rejectedPairs, invalidInputs,
        unmatched, disagreements, activeVersion, holdoutResort, splits, candidateId, reason, failedChecks };
    }
  }
  return { ...window, latest, learning };
}

function stationMetrics(evidence, resort, dates) {
  if (!evidence) return null;
  const station = validationStation(resort);
  const eligible = scoringStation(resort);
  return Object.fromEntries(metricNames.map(metric => {
    const belongs = row => row.resort === resort.id && row.station === station?.id && row.metric === metric;
    const included = row => belongs(row) && dates.includes(row.date);
    const observations = evidence.observations.filter(included);
    const scores = evidence.scores.filter(included);
    const sum = (rows, key) => rows.reduce((n, row) => n + Number(row[key] ?? 0), 0);
    const issued = sum(scores, 'issued'), matched = sum(scores, 'matched'), samples = sum(observations, 'samples');
    const sensor = metric === 'depthCm' ? 'depth' : 'temperature';
    let gap = null;
    if (!station) gap = 'no-configured-station';
    else if (!station[sensor]) gap = 'metric-unavailable-at-station';
    else if (!eligible?.[sensor]) gap = 'outside-scoring-elevation';
    else if (!samples && !issued) gap = 'no-readings-or-issued-estimates';
    else if (!samples) gap = 'no-readings-in-window';
    else if (!issued) gap = 'no-issued-estimates';
    else if (!matched) gap = 'no-later-reading-at-issued-hour';
    return [metric, { readings: samples, lastReadingInWindow: observations.map(r => r.latest).sort().at(-1) ?? null,
      issued, matched, modelMae: matched ? sum(scores, 'modelError') / matched : null,
      weatherBaselineMae: matched ? sum(scores, 'baselineError') / matched : null, gap }];
  }));
}

function trailMetrics(evidence, resort, dates) {
  if (!evidence) return null;
  const included = row => row.resort === resort.id && dates.includes(row.date);
  const received = evidence.trailCounts.filter(included).reduce((sum, row) => sum + row.received, 0);
  const rows = evidence.examples.filter(included);
  const scores = scoreTrailHours(rows);
  return { firsthandReports: received, matchedTrailHours: rows.length, matchedDates: scores.dates,
    model: scores.model, pairedModel: scores.pairedModel, weatherBaseline: scores.baseline };
}

function statusCounts(rows) {
  const counts = { timely: 0, missed: 0, pending: 0, unmonitored: 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}

// The nightly receipt covers all playable areas, including maps outside the
// fixed station trial. Keep the denominator even on dates with no readings.
export async function closedDayEvidence(connection, date, now) {
  const data = await readWindow(connection, date, date, now.toISOString());
  const ids = Object.keys(SIMULATOR_REGISTRY).sort();
  const byResort = {}, withoutEvidence = [];
  for (const id of ids) {
    const resort = SIMULATOR_REGISTRY[id];
    const station = stationMetrics(data, resort, [date]);
    const trail = trailMetrics(data, resort, [date]);
    const issued = Number(data.trailForecasts.find(row => row.resort === id)?.issuedTrailHours ?? 0);
    if (issued || trail.firsthandReports || Object.values(station).some(metric => metric.issued || metric.readings)) {
      byResort[id] = { station, issuedTrailHours: issued, trail };
    } else withoutEvidence.push(id);
  }
  return { date, assessedAt: now.toISOString(), resortCount: ids.length, byResort, withoutEvidence };
}

export async function dailyValidation(journal, db, now = new Date(), resorts = RESORT_LIST) {
  const startedAt = journal.prepare('SELECT started FROM monitor WHERE id=1').get().started;
  // The trial has a fixed cohort. New playable resorts immediately join the rolling daily report.
  const profiles = resorts.map(({ id, name, regionId, baseElevationM, summitElevationM, snotelTriplet, snotelElevationM, snotelName }) =>
    ({ id, name, regionId, baseElevationM, summitElevationM, snotelTriplet, snotelElevationM, snotelName }));
  journal.prepare('INSERT OR IGNORE INTO trial_roster VALUES (1,?)').run(JSON.stringify(profiles));
  const members = JSON.parse(journal.prepare('SELECT members FROM trial_roster WHERE id=1').get().members);
  // Start the common trial on a date for which every resort can still be monitored before opening.
  const firstDate = members.map(r => {
    const start = resortClock(r.regionId, new Date(startedAt));
    return shiftDate(start.date, start.hour >= 8 ? 1 : 0);
  }).sort().at(-1);
  const trialDates = week(firstDate);
  const localDates = resorts.map(r => resortClock(r.regionId, now).date).sort();
  const from = shiftDate(localDates[0], -6), to = localDates.at(-1);
  const polls = journal.prepare('SELECT * FROM polls WHERE date BETWEEN ? AND ? OR date BETWEEN ? AND ?')
    .all(from, to, firstDate, trialDates[6]);
  let evidence, evidenceStatus = 'available';
  try {
    if (!db) throw new Error('No connection');
    evidence = await feedbackTransaction(db, c => readEvidence(c, from, to, now.toISOString()), { readOnly: true });
  } catch (error) {
    evidenceStatus = 'feedback-read-unavailable';
    console.error('Station and trail evidence unavailable:', error.code ?? error.name);
  }
  const trialDays = trialDates.map(date => {
    const openings = members.map(resort => ({ resort: resort.id, ...openingCoverage(resort, date,
      polls.filter(p => p.resort === resort.id && p.date === date), startedAt, now) }));
    return { date, resorts: openings, counts: statusCounts(openings) };
  });
  const entries = resorts.map(resort => {
    const local = resortClock(resort.regionId, now);
    const dates = week(shiftDate(local.date, -6));
    const rows = polls.filter(p => p.resort === resort.id);
    const coverage = date => openingCoverage(resort, date, rows.filter(p => p.date === date), startedAt, now);
    const station = validationStation(resort);
    const latest = evidence?.latest.filter(r => r.resort === resort.id && r.station === station?.id);
    const lastCheck = rows.filter(p => p.kind === 'station' && dates.includes(p.date)).sort((a,b) => b.lastAt.localeCompare(a.lastAt))[0];
    return { resort: resort.id, name: resort.name, localDate: local.date, station: station ? { id: station.id, provider: station.provider } : null,
      lastStationPoll: lastCheck ? { at: lastCheck.lastAt, outcome: lastCheck.outcome } : null,
      lastIndependentReading: latest ? Object.fromEntries(metricNames.map(m => [m, latest.find(r => r.metric === m)?.latest ?? null])) : null,
      operations: operationsStatusCoverage(journal, resort, local.date),
      stationMetrics: stationMetrics(evidence, resort, dates), trailSurfaces: trailMetrics(evidence, resort, dates),
      days: dates.map(date => {
        const opening = coverage(date);
        const frozen = evidence?.trailForecasts.find(row => row.resort === resort.id && row.date === date);
        const issued = frozen && wallTime(resort.regionId, frozen.firstIssuedAt);
        const cutoffMinutes = Number(opening.cutoffLocal.slice(0,2)) * 60 + Number(opening.cutoffLocal.slice(3));
        const beforeOpening = issued && (issued.date < date || (issued.date === date &&
          issued.minutes < cutoffMinutes));
        return { date, opening, morningDepth: morningDepthCoverage(journal, resort, date, opening, now),
          trailForecastArchive: evidence ? { issuedTrailHours: frozen?.issuedTrailHours ?? 0,
          firstIssuedAt: frozen?.firstIssuedAt ?? null, beforeOpening: frozen ? beforeOpening : null } : null,
          stationMetrics: stationMetrics(evidence, resort, [date]), trailSurfaces: trailMetrics(evidence, resort, [date]) };
      }) };
  });
  const endOfSkiDayPassed = members.every(resort => {
    const local = wallTime(resort.regionId, now);
    return local.date > trialDates[6] || (local.date === trialDates[6] && local.minutes >= 16 * 60 + 45);
  });
  let regionalWeatherShadow;
  try {
    regionalWeatherShadow = await nwsWeatherShadowReport(journal, db, now, resorts);
  } catch (error) {
    regionalWeatherShadow = { provider: 'NWS', status: 'unavailable' };
    console.error('Regional NWS weather comparison unavailable:', error.code ?? error.name);
  }
  try {
    regionalWeatherShadow.canadaEccc = await ecccWeatherShadowReport(journal, db, now, resorts);
  } catch (error) {
    regionalWeatherShadow.canadaEccc = { provider: 'ECCC', status: 'unavailable' };
    console.error('Regional ECCC weather comparison unavailable:', error.code ?? error.name);
  }
  try {
    regionalWeatherShadow.japanJma = await jmaWeatherShadowReport(journal, db, now, resorts);
  } catch (error) {
    regionalWeatherShadow.japanJma = { provider: 'JMA', status: 'unavailable' };
    console.error('Regional JMA weather comparison unavailable:', error.code ?? error.name);
  }
  return { generatedAt: now.toISOString(), monitorStartedAt: startedAt, evidenceStatus, feedbackLearning: evidence?.learning ?? null, resortCount: entries.length,
    currentOpenings: statusCounts(entries.map(r => r.days.at(-1).opening)),
    trial: { firstDate, lastDate: trialDates[6], members, days: trialDays, endOfSkiDayPassed,
      settledDays: trialDays.filter(d => d.resorts.every(r => r.cutoffPassed)).length },
    regionalWeatherShadow,
    resorts: entries };
}

// The final comparison uses identical ski dates worldwide, even after a delayed Mac restart.
export async function fixedTrialComparison(db, trial, now, journal) {
  const dates = week(trial.firstDate);
  return feedbackTransaction(db, async connection => {
    const evidence = await readEvidence(connection, trial.firstDate, trial.lastDate, now);
    const result = { asOf: now, ...trial, resorts: trial.members.map(resort => ({
      resort: resort.id, stationMetrics: stationMetrics(evidence, resort, dates), trailSurfaces: trailMetrics(evidence, resort, dates),
    })) };
    if (journal) {
      const instant = new Date(now);
      result.operatorDepth = operatorDepthReport(journal, instant, trial);
      result.depthShadow = await depthShadowReport(journal, connection, instant, { trial });
      result.daytimeDepth = await depthShadowReport(journal, connection, instant, { trial, experiment: daytimeDepthVersion });
      result.juneStationTrial = await depthShadowReport(journal, connection, instant, { trial, experiment: juneStationTrial.version });
      result.japanDepthTrial = await depthShadowReport(journal, connection, instant, { trial, experiment: japanDepthVersion });
      const members = new Map(trial.members.map(resort => [resort.id, resort]));
      result.days = trial.days.map(day => ({ ...day, resorts: day.resorts.map(opening => ({
        ...opening, morningDepth: morningDepthCoverage(journal, members.get(opening.resort), day.date, opening, instant),
      })) }));
    }
    return result;
  }, { readOnly: true });
}

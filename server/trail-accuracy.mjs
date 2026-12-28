import { SIMULATOR_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { archivedForecast, issuedBefore, matchedReports } from './train-feedback.mjs';
import { queryFeedback } from './feedback-store.mjs';

const isFirmOrIcy = surface => surface === 'firm' || surface === 'icy';

function classify(rows, pick, coverage = () => true) {
  const included = rows.filter(coverage);
  let scored = 0, correct = 0, firm = 0, missedFirm = 0;
  for (const row of included) {
    const forecast = pick(row);
    if (!forecast) continue;
    scored++;
    if (forecast === row.surface) correct++;
    if (isFirmOrIcy(row.surface)) {
      firm++;
      if (!isFirmOrIcy(forecast)) missedFirm++;
    }
  }
  return { scored, correct, accuracy: scored ? correct / scored : null, firm, missedFirm,
    missedFirmRate: firm ? missedFirm / firm : null };
}

export function scoreTrailHours(rows) {
  const model = row => SURFACE_CATEGORY[row.issuedSurface];
  return {
    dates: new Set(rows.map(row => row.date)).size,
    model: classify(rows, model),
    pairedModel: classify(rows, model, row => Boolean(row.baseline)),
    baseline: classify(rows, row => row.baseline),
  };
}

export function firmToSoftWindows(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.resort, row.trail, row.date]);
    const group = grouped.get(key) ?? [];
    group.push(row);
    grouped.set(key, group);
  }
  const windows = [];
  for (const group of grouped.values()) {
    group.sort((a, b) => a.hour - b.hour);
    for (let i = 1; i < group.length; i++) {
      const firm = group[i - 1], soft = group[i];
      if (!isFirmOrIcy(firm.surface) || soft.surface !== 'soft' || soft.hour - firm.hour > 3) continue;
      windows.push({ firm, soft });
      break;
    }
  }
  return windows;
}

export function minutesOutsideBracket(predictedHour, firmHour, softHour) {
  return predictedHour == null ? null : 60 * Math.max(0, firmHour - predictedHour, predictedHour - softHour);
}

export async function softeningReport(db, rows) {
  const samples = [];
  for (const { firm, soft } of firmToSoftWindows(rows)) {
    const forecasts = await queryFeedback(db,
      'SELECT hour, capturedAt AS "capturedAt", inputs FROM forecasts WHERE resort=? AND trail=? AND date=? ORDER BY hour',
      firm.resort, firm.trail, firm.date);
    const eligible = forecasts.filter(row => issuedBefore({ ...firm, capturedAt: row.capturedAt }));
    const hourly = eligible.flatMap(row => {
      const saved = archivedForecast(row.inputs);
      return saved ? [{ hour: row.hour, label: SURFACE_CATEGORY[saved.surface], baseline: saved.baseline }] : [];
    });
    if (!hourly.some(row => row.hour === firm.hour) || !hourly.some(row => row.hour === soft.hour)) continue;
    const model = hourly.find(row => row.label === 'soft')?.hour;
    const baseline = hourly.find(row => row.baseline === 'soft')?.hour;
    samples.push({ resort: firm.resort, date: firm.date, trail: firm.trail, firmHour: firm.hour, softHour: soft.hour,
      predictedHour: model ?? null, baselineHour: baseline ?? null,
      minutesOutsideBracket: minutesOutsideBracket(model, firm.hour, soft.hour),
      baselineMinutesOutsideBracket: minutesOutsideBracket(baseline, firm.hour, soft.hour) });
  }
  const model = samples.flatMap(row => row.minutesOutsideBracket === null ? [] : [row.minutesOutsideBracket]);
  const baseline = samples.flatMap(row => row.baselineMinutesOutsideBracket === null ? [] : [row.baselineMinutesOutsideBracket]);
  const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  return { observedTransitions: samples.length, predictedTransitions: model.length, baselineTransitions: baseline.length,
    meanMinutesOutsideBracket: mean(model), baselineMeanMinutesOutsideBracket: mean(baseline), samples };
}

export async function trailAccuracyReport(db, holdoutResort) {
  const { examples, received, unmatched, disagreements, byResort } = await matchedReports(db);
  const archiveRows = await queryFeedback(db, `SELECT resort, CAST(count(*) AS INTEGER) AS hours,
    CAST(count(DISTINCT date) AS INTEGER) AS dates, max(date) AS "latestDate" FROM forecasts GROUP BY resort`);
  const archive = new Map(archiveRows.map(row => [row.resort, row]));
  const accepted = examples.filter(row => issuedBefore(row) && Boolean(SURFACE_CATEGORY[row.issuedSurface]));
  const dates = [...new Set(accepted.map(row => row.date))].sort();
  const fromDate = dates.at(-Math.max(2, Math.ceil(dates.length / 4))) ?? dates[0] ?? null;
  const later = accepted.filter(row => row.date >= fromDate);
  return {
    archivedTrailHours: archiveRows.reduce((sum, row) => sum + row.hours, 0),
    received, unmatched, disagreements, rejectedPairs: examples.length - accepted.length,
    all: scoreTrailHours(accepted), laterDates: { fromDate, ...scoreTrailHours(later) },
    unseenResort: holdoutResort ? { resort: holdoutResort, ...scoreTrailHours(later.filter(row => row.resort === holdoutResort)) } : undefined,
    asIssuedByVersion: Object.fromEntries([...new Set(accepted.map(row => row.version ?? 'unknown'))]
      .map(version => [version, scoreTrailHours(accepted.filter(row => (row.version ?? 'unknown') === version))])),
    byResort: Object.fromEntries(Object.keys(SIMULATOR_REGISTRY).map(id => [id, {
      archivedTrailHours: archive.get(id)?.hours ?? 0, archivedDates: archive.get(id)?.dates ?? 0,
      latestArchivedDate: archive.get(id)?.latestDate ?? null, received: byResort[id]?.received ?? 0,
      ...scoreTrailHours(accepted.filter(row => row.resort === id)),
    }])),
    timeToSoftening: await softeningReport(db, accepted),
  };
}

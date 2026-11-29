import { gunzipSync } from 'node:zlib';
import { currentOperations, forecastSource, OPERATIONS_MAX_AGE_MS, PILOT_RESORT } from '../src/sim/forecastTrust.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock, SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';
import { scoreTrailHours, softeningReport } from './trail-accuracy.mjs';
import { issuedBefore, matchedReports } from './train-feedback.mjs';

const resort = getResortProfile(PILOT_RESORT);
const dayMs = 86_400_000;
const stepMs = 15 * 60_000;
const asDay = value => new Date(value).toISOString().slice(0, 10);
const skiHour = row => JSON.stringify([row.date, row.hour, row.trail]);

function unknownLiftReason(edition, current, tick) {
  if (!edition) return 'noEdition';
  if (!edition.operations) return 'noPublishedObservation';
  if (current?.lift === 'scheduled') return 'scheduledOnly';
  if (current) return 'noConfirmedPrimaryLift';
  if (tick - Date.parse(edition.operations.observedAt) > OPERATIONS_MAX_AGE_MS) return 'expiredObservation';
  return 'inapplicableObservation';
}

export function trialWindow(from, days, now = new Date()) {
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error('Choose a trial length from one to 14 days.');
  const today = resortClock(resort.regionId, now).date;
  const earliest = from ?? asDay(Date.parse(today) - (days - 1) * dayMs);
  const start = Date.parse(earliest + 'T00:00:00Z');
  if (!Number.isFinite(start) || asDay(start) !== earliest || earliest > today) throw new Error('Choose a valid past or current Heavenly date.');
  const through = asDay(Math.min(start + (days - 1) * dayMs, Date.parse(today)));
  return { from: earliest, through, start, now };
}

export function measureBetaAvailability(editions, { from, through, start, now }) {
  const days = {};
  for (let day = start; asDay(day) <= through; day += dayMs) {
    days[asDay(day)] = { editions: 0, skiCheckpoints: 0, freshForecasts: 0,
      staleOrMissingForecasts: 0, confirmedLiftStatus: 0, unknownLiftStatus: 0, unknownLiftReasons: {} };
  }
  for (const feed of editions) {
    const day = days[resortClock(resort.regionId, new Date(feed.fetchedAtMs)).date];
    if (day && feed.fetchedAtMs <= +now) day.editions++;
  }
  let cursor = 0;
  let latest;
  // UTC quarter-hours align with Heavenly's local quarter-hours across both offsets.
  for (let tick = start; tick <= +now && tick < Date.parse(through) + 2 * dayMs; tick += stepMs) {
    const at = new Date(tick);
    const { date, hour } = resortClock(resort.regionId, at);
    while (cursor < editions.length && editions[cursor].fetchedAtMs <= tick) latest = editions[cursor++];
    const day = days[date];
    if (!day || hour < 8 || hour >= 16) continue;
    day.skiCheckpoints++;
    const snapshot = { resort, dataSource: 'live_api', weatherObservation: latest && {
      fetchedAtMs: latest.fetchedAtMs, localTimeIso: latest.localTimeIso, forecastDate: latest.forecastDate,
      complete: latest.completeForecast, cached: latest.isStaleFallback,
    } };
    const fresh = forecastSource(snapshot, at) === 'Weather forecast';
    const operation = currentOperations(latest?.operations, snapshot, tick);
    if (fresh) day.freshForecasts++;
    else day.staleOrMissingForecasts++;
    if (operation?.lift === 'open' || operation?.lift === 'closed') day.confirmedLiftStatus++;
    else {
      day.unknownLiftStatus++;
      const reason = unknownLiftReason(latest, operation, tick);
      day.unknownLiftReasons[reason] = (day.unknownLiftReasons[reason] ?? 0) + 1;
    }
  }
  return { from, through, days };
}

export async function heavenlyBetaTrialReport(db, window, { includeComparisons = false } = {}) {
  const { from, through, start, now } = window;
  return db.transaction(async connection => {
    const blobs = await queryFeedback(connection, 'SELECT payload FROM heavenly_beta_editions WHERE fetched_at >= ? AND fetched_at <= ? ORDER BY fetched_at',
      start - dayMs, Math.min(+now, Date.parse(through) + 2 * dayMs));
    const editions = blobs.map(({ payload }) => JSON.parse(gunzipSync(payload)));
    const coverage = measureBetaAvailability(editions, window);
    const archives = await queryFeedback(connection, `SELECT f.trail, f.date, f.hour FROM forecasts f
      JOIN heavenly_beta_editions e ON e.revision = (CAST(f.inputs AS jsonb)->>'publicationRevision')
      WHERE f.resort=? AND f.date BETWEEN ? AND ?`, PILOT_RESORT, from, through);
    const ids = new Set(archives.map(skiHour));
    const received = await queryFeedback(connection, `SELECT date, CAST(count(*) AS INTEGER) AS n FROM reports
      WHERE resort=? AND date BETWEEN ? AND ? GROUP BY date`, PILOT_RESORT, from, through);
    const receivedByDate = new Map(received.map(row => [row.date, row.n]));
    const { examples } = await matchedReports(connection);
    const matches = examples.filter(row => row.resort === PILOT_RESORT && ids.has(skiHour(row)) &&
      issuedBefore(row) && Boolean(SURFACE_CATEGORY[row.issuedSurface]));
    for (const [day, stats] of Object.entries(coverage.days)) {
      stats.archivedTrailHours = archives.filter(row => row.date === day).length;
      stats.firsthandReports = receivedByDate.get(day) ?? 0;
      stats.matchedTrailHours = matches.filter(row => row.date === day).length;
    }
    const { samples, ...softening } = await softeningReport(connection, matches);
    const report = { ...coverage, archivedTrailHours: archives.length, firsthandReports: received.reduce((sum, row) => sum + row.n, 0),
      matches: scoreTrailHours(matches), softening };
    if (includeComparisons) {
      const trails = matches.length ? (await loadResortSectorTerrain(PILOT_RESORT)).trailSummaries : [];
      const names = new Map(trails.map(trail => [trail.id, trail.name]));
      report.trailComparisons = matches.map(row => ({
        date: row.date, hour: row.hour, trail: row.trail, trailName: names.get(row.trail) ?? row.trail,
        issuedAt: row.capturedAt, forecast: SURFACE_CATEGORY[row.issuedSurface],
        baseline: row.baseline ?? null, observed: row.surface,
      }));
    }
    return report;
  }, { readOnly: true });
}

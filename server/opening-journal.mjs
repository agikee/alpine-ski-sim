import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resortClock, resortTimeZone, SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { importedResorts, resortStatusPage } from '../src/sim/resorts/importedResorts.ts';
import { feedbackDirectory } from './feedback-store.mjs';
import { inOperationsPollingWindow, isBlockedLiveOperationsProvider } from './resort-operations.mjs';

export const validationDirectory = () => process.env.ALPINE_VALIDATION_DIR || join(feedbackDirectory, 'validation', 'daily');
const hourMs = 3_600_000;
export const shiftDate = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

export function firstDepthReceipt(db) {
  return db.prepare(`INSERT INTO depth_inputs VALUES (?,?,?,?,?) ON CONFLICT(resort,station,observed)
    DO UPDATE SET received=excluded.received,depth=excluded.depth WHERE excluded.received < depth_inputs.received`);
}

export function saveOpeningDepthInputs(journal, resort, station, samples, received) {
  // Keep the first local receipt, including overnight hours outside the scoring window.
  if (!station.depth || !Number.isSafeInteger(+received)) return;
  const insert = firstDepthReceipt(journal);
  journal.exec('BEGIN');
  try {
    for (const { at, value, metric } of samples) {
      if (metric === 'depthCm' && Number.isSafeInteger(at) && at % hourMs === 0 && at <= +received &&
          +received - at <= 24 * hourMs && Number.isFinite(value) && value >= 0 && value < 1500)
        insert.run(resort.id, station.id, at, +received, value);
    }
    journal.exec('COMMIT');
  } catch (error) { journal.exec('ROLLBACK'); throw error; }
}

export function wallTime(region, at) {
  const instant = new Date(at);
  const { date, hour } = resortClock(region, instant);
  const minute = Number(new Intl.DateTimeFormat('en', { timeZone: resortTimeZone(region, instant), minute: 'numeric' }).format(instant));
  return { date, minutes: 60 * hour + minute };
}

export function openJournal(directory = validationDirectory(), now = new Date()) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'coverage.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS monitor (id INTEGER PRIMARY KEY CHECK(id=1), started TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS trial_roster (id INTEGER PRIMARY KEY CHECK(id=1), members TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS polls (
      resort TEXT, date TEXT, kind TEXT, outcome TEXT, opening INTEGER, firstAt TEXT, lastAt TEXT,
      attempts INTEGER, revision TEXT, sourceTime TEXT, PRIMARY KEY(resort,date,kind,outcome,opening));
    CREATE INDEX IF NOT EXISTS poll_dates ON polls(date);
    CREATE TABLE IF NOT EXISTS depth_inputs (
      resort TEXT, station TEXT, observed INTEGER, received INTEGER NOT NULL, depth REAL NOT NULL,
      PRIMARY KEY(resort,station,observed));
    CREATE TABLE IF NOT EXISTS morning_depth_monitor (id INTEGER PRIMARY KEY CHECK(id=1), started TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS morning_depth_editions (
      resort TEXT, date TEXT, savedAt INTEGER NOT NULL, revision TEXT NOT NULL, basis TEXT NOT NULL,
      station TEXT, observed INTEGER, PRIMARY KEY(resort,date));
    CREATE TABLE IF NOT EXISTS depth_shadow_inputs (
      version TEXT, resort TEXT, date TEXT, station TEXT, observed INTEGER, received INTEGER, cutoff INTEGER NOT NULL,
      issuedAt TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(version,resort,date));
    CREATE TABLE IF NOT EXISTS depth_shadow (
      version TEXT, resort TEXT, station TEXT, date TEXT, hour INTEGER, issuedAt TEXT NOT NULL, revision TEXT NOT NULL,
      anchorAt TEXT, candidate REAL NOT NULL, current REAL NOT NULL, weather REAL NOT NULL,
      PRIMARY KEY(version,resort,station,date,hour));
    CREATE TABLE IF NOT EXISTS operator_depth_polls (
      resort TEXT, date TEXT, started INTEGER NOT NULL, attempts INTEGER NOT NULL, status TEXT NOT NULL,
      finished INTEGER, sourceDate TEXT, PRIMARY KEY(resort,date));
    CREATE TABLE IF NOT EXISTS operator_depth_reports (
      resort TEXT, date TEXT, area TEXT, depthCm REAL NOT NULL, sourceUpdatedAt TEXT, received INTEGER NOT NULL,
      PRIMARY KEY(resort,date,area));
    CREATE TABLE IF NOT EXISTS paired_depth_controls (
      version TEXT, resort TEXT, station TEXT, date TEXT, hour INTEGER, revision TEXT NOT NULL, issuedAt TEXT NOT NULL,
      elevation REAL NOT NULL, persistence REAL NOT NULL, regime TEXT NOT NULL, PRIMARY KEY(version,resort,station,date,hour));
    CREATE TABLE IF NOT EXISTS operator_status_coverage (
      resort TEXT, date TEXT, provider TEXT NOT NULL, status TEXT NOT NULL, observedAt TEXT, received INTEGER NOT NULL,
      primaryLift TEXT, matchedLifts INTEGER NOT NULL, matchedTrails INTEGER NOT NULL, attempts INTEGER NOT NULL,
      PRIMARY KEY(resort,date));
    CREATE TABLE IF NOT EXISTS nws_grid_cache (
      resort TEXT PRIMARY KEY, grid_id TEXT NOT NULL, grid_x INTEGER NOT NULL, grid_y INTEGER NOT NULL,
      grid_url TEXT NOT NULL, grid_elevation_m REAL, resolved_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS nws_weather_shadow (
      resort TEXT NOT NULL, station TEXT NOT NULL, target_at INTEGER NOT NULL, issued_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL, grid_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, snowfall_cm REAL, precip_mm REAL, precip_phase TEXT, wind_kmh REAL,
      PRIMARY KEY(resort,target_at));
    CREATE INDEX IF NOT EXISTS nws_weather_shadow_target ON nws_weather_shadow(target_at);
    CREATE TABLE IF NOT EXISTS nws_weather_shadow_issues (
      resort TEXT NOT NULL, station TEXT NOT NULL, target_at INTEGER NOT NULL, issued_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL, grid_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, snowfall_cm REAL, precip_mm REAL, precip_phase TEXT, wind_kmh REAL,
      PRIMARY KEY(resort,target_at,issued_at));
    CREATE INDEX IF NOT EXISTS nws_weather_shadow_issues_target ON nws_weather_shadow_issues(resort,target_at);
    CREATE TABLE IF NOT EXISTS eccc_weather_shadow (
      resort TEXT NOT NULL, station TEXT NOT NULL, site_id TEXT NOT NULL, target_at INTEGER NOT NULL,
      issued_at INTEGER NOT NULL, received_at INTEGER NOT NULL, site_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, lop_pct REAL, precip_phase TEXT, wind_kmh REAL,
      PRIMARY KEY(resort,target_at));
    CREATE INDEX IF NOT EXISTS eccc_weather_shadow_target ON eccc_weather_shadow(target_at);
    CREATE TABLE IF NOT EXISTS eccc_weather_shadow_issues (
      resort TEXT NOT NULL, station TEXT NOT NULL, site_id TEXT NOT NULL, target_at INTEGER NOT NULL,
      issued_at INTEGER NOT NULL, received_at INTEGER NOT NULL, site_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, lop_pct REAL, precip_phase TEXT, wind_kmh REAL,
      PRIMARY KEY(resort,target_at,issued_at));
    CREATE INDEX IF NOT EXISTS eccc_weather_shadow_issues_target ON eccc_weather_shadow_issues(resort,target_at);
    CREATE TABLE IF NOT EXISTS jma_weather_shadow (
      resort TEXT NOT NULL, station TEXT NOT NULL, office_code TEXT NOT NULL, forecast_area_code TEXT NOT NULL,
      target_date TEXT NOT NULL, metric TEXT NOT NULL, target_at INTEGER NOT NULL,
      issued_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
      forecast_station_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, pop_pct REAL, precip_phase TEXT, weather_code TEXT,
      PRIMARY KEY(resort,metric,target_at));
    CREATE INDEX IF NOT EXISTS jma_weather_shadow_target ON jma_weather_shadow(target_date,target_at);
    CREATE TABLE IF NOT EXISTS jma_weather_shadow_issues (
      resort TEXT NOT NULL, station TEXT NOT NULL, office_code TEXT NOT NULL, forecast_area_code TEXT NOT NULL,
      target_date TEXT NOT NULL, metric TEXT NOT NULL, target_at INTEGER NOT NULL,
      issued_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
      forecast_station_elevation_m REAL, station_elevation_m REAL,
      temp_c REAL, adjusted_temp_c REAL, pop_pct REAL, precip_phase TEXT, weather_code TEXT,
      PRIMARY KEY(resort,metric,target_at,issued_at));
    CREATE INDEX IF NOT EXISTS jma_weather_shadow_issues_target ON jma_weather_shadow_issues(resort,metric,target_date);`);
  db.prepare('INSERT OR IGNORE INTO monitor VALUES (1,?)').run(now.toISOString());
  db.prepare('INSERT OR IGNORE INTO morning_depth_monitor VALUES (1,?)').run(now.toISOString());
  return db;
}

// One compact row per distinct outcome per local day. The first proof survives retries and restarts.
export function recordPoll(db, resort, kind, outcome, now, { opening = -1, revision = null, sourceTime = null } = {}) {
  const at = now.toISOString();
  const { date } = resortClock(resort.regionId, now);
  db.prepare(`INSERT INTO polls VALUES (?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(resort,date,kind,outcome,opening) DO UPDATE SET
    revision=CASE WHEN excluded.firstAt < polls.firstAt THEN excluded.revision ELSE polls.revision END,
    sourceTime=CASE WHEN excluded.firstAt < polls.firstAt THEN excluded.sourceTime ELSE polls.sourceTime END,
    firstAt=min(polls.firstAt,excluded.firstAt), lastAt=max(polls.lastAt,excluded.lastAt), attempts=polls.attempts+1
    WHERE excluded.firstAt != polls.lastAt`).run(resort.id, date, kind, outcome, opening, at, at, revision, sourceTime);
}

// Persist only bounded operational labels. Provider messages sometimes contain URLs or credentials.
export function failureLabel(stage, error) {
  const detail = String(error?.message ?? '');
  const http = detail.match(/\bHTTP (\d{3})\b/);
  if (http) return stage + '-http-' + http[1];
  if (/timeout|timed out/i.test(detail)) return stage + '-timeout';
  if (/fetch failed|network/i.test(detail)) return stage + '-network-error';
  if (/Unmatched resort elevations/i.test(detail)) return stage + '-missing-elevations';
  if (/Incomplete weather inputs/i.test(detail)) return 'incomplete-weather';
  return stage + '-error';
}

export function publicationEvidence(resort, feed, now, sourceMs) {
  const { date } = resortClock(resort.regionId, now);
  const ops = feed?.operations;
  const open = ops?.hours?.open;
  const opening = ops?.date === date && ops.resortId === resort.id && Number.isFinite(open) && open >= 0 && open < 24 &&
    Date.parse(ops.observedAt) <= +now && +now - Date.parse(ops.observedAt) <= hourMs ? Math.round(open * 60) : -1;
  const details = { opening };
  if (feed?.resortId !== resort.id || feed.forecastDate !== date) return ['wrong-forecast-date', details];
  const edition = feed.publication;
  if (!feed.completeForecast || feed.isStaleFallback || !edition?.revision || !edition.trails?.length)
    return ['incomplete-edition', details];
  for (let hour = 8; hour < 16; hour++) {
    const snow = edition.hourly?.find(slot => slot.hour === hour)?.trailSnow;
    if (snow?.length !== edition.trails.length || !snow.every(trail => trail && Object.hasOwn(SURFACE_CATEGORY, trail.surface)))
      return ['incomplete-edition', details];
  }
  if (![feed.fetchedAtMs, sourceMs].every(ms => Number.isFinite(ms) && ms <= +now && +now - ms <= hourMs))
    return ['stale-or-unverifiable-weather', details];
  return ['saved', { ...details, revision: feed.publication.revision, sourceTime: new Date(sourceMs).toISOString() }];
}

export function openingCoverage(resort, date, polls, startedAt, now) {
  const rows = polls.filter(p => p.kind === 'publication');
  const hours = rows.filter(p => p.opening >= 0).map(p => p.opening);
  const cutoff = hours.length ? Math.min(...hours) : 480;
  const today = wallTime(resort.regionId, now);
  const started = wallTime(resort.regionId, startedAt);
  const before = stamp => wallTime(resort.regionId, stamp).minutes < cutoff;
  const cutoffPassed = date < today.date || (date === today.date && today.minutes >= cutoff);
  const first = rows.filter(p => p.outcome === 'saved').sort((a, b) => a.firstAt.localeCompare(b.firstAt))[0];
  const failures = rows.filter(p => p.outcome !== 'saved' && before(p.firstAt)).map(p => p.outcome).sort();
  let status, reason = null;
  if (first && before(first.firstAt)) status = 'timely';
  else if (!cutoffPassed) status = 'pending';
  else if (date < started.date || (date === started.date && started.minutes >= cutoff)) {
    status = 'unmonitored'; reason = 'monitor-started-after-cutoff';
  } else {
    status = 'missed';
    reason = failures.length ? [...new Set(failures)].join(', ') : 'no-recorded-preopening-publisher-attempt';
  }
  return { status, reason, cutoffPassed, cutoffLocal: String(Math.floor(cutoff / 60)).padStart(2,'0') + ':' + String(cutoff % 60).padStart(2,'0'),
    cutoffSource: hours.length ? 'dated-primary-lift-hours' : 'modeled-08:00', firstSavedAt: first?.firstAt ?? null,
    revision: first?.revision ?? null, weatherSourceAt: first?.sourceTime ?? null,
    lastAttemptAt: rows.map(p => p.lastAt).sort().at(-1) ?? null, attempts: rows.reduce((n,p) => n + p.attempts, 0) };
}

export function recordOperationsStatus(journal, resort, operations, now = new Date()) {
  const config = importedResorts[resort.id]?.operations;
  if (!journal || !config) return;
  const { date, hour } = resortClock(resort.regionId, now);
  const at = operations ? Date.parse(operations.observedAt) : NaN;
  const current = operations && operations.resortId === resort.id && operations.date === date &&
    Number.isFinite(at) && at <= +now && +now - at <= hourMs;
  if (current) {
    const matchedLifts = Object.keys(operations.atlas?.lifts ?? {}).length;
    const matchedTrails = Object.keys(operations.atlas?.trails ?? {}).length;
    journal.prepare(`INSERT INTO operator_status_coverage VALUES (?,?,?,?,?,?,?,?,?,1)
      ON CONFLICT(resort,date) DO UPDATE SET
      provider=excluded.provider, status='observed', observedAt=excluded.observedAt, received=excluded.received,
      primaryLift=excluded.primaryLift, matchedLifts=excluded.matchedLifts, matchedTrails=excluded.matchedTrails,
      attempts=operator_status_coverage.attempts+1`).run(
      resort.id, date, config.provider, 'observed', operations.observedAt, +now, operations.lift ?? 'unknown',
      matchedLifts, matchedTrails,
    );
    return;
  }
  if (inOperationsPollingWindow(config, hour)) {
    const status = isBlockedLiveOperationsProvider(config.provider) ? 'blocked' : 'unverified';
    journal.prepare(`INSERT INTO operator_status_coverage VALUES (?,?,?,?,NULL,?,'unknown',0,0,1)
      ON CONFLICT(resort,date) DO UPDATE SET attempts=operator_status_coverage.attempts+1`).run(
      resort.id, date, config.provider, status, +now,
    );
  }
}

export function operationsStatusCoverage(journal, resort, date) {
  const config = importedResorts[resort.id]?.operations;
  const statusPageUrl = resortStatusPage(resort.id) ?? null;
  const row = journal?.prepare(`SELECT provider, status, observedAt, received, primaryLift, matchedLifts, matchedTrails, attempts
    FROM operator_status_coverage WHERE resort=? AND date=?`).get(resort.id, date);
  return {
    configuredProvider: config?.provider ?? null,
    statusPageUrl,
    state: row ? row.status : config ? 'awaiting-poll' : 'unverified',
    observedAt: row?.observedAt ?? null,
    primaryLift: row?.primaryLift ?? 'unknown',
    matchedLifts: row?.matchedLifts ?? 0,
    matchedTrails: row?.matchedTrails ?? 0,
    attempts: row?.attempts ?? 0,
  };
}

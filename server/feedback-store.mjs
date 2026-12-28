import { DatabaseSync } from 'node:sqlite';
import { constants, existsSync, mkdirSync } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const feedbackDirectory = join(homedir(), '.alpine-ski-sim');
export const defaultFeedbackFile = join(feedbackDirectory, 'feedback.sqlite');
export const postgresFeedbackFile = join(feedbackDirectory, 'feedback-postgres.url');
export const feedbackCutoverLock = join(feedbackDirectory, 'feedback-cutover.lock');
export const heavenlyCloudMarker = join(feedbackDirectory, 'heavenly-cloud.enabled');

export const feedbackSchema = `
    CREATE TABLE IF NOT EXISTS station_forecasts (
      resort TEXT NOT NULL, station TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL, metric TEXT NOT NULL,
      issuedAt TEXT NOT NULL, model TEXT NOT NULL, revision TEXT, elevationM DOUBLE PRECISION NOT NULL,
      value DOUBLE PRECISION NOT NULL, weatherValue DOUBLE PRECISION NOT NULL,
      PRIMARY KEY (resort, station, date, hour, metric)
    );
    CREATE TABLE IF NOT EXISTS station_observations (
      resort TEXT NOT NULL, station TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL, metric TEXT NOT NULL,
      observedAt TEXT NOT NULL, value DOUBLE PRECISION NOT NULL, PRIMARY KEY (resort, station, date, hour, metric)
    );
    CREATE TABLE IF NOT EXISTS pilot_forecasts (
      date TEXT NOT NULL, edition TEXT NOT NULL, trail TEXT NOT NULL, hour INTEGER NOT NULL,
      issuedAt TEXT NOT NULL, prediction TEXT NOT NULL, PRIMARY KEY(date, edition, trail, hour)
    );
    CREATE TABLE IF NOT EXISTS pilot_operations (
      observedAt TEXT PRIMARY KEY, date TEXT NOT NULL, hour INTEGER NOT NULL, trails TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, resort TEXT NOT NULL, trail TEXT NOT NULL,
      date TEXT NOT NULL, hour INTEGER NOT NULL, surface TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS forecasts (
      resort TEXT NOT NULL, trail TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL,
      capturedAt TEXT NOT NULL, inputs TEXT NOT NULL,
      PRIMARY KEY (resort, trail, date, hour)
    );
    CREATE TABLE IF NOT EXISTS evaluation (
      id INTEGER PRIMARY KEY, assessedAt TEXT, result TEXT
    );
`;

export function openFeedbackStore(path = process.env.ALPINE_FEEDBACK_DB || defaultFeedbackFile) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('Invalid SQLite feedback database path.');
  if (path.includes('://')) throw new Error('SQLite feedback path cannot be a connection URL.');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(feedbackSchema);
  return db;
}

export async function openConfiguredFeedbackStore(env = process.env, { readOnly = false, initialize = !readOnly } = {}) {
  try {
    await access(feedbackCutoverLock);
    throw new Error('Feedback maintenance is in progress.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let connection = env.ALPINE_FEEDBACK_PG_URL;
  if (!connection && !env.ALPINE_FEEDBACK_DB) {
    let file;
    try { file = await open(postgresFeedbackFile, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (file) {
      try {
        const info = await file.stat();
        if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid?.()) {
          throw new Error('The feedback Postgres credential must be a private file owned by this user.');
        }
        connection = (await file.readFile('utf8')).trim();
        if (!connection) throw new Error('The feedback Postgres credential is empty.');
      } finally { await file.close(); }
    }
  }
  if (!connection) {
    const path = env.ALPINE_FEEDBACK_DB || defaultFeedbackFile;
    if (!readOnly) return openFeedbackStore(path);
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    return db;
  }
  const { openPostgresFeedbackStore } = await import('./feedback-postgres.mjs');
  const store = await openPostgresFeedbackStore(connection, { initialize });
  // Only the configured local scheduler honors the handoff, so isolated database replays stay self-contained.
  store.heavenlyCaptureIsCloudManaged = !env.ALPINE_FEEDBACK_PG_URL && existsSync(heavenlyCloudMarker);
  return store;
}

function postgresQuery(sql) {
  let parameter = 0;
  return sql.replaceAll('?', () => '$' + ++parameter);
}

// Queries passed here are shared statements with positional placeholders.
export async function queryFeedback(db, sql, ...values) {
  if (db.prepare) return db.prepare(sql).all(...values);
  const { rows } = await db.query(postgresQuery(sql), values);
  return rows;
}

// SQLite writes that use a synchronous callback finish before yielding to other capture tasks.
export async function feedbackTransaction(db, run, options = {}) {
  if (!db.prepare) return db.transaction(run, options);
  db.exec(options.readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try {
    let result = run(db);
    if (result instanceof Promise) result = await result;
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function insertValues({ table, columns, conflict = '' }, width, count) {
  const row = '(' + Array(width).fill('?').join(', ') + ')';
  return `INSERT INTO ${table}${columns ? ' (' + columns.join(', ') + ')' : ''} VALUES ${Array(count).fill(row).join(', ')} ${conflict}`;
}

// table, columns and conflict are maintained SQL identifiers and clauses. Row values are always bound.
export function insertFeedbackBatches(connection, batches) {
  if (connection.prepare) {
    return batches.map(batch => {
      if (!batch.rows.length) return 0;
      const insert = connection.prepare(insertValues(batch, batch.rows[0].length, 1));
      return batch.rows.reduce((total, row) => total + Number(insert.run(...row).changes), 0);
    });
  }
  return insertPostgresBatches(connection, batches);
}

async function insertPostgresBatches(connection, batches) {
  const totals = [];
  for (const batch of batches) {
    const size = batch.singleRow ? 1 : 250;
    let total = 0;
    for (let start = 0; start < batch.rows.length; start += size) {
      const rows = batch.rows.slice(start, start + size);
      const { rowCount } = await connection.query(postgresQuery(insertValues(batch, rows[0].length, rows.length)), rows.flat());
      total += rowCount;
    }
    totals.push(total);
  }
  return totals;
}

export function writeFeedbackBatches(db, batches) {
  return feedbackTransaction(db, connection => insertFeedbackBatches(connection, batches));
}

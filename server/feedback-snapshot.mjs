import { createHash } from 'node:crypto';
import { feedbackTransaction, insertFeedbackBatches, queryFeedback } from './feedback-store.mjs';

const tables = {
  station_forecasts: ['resort', 'station', 'date', 'hour', 'metric', 'issuedAt', 'model', 'revision', 'elevationM', 'value', 'weatherValue'],
  station_observations: ['resort', 'station', 'date', 'hour', 'metric', 'observedAt', 'value'],
  pilot_forecasts: ['date', 'edition', 'trail', 'hour', 'issuedAt', 'prediction'],
  pilot_operations: ['observedAt', 'date', 'hour', 'trails'],
  reports: ['id', 'resort', 'trail', 'date', 'hour', 'surface'],
  forecasts: ['resort', 'trail', 'date', 'hour', 'capturedAt', 'inputs'],
  evaluation: ['id', 'assessedAt', 'result'],
};

export function readFeedbackSnapshot(db) {
  return feedbackTransaction(db, async connection => {
    const snapshot = {};
    for (const [table, columns] of Object.entries(tables)) {
      const names = columns.map(name => `${name} AS "${name}"`).join(', ');
      const records = await queryFeedback(connection, `SELECT ${names} FROM ${table}`);
      snapshot[table] = records.map(row => columns.map(column => row[column]));
    }
    return snapshot;
  }, { readOnly: true });
}

export function fingerprintFeedback(snapshot) {
  return Object.fromEntries(Object.entries(snapshot).map(([table, rows]) => {
    const encoded = rows.map(row => JSON.stringify(row)).sort();
    const digest = createHash('sha256');
    for (const row of encoded) digest.update(row).update('\n');
    return [table, { rows: rows.length, sha256: digest.digest('hex') }];
  }));
}

export function restoreFeedbackSnapshot(db, snapshot) {
  return feedbackTransaction(db, async connection => {
    const names = Object.keys(tables);
    if (!connection.prepare) await connection.query(`LOCK TABLE ${names.join(', ')} IN ACCESS EXCLUSIVE MODE`);
    for (const table of names) {
      const occupied = await queryFeedback(connection, `SELECT 1 FROM ${table} LIMIT 1`);
      if (occupied.length) throw new Error('Restore target already contains feedback data.');
    }
    return insertFeedbackBatches(connection, Object.entries(tables).map(([table, columns]) => ({ table, columns, rows: snapshot[table] })));
  });
}

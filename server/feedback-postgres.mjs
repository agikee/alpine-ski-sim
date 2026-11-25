import { Pool } from 'pg';
import { feedbackSchema } from './feedback-store.mjs';

export function neonConnectionString(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Supply a direct Neon Postgres connection string.'); }
  if (url.protocol !== 'postgresql:' || !url.hostname.endsWith('.neon.tech') || url.hostname.includes('-pooler.')) {
    throw new Error('Supply a direct Neon Postgres connection string.');
  }
  url.searchParams.set('sslmode', 'verify-full');
  return url.href;
}

export async function openPostgresFeedbackStore(value, { schema = 'public', initialize = true } = {}) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid feedback schema name.');
  const pool = new Pool({
    connectionString: neonConnectionString(value),
    max: 4, connectionTimeoutMillis: 15_000, statement_timeout: 30_000,
    onConnect: client => client.query(`SET search_path TO ${schema}, pg_catalog`),
  });
  pool.on('error', error => console.error('Idle feedback connection failed', error.code ?? error.name));
  const store = {
    query: (sql, args) => pool.query(sql, args),
    close: () => pool.end(),
    async transaction(run, { readOnly = false, lock } = {}) {
      const client = await pool.connect();
      let releaseError;
      try {
        await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        if (lock) {
          await client.query('SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext($1))', [lock]);
        }
        const result = await run(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollback) { releaseError = rollback; }
        throw error;
      } finally {
        client.release(releaseError);
      }
    },
  };
  if (!initialize) return store;
  try {
    await store.transaction(client => client.query(feedbackSchema), { lock: 'alpine-feedback-schema' });
    return store;
  } catch (error) {
    await store.close();
    throw error;
  }
}

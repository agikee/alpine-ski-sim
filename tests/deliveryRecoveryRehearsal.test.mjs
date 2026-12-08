import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { publishResort } from '../server/publish-forecasts.mjs';
import { publishedFiles, writeJson } from '../server/published-files.mjs';
import { mappedForecastReader } from '../server/mapped-forecast.mjs';
import { memoryForecastStore, mirrorCurrentEdition, mirrorForecastArchive } from '../server/forecast-archive.mjs';
import { readArchivedEdition } from '../server/forecast-edition.mjs';
import { cachePublicEdition, mappedWeatherHandler } from '../server/public-mapped-forecasts.mjs';
import { openFeedbackStore, queryFeedback } from '../server/feedback-store.mjs';
import { captureForecasts, saveForecast } from '../server/capture-forecasts.mjs';
import { openR2ArchiveStore } from '../server/r2-forecast-store.mjs';
import { publishPublicMappedEdition } from '../scripts/publish-public-mapped.mjs';
import { resortClock } from '../src/sim/trailReports.ts';

const tempDirs = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function scratchDir() {
  const dir = await mkdtemp(join(tmpdir(), 'alpine-recovery-rehearsal-'));
  tempDirs.push(dir);
  return dir;
}

function makeFeed(resortId, fetchedAtMs, baseTempC = -4.0) {
  const resort = getResortProfile(resortId);
  const local = resortClock(resort.regionId, new Date(fetchedAtMs));
  const prevDate = new Date(Date.parse(local.date + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10);
  const times = [prevDate, local.date].flatMap(day =>
    Array.from({ length: 24 }, (_, h) => `${day}T${String(h).padStart(2, '0')}:00`),
  );
  const currentTime = `${local.date}T${String(local.hour).padStart(2, '0')}:00`;
  const block = {
    elevation: resort.baseElevationM,
    current: { time: currentTime, temperature_2m: baseTempC, snow_depth: 1.25, wind_speed_10m: 12 },
    hourly: {
      time: times,
      temperature_2m: times.map(() => baseTempC),
      snow_depth: times.map(() => 1.25),
      rain: times.map(() => 0),
      snowfall: times.map(() => 0),
      wind_speed_10m: times.map(() => 12),
    },
  };
  const feed = parseOpenMeteoResortPayload(resort, [block, block]);
  feed.fetchedAtMs = fetchedAtMs;
  feed.hourlyFetchedAtMs = fetchedAtMs;
  return feed;
}

async function httpGet(handler, url, method = 'GET') {
  const res = {
    status: 0,
    headers: {},
    body: undefined,
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; },
    end(payload) { this.body = payload; },
  };
  await handler({ url, method, headers: {} }, res, () => { res.status = 404; });
  return res;
}

function makeFakeNeonPublicCache() {
  const rows = new Map();
  let unavailable = false;
  return {
    setUnavailable(flag) { unavailable = flag; },
    rows,
    async transaction(fn) {
      if (unavailable) throw Object.assign(new Error('connect ECONNREFUSED neon'), { code: 'ECONNREFUSED' });
      const snapshot = new Map(rows);
      try {
        return await fn({
          async query(sql, params) {
            if (unavailable) throw Object.assign(new Error('connection terminated'), { code: '57P01' });
            if (sql.includes('SELECT slot, revision, fetched_at')) {
              const [resort] = params;
              const matching = [...rows.values()]
                .filter(r => r.resort === resort)
                .sort((a, b) => b.fetched_at - a.fetched_at);
              return { rows: matching.slice(0, 1) };
            }
            if (sql.includes('INSERT INTO public_mapped_forecasts')) {
              const [resort, slot, revision, fetched_at, payload] = params;
              rows.set(`${resort}:${slot}`, { resort, slot, revision, fetched_at, payload });
              return { rows: [] };
            }
            throw new Error('Unexpected SQL: ' + sql);
          },
        });
      } catch (err) {
        rows.clear();
        for (const [k, v] of snapshot) rows.set(k, v);
        throw err;
      }
    },
    readLatest(resort) {
      if (unavailable) throw Object.assign(new Error('connect ECONNREFUSED neon'), { code: 'ECONNREFUSED' });
      const latest = [...rows.values()]
        .filter(r => r.resort === resort)
        .sort((a, b) => b.fetched_at - a.fetched_at)[0];
      return latest && { revision: latest.revision, bytes: gunzipSync(latest.payload) };
    },
  };
}

describe('Priority 4 isolated delivery failure & recovery rehearsals', () => {
  it('Rehearsal 1: publisher crash / restart mid-cycle preserves last-good latest.json, first-issued trail-hours, and recovers in 1 cycle', async () => {
    const dir = await scratchDir();
    const resort = getResortProfile('heavenly-tahoe');
    const t1 = Date.parse('2026-12-05T15:00:00Z'); // 07:00 PT — before 08:00-15:00 ski hours
    const t2 = Date.parse('2026-12-05T15:15:00Z'); // 07:15 PT — next 15-min cycle

    // 1. Initial healthy publish + capture into isolated SQLite DB
    const e1 = await publishResort(dir, resort, makeFeed(resort.id, t1, -5.0));
    const rev1 = e1.publication.revision;
    const db = openFeedbackStore(':memory:');
    try {
      const captured1 = await captureForecasts(db, { [resort.id]: e1 }, () => new Date(t1));
      expect(captured1).toBeGreaterThan(0);

      // 2. Simulate mid-cycle crash: orphaned temp file + aborted/incomplete feed
      await writeFile(join(dir, resort.id, '.crashed-partial.tmp'), '{"incomplete":');
      await expect(publishResort(dir, resort, { ...makeFeed(resort.id, t2, -2.0), completeForecast: false }))
        .rejects.toThrow('Incomplete weather inputs');

      // Serving must continue cleanly from last-good E1
      const serve = publishedFiles(dir, async () => undefined);
      const duringCrash = await httpGet(serve, `/forecasts/${resort.id}/latest.json`);
      expect(duringCrash.status).toBe(200);
      expect(JSON.parse(duringCrash.body).publication.revision).toBe(rev1);

      // 3. Recovery on the next cycle (E2) after restart
      const e2 = await publishResort(dir, resort, makeFeed(resort.id, t2, -2.0));
      const rev2 = e2.publication.revision;
      expect(rev2).not.toBe(rev1);

      // Latest advances to E2, while immutable E1 archive stays readable
      const afterRecovery = await httpGet(serve, `/forecasts/${resort.id}/latest.json`);
      expect(afterRecovery.status).toBe(200);
      expect(JSON.parse(afterRecovery.body).publication.revision).toBe(rev2);
      const oldImmutable = await httpGet(serve, `/forecasts/${resort.id}/${rev1}.json`);
      expect(oldImmutable.status).toBe(200);
      expect(oldImmutable.headers['Cache-Control']).toContain('immutable');
      expect(JSON.parse(oldImmutable.body).publication.revision).toBe(rev1);

      // First-issued trail-hours from E1 are preserved and NOT overwritten by E2
      const captured2 = await captureForecasts(db, { [resort.id]: e2 }, () => new Date(t2));
      expect(captured2).toBe(0);
      const rows = await queryFeedback(db, 'SELECT inputs FROM forecasts WHERE resort=? AND date=?', resort.id, e1.forecastDate);
      expect(rows.length).toBe(captured1);
      expect(rows.every(r => JSON.parse(r.inputs).publicationRevision === rev1)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('Rehearsal 2: database outage preserves serving cache, returns honest 503 on DB read outage, and resumes cleanly without duplicates', async () => {
    const dir = await scratchDir();
    const id = 'epic-bruson-ch';
    const resort = getResortProfile(id);
    const t1 = Date.parse('2026-12-05T06:00:00Z'); // 07:00 CET
    const t2 = Date.parse('2026-12-05T06:30:00Z'); // 07:30 CET (before 08:00-15:00 ski hours)
    const fakeNeon = makeFakeNeonPublicCache();

    // 1. Seed initial E1 into local volume + Neon serving cache
    const e1 = await publishResort(dir, resort, makeFeed(id, t1, -6.0));
    const bytes1 = Buffer.from(JSON.stringify(e1));
    expect(await cachePublicEdition(fakeNeon, id, { revision: e1.publication.revision, fetchedAtMs: e1.fetchedAtMs }, bytes1)).toBe(true);

    // 2. Simulate Neon DB outage during next publish + public read
    fakeNeon.setUnavailable(true);

    // Public mapped handler returns honest 503 with no-store (never 500 crash or stale-as-fresh)
    const outageRead = await httpGet((req, res) => mappedWeatherHandler(req, res, r => fakeNeon.readLatest(r)), `/forecasts/${id}/latest.json`);
    expect(outageRead.status).toBe(503);
    expect(outageRead.headers['Cache-Control']).toBe('no-store');

    // Local mapped reader continues serving cached E1 even when upstream/DB refresh fails
    let clockMs = t1 + 25 * 60_000;
    const reader = mappedForecastReader(dir, async () => { throw new Error('DB + upstream unavailable'); }, () => clockMs);
    const localServed = await reader(id);
    expect(JSON.parse(localServed).publication.revision).toBe(e1.publication.revision);

    // Failed cache write during DB outage rejects cleanly and does not corrupt existing slot 0
    const e2 = await publishResort(dir, resort, makeFeed(id, t2, -3.5));
    const bytes2 = Buffer.from(JSON.stringify(e2));
    await expect(cachePublicEdition(fakeNeon, id, { revision: e2.publication.revision, fetchedAtMs: e2.fetchedAtMs }, bytes2))
      .rejects.toThrow('ECONNREFUSED');
    expect(fakeNeon.rows.size).toBe(1);

    // 3. Restore DB: next publish cycle caches E2 cleanly, duplicate retry is a no-op, and serving recovers
    fakeNeon.setUnavailable(false);
    expect(await cachePublicEdition(fakeNeon, id, { revision: e2.publication.revision, fetchedAtMs: e2.fetchedAtMs }, bytes2)).toBe(true);
    expect(await cachePublicEdition(fakeNeon, id, { revision: e2.publication.revision, fetchedAtMs: e2.fetchedAtMs }, bytes2)).toBe(false);
    expect(fakeNeon.rows.size).toBe(2);

    const recoveredRead = await httpGet((req, res) => mappedWeatherHandler(req, res, r => fakeNeon.readLatest(r)), `/forecasts/${id}/latest.json`);
    expect(recoveredRead.status).toBe(200);
    expect(JSON.parse(recoveredRead.body).publication.revision).toBe(e2.publication.revision);

    // Verify isolated SQLite capture recovery produces zero duplicate rows across retries
    const sqlite = openFeedbackStore(':memory:');
    try {
      const sector = await loadResortSectorTerrain(id);
      const firstCount = await saveForecast(sqlite, resort, sector, e2, new Date(t2));
      const retryCount = await saveForecast(sqlite, resort, sector, e2, new Date(t2));
      expect(firstCount).toBe(sector.compiledTrails.length * 8);
      expect(retryCount).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it('Rehearsal 3: R2 archive outage protects latest pointer on write failure, returns 503 on read miss, and restores parity on recovery', async () => {
    const dir = await scratchDir();
    const id = 'ikon-grouse-mountain';
    const resort = getResortProfile(id);
    const t1 = Date.parse('2026-12-05T14:00:00Z');
    const t2 = Date.parse('2026-12-05T14:30:00Z');
    const baseStore = memoryForecastStore();

    // 1. Healthy baseline: mirror E1 to R2
    const e1 = await publishResort(dir, resort, makeFeed(id, t1, -3.0));
    const bytes1 = Buffer.from(JSON.stringify(e1));
    const rev1 = e1.publication.revision;
    expect((await mirrorCurrentEdition(baseStore, id, bytes1)).pointer).toBe('written');

    // 2. Simulate R2 write outage (e.g. non-interactive auth failure or 503) when publishing E2
    const e2 = await publishResort(dir, resort, makeFeed(id, t2, -1.5));
    const bytes2 = Buffer.from(JSON.stringify(e2));
    const rev2 = e2.publication.revision;
    let failWrites = true;
    let failReads = false;
    let corruptVerify = false;
    const flakyStore = {
      head: key => failReads ? Promise.reject(new Error('R2 HEAD 503')) : baseStore.head(key),
      get: async key => {
        if (failReads) throw new Error('R2 GET 503');
        const obj = await baseStore.get(key);
        if (corruptVerify && obj && key.includes(rev2)) return { ...obj, body: gzipSync('{"corrupted":true}') };
        return obj;
      },
      put: (key, obj, etag) => failWrites ? Promise.reject(new Error('R2 auth/write outage')) : baseStore.put(key, obj, etag),
    };

    await expect(mirrorCurrentEdition(flakyStore, id, bytes2)).rejects.toThrow('R2 auth/write outage');
    // Pointer MUST stay strictly on E1
    const pointerDuringOutage = await baseStore.get(`forecast-archive/v1/${id}/latest.json`);
    expect(JSON.parse(gunzipSync(pointerDuringOutage.body)).publication.revision).toBe(rev1);

    // 3. Simulate corrupted verification read after write: pointer STILL must not advance to E2
    failWrites = false;
    corruptVerify = true;
    await expect(mirrorCurrentEdition(flakyStore, id, bytes2)).rejects.toThrow('failed verification');
    const pointerAfterBadVerify = await baseStore.get(`forecast-archive/v1/${id}/latest.json`);
    expect(JSON.parse(gunzipSync(pointerAfterBadVerify.body)).publication.revision).toBe(rev1);

    // 4. Simulate R2 read outage on an offloaded local historical revision: origin returns 503 no-store
    corruptVerify = false;
    failReads = true;
    await unlink(join(dir, id, `${rev1}.json.br`));
    const serve = publishedFiles(dir, async (r, rev) => (await readArchivedEdition(flakyStore, r, rev))?.bytes);
    const duringReadOutage = await httpGet(serve, `/forecasts/${id}/${rev1}.json`);
    expect(duringReadOutage.status).toBe(503);
    expect(duringReadOutage.headers['Cache-Control']).toBe('no-store');

    // 5. Restore R2 connectivity: next cycle advances latest to E2 and historical rev1 serves 200 immutable from R2
    failReads = false;
    expect((await mirrorCurrentEdition(flakyStore, id, bytes2)).pointer).toBe('written');
    const recoveredOld = await httpGet(serve, `/forecasts/${id}/${rev1}.json`);
    expect(recoveredOld.status).toBe(200);
    expect(recoveredOld.headers['Cache-Control']).toContain('immutable');
    expect(JSON.parse(recoveredOld.body).publication.revision).toBe(rev1);

    // Full archive mirror confirms zero conflict and parity with local latest.json
    await writeJson(join(dir, id), `${rev1}.json.br`, e1);
    const summary = await mirrorForecastArchive(dir, baseStore);
    expect(summary.verifiedEditions).toBeGreaterThanOrEqual(2);
    expect(summary.latestVerified).toBe(1);
    const finalLatest = await baseStore.get(`forecast-archive/v1/${id}/latest.json`);
    expect(JSON.parse(gunzipSync(finalLatest.body)).publication.revision).toBe(rev2);
  });

  it('prefers non-interactive S3 R2 credentials over interactive Wrangler dir when both are configured', async () => {
    const store = await openR2ArchiveStore({
      ALPINE_R2_ACCOUNT_ID: 'a'.repeat(32),
      ALPINE_R2_BUCKET: 'snow-archive-test',
      ALPINE_R2_ACCESS_KEY_ID: 'key-id',
      ALPINE_R2_SECRET_ACCESS_KEY: 'secret-key',
      ALPINE_R2_WRANGLER_DIR: '/nonexistent/wrangler/dir',
    });
    expect(typeof store.head).toBe('function');
    expect(typeof store.put).toBe('function');
    store.close();
  });

  it('Rehearsal 4: publishes Bruson/Grouse editions directly to Neon when R2 auth is unavailable, then resumes R2 mirroring on recovery', async () => {
    const dir = await scratchDir();
    const id = 'epic-bruson-ch';
    const resort = getResortProfile(id);
    const cache = makeFakeNeonPublicCache();
    const warnings = [];
    const t1 = Date.parse('2026-12-06T08:00:00Z');
    const t2 = Date.parse('2026-12-06T08:30:00Z');
    const t3 = Date.parse('2026-12-06T09:00:00Z');

    // 1. R2 store unavailable (null): publishes directly to Neon cache with local-only pointer
    const e1 = await publishResort(dir, resort, makeFeed(id, t1, -4.0));
    const bytes1 = Buffer.from(JSON.stringify(e1));
    const res1 = await publishPublicMappedEdition({
      resort: id, bytes: bytes1, store: null, cache, now: () => t1 + 60_000, warn: m => warnings.push(m),
    });
    expect(res1).toMatchObject({ revision: e1.publication.revision, pointer: 'local-only', r2Mirrored: false, cached: true });
    expect(cache.readLatest(id).revision).toBe(e1.publication.revision);

    // 2. Rejects future-dated edition even when R2 is unavailable
    await expect(publishPublicMappedEdition({
      resort: id, bytes: bytes1, store: null, cache, now: () => t1 - 60_000, warn: m => warnings.push(m),
    })).rejects.toThrow('future');

    // 3. R2 store throws auth outage mid-publish: logs warning and still updates Neon cache
    const e2 = await publishResort(dir, resort, makeFeed(id, t2, -2.5));
    const bytes2 = Buffer.from(JSON.stringify(e2));
    const failingStore = {
      head: () => Promise.reject(new Error('Wrangler OAuth expired')),
      get: () => Promise.reject(new Error('Wrangler OAuth expired')),
      put: () => Promise.reject(new Error('Wrangler OAuth expired')),
    };
    const res2 = await publishPublicMappedEdition({
      resort: id, bytes: bytes2, store: failingStore, cache, now: () => t2 + 60_000, warn: m => warnings.push(m),
    });
    expect(res2).toMatchObject({ revision: e2.publication.revision, pointer: 'local-only', r2Mirrored: false, cached: true });
    expect(cache.readLatest(id).revision).toBe(e2.publication.revision);
    expect(warnings.some(w => w.includes('Wrangler OAuth expired'))).toBe(true);

    // 4. R2 recovers: next edition mirrors to R2 and updates Neon cache cleanly
    const healthyStore = memoryForecastStore();
    const e3 = await publishResort(dir, resort, makeFeed(id, t3, -1.0));
    const bytes3 = Buffer.from(JSON.stringify(e3));
    const res3 = await publishPublicMappedEdition({
      resort: id, bytes: bytes3, store: healthyStore, cache, now: () => t3 + 60_000, warn: m => warnings.push(m),
    });
    expect(res3).toMatchObject({ revision: e3.publication.revision, pointer: 'written', r2Mirrored: true, cached: true });
    expect(cache.readLatest(id).revision).toBe(e3.publication.revision);
  });
});

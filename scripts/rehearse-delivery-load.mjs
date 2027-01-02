#!/usr/bin/env node
/**
 * Controlled CDN / origin burst and failure rehearsal for public forecast delivery.
 * Exercises the real `mappedWeatherHandler` and `betaWeatherHandler` across all 57 public
 * forecast routes (56 mapped + heavenly-tahoe) through an RFC 9111 edge cache model
 * honoring s-maxage, stale-while-revalidate, stale-if-error, request coalescing, and ETag/304.
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { mappedWeatherHandler } from '../server/public-mapped-forecasts.mjs';
import { betaWeatherHandler } from '../server/heavenly-beta-http.mjs';

const allResorts = ['heavenly-tahoe', ...resorts];
const payloadByResort = new Map();
for (const id of allResorts) {
  const body = Buffer.from(JSON.stringify({
    resortId: id,
    forecastDate: '2027-01-01',
    fetchedAtMs: Date.now() - 60_000,
    publication: { revision: '1'.repeat(24), trails: [], hourly: Array.from({ length: 9 }, (_, i) => ({ hour: 8 + i })) },
    padding: 'x'.repeat(28_000),
  }));
  payloadByResort.set(id, { revision: '1'.repeat(24), bytes: body });
}

let originFail = false;
let originHits = 0;
let origin304s = 0;
let origin503s = 0;
let originBytesSent = 0;

const originServer = createServer(async (req, res) => {
  const origWriteHead = res.writeHead.bind(res);
  const origEnd = res.end.bind(res);
  let statusSeen = 200;
  res.writeHead = (code, headers) => {
    statusSeen = code;
    return origWriteHead(code, headers);
  };
  res.end = (chunk, ...rest) => {
    originHits++;
    if (statusSeen === 304) origin304s++;
    if (statusSeen === 503) origin503s++;
    if (chunk) originBytesSent += Buffer.byteLength(chunk);
    return origEnd(chunk, ...rest);
  };

  if (req.url?.startsWith('/forecasts/heavenly-tahoe/')) {
    await betaWeatherHandler(req, res, async () => {
      if (originFail) return undefined;
      return payloadByResort.get('heavenly-tahoe');
    });
    return;
  }
  await mappedWeatherHandler(req, res, async (resort) => {
    if (originFail) return undefined;
    return payloadByResort.get(resort);
  });
});

originServer.listen(0, '127.0.0.1');
await once(originServer, 'listening');
const originBase = `http://127.0.0.1:${originServer.address().port}`;

function parseCacheControl(header) {
  const out = {};
  for (const part of String(header ?? '').split(',')) {
    const [k, v] = part.trim().split('=');
    if (k) out[k.toLowerCase()] = v === undefined ? true : Number(v);
  }
  return out;
}

const edgeCache = new Map();
const inFlight = new Map();
let simClockSec = 0;
const stats = { requests: 0, edgeHits: 0, swrHits: 0, sieHits: 0, misses: 0, status503: 0, latenciesMs: [] };

async function fetchOrigin(path, etag) {
  const headers = etag ? { 'If-None-Match': etag } : {};
  const res = await fetch(originBase + path, { headers });
  const cc = parseCacheControl(res.headers.get('cache-control'));
  const resEtag = res.headers.get('etag');
  const body = res.status === 200 ? Buffer.from(await res.arrayBuffer()) : undefined;
  return { status: res.status, cc, etag: resEtag, body };
}

async function edgeGet(path) {
  const t0 = performance.now();
  stats.requests++;
  const entry = edgeCache.get(path);
  const ageSec = entry ? simClockSec - entry.storedAtSec : Infinity;

  if (entry && ageSec < entry.sMaxAge) {
    stats.edgeHits++;
    stats.latenciesMs.push(performance.now() - t0);
    return { status: 200, source: 'HIT', bytes: entry.body.length };
  }

  const canSwr = entry && ageSec < entry.sMaxAge + entry.swr;
  const revalidate = async () => {
    const resp = await fetchOrigin(path, entry?.etag);
    if (resp.status === 200 && !resp.cc['no-store']) {
      edgeCache.set(path, {
        body: resp.body,
        etag: resp.etag,
        storedAtSec: simClockSec,
        sMaxAge: resp.cc['s-maxage'] ?? resp.cc['max-age'] ?? 0,
        swr: resp.cc['stale-while-revalidate'] ?? 0,
        sie: resp.cc['stale-if-error'] ?? 0,
      });
    } else if (resp.status === 304 && entry) {
      entry.storedAtSec = simClockSec;
    }
    return resp;
  };

  if (canSwr) {
    stats.swrHits++;
    if (!inFlight.has(path)) {
      const p = revalidate().finally(() => inFlight.delete(path));
      inFlight.set(path, p);
    }
    stats.latenciesMs.push(performance.now() - t0);
    return { status: 200, source: 'SWR', bytes: entry.body.length };
  }

  // Cold miss or beyond SWR window (coalesce concurrent misses)
  let p = inFlight.get(path);
  const wasCoalesced = Boolean(p);
  if (!p) {
    p = revalidate().finally(() => inFlight.delete(path));
    inFlight.set(path, p);
  }
  const resp = await p;
  if (resp.status === 200 || resp.status === 304) {
    if (wasCoalesced) stats.edgeHits++;
    else stats.misses++;
    const current = edgeCache.get(path);
    stats.latenciesMs.push(performance.now() - t0);
    return { status: 200, source: wasCoalesced ? 'COALESCED' : 'MISS', bytes: current.body.length };
  }

  if (entry && ageSec < entry.sMaxAge + entry.sie) {
    stats.sieHits++;
    stats.latenciesMs.push(performance.now() - t0);
    return { status: 200, source: 'STALE-IF-ERROR', bytes: entry.body.length };
  }

  stats.status503++;
  stats.latenciesMs.push(performance.now() - t0);
  return { status: resp.status, source: 'ERROR', bytes: 0 };
}

try {
  // Phase 1: Cold-cache first-chair burst (57 resorts × 12 concurrent visitors = 684 requests)
  const burst = [];
  for (let v = 0; v < 12; v++) {
    for (const id of allResorts) burst.push(edgeGet(`/forecasts/${id}/latest.json`));
  }
  const p1 = await Promise.all(burst);
  const p1OriginHits = originHits;

  // Phase 2: Stale-while-revalidate wave at t=90s (past 60s s-maxage, within 300s SWR; ETag unchanged -> 304)
  simClockSec = 90;
  const p2 = await Promise.all(allResorts.map(id => edgeGet(`/forecasts/${id}/latest.json`)));
  await Promise.all([...inFlight.values()]);
  const p2Origin304s = origin304s;

  // Phase 3: Origin DB outage at t=480s (beyond SWR, within 3600s stale-if-error)
  simClockSec = 480;
  originFail = true;
  const p3 = await Promise.all(allResorts.map(id => edgeGet(`/forecasts/${id}/latest.json`)));

  // Phase 4: Origin recovers with new revision at t=485s (force expiry past SWR to verify single-cycle refresh)
  simClockSec = 500;
  originFail = false;
  for (const [id, rec] of payloadByResort) {
    payloadByResort.set(id, { revision: '2'.repeat(24), bytes: rec.bytes });
  }
  const p4 = await Promise.all(allResorts.map(id => edgeGet(`/forecasts/${id}/latest.json`)));
  const recoveredRevs = new Set([...edgeCache.values()].map(v => v.etag));

  const sorted = [...stats.latenciesMs].sort((a, b) => a - b);
  const pct = (q) => Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(2));
  const totalRequests = stats.requests;
  const edgeServed = stats.edgeHits + stats.swrHits + stats.sieHits;

  console.log(JSON.stringify({
    resorts: allResorts.length,
    totalRequests,
    edgeServedPct: Number(((edgeServed / totalRequests) * 100).toFixed(1)),
    phase1Burst: { requests: p1.length, ok: p1.filter(r => r.status === 200).length, originHits: p1OriginHits },
    phase2SwrRevalidation: { requests: p2.length, swrServed: p2.filter(r => r.source === 'SWR').length, origin304s: p2Origin304s },
    phase3OriginOutage: { requests: p3.length, staleIfErrorServed: p3.filter(r => r.source === 'STALE-IF-ERROR').length, origin503s },
    phase4Recovery: { requests: p4.length, ok: p4.filter(r => r.status === 200).length, activeEtags: [...recoveredRevs] },
    originTotals: { hits: originHits, status304: origin304s, status503: origin503s, bytesSent: originBytesSent },
    latencyMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) },
  }, null, 2));

  if (stats.status503 > 0 || p1OriginHits !== allResorts.length || p2Origin304s !== allResorts.length || !recoveredRevs.has('"' + '2'.repeat(24) + '"')) {
    process.exitCode = 1;
  }
} finally {
  originServer.close();
}

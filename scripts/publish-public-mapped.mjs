import { pathToFileURL } from 'node:url';
import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { publicForecastMaxAge } from '../src/sim/publicForecastCadence.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { openR2ArchiveStore } from '../server/r2-forecast-store.mjs';
import { editionFrom } from '../server/forecast-edition.mjs';
import { mirrorCurrentEdition } from '../server/forecast-archive.mjs';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { cachePublicEdition } from '../server/public-mapped-forecasts.mjs';

export async function publishPublicMappedEdition({ resort, bytes, store, cache, now = Date.now, warn = console.warn }) {
  const verified = editionFrom(resort, 'latest.json', bytes);
  if (verified.fetchedAtMs > now()) throw Error('Forecast issue time is in the future');
  let edition;
  let r2Mirrored = false;
  if (store) {
    try {
      edition = await mirrorCurrentEdition(store, resort, bytes);
      r2Mirrored = true;
    } catch (error) {
      warn(`R2 mirror unavailable for ${resort} (${error.message}); publishing directly to Neon cache — local archive preserved for later backfill.`);
    }
  }
  if (!edition) {
    edition = { revision: verified.revision, fetchedAtMs: verified.fetchedAtMs, pointer: 'local-only' };
  }
  const cached = edition.pointer !== 'newer' && await cachePublicEdition(cache, resort, edition, bytes);
  return { ...edition, r2Mirrored, cached };
}

async function main() {
  const port = Number(process.env.ALPINE_FEEDBACK_PORT || process.env.PORT || 5191);
  let store = null;
  try {
    store = await openR2ArchiveStore();
  } catch (error) {
    console.warn(`R2 archive store unavailable (${error.message}); publishing directly to Neon cache — local .json.br archive preserved for later R2 backfill.`);
  }
  let cache;
  try {
    cache = await openConfiguredFeedbackStore(process.env, { initialize: false });
    if (typeof cache.query !== 'function') throw Error('The Mac public forecast publisher requires its configured Neon connection');
    const results = new Array(resorts.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(4, resorts.length) }, async () => {
      while (next < resorts.length) {
        const index = next++;
        const id = resorts[index];
        try {
          // Use the ordinary publisher, including its shared request budget and single-flight cache.
          const response = await fetch(`http://127.0.0.1:${port}/forecasts/${id}/latest.json`, {
            redirect: 'error', signal: AbortSignal.timeout(60_000),
          });
          if (!response.ok) throw Error(`Local forecast HTTP ${response.status}`);
          const bytes = Buffer.from(await response.arrayBuffer());
          const result = await publishPublicMappedEdition({ resort: id, bytes, store, cache });
          console.log(JSON.stringify({ resort: id, ...result }));
          const profile = getResortProfile(id);
          const localHour = resortClock(profile.regionId).hour;
          const age = Date.now() - result.fetchedAtMs;
          if (age < 0 || age >= publicForecastMaxAge(id, 0, profile.regionId, localHour)) {
            throw Error('Latest issue is outside the public freshness window');
          }
          results[index] = { status: 'fulfilled', value: result };
        } catch (reason) {
          results[index] = { status: 'rejected', reason };
        }
      }
    });
    await Promise.all(workers);
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') {
        console.error(resorts[i], result.reason.message);
        process.exitCode = 1;
      }
    }
  } finally {
    await Promise.all([store?.close(), cache?.close()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

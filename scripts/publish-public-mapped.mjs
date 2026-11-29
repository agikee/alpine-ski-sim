import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };
import { publicForecastMaxAge } from '../src/sim/publicForecastCadence.ts';
import { openR2ArchiveStore } from '../server/r2-forecast-store.mjs';
import { mirrorCurrentEdition } from '../server/forecast-archive.mjs';
import { openConfiguredFeedbackStore } from '../server/feedback-store.mjs';
import { cachePublicEdition } from '../server/public-mapped-forecasts.mjs';

const port = Number(process.env.ALPINE_FEEDBACK_PORT || process.env.PORT || 5191);
const store = await openR2ArchiveStore();
let cache;
try {
  cache = await openConfiguredFeedbackStore(process.env, { initialize: false });
  if (typeof cache.query !== 'function') throw Error('The Mac public forecast publisher requires its configured Neon connection');
  const results = await Promise.allSettled(resorts.map(async id => {
    // Use the ordinary publisher, including its shared request budget and single-flight cache.
    const response = await fetch(`http://127.0.0.1:${port}/forecasts/${id}/latest.json`, {
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw Error(`Local forecast HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const edition = await mirrorCurrentEdition(store, id, bytes);
    const cached = edition.pointer !== 'newer' && await cachePublicEdition(cache, id, edition, bytes);
    console.log(JSON.stringify({ resort: id, ...edition, cached }));
    const age = Date.now() - edition.fetchedAtMs;
    if (age < 0 || age >= publicForecastMaxAge(id, 0)) throw Error('Latest issue is outside the public freshness window');
  }));
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      console.error(resorts[i], result.reason.message);
      process.exitCode = 1;
    }
  }
} finally {
  await Promise.all([store.close(), cache?.close()]);
}

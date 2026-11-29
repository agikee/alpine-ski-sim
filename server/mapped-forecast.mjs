import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import bindings from '../config/mapped-resorts.json' with { type: 'json' };
import { getResortProfile, RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { LIVE_CACHE_TTL_MS, buildOpenMeteoBatchUrl, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { publicationWeather } from './publication-weather.mjs';
import { publishResort } from './publish-forecasts.mjs';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { saveForecast } from './capture-forecasts.mjs';

async function generate(root, resort) {
  await mkdir(root, { recursive: true });
  const weather = publicationWeather(root);
  let feed;
  try {
    if (!weather.reserveMappedRequest()) throw Error('Mapped forecast request budget is reserved');
    const pair = await weather.alpine('mapped/'+resort.id, buildOpenMeteoBatchUrl([resort]), 2);
    feed = parseOpenMeteoResortPayload(resort, pair.raw);
    feed.hourlyFetchedAtMs = pair.hourlyFetchedAtMs;
  } finally { weather.close(); }
  const edition = await publishResort(root, resort, feed);
  // Only still-future trail hours are eligible for the independent feedback batch.
  let db;
  try {
    db = await openConfiguredFeedbackStore();
    await saveForecast(db, resort, await loadResortSectorTerrain(resort.id), edition);
  } catch (error) {
    console.error('Mapped forecast feedback capture unavailable', resort.id, error.message);
  } finally { await db?.close(); }
}

// Shared across visitors to this local backend. Cooldowns and stale editions keep
// a provider outage from turning repeated resort selections into upstream requests.
export function mappedForecastReader(root, issue = generate, now = Date.now) {
  const inFlight = new Map(), retry = new Map();
  return async id => {
    if (!Object.hasOwn(bindings.areas,id) || Object.hasOwn(RESORT_REGISTRY,id)) return;
    const target = join(root,id,'latest.json');
    let previous;
    try { previous = await readFile(target); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previous) {
      let edition;
      try { edition = JSON.parse(previous); } catch { /* Regenerate an incomplete local file. */ }
      if (edition?.resortId === id && edition.completeForecast && edition.publication?.revision && Number.isFinite(edition.fetchedAtMs)) {
        const age = now() - edition.fetchedAtMs;
        if (age >= 0 && age < LIVE_CACHE_TTL_MS) return previous;
        if (age < 0) previous = undefined;
      } else previous = undefined;
    }
    if (inFlight.has(id)) return inFlight.get(id);
    if (inFlight.size >= 3 || retry.get(id) > now()) return previous;
    const job = issue(root,getResortProfile(id)).then(()=>readFile(target)).catch(error=>{
      retry.set(id, Math.max(now()+60_000, error.retryAtMs ?? 0));
      if (!previous) throw error;
      return previous;
    }).finally(()=>inFlight.delete(id));
    inFlight.set(id, job);
    return job;
  };
}

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkWeatherBatch } from './weather-grid.mjs';
import { weatherJson, WeatherRateLimit } from './weather-provider.mjs';

const hour = 3_600_000;
const currentFields = 'temperature_2m,relative_humidity_2m,snow_depth,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m';

function sameGrid(previous, current) {
  return typeof current?.current?.time === 'string' && Number.isFinite(current.current.temperature_2m) && ['latitude', 'longitude', 'elevation', 'utc_offset_seconds'].every(k => Number.isFinite(current[k])) &&
    typeof current.timezone === 'string' && previous.hourly?.time?.includes(current.current.time.slice(0, 13) + ':00') &&
    ['latitude', 'longitude', 'elevation', 'timezone', 'utc_offset_seconds'].every(key => previous[key] === current[key]);
}

// The cache lives outside the public URL allowlist. Its slots belong to resort groups.
// A changed query, location ordering, clock offset or UTC hour requires a full fetch.
export function publicationWeather(root, { request = weatherJson, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  retryShortRateLimitMs = 0,
  provider = process.env.OPEN_METEO_API_KEY ? 'customer' : 'public' } = {}) {
  const db = new DatabaseSync(join(root, '.weather-inputs.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS inputs (slot TEXT PRIMARY KEY, query TEXT NOT NULL, received INTEGER NOT NULL, data TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS quota (provider TEXT PRIMARY KEY, retry INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS request_counts (date TEXT, provider TEXT, kind TEXT, requests INTEGER, locations INTEGER, ' +
    'rate_limited INTEGER, PRIMARY KEY(date,provider,kind));' +
    'CREATE TABLE IF NOT EXISTS rate_windows (provider TEXT, seconds INTEGER, observed INTEGER, allowance REAL, remaining REAL, ' +
    'reset INTEGER, PRIMARY KEY(provider,seconds))');
  async function get(url, allowShortRetry = true) {
    const limit = db.prepare('SELECT retry FROM quota WHERE provider=?').get(provider);
    if (limit?.retry > now()) {
      const waitMs = limit.retry - now();
      if (allowShortRetry && retryShortRateLimitMs > 0 && waitMs <= retryShortRateLimitMs) {
        await sleep(waitMs + 500);
      } else {
        throw new WeatherRateLimit(limit.retry);
      }
    }
    const query = new URL(url).searchParams;
    const kind = query.has('hourly') ? 'hourly' : query.has('daily') ? 'directory' : 'current';
    const locations = query.get('latitude')?.split(',').length ?? 1;
    const observed = now();
    const date = new Date(observed).toISOString().slice(0, 10);
    db.prepare('INSERT INTO request_counts VALUES (?,?,?,1,?,0) ON CONFLICT(date,provider,kind) DO UPDATE SET ' +
      'requests=requests+1,locations=locations+excluded.locations').run(date, provider, kind, locations);
    try {
      return await request(url, { onResponse(response) {
        const values = ['window', 'limit', 'remaining', 'reset'].map(name => {
          const value = response.headers.get('x-ratelimit-' + name);
          return value?.trim() ? Number(value) : NaN;
        });
        const [seconds, allowance, remaining, reset] = values;
        if (values.every(Number.isFinite) && seconds > 0 && allowance > 0 && remaining >= 0 &&
            Number.isSafeInteger(reset * 1000) && reset > 0 && reset * 1000 <= 8640000000000000) {
          db.prepare('INSERT OR REPLACE INTO rate_windows VALUES (?,?,?,?,?,?)')
            .run(provider, seconds, now(), allowance, remaining, reset * 1000);
        }
      } });
    } catch (error) {
      if (error instanceof WeatherRateLimit) {
        db.prepare('UPDATE request_counts SET rate_limited=rate_limited+1 WHERE date=? AND provider=? AND kind=?')
          .run(date, provider, kind);
        db.prepare('INSERT INTO quota VALUES (?,?) ON CONFLICT(provider) DO UPDATE SET retry=max(retry,excluded.retry)')
          .run(provider, error.retryAtMs);
        const waitMs = error.retryAtMs - now();
        if (allowShortRetry && retryShortRateLimitMs > 0 && waitMs > 0 && waitMs <= retryShortRateLimitMs) {
          await sleep(waitMs + 500);
          return get(url, false);
        }
      }
      throw error;
    }
  }
  async function alpine(slot, url, count, { afterHours = false, pilot = false, alreadyPublished = async () => false } = {}) {
    const key = createHash('sha256').update(provider + String(url)).digest('hex');
    const prior = db.prepare('SELECT query,received FROM inputs WHERE slot=?').get(slot);
    const period = afterHours ? 4 * hour : hour;
    const samePeriod = prior?.query === key && now() >= prior.received &&
      Math.floor(now() / period) === Math.floor(prior.received / period);
    // Outside the capture window, keep an existing edition at its actual issue time.
    if (!pilot && samePeriod && afterHours && await alreadyPublished(prior.received)) return null;
    if (!pilot && samePeriod && Math.floor(prior.received / hour) === Math.floor(now() / hour)) {
      const compact = new URL(url);
      for (const param of ['hourly', 'past_days', 'forecast_days']) compact.searchParams.delete(param);
      compact.searchParams.set('current', currentFields);
      compact.searchParams.set('forecast_days', '1');
      const current = await get(compact);
      const last = JSON.parse(db.prepare('SELECT data FROM inputs WHERE slot=?').get(slot).data);
      if (Math.floor(prior.received / hour) === Math.floor(now() / hour) && Array.isArray(current) && current.length === count && last.length === count && last.every((row, i) => sameGrid(row, current[i]))) {
        return { raw: last.map((row, i) => ({ ...row, current: current[i].current })), hourlyFetchedAtMs: prior.received };
      }
    }
    const full = new URL(url);
    if (!pilot) {
      // These are the current fallback values consumed by the shared parser.
      full.searchParams.set('current', currentFields);
      const hourly = full.searchParams.get('hourly')?.split(',').filter(name => name !== 'precipitation');
      if (hourly) full.searchParams.set('hourly', hourly.join(','));
    }
    const raw = await get(full);
    if (!Array.isArray(raw) || raw.length !== count) throw new Error('Unmatched resort elevations');
    checkWeatherBatch(full, raw);
    const received = now();
    if (!pilot && raw.every(row => row?.current?.time && row.hourly?.time?.length)) {
      db.prepare('INSERT OR REPLACE INTO inputs VALUES (?,?,?,?)').run(slot, key, received, JSON.stringify(raw));
    }
    return { raw, hourlyFetchedAtMs: received };
  }
  // Keep most of the shared provider allowance available for the scheduled cohort.
  // The atomic upsert also enforces the daily bound across service restarts.
  function reserveMappedRequest() {
    const at = now();
    const limited = db.prepare('SELECT 1 FROM quota WHERE provider=? AND retry>?').get(provider, at) ||
      db.prepare('SELECT 1 FROM rate_windows WHERE provider=? AND reset>? AND remaining < allowance*0.15').get(provider, at);
    if (limited) return false;
    db.exec('CREATE TABLE IF NOT EXISTS mapped_budget (date TEXT, provider TEXT, used INTEGER, PRIMARY KEY(date,provider))');
    return Boolean(db.prepare('INSERT INTO mapped_budget VALUES (?,?,1) ON CONFLICT(date,provider) DO UPDATE SET used=used+1 ' +
      'WHERE used<240 RETURNING used').get(new Date(at).toISOString().slice(0,10), provider));
  }
  return { get, alpine, reserveMappedRequest, close: () => db.close() };
}

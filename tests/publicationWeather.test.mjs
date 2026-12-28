import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { publicationWeather } from '../server/publication-weather.mjs';
import { weatherResponseError } from '../server/weather-provider.mjs';
import { captureWeatherBatch } from '../scripts/resort-import/weather.mjs';

const url = new URL('https://api.open-meteo.com/v1/forecast?latitude=44,45&longitude=-110,-110&hourly=temperature_2m&past_days=1');
let root, weather, now;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'publication-weather-'));
  now = Date.parse('2026-11-28T14:00Z');
});
afterEach(async () => { weather?.close(); weather = undefined; await rm(root, { recursive: true, force: true }); });
const configure = request => {
  weather?.close();
  weather = publicationWeather(root, { now: () => now, provider: 'public', request });
};
function blocks(hourly, lats = [44, 45]) {
  const local = new Date(now).toISOString().slice(0, 16);
  return lats.map(latitude => ({ latitude, longitude: -110, timezone: 'UTC', elevation: 1000, utc_offset_seconds: 0,
    current: { time: local, temperature_2m: -3 }, ...(hourly && { hourly: { time: [local.slice(0, 13) + ':00'] } }) }));
}

it('checks current conditions on every daytime poll and retains the original hourly receipt across restarts', async () => {
  const queries = [];
  const request = async u => { const q = new URL(u); queries.push(q); return blocks(q.searchParams.has('hourly')); };
  configure(request);
  const first = await weather.alpine('region', url, 2);
  for (let i = 0; i < 3; i++) {
    now += 15 * 60_000;
    configure(request);
    const result = await weather.alpine('region', url, 2);
    expect(result.hourlyFetchedAtMs).toBe(first.hourlyFetchedAtMs);
    expect(result.raw[1].current.time).toBe(new Date(now).toISOString().slice(0, 16));
    expect(result.raw[1].hourly).toEqual(first.raw[1].hourly);
  }
  expect(queries.map(q => q.searchParams.has('hourly'))).toEqual([true, false, false, false]);
  now += 15 * 60_000;
  expect((await weather.alpine('region', url, 2)).hourlyFetchedAtMs).toBe(now);
  expect(queries.at(-1).searchParams.get('hourly')).toBe(url.searchParams.get('hourly'));
  expect(queries.at(-1).searchParams.get('current').split(',')).toHaveLength(7);
});

it('rejects a shifted grid, honors a changed query, and always fetches full pilot inputs', async () => {
  const calls = [];
  configure(async u => {
    const full = new URL(u).searchParams.has('hourly');
    calls.push(full); return blocks(full, full ? [44, 45] : [45, 44]);
  });
  await weather.alpine('region', url, 2);
  now += 60_000;
  const fresh = await weather.alpine('region', url, 2);
  expect(fresh.hourlyFetchedAtMs).toBe(now);
  expect(fresh.raw.map(b => b.latitude)).toEqual([44, 45]);
  await weather.alpine('region', url + '&forecast_days=3', 2);
  await weather.alpine('region', url, 2, { pilot: true });
  await weather.alpine('region', url, 2, { pilot: true });
  expect(calls).toEqual([true, false, true, true, true, true]);
});

it('skips only successfully published after-hours editions and recovers a missing edition', async () => {
  let calls = 0;
  configure(async u => { calls++; return blocks(new URL(u).searchParams.has('hourly')); });
  const result = await weather.alpine('region', url, 2, { afterHours: true });
  now += 15 * 60_000;
  expect(await weather.alpine('region', url, 2, { afterHours: true, alreadyPublished: async t => t === result.hourlyFetchedAtMs })).toBeNull();
  expect(calls).toBe(1);
  expect((await weather.alpine('region', url, 2, { afterHours: true })).raw[0].current.time).toContain('14:15');
  expect(calls).toBe(2);
});

it('shares a Retry-After deadline across different requests and process restarts', async () => {
  let calls = 0;
  configure(async () => { calls++; throw weatherResponseError(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }), now); });
  await expect(weather.get(url)).rejects.toMatchObject({ retryAtMs: now + 120_000 });
  configure(async () => { calls++; return blocks(true); });
  await expect(weather.get(url + '&daily=snowfall_sum')).rejects.toThrow('HTTP 429');
  expect(calls).toBe(1);
  now += 120_000;
  expect(await weather.get(url)).toHaveLength(2);
  expect(calls).toBe(2);
});

it('checks pin coordinates and ordered base/summit pairs before writing batched imports', async () => {
  const resort = (id, lat) => ({ id, latitudeDeg: lat, longitudeDeg: -110, baseElevationM: 1000, summitElevationM: 1500 });
  const entries = [resort('north', 45), resort('south', 44)];
  const data = entries.flatMap(entry => [1000, 1500].map(elevation => ({ latitude: entry.latitudeDeg, longitude: -110, elevation, timezone: 'UTC' })));
  const read = async () => Response.json(data);
  expect((await captureWeatherBatch(entries, 'forecast', read)).south.data).toEqual(data.slice(2));
  data.reverse();
  await expect(captureWeatherBatch(entries, 'forecast', read)).rejects.toThrow('location');
});

it('keeps other mountains and swapped elevations out of live publications and the hourly cache', async () => {
  let raw = blocks(true).reverse();
  configure(async () => raw);
  await expect(weather.alpine('region', url, 2)).rejects.toThrow('location');
  raw = blocks(true);
  const elevations = new URL(url);
  elevations.searchParams.set('elevation', '1200,1000');
  await expect(weather.alpine('region', elevations, 2)).rejects.toThrow('elevation');
  raw[0].elevation = 1200;
  const result = await weather.alpine('region', elevations, 2);
  expect(result.raw.map(b => b.elevation)).toEqual([1200, 1000]);
});

it('counts upstream calls across restarts and retains provider-reported allowances by window', async () => {
  const { execFileSync } = await import('node:child_process');
  const at = Date.now();
  now = at;
  const response = new Response(null,{status:429,headers:{'retry-after':'60','x-ratelimit-window':'86400',
    'x-ratelimit-limit':'10000','x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.ceil(at/1000)+60)}});
  configure(async (url, {onResponse}) => { onResponse(response); throw weatherResponseError(response,at); });
  await expect(weather.get(url)).rejects.toThrow('429');
  configure(async () => { throw Error('Should have observed the stored retry time'); });
  await expect(weather.get(url)).rejects.toThrow('429');
  const result = JSON.parse(execFileSync(process.execPath,['scripts/forecast-weather-usage.mjs'],
    {env:{...process.env,ALPINE_FORECAST_DIR:root},encoding:'utf8'}));
  expect(result.dailyRequests).toMatchObject([{kind:'hourly',requests:1,locations:2,rate_limited:1}]);
  expect(result.providerWindows).toMatchObject([{seconds:86400,allowance:10000,remaining:0}]);
});

it('waits out short per-minute HTTP 429 resets and retries once, while failing fast on long daily resets', async () => {
  let calls = 0;
  const slept = [];
  weather?.close();
  weather = publicationWeather(root, {
    now: () => now,
    provider: 'public',
    retryShortRateLimitMs: 90_000,
    sleep: async ms => { slept.push(ms); now += ms; },
    request: async () => {
      calls++;
      if (calls === 1) {
        throw weatherResponseError(new Response(null, { status: 429, headers: { 'Retry-After': '14' } }), now);
      }
      return blocks(true);
    },
  });
  const recovered = await weather.get(url);
  expect(recovered).toHaveLength(2);
  expect(calls).toBe(2);
  expect(slept).toEqual([14_500]);

  // A long daily reset (> 90s) must fail immediately without sleeping.
  weather.close();
  slept.length = 0;
  calls = 0;
  weather = publicationWeather(root, {
    now: () => now,
    provider: 'public',
    retryShortRateLimitMs: 90_000,
    sleep: async ms => { slept.push(ms); now += ms; },
    request: async () => {
      calls++;
      throw weatherResponseError(new Response(null, { status: 429, headers: { 'Retry-After': '600' } }), now);
    },
  });
  await expect(weather.get(url)).rejects.toThrow('HTTP 429');
  expect(calls).toBe(1);
  expect(slept).toEqual([]);
});

import { expect, it, vi } from 'vitest';
import { memoryForecastStore, mirrorCurrentEdition } from '../server/forecast-archive.mjs';
import { readArchivedEdition } from '../server/forecast-edition.mjs';
import { mappedWeatherHandler } from '../server/public-mapped-forecasts.mjs';
import { betaWeatherHandler } from '../server/heavenly-beta-http.mjs';
import { fetchPublishedWeather, clearPublishedWeatherCache } from '../src/sim/publishedWeather.ts';
import { forecastSource } from '../src/sim/forecastTrust.ts';
import { publicForecastMaxAge, publicForecastMaxHourLag, isAfterHoursLocalHour, isPublisherAfterHoursLocalHour } from '../src/sim/publicForecastCadence.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };

const issuedByResort = {
  'epic-bruson-ch': +new Date('2026-11-29T05:05:00Z'),        // 06:05 CET (ski hours)
  'ikon-grouse-mountain': +new Date('2026-11-29T05:05:00Z'),  // 22:05 PST (on-demand mapped, never afterHours)
  'epic-vail-co': +new Date('2026-11-29T17:05:00Z'),          // 10:05 MST (ski hours)
  'niseko-jp': +new Date('2026-11-29T05:05:00Z'),             // 14:05 JST (ski hours)
};
const revision = 'a'.repeat(24);
const localByResort = {
  'epic-bruson-ch': '2026-11-29T06:00',
  'ikon-grouse-mountain': '2026-11-28T22:00',
  'epic-vail-co': '2026-11-29T10:00',
  'niseko-jp': '2026-11-29T14:00',
};
function feed(id, time = issuedByResort[id] ?? issuedByResort['epic-bruson-ch'], localOverride) {
  const local = localOverride ?? localByResort[id] ?? '2026-11-28T22:00';
  return { resortId: id, localTimeIso: local, forecastDate: local.slice(0,10), fetchedAtMs: time,
    sourceLabel: 'Open-Meteo', completeForecast: true, hourlySlots: [{}], publication: { revision, trails: [], hourly: [{}] } };
}

const sampleResorts = ['epic-bruson-ch', 'ikon-grouse-mountain', 'epic-vail-co', 'niseko-jp'];

it('covers all curated mapped resorts plus Bruson and Grouse without duplicating Heavenly', () => {
  expect(resorts.length).toBeGreaterThanOrEqual(56);
  expect(resorts).toContain('epic-bruson-ch');
  expect(resorts).toContain('ikon-grouse-mountain');
  expect(resorts).toContain('epic-vail-co');
  expect(resorts).toContain('niseko-jp');
  expect(resorts).not.toContain('heavenly-tahoe');
});

it.each(sampleResorts)('keeps the issue time on a missed update, offline reuse and recovery for %s', async id => {
  const resort = getResortProfile(id), issued = issuedByResort[id], issuedFeed = feed(id, issued);
  clearPublishedWeatherCache(true);
  vi.useFakeTimers(); vi.setSystemTime(issued);
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => issuedFeed });
  vi.stubGlobal('fetch', request);
  try {
    await expect(fetchPublishedWeather(resort)).resolves.toEqual(issuedFeed);
    const snapshot = { resort, dataSource: 'live_api', weatherObservation: { ...issuedFeed, complete: true } };
    vi.setSystemTime(issued + 74*60_000);
    expect(forecastSource(snapshot)).toBe('Weather forecast');
    vi.setSystemTime(issued + 75*60_000);
    expect(forecastSource(snapshot)).toBe('Stale weather');
    await expect(fetchPublishedWeather(resort)).resolves.toMatchObject({ fetchedAtMs: issued, isStaleFallback: true });
    const refreshed = feed(id, Date.now());
    request.mockResolvedValueOnce({ ok: true, json: async () => refreshed });
    await expect(fetchPublishedWeather(resort,true)).resolves.toEqual(refreshed);
    request.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ ok: true, json: async () => feed(id, Date.now()+5000) });
    await expect(fetchPublishedWeather(resort,true)).resolves.toMatchObject({ fetchedAtMs: refreshed.fetchedAtMs, isStaleFallback: true });
    await expect(fetchPublishedWeather(resort)).resolves.toMatchObject({ fetchedAtMs: refreshed.fetchedAtMs, isStaleFallback: true });
    request.mockResolvedValueOnce({ ok: true, json: async () => refreshed });
    await expect(fetchPublishedWeather(resort)).resolves.toEqual(refreshed);
    expect(forecastSource({ ...snapshot, weatherObservation: { ...snapshot.weatherObservation, localTimeIso: '2026-11-27T06:00' } })).toBe('Stale weather');
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); clearPublishedWeatherCache(true); }
});

it('honors the 4-hour overnight afterHours cadence for scheduled resorts while keeping ski hours, pilot, and on-demand mapped resorts strict', async () => {
  const niseko = getResortProfile('niseko-jp');
  const vail = getResortProfile('epic-vail-co');
  const grouse = getResortProfile('ikon-grouse-mountain');
  const heavenly = getResortProfile('heavenly-tahoe');

  // Cadence helper matrix
  expect(publicForecastMaxAge(niseko.id, 0, niseko.regionId, 23)).toBe(255 * 60_000);
  expect(publicForecastMaxHourLag(niseko.id, niseko.regionId, 23)).toBe(4);
  expect(publicForecastMaxAge(niseko.id, 0, niseko.regionId, 4)).toBe(255 * 60_000);
  // Publisher switches to hourly pre-opening mode at 04:00 local so editions are already <60m old at 05:00.
  expect(isAfterHoursLocalHour(4)).toBe(true);
  expect(isPublisherAfterHoursLocalHour(3)).toBe(true);
  expect(isPublisherAfterHoursLocalHour(4)).toBe(false);
  expect(isPublisherAfterHoursLocalHour(17)).toBe(false);
  expect(isPublisherAfterHoursLocalHour(18)).toBe(true);
  expect(publicForecastMaxAge(niseko.id, 0, niseko.regionId, 5)).toBe(75 * 60_000);
  expect(publicForecastMaxHourLag(niseko.id, niseko.regionId, 5)).toBe(1);
  expect(publicForecastMaxAge(niseko.id, 0, niseko.regionId, 17)).toBe(75 * 60_000);
  expect(publicForecastMaxAge(niseko.id, 0, niseko.regionId, 18)).toBe(255 * 60_000);
  expect(publicForecastMaxAge(grouse.id, 0, grouse.regionId, 22)).toBe(75 * 60_000);
  expect(publicForecastMaxHourLag(grouse.id, grouse.regionId, 22)).toBe(1);
  expect(publicForecastMaxAge(heavenly.id, 20 * 60_000, heavenly.regionId, 22)).toBe(20 * 60_000);

  // Live overnight behavior on scheduled resort (Vail 19:05 MST -> 23:19 MST same date)
  const nightIssued = +new Date('2026-11-29T02:05:00Z'); // 19:05 MST on 2026-11-28
  const nightFeed = feed(vail.id, nightIssued, '2026-11-28T19:00');
  clearPublishedWeatherCache(true);
  vi.useFakeTimers();
  vi.setSystemTime(nightIssued + 180 * 60_000); // 22:05 MST (3h old, same 4h bucket)
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => nightFeed });
  vi.stubGlobal('fetch', request);
  try {
    await expect(fetchPublishedWeather(vail, true)).resolves.toEqual(nightFeed);
    const snap = { resort: vail, dataSource: 'live_api', weatherObservation: { ...nightFeed, complete: true } };
    expect(forecastSource(snap)).toBe('Weather forecast');
    vi.setSystemTime(nightIssued + 254 * 60_000); // 23:19 MST (4h14m old, lag 4h)
    expect(forecastSource(snap)).toBe('Weather forecast');
    vi.setSystemTime(nightIssued + 255 * 60_000); // 23:20 MST (4h15m old -> stale)
    expect(forecastSource(snap)).toBe('Stale weather');
    await expect(fetchPublishedWeather(vail, true)).resolves.toMatchObject({ fetchedAtMs: nightIssued, isStaleFallback: true });
    // After local midnight rollover (00:05 MST on 2026-11-29), prior date edition must be stale
    vi.setSystemTime(+new Date('2026-11-29T07:05:00Z'));
    expect(forecastSource(snap)).toBe('Stale weather');
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); clearPublishedWeatherCache(true); }
});

it('verifies the exact immutable bytes before moving the shared pointer; retries never rewind it', async () => {
  const id = resorts[0], store = memoryForecastStore(), recent = feed(id, 2000);
  const bytes = Buffer.from(JSON.stringify(recent));
  expect((await mirrorCurrentEdition(store,id,bytes)).pointer).toBe('written');
  expect((await mirrorCurrentEdition(store,id,bytes)).pointer).toBe('unchanged');
  expect((await readArchivedEdition(store,id,revision)).bytes).toEqual(bytes);
  const earlier = { ...feed(id,1000), publication: { ...recent.publication, revision: 'b'.repeat(24) } };
  expect((await mirrorCurrentEdition(store,id,Buffer.from(JSON.stringify(earlier)))).pointer).toBe('newer');
  await expect(mirrorCurrentEdition(store,id,Buffer.from(JSON.stringify(feed(id,Date.now()+60000))))).rejects.toThrow('future');
});

it('serves only the two public feeds, caches success with SWR/ETag 304 and leaves failures retryable', async () => {
  const bytes = Buffer.from('exact publication');
  const read = vi.fn().mockResolvedValue({ bytes, revision });
  async function call(url, method = 'GET', headers = {}) {
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await mappedWeatherHandler({ url, method, headers }, res, read);
    const [status, resHeaders] = res.writeHead.mock.calls[0];
    return { status, cache: resHeaders['Cache-Control'], etag: resHeaders.ETag, location: resHeaders.Location, body: res.end.mock.calls[0][0] };
  }
  const base = '/forecasts/' + resorts[0] + '/';
  expect(await call('/api/mapped-weather?resort=weather&edition=latest')).toMatchObject({ status: 404 });
  expect(await call(base + 'latest.json', 'POST')).toMatchObject({ status: 405 });
  expect(await call(base + 'latest.json?bust=1')).toMatchObject({ status: 308, location: base + 'latest.json' });
  expect(read).not.toHaveBeenCalled();
  expect(await call(base + 'latest.json')).toEqual({
    status: 200,
    cache: 'public, max-age=30, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
    etag: '"' + revision + '"',
    location: undefined,
    body: bytes,
  });
  expect(await call(base + 'latest.json', 'GET', { 'if-none-match': '"' + revision + '"' })).toMatchObject({
    status: 304,
    etag: '"' + revision + '"',
    body: undefined,
  });
  expect(await call(base + revision + '.json', 'HEAD')).toMatchObject({ status: 200, cache: expect.stringContaining('immutable'), body: undefined });
  read.mockResolvedValue(undefined);
  expect(await call(base + 'latest.json')).toMatchObject({ status: 503, cache: 'no-store' });
  expect(await call(base + revision + '.json')).toMatchObject({ status: 404, cache: 'no-store' });

  // Verify Heavenly beta handler parity: SWR/SIE, ETag/304, canonical 308 redirect, and retryable 503
  const betaRead = vi.fn().mockResolvedValue({ bytes, revision });
  async function callBeta(url, method = 'GET', headers = {}) {
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await betaWeatherHandler({ url, method, headers }, res, betaRead);
    const [status, resHeaders] = res.writeHead.mock.calls[0];
    return { status, cache: resHeaders['Cache-Control'], etag: resHeaders.ETag, location: resHeaders.Location, body: res.end.mock.calls[0][0] };
  }
  expect(await callBeta('/forecasts/heavenly-tahoe/latest.json?rand=42')).toMatchObject({ status: 308, location: '/forecasts/heavenly-tahoe/latest.json' });
  expect(await callBeta('/forecasts/heavenly-tahoe/latest.json')).toMatchObject({
    status: 200,
    cache: 'public, max-age=30, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
    etag: '"' + revision + '"',
    body: bytes,
  });
  expect(await callBeta('/forecasts/heavenly-tahoe/latest.json', 'GET', { 'if-none-match': 'W/"' + revision + '"' })).toMatchObject({
    status: 304,
    etag: '"' + revision + '"',
    body: undefined,
  });
  betaRead.mockResolvedValue(undefined);
  expect(await callBeta('/forecasts/heavenly-tahoe/latest.json')).toMatchObject({ status: 503, cache: 'no-store' });
});

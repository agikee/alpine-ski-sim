import { expect, it, vi } from 'vitest';
import { memoryForecastStore, mirrorCurrentEdition } from '../server/forecast-archive.mjs';
import { readArchivedEdition } from '../server/forecast-edition.mjs';
import { mappedWeatherHandler } from '../server/public-mapped-forecasts.mjs';
import { fetchPublishedWeather } from '../src/sim/publishedWeather.ts';
import { forecastSource } from '../src/sim/forecastTrust.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import resorts from '../src/sim/publicForecastResorts.json' with { type: 'json' };

const issued = +new Date('2026-11-29T05:05:00Z');
const revision = 'a'.repeat(24);
const localByResort = {
  'epic-bruson-ch': '2026-11-29T06:00',
  'ikon-grouse-mountain': '2026-11-28T22:00',
  'epic-vail-co': '2026-11-28T22:00',
  'niseko-jp': '2026-11-29T14:00',
};
function feed(id, time = issued) {
  const local = localByResort[id] ?? '2026-11-28T22:00';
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
  const resort = getResortProfile(id), issuedFeed = feed(id);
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
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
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

it('serves only the two public feeds, caches success and leaves failures retryable', async () => {
  const bytes = Buffer.from('exact publication');
  const read = vi.fn().mockResolvedValue({ bytes, revision });
  async function call(url, method = 'GET') {
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await mappedWeatherHandler({ url, method },res,read);
    const [status, headers] = res.writeHead.mock.calls[0];
    return { status, cache: headers['Cache-Control'], body: res.end.mock.calls[0][0] };
  }
  const base = '/forecasts/'+resorts[0]+'/';
  expect(await call('/api/mapped-weather?resort=weather&edition=latest')).toMatchObject({status:404});
  expect(await call(base+'latest.json','POST')).toMatchObject({status:405});
  expect(read).not.toHaveBeenCalled();
  expect(await call(base+'latest.json')).toEqual({status:200,cache:'public, max-age=30, s-maxage=60',body:bytes});
  expect(await call(base+revision+'.json','HEAD')).toMatchObject({status:200,cache:expect.stringContaining('immutable'),body:undefined});
  read.mockResolvedValue(undefined);
  expect(await call(base+'latest.json')).toMatchObject({status:503,cache:'no-store'});
  expect(await call(base+revision+'.json')).toMatchObject({status:404,cache:'no-store'});
});

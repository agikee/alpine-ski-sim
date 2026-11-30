import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { pointForecast, publishResort } from '../server/publish-forecasts.mjs';
import { publishedFiles } from '../server/published-files.mjs';
import { fetchPublishedWeather } from '../src/sim/publishedWeather.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { KNOWN_SECTOR_IDS } from '../src/sim/resorts/sectorLoader.ts';
import catalog from '../src/sim/resorts/destinations.mjs';
import edge from '../edge/weather-proxy/worker.ts';

const resort = RESORT_LIST.find(r => r.id === 'heavenly-tahoe');

it('publishes one consistent record, serves it without upstream work and preserves it through failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'alpine-forecast-'));
  try {
    const fixture = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
    const feed = parseOpenMeteoResortPayload(resort, fixture.days[0].archivePair);
    const output = await publishResort(root, resort, feed);
    const revision = output.publication.revision;
    const sector = await loadResortSectorTerrain(resort.id);
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
    const expected = new MountainConditionsEngine(sector.resortProfile(resort), sector);
    expected.setLiveFeed(feed, 8);
    const first = engine.setLiveFeed(output, 8);
    expect(first.publicationRevision).toBe(revision);
    for (const hour of [12.5, 8.25, 15, 10, 16]) {
      const result = engine.solveAtHour(hour), local = expected.solveAtHour(hour);
      expect(result.hourly).toEqual(local.hourly);
      expect(result.currentPoint).toEqual(local.currentPoint);
      expect(result.baseDepthCm).toBeCloseTo(local.baseDepthCm, 5);
    }
    expect(engine.setGroomingMode('all_ungroomed').publicationRevision).toBeUndefined();
    await expect(publishResort(root, resort, { ...feed, completeForecast: false })).rejects.toThrow();
    const dir = join(root, resort.id);
    expect(await readdir(dir)).toHaveLength(2);
    const latest = await readFile(join(dir, 'latest.json'));
    const stored = await readFile(join(dir, revision + '.json.br'));
    expect(brotliDecompressSync(stored)).toEqual(latest);
    expect(stored.length).toBeLessThan(latest.length);
    const later = await publishResort(root, resort, { ...feed, fetchedAtMs: feed.fetchedAtMs + 60_000 });
    expect(later.publication.inputHash).toBe(output.publication.inputHash);
    expect(later.publication.revision).not.toBe(revision);
    expect((await publishResort(root, resort, feed)).publication.revision).toBe(later.publication.revision);

    const read = publishedFiles(root);
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await read({ url: `/forecasts/${resort.id}/${revision}.json`, method: 'GET' }, res, vi.fn());
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ 'Cache-Control': expect.stringContaining('immutable') }));
    expect(JSON.parse(res.end.mock.calls[0][0]).publication.revision).toBe(revision);
    await rm(join(dir, revision + '.json.br'));
    await writeFile(join(dir, revision + '.json'), latest);
    await read({ url: `/forecasts/${resort.id}/${revision}.json`, method: 'GET' }, res, vi.fn());
    expect(res.end.mock.lastCall[0]).toEqual(latest);

    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(output));
    const [a, b] = await Promise.all([fetchPublishedWeather(resort, true), fetchPublishedWeather(resort, true)]);
    expect(a).toEqual(b);
    network.mockRejectedValueOnce(new Error('Offline'));
    const stale = await fetchPublishedWeather(resort, true);
    expect(stale).toMatchObject({ fetchedAtMs: feed.fetchedAtMs, isStaleFallback: true });
    expect(network.mock.calls.map(call => call[0])).toEqual(Array(2).fill(`/forecasts/${resort.id}/latest.json`));
  } finally { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); }
});

it('publishes valid destination weather and keeps pass memberships for pass resorts', () => {
  const ids = new Set(catalog.map(r => r.id));
  expect(ids.size).toBe(catalog.length);
  for (const resort of RESORT_LIST) {
    expect(ids.has(resort.id)).toBe(true);
    expect(KNOWN_SECTOR_IDS).toContain(resort.id);
  }
  for (const row of catalog) {
    expect(row.id).toMatch(/^[a-z0-9-]+$/);
    expect(row.country).toBeTruthy();
    if (['Canada', 'United States'].includes(row.country)) expect(row.subdivision).toBeTruthy();
    if (/^(epic|ikon)-/.test(row.id)) expect(row.passes).toContain(row.id.startsWith('ikon-') ? 'Ikon' : 'Epic');
    expect(row.passes.every(pass => ['Epic', 'Ikon'].includes(pass))).toBe(true);
    expect(Math.abs(row.lat)).toBeLessThanOrEqual(90);
    expect(Math.abs(row.lon)).toBeLessThanOrEqual(180);
  }
  const data = { current: { time: '2026-02-14T11:00', temperature_2m: 1 }, utc_offset_seconds: -7 * 3600, elevation: 3000,
    daily: { time: ['2026-02-14','2026-02-15','2026-02-16'], snowfall_sum: [0, 1, 0], temperature_2m_min: [0,0,0], temperature_2m_max: [2,2,2] } };
  expect(pointForecast(catalog[0], data, 1).sourceTimeMs).toBe(Date.parse('2026-02-14T18:00Z'));
  data.daily.snowfall_sum[1] = null;
  expect(() => pointForecast(catalog[0], data, 1)).toThrow();
});

it('routes forecast bursts to a canonical origin file with the appropriate edge cache policy', async () => {
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ persisted: true }));
  try {
    const env = { FORECAST_ORIGIN: 'https://forecast-origin.example' };
    for (const [path, ttl] of [['/forecasts/heavenly-tahoe/latest.json', 60], ['/api/forecast-pilot', 60],
      ['/forecasts/weather/epic-vail-co.json', 60], ['/forecasts/heavenly-tahoe/' + 'a'.repeat(24) + '.json', 31536000]]) {
      const resp = await edge.fetch(new Request('https://ski.example' + path + '?visitor=123'), env, {});
      expect(resp.status).toBe(200);
      const [url, options] = mock.mock.lastCall;
      expect(url.href).toBe(env.FORECAST_ORIGIN + path);
      expect(options.cf.cacheTtlByStatus['200']).toBe(ttl);
    }
    const bad = await edge.fetch(new Request('https://ski.example/forecasts/private.sqlite'), env, {});
    expect(bad.status).toBe(404);
    expect(mock).toHaveBeenCalledTimes(4);
  } finally { vi.restoreAllMocks(); }
});

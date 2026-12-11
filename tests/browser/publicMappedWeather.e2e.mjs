import { expect, test } from '@playwright/test';
import { parseOpenMeteoResortPayload } from '../../src/sim/liveResortFeed.ts';
import { publicForecastMaxAge } from '../../src/sim/publicForecastCadence.ts';
import { getResortProfile } from '../../src/sim/resorts/resortRegistry.ts';

test('a mapped resort labels a first-load outage and an expired edition, then recovers', async ({ page }) => {
  const id = 'epic-bruson-ch', resort = getResortProfile(id);
  const issued = Date.parse('2026-02-14T08:00:00Z');
  const time = ['2026-02-13','2026-02-14'].flatMap(day =>
    Array.from({ length: 24 }, (_, h) => day + 'T' + String(h).padStart(2,'0') + ':00'));
  const block = { current: { time: '2026-02-14T09:00' }, hourly: {
    time, temperature_2m: time.map(() => -4), snow_depth: time.map(() => 1),
    rain: time.map(() => 0), snowfall: time.map(() => 0), wind_speed_10m: time.map(() => 10),
  } };
  const feed = { ...parseOpenMeteoResortPayload(resort, [block,block]), fetchedAtMs: issued,
    publication: { revision: 'a'.repeat(24), trails: [], hourly: [] } };
  expect(feed.completeForecast).toBe(true);
  let available = false;
  const staleMs = publicForecastMaxAge(id, 0);
  await page.clock.setFixedTime(new Date(issued + staleMs));
  await page.route('**/forecasts/'+id+'/latest.json', route => available
    ? route.fulfill({ json: feed }) : route.fulfill({ status: 503, body: '' }));
  await page.goto('/?resort='+id+'&wx=live');
  const provenance = page.locator('#forecast-provenance');
  await expect(provenance).toContainText('Live forecast unavailable · showing preset');
  available = true;
  await page.goto('/?resort='+id+'&wx=live');
  await expect(provenance).toContainText('Stale weather');
  feed.fetchedAtMs = issued + staleMs;
  await page.goto('/?resort='+id+'&wx=live');
  await expect(provenance).toContainText('Weather forecast');
});

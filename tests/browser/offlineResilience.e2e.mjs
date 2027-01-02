import { expect, test } from '@playwright/test';
import { parseOpenMeteoResortPayload } from '../../src/sim/liveResortFeed.ts';
import { getResortProfile } from '../../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../../src/sim/trailReports.ts';

function buildFixtureFeed(resortId, fetchedAtMs, revision = 'a'.repeat(24)) {
  const resort = getResortProfile(resortId);
  const local = resortClock(resort.regionId, new Date(fetchedAtMs));
  const prevDate = new Date(Date.parse(local.date + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10);
  const times = [prevDate, local.date].flatMap(day =>
    Array.from({ length: 24 }, (_, h) => day + 'T' + String(h).padStart(2, '0') + ':00'));
  const currentTime = `${local.date}T${String(local.hour).padStart(2, '0')}:00`;
  const block = {
    elevation: resort.baseElevationM,
    current: { time: currentTime, temperature_2m: -4, snow_depth: 1.4, wind_speed_10m: 12 },
    hourly: {
      time: times,
      temperature_2m: times.map(() => -4),
      snow_depth: times.map(() => 1.4),
      rain: times.map(() => 0),
      snowfall: times.map(() => 0),
      wind_speed_10m: times.map(() => 12),
    },
  };
  return {
    ...parseOpenMeteoResortPayload(resort, [block, block]),
    fetchedAtMs,
    publication: { revision, model: 'e2e', terrain: 'e2e', solveKey: 'e2e', trails: [], hourly: [] },
  };
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'alpineski_user_prefs_v1';
    const preferences = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...preferences, performanceMode: 'fast' }));
  });
});

async function switchResort(page, search, id) {
  await page.locator('#btn-resort-picker').click();
  await page.locator('#resort-search').fill(search);
  await page.locator(`[data-open-resort="${id}"]`).first().click();
}

test('Day plan stays usable offline with cached live weather, recovers on reconnect, and retries Whole-Resort map cleanly', async ({ context, page }) => {
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const nowMs = Date.now();
  const heavenlyFeed = buildFixtureFeed('heavenly-tahoe', nowMs - 60_000, '1'.repeat(24));
  let offline = false;
  let mapBlocked = true;

  await page.route('**/forecasts/*/latest.json', route => {
    if (offline) return route.abort('internetdisconnected');
    if (route.request().url().includes('/forecasts/heavenly-tahoe/latest.json')) {
      return route.fulfill({ json: heavenlyFeed });
    }
    return route.fulfill({ status: 503, body: '' });
  });
  await page.route('**/resort-networks/heavenly-tahoe.json', route =>
    offline || mapBlocked ? route.abort('internetdisconnected') : route.continue());

  await page.goto('/?resort=heavenly-tahoe&wx=live&hour=9&crowd=40');
  await expect(page.locator('#directory-shell')).toBeHidden();
  await expect(page.locator('#btn-resort-picker')).toBeVisible();
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast');

  // Verify Day plan is open and usable
  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#day-plan')).toBeVisible();

  // Verify Conditions drawer, Aspect Rose, and Refresh live weather work
  await page.locator('#btn-drawer').click();
  await expect(page.locator('#aspect-rose-section')).toBeVisible();
  await page.locator('button[data-lab-mode="pro"]').click();

  // Go offline: provenance immediately marks Offline · Stale weather without wiping cached forecast, and force refresh preserves it
  offline = true;
  await context.setOffline(true);
  await expect(page.locator('#forecast-provenance')).toContainText('Offline · Stale weather');
  await page.locator('#btn-sync-live').click();
  await expect(page.locator('#forecast-provenance')).toContainText('Offline · Stale weather');

  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#day-plan')).toBeVisible();

  // Open Whole-Resort trail map while offline/blocked: shows honest error + Retry button
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const mapSummary = page.locator('#resort-network-map .network-summary');
  await expect(mapSummary).toContainText('Could not load this resort map.');
  await expect(mapSummary.getByRole('button', { name: 'Retry' })).toBeVisible();

  // Reconnect: map Retry succeeds in-place AND online event recovers live forecast automatically
  offline = false;
  mapBlocked = false;
  await context.setOffline(false);
  await mapSummary.getByRole('button', { name: 'Retry' }).click();
  await expect(mapSummary).toContainText('mapped run names');
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast');

  expect(pageErrors).toEqual([]);
});

test('rapid resort switches isolate stale responses, Browse & Compare works offline, and failed offline switch retries in-place', async ({ context, page }) => {
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const nowMs = Date.now();
  const heavenlyFeed = buildFixtureFeed('heavenly-tahoe', nowMs - 60_000, 'a'.repeat(24));
  const nisekoFeed = buildFixtureFeed('niseko-jp', nowMs - 30_000, 'b'.repeat(24));
  let offline = false;
  let delayKirkwood = false;
  let releaseKirkwood;
  const kirkwoodDelayed = new Promise(resolve => { releaseKirkwood = resolve; });

  await page.route('**/forecasts/*/latest.json', async route => {
    if (offline) return route.abort('internetdisconnected');
    const url = route.request().url();
    if (url.includes('/forecasts/heavenly-tahoe/latest.json')) return route.fulfill({ json: heavenlyFeed });
    if (url.includes('/forecasts/niseko-jp/latest.json')) return route.fulfill({ json: nisekoFeed });
    if (url.includes('/forecasts/kirkwood-tahoe/latest.json')) {
      if (delayKirkwood) await kirkwoodDelayed;
      return route.fulfill({ status: 503, body: '' });
    }
    return route.fulfill({ status: 503, body: '' });
  });

  await page.goto('/?resort=heavenly-tahoe&wx=live&hour=10&crowd=40');
  await expect(page.locator('#directory-shell')).toBeHidden();
  await expect(page.locator('#btn-resort-picker')).toBeVisible();
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast');

  // Switch A (Heavenly) -> B (Kirkwood, slow/failing forecast) -> C (Niseko) rapidly
  delayKirkwood = true;
  await switchResort(page, 'Kirkwood', 'kirkwood-tahoe');
  await switchResort(page, 'Niseko', 'niseko-jp');

  await expect(page.locator('#lbl-resort-title')).toContainText('Niseko');
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast');

  // Release delayed Kirkwood failure — must NOT overwrite Niseko's live provenance or title
  releaseKirkwood();
  await page.waitForTimeout(300);
  await expect(page.locator('#lbl-resort-title')).toContainText('Niseko');
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast');

  // Go offline: switching back to already-loaded Heavenly succeeds offline with Day plan intact
  offline = true;
  await context.setOffline(true);
  await switchResort(page, 'Heavenly', 'heavenly-tahoe');
  await expect(page.locator('#lbl-resort-title')).toContainText('Heavenly');
  await expect(page.locator('#day-plan')).toBeVisible();

  // Open Browse & Compare while offline:
  // 1) Forecast-only destination shows honest unavailable message + Retry button
  await page.locator('#btn-resort-picker').click();
  const pickerDialog = page.locator('#resort-picker-popover');
  await expect(pickerDialog).toBeVisible();
  await page.locator('#directory-region').selectOption('all');
  const weatherGroup = page.locator('#pass-weather-group');
  if (await weatherGroup.isVisible()) {
    if (!await weatherGroup.evaluate(el => el.open)) await weatherGroup.locator('summary').click();
    await weatherGroup.locator('[data-directory-kind="weather"]').first().click();
    await expect(pickerDialog.locator('#picker-weather [data-weather-output]')).toContainText('Weather is currently unavailable');
    await expect(pickerDialog.locator('#picker-weather [data-weather-output] button')).toHaveText('Retry');
    await pickerDialog.locator('#back-to-resorts').click();
  }

  // 2) Switching to Compare conditions on an uncached region offline never hangs on "Checking conditions..."
  await page.locator('#directory-region').selectOption('lake_tahoe');
  await page.locator('#btn-picker-view').click();
  await expect(page.locator('#picker-compare')).toBeVisible();
  const compareRegion = page.locator('#picker-compare select[data-comparison-region]');
  await compareRegion.selectOption('colorado');
  const compareStatus = page.locator('#picker-compare-status');
  await expect(compareStatus).toContainText('Could not load Colorado comparison offline.');
  await expect(compareStatus.getByRole('button', { name: 'Retry' })).toBeVisible();

  // Switch back to Browse resorts and attempt an uncached lazy-loaded resort while offline
  await page.locator('#btn-picker-view').click();
  await page.evaluate(() => { window.__spaSessionAlive = true; });
  await page.locator('#resort-search').fill('Rusutsu');
  await page.locator('[data-open-resort="rusutsu-jp"]').first().click();
  const loadError = page.locator('#resort-load-error');
  await expect(loadError).toBeVisible();
  await expect(loadError).toContainText('Could not load Rusutsu');
  const retryBtn = loadError.locator('a');
  await expect(retryBtn).toHaveText('Retry');

  // Reconnect and click Retry: loads Rusutsu in-place with zero full-page reload
  offline = false;
  await context.setOffline(false);
  await retryBtn.click();
  await expect(page.locator('#lbl-resort-title')).toContainText('Rusutsu');
  await expect(loadError).toBeHidden();
  expect(await page.evaluate(() => window.__spaSessionAlive)).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('Report snow preserves draft offline across resort switches and submits cleanly after reconnect', async ({ context, page }) => {
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  // Pin clock to midday Heavenly time (12:00 PST) so morning report hours are always selectable regardless of wall clock.
  const fixedNow = new Date('2026-12-06T20:00:00Z');
  await page.clock.setFixedTime(fixedNow);
  const expiresAt = fixedNow.getTime() + 3_600_000;
  let offline = false;
  let submitted = 0;
  await page.route('**/api/report-auth', route =>
    offline ? route.abort('internetdisconnected') : route.fulfill({ json: { enabled: true, authenticated: true, expiresAt } }));
  await page.route('**/api/trail-reports', route => {
    if (offline) return route.abort('internetdisconnected');
    submitted++;
    return route.fulfill({ status: 201, json: { received: true } });
  });

  await page.goto('/?resort=heavenly-tahoe&wx=bluebird_corn&hour=11&crowd=40');
  await expect(page.locator('#directory-shell')).toBeHidden();
  await expect(page.locator('#btn-resort-picker')).toBeVisible();
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();

  // Preload Niseko online so offline switch back-and-forth works cleanly
  await switchResort(page, 'Niseko', 'niseko-jp');
  await expect(page.locator('#lbl-resort-title')).toContainText('Niseko');

  await switchResort(page, 'Heavenly', 'heavenly-tahoe');
  await expect(page.locator('#lbl-resort-title')).toContainText('Heavenly');

  // Open Report snow inside the already-open Day plan, choose trail & surface, then go offline and attempt to Send
  await expect(page.locator('#day-plan')).toBeVisible();
  const report = page.locator('#trail-report');
  await report.locator('summary').click();
  await expect(report.locator('[data-google-message]')).toContainText('Google account verified');
  const trailSelect = report.locator('select[name=trail]');
  const hourSelect = report.locator('select[name=hour]');
  const chosenTrail = await trailSelect.locator('option').nth(1).getAttribute('value');
  await trailSelect.selectOption(chosenTrail);
  await hourSelect.selectOption('10');
  await report.getByRole('radio', { name: 'Fresh powder' }).check();

  offline = true;
  await context.setOffline(true);
  await report.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(report.getByRole('status')).toContainText('Delivery could not be confirmed. Your selections are here to retry.');
  expect(submitted).toBe(0);

  // Switch to Niseko and back to Heavenly while offline — Heavenly draft is preserved!
  await switchResort(page, 'Niseko', 'niseko-jp');
  await expect(page.locator('#lbl-resort-title')).toContainText('Niseko');

  await switchResort(page, 'Heavenly', 'heavenly-tahoe');
  await expect(page.locator('#lbl-resort-title')).toContainText('Heavenly');

  await report.locator('summary').click();
  await expect(trailSelect).toHaveValue(chosenTrail);
  await expect(hourSelect).toHaveValue('10');
  await expect(report.getByRole('radio', { name: 'Fresh powder' })).toBeChecked();

  // Reconnect and resend cleanly
  offline = false;
  await context.setOffline(false);
  await report.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(report.getByRole('status')).toContainText('Report received');
  expect(submitted).toBe(1);
  expect(pageErrors).toEqual([]);
});

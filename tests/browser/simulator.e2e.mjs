import { readFileSync } from 'node:fs';
import { RESORT_LIST } from '../../src/sim/resorts/resortRegistry.ts';
import { parseOpenMeteoResortPayload } from '../../src/sim/liveResortFeed.ts';
import destinations from '../../src/sim/resorts/destinations.mjs';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'alpineski_user_prefs_v1';
    const preferences = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...preferences, performanceMode: 'fast' }));
  });
});

const presetUrl = '/?resort=kirkwood-tahoe&wx=bluebird_corn&hour=8&crowd=80';

async function mockPublishedWeather(page, pair, fetchedAtMs = Date.now()) {
  await page.route('**/forecasts/*/latest.json', route => {
    const id = new URL(route.request().url()).pathname.split('/')[2];
    const resort = RESORT_LIST.find(r => r.id === id);
    const feed = parseOpenMeteoResortPayload(resort, pair);
    return route.fulfill({ json: { ...feed, fetchedAtMs, publication: { revision: 'test', trails: [], hourly: [] } } });
  });
}

async function openMountain(page, url = presetUrl) {
  await page.goto(url);
  await expect(page.locator('#directory-shell')).toBeHidden();
  await expect(page.locator('#btn-resort-picker')).toBeVisible();
}

async function finishRun(page) {
  await page.evaluate(() => {
    const { sim } = window.__alpineApp;
    const player = sim.agents[sim.playerAgentId];
    player.x = sim.lift.baseX;
    player.z = sim.lift.baseZ + 2;
  });
  const results = page.getByRole('dialog', { name: 'Run complete' });
  await expect(results).toBeVisible();
  return results;
}

test('Tab reaches the simulator and moves through the resort chooser', async ({ page }) => {
  await openMountain(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('#alpine-canvas')).toBeFocused();

  const picker = page.locator('#btn-resort-picker');
  await picker.focus();
  await page.keyboard.press('Enter');
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  await expect(chooser).toBeVisible();
  const search = chooser.getByRole('searchbox', { name: 'Search all resorts' });
  await expect(search).toBeFocused();
  expect(await chooser.evaluate(dialog => dialog.matches(':modal'))).toBe(true);
  await picker.evaluate(button => button.focus());
  await expect(search).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(chooser.getByRole('combobox', { name: 'Country or region' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(chooser.getByRole('button', { name: /Heavenly Mountain Resort/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await picker.click();
  await page.mouse.click(3, 3);
  await expect(chooser).toBeHidden();
  await expect(picker).toBeFocused();
});

test('the mountain atlas shares the camera, map and clock with the active resort', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMountain(page, '/?resort=heavenly-tahoe&wx=bluebird_corn&hour=8');
  const canvas = page.locator('#alpine-canvas');
  const viewport = await canvas.boundingBox();
  expect(viewport.x).toBeGreaterThan(200);
  expect(await page.evaluate(() => window.__alpineApp.cameraRig.camera.aspect)).toBeCloseTo(viewport.width / viewport.height);
  const terrain = page.getByRole('button', { name: 'Open the modeled sector on the trail map' });
  await expect(terrain.locator('polyline').first()).toBeAttached();
  await terrain.click();
  await expect(page.locator('#trail-map-card')).toBeVisible();
  await page.locator('#btn-close-trail-map').click();
  await expect(terrain).toBeFocused();

  const viewpoint = page.getByRole('combobox', { name: 'Mountain viewpoint' });
  await viewpoint.selectOption('lift_pov');
  expect(await page.evaluate(() => window.__alpineApp.cameraRig.getMode())).toBe('lift_pov');
  await canvas.focus();
  await page.keyboard.press('1');
  await expect(viewpoint).toHaveValue('drone');
  await page.getByRole('button', { name: 'Day plan', exact: true }).click();
  const currentWindow = page.locator('#plan-legs li[aria-current="time"] .plan-time');
  await expect(currentWindow).toHaveText('08:00–10:00');
  await expect(page.locator('#plan-legs')).toContainText(/~\d+ min skiing/);
  await page.locator('[data-jump-hour="12"]').click();
  await expect(currentWindow).toHaveText('12:00–14:00');
  await page.locator('#btn-close-plan').click();

  await page.locator('#btn-ride-self').click();
  await expect(page.locator('.atlas-mast')).toBeHidden();
  await expect(page.locator('#skier-inspector')).toBeHidden();
  await expect.poll(async () => (await canvas.boundingBox()).x).toBe(0);
  await page.locator('#btn-ride-exit').click();
  await expect(page.locator('.atlas-mast')).toBeVisible();
  await expect.poll(async () => (await canvas.boundingBox()).x).toBe(viewport.x);
});

test('a legacy map’s implausible Ballicas duration shows the shared estimate', async ({ page }) => {
  const network = JSON.parse(readFileSync(new URL('../../public/resort-networks/ikon-vnv.json', import.meta.url), 'utf8'));
  const ballicas = network.features.find(feature => feature.id === '9858846695e485f7fa069d4d709d939fb51a9493');
  ballicas.rideSeconds = 43_200;
  ballicas.rideTimeSource = 'map';
  await page.route('**/resort-networks/ikon-vnv.json', route => route.fulfill({ json: network }));
  await openMountain(page, '/?resort=ikon-vnv&wx=bluebird_corn&hour=9');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
  const search = map.getByRole('searchbox', { name: 'Find a run or lift' });
  await search.fill('Ballicas');
  await map.getByRole('button', { name: /Ballicas/ }).click();
  const detail = map.locator('.network-detail');
  await expect(detail).toContainText('Map-based estimate ≈ 7m 13s');
  await expect(detail).not.toContainText('Operator ride time');
  await expect(detail).not.toContainText('43,200');
  await detail.getByRole('button', { name: 'Simulate this area' }).click();
  const timing = await page.evaluate(() => {
    const sim = window.__alpineApp.sim;
    return { estimate: sim.sectorTerrain.podLifts[0].timing.nominalRideSec,
      source: sim.sectorTerrain.podLifts[0].timing.source, rideSec: sim.lift.getPassengerRideSec() };
  });
  expect(timing).toEqual({ estimate: 433, source: 'estimated', rideSec: 433 });
});

test('the default view keeps controls on demand and the Lab edits the weather at the selected hour', async ({ page }) => {
  await openMountain(page);
  await expect(page.locator('#lab-drawer')).toBeHidden();
  await expect(page.locator('#trail-map-card')).toBeHidden();
  await expect(page.locator('#view-settings')).toBeHidden();
  await expect(page.locator('#hourly-strip')).toBeHidden();
  await expect(page.getByRole('slider', { name: 'Time of day' })).toHaveAttribute('aria-valuetext', /^08:00 · .* at base$/);

  await page.getByRole('button', { name: '12:00', exact: true }).click();
  await page.getByRole('button', { name: 'Conditions', exact: true }).click();
  await expect(page.locator('#lbl-report-time')).toHaveText('Simulation · 12:00 local');
  await expect(page.locator('#lbl-simple-source')).toHaveText('Modeled weather');
  await expect(page.locator('#report-weather-observed')).toBeHidden();
  await expect(page.getByText('Base / summit temperature', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Afternoon high at base')).toBeHidden();
  await page.getByRole('button', { name: 'What-if Lab' }).click();
  await page.getByLabel('Weather preset').selectOption('cold_powder');
  const high = page.getByRole('slider', { name: 'Afternoon high at base' });
  const original = await high.inputValue();
  await high.press('ArrowUp');
  await expect(high).not.toHaveValue(original);
  const depth = page.getByRole('slider', { name: 'Base snow depth' });
  const initialDepth = await depth.inputValue();
  await depth.press('ArrowRight');
  await expect(depth).not.toHaveValue(initialDepth);
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  await expect(page.locator('#lbl-simple-source')).toHaveText('Edited weather');
  await expect(page.locator('#report-weather-observed')).toBeHidden();
  await page.getByRole('button', { name: 'What-if Lab' }).click();
  await page.getByRole('button', { name: 'Reset weather' }).click();
  await expect(high).toHaveValue(original);
  await expect(depth).toHaveValue(initialDepth);
  await expect(page.locator('#rng-time')).toHaveValue('12');

  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await expect(page.locator('#trail-map-card')).toBeVisible();
  await expect(page.locator('#lab-drawer')).toBeHidden();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.locator('#trail-map-card')).toBeHidden();
  await page.getByRole('button', { name: 'Snow quality', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Snow quality', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Natural', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-settings')).toBeHidden();

  await page.getByRole('button', { name: 'Hourly forecast', exact: true }).click();
  await page.getByText('Hourly breakdown', { exact: true }).click();
  await expect(page.locator('#hourly-strip')).toBeVisible();
  await page.locator('[data-hour="13"]').click();
  await expect(page.locator('#rng-time')).toHaveValue('13');
});

test('the hourly chart explains one measure and follows the selected time and units', async ({ page }) => {
  await openMountain(page);
  await page.keyboard.press('r');
  await page.getByRole('button', { name: 'Hourly forecast' }).click();
  const panel = page.locator('#forecast-graph-wrap');
  const graph = panel.getByRole('slider', { name: 'Forecast hour' });
  await expect(panel.getByRole('heading')).toHaveText('Predicted ride quality');
  await expect(panel.locator('#fg-summary')).toContainText('Higher means better riding');
  const styles = page.locator('#render-off-backdrop');
  await styles.getByRole('button', { name: 'Carver', exact: true }).press('Enter');
  const carver = await graph.getAttribute('aria-valuetext');
  await styles.getByRole('button', { name: 'Family', exact: true }).press('Enter');
  await expect(graph).not.toHaveAttribute('aria-valuetext', carver);
  await graph.press('ArrowRight');
  await expect(graph).toHaveAttribute('aria-valuenow', '8.25');
  await graph.press('End');
  await panel.getByText('Hourly breakdown', { exact: true }).click();
  const score = await panel.locator('[data-hour="16"] .hour-score').innerText();
  await expect(graph).toHaveAttribute('aria-valuetext', '16:00 local · ' + score);
  await panel.getByText('Hourly breakdown', { exact: true }).click();
  await panel.getByRole('button', { name: 'Temperature' }).click();
  await expect(panel.getByRole('heading')).toHaveText('Mid-mountain temperature');
  await expect(graph).toHaveAttribute('aria-valuetext', /°C$/);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('#btn-unit-toggle').click();
  await expect(graph).toHaveAttribute('aria-valuetext', /°F$/);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Snowfall' }).click();
  await expect(panel.getByRole('heading')).toHaveText('New snow per hour');
  await expect(graph).toHaveAttribute('aria-valuetext', /in\/h$/);
  await expect(panel.locator('#fg-summary')).toContainText('No new snowfall');
});

test('a snowfall forecast shows hourly rates and selecting noon updates the mountain', async ({ page }) => {
  await openMountain(page, '/?resort=kirkwood-tahoe&wx=cold_powder&hour=8&crowd=80');
  await page.keyboard.press('r');
  await page.getByRole('button', { name: 'Hourly forecast' }).click();
  const panel = page.locator('#forecast-graph-wrap');
  await panel.getByRole('button', { name: 'Snowfall' }).click();
  const graph = panel.getByRole('slider', { name: 'Forecast hour' });
  await expect(panel.locator('#fg-summary')).toContainText('cm/h');
  expect(await graph.locator('rect').evaluateAll(bars => bars.some(bar => +bar.getAttribute('height') > 0))).toBe(true);
  await graph.click();
  await expect(graph).toHaveAttribute('aria-valuenow', '12');
  await expect(page.locator('#lbl-solar')).toHaveText('12:00');
});

test('snow quality opens on the terrain and the forecast follows the selected resort time', async ({ page }) => {
  await openMountain(page);
  const key = page.getByRole('region', { name: 'Snow quality color key' });
  const clock = page.locator('#lbl-solar');
  const slider = page.getByRole('slider', { name: 'Resort time of day' });
  const terrainLayer = () => page.evaluate(() => window.__alpineApp.terrain.uniforms.uOverlayMode.value);
  await expect(key).toBeVisible();
  await expect(key.getByRole('listitem')).toHaveText(['Powder', 'Groomed', 'Spring corn', 'Slush', 'Firm / icy', 'Mixed snow']);
  await expect(key.getByText('Freezing level')).toBeVisible();
  expect(await terrainLayer()).toBe(4);

  await slider.press('ArrowRight');
  await expect(clock).toHaveText('08:15');
  const dock = page.locator('#forecast-dock');
  await expect(dock).toHaveAttribute('data-daypart', 'morning');
  await page.getByRole('button', { name: '12:00', exact: true }).click();
  await expect(dock).toHaveAttribute('data-daypart', 'midday');
  await page.getByRole('button', { name: '16:00', exact: true }).click();
  await expect(dock).toHaveAttribute('data-daypart', 'afternoon');
  await expect(page.locator('#btn-jump-best-hour')).toBeHidden();
  await expect(page.locator('#forecast-provenance')).toHaveText('Weather preset · simulated day');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Snow quality', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#btn-unit-toggle').click();
  await expect(page.locator('#forecast-base-temp')).toHaveText(/°F$/);
  await expect(page.locator('#forecast-summit-wind')).toHaveText(/mph$/);

  await page.getByRole('button', { name: 'Report-only view' }).click();
  await expect(key).toBeHidden();
  await page.locator('#btn-resume-render').click();
  await expect(key).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Natural', exact: true }).click();
  await expect(key).toBeHidden();
  expect(await terrainLayer()).toBe(0);
  await page.getByRole('button', { name: 'Snow quality', exact: true }).click();
  await expect(key).toBeVisible();
  expect(await terrainLayer()).toBe(4);
});

test('Ski a run starts on the previewed trail and the finish offers replay or a new run', async ({ page }) => {
  await openMountain(page);
  const startButton = page.locator('#btn-ride-self');
  const preview = page.locator('#ride-entry-trail');
  const starter = await preview.textContent();
  expect(starter).toBeTruthy();
  await startButton.click();
  await expect(page.locator('#ride-active-trail')).toHaveText(starter);
  const firstResults = await finishRun(page);
  await firstResults.getByRole('button', { name: 'Pick another run' }).click();
  const runs = page.locator('#trail-runs-disclosure');
  await expect(runs).toHaveAttribute('open', '');

  const trail = runs.locator('[data-trail-idx]').filter({ hasNotText: starter }).first();
  const trailName = await trail.locator('.trail-chip-name').textContent();
  const trailIdx = Number(await trail.getAttribute('data-trail-idx'));
  await trail.click();
  await expect(preview).toHaveText(trailName);
  await startButton.click();
  await expect(page.locator('#ride-active-trail')).toHaveText(trailName);
  const currentTrail = () => page.evaluate(() => {
    const { sim } = window.__alpineApp;
    return sim.agents[sim.playerAgentId]?.assignedTrailIdx;
  });
  expect(await currentTrail()).toBe(trailIdx);

  const results = await finishRun(page);
  await expect(results.locator('#ride-lap-title')).toHaveText(trailName);
  await expect(results.locator('#ride-lap-stats dt')).toContainText(['Run time', 'Vertical', 'Top speed']);
  const retry = results.getByRole('button', { name: 'One more lap', exact: true });
  await expect(retry).toBeFocused();
  await retry.press('Enter');
  await expect(results).toBeHidden();
  expect(await currentTrail()).toBe(trailIdx);
  expect(await page.evaluate(() => {
    const { sim } = window.__alpineApp;
    return sim.agents[sim.playerAgentId].speed;
  })).toBeGreaterThan(0);

  await finishRun(page);
  await results.getByRole('button', { name: 'Return to overview' }).click();
  await expect(results).toBeHidden();
  await expect(startButton).toBeFocused();
  await expect(preview).toHaveText(starter);
});

test('browse filters, global search, and a saved home resort work together', async ({ page }) => {
  await openMountain(page);
  await page.getByRole('button', { name: /Change resort/ }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  const search = chooser.getByRole('searchbox');
  const results = chooser.locator('#resort-browse-results');

  await expect(chooser.getByRole('heading', { name: 'Lake Tahoe' })).toBeVisible();
  await expect(results.getByRole('region', { name: 'Playable in 3D' })).toBeVisible();
  await expect(results.locator('[data-open-resort]:visible')).toHaveCount(4);
  await expect(chooser.getByLabel('Season pass')).toBeVisible();
  await expect(results.locator('[data-directory-resort]:visible')).toHaveCount(0);
  await expect(chooser.locator('[data-open-resort="kirkwood-tahoe"][aria-current="true"]')).toBeVisible();
  await chooser.getByLabel('Country or region').selectOption('all');
  await expect(results.locator('[data-open-resort]:visible')).toHaveCount(RESORT_LIST.length);
  await expect(results.locator('[data-directory-resort]:visible')).toHaveCount(0);
  for (const group of ['mapped','group','weather']) await results.locator('#pass-'+group+'-group summary').click();
  await expect(results.locator('[data-open-resort]:visible, [data-directory-resort]:visible')).toHaveCount(destinations.length);
  await search.fill('Tahoe');
  await expect(chooser.getByRole('status')).toContainText(/4 playable · \d+ mapped/);
  await expect(results.getByRole('button', { name: /Palisades Tahoe.*Play in 3D/ })).toBeVisible();
  await expect(results.getByRole('button', { name: /Sierra-at-Tahoe.*Ski mapped slopes/ })).toBeVisible();
  await chooser.getByLabel('Country or region').selectOption('bc_coast');
  await expect(results.locator('[data-open-resort]:visible')).toHaveCount(2);

  await search.fill('does not exist');
  await expect(results.getByText('No resorts match your search.')).toBeVisible();
  await chooser.getByRole('button', { name: 'Clear resort search' }).click();
  await expect(results.getByRole('button')).toHaveCount(2);
  await search.fill('rusutsu');
  await expect(results.getByRole('button')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(/resort=rusutsu-jp/);
  await expect(chooser).toBeHidden();

  await page.getByRole('button', { name: /Change resort/ }).click();
  await chooser.locator('#resort-options summary').click();
  await chooser.getByRole('button', { name: 'Set as home' }).click();
  await expect(chooser.getByRole('button', { name: /Rusutsu Resort.*Home.*Viewing/ })).toHaveAttribute('aria-current', 'true');

  await openMountain(page, '/?wx=cold_powder&crowd=80');
  await expect(page).toHaveURL(/resort=rusutsu-jp/);
  await openMountain(page, presetUrl);
  await expect(page).toHaveURL(/resort=kirkwood-tahoe/);
});

test('browsing by state, province and country keeps the chosen region when returning from weather', async ({ page }) => {
  await openMountain(page);
  await page.locator('#btn-resort-picker').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  const region = chooser.getByRole('combobox', { name: 'Country or region' });
  const results = chooser.locator('#resort-browse-results');
  await expect(region.locator('optgroup[label="Japan"] option', { hasText: 'Hokkaido' })).toHaveCount(1);
  await expect(region.getByRole('option', { name: 'Colorado', exact: true })).toHaveCount(1);
  for (const area of ['Italy', 'Wyoming']) {
    await region.selectOption(area);
    await expect(chooser.getByRole('heading', { name: area, exact: true })).toBeVisible();
    await expect(results.locator('[data-open-resort]:visible')).toHaveCount(0);
    await expect(chooser.getByRole('button', { name: 'Compare conditions' })).toBeHidden();
    await expect(results.locator('[data-directory-resort]:visible')).toHaveCount(
      destinations.filter(d => d.country === area || d.subdivision === area).length);
  }
  await expect(results.getByRole('region', { name: 'Playable in 3D' })).toBeHidden();
  await region.selectOption({ label: 'Colorado' });
  await expect(results.locator('[data-open-resort]:visible')).toHaveCount(RESORT_LIST.filter(r => r.regionId === 'colorado').length);
  await results.locator('#pass-group-group summary').click();
  const aspen = results.getByRole('button', { name: /Aspen Snowmass.*Choose ski area/ });
  await aspen.click();
  await expect(chooser.locator('#picker-weather h3')).toHaveText(/Aspen Snowmass/);
  await expect(chooser.locator('[data-member]')).toHaveCount(4);
  await chooser.getByRole('button', { name: 'Back to resorts' }).click();
  await expect(region.locator('option:checked')).toHaveText('Colorado');
  await expect(aspen).toBeFocused();
  await region.selectOption('British Columbia');
  await expect(results.getByRole('button', { name: /Whistler Blackcomb/ })).toBeVisible();
  await chooser.getByRole('button', { name: 'Compare conditions' }).click();
  await expect(chooser.getByLabel('Comparison region')).toHaveValue('bc_coast');
});

for (const pair of [
  [['epic-breckenridge-co', 'Peak 8 · Park Lane'], ['ikon-wp', 'Mary Jane · Bluebell']],
  [['epic-keystone-co', 'Dercum Mountain · Scout'], ['epic-vail-co', "Earl's Express Lift · Champagne Glade"]],
  [['ikon-aba', 'Zuma Lift · Cooper'], ['epic-beaver-creek-co', 'Red Buffalo Express · Red Buffalo']],
  [['ikon-cop', 'Excelerator · Ptarmigan'], ['ikon-sb', 'Pony Express · Pony Express Liftline']],
]) {
  test(`Colorado picker switches from ${pair[0][0]} to ${pair[1][0]}`, async ({ page }) => {
    await openMountain(page);
    for (const [id, area] of pair) {
      await page.locator('#btn-resort-picker').click();
      const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
      await chooser.getByLabel('Country or region').selectOption('colorado');
      const results = chooser.locator('#resort-browse-results');
      await expect(results.locator('#pass-mapped-group [data-result-count]')).not.toHaveText('0');
      const resort = results.locator('[data-open-resort="' + id + '"]');
      await expect(resort).toContainText(area);
      await resort.click();
      await expect(page).toHaveURL(new RegExp('resort=' + id));
      await expect(page.locator('#plan-source')).toContainText(area);
      await page.locator('#btn-close-plan').click();
    }
  });
}

for (const [id, region, expected] of [
  ['epic-stevens-pass-wa', 'Washington', ["Kehr's Chair · Showcase", 'Daisy · Easy Street', 'Skyline Express · Skyline']],
  ['ikon-snq-alp', 'Washington', ["Armstrong Express · Debbie's Gold", 'Edelweiss · Edelweiss Bowl']],
  ['epic-fernie-alpine-resort-bc', 'BC Rockies', ['White Pass Quad · Quite Right', 'Deer Chair · Meadow']],
  ['epic-kicking-horse-bc', 'BC Rockies', ['Stairway to Heaven · Cloud Nine', 'Pioneer · Porcupine', "Golden Eagle Express · It's a Ten"]],
  ['ikon-sug', 'Vermont', ['Sunshine Quad · Riemergasse', 'Village Quad · Easy Rider', 'Inverness Quad · Inverness']],
  ["ikon-trb", "Quebec", ["Lowell Thomas Express · Rope Tow to Rigodon"]],
  ["epic-wildcat-nh", "New Hampshire", ["Bobcat Triple · Lower Catapult", "Tomcat Triple · Upper Polecat to Stray Cat"]],
  ["epic-nakiska-ab", "Alberta", ["Gold Chair · Little Hunter to Amphitheater", "Silver Chair · Ralley Alley to Lower North Axe", "Bronze Chair · Sundance"]],
  ["epic-stowe-vt", "Vermont", ["Sensation Quad · Upper Sterling to Lower Sterling", "Meadows Quad · Upper Meadows to Meadows", "Sunny Spruce Quad · Freddie's Chute to West Slope", "Adventure Triple · Inspiration", "Lookout Double · Upper Lord to Lower Lookout"]],
  ["epic-crested-butte-co", "Colorado", ["Red Lady Express Lift · Peanut to Lower Twister", "Gold Link LIft · North Pass", "Painter Boy Lift · Splain's Gulch", "East River Express Lift · Resurrection to Lower Treasury", "West Wall Lift · Lower Championship", "Peachtree Lift · High Tide", "Teocalli Lift · Bubba's Shortcut to Upper Conundrum", "Paradise Express Lift · Upper Ruby Chief to Lower Ruby Chief"]],
  ["ikon-szm", "North Idaho", ["Lakeview Triple · The Face", "Sunny Side · Abracadabra", "Stella · Timber Cruiser to Cedar Park"]],
  ["ikon-svmr", "Big Bear", ["Chair 1 · Upper Wine Rock to Thunder Mountain", "Chair 8 · Richard's", "Chair 6 · Thunder Mountain", "Chair 13 · Graduation", "Chair 11 · West Slide to Nord Valley", "Chair 2 · Race Peak to Thunder Mountain"]],
  ["ikon-asn-ajax", "Colorado", ["Ruthie's · Ruthie's Run to Summer Road", "F.I.S. · FIS Trail"]],
  ["ikon-asn-hil", "Colorado", ["Cloud Nine · Gunbarrel to Red Onion", "Thunderbowl · Golden Horn to Smuggler"]],
  ["ikon-asn-btm", "Colorado", ["West Buttermilk Express · Big Face Hollow", "Panda Peak · Panda Hill", "Tiehack Express · Ptarmigan to Eagle Hill"]],
  ["ikon-asn-sm", "Colorado", ["Coney Express · Coney Glade to Fanny Hill", "Sam's Knob · Banzai Ridge to Zugspitze", "Campground · Campground (Lower)", "Alpine Springs · Lunkerville", "High Alpine · Reidar's to Green Cabin (Lower)", "Big Burn · Dallas Freeway to Wineskin"]],
  ['ikon-str', 'Vermont', ['Sunrise Express · Sunriser Supertrail', 'Villager · Downtowner', "Tamarack · Craig's Run"]],
  ['ikon-crm', 'Washington', ['Green Valley · Green Valley', 'Forest Queen Express · Queens', 'Gold Hills · Gold Hills']],
  ['ikon-bri', 'Utah', ['Snake Creek Express · Sunshine']],
  ['ikon-sol', 'Utah', ['Apex Express · TBD', 'Link · Easy Street', 'Sunrise · Roller Coaster']],
  ['epic-beaver-creek-co', 'Colorado', ['Red Buffalo Express · Red Buffalo', 'McCoy Park Express · Journey', 'Bachelor Gulch Express · Cabin Fever']],
  ['ikon-cop', 'Colorado', ['Excelerator · Ptarmigan', 'Timberline Express · Windsong', 'Sierra · Revenge', 'Storm King · Bariloche', 'Rendezvous · Union Park', 'Alpine · Far East']],
  ['ikon-sb', 'Colorado', ['Pony Express · Pony Express Liftline', 'South Peak · Spike', 'Morningside · Morningside Liftline', 'Mahogany Ridge Express · Edge of the World']],
]) {
  test(id + ' opens and restores its featured return laps', async ({ page }) => {
    await openMountain(page);
    const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
    const map = page.locator('#trail-map-card');
    await page.locator('#btn-resort-picker').click();
    await chooser.getByLabel('Country or region').selectOption({ label: region });
    const results = chooser.locator('#resort-browse-results');
    await expect(results.locator('[data-open-resort]:visible')).toHaveCount(RESORT_LIST.filter(r => r.regionId === RESORT_LIST.find(r => r.id === id).regionId).length);
    await results.locator('[data-open-resort="' + id + '"]').click();
    await expect(page.locator('#plan-source')).toContainText(expected[0]);
    const statusSites = { 'ikon-cop': 'www.coppercolorado.com', 'ikon-sb': 'www.steamboat.com', 'ikon-crm': 'www.crystalmountainresort.com' };
    if (statusSites[id]) {
      const hostname = statusSites[id];
      const statusPage = await page.locator('#plan-official-status').getAttribute('href');
      expect(new URL(statusPage).hostname).toBe(hostname);
      await expect(page.locator('#plan-epic-app')).toBeHidden();
    }
    await page.locator('#btn-close-plan').click();
    await page.getByRole('button', { name: 'Trail map', exact: true }).click();
    await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
    if (id === 'ikon-crm') {
      await map.getByRole('combobox', { name: 'Map feature type' }).selectOption('lift');
      await map.getByRole('searchbox', { name: 'Find a run or lift' }).fill('Forest Queen');
      await map.locator('.network-results').getByRole('button', { name: /Forest Queen Express/ }).click();
      await expect(map.getByRole('link', { name: 'Nominal ride estimate ≈ 4m 36s' })).toHaveAttribute('href', 'https://liftblog.com/crystal-mountain-wa/');
    }
    const areas = map.getByRole('group', { name: 'Simulate a mountain area' });
    await expect(areas.getByRole('button')).toHaveCount(expected.length);
    for (const name of expected) await expect(areas.getByRole('button', { name, exact: true })).toBeVisible();
    await areas.getByRole('button', { name: expected.at(-1), exact: true }).click();
    await expect(map.locator('#trail-map-lift')).toHaveText(expected.at(-1));
    await page.reload();
    await expect(page.locator('#directory-shell')).toBeHidden();
    await expect(page.locator('#atlas-sector-name')).toHaveText(expected.at(-1));
    expect(await page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.podName)).toBe(expected.at(-1));
  });
}

test('comparison shows the requested region and keeps resort browsing one click away', async ({ page }) => {
  await openMountain(page);
  await page.getByRole('button', { name: /Change resort/ }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  await expect(chooser.locator('#picker-compare')).toBeHidden();
  await chooser.getByRole('button', { name: 'Compare conditions' }).click();
  await chooser.getByLabel('Comparison region').selectOption('eastern_sierra');
  await expect(chooser.locator('#picker-resort-list article:visible')).toHaveCount(2);
  const scores = chooser.getByRole('table', { name: 'Ride quality by resort' });
  await expect(scores.getByRole('columnheader')).toHaveText(['Resort', '08:00', '12:00', '16:00']);
  await expect(scores.getByRole('rowheader')).toHaveCount(2);
  const summaryScore = await scores.getByRole('cell').first().textContent();
  await chooser.getByLabel('Every hour').check();
  await expect(scores.getByRole('columnheader')).toHaveCount(10);
  await expect(scores.getByRole('cell').first()).toHaveText(summaryScore);
  const june = chooser.locator('[data-resort="june-ca"]');
  await expect(june).toBeVisible();
  await june.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(chooser.getByLabel('Compare resort B', { exact: true })).toHaveValue('june-ca');
  await chooser.getByRole('button', { name: 'Browse resorts' }).click();
  await expect(chooser.getByRole('searchbox')).toBeVisible();
  await expect(chooser.locator('#picker-compare')).toBeHidden();
});

test('top-level Compare supports Weather What-If, Share pick links, and click-to-open hourly cells', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (url) => { window.copiedCompareUrl = url; } },
    });
  });
  await openMountain(page);
  await page.locator('#btn-compare-resorts').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  await expect(chooser.locator('#picker-compare')).toBeVisible();
  await chooser.getByLabel('Comparison region').selectOption('lake_tahoe');
  await expect(chooser.locator('#picker-resort-list article:visible')).toHaveCount(4);
  await chooser.locator('[data-compare-pass="Ikon"]').click();
  await expect(chooser.locator('#picker-resort-list article:visible')).toHaveCount(1);
  await expect(chooser.locator('#picker-winner-title')).toContainText('Palisades Tahoe');
  await chooser.locator('[data-compare-pass=""]').click();
  await expect(chooser.locator('#picker-resort-list article:visible')).toHaveCount(4);

  await chooser.getByLabel('Comparison region').selectOption('eastern_sierra');
  await expect(chooser.locator('#picker-resort-list article:visible')).toHaveCount(2);

  // Trigger Weather What-If inside Compare and verify Share pick copies a regional compare link
  await chooser.locator('[data-compare-wx="storm"]').click();
  await expect(chooser.locator('[data-compare-wx="storm"]')).toHaveAttribute('aria-pressed', 'true');
  await chooser.locator('#btn-share-compare').click();
  const copied = await page.evaluate(() => window.copiedCompareUrl);
  expect(copied).toContain('compare=eastern_sierra');

  // Click an hourly score cell to jump directly to June Mountain at 12:00, then click 16:00 on the Selected Slope Card
  await chooser.locator('[data-jump-resort="june-ca"][data-jump-hour-cell="12"]').click();
  await expect(chooser).toBeHidden();
  await expect(page).toHaveURL(/resort=june-ca/);
  await expect(page.locator('#lbl-solar')).toHaveText('12:00');
  await expect(page.locator('#btn-sim-reset-live')).toBeVisible();
  await page.locator('#slope-card-hours [data-slope-hour="16"]').click();
  await expect(page.locator('#lbl-solar')).toHaveText('16:00');
});

async function mockHistoricalWeatherShare(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (url) => { window.copiedScenarioUrl = url; } },
    });
  });
  const time = Array.from({ length: 24 }, (_, hour) => `2026-02-14T${String(hour).padStart(2, '0')}:00`);
  await mockPublishedWeather(page, [-2, -8].map(temp => ({
    current: { time: '2026-02-14T15:00', temperature_2m: temp, snow_depth: 1 },
    hourly: { time, temperature_2m: time.map(() => temp) },
  })));
}

test('live links preserve the displayed hour', async ({ page }) => {
  await mockHistoricalWeatherShare(page);
  await openMountain(page, presetUrl.replace('bluebird_corn', 'live'));
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.conditions.dataSource)).toBe('live_api');
  await expect(page.locator('#rng-time')).toHaveValue('8');
  await page.locator('#rng-time').press('ArrowRight');
  await page.locator('#btn-resort-picker').click();
  await page.locator('#resort-options summary').click();
  await page.locator('#btn-share-scenario').click();
  await expect.poll(() => page.evaluate(() => window.copiedScenarioUrl)).toEqual(expect.any(String));
  const sharedUrl = await page.evaluate(() => window.copiedScenarioUrl);
  expect(new URL(sharedUrl).searchParams.get('hour')).toBe('8.25');

  await openMountain(page, sharedUrl);
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.conditions.dataSource)).toBe('live_api');
  await expect(page.locator('#rng-time')).toHaveValue('8.25');
  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#plan-source')).toContainText('Stale weather · 2026-02-14 15:00 local');
  const planStart = page.locator('#plan-start');
  await expect(planStart).toHaveText('From 08:15');
  await planStart.click();
  await expect(planStart).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.plan-time').first()).toHaveText('08:15–10:00');
  const conditions = page.getByRole('button', { name: 'Conditions', exact: true });
  await conditions.click();
  await expect(page.locator('#lbl-simple-source')).toHaveText('Stale weather');
  await expect(page.locator('#lbl-report-time')).toHaveText('Simulation · 08:15 local');
  await expect(page.locator('#report-weather-observed')).toHaveText('Weather forecast for 2026-02-14 15:00 resort time');
});

test('edited weather saved from the forecast cache reopens without the weather service', async ({ page }) => {
  await mockHistoricalWeatherShare(page);
  const liveUrl = presetUrl.replace('bluebird_corn', 'live');
  await openMountain(page, liveUrl);
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.conditions.dataSource)).toBe('live_api');
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith('alpine.publication.'))) {
      const item = JSON.parse(localStorage.getItem(key));
      item.fetchedAtMs -= 60 * 60 * 1000;
      localStorage.setItem(key, JSON.stringify(item));
    }
  });
  await page.unroute('**/forecasts/*/latest.json');
  await page.route('**/forecasts/*/latest.json', route => route.abort());
  await openMountain(page, liveUrl);
  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#plan-source')).toContainText('Stale weather · 2026-02-14 15:00 local');
  const conditions = page.getByRole('button', { name: 'Conditions', exact: true });
  await conditions.click();
  await expect(page.locator('#lbl-simple-source')).toHaveText('Stale weather');
  await expect(page.locator('#report-weather-observed')).toHaveText('Weather forecast for 2026-02-14 15:00 resort time');

  await page.getByRole('button', { name: 'What-if Lab' }).click();
  await page.getByText('More weather controls', { exact: true }).click();
  for (const id of ['rng-temp', 'rng-depth', 'rng-wind']) await page.locator('#' + id).press('ArrowRight');
  const editedState = () => page.evaluate(() => {
    const { overrides, currentPoint, baseDepthCm, selectedHour, weatherObservation } = window.__alpineApp.sim.conditions.snapshot;
    return { overrides, baseTempC: currentPoint.baseTempC, baseDepthCm, selectedHour, weatherObservation };
  });
  const expected = await editedState();
  await page.locator('#btn-resort-picker').click();
  await page.locator('#resort-options summary').click();
  await page.locator('#btn-share-scenario').click();
  await expect.poll(() => page.evaluate(() => window.copiedScenarioUrl)).toEqual(expect.any(String));
  const editedUrl = await page.evaluate(() => window.copiedScenarioUrl);
  expect(new URL(editedUrl).searchParams.get('wx')).not.toBe('live');

  await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('alpine.publication.')).forEach(k => localStorage.removeItem(k)));
  await openMountain(page, editedUrl);
  expect(await editedState()).toEqual(expected);
  await conditions.click();
  await expect(page.locator('#lbl-simple-source')).toHaveText('Edited weather');
  await expect(page.locator('#report-weather-observed')).toHaveText('Based on cached weather from 2026-02-14 15:00 resort time');
});

test('a failed startup keeps its resort details and failed switches keep the active mountain', async ({ page }) => {
  await page.route('**/src/sim/resorts/sectors/june-ca.ts*', (route) => route.abort());
  await page.goto('/?resort=june-ca&wx=bluebird_corn&crowd=80');
  await expect(page.locator('#directory-title')).toContainText('June');
  await expect(page.getByRole('alert')).toContainText('could not open');
  await expect(page.getByRole('link',{name:'Choose another resort'})).toBeVisible();
  await expect(page).toHaveURL(/resort=june-ca/);
  await openMountain(page,'/?resort=heavenly-tahoe&wx=bluebird_corn');

  await page.route('**/src/sim/resorts/sectors/kirkwood-tahoe.ts*', (route) => route.abort());
  await page.locator('#btn-resort-picker').click();
  await page.getByRole('button', { name: /Kirkwood Mountain.*Play in 3D/ }).click();
  await expect(page.getByRole('alert')).toContainText('Could not load Kirkwood');
  await expect(page.locator('#lbl-resort-title')).toHaveText('Heavenly');
});

test.describe('touch riding', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the touch resort picker opens a resort without focusing the search keyboard', async ({ page }) => {
    await openMountain(page);
    await page.getByRole('button', { name: /Change resort/ }).tap();
    const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
    await expect(chooser.getByRole('searchbox')).not.toBeFocused();
    await chooser.getByLabel('Country or region').selectOption('hokkaido');
    await expect(chooser.getByRole('heading', { name: 'Hokkaido' })).toBeVisible();
    await expect(chooser.getByRole('searchbox')).not.toBeFocused();
    await chooser.getByRole('button', { name: /Niseko United.*Play in 3D/ }).tap();
    await expect(page).toHaveURL(/resort=niseko-jp/);
    await expect(page.locator('#atlas-sector-name')).toHaveText('Grand Hirafu · Ace Gondola');
    expect(await page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.trails[0].name)).toBe('Super to Sennoki');
  });

  test('a compact phone keeps time controls accessible while the lab is open', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openMountain(page);
    const conditions = page.getByRole('button', { name: 'Conditions', exact: true });
    await conditions.tap();
    await page.getByRole('button', { name: 'What-if Lab' }).tap();
    const lab = page.locator('#lab-drawer');
    const forecast = page.locator('#forecast-dock');
    const labBox = await lab.boundingBox();
    const forecastBox = await forecast.boundingBox();
    expect(labBox.y + labBox.height).toBeLessThanOrEqual(forecastBox.y);
    await page.getByRole('button', { name: '12:00', exact: true }).tap();
    await expect(page.locator('#rng-time')).toHaveValue('12');
    await page.getByRole('button', { name: 'Hourly forecast', exact: true }).tap();
    await expect(lab).toBeHidden();
    await expect(page.getByRole('slider', { name: 'Forecast hour' })).toBeVisible();
    await page.setViewportSize({ width: 640, height: 360 });
    await conditions.tap();
    const landscapeLab = await lab.boundingBox();
    const landscapeForecast = await forecast.boundingBox();
    expect(landscapeLab.height).toBeGreaterThan(200);
    expect(landscapeForecast.x + landscapeForecast.width).toBeLessThanOrEqual(landscapeLab.x);
  });

  test('touch controls get their own space and the forecast returns after exiting', async ({ page }) => {
    await openMountain(page);
    const forecast = page.locator('#forecast-dock');
    await expect(forecast).toBeVisible();
    await page.locator('#btn-ride-self').tap();
    await expect(page.getByRole('button', { name: 'Carve left' })).toBeVisible();
    await expect(forecast).toBeHidden();
    await expect(page.locator('#skier-inspector')).toBeHidden();
    const results = await finishRun(page);
    await expect(page.getByRole('button', { name: 'Carve left' })).toBeHidden();
    await results.getByRole('button', { name: 'Return to overview' }).tap();
    await expect(forecast).toBeVisible();
  });
});

test('resort selection opens its day plan and previews the suggested run at its planned hour', async ({ page }) => {
  await openMountain(page);
  await page.locator('#btn-resort-picker').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  await chooser.getByRole('searchbox').fill('Heavenly');
  await chooser.getByRole('searchbox').press('Enter');
  const panel = page.locator('#day-plan');
  await expect(panel).toBeVisible();
  await expect(panel.locator('#plan-resort')).toContainText('Heavenly');
  await expect(panel.locator('#plan-source')).toContainText('Weather preset · simulated day');
  await expect(panel.locator('#plan-depth-source')).toContainText('Opening depth comes from the weather preset');
  const why = panel.getByText('Why this plan?', { exact: true });
  const reason = panel.locator('.plan-reason').first();
  await expect(reason).toBeHidden();
  await why.focus();
  await page.keyboard.press('Enter');
  await expect(reason).toBeVisible();
  await expect(panel.locator('#plan-strategy')).toContainText('For carving');
  await panel.getByLabel('Hardest run').selectOption('easy');
  await panel.getByLabel('Riding style').selectOption('family_beginner');
  await expect(panel.locator('#plan-strategy')).toContainText('For a family day');
  await expect(reason).toContainText('only run');
  await why.click();
  await expect(reason).toBeHidden();
  const leg = panel.getByRole('button', { name: /at 14:00/ });
  const name = await leg.locator('strong').textContent();
  await leg.click();
  await expect(page.locator('#day-plan')).toBeHidden();
  await expect(page.locator('#trail-map-card')).toBeVisible();
  await expect(page.locator('#rng-time')).toHaveValue('14');
  await expect(page.locator('#ride-entry-trail')).toHaveText(name);
  await page.locator('#btn-ride-self').click();
  await expect(page.locator('#ride-active-trail')).toHaveText(name);
});

test('signs in to report firsthand snow and retries an unconfirmed delivery', async ({ page }) => {
  const reports = [];
  let signedIn = false;
  await page.route('**/api/report-auth', route => {
    if (route.request().method() === 'POST') signedIn = false;
    return route.fulfill({ json: { enabled: true, authenticated: signedIn, expiresAt: signedIn ? Date.now() + 3600000 : null } });
  });
  await page.route('**/api/auth/google/start?*', route => {
    signedIn = true;
    const original = new URL(route.request().url()).searchParams.get('query');
    return route.fulfill({ status: 303, headers: { Location: '/' + original + '#trail-report' } });
  });
  await page.route('**/api/trail-reports', async (route) => {
    expect(signedIn).toBe(true);
    expect(route.request().headers().authorization).toBeUndefined();
    reports.push(route.request().postDataJSON());
    if (reports.length === 1) await route.abort();
    else await route.fulfill({ status: 201, json: { received: true } });
  });
  await openMountain(page);
  await page.locator('#btn-day-plan').click();
  const report = page.locator('#trail-report');
  await report.locator('summary').click();
  await expect(report.locator('[data-report-resort]')).toContainText('Kirkwood');
  const share = report.getByRole('button', { name: 'Send', exact:true });
  await expect(share).toBeDisabled();
  await report.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(report.locator('[data-google-message]')).toHaveText('Google account verified.');
  await page.reload();
  await page.locator('#btn-day-plan').click();
  await report.locator('summary').click();
  await expect(share).toBeVisible();
  await report.getByRole('combobox', { name: 'Trail', exact: true }).selectOption({ index: 1 });
  await report.getByLabel('Date skied').fill('2025-01-01');
  await report.getByRole('combobox', { name: 'Hour at resort' }).selectOption('11');
  await report.getByRole('radio', { name:'Firm or chalky' }).check();
  await report.getByRole('button', { name: 'Send', exact:true }).click();
  await expect(report.getByRole('status')).toContainText('retry');
  await expect(report.getByRole('radio', { name:'Firm or chalky' })).toBeChecked();
  await report.getByRole('button', { name: 'Send', exact:true }).click();
  await expect(report.getByRole('status')).toContainText('Report received');
  expect(reports[1]).toEqual(reports[0]);
  expect(reports[1]).toMatchObject({ resortId: 'kirkwood-tahoe', date: '2025-01-01', hour: 11, surface: 'firm' });
  await report.getByRole('button', { name: 'Sign out' }).click();
  await expect(share).toBeDisabled();
  await expect(report.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
});

test('the whole-resort map colors just the surveyed joined descent and lists its component runs', async ({ page }) => {
  await openMountain(page, '/?resort=ikon-svmr&wx=bluebird_corn&hour=10');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
  const course = map.locator('path[data-course]');
  await expect(course).toHaveCount(1);
  await expect(course).toHaveAttribute('data-rating', /^(good|warn|low)$/);
  const network = await (await page.request.get('/resort-networks/ikon-svmr.json')).json();
  const area = network.areas.find(row => row.name === network.defaultArea);
  expect(await course.getAttribute('data-course')).toBe(area.descent.id);
  for (const section of area.descent.sections) await expect(map.locator('path[data-feature="' + section.runId + '"]')).not.toHaveAttribute('data-rating', /.+/);
  const filter = map.getByRole('combobox', { name: 'Map feature type' });
  await filter.selectOption('lift');
  await expect(course).toBeHidden();
  await map.getByRole('searchbox', { name: 'Find a run or lift' }).fill('Chair 1');
  await map.locator('.network-results').getByRole('button', { name: /^Chair 1 Lift$/ }).click();
  await expect(map.locator('[data-descent-sections]')).toHaveText('Return route · Upper Wine Rock → The Chute → Big Bowl → Mambo Alley → Thunder Mountain');
  await filter.selectOption('all');
  await expect(course).toBeVisible();
});

test('the map colors the runs by current conditions and names the rating on keyboard selection', async ({ page }) => {
  await openMountain(page, '/?resort=heavenly-tahoe&wx=bluebird_corn&hour=8&crowd=80');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await page.getByRole('button', { name: 'Simulation area', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await expect(map.locator('#trail-rating-time')).toContainText('08:00');
  const runs = map.locator('[data-map-trail]');
  const count = await runs.count();
  expect(count).toBeGreaterThan(1);
  await expect(map.locator('[data-count="good"]')).not.toHaveText('0');
  await page.getByRole('button', { name: 'Conditions', exact: true }).click();
  await page.getByRole('button', { name: 'What-if Lab' }).click();
  await page.getByLabel('Weather preset').selectOption('flat_light_wind');
  await page.getByRole('button', { name: '12:00', exact: true }).click();
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await page.getByRole('button', { name: 'Simulation area', exact: true }).click();
  await expect(map.locator('#trail-rating-time')).toContainText('12:00');
  await expect(map.locator('[data-count="low"]')).toHaveText(String(count));
  await expect(map.locator('[data-map-trail][data-tier="low"]')).toHaveCount(count);
  // Wind holds affect ride suitability while the snow layer retains its modeled surface.
  await expect(runs.first().locator('.map-trail-stroke')).toHaveCSS('stroke', 'rgb(148, 184, 219)');
  await expect(runs.first().locator('.map-surface-mark')).toHaveCSS('stroke', 'rgb(36, 48, 64)');
  await runs.first().focus();
  await page.keyboard.press('Enter');
  await expect(map.locator('#trail-active-rating')).toHaveText('Poor · Wind Hold');
  await expect(runs.first()).toHaveAttribute('aria-label', /Poor.*Wind Hold/);
  const runsDisclosure = map.locator('#trail-runs-disclosure');
  if (!await runsDisclosure.evaluate(el => el.open)) await runsDisclosure.locator('summary').click();
  await expect(map.locator('.trail-chip-rating').first()).toHaveText('Poor');
});

async function mockFreshHeavenlyPlan(page) {
  const now = new Date('2026-02-14T17:10:00Z');
  await page.clock.setFixedTime(now);
  const time = ['2026-02-13', '2026-02-14'].flatMap(day => Array.from({ length: 24 },
    (_, hour) => day + 'T' + String(hour).padStart(2, '0') + ':00'));
  const hourly = { time, temperature_2m: time.map(() => -4), rain: time.map(() => 0),
    snowfall: time.map(() => 0), snow_depth: time.map(() => 1), wind_speed_10m: time.map(() => 12) };
  const block = { current: { time: '2026-02-14T09:00' }, hourly };
  await mockPublishedWeather(page, [block, block], +now);
  const score = { good: 5, assessed: 4, misses: 1, closed: 1, operationsChecked: 4, surfaceChecked: 3, firmOrWet: 0 };
  const bucket = { reported: 3, surfaceMatches: 2, baselineMatches: 1, model: score, baseline: score };
  const groups = { all: bucket, storm: bucket, freezeThaw: bucket };
  await page.route('**/api/forecast-pilot', route => route.fulfill({ json: {
    resortId: 'heavenly-tahoe', editions: { morning: groups, evening: groups }, snapshots: {},
    operations: { date: '2026-02-14', hour: 9, observedAt: now.toISOString(),
      hours: { open: 10, close: 12 }, trails: {} },
  } }));
}

test('a fresh Heavenly forecast recommends an hour within published lift hours', async ({ page }) => {
  await mockFreshHeavenlyPlan(page);
  await openMountain(page, '/?resort=heavenly-tahoe&wx=live&hour=9.75&crowd=80');
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await expect(page.locator('#forecast-provenance')).toContainText('Weather forecast · 2026-02-14 09:00 local');
  const best = page.locator('#btn-jump-best-hour');
  await expect(best).toBeVisible();
  const picked = Number(await best.getAttribute('value'));
  expect([10, 11]).toContain(picked);
  await best.click();
  await expect(page.locator('#rng-time')).toHaveValue(String(picked));
});

test('Heavenly day plans honor published lift hours and show verified pilot picks', async ({ page }) => {
  await mockFreshHeavenlyPlan(page);
  await openMountain(page, '/?resort=heavenly-tahoe&wx=live&hour=8&crowd=80');
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#plan-legs li').first()).toContainText('published lift hours');
  const official = 'https://www.skiheavenly.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx';
  await expect(page.locator('#plan-official-status')).toHaveAttribute('href', official);
  await expect(page.getByRole('link', { name: 'My Epic', exact: true })).toHaveAttribute('href', 'https://www.epicpass.com/app.aspx');
  const accuracy = page.locator('#forecast-pilot summary');
  await expect(accuracy).toBeVisible();
  await accuracy.press('Enter');
  const evidence = page.locator('#pilot-evidence');
  await expect(evidence).toBeVisible();
  await expect(evidence).toContainText('model 1/4 (25%)');
  await page.locator('#btn-close-plan').click();
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await map.getByRole('searchbox', { name: 'Find a run or lift' }).fill('Canyon Express');
  await map.getByRole('button', { name: /Canyon Express/ }).press('Enter');
  await expect(map.locator('[data-operator-status]')).toHaveText('Resort status unverified');
  await expect(map.getByRole('link', { name: 'Check the resort’s lift and trail status' })).toHaveAttribute('href', official);
});

test('Epic and Ikon filters open the mapped resort and retain its point weather', async ({ page }) => {
  await page.route('**/forecasts/weather/epic-telluride-co.json', route => route.fulfill({ json: {
    id: 'epic-telluride-co', time: '2026-02-14T09:00', fetchedAtMs: 1, tempC: -5, elevationM: 3200,
    days: [{ date: '2026-02-14', lowC: -8, highC: 0, snowfallCm: 2 }],
  } }));
  await openMountain(page);
  await page.locator('#btn-resort-picker').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  const pass = chooser.getByRole('combobox', { name: 'Season pass' });
  await pass.selectOption('Ikon');
  await chooser.getByRole('searchbox').fill('Telluride');
  await expect(chooser.locator('#resort-search-empty')).toBeVisible();
  await pass.selectOption('Epic');
  await chooser.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL(/resort=epic-telluride-co/);
  await expect(page.locator('#plan-resort')).toHaveText('Telluride');
  await page.locator('#plan-point-forecast').click();
  await expect(chooser.locator('#picker-weather')).toContainText('Last available forecast');
  await expect(chooser.locator('#picker-weather')).toContainText('2 cm snow');
  await expect(chooser.locator('#btn-pin-home')).toBeHidden();
  await chooser.getByRole('button', { name: 'Back to resorts' }).click();
  await expect(chooser.locator('#picker-browse')).toBeVisible();
  await expect(page).toHaveURL(/resort=epic-telluride-co/);
});

test('opens the new Japan resorts from the Ikon picker and can share a named area', async ({ page }) => {
  await openMountain(page);
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  const map = page.locator('#trail-map-card');
  const areas = map.getByRole('group', { name: 'Simulate a mountain area' });
  for (const [name, region, id, defaultArea] of [
    ['Furano Ski Resort', 'Hokkaido', 'furano-jp', 'Furano Zone'],
    ['Zao Onsen Ski Resort', 'Tohoku', 'zao-onsen-jp', 'Uwanodai'],
  ]) {
    await page.locator('#btn-resort-picker').click();
    await chooser.getByRole('combobox', { name: 'Season pass' }).selectOption('Ikon');
    await chooser.getByLabel('Country or region').selectOption({ label: region });
    await chooser.getByRole('button', { name: new RegExp(name + '.*Play in 3D') }).click();
    await expect(page).toHaveURL(new RegExp('resort=' + id));
    await expect(page.locator('#plan-resort')).toHaveText(name);
    await page.locator('#btn-close-plan').click();
    await page.getByRole('button', { name: 'Trail map', exact: true }).click();
    await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
    await expect(areas.getByRole('button', { name: defaultArea, exact: true })).toBeVisible();
    await areas.getByRole('button', { name: defaultArea, exact: true }).click();
    await expect(map.locator('#trail-map-lift')).toHaveText(defaultArea);
    await page.locator('#btn-day-plan').click();
    await expect(page.locator('#plan-resort')).toHaveText(name);
    await page.locator('#btn-close-plan').click();
  }
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
  await areas.getByRole('button', { name: 'Juhyo Summit', exact: true }).click();
  await expect(map.locator('#trail-map-lift')).toHaveText('Juhyo Summit');
  await expect(page).toHaveURL(/[?&]area=/);
  await page.reload();
  await expect(page.locator('#directory-shell')).toBeHidden();
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await map.getByRole('button', { name: 'Simulation area', exact: true }).click();
  await expect(map.locator('#trail-map-lift')).toHaveText('Juhyo Summit');
});

test('the regional picker opens Cypress and shows its available planning links', async ({ page }) => {
  await openMountain(page);
  await page.locator('#btn-resort-picker').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  await chooser.getByLabel('Country or region').selectOption('bc_coast');
  await chooser.getByRole('button', { name: /Cypress Mountain.*Play in 3D/ }).click();
  await expect(page).toHaveURL(/resort=cypress-bc/);
  await expect(page.locator('#plan-resort')).toHaveText('Cypress Mountain');
  await expect(page.getByRole('link', { name: 'My Epic', exact: true })).toHaveCount(0);
  await expect(page.locator('#plan-official-status')).toHaveAttribute('href', 'https://www.cypressmountain.com/downhill-conditions');
  await page.locator('#btn-close-plan').click();
  await expect(page.locator('#atlas-sector-name')).toHaveText('Lions Express · Collins');
});

test('Cypress downloads its whole-resort atlas', async ({ page }) => {
  await openMountain(page, '/?resort=cypress-bc&wx=bluebird_corn&hour=8&crowd=80');
  const map = page.locator('#trail-map-card');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
  await expect(map.locator('.network-summary')).toContainText('7 lift lines');
  await expect(map.locator('#resort-network-map svg [data-feature]').first()).toBeVisible();
});

test('the whole-resort map distinguishes a reported lift hold from unverified status', async ({ page }) => {
  const now = new Date('2026-02-14T17:10:00Z');
  await page.clock.setFixedTime(now);
  const resort = RESORT_LIST.find(row => row.id === 'cypress-bc');
  const time = Array.from({ length: 24 }, (_, hour) => `2026-02-14T${String(hour).padStart(2, '0')}:00`);
  const block = { current: { time: '2026-02-14T09:00' }, hourly: { time, temperature_2m: time.map(() => -4) } };
  const feed = parseOpenMeteoResortPayload(resort, [block, block]);
  await page.route('**/forecasts/cypress-bc/latest.json', route => route.fulfill({ json: {
    ...feed, fetchedAtMs: +now, publication: { revision: 'test', trails: [], hourly: [] },
    operations: { resortId: resort.id, date: '2026-02-14', hour: 9, observedAt: now.toISOString(),
      trails: {}, atlas: { lifts: { ravenridgequad: 'hold' }, trails: {} } },
  } }));
  await openMountain(page, '/?resort=cypress-bc&wx=live&hour=9&crowd=80');
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await expect(map.getByRole('button', { name: 'Whole resort', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const search = map.getByRole('searchbox', { name: 'Find a run or lift' });
  await search.fill('Raven Ridge');
  await map.locator('.network-results').getByRole('button', { name: /Raven Ridge Quad/ }).press('Enter');
  const status = map.locator('[data-operator-status]');
  await expect(status).toHaveText('Resort reports a hold · 09:10 local');
  await search.fill('Sky Quad');
  await map.locator('.network-results').getByRole('button', { name: /Sky Quad/ }).press('Enter');
  await expect(status).toHaveText('Resort status unverified');
  await expect(map.locator('[data-operator-link]')).toHaveCount(0);
});

test('Japan resorts link official status pages in Day plan and Trail map while keeping unmatched items unverified', async ({ page }) => {
  const expectedLinks = [
    ['niseko-jp', 'https://www.niseko.ne.jp/en/niseko-lift-status/', 'Ace Gondola'],
    ['rusutsu-jp', 'https://rusutsu.com/en/lift-and-trail-status/', 'Isola Gondola'],
    ['furano-jp', 'https://furapuri.com/ski/', 'Furano Ropeway'],
    ['zao-onsen-jp', 'https://zaomountainresort.com/ropeway-lift-information/', 'Sunrise Pair'],
  ];
  const now = new Date('2026-12-06T01:30:00Z'); // 10:30 JST
  await page.clock.setFixedTime(now);
  const rusutsu = RESORT_LIST.find(row => row.id === 'rusutsu-jp');
  const time = Array.from({ length: 24 }, (_, hour) => `2026-12-06T${String(hour).padStart(2, '0')}:00`);
  const block = { current: { time: '2026-12-06T10:00' }, hourly: { time, temperature_2m: time.map(() => -5) } };
  const rusutsuFeed = parseOpenMeteoResortPayload(rusutsu, [block, block]);
  await page.route('**/forecasts/rusutsu-jp/latest.json', route => route.fulfill({ json: {
    ...rusutsuFeed, fetchedAtMs: +now, publication: { revision: 'jp-test', trails: [], hourly: [] },
    operations: { resortId: 'rusutsu-jp', date: '2026-12-06', hour: 10, observedAt: '2026-12-06T01:20:00.000Z',
      lift: 'open', trails: {}, atlas: { lifts: { isolagondola: 'open' }, trails: {} } },
  } }));

  for (const [id, statusUrl, sampleLift] of expectedLinks) {
    const query = id === 'rusutsu-jp' ? `/?resort=${id}&wx=live&hour=10&crowd=40` : `/?resort=${id}&wx=bluebird_corn&hour=10&crowd=40`;
    await openMountain(page, query);
    await page.keyboard.press('r');
    await expect(page.locator('#alpine-canvas')).toBeHidden();
    await page.getByRole('button', { name: 'Day plan', exact: true }).click();
    await expect(page.locator('#plan-official-status')).toHaveAttribute('href', statusUrl);
    await expect(page.locator('#plan-epic-app')).toBeHidden();
    await page.locator('#btn-close-plan').click();

    await page.getByRole('button', { name: 'Trail map', exact: true }).click();
    const map = page.locator('#trail-map-card');
    await expect(map.getByRole('button', { name: 'Whole resort', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const search = map.getByRole('searchbox', { name: 'Find a run or lift' });
    await search.fill(sampleLift);
    await map.locator('.network-results').getByRole('button', { name: new RegExp(sampleLift) }).first().press('Enter');
    await expect(map.locator('[data-operator-link]')).toHaveAttribute('href', statusUrl);
    if (id === 'rusutsu-jp') {
      await expect(map.locator('[data-operator-status]')).toHaveText('Resort reports open · 10:20 local');
      await search.fill('Yotei gondola');
      await map.locator('.network-results').getByRole('button', { name: /Yotei gondola/i }).first().press('Enter');
      await expect(map.locator('[data-operator-status]')).toHaveText('Resort status unverified');
    } else {
      await expect(map.locator('[data-operator-status]')).toHaveText('Resort status unverified');
    }
  }
});

test('Day plan honors fractional and extended verified lift hours and excludes confirmed closures', async ({ page }) => {
  const now = new Date('2026-12-06T00:30:00Z'); // 09:30 JST
  await page.clock.setFixedTime(now);
  const time = ['2026-12-05', '2026-12-06'].flatMap(d => Array.from({ length: 24 }, (_, hour) => `${d}T${String(hour).padStart(2, '0')}:00`));
  const block = {
    current: { time: '2026-12-06T09:00' },
    hourly: {
      time, temperature_2m: time.map(() => -5), rain: time.map(() => 0),
      snowfall: time.map(() => 1.5), snow_depth: time.map(() => 1.2), wind_speed_10m: time.map(() => 10),
    },
  };

  const rusutsu = RESORT_LIST.find(row => row.id === 'rusutsu-jp');
  const rusutsuFeed = parseOpenMeteoResortPayload(rusutsu, [block, block]);
  await page.route('**/forecasts/rusutsu-jp/latest.json', route => route.fulfill({ json: {
    ...rusutsuFeed, fetchedAtMs: +now, publication: { revision: 'jp-hours', trails: [], hourly: [] },
    operations: {
      resortId: 'rusutsu-jp', sectorId: 'rusutsu-jp:rusutsu-jp-default',
      date: '2026-12-06', hour: 9, observedAt: '2026-12-06T00:20:00.000Z',
      lift: 'open', hours: { open: 9.25, close: 15.5 },
      trails: { 'lap-reviewed-rusutsu-jp-e6f058a05db0368ba3d7e376ee96b67da0d96a48': 'closed' },
      atlas: { lifts: { isolagondola: 'open' }, trails: { isolagrand: 'closed' } },
    },
  } }));
  await openMountain(page, '/?resort=rusutsu-jp&wx=live&hour=9.5&crowd=40');
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await page.getByRole('button', { name: 'Day plan', exact: true }).click();
  await expect(page.locator('#plan-source')).toContainText('Primary lift reported open · Verified lift hours 09:15–15:30');
  await expect(page.locator('#plan-source')).not.toContainText('Lift status unverified');
  const legs = page.locator('#plan-legs li');
  // 08:00–09:15 is closed before verified lift opening; Isola Grand is confirmed closed at 09:20
  // and stays excluded across 09:15–15:30 while lift-connected Isola Grand Bypass carries laps.
  await expect(legs.first()).toContainText('08:00–09:15');
  await expect(legs.first()).toContainText('published lift hours');
  await expect(legs.nth(1)).toContainText('09:15–10:00');
  await expect(legs.nth(1)).toContainText('Isola Grand Bypass');
  await expect(legs.nth(2)).toContainText('10:00–12:00');
  await expect(legs.nth(4)).toContainText('14:00–15:30');
  await expect(legs.last()).toContainText('15:30–16:00');
  await expect(legs.last()).toContainText('published lift hours');
  const plannedTrails = await page.locator('#plan-legs button.plan-preview strong').allTextContents();
  expect(plannedTrails.length).toBeGreaterThanOrEqual(4);
  expect(plannedTrails.every(name => name.trim() !== 'Isola Grand')).toBe(true);

  const niseko = RESORT_LIST.find(row => row.id === 'niseko-jp');
  const nisekoFeed = parseOpenMeteoResortPayload(niseko, [block, block]);
  await page.route('**/forecasts/niseko-jp/latest.json', route => route.fulfill({ json: {
    ...nisekoFeed, fetchedAtMs: +now, publication: { revision: 'jp-night', trails: [], hourly: [] },
    operations: {
      resortId: 'niseko-jp', sectorId: 'niseko-jp:niseko-jp-default',
      date: '2026-12-06', hour: 9, observedAt: '2026-12-06T00:25:00.000Z',
      lift: 'open', hours: { open: 8.5, close: 20 }, trails: {},
      atlas: { lifts: { acegondola: 'open' }, trails: {} },
    },
  } }));
  await openMountain(page, '/?resort=niseko-jp&wx=live&hour=16&crowd=40');
  await page.keyboard.press('r');
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await page.getByRole('button', { name: 'Day plan', exact: true }).click();
  await expect(page.locator('#plan-source')).toContainText('Verified lift hours 08:30–20:00 (snow model covers 08:00–16:00)');
  await expect(page.locator('#plan-legs li').first()).toContainText('08:00–08:30');
  await expect(page.locator('#plan-legs li').nth(1)).toContainText('08:30–10:00');
  await page.locator('#plan-start').click();
  await expect(page.locator('#plan-legs li').first()).toContainText('Verified primary lift hours run until 20:00.');
});

for (const { id } of RESORT_LIST) {
  test(`${id} opens from its shared resort URL`, async ({ page }) => {
    await openMountain(page, `/?resort=${id}&wx=bluebird_corn&hour=9&crowd=80`);
    await expect(page).toHaveURL(new RegExp(`[?&]resort=${id}(&|$)`));
    expect(await page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.resortId)).toBe(id);
  });
}

test('Keystone atlas opens its three return laps and identifies mapped chair times', async ({ page }) => {
  await openMountain(page, '/?resort=epic-keystone-co&wx=bluebird_corn&hour=9&crowd=80');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  const atlas = map.getByRole('button', { name: 'Whole resort', exact: true });
  await atlas.click();
  await map.getByRole('searchbox', { name: 'Find a run or lift' }).fill('Ranger');
  await map.getByRole('button', { name: /^Ranger(?:$| )/ }).first().click();
  await expect(map.locator('.network-detail')).toContainText('Mapped ride estimate ≈ 2m 36s');
  const areas = map.getByRole('group', { name: 'Simulate a mountain area' });
  await expect(areas.getByRole('button')).toHaveCount(3);
  for (const name of ['Dercum Mountain · Scout', 'A51 · Main Street', 'Mountain House · Learning Area']) {
    await atlas.click();
    await areas.getByRole('button', { name, exact: true }).click();
    await expect(map.locator('#trail-map-lift')).toHaveText(name);
  }
  await expect(page).toHaveURL(/[?&]area=/);
  await page.reload();
  await expect(page.locator('#directory-shell')).toBeHidden();
  expect(await page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.podName)).toBe('Mountain House · Learning Area');
});

test('Niseko atlas opens all four mountain areas', async ({ page }) => {
  await openMountain(page, '/?resort=niseko-jp&wx=bluebird_corn&hour=9&crowd=80&view=mountain');
  await expect(page.locator('#atlas-sector-name')).toHaveText('Grand Hirafu · Ace Gondola');
  await expect(page.locator('#resort-area-outline')).toHaveText('Outlined area is the current simulation');
  await expect(page.locator('#resort-area-outline')).toHaveClass(/is-outlined/);
  expect(await page.evaluate(() => window.__alpineApp.landscape.context.visible)).toBe(true);
  const opening = () => page.evaluate(() => {
    const spec = window.__alpineApp.sim.sectorTerrain.spec;
    return [spec.podId, spec.lift.name, spec.trails[0].id];
  });
  const defaultRide = await opening();
  await openMountain(page, '/?resort=niseko-jp&area=765b344e3012e369938b038fe5cbaec0ad27e82b&hour=9');
  expect(await opening()).toEqual(defaultRide);
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  const areas = map.getByRole('group', { name: 'Simulate a mountain area' });
  for (const name of ['Grand Hirafu', 'Hanazono', 'Niseko Village', 'Annupuri']) {
    await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
    await areas.getByRole('button', { name, exact: true }).click();
    await expect(map.locator('#trail-map-lift')).toHaveText(name);
    await expect(map.getByRole('button', { name: 'Simulation area', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const selected = await opening();
    await expect(page).toHaveURL(/[?&]area=/);
    await page.reload();
    await expect(page.locator('#atlas-sector-name')).toHaveText(name);
    expect(await opening()).toEqual(selected);
    if (!await map.isVisible()) await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  }
});

test('the atlas opens a verified transfer and reloads it at the selected hour', async ({ page }) => {
  await openMountain(page, '/?resort=zao-onsen-jp&wx=bluebird_corn&hour=12&crowd=80');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#trail-map-card');
  await map.getByRole('button', { name: 'Whole resort', exact: true }).click();
  const choices = map.getByRole('group', { name: 'Simulate a lift transfer' });
  await expect(choices).toContainText('The full Chuo–Juhyo route has unmapped links');
  await choices.getByText('Missing connector details').click();
  await expect(choices.getByText('Chuo to Paradise Pair', { exact: true })).toBeVisible();
  await expect(choices.getByText('Utopia to Juhyo Kogen station', { exact: true })).toBeVisible();
  const route = 'Chuo Ropeway to Chuo No. 1 Pair';
  await choices.getByRole('button', { name: route }).click();
  await expect(map.locator('#trail-map-lift')).toHaveText(route);
  await expect(page).toHaveURL(/area=transfer-chuo/);
  await expect(page.locator('#rng-time')).toHaveValue('12');
  await page.reload();
  await expect(page.locator('#directory-shell')).toBeHidden();
  expect(await page.evaluate(() => {
    const { sim } = window.__alpineApp;
    return { id: sim.sectorTerrain.spec.podId, departing: sim.agents.every(a => a.state === 'queued' && a.assignedLiftIdx === 0) };
  })).toEqual({ id: 'network-transfer-chuo', departing: true });
});

test('an unresolved Zao itinerary link falls back to the default lift area', async ({ page }) => {
  await openMountain(page, '/?resort=zao-onsen-jp&area=transfer-chuo-juhyo&wx=bluebird_corn&hour=12&crowd=80');
  await expect(page.locator('#resort-load-error')).toContainText('The full Chuo–Juhyo route has unmapped links');
  await expect(page).not.toHaveURL(/[?&]area=/);
  expect(await page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.podId)).toBe('zao-onsen-jp-default');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const choices = page.getByRole('group', { name: 'Simulate a lift transfer' });
  await expect(choices.getByRole('button')).toHaveCount(2);
  await expect(choices.getByRole('button', { name: /Chuo–Juhyo/ })).toHaveCount(0);
});
test('fast graphics reuses the published forecast until a user changes the simulation', async ({ page }) => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { gunzipSync } = await import('node:zlib');
  const { publishResort } = await import('../../server/publish-forecasts.mjs');
  const root = await mkdtemp(join(tmpdir(), 'alpine-browser-'));
  try {
    const resort = RESORT_LIST.find(r => r.id === 'heavenly-tahoe');
    const fixture = JSON.parse(gunzipSync(await readFile('tests/fixtures/heavenlyConditionsValidation.json.gz')));
    const record = await publishResort(root, resort, parseOpenMeteoResortPayload(resort, fixture.days[0].archivePair));
    await page.route('**/forecasts/*/latest.json', route =>
      route.request().url().includes('/heavenly-tahoe/') ? route.fulfill({ json: record }) : route.fulfill({ status: 503 }));
    await openMountain(page, '/?resort=heavenly-tahoe&wx=live');
    await expect(page.getByRole('link', { name: 'Forecast record' })).toHaveAttribute('href',
      `/forecasts/heavenly-tahoe/${record.publication.revision}.json`);
    expect(await page.evaluate(() => window.__alpineApp.sim.targetSkierCount)).toBe(160);
    await page.reload();
    await expect(page.getByRole('link', { name: 'Forecast record' })).toBeVisible();
    const edited = await page.evaluate(() => {
      const { sim } = window.__alpineApp;
      sim.setSkierCount(160);
      return sim.conditions.snapshot.publicationRevision;
    });
    expect(edited).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('scrubbing the resort clock moves riders and map dots together and restores them on rewind', async ({ page }) => {
  await openMountain(page);
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  await page.getByRole('button', { name: 'Simulation area', exact: true }).click();
  // Compare within one browser event so idle animation cannot account for movement.
  const views = await page.locator('#rng-time').evaluate(slider => {
    const sim = window.__alpineApp.sim;
    return [9, 12, 9].map(hour => {
      slider.value = String(hour);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        time: document.querySelector('#lbl-solar').textContent,
        dots: [...document.querySelectorAll('.map-rider-dot[visibility="visible"]')]
          .map(dot => [dot.getAttribute('cx'), dot.getAttribute('cy')]),
        riders: sim.agents.map(a => [a.equipment, a.x, a.z]),
        chair: sim.lift.chairs[0].s,
      };
    });
  });
  const [morning, noon, rewound] = views;
  expect(morning.time).toBe('09:00');
  expect(noon.time).toBe('12:00');
  expect(morning.dots.length).toBeGreaterThan(1);
  expect(noon.dots).not.toEqual(morning.dots);
  expect(noon.chair).not.toEqual(morning.chair);
  for (const type of ['ski', 'snowboard']) {
    expect(noon.riders.filter(r => r[0] === type)).not.toEqual(morning.riders.filter(r => r[0] === type));
  }
  expect(rewound).toEqual(morning);
  await page.getByRole('combobox', { name: 'Simulation speed' }).selectOption('4');
  const readSimTime = () => page.evaluate(() => window.__alpineApp.sim.simTime);
  const timeBeforePlay = await readSimTime();
  const play = page.locator('#btn-play-day');
  await play.click();
  await expect.poll(readSimTime, { timeout: 20_000 }).toBeGreaterThan(timeBeforePlay);
  await play.click();
  expect(await page.evaluate(() => window.__alpineApp.sim.conditions.selectedHour)).toBeGreaterThan(9);
  await play.click();
  await page.locator('#rng-time').press('End');
  await expect(page.locator('#lbl-solar')).toHaveText('16:00');
  await expect(page.locator('#btn-play-day')).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Report-only view' }).click();
  await page.locator('#btn-play-day').click();
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.conditions.selectedHour))
    .toBeGreaterThan(8);
  await expect(page.locator('#alpine-canvas')).toBeHidden();
  await page.locator('#btn-play-day').click();
  const paused = await page.evaluate(() => window.__alpineApp.sim.conditions.selectedHour);
  expect(paused).toBeLessThan(16);
  await expect(page.locator('#btn-play-day')).toHaveAttribute('aria-pressed', 'false');
});

test('the overview visibly moves real riders during a slider drag and day playback', async ({ page }) => {
  await openMountain(page, '/?resort=heavenly-tahoe&wx=bluebird_corn&hour=8&crowd=100');
  const play = page.getByRole('button', { name: 'Play simulation', exact: true });
  const hourly = page.getByRole('button', { name: 'Hourly forecast', exact: true });
  const clock = page.locator('#lbl-solar');
  const slider = page.getByRole('slider', { name: 'Resort time of day' });
  await hourly.click();
  await expect(page.getByText('Select an hour to view it on the mountain.')).toBeVisible();
  await expect(clock).toHaveText('08:00');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await hourly.click();

  // Project the positions actually uploaded to the 3D marker geometry into CSS pixels.
  const screenRiders = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { terrain, cameraRig, sim } = window.__alpineApp;
    const object = terrain.mesh.parent.getObjectByName('Overview rider positions');
    if (!object?.visible) return [];
    const geometry = object.geometry;
    const camera = cameraRig.camera;
    const rect = document.querySelector('#alpine-canvas').getBoundingClientRect();
    return Array.from({ length: geometry.drawRange.count }, (_, slot) => {
      const position = camera.position.clone().fromBufferAttribute(geometry.attributes.position, slot).project(camera);
      const agent = sim.agents[Math.floor((slot + 0.5) * sim.agents.length / geometry.drawRange.count)];
      return { slot, equipment: agent.equipment, x: rect.left + (position.x + 1) * rect.width / 2,
        y: rect.top + (1 - position.y) * rect.height / 2, visible: Math.abs(position.x) < 1 && Math.abs(position.y) < 0.8 && Math.abs(position.z) < 1 };
    });
  });
  const moved = (before, after, type, pixels) => before.some((r, i) => r.visible && after[i]?.visible
    && r.equipment === type && Math.hypot(r.x - after[i].x, r.y - after[i].y) >= pixels);
  const opening = await screenRiders();
  await slider.press('ArrowRight');
  await expect(clock).toHaveText('08:15');
  const quarterHour = await screenRiders();
  for (const type of ['ski', 'snowboard']) expect(moved(opening, quarterHour, type, 6)).toBe(true);

  await clock.evaluate(el => {
    window.dragHours = [];
    new MutationObserver(() => window.dragHours.push(el.textContent)).observe(el, { childList: true });
  });
  const bar = await slider.boundingBox();
  const y = bar.y + bar.height / 2;
  await page.mouse.move(bar.x + 8 + (bar.width - 16) / 32, y);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2, y);
  await page.mouse.up();
  await expect(clock).toHaveText('12:00');
  expect(await page.evaluate(() => window.dragHours.some(time => time > '08:15' && time < '12:00'))).toBe(true);
  const noon = await screenRiders();
  await page.getByRole('combobox', { name: 'Simulation speed' }).selectOption('4');
  await play.click();
  await expect.poll(async () => {
    const playing = await screenRiders();
    return ['ski', 'snowboard'].map(type => moved(noon, playing, type, 6));
  }, { timeout: 35_000 }).toEqual([true, true]);
  await page.getByRole('button', { name: 'Pause simulation' }).click();
  expect(await page.evaluate(() => window.__alpineApp.sim.conditions.selectedHour)).toBeGreaterThan(12);
});


test('the speed control advances rider time and resort time together', async ({ page }) => {
  await openMountain(page);
  const speed = page.getByRole('combobox', { name: 'Simulation speed' });
  await expect(speed).toHaveValue('1');
  await speed.selectOption('4');
  const { travel, hours } = await page.evaluate(async () => {
    const sim = window.__alpineApp.sim;
    const before = sim.simTime;
    const start = sim.conditions.selectedHour;
    const play = document.querySelector('#btn-play-day');
    play.click();
    for (let frame = 0; frame < 10; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
    play.click();
    return { travel: sim.simTime - before, hours: sim.conditions.selectedHour - start };
  });
  expect(travel).toBeGreaterThan(0);
  expect(hours * 3600).toBeCloseTo(travel, 7);
  await page.locator('#alpine-canvas').focus();
  await page.keyboard.press('[');
  await expect(speed).toHaveValue('2');

  const player = await page.evaluate(async () => {
    const { sim } = window.__alpineApp;
    const startTime = sim.simTime;
    const startHour = sim.conditions.selectedHour;
    document.querySelector('#btn-ride-self').click();
    for (let frame = 0; frame < 10; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
    const riding = sim.isPlayerRiding();
    document.querySelector('#btn-play-day').click();
    return { riding, elapsed: sim.simTime - startTime, resortSeconds: (sim.conditions.selectedHour - startHour) * 3600 };
  });
  expect(player.riding).toBe(true);
  expect(player.elapsed).toBeGreaterThan(0);
  expect(player.resortSeconds).toBeCloseTo(player.elapsed, 7);
});

test('Pause holds every rider, chair and displayed rider marker until playback resumes', async ({ page }) => {
  await openMountain(page, '/?resort=heavenly-tahoe&wx=bluebird_corn&hour=8&crowd=100');
  const play = page.getByRole('button', { name: 'Play simulation', exact: true });
  const pause = page.getByRole('button', { name: 'Pause simulation', exact: true });
  const sample = () => page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    const { sim, terrain } = window.__alpineApp;
    const scene = terrain.mesh.parent;
    const markers = scene.getObjectByName('Overview rider positions').geometry;
    return {
      time: sim.simTime,
      hour: sim.conditions.selectedHour,
      riders: sim.agents.map(a => [a.state, a.x, a.y, a.z, a.yaw]),
      chairs: sim.getAllLifts().flatMap(lift => lift.chairs.map(chair => chair.s)),
      wheel: scene.getObjectByName('LiftBullwheel')?.rotation.y,
      markers: Array.from(markers.attributes.position.array.slice(0, 3 * markers.drawRange.count)),
    };
  });
  const opening = await sample();
  expect(opening.markers.length).toBeGreaterThan(0);
  expect(await sample()).toEqual(opening);
  await page.getByRole('combobox', { name: 'Simulation speed' }).selectOption('4');
  await play.click();
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.simTime), { timeout: 20_000 }).toBeGreaterThan(opening.time);
  await pause.click();
  const stopped = await sample();
  expect(stopped.hour).toBeGreaterThan(opening.hour);
  expect(stopped.riders).not.toEqual(opening.riders);
  expect(stopped.chairs).not.toEqual(opening.chairs);
  expect(stopped.markers).not.toEqual(opening.markers);
  await page.getByRole('combobox', { name: 'Simulation speed' }).selectOption('2');
  expect(await sample()).toEqual(stopped);
  await play.click();
  expect((await sample()).time).toBeGreaterThan(stopped.time);
  await page.getByRole('slider', { name: 'Resort time of day' }).press('End');
  await expect(play).toBeVisible();
  const scrubbed = await sample();
  expect(scrubbed.hour).toBe(16);
  expect(await sample()).toEqual(scrubbed);
});

test('explores the full mountain, simulates a mapped run and reopens a shared area', async ({ page }) => {
  await openMountain(page, '/?resort=heavenly-tahoe&wx=bluebird_corn&hour=12&crowd=80');
  await page.getByRole('button', { name: 'Trail map', exact: true }).click();
  const map = page.locator('#resort-network-map');
  await expect(map.locator('.network-summary')).toContainText('27 lift lines');
  await expect(map.locator('.network-traces path[data-feature]')).toHaveCount(170);
  const search = map.getByRole('searchbox');
  await search.fill('Mott Canyon');
  await map.getByRole('button', { name: 'Mott Canyon Resort list', exact: true }).click();
  await expect(map.locator('.network-detail')).toContainText('no matched map line');
  await expect(map.getByText('Simulate this area')).toHaveCount(0);
  await map.getByRole('button', { name: 'Mott Canyon Trail Run', exact: true }).click();
  await map.getByRole('button', { name: 'Locate', exact: true }).click();
  await map.getByRole('button', { name: 'Simulate this area', exact: true }).click();
  await expect(page.locator('#atlas-sector-name')).toHaveText('Mott Canyon Trail');
  await expect(page.locator('#trail-map-body')).toBeVisible();
  await expect(page.locator('#lbl-solar')).toHaveText('12:00');
  await expect(page).toHaveURL(/[?&]area=[a-f0-9]{40}/);
  await page.reload();
  await expect(page.locator('#atlas-sector-name')).toHaveText('Mott Canyon Trail');
  await page.getByRole('button', { name: 'Day plan', exact: true }).click();
  await page.getByRole('button', { name: 'Open planning area' }).click();
  await expect(page.locator('#atlas-sector-name')).toHaveText('Canyon & Ridge Sector');
  await expect(page.locator('#plan-lift')).toContainText('Canyon');
  await expect(page).not.toHaveURL(/[?&]area=/);
});

test('shows a single modeled base depth when the sector has no upper-run sample', async ({page}) => {
  await openMountain(page, '/?resort=ikon-sol&wx=bluebird_corn&hour=8');
  await expect(page.locator('#cond-snow-label')).toHaveText('Base snowpack');
  await expect(page.locator('#cond-snow-main')).toHaveText(/^\d+\s*(?:cm|in|")$/);
  await openMountain(page, '/?resort=ikon-bri&wx=bluebird_corn&hour=8');
  await expect(page.locator('#cond-snow-label')).toHaveText('Base / upper-run snowpack');
  await expect(page.locator('#cond-snow-main')).toContainText(' / ');
});

test('opens a pass group from a link and starts its actual member simulation', async ({page}) => {
  await page.goto('/?resort=epic-hakuba-valley');
  await expect(page.locator('#directory-title')).toHaveText('Hakuba Valley');
  await expect(page.locator('.resort-entry')).toHaveCount(10);
  await page.locator('[data-resort="epic-hakuba-goryu-20"]').click();
  await expect(page).toHaveURL(/resort=epic-hakuba-goryu-20/);
  await page.locator('#btn-day-plan').click();
  await expect(page.locator('#plan-source')).toContainText('Rider-tested lift return');
  expect(await page.evaluate(()=>window.__alpineApp.sim.sectorTerrain.spec.resortId)).toBe('epic-hakuba-goryu-20');
});

test('opens the named Niseko sub-area from its pass ID and identifies the Swiss map gap', async ({page}) => {
  await openMountain(page,'/?resort=ikon-nis-han&wx=cold_powder&crowd=80');
  await expect(page).toHaveURL(/resort=niseko-jp/);
  await expect(page.locator('#atlas-sector-name')).toHaveText('Hanazono');
  await page.goto('/?resort=ikon-stmz-s-chanf');
  await expect(page.locator('#directory-title')).toHaveText('S-chanf');
  await expect(page.locator('#directory-body')).toContainText('Bügls');
  await expect(page.locator('.resort-entry')).toHaveCount(0);
});

test('finds Korean ski resorts by country, province, season pass and Hangul', async ({ page }) => {
  await openMountain(page);
  await page.locator('#btn-resort-picker').click();
  const chooser = page.getByRole('dialog', { name: 'Choose a resort' });
  const region = chooser.getByLabel('Country or region');
  const pass = chooser.getByLabel('Season pass');
  const mapped = chooser.locator('[data-directory-kind="mapped"]:visible');
  await region.selectOption('South Korea');
  await expect(mapped).toHaveCount(13);
  await pass.selectOption('Ikon');
  await expect(mapped).toHaveCount(1);
  await expect(mapped).toContainText('Mona Yongpyong');
  await pass.selectOption('Epic');
  await expect(mapped).toHaveCount(0);
  await pass.selectOption('');
  await region.selectOption('Gyeonggi');
  await expect(mapped).toHaveCount(2);
  await chooser.getByRole('searchbox').fill('곤지암');
  await expect(mapped).toHaveCount(1);
  await expect(mapped).toContainText('Konjiam Resort');
  await mapped.click();
  await expect(page).toHaveURL(/resort=kr-konjiam/);
  await expect.poll(() => page.evaluate(() => window.__alpineApp.sim.sectorTerrain.spec.resortId)).toBe('kr-konjiam');
});

test('opens the surveyed Korean routes from their English or Korean course name', async ({page}) => {
  await openMountain(page, '/?resort=kr-phoenix-pyeongchang');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  const map = page.locator('#resort-network-map');
  const search = map.getByRole('searchbox');
  await search.fill('키위');
  await map.getByRole('button', {name:'Kiwi Resort list', exact:true}).click();
  await expect(map.locator('.network-detail')).toContainText('no matched map line');
  await search.fill('디지');
  await map.getByRole('button', {name:'Dizzy Run', exact:true}).click();
  await expect(map.locator('.network-detail')).toContainText('Resort course · Expert · 0.87 km');
  await map.getByRole('button', {name:'Simulate this area'}).click();
  await expect(page.locator('#atlas-sector-name')).toContainText('Dizzy');

  await openMountain(page, '/?resort=ikon-mnyp');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  await search.fill('골드환타스틱');
  await map.getByRole('button', {name:'Gold Fantastic Run', exact:true}).click();
  await expect(map.locator('.network-detail')).toContainText('The mapped sections total 1.86 km');
  await map.getByRole('button', {name:'Gold lift · Gold Fantastic', exact:true}).click();
  await expect(page.locator('#atlas-sector-name')).toContainText('Gold');
  await expect(page).toHaveURL(/area=1a4ba5cc/);
});

test('opens the reviewed Panda lift loop and distinguishes a resort with no tested loop', async ({page}) => {
  await openMountain(page, '/?resort=kr-elysian-gangchon');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  const map = page.locator('#resort-network-map');
  await expect(map.locator('.network-message')).toContainText('1 lift loop tested');
  await map.getByRole('button', {name:'A1 lift · Panda', exact:true}).click();
  await expect(page.locator('#atlas-sector-name')).toContainText('Panda');
  await expect(page).toHaveURL(/area=e01e98da/);
  await page.reload();
  await expect(page.locator('#atlas-sector-name')).toContainText('Panda');

  await openMountain(page, '/?resort=kr-welli-hilli-park');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  await expect(map.locator('.network-message')).toContainText('A return to the lift still needs verification.');
});

test('opens the mapped Forest Course transfer and a Korean operator-only slope', async ({page}) => {
  await openMountain(page, '/?resort=ikon-shig-hsy');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  const map = page.locator('#trail-map-card');
  await map.getByRole('button', {name:'Whole resort', exact:true}).click();
  const transfers = map.getByRole('group', {name:'Simulate a lift transfer'});
  const route = 'Higashitateyama Forest Course to Bunadaira';
  await expect(transfers.getByRole('link', {name:'Official itinerary'})).toHaveAttribute('href', /ski-infomation/);
  await transfers.getByRole('button', {name:route}).click();
  await expect(map.locator('#trail-map-lift')).toHaveText(route);
  await expect(page).toHaveURL(/area=transfer-higashitateyama-forest-to-bunadaira/);
  await page.reload();
  await expect(page.locator('#atlas-sector-name')).toHaveText(route);

  await openMountain(page, '/?resort=kr-welli-hilli-park');
  await page.getByRole('button', {name:'Trail map', exact:true}).click();
  const atlas = page.locator('#resort-network-map');
  await atlas.getByRole('searchbox').fill('알파 A2');
  await atlas.getByRole('button', {name:'Alpha A2 Resort list'}).click();
  await expect(atlas.locator('.network-detail')).toContainText('Resort course · Beginner · 0.60 km');
  await expect(atlas.locator('.network-detail')).toContainText('no matched map line');
});

function isUncachedForecastPath(pathname) {
  return pathname.startsWith('/forecasts/') || pathname === '/api/forecast-pilot';
}

function collectUnexpectedPageErrors(page) {
  const errors = [];
  let forecast503Seen = false;
  page.on('response', res => {
    try {
      if (res.status() === 503 && isUncachedForecastPath(new URL(res.url()).pathname)) forecast503Seen = true;
    } catch { /* ignore non-URL responses */ }
  });
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const loc = msg.location()?.url ?? '';
    const text = msg.text();
    // With ALPINE_SCHEDULE=0 (CI), uncached /forecasts/* and /api/forecast-pilot legitimately return HTTP 503.
    const fromForecast = loc.includes('/forecasts/') || loc.includes('/api/forecast-pilot');
    if (text.includes('503') && (fromForecast || forecast503Seen)) return;
    errors.push(text);
  });
  return errors;
}

test('auto-selects a signature slope on resort load and populates the slope card across resorts', async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  for (const resortId of ['kirkwood-tahoe', 'heavenly-tahoe']) {
    await openMountain(page, `/?resort=${resortId}&wx=bluebird_corn&hour=8&crowd=80`);
    const info = await page.evaluate(() => {
      const { sim } = window.__alpineApp;
      const starterIdx = sim.getStarterTrailIndex();
      const summaries = sim.sectorTerrain.trailSummaries;
      return { starterIdx, count: summaries.length, starter: summaries[starterIdx] };
    });
    expect(info.starterIdx).toBeGreaterThanOrEqual(0);
    expect(info.count).toBeGreaterThan(1);

    const card = page.locator('#selected-slope-card');
    await expect(card).toBeVisible();
    await expect(page.locator('#slope-card-name')).toHaveText(info.starter.name);
    await expect(page.locator('#slope-card-len')).not.toHaveText('–');
    await expect(page.locator('#slope-card-vert')).not.toHaveText('–');
    await expect(page.locator('#slope-card-pitch')).toHaveText(`${info.starter.avgSlopeDeg}° avg · ${info.starter.maxSlopeDeg}° max`);
    await expect(page.locator('#slope-card-traffic')).toHaveText(/^\d+ skiers?$/);
    await expect(page.locator('#atlas-slope-select')).toHaveValue(String(info.starterIdx));
    await expect(page.locator('#slope-card-select')).toHaveValue(String(info.starterIdx));
    await expect(page.locator('#atlas-slope-counter')).toHaveText(`${info.starterIdx + 1} of ${info.count}`);
    await expect(page.locator('#slope-card-counter')).toHaveText(`${info.starterIdx + 1} of ${info.count} ▾`);
  }
  expect(errors).toEqual([]);
});

test('1-click slope switchers stay synchronized across rail, slope card, grooming, and overview', async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMountain(page, '/?resort=kirkwood-tahoe&wx=bluebird_corn&hour=8&crowd=80');

  const { starterIdx, names } = await page.evaluate(() => {
    const { sim } = window.__alpineApp;
    return {
      starterIdx: sim.getStarterTrailIndex(),
      names: sim.sectorTerrain.trailSummaries.map(t => t.name),
    };
  });
  const count = names.length;
  expect(count).toBeGreaterThan(2);

  const nextIdx = (starterIdx + 1) % count;
  await page.locator('#btn-slope-card-next').click();
  await expect(page.locator('#slope-card-name')).toHaveText(names[nextIdx]);
  await expect(page.locator('#atlas-slope-select')).toHaveValue(String(nextIdx));
  await expect(page.locator('#slope-card-select')).toHaveValue(String(nextIdx));
  await expect(page.locator('#atlas-slope-counter')).toHaveText(`${nextIdx + 1} of ${count}`);
  await expect(page.locator('#slope-card-counter')).toHaveText(`${nextIdx + 1} of ${count} ▾`);

  // Rail prev wraps cleanly back to the starter trail.
  await page.locator('#btn-rail-slope-prev').click();
  await expect(page.locator('#slope-card-name')).toHaveText(names[starterIdx]);
  await expect(page.locator('#atlas-slope-select')).toHaveValue(String(starterIdx));

  // Direct dropdown jump on the slope card updates both controls.
  const jumpIdx = (starterIdx + 2) % count;
  await page.locator('#slope-card-select').selectOption(String(jumpIdx));
  await expect(page.locator('#slope-card-name')).toHaveText(names[jumpIdx]);
  await expect(page.locator('#atlas-slope-select')).toHaveValue(String(jumpIdx));

  // Toggling grooming from the slope card updates pressed state and subtitle.
  const groomBtn = page.locator('#btn-slope-card-groom');
  const initialPressed = await groomBtn.getAttribute('aria-pressed');
  await groomBtn.click();
  const toggledPressed = initialPressed === 'true' ? 'false' : 'true';
  await expect(groomBtn).toHaveAttribute('aria-pressed', toggledPressed);
  await expect(page.locator('#slope-card-sub')).toContainText(toggledPressed === 'true' ? 'Groomed' : 'Natural');

  // Switching rail dropdown to overview hides the card; clicking rail next re-opens trail 0.
  await page.locator('#atlas-slope-select').selectOption('-1');
  await expect(page.locator('#selected-slope-card')).toBeHidden();
  await expect(page.locator('#atlas-slope-counter')).toHaveText(`${count} slopes`);

  await page.locator('#btn-rail-slope-next').click();
  await expect(page.locator('#selected-slope-card')).toBeVisible();
  await expect(page.locator('#slope-card-name')).toHaveText(names[0]);
  await expect(page.locator('#atlas-slope-select')).toHaveValue('0');

  // Closing the slope card returns to overview without errors.
  await page.locator('#btn-close-slope-card').click();
  await expect(page.locator('#selected-slope-card')).toBeHidden();
  await expect(page.locator('#atlas-slope-select')).toHaveValue('-1');
  expect(errors).toEqual([]);
});

test('Model accuracy shows live self-calibration status and links straight into Report snow', async ({ page, request }) => {
  const healthRes = await request.get('/api/health');
  expect(healthRes.status()).toBe(200);
  const healthJson = await healthRes.json();
  expect(healthJson).toHaveProperty('activeCalibration.version');
  expect(healthJson).toHaveProperty('fleet.totalResorts');

  const statusRes = await request.get('/api/model-status');
  expect(statusRes.status()).toBe(200);
  const statusJson = await statusRes.json();
  expect(statusJson.activeCalibration.version).toBeGreaterThanOrEqual(1);
  expect(statusJson.learning).toHaveProperty('fit.requiredHours');

  await page.goto('/?resort=heavenly-tahoe');
  await page.locator('#btn-forecast-verification').click();
  await expect(page.locator('#scale-guide-popover')).toBeVisible();
  await expect(page.locator('#guide-live-model-status')).toBeVisible();
  await expect(page.locator('#guide-live-model-status')).toContainText(/Model v\d+|Auto-calibrated v\d+|Auto-tuning · v\d+/);
  await page.locator('#btn-guide-report-snow').click();
  await expect(page.locator('#scale-guide-popover')).toBeHidden();
  await expect(page.locator('#day-plan')).toBeVisible();
  await expect(page.locator('#day-plan-title')).toHaveText('Report snow');

  await page.goto('/status');
  await expect(page.locator('#overall-text')).not.toHaveText('Checking…');
  await expect(page.locator('#kpi-fleet')).toContainText(/\d+\/\d+ fresh/);
});

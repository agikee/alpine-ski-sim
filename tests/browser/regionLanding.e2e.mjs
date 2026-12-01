import { expect, test } from '@playwright/test';
import { resolve, extname, sep } from 'node:path';
import { readFile } from 'node:fs/promises';

const stage = process.env.ALPINE_BROWSER_STAGE;
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.woff2':'font/woff2','.svg':'image/svg+xml','.webp':'image/webp'};
test.beforeEach(async ({page}) => {
  if (!stage) return;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const root = resolve(stage);
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (url.origin !== 'http://localhost:5189' || !file.startsWith(root+sep)) return route.abort();
    const body = await readFile(file).catch(()=>null);
    return route.fulfill({status:body ? 200 : 404,contentType:types[extname(file)] ?? 'application/octet-stream',body:body ?? ''});
  });
});

test('region first on a cold or return visit without WebGL or forecast access', async ({page}) => {
  const requests = [];
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  await page.route('**/forecasts/**', route=>route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('alpineski_user_prefs_v1',JSON.stringify({homeResortId:'kr-high1'}));
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      return type.startsWith('webgl') ? null : get.call(this,type,...args);
    };
  });
  await page.goto('/');
  await expect(page.getByRole('link',{name:/Return to High1/})).toBeVisible();
  await page.getByRole('searchbox').fill('하이원');
  await expect(page.getByRole('link',{name:/High1 Resort.+Ski in 3D/})).toBeVisible();
  await page.getByRole('searchbox').fill('');
  const country = page.getByRole('button',{name:/South Korea/});
  await country.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.resort-entry')).toHaveCount(13);
  expect(requests.filter(p=>/resort-networks|\.glb|\/forecasts\/|worker|three-vendor|\/three\.js|\/src\/(main|sim\/|render\/|ui\/AlpineHud)|\/assets\/main-/.test(p))).toEqual([]);
  await page.goBack();
  await expect(country).toBeVisible();
  await page.getByRole('link',{name:/Return to High1/}).click();
  await expect(page.getByRole('alert')).toContainText('3D mountain could not open');
  await expect(page.locator('#directory-title')).toHaveText('High1 Resort');
  await page.getByRole('link',{name:'Choose another resort'}).click();
  await expect(country).toBeVisible();
});

test.describe('touch navigation', () => {
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  test('can abandon a delayed mountain and choose another on a phone', async ({page}) => {
    let unblock;
    const hold = new Promise(r=>{unblock=r;});
    await page.route(stage ? '**/assets/kr-high1-*.js*' : '**/src/sim/resorts/mapped-sectors/kr-high1.ts*',async route=>{await hold; await route.abort().catch(()=>{});});
    await page.goto('/');
    await page.getByRole('button',{name:/South Korea/}).tap();
    await page.locator('[data-resort="kr-high1"]').tap();
    const back = page.getByRole('link',{name:'Choose another resort'});
    await expect(back).toBeVisible();
    await back.tap();
    await page.getByRole('searchbox').fill('곤지암');
    await page.locator('[data-resort="kr-konjiam"]').tap();
    await page.waitForURL('**/*resort=kr-konjiam*');
    unblock();
    await expect.poll(()=>page.evaluate(()=>window.__alpineApp?.sim.sectorTerrain?.spec.resortId)).toBe('kr-konjiam');
  });
});

test('direct resort link opens its own sector', async ({page}) => {
  await page.goto('/?resort=kr-high1&wx=cold_powder&hour=10');
  await expect.poll(()=>page.evaluate(()=>window.__alpineApp?.sim.sectorTerrain?.spec.resortId)).toBe('kr-high1');
});

test('the terrain guide shows the official practice area and fetches weather only where available', async ({page})=>{
  const paths = [];
  page.on('request', r=>paths.push(new URL(r.url()).pathname));
  await page.route('**/forecasts/weather/*.json', route=>route.fulfill({json:{
    id:'ikon-stmz-s-chanf', tempC:-5, elevationM:1700, sourceTimeMs:Date.now(), fetchedAtMs:Date.now(),
    time:'2026-02-24T11:00', days:[{date:'2026-02-24',lowC:-9,highC:-2,snowfallCm:2}],
  }}));
  await page.goto('/?resort=ikon-stmz-s-chanf');
  await expect(page.locator('#directory-title')).toHaveText('S-chanf');
  await expect(page.getByRole('img',{name:/terrain seen from the north/})).toBeVisible();
  await page.getByLabel('View from').selectOption('2');
  await expect(page.getByRole('img',{name:/terrain seen from the south/})).toBeVisible();
  await expect(page.getByRole('link',{name:'Operator slope guide'})).toBeVisible();
  if (stage) expect(paths.some(p=>p.includes('/forecasts/weather/'))).toBe(false);
  else await expect(page.getByRole('status')).toContainText('-5°C');
  await page.getByRole('link',{name:'Choose another resort'}).click();
  await expect(page.getByRole('button',{name:/South Korea/})).toBeVisible();
  expect(paths.filter(p=>/three-vendor|\/src\/main|\/assets\/main-/.test(p))).toEqual([]);
});

test('group destinations, named area aliases, and additional mountain packages open from direct links', async ({page}) => {
  await page.goto('/?resort=ikon-stmz');
  await expect(page.getByRole('heading',{name:'Choose a ski area'})).toBeVisible();
  await expect(page.getByRole('link',{name:/S-chanf.*Explore terrain/})).toBeVisible();
  await page.goto('/?resort=ikon-nis-ann&wx=bluebird_corn&hour=9');
  await expect.poll(()=>page.evaluate(()=>window.__alpineApp?.sim.sectorTerrain?.spec.podName)).toContain('Annupuri');
  await page.goto('/?resort=ikon-spk&wx=cold_powder&hour=10');
  await expect.poll(()=>page.evaluate(()=>window.__alpineApp?.sim.sectorTerrain?.spec.resortId)).toBe('ikon-spk');
});

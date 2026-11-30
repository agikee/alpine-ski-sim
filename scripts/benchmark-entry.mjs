// Exercise a frozen production build on localhost without a second preview server.
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';

const [buildDir, output, mode, count = '10'] = process.argv.slice(2);
if (!buildDir || !output || !['before', 'after'].includes(mode)) throw Error('Supply build directory, output JSON, before|after and optional sample count.');
const root = resolve(buildDir);
const origin = 'http://localhost:5189';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png' };
const assets = new Map();
async function asset(path) {
  if (!assets.has(path)) {
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(root + sep)) throw Error('Invalid asset path');
    const body = await readFile(file).catch(() => null);
    const type = extname(file);
    assets.set(path, { body, type, bytes: body ? (['.js','.html','.css','.json','.svg'].includes(type) ? gzipSync(body).length : body.length) : 0 });
  }
  return assets.get(path);
}
const browser = await chromium.launch({channel: 'chromium'});
const report = { mode, browser: browser.version(), indexHash: createHash('sha256').update((await asset('/')).body).digest('hex'),
  network: '150 ms response latency, shared 200000 gzip bytes/s, no network forecast dependency', cpuSlowdown: 4, visits: [] };
const clock = p => p.evaluate(() => performance.timeOrigin + performance.now());
try {
  for (let sample = 0; sample < Number(count); sample++) {
    for (const mobile of [false, true]) {
      const context = await browser.newContext({viewport: mobile ? {width:390,height:844} : {width:1280,height:800}, deviceScaleFactor:1, isMobile:mobile, hasTouch:mobile, serviceWorkers:'block'});
      try {
        const traffic = [];
        let wireFree = 0;
        await context.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          const start = performance.now();
          const file = await asset(url.pathname);
          await delay(150);
          wireFree = Math.max(performance.now(), wireFree) + 1000 * file.bytes / 200000;
          await delay(Math.max(0, wireFree - performance.now()));
          traffic.push({path:url.pathname, bytes:file.bytes, start, end:performance.now()});
          await route.fulfill({status:file.body ? 200 : 404, contentType:mime[file.type] ?? 'application/octet-stream', body:file.body ?? ''}).catch(() => {});
        });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', {rate:4});
        await page.addInitScript(() => localStorage.setItem('alpineski_user_prefs_v1', JSON.stringify({performanceMode:'fast'})));
        await page.goto(origin, {waitUntil:'commit'});
        let destination;
        if (mode === 'before') {
          await page.locator('#btn-resort-picker').click({timeout:90000});
          destination = page.locator('[data-open-resort="kirkwood-tahoe"]:visible');
        } else {
          await page.getByRole('button',{name:/United States/}).click({timeout:90000});
          destination = page.locator('a[data-resort="kirkwood-tahoe"]');
        }
        await destination.waitFor({state:'visible'});
        const ready = await page.evaluate(() => performance.now());
        const bytes = traffic.reduce((n,r) => n+r.bytes,0);
        const chosen = await clock(page);
        const selectedAt = performance.now();
        await destination.click();
        await page.waitForFunction(() => window.__alpineApp?.sim.sectorTerrain?.spec.resortId === 'kirkwood-tahoe' &&
          !document.querySelector('#boot-splash:not(.is-hidden)'), null, {timeout:90000});
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const visit = {sample, profile:mobile?'mobile':'desktop', choiceMs:Math.round(ready), coldBytes:bytes, mountainMs:Math.round((await clock(page))-chosen)};
        if (mode === 'after') {
          const drewMountain = await page.evaluate(() => {
            const canvas = document.querySelector('#alpine-canvas');
            return document.querySelector('#directory-shell')?.hidden && canvas?.clientWidth > 0 &&
              canvas.clientHeight > 0 && getComputedStyle(canvas).visibility === 'visible' &&
              window.__alpineApp.renderer.info.render.triangles > 0;
          });
          if (!drewMountain) throw new Error('The selected mountain has not drawn a visible frame.');
        }
        if (sample === 0) visit.requests = traffic.filter(r => r.end >= selectedAt).map(r => ({
          path:r.path, bytes:r.bytes, startMs:Math.round(r.start-selectedAt), endMs:Math.round(r.end-selectedAt),
        }));
        report.visits.push(visit);
        await writeFile(output, JSON.stringify(report,null,2)+'\n');
      } finally { await context.close(); }
    }
  }
} finally { await browser.close(); }

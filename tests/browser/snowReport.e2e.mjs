import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { feedbackMiddleware } from '../../server/feedback-api.mjs';
import { openFeedbackStore } from '../../server/feedback-store.mjs';
import { readFeedbackSnapshot } from '../../server/feedback-snapshot.mjs';
import { evaluateFeedback, readFeedbackBatch } from '../../server/feedback-maintenance.mjs';

test.use({ timezoneId: 'America/Los_Angeles' });

async function openReportView(page, hash = '') {
  await page.goto('/?resort=kr-high1&wx=bluebird_corn&hour=15' + hash);
  await expect(page.locator('#directory-shell')).toBeHidden();
  // Report interactions use the HUD. Stop drawing the 3D scene on the software renderer.
  const canvas = page.locator('#alpine-canvas');
  await canvas.press('r');
  await expect(canvas).toBeHidden();
}

test('restores a Niseko report saved before the opening ride was remapped', async ({page}) => {
  await page.addInitScript(() => sessionStorage.setItem('alpine.snow-report.niseko-jp', JSON.stringify({
    trail: 'niseko-jp-tr-2', date: '2026-02-24', hour: '9', surface: 'firm',
  })));
  await page.goto('/?resort=niseko-jp&hour=9');
  await page.getByRole('button', { name: 'Day plan', exact: true }).click();
  const trail = page.locator('#trail-report select[name=trail]');
  await expect(trail).toHaveValue('niseko-jp-tr-2');
  await expect(trail.locator('option:checked')).toHaveText('Super (previous map)');
  await expect(trail.locator('option[value="lap-niseko-ace-super-sennoki"]')).toHaveText('Super to Sennoki');
});

test('three taps send the selected trail and its actual local hour through an isolated report backend', async ({page}) => {
  const db = openFeedbackStore(':memory:');
  const observedTime = new Date('2026-02-24T02:35:00Z');
  let verified = true;
  const identity = {
    identity: async () => verified ? {status:200,subject:'fixture-skier'} : {status:401,code:'sign_in_required',error:'Sign in again.'},
    handle(_req,res) {
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({enabled:true,authenticated:verified,expiresAt:+observedTime+3600000}));
    },
  };
  const api = feedbackMiddleware(()=>db,identity);
  const server = createServer((req,res)=>void api(req,res,()=>{res.writeHead(404);res.end();}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let dropReceipt = true;
  try {
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      const response = await fetch(origin + path,{method:req.method(),headers:{'content-type':'application/json'},body:req.postData()});
      if (path === '/api/trail-reports' && response.status === 201 && dropReceipt) {dropReceipt = false; return route.abort();}
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    await page.clock.setFixedTime(observedTime); // 11:35 in Korea, previous date in California.
    await openReportView(page);
    await page.getByRole('button', { name: 'Trail map', exact: true }).click();
    await page.getByRole('button',{name:'Simulation area',exact:true}).click();
    const runs = page.locator('#trail-runs-disclosure');
    if (!await runs.evaluate(e => e.open)) await runs.locator('summary').click();
    await runs.locator('[data-trail-idx]').first().click();
    const expectedTrail = await page.evaluate(()=>window.__alpineApp.sim.sectorTerrain.trailSummaries[0].id);
    const report = page.locator('#trail-report');
    await page.locator('#btn-report-trail').click();
    await expect(report.locator('[data-context]')).toContainText('2026-02-24 · 11:00');
    await report.getByRole('radio',{name:'Firm or chalky'}).check();
    const send = report.getByRole('button',{name:'Send',exact:true});
    await send.click();
    await expect(report.getByRole('status')).toContainText('retry');
    verified = false;
    await send.click();
    await expect(report.getByRole('button',{name:'Sign in with Google'})).toBeVisible();
    await expect(report.getByRole('radio',{name:'Firm or chalky'})).toBeChecked();
    verified = true;
    await openReportView(page, '#trail-report');
    await expect(report.getByRole('radio',{name:'Firm or chalky'})).toBeChecked();
    await send.click();
    await expect(report.getByRole('status')).toContainText('Report received');
    const snapshot = await readFeedbackSnapshot(db);
    expect(snapshot.reports).toHaveLength(1);
    expect(snapshot.reports[0].slice(1)).toEqual(['kr-high1',expectedTrail,'2026-02-24',11,'firm']);
    await evaluateFeedback(db,{persist:true,throughSkiDate:'2026-02-24',now:new Date('2026-02-26T16:00:00Z')});
    expect(await readFeedbackBatch(db,'2026-02-24')).toMatchObject({received:1,unmatched:1,batch:{newReports:1}});
    await report.getByRole('radio',{name:'Wet or slushy'}).check();
    await send.click();
    await expect(report.getByRole('status')).toContainText('different surface');
    expect((await readFeedbackSnapshot(db)).reports).toHaveLength(1);
  } finally { server.closeAllConnections(); await new Promise(done=>server.close(done)); db.close(); }
});

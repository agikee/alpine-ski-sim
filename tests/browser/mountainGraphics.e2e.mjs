import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const captureDir = process.env.ALPINE_CAPTURE_DIR;
for (const [device, width, height] of [['desktop', 1280, 800], ['phone', 390, 844]]) {
  test(`surface patterns, dates and lighting on ${device}`, async ({page, context}) => {
    await page.setViewportSize({width, height});
    const cdp = await context.newCDPSession(page);
    for (const [scene, weather, hour, vision] of [
      ['morning', 'bluebird_corn', 8, 'none'],
      ['afternoon', 'bluebird_corn', 15, 'none'],
      ['flat-light', 'flat_light_wind', 11, 'deuteranopia'],
    ]) {
      await cdp.send('Emulation.setEmulatedVisionDeficiency', {type:vision});
      await page.goto(`/?resort=kirkwood-tahoe&wx=${weather}&hour=${hour}`);
      await page.waitForFunction(()=>window.__alpineApp);
      await expect(page.locator('#playback-date')).toContainText('Scenario');
      await expect(page.locator('#chart-resort-date')).toContainText(String(hour).padStart(2,'0')+':00 resort time');
      await expect(page.locator('.quality-lens-legend li')).toHaveCount(6);
      const state = await page.evaluate(() => {
        const {sim,hud,cameraRig} = window.__alpineApp;
        const solar = sim.conditions.snapshot.solar.sunDir;
        return {sunX:solar.x, layer:hud.activeOverlay, cam:cameraRig.camera.position.toArray(),
          labels:[...document.querySelectorAll('.map-surface-key li')].map(e=>e.textContent),
          rated:[...document.querySelectorAll('[data-map-trail]')].map(e=>e.getAttribute('aria-label'))};
      });
      expect(state.layer).toBe('snow_quality');
      expect(state.labels).toContain('Firm / icy');
      expect(state.rated.every(label => label.includes('operating status'))).toBe(true);
      if (device === 'phone') {
        const nav = await page.locator('.mountain-nav').boundingBox();
        const legend = await page.locator('#quality-lens-legend').boundingBox();
        expect(legend.y + legend.height).toBeLessThanOrEqual(nav.y);
      }
      expect(state.rated.length).toBeGreaterThan(0);
      if (captureDir) {
        await mkdir(captureDir,{recursive:true});
        await page.screenshot({path:join(captureDir,`${device}-${scene}.png`)});
      }
      if (scene === 'morning') {
        await page.evaluate(state=>sessionStorage.setItem('morning-camera',JSON.stringify(state)),state);
      } else if (scene === 'afternoon') {
        const before = await page.evaluate(()=>JSON.parse(sessionStorage.getItem('morning-camera')));
        expect(Math.abs(before.sunX-state.sunX)).toBeGreaterThan(0.2);
        expect(state.cam).toEqual(before.cam);
      }
    }
  });
}

test('switching back to the same mountain releases sector GPU resources', async ({page}) => {
  await page.goto('/?resort=kirkwood-tahoe&wx=bluebird_corn&hour=8');
  await page.waitForFunction(()=>window.__alpineApp);
  const memory = [];
  for (let i=0; i<6; i++) {
    const id = i % 2 ? 'kirkwood-tahoe' : 'heavenly-tahoe';
    await page.evaluate(id=>window.__alpineApp.hud.cb.onResortChange(id),id);
    await page.waitForFunction(id=>window.__alpineApp.sim.sectorTerrain?.spec.resortId===id,id);
    memory.push(await page.evaluate(async()=>{
      for (let n=0;n<4;n++) await new Promise(done=>requestAnimationFrame(done));
      return {...window.__alpineApp.renderer.info.memory};
    }));
  }
  console.log('Sector switches',JSON.stringify(memory));
  expect(memory[4]).toEqual(memory[2]);
  expect(memory[5]).toEqual(memory[3]);
});

test('recovery from a hidden tab and an in-flight seek keep the rider and resort clocks together', async ({page}) => {
  await page.goto('/?resort=kirkwood-tahoe&wx=bluebird_corn&hour=9&crowd=80');
  await page.waitForFunction(()=>window.__alpineApp);
  const clock = await page.evaluate(async () => {
    const app = window.__alpineApp;
    const frame = () => new Promise(done=>requestAnimationFrame(done));
    const play = document.querySelector('#btn-play-day');
    const origin = app.sim.simTime;
    play.click();
    for (let i=0;i<10;i++) await frame();
    const moving = [app.sim.simTime - origin, (app.resortClockHour()-9)*3600];
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    const start = app.sim.simTime;
    for (let i=0;i<5;i++) await frame();
    const hiddenDelta = app.sim.simTime-start;
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    const slider = document.querySelector('#rng-time');
    slider.value='10';
    slider.dispatchEvent(new Event('input', {bubbles:true}));
    if (play.getAttribute('aria-pressed') === 'true') play.click();
    const result = [app.sim.simTime,app.sim.lift.chairs[0].s,app.sim.agents[0].x];
    for (let i=0;i<5;i++) await frame();
    return {moving,hiddenDelta,hour:app.resortClockHour(),text:document.querySelector('#lbl-solar').textContent,
      result,paused:[app.sim.simTime,app.sim.lift.chairs[0].s,app.sim.agents[0].x]};
  });
  expect(clock.moving[0]).toBeGreaterThan(0);
  expect(Math.abs(clock.moving[0]-clock.moving[1])).toBeLessThan(1/60);
  expect(clock.hiddenDelta).toBe(0);
  expect(clock.paused).toEqual(clock.result);
  expect(clock.hour).toBe(10);
  expect(clock.text).toBe('10:00');
});

for (const [id, run] of [['kr-phoenix-pyeongchang', 'Panorama'], ['ikon-mnyp', 'Rainbow Paradise']]) {
  test(`whole mountain and ride share the mapped ${run} trace`, async ({page}) => {
    const shaderErrors = [];
    page.on('console', msg => { if (msg.type() === 'error' && /shader|webglprogram/i.test(msg.text())) shaderErrors.push(msg.text()); });
    await page.goto(`/?resort=${id}&wx=bluebird_corn&hour=9&view=mountain`);
    const key = page.locator('.resort-terrain-key');
    await expect(key).toContainText('Select a run');
    await expect(page.locator('#resort-area-outline')).toBeVisible();
    const point = await page.evaluate((run) => {
      const {landscape, cameraRig} = window.__alpineApp;
      const feature = landscape.network.features.find(f => f.name.includes(run));
      const rect = document.querySelector('#alpine-canvas').getBoundingClientRect();
      for (const [x,z] of feature.paths[0].slice(1,-1)) {
        const v = landscape.mesh.position.clone().set(x, landscape.terrain.height(x,z), z);
        landscape.mesh.localToWorld(v).project(cameraRig.camera);
        if (landscape.featureAt(v, cameraRig.camera, rect.height)?.id !== feature.id) continue;
        const px = rect.left + (v.x+1)*rect.width/2, py = rect.top + (1-v.y)*rect.height/2;
        if (document.elementFromPoint(px,py)?.id === 'alpine-canvas') return {x:px,y:py};
      }
      throw Error('The mapped descent is outside the interactive camera frame');
    },run);
    await page.mouse.click(point.x,point.y);
    await expect(key).toContainText(run);
    await expect(key).toContainText('Operator lists');
    await expect(key).toContainText(id === 'ikon-mnyp' ? '5.01 km' : '2.08 km');
    await expect(key).toContainText('circle marks the finish');
    await page.getByRole('button',{name:'Ride mapped descent',exact:true}).click();
    await expect(key).toBeHidden();
    await expect(page.locator('#atlas-sector-name')).toContainText(run);
    expect(await page.evaluate(()=>window.__alpineApp.landscape.context.visible)).toBe(true);
    await expect(page.locator('#atlas-sector-size')).toContainText('unverified');
    await page.reload();
    await expect(page.locator('#atlas-sector-name')).toContainText(run);
    await expect(page.locator('#selected-slope-card')).toBeVisible();
    await expect(page.locator('#slope-card-name')).toContainText(run);
    const reloaded = await page.evaluate(() => {
      const { sim } = window.__alpineApp;
      const agents = sim.agents;
      return {
        primaryName: sim.sectorTerrain.trailSummaries[0]?.name ?? '',
        trailCount: sim.sectorTerrain.compiledTrails.length,
        liftCount: sim.sectorTerrain.podLifts.length,
        skiingPrimary: agents.filter(a => a.assignedTrailIdx === 0 && a.state === 'skiing').length,
        ridingLift: agents.filter(a => a.state === 'riding_lift').length,
        queued: agents.filter(a => a.state === 'queued').length,
        total: agents.length,
      };
    });
    expect(reloaded.primaryName).toContain(run);
    expect(reloaded.trailCount).toBeGreaterThan(1);
    expect(reloaded.liftCount).toBeGreaterThan(1);
    expect(reloaded.skiingPrimary).toBeGreaterThan(0);
    expect(reloaded.ridingLift).toBeGreaterThan(0);
    expect(reloaded.queued).toBeLessThan(reloaded.total / 4);
    expect(shaderErrors).toEqual([]);
  });
}

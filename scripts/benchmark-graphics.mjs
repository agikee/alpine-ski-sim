import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const [directory, output, mode = 'playback', display = 'laptop'] = process.argv.slice(2);
if (!directory || !output) throw Error('Supply built asset directory and JSON output');
const root = resolve(directory);
const browser = await chromium.launch({channel:'chromium'});
if (!['playback','render'].includes(mode)) throw Error('Mode must be playback or render');
const displays = { laptop:{width:1440,height:900,dpr:1.5}, retina:{width:2560,height:1440,dpr:2} };
if (!Object.hasOwn(displays, display)) throw Error('Display must be laptop or retina');
const {width,height,dpr} = displays[display];
const result = {mode,browser:browser.version(),viewport:[width,height],dpr,scenes:[]};
try {
  for (const crowd of [80,320]) {
    const context = await browser.newContext({viewport:{width,height},deviceScaleFactor:dpr});
    try {
      await context.route('**/*',async route=>{
        const u = new URL(route.request().url()), path = resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));
        if(u.origin!=='http://localhost:5189'||!path.startsWith(root+sep))return route.abort();
        const body = await readFile(path).catch(()=>null);
        const type = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.webp':'image/webp'}[extname(path)];
        return route.fulfill({status:body?200:404,contentType:type??'application/octet-stream',body:body??''});
      });
      // Measure active frame work separately from time spent waiting for vsync.
      await context.addInitScript(() => {
        const schedule = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = callback => schedule(time => {
          if (!window.measureMountainFrame) return callback(time);
          const begin = performance.now();
          window.renderedMountain = false;
          callback(time);
          if (!window.renderedMountain) return;
          window.finishMountainFrame();
          window.lastMountainWorkMs = performance.now() - begin;
        });
      });
      const p=await context.newPage();
      await p.goto('http://localhost:5189/?resort=kirkwood-tahoe&wx=bluebird_corn&hour=10&crowd='+crowd);
      await p.waitForFunction(()=>window.__alpineApp?.mountainRenderer);
      if (mode === 'playback') await p.locator('#btn-play-day').click();
      const series=await p.evaluate(async(mode)=>{
        const {renderer,terrain,mountainRenderer:mountain,postPipeline:post,sim}=window.__alpineApp;
        const rig = window.__alpineApp.cameraRig;
        const camera = rig.camera;
        const offset = camera.position.clone().sub(rig.controls.target);
        const up = camera.up.clone();
        const gl=renderer.getContext();
        const pixel=new Uint8Array(4);
        const pieces=keys=>keys.flatMap(key=>mountain[key]?.meshes??[]);
        const trees=[];
        terrain.mesh.parent.traverse(o=>{if(o.name==='Mapped forest')trees.push(o);});
        const groups={terrain:[terrain.mesh],trees,riders:pieces(['skierTorso','skierPantsBoots','skierHelmetGoggles','skierPoles','skiBlade','boarderTorso','boarderLegsBoots','snowboardDeck']).concat([mountain.overviewRiders,mountain.distantRiders,mountain.skierShadowMesh]).filter(Boolean),lifts:pieces(['chairGroup','gondolaGroup'])};
        const original=renderer.render.bind(renderer);
        let omitted=[];
        renderer.render=(scene,camera)=>{
          window.renderedMountain = true;
          const visible=omitted.map(obj=>obj.visible);
          omitted.forEach(obj=>{obj.visible=false;});
          try{return original(scene,camera);}finally{omitted.forEach((obj,i)=>{obj.visible=visible[i];});}
        };
        const frame=()=>new Promise(done=>requestAnimationFrame(done));
        const samples={};
        window.measureMountainFrame = true;
        window.finishMountainFrame = () => gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        for(const name of ['all','terrain','trees','shadows','riders','lifts','post','all-repeat']){
          omitted=groups[name]??[];
          const shadow=renderer.shadowMap.enabled;
          const passes=post.composer.passes.map(pass=>pass.enabled);
          if(name==='shadows')renderer.shadowMap.enabled=false;
          if(name==='post')post.composer.passes.slice(1).forEach(pass=>{pass.enabled=false;});
          for(let n=0;n<10;n++) await frame();
          let prev=performance.now();
          const times=[], work=[];
          for(let n=0;n<45;n++){
            if(mode === 'render') {
              camera.position.copy(offset).applyAxisAngle(up, 0.14*Math.sin(n*Math.PI/22)).add(rig.controls.target);
              rig.controls.update();
            }
            await frame();
            gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
            if (Number.isFinite(window.lastMountainWorkMs)) work.push(window.lastMountainWorkMs);
            const now=performance.now();times.push(now-prev);prev=now;
          }
          renderer.shadowMap.enabled=shadow;
          post.composer.passes.forEach((pass,i)=>{pass.enabled=passes[i];});
          times.sort((a,b)=>a-b);
          work.sort((a,b)=>a-b);
          samples[name]={workP95Ms:work[42],medianMs:times[22],p95Ms:times[42],removedObjects:omitted.length,workSamples:work.length};
        }
        renderer.render=original;
        return {samples,framebuffer:[gl.drawingBufferWidth,gl.drawingBufferHeight],geometry:renderer.info.memory.geometries,textures:renderer.info.memory.textures,riders:sim.agents.length};
      },mode);
      result.scenes.push({crowd,...series});
      await writeFile(output,JSON.stringify(result,null,2)+'\n');
    }finally{await context.close();}
  }
}finally{await browser.close();}

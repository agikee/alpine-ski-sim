import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import config from '../config/mapped-resorts.json' with { type: 'json' };
import korea from '../config/resorts/south-korea.json' with { type: 'json' };
import released from '../config/public-resorts.json' with { type: 'json' };
import returns from '../config/mapped-returns.json' with { type: 'json' };
import { validateGrid } from '../scripts/resort-import/validate-grid.mjs';
import { buildNetworkSector, areaDescent, STATION_ACCESS_LIMIT_M } from '../src/sim/resorts/networkSector.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { getResortProfile, SIMULATOR_REGISTRY, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { REGION_TIME_ZONES } from '../src/sim/trailReports.ts';
import { parseSimUrlState } from '../src/sim/urlState.ts';
import { mappedForecastReader } from '../server/mapped-forecast.mjs';
import { publicationWeather } from '../server/publication-weather.mjs';

const read = async file => JSON.parse(await readFile(file,'utf8'));
const temps = [];
afterEach(async () => { while (temps.length) await rm(temps.pop(), { recursive:true, force:true }); });
async function workspace() {
  const dir = await mkdtemp(join(tmpdir(),'alpine-mapped-'));
  temps.push(dir);
  return dir;
}

it('rebuilds every selectable default from its own mapped lift, downhill geometry and terrain grid', async () => {
  const scheduled = new Set(RESORT_LIST.map(r=>r.id));
  for (const [id, binding] of Object.entries(config.areas)) {
    const [net,grid,spec] = await Promise.all([read('public/resort-networks/'+id+'.json'),
      read('public/resort-networks/terrain/'+id+'.json'),loadBakedSectorSpec(id)]);
    const profile = getResortProfile(id);
    expect(parseSimUrlState('?resort='+id).resort).toBe(id);
    expect(scheduled.has(id)).toBe(false);
    expect(REGION_TIME_ZONES[profile.regionId]).toBe(binding.timeZone);
    expect(net.snapshot).toBe(config.snapshot);
    const {terrain} = validateGrid(grid,net);
    const area = net.areas[0], line = areaDescent(net,area);
    const lift = net.features.find(f=>f.id===area.liftId);
    expect(spec, id).toEqual(buildNetworkSector(net,terrain,lift,profile));
    expect(spec.resortId).toBe(id);
    expect(spec.realSummitElevM).toBeGreaterThan(spec.realBaseElevM);
    expect(spec.trails[0].id).toBe(line.id);
    if (returns[id]) {
      expect(area).toEqual(returns[id]);
      expect(spec.returnToLift).toBe(true);
      const [unload,board] = [lift.paths[0][0],lift.paths[0].at(-1)].sort((a,b)=>terrain.height(...b)-terrain.height(...a));
      const [top,base] = [line.paths[0][0],line.paths[0].at(-1)].sort((a,b)=>terrain.height(...b)-terrain.height(...a));
      for (const [a,b] of [[unload,top],[board,base]]) {
        expect(Math.hypot(a[0]-b[0],a[1]-b[1])).toBeLessThanOrEqual(STATION_ACCESS_LIMIT_M.horizontal);
        expect(Math.abs(terrain.height(...a)-terrain.height(...b))).toBeLessThanOrEqual(STATION_ACCESS_LIMIT_M.vertical);
      }
    } else expect(spec.returnToLift).toBeUndefined();
  }
},60_000);

it('resolves every pass member to a map, an explicit group, or an identified source gap', async () => {
  const ids = (await readFile('config/pass-resorts.tsv','utf8')).trim().split('\n').slice(1).map(line=>line.split('\t')[4]);
  const directory = await read('src/sim/resorts/generated/imported-resorts.json');
  for (const id of ids) {
    expect(directory[id]?.catalog.id,id).toBe(id);
    expect(Boolean(SIMULATOR_REGISTRY[id] || config.links[id] || config.groups[id] || config.unmapped[id]),id).toBe(true);
  }
  for (const [id,members] of Object.entries(config.groups)) for (const child of members) {
    expect(child).not.toBe(id);
    expect(directory[child]).toBeDefined();
  }
  for (const link of Object.values(config.links)) {
    const net = await read('public/resort-networks/'+link.resortId+'.json');
    expect(net.areas.find(area=>area.liftId===link.featureId)?.name).toBe(link.area);
  }
});

it('includes every Korean destination in the release with a local name, terrain and a Seoul-time weather pin', async () => {
  const directory = await read('src/sim/resorts/generated/imported-resorts.json');
  const reports = await read('config/resorts/reports/forecast-only.json');
  const ids = korea.map(({id}) => id);
  expect(new Set(ids).size).toBe(13);
  expect(Object.values(directory).filter(row => row.catalog.country === 'South Korea').map(row => row.catalog.id).sort()).toEqual([...ids].sort());
  for (const { id, catalog } of korea) {
    expect(directory[id].catalog.localName).toMatch(/[가-힣]/);
    expect(catalog.passes).toEqual(id === 'ikon-mnyp' ? ['Ikon'] : []);
    expect(config.areas[id].timeZone).toBe('Asia/Seoul');
    expect(released).toContain(id);
    expect(reports[id].weather.directory).toMatchObject({status: 'ready', timeZone: 'Asia/Seoul'});
    const network = await read('public/resort-networks/' + id + '.json');
    for (const [featureId, rating] of Object.entries(config.areas[id].operatorRunRatings ?? {})) {
      expect(network.features.find(f => f.id === featureId)).toMatchObject({
        kind: 'run', area: false, name: rating.name, grade: rating.grade, ratingSource: rating.source,
      });
      expect(network.sources).toContain(rating.source);
    }
  }
});

it('coalesces visitor requests and retains the original issue time on a failed refresh', async () => {
  const root = await workspace(), id = 'ikon-alyk';
  let clock = 1_000_000;
  const issue = vi.fn(async () => {
    await mkdir(join(root,id),{recursive:true});
    await writeFile(join(root,id,'latest.json'),JSON.stringify({resortId:id,completeForecast:true,fetchedAtMs:clock,publication:{revision:'test'}}));
  });
  const reader = mappedForecastReader(root,issue,()=>clock);
  const [a,b] = await Promise.all([reader(id),reader(id)]);
  expect(a.equals(b)).toBe(true);
  expect(issue).toHaveBeenCalledTimes(1);
  expect(await reader('unknown')).toBeUndefined();
  await reader(id);
  expect(issue).toHaveBeenCalledTimes(1);
  clock += 3_600_000;
  issue.mockRejectedValueOnce(Error('upstream unavailable'));
  expect((await reader(id)).equals(a)).toBe(true);
  expect((await reader(id)).equals(a)).toBe(true);
  expect(issue).toHaveBeenCalledTimes(2);
});

it('shares the on-demand weather allowance across restarts and honors the provider reserve', async () => {
  const root=await workspace();
  let cache=publicationWeather(root,{now:()=>1_000_000});
  for(let i=0;i<240;i++) expect(cache.reserveMappedRequest()).toBe(true);
  cache.close();
  cache=publicationWeather(root,{now:()=>1_000_000});
  expect(cache.reserveMappedRequest()).toBe(false);
  cache.close();
  cache=publicationWeather(root,{now:()=>100_000_000,request:async (_,hooks)=>{
    hooks.onResponse(new Response('',{headers:{'x-ratelimit-window':'60','x-ratelimit-limit':'600','x-ratelimit-remaining':'5','x-ratelimit-reset':'100060'}}));
    return {};
  }});
  expect(cache.reserveMappedRequest()).toBe(true);
  await cache.get('https://example.org');
  expect(cache.reserveMappedRequest()).toBe(false);
  cache.close();
});

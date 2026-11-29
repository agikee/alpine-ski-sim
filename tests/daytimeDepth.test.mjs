import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { daytimeDepthInputs, daytimeStationDepth, depthWeatherRegimes } from '../src/sim/daytimeDepth.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { bcStationHistory } from '../scripts/regional-depth-archive.mjs';
import { parseStationData, validationStation } from '../server/station-observations.mjs';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { captureDepthShadow, daytimeDepthVersion, depthShadowReport, saveOpeningDepthInputs } from '../server/station-depth-shadow.mjs';

it('sums only complete, hour-ending intervals, preserving zero depth and clamping melt at bedrock', () => {
  const slot = { hour:8, baseTempC:2, summitTempC:-2, baseSnowDepthCm:0, summitSnowDepthCm:4, snowfallCmHr:1 };
  const feed = { completeForecast:true, depthTrendAvailable:true, hourlySlots:[slot,{...slot, hour:9, summitSnowDepthCm:8},{...slot, hour:11}] };
  const hours = daytimeDepthInputs(feed, 0.25);
  expect([...hours.keys()]).toEqual([8,9]);
  expect(hours.get(9)).toEqual({snowfallCm:2, positiveDegreeHours:2, gridChangeCm:1});
  expect(daytimeStationDepth(0, hours.get(9), {snow:1, melt:0.5, grid:1})).toBe(2);
  expect(daytimeStationDepth(0, hours.get(9), {snow:0, melt:1, grid:0})).toBe(0);
  expect(daytimeDepthInputs({...feed, completeForecast:false}, 0.25).size).toBe(0);
});

it('reads the official CDEC calendar and BC station column without turning missing or misidentified readings into snow', async () => {
  const june = validationStation(RESORT_REGISTRY['june-ca']);
  const row = {stationId:june.id, durCode:'H', SENSOR_NUM:18, obsDate:'2026-2-1 9:00', value:0, units:'INCHES',dataFlag:' '};
  expect(parseStationData(june,[row,{...row,obsDate:'2026-2-30 9:00'},{...row,obsDate:'2026-2-1 24:00'}]))
    .toEqual([{at:Date.parse('2026-02-01T17:00Z'),metric:'depthCm',value:0}]);
  const station = validationStation(RESORT_REGISTRY['whistler-bc']);
  const csv = 'DATE(UTC),3A20P Callaghan Creek,3A30P Other station\n2026-01-01 16:00,0,30\n2026-01-01 17:00,,61';
  expect([...await bcStationHistory(csv.split('\n'), station, '2026-01-01', '2026-01-31')]).toEqual([['2026-01-01T16:00:00.000Z',{depthCm:0}]]);
  await expect(bcStationHistory(csv.split('\n'), validationStation(RESORT_REGISTRY['cypress-bc']), '2026-01-01', '2026-01-31')).rejects.toThrow();
});

it('captures a later qualified morning edition after an early control and compares all four methods on identical observations', async () => {
  const dir = await mkdtemp(join(tmpdir(),'daytime-depth-'));
  const journal = openJournal(dir);
  const feedback = openFeedbackStore(':memory:');
  try {
    const resort = RESORT_REGISTRY['june-ca'];
    const station = validationStation(resort);
    const {days} = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz',import.meta.url))));
    const day = days[0];
    const seven = Date.parse(day.date + 'T07:00:00-08:00');
    const feed = parseOpenMeteoResortPayload(resort, day.archivePair);
    const issue = async (at, revision) => {
      Object.assign(feed,{publication:{revision}, fetchedAtMs:at});
      await captureDepthShadow(journal,resort,feed,at,Math.min(at,seven+3600000),()=>new Date(at));
    };
    const rows = () => journal.prepare('SELECT * FROM depth_shadow WHERE version=? ORDER BY hour').all(daytimeDepthVersion);
    await issue(seven-60000,'before-gauge');
    expect(rows()).toHaveLength(0);
    saveOpeningDepthInputs(journal,resort,station,[{at:seven,metric:'depthCm',value:0}],new Date(seven+60000));
    await issue(seven+30000,'before-receipt');
    expect(rows()).toHaveLength(0);
    await issue(seven+120000,'eligible');
    await issue(seven+180000,'later');
    expect(rows().map(r => r.hour)).toEqual([9,10,11,12,13,14,15,16]);
    expect(new Set(rows().map(r => r.revision))).toEqual(new Set(['eligible']));
    const at = seven+2*3600000;
    feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)')
      .run(resort.id,station.id,day.date,9,'depthCm',new Date(at).toISOString(),1);
    const report = await depthShadowReport(journal,feedback,new Date(at),{experiment:daytimeDepthVersion});
    expect(report.resorts.find(r=>r.resort===resort.id).withOpeningInput).toMatchObject({matched:1,days:1,persistence:1});
    expect(report.resorts.find(r=>r.resort==='zao-onsen-jp')).toMatchObject({depthStation:false,matched:0});
    const paired = report.resorts.find(r => r.resort === resort.id);
    expect(paired.paired).toMatchObject({hours:1, dates:1, persistence:1, candidate:paired.candidate, current:paired.current});
    expect(Object.values(paired.byRegime).reduce((total,r) => total+r.hours,0)).toBe(1);
    expect(paired.pairedByDate).toEqual([{date:day.date,...paired.paired}]);
    const check = async () => (await depthShadowReport(journal,feedback,new Date(at+3600000),{experiment:daytimeDepthVersion}))
      .resorts.find(r => r.resort === resort.id);
    feedback.prepare('UPDATE station_observations SET observedAt=?').run(new Date(at+60000).toISOString());
    expect((await check()).matched).toBe(0);
    feedback.prepare('UPDATE station_observations SET observedAt=?').run(new Date(at-3600000).toISOString());
    expect((await check()).paired.hours).toBe(0);
    feedback.prepare('UPDATE station_observations SET observedAt=?').run(new Date(at).toISOString());
    journal.prepare("UPDATE paired_depth_controls SET revision='wrong' WHERE hour=9").run();
    expect((await check()).paired).toMatchObject({hours:0, persistence:null, candidate:null});
    // A late archive receipt cannot initialize an earlier day's forecast.
    journal.prepare('UPDATE depth_inputs SET received=?').run(seven+3600000);
    journal.prepare('DELETE FROM depth_shadow WHERE version=?').run(daytimeDepthVersion);
    await issue(seven+3600001,'too-late');
    expect(rows()).toHaveLength(0);
  } finally { feedback.close(); journal.close(); await rm(dir,{recursive:true,force:true}); }
});

it('accepts only quality code 8 hourly depth readings from the matching JMA archive gauge', async () => {
  const {historicalDepthStation, japanStationHistory} = await import('../scripts/regional-depth-archive.mjs');
  const station = historicalDepthStation(RESORT_REGISTRY['furano-jp']);
  const series = { metadata:{element:{num:501,unit:'cm'}},
    axis:{timestamp:['2026-02-01 07:00','2026-02-01 08:00','2026-02-01 09:00','2026-02-01 24:00']},
    columns:{values:{value:[0,8,null,12],remark:[8,5,8,8]}} };
  const location = { station:{num:'1188',name:'幾寅',type:'amedas'}, timeseries:[series] };
  const payload = { request:{aggrgPeriod:9}, locations:[location] };
  expect([...japanStationHistory(payload,station)]).toEqual([['2026-01-31T22:00:00.000Z',{depthCm:0}]]);
  expect(()=>japanStationHistory(payload,{...station,archiveName:'別の地点'})).toThrow();
  expect(()=>japanStationHistory({...payload,request:{aggrgPeriod:1}},station)).toThrow();
});

it('classifies only the weather known through each target and stops at a missing hour', () => {
  const slot = {hour:8,rainMmHr:0,snowfallCmHr:0};
  const slots = [slot,{...slot,hour:9,rainMmHr:2},{...slot,hour:10,snowfallCmHr:1},
    {...slot,hour:11},{...slot,hour:12,rainMmHr:null},{...slot,hour:13}];
  expect([...depthWeatherRegimes(slots).values()]).toEqual(['dry','rain-only','snow','snow']);
});

it('keeps the first valid receipt when a provider batch includes invalid depths and timestamps', async () => {
  const dir = await mkdtemp(join(tmpdir(),'depth-input-'));
  const journal = openJournal(dir);
  const at = Date.parse('2026-11-28T15:00:00Z'), resort = RESORT_REGISTRY['june-ca'], station = validationStation(resort);
  try {
    const sample = (value, timestamp = at) => ({metric:'depthCm',at:timestamp,value});
    saveOpeningDepthInputs(journal,resort,station,[sample(null),sample(17,at+500),sample(NaN),sample(-2),sample(1500),
      sample(20,at+3600000),sample(0)],new Date(at+60000));
    saveOpeningDepthInputs(journal,resort,station,[sample(99)],new Date(at+120000));
    expect(journal.prepare('SELECT observed,received,depth FROM depth_inputs').all()).toEqual([{observed:at,received:at+60000,depth:0}]);
  } finally {journal.close();await rm(dir,{recursive:true,force:true});}
});

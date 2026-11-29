import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { publishedAccuracyCoverage } from '../server/accuracy-coverage.mjs';
import { crowdCoverage, crowdEvidence } from '../server/crowd-validation.mjs';
import { parseResortOperations } from '../server/resort-operations.mjs';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

const resort = getResortProfile('heavenly-tahoe');

it('retains out-of-sector evidence, rejects ambiguous names, and expires the atlas coverage independently', () => {
  const now = new Date('2026-02-14T17:10:00Z');
  const config = { provider: 'vail', area: 'California', url: 'https://example.test/' };
  const sector = { id: 'default', spec: { lift: { name: 'Canyon Express' } }, trailSummaries: [{ id: 'main', name: 'Main' }] };
  const source = { Date: now.toISOString(), IsSuccessful: true,
    Lifts: [{ Name: 'Canyon Express', Status: 'Open' }, { Name: 'Ridge Lift', Status: 'On Hold' }],
    GroomingAreas: [{ Name: 'California', Trails: [{ Name: 'Main', IsOpen: true }, { Name: 'Link', IsOpen: true }] },
      { Name: 'Nevada', Trails: [{ Name: 'Traverse', IsOpen: false }, { Name: 'Link', IsOpen: false }] }] };
  const operations = parseResortOperations(`FR.TerrainStatusFeed = ${JSON.stringify(source)};\n`, config, resort, sector, now);
  expect(operations.trails).toEqual({ main: 'open' });
  expect(operations.atlas).toEqual({ lifts: { canyonexpress: 'open', ridgelift: 'hold' }, trails: { main: 'open', traverse: 'closed' } });
  const feature = (name, kind, extra = {}) => ({ id: name, name, kind, ref: '', ...extra });
  const network = { resortId: resort.id, features: [feature('Main', 'run'), feature('Traverse', 'run'), feature('Link', 'run'),
    feature('Canyon Express', 'lift'), feature('Ridge Lift', 'lift'), feature('Ridge Connector', 'lift', { aliases: ['Ridge Lift'] })], listings: [] };
  const feed = { resortId: resort.id, fetchedAtMs: +now, localTimeIso: '2026-02-14T09:00', forecastDate: '2026-02-14',
    completeForecast: true, operations };
  expect(publishedAccuracyCoverage(resort, network, feed, now)).toMatchObject({ forecast: { state: 'Weather forecast' },
    operations: { state: 'current', lifts: { mapped: 3, withStatus: 1 }, trails: { mapped: 3, withStatus: 2 } } });
  expect(publishedAccuracyCoverage(resort, network, feed, new Date(+now + 3_600_001)).operations)
    .toMatchObject({ state: 'stale', lifts: { withStatus: 0 }, trails: { withStatus: 0 } });
});

it('keeps Nordic and snowshoe trails out of downhill operating status even when their feed rows are current', () => {
  const now = new Date('2026-11-25T18:00:00Z');
  const updated = now.toISOString();
  const trail = (Name, extra = {}) => ({ Name, UpdateDate: updated, StatusEnglish: 'open', ...extra });
  const raw = { LastUpdate: updated, MountainAreas: [
    { Name: 'Moonbeam Area', Trails: [trail('Easy Street'), trail('Cabin Loop', { Difficulty: 'Snowshoe' })] },
    { Name: 'Nordic', Trails: [trail('Easy Street'), trail('Redman Loop')] },
  ] };
  const sector = { id: 'link', spec: { lift: { name: 'Link' } }, trailSummaries: [{ id: 'easy', name: 'Easy Street' }] };
  const source = { provider: 'alterra', url: 'https://example.test/' };
  const result = parseResortOperations(raw, source, getResortProfile('ikon-sol'), sector, now);
  expect(result.trails).toEqual({ easy: 'open' });
  expect(result.atlas.trails).toEqual({ easystreet: 'open' });
});

it('only uses visit counts available before the target ski day and compares the forecast with a simple baseline', () => {
  const observations = crowdEvidence({ version: 1, observations: [
    ['2026-02-01', 400], ['2026-02-02', 100], ['2026-02-05', 200], ['2026-02-07', 300],
    ['2026-02-14', 900, '2026-02-24'], ['2026-02-21', 500], ['2026-02-28', 600],
    ['2026-02-15', 2000, '2026-03-15'],
  ].map(([date, uniqueVisitors, available = date]) => ({ resort: resort.id, date, uniqueVisitors, availableAt: available + 'T23:00:00Z' })) });
  expect(crowdCoverage(observations, resort.id, '2026-02-22').estimate).toEqual({
    method: 'weekday or weekend', samples: 3, estimate: 400, historicalRange: [340, 460], baseline: 300,
  });
  expect(crowdCoverage(observations, resort.id, '2026-03-07')).toMatchObject({ observedDates: 7, scoredDates: 4,
    estimate: { method: 'same weekday', estimate: 550, samples: 4 }, mae: expect.any(Number), baselineMae: expect.any(Number) });
  expect(crowdCoverage(observations, 'niseko-jp', '2026-03-07')).toMatchObject({ estimate: null, scoredDates: 0, mae: null });
});

it('uses fresh winter rows from Copper and keeps an unrelated update from reopening a stale trail', () => {
  const now = new Date('2026-11-28T16:30:00Z');
  const seconds = now.getTime() / 1000;
  const sector = { id:'ptarmigan', spec:{ lift:{ name:'Excelerator' } }, trailSummaries:[{ id:'run', name:'Revenge' }] };
  const config = {provider:'copper',url:'https://api.coppercolorado.com',trailAliases:{Revenge:['Revenge (U)','Revenge (L)']}};
  const trail = (name, changes = {}) => ({ name, updated:seconds, season:'winter', status:'open', include:true, type:'alpine_trail', ...changes });
  const source = {lift:[{name:'Excelerator',updated:seconds-30,season:'all',status:'open'}],trail:[
    trail('Revenge (U)'), trail('Revenge (L)',{updated:seconds-3601}), trail('Bike Park',{season:'summer'}),
    trail('Skin track',{type:'uphill_trail'}),trail('Future',{updated:seconds+1}),trail('Retired',{include:false}),
  ]};
  const parse = at => parseResortOperations(source,config,getResortProfile('ikon-cop'),sector,at);
  expect(parse(now)).toMatchObject({observedAt:new Date((seconds-30)*1000).toISOString(),lift:'open',trails:{},groomed:{},
    atlas:{trails:{revengeu:'open'}}});
  expect(Object.keys(parse(now).atlas.trails)).toEqual(['revengeu']);
  source.trail[1] = trail('Revenge (L)',{status:'closed'});
  expect(parse(now).trails.run).toBe('closed');
  expect(parse(new Date(+now+2*3600000))).toBeNull();
});

it('isolates operator status for separately playable mountains that share a ReportPal feed', () => {
  const now = new Date('2026-11-28T18:00:00Z');
  const mountain = (name, status) => ({ name, lifts: { lift: [{ name: 'Chair', status }] },
    trails: { trail: [{ name: 'Run', status }] } });
  const raw = { liftsUpdated: now.toISOString(), trailsUpdated: now.toISOString(), facilities: { areas: { area: [
    mountain('Alpental', 'closed'), mountain('Summit Central', 'open'), mountain('Nordic', 'open'),
  ] } } };
  const sector = { id: 'test', spec: { lift: { name: 'Chair' } }, trailSummaries: [{ id: 'run', name: 'Run' }] };
  for (const [id, expected] of [['ikon-snq', 'open'], ['ikon-snq-alp', 'closed']]) {
    const config = JSON.parse(readFileSync('config/resorts/' + id + '.json', 'utf8')).operations;
    expect(parseResortOperations(raw, config, getResortProfile(id), sector, now)?.atlas)
      .toEqual({ lifts: { chair: expected }, trails: { run: expected } });
    expect(parseResortOperations(raw, { ...config, areaNames: ['Missing'] }, getResortProfile(id), sector, now)).toBeNull();
  }
});

it('includes the Snowshoe alpine area while excluding uphill and activity-only rows', () => {
  const now = new Date('2026-11-28T16:00:00Z');
  const zone = (Name, trail) => ({ Name, Trails: [{ Name: trail, StatusEnglish: 'open', UpdateDate: now.toISOString() }] });
  const raw = { Name: 'Snowshoe', LastUpdate: now.toISOString(), MountainAreas: [
    zone('Snowshoe', 'Upper Cupp Run'), zone('Silver Creek ', 'Cascade'), zone('Uphill Travel', 'Skin Track'),
  ] };
  const config = { provider: 'alterra', url: 'https://example.test/report' };
  const sector = { id: 'test', spec: { lift: { name: 'Chair' } }, trailSummaries: [] };
  const sample = raw => parseResortOperations(raw, config, getResortProfile('ikon-sno'), sector, now)?.atlas.trails;
  expect(sample(raw)).toEqual({ uppercupprun: 'open', cascade: 'open' });
  expect(sample({ ...raw, Name: 'Another resort' })).toEqual({ cascade: 'open' });
});

it('uses the RCR lift-board clock independently of the snow bulletin and grooming table', () => {
  const config = { provider: 'rcr', url: 'https://skifernie.com/refresh/refresh.php' };
  const sector = { id: 'test', spec: { lift: { name: 'White Pass Quad' } }, trailSummaries: [{ id: 'meadow', name: 'Meadow' }] };
  const resort = getResortProfile('epic-fernie-alpine-resort-bc');
  const now = new Date('2026-11-28T16:10:00Z');
  const page = (date, lift = 'OPEN') => [
    `parent.document.getElementById('snowReportTH_SnowreportLiftsSaveDate').innerHTML= "${date} ";`,
    `parent.document.getElementById('snowReportWhitePassStatus').innerHTML= "WHITE PASS QUAD: <span style='font-weight:bold;'>${lift}</span> ";`,
    `parent.document.getElementById('snowReportTubeParkStatus').innerHTML= "TUBE: <span>OPEN</span> ";`,
    `parent.document.getElementById('snowReportTH_SnowreportTodaySaveDate').innerHTML= "NOVEMBER 28, 2026 | 10:05am ";`,
  ].join('\n');
  const read = (stamp, status) => parseResortOperations(page(stamp, status), config, resort, sector, now);
  expect(read('NOVEMBER 28, 2026 | 10:00am')).toMatchObject({ observedAt: '2026-11-28T16:00:00.000Z',
    lift: 'open', atlas: { lifts: { whitepassquad: 'open' }, trails: {} }, trails: {}, groomed: {} });
  expect(read('NOVEMBER 28, 2026 | 10:00am', 'CLOSED')?.lift).toBe('closed');
  for (const stamp of ['NOVEMBER 27, 2026 | 10:00am', 'NOVEMBER 28, 2026 | 10:30am', 'missing', 'NOVEMBER 31, 2026 | 9:00am']) {
    expect(read(stamp)).toBeNull();
  }
});

it('isolates winter boards on the shared Alterra feed and checks every leg of a joined descent', async () => {
  const now = new Date('2026-11-28T19:00:00Z');
  const item = (Name, StatusEnglish) => ({ Name, StatusEnglish, UpdateDate: now.toISOString() });
  const mountain = (Name, status) => ({ Name, LastUpdate: now.toISOString(), MountainAreas: [{ Name: 'Mountain',
    Lifts: [item('Chair', status)], Trails: [item('Upper', 'Open'), item('Link', status), item('Lower', 'Open')] }] });
  const raw = { Resorts: [mountain('Snow Valley', 'Closed'), mountain('Schweitzer', 'Open')] };
  const sector = { id: 'test', spec: { lift: { name: 'Chair' } }, trailSummaries: [{ id: 'joined', name: 'Upper to Lower' }] };
  const parse = resortName => parseResortOperations(raw, { provider: 'alterra', resortName, url: 'https://www.mtnpowder.com/feed',
    trailAliases: { 'Upper to Lower': ['Upper', 'Link', 'Lower'] } }, resort, sector, now);
  expect(parse('Snow Valley')).toMatchObject({ lift: 'closed', trails: { joined: 'closed' } });
  expect(parse('Schweitzer')).toMatchObject({ lift: 'open', trails: { joined: 'open' } });
  raw.Resorts[0].MountainAreas[0].Trails[1].UpdateDate = new Date(+now - 2 * 3600000).toISOString();
  expect(parse('Snow Valley').trails).toEqual({});
  expect(parse('Absent')).toBeNull();
  raw.Resorts.push(raw.Resorts[0]);
  expect(parse('Snow Valley')).toBeNull();

  let calls = 0;
  const read = async () => { calls++; return Response.json(raw); };
  const boards = new Map();
  const { fetchResortOperations } = await import('../server/resort-operations.mjs');
  const results = await Promise.all(['ikon-szm', 'ikon-svmr'].map(id => fetchResortOperations(getResortProfile(id), now, read, boards)));
  expect(calls).toBe(1);
  expect(results[0]?.atlas.lifts.chair).toBe('open');
  expect(results[1]).toBeNull();
});

it('uses only an explicitly dated Aspen lift board for current access', () => {
  const now = new Date('2026-11-28T17:00:00Z');
  const config = { provider: 'aspen', url: 'https://www.aspensnowmass.com/AspenSnowmass/LiftStatus/Feed' };
  const sector = { id: 'default', spec: { lift: { name: 'Coney Express' } }, trailSummaries: [{ id: 'run', name: 'Coney Glade' }] };
  const raw = { lastUpdated: null, liftStatuses: [{ liftName: 'Coney Express', status: 'Open', hoursOfOperation: '9:15 AM - 3:30 PM' }] };
  const parse = () => parseResortOperations(raw, config, { id: 'ikon-asn-sm', regionId: 'colorado' }, sector, now);
  expect(parse()).toBeNull();
  raw.lastUpdated = '2026-11-28T10:00:00';
  expect(parse()).toBeNull();
  raw.lastUpdated = now.toISOString();
  expect(parse()).toMatchObject({ lift: 'open', lifts: { 'Coney Express': 'open' }, trails: {}, groomed: {}, hours: { open: 9.25, close: 15.5 } });
  raw.lastUpdated = '2026-11-28T08:00:00-07:00';
  expect(parse()).toBeNull();
});

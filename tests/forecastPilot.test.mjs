import { expect, it } from 'vitest';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { parseOperations } from '../server/heavenly-operations.mjs';
import { fetchResortOperations, parseResortOperations } from '../server/resort-operations.mjs';
import { pilotReport, pilotWindow, savePilotForecast } from '../server/forecast-pilot.mjs';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { getResortProfile, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { importedResorts, vailStatusPage } from '../src/sim/resorts/importedResorts.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { buildDayPlan, recommendedTripHour } from '../src/sim/dayPlan.ts';
import { currentOperations, forecastSource } from '../src/sim/forecastTrust.ts';

const resort = getResortProfile('heavenly-tahoe');
const issue = new Date('2026-02-14T03:00:00Z'); // 19:00 local on the 13th

it('links to each Vail resort report and leaves a successful HTTP error page unverified', async () => {
  const now = new Date('2026-11-26T21:27:00Z');
  for (const profile of RESORT_LIST) {
    const config = importedResorts[profile.id].operations;
    if (config?.provider !== 'vail') {
      expect(vailStatusPage(profile.id)).toBeUndefined();
      continue;
    }
    expect(vailStatusPage(profile.id)).toBe(config.url);
    const result = await fetchResortOperations(profile, now, async url => {
      expect(url).toBe(config.url);
      return new Response('<p>The system cannot process your request.</p>', { status: 200 });
    });
    expect(result).toBeNull();
  }
});

function weather(clock, wetNight = false) {
  const time = ['2026-02-13', '2026-02-14'].flatMap(date =>
    Array.from({ length: 24 }, (_, h) => date + 'T' + String(h).padStart(2, '0') + ':00'));
  const hourly = { time, temperature_2m: time.map((_, i) => wetNight && i >= 18 && i <= 23 ? 4 : -4),
    rain: time.map((_, i) => wetNight && i === 23 ? 6 : 0), snowfall: time.map(() => 0),
    snow_depth: time.map(() => 1), wind_speed_10m: time.map(() => 12) };
  return [0, 1].map(() => ({ current: { time: clock }, hourly: structuredClone(hourly) }));
}
const sector = () => getResortSectorTerrain(resort.id);

it('uses dated, uniquely matched grooming at first chair and keeps it scoped to the modeled sector', () => {
  const terrain = sector();
  const now = new Date('2026-02-14T15:30:00Z');
  const ridge = terrain.trailSummaries.find(t => t.name === 'Ridge Run');
  const config = { provider: 'vail', url: 'https://example.test/',
    liftAliases: { 'Canyon Express': 'Canyon' },
    trailAliases: { 'Ridge Run': ['Ridge Run Upper', 'Ridge Run Lower'] }, area: 'California' };
  const raw = { Date: now.toISOString(), IsSuccessful: true, Lifts: [{ Name: 'Canyon', Status: 'Open' }],
    GroomingAreas: [{ Name: 'California', Trails: [
      { Name: 'Ridge Run Upper', IsOpen: true, IsGroomed: true },
      { Name: 'Ridge Run Lower', IsOpen: true, IsGroomed: false },
    ] }] };
  const html = '<script>FR.TerrainStatusFeed = ' + JSON.stringify(raw) + ';\n</script>';
  const ops = parseResortOperations(html, config, resort, terrain, now);
  expect(ops).toMatchObject({ resortId: resort.id, sectorId: terrain.id, lift: 'open', groomed: { [ridge.id]: false } });
  expect(parseResortOperations(html, config, resort, terrain, new Date(+now + 3600001))).toBeNull();
  const feed = { ...parseOpenMeteoResortPayload(resort, weather('2026-02-14T07:30')), fetchedAtMs: +now, operations: ops };
  const engine = new MountainConditionsEngine(resort, terrain);
  expect(engine.setLiveFeed(feed, 8).hourly[0].trailSnow[ridge.trailIdx].groomed).toBe(false);
  expect(engine.setTrailGroomOverride(ridge.trailIdx, true).hourly[0].trailSnow[ridge.trailIdx].groomed).toBe(true);
  const other = new MountainConditionsEngine(resort, terrain);
  const mismatch = { ...feed, operations: { ...ops, sectorId: 'another-area' } };
  expect(other.setLiveFeed(mismatch, 8).hourly[0].trailSnow[ridge.trailIdx].groomed).toBe(true);
});

it('forecasts the requested local ski date from the issuing run and carries wet/refrozen snow into opening', () => {
  const raw = weather('2026-02-13T19:00', true);
  const snow = parseOpenMeteoResortPayload(resort, raw, null, '2026-02-14');
  const dry = parseOpenMeteoResortPayload(resort, weather('2026-02-13T19:00'), null, '2026-02-14');
  expect(snow.forecastDate).toBe('2026-02-14');
  expect(snow.localTimeIso).toBe('2026-02-13T19:00');
  expect(snow.openingSurface.base.crust).toBeGreaterThan(0.35);
  expect(dry.openingSurface.base.crust).toBe(0);
  const engine = new MountainConditionsEngine(resort, sector());
  const openingCrust = feed => engine.setLiveFeed(feed, 8).hourly[0].trailSnow[0].inputs.crust;
  expect(openingCrust(snow)).toBeGreaterThan(openingCrust(dry));
  raw.forEach(block => { block.hourly.snowfall[31] = 18; });
  expect(parseOpenMeteoResortPayload(resort, raw, null, '2026-02-14').openingSurface.base.crust).toBeLessThan(0.15);
  expect(() => parseOpenMeteoResortPayload(resort, raw, null, '2026-02-15')).toThrow(/requested forecast hour/);
  raw[0].hourly.snow_depth[35] = null;
  expect(parseOpenMeteoResortPayload(resort, raw, null, '2026-02-14')).toMatchObject({ completeForecast: false, depthTrendAvailable: false });
});

it('archives each edition once, rejects late or incomplete forecasts, and keeps evidence denominators separate', async () => {
  const db = openFeedbackStore(':memory:');
  try {
    expect(pilotWindow(issue)).toEqual({ edition: 'evening', date: '2026-02-14' });
    const morning = new Date('2026-02-14T14:30:00Z');
    for (const [instant, clock] of [[issue, '2026-02-13T19:00'], [morning, '2026-02-14T06:30']]) {
      const feed = { ...parseOpenMeteoResortPayload(resort, weather(clock), null, '2026-02-14'), fetchedAtMs: +instant };
      expect(await savePilotForecast(db, sector(), { ...feed, completeForecast: false }, instant)).toBe(0);
      expect(await savePilotForecast(db, sector(), feed, instant)).toBe(sector().trailSummaries.length * 8);
      expect(await savePilotForecast(db, sector(), { ...feed, currentBaseTempC: 10 }, instant)).toBe(0);
      expect(await savePilotForecast(db, sector(), feed, new Date('2026-02-14T16:00:00Z'))).toBe(0);
    }
    const [pick] = db.prepare("SELECT * FROM pilot_forecasts WHERE edition='evening' AND json_extract(prediction,'$.good')=1").all();
    expect(pick).toBeDefined();
    expect((await pilotReport(db)).editions.evening.all.model.missRate).toBeNull();
    db.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)').run('test-vote', resort.id,pick.trail,pick.date,pick.hour,'wet');
    let metric = (await pilotReport(db)).editions.evening.all.model;
    expect(metric).toMatchObject({ surfaceChecked: 1, firmOrWet: 1, assessed: 0, missRate: null });
    const ops = { trails: { [pick.trail]: 'open' } };
    db.prepare('INSERT INTO pilot_operations VALUES (?,?,?,?)').run('2026-02-14T17:05:00Z',pick.date,pick.hour,JSON.stringify(ops));
    metric = (await pilotReport(db)).editions.evening.all.model;
    expect(metric).toMatchObject({ assessed: 1, misses: 1, missRate: 1 });
    db.prepare('INSERT INTO reports VALUES (?,?,?,?,?,?)').run('second-vote',resort.id,pick.trail,pick.date,pick.hour,'soft');
    const report = await pilotReport(db);
    expect(report.editions.evening.all).toMatchObject({ disputed: 1, reported: 0, model: { assessed: 0 } });
    expect(report.snapshots.morning.date).toBe(pick.date);
  } finally { db.close(); }
});

it('uses explicit official closures and dated lift hours, withholds suggestions when weather or operations are unknown', () => {
  const now = new Date('2026-02-14T17:10Z');
  const frame = { Date: now.toISOString(), IsSuccessful: true,
    Lifts: [{ Name:'Canyon',Status:'Open',OpenTime:'09:00',CloseTime:'15:00' }],
    GroomingAreas: [{ Name:'California',Trails:[{ Name:'Ridge Run Upper',IsOpen:true },{ Name:'Ridge Run Lower',IsOpen:false }] }] };
  const html = data => `<script>FR.TerrainStatusFeed = ${JSON.stringify(data)};\n</script>`;
  const terrain = sector(), ops = parseOperations(html(frame), terrain, now);
  expect(parseOperations(html(frame),terrain,new Date(+now+3600001))).toBeNull();
  const ridge = terrain.trailSummaries.find(t=>t.name==='Ridge Run');
  expect(ops.trails[ridge.id]).toBe('closed');
  expect(Object.values(ops.trails)).toContain('unknown');
  const feed = { ...parseOpenMeteoResortPayload(resort,weather('2026-02-14T09:00')), fetchedAtMs: +now };
  const snap = new MountainConditionsEngine(resort,terrain).setLiveFeed(feed,9);
  expect(forecastSource(snap,now)).toBe('Weather forecast');
  expect(forecastSource(snap,new Date(+now + 21*60000))).toBe('Stale weather');
  expect(currentOperations(ops,snap,+now)).toEqual(ops);
  const plan = buildDayPlan(snap,terrain,'frontside_carver','expert',8,ops);
  expect(plan[0].pause).toBe('closed');
  expect(plan.at(-1).pause).toBe('closed');
  expect(plan.find(leg => leg.start <= 9 && leg.end > 9)?.trail?.id).not.toBe(ridge.id);
  expect(recommendedTripHour(snap, terrain, 'frontside_carver', 'expert', undefined, now)).toBeNull();
  const best = recommendedTripHour(snap, terrain, 'frontside_carver', 'expert', ops, now);
  expect(best).toBeGreaterThanOrEqual(9);
  expect(best).toBeLessThan(15);
  expect(recommendedTripHour(snap, terrain, 'frontside_carver', 'expert', { ...ops, lift: 'closed' }, now)).toBeNull();
  expect(recommendedTripHour(snap, terrain, 'frontside_carver', 'expert', ops, new Date(+now + 21 * 60000))).toBeNull();
});

it('keeps the station opening anchor and integrates half the hourly depth trend through fractional and rewound times', () => {
  const raw = weather('2026-02-14T09:00');
  for (const block of raw) {
    block.hourly.snow_depth = block.hourly.time.map((_, i) => 1 + Math.max(0, i - 32) * 0.02);
  }
  const station = { triplet: resort.snotelTriplet, stationName: 'Test station', snowDepthCm: 80,
    observedDate: '2026-02-14', observedAt: '2026-02-14T15:00:00Z' };
  const feed = parseOpenMeteoResortPayload(resort, raw, station);
  const engine = new MountainConditionsEngine(resort, sector());
  expect(engine.setLiveFeed(feed, 8).baseDepthCm).toBeCloseTo(80);
  expect(engine.solveAtHour(12).baseDepthCm).toBeCloseTo(84);
  expect(engine.solveAtHour(10.5).baseDepthCm).toBeCloseTo(82.5);
  expect(engine.setLiveFeed({ ...feed, depthTrendAvailable: false }, 12).baseDepthCm).toBeCloseTo(80);
  expect(engine.setLiveFeed(parseOpenMeteoResortPayload(resort, raw), 12).baseDepthCm).toBeCloseTo(100);
});

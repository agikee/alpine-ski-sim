import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { projectedOpeningDepth, correctedDepth, depthAtElevationFraction } from '../src/sim/openingDepth.ts';
import { FORECAST_ENGINE_VERSION, openingDepthDescription } from '../src/sim/forecastTrust.ts';
import { openingStationCutoff, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { captureDepthShadow, depthShadowReport, saveOpeningDepthInputs, juneStationTrial } from '../server/station-depth-shadow.mjs';
import { scoringStation, stationForecastSamples } from '../server/engine-validation.mjs';
import { fetchRegionalDepthReading } from '../server/station-observations.mjs';

it('anchors the station elevation even when the sector has only base terrain or bedrock at its base', () => {
  const feed = { depthTrendAvailable: true, hourlySlots: [{ hour: 8, baseSnowDepthCm: 10, summitSnowDepthCm: 70 }] };
  const reading = { fraction: 0.5, depthCm: 15 };
  expect(projectedOpeningDepth(feed, 0.5, reading)).toBe(15);
  expect(projectedOpeningDepth(feed, 0, reading)).toBe(0);
  expect(correctedDepth(15, 9, 12)).toBe(18);
  expect(correctedDepth(15, 30, 10)).toBe(0);
  expect(correctedDepth(projectedOpeningDepth(feed, 0.5), 9, 12)).toBe(12);
});

it('reports the source that actually initialized the plan, using resort time', () => {
  const snap = { dataSource: 'live_api', resort: { regionId: 'bc_coast' }, weatherObservation: {
    localTimeIso: '2026-11-27T07:15', openingDepth: { kind: 'station', name: 'Strachan', observedAt: '2026-11-27T13:00:00Z' } } };
  expect(openingDepthDescription(snap)).toContain('Strachan · Nov 27, 6:00 AM resort time');
  snap.weatherObservation.openingDepth = { kind: 'weather', forecastTimeLocal: '2026-11-27T07:15' };
  expect(openingDepthDescription(snap)).toContain('weather alone · 2026-11-27 07:15');
  expect(openingDepthDescription({ ...snap, dataSource: 'live_modified' })).toContain('your simulation settings');
  expect(openingDepthDescription({ ...snap, dataSource: 'preset' })).toContain('preset');
  expect(openingDepthDescription({ ...snap, weatherObservation: undefined })).toContain('source unavailable');
});

it('freezes one prospective set, uses only received pre-cutoff readings and scores later independent hours', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'station-depth-'));
  const journal = openJournal(dir);
  const feedback = openFeedbackStore(':memory:');
  try {
    const resort = RESORT_LIST.find(r => r.id === 'june-ca');
    const station = scoringStation(resort);
    const fixture = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
    const day = fixture.days[0];
    const before = new Date(day.date + 'T15:00:00Z'); // 07:00 Pacific
    const now = new Date(+before + 120000);
    const feed = parseOpenMeteoResortPayload(resort, day.archivePair);
    Object.assign(feed, { fetchedAtMs: +now, publication: { revision: 'original', model: 'test' } });
    const sample = (minutes, value) => ({ metric: 'depthCm', at: +before + minutes * 60000, value });
    saveOpeningDepthInputs(journal, resort, station, [sample(-60, 7), sample(-13 * 60, 77)], before);
    saveOpeningDepthInputs(journal, resort, station, [sample(0, 88)], new Date(+now + 60000));
    saveOpeningDepthInputs(journal, resort, juneStationTrial, [sample(-60, 20)], before);
    expect(await captureDepthShadow(journal, resort, feed, +before, +before, () => now)).toBe(9);
    const opening = journal.prepare('SELECT * FROM depth_shadow WHERE hour=8 AND version!=?').get(juneStationTrial.version);
    expect(opening.candidate).toBeCloseTo(7);
    expect(opening.revision).toBe('original');
    expect(opening.anchorAt).toBe(new Date(+before - 3600000).toISOString());
    expect(await captureDepthShadow(journal, resort, feed, +before, +before, () => now)).toBe(0);
    const observe = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    observe.run(resort.id, station.id, day.date, 8, 'depthCm', new Date(+before + 3600000).toISOString(), 9);
    observe.run(resort.id, station.id, day.date, 9, 'depthCm', now.toISOString(), 90);
    const report = await depthShadowReport(journal, feedback, new Date(+before + 2 * 3600000));
    expect(report.resorts.find(r => r.resort === resort.id)).toMatchObject({ issued: 9, matched: 1, days: 1, candidate: 2, stationAnchored: 1 });
    expect(report.resorts.find(r => r.resort === 'furano-jp')).toMatchObject({ depthStation: false, matched: 0, candidate: null });
    const trial = {firstDate:day.date,lastDate:day.date,members:[resort]};
    const lateRun = new Date(+before + 10*86400000);
    const alternative = await depthShadowReport(journal,feedback,lateRun,{trial,experiment:juneStationTrial.version});
    expect(alternative.resorts[0]).toMatchObject({issued:9,matched:1,stationAnchored:1,
      byDate:[{date:day.date,input:{station:juneStationTrial.id,received:+before,revision:'original'}}]});
    expect(alternative.resorts[0].candidate).not.toBe(report.resorts.find(r=>r.resort===resort.id).candidate);
    expect(Object.values(alternative.resorts[0].outcomes).reduce((a,b)=>a+b,0)).toBe(1);
  } finally {
    feedback.close(); journal.close(); await rm(dir, { recursive: true, force: true });
  }
});

it('projects opening depth across the full resort elevation span for sub-range sectors and bare-base days', async () => {
  expect(FORECAST_ENGINE_VERSION).toBe('dated-solar-surface-v5-opening-depth');
  const fixture = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
  const day = fixture.days[0];
  const date = day.date;
  // Construct a steep depth gradient where negative station adjustment clamps the resort base to 0 cm.
  const pair = structuredClone(day.archivePair);
  const openIdx = pair[0].hourly.time.indexOf(`${date}T08:00`);
  for (let i = 0; i < pair[0].hourly.time.length; i++) {
    pair[0].hourly.snow_depth[i] = 0.10; // 10 cm at base
    pair[1].hourly.snow_depth[i] = 0.70; // 70 cm at summit
  }
  if (pair[0].current) pair[0].current.snow_depth = 0.10;
  if (pair[1].current) pair[1].current.snow_depth = 0.70;
  expect(openIdx).toBeGreaterThanOrEqual(0);

  for (const resortId of ['ikon-sol', 'ikon-wp', 'palisades-tahoe']) {
    const resort = RESORT_LIST.find(r => r.id === resortId);
    const station = scoringStation(resort);
    const cutoffMs = openingStationCutoff(pair[0], resort, `${date}T08:00`);
    const obsAt = new Date(cutoffMs - 3600_000).toISOString();
    const reading = {
      triplet: station.id,
      stationName: station.name,
      snowDepthCm: 15,
      observedDate: date,
      observedAt: obsAt,
    };
    const feed = parseOpenMeteoResortPayload(resort, pair, reading);
    expect(feed.openingSnowpack?.anchor).toEqual({ fraction: station.elevationFraction, depthCm: 15 });
    expect(feed.openingSnowpack?.source).toEqual({ kind: 'station', name: station.name, observedAt: obsAt });

    const sector = await loadResortSectorTerrain(resort.id);
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 });
    const snap = engine.snapshot;
    // Summit depth spans the resort profile instead of collapsing to baseDepthCm on sub-range sectors.
    expect(snap.summitDepthCm).toBeCloseTo(feed.openingSnowpack.summitDepthCm, 5);
    expect(snap.summitDepthCm).toBeGreaterThan(snap.baseDepthCm);
    // Station elevation depth at 08:00 matches the station reading exactly even when base clamps to 0 cm.
    expect(depthAtElevationFraction(feed, snap, snap, station.elevationFraction)).toBeCloseTo(15, 5);

    const samples = stationForecastSamples(resort, engine, feed, { date, hour: 7 }, station)
      .filter(row => row.metric === 'depthCm');
    expect(samples.find(row => row.hour === 8)?.value).toBeCloseTo(15, 5);
  }
}, 20_000);

it('anchors regional BC Snow Survey and CDEC depth gauges when fresh and rejects stale, suspect, or private trial stations', async () => {
  const fixture = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
  const day = fixture.days[0];
  const date = day.date;
  const pair = structuredClone(day.archivePair);
  const block = pair[0];

  // 1. Whistler BC Snow Survey (3A20P): fresh Good reading accepted, Suspect/future ignored.
  const whistler = RESORT_LIST.find(r => r.id === 'whistler-bc');
  const cutoffMs = openingStationCutoff(block, whistler, `${date}T08:00`);
  const freshIso = new Date(cutoffMs - 3600_000).toISOString().replace('.000Z', 'Z');
  const futureIso = new Date(cutoffMs + 3600_000).toISOString().replace('.000Z', 'Z');
  const bcCsv = [
    'Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD,TA,Unit_TA,Grade_TA',
    `3A20P,1017,${freshIso},42.5,cm,Good,-2.0,degC,Good`,
    `3A20P,1017,${futureIso},99.0,cm,Good,-2.0,degC,Good`,
    `3A20P,1017,${freshIso},88.0,cm,Suspect,-2.0,degC,Good`,
  ].join('\n');
  const whistlerReading = await fetchRegionalDepthReading(
    whistler,
    block,
    async () => new Response(bcCsv, { status: 200 }),
    cutoffMs + 60_000,
  );
  expect(whistlerReading).toMatchObject({ triplet: '3A20P', stationName: 'Callaghan Creek', snowDepthCm: 42.5 });
  const whistlerFeed = parseOpenMeteoResortPayload(whistler, pair, whistlerReading);
  expect(whistlerFeed.sourceLabel).toBe('Open-Meteo + BC Snow Survey 3A20P');
  expect(whistlerFeed.openingSnowpack?.source).toEqual({
    kind: 'station',
    name: 'Callaghan Creek',
    observedAt: whistlerReading.observedAt,
  });

  // 2. Stale BC reading (> 12h old) is rejected and falls back cleanly to weather basis.
  const staleIso = new Date(cutoffMs - 14 * 3600_000).toISOString().replace('.000Z', 'Z');
  const staleReading = await fetchRegionalDepthReading(
    whistler,
    block,
    async () => new Response(`Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD\n3A20P,1017,${staleIso},42.5,cm,Good`, { status: 200 }),
    cutoffMs + 60_000,
  );
  expect(staleReading).toBeNull();
  const staleFeed = parseOpenMeteoResortPayload(whistler, pair, { ...whistlerReading, observedAt: staleIso });
  expect(staleFeed.snotel).toBeNull();
  expect(staleFeed.openingSnowpack?.source?.kind).toBe('weather');

  // 3. June Mountain CDEC (MHP) accepts fresh MHP reading, but rejects private juneStationTrial (846:CA:SNTL).
  const june = RESORT_LIST.find(r => r.id === 'june-ca');
  const obsLocal = `${date} 07:00`;
  const cdecJson = [{ stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 20, obsDate: obsLocal, dataFlag: '' }];
  const juneReading = await fetchRegionalDepthReading(
    june,
    block,
    async () => Response.json(cdecJson),
    cutoffMs + 60_000,
  );
  expect(juneReading).toMatchObject({ triplet: 'MHP', stationName: 'Mammoth Pass', snowDepthCm: 50.8 });
  const juneFeed = parseOpenMeteoResortPayload(june, pair, juneReading);
  expect(juneFeed.sourceLabel).toBe('Open-Meteo + CDEC MHP');
  expect(juneFeed.openingSnowpack?.source?.kind).toBe('station');

  const rejectedTrial = parseOpenMeteoResortPayload(june, pair, {
    triplet: juneStationTrial.id,
    stationName: juneStationTrial.name,
    snowDepthCm: 60,
    observedDate: date,
    observedAt: juneReading.observedAt,
  });
  expect(rejectedTrial.snotel).toBeNull();
  expect(rejectedTrial.openingSnowpack?.source?.kind).toBe('weather');

  // 4. Out-of-range station elevation is rejected cleanly even with matching ID.
  const outOfRangeResort = { ...whistler, depthStation: { ...whistler.depthStation, elevationM: whistler.baseElevationM - 50 } };
  expect(parseOpenMeteoResortPayload(outOfRangeResort, pair, whistlerReading).snotel).toBeNull();

  // 5. Japan JMA temperature-only resorts remain unanchored by regional depth fetcher.
  const niseko = RESORT_LIST.find(r => r.id === 'niseko-jp');
  expect(await fetchRegionalDepthReading(niseko, block, async () => { throw new Error('should not fetch'); }, cutoffMs)).toBeNull();
});

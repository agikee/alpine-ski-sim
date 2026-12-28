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
import {
  SNOTEL_BATCH_SIZE,
  cachedOpeningDepthReading,
  collectStationObservations,
  fetchRegionalDepthReading,
  fetchSnotelBatchReadings,
  parseStationData,
  regionalSnowStationUrl,
  validationStation,
} from '../server/station-observations.mjs';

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
  expect(FORECAST_ENGINE_VERSION).toBe('dated-solar-surface-v6-traffic-ice-cap');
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

it('batches deduplicated SNOTEL requests with 504 retry and falls back to strictly causal journal depth_inputs', async () => {
  const fixture = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
  const day = fixture.days[0];
  const date = day.date;
  const pair = structuredClone(day.archivePair);
  const block = pair[0];

  const schweitzer = RESORT_LIST.find(r => r.id === 'ikon-szm');
  const crestedButte = RESORT_LIST.find(r => r.id === 'epic-crested-butte-co');
  const breck = RESORT_LIST.find(r => r.id === 'epic-breckenridge-co');
  const copper = RESORT_LIST.find(r => r.id === 'ikon-cop');
  const group = [schweitzer, crestedButte, breck, copper];

  // Build blocks with resort-appropriate UTC offsets (Pacific -8h, Mountain -7h) and 06:15 local time.
  const blocks = new Map(group.map(resort => {
    const b = structuredClone(block);
    b.utc_offset_seconds = resort.utcOffsetHours * 3600;
    b.current = { ...b.current, time: `${date}T06:15` };
    return [resort.id, b];
  }));
  const nowMs = Date.parse(`${date}T14:23:00Z`);

  const requests = [];
  let attempt = 0;
  const fakeFetch = async (url) => {
    requests.push(String(url));
    attempt += 1;
    if (attempt === 1) return new Response('Gateway Timeout', { status: 504 });
    const triplets = new URL(url).searchParams.get('stationTriplets').split(',');
    const payload = triplets.map((triplet, idx) => ({
      stationTriplet: triplet,
      data: [
        {
          stationElement: { elementCode: 'SNWD', storedUnitCode: 'in', ordinal: 1, durationName: 'HOURLY' },
          values: [
            { date: `${date} 05:00`, value: 20 + idx, qcFlag: 'V' }, // 13:00Z — valid pre-cutoff for all
            { date: `${date} 07:00`, value: 99, qcFlag: 'V' },      // 15:00Z — post-cutoff (> nowMs), must be excluded
            { date: `${date} 06:00`, value: 88, qcFlag: 'S' },      // suspect flag, must be excluded
          ],
        },
        {
          stationElement: { elementCode: 'WTEQ', storedUnitCode: 'in', ordinal: 1, durationName: 'HOURLY' },
          values: [{ date: `${date} 05:00`, value: 5 + idx, qcFlag: 'V' }],
        },
      ],
    }));
    return Response.json(payload);
  };

  const readings = await fetchSnotelBatchReadings(group, blocks, fakeFetch, nowMs, { retryDelayMs: 0 });
  // 4 resorts sharing 3 unique triplets (415:CO:SNTL deduplicated) -> 1 batch URL retried once after 504.
  expect(requests).toHaveLength(2);
  expect(new URL(requests[0]).searchParams.get('stationTriplets').split(',')).toEqual([
    '738:ID:SNTL',
    '380:CO:SNTL',
    '415:CO:SNTL',
  ]);
  expect(readings.get('ikon-szm')).toMatchObject({
    triplet: '738:ID:SNTL',
    snowDepthCm: 20 * 2.54,
    observedAt: `${date}T13:00:00.000Z`,
  });
  expect(readings.get('epic-crested-butte-co')).toMatchObject({
    triplet: '380:CO:SNTL',
    snowDepthCm: 21 * 2.54,
    observedAt: `${date}T13:00:00.000Z`,
  });
  // Breckenridge and Copper both receive the deduplicated 415:CO:SNTL reading.
  expect(readings.get('epic-breckenridge-co')?.snowDepthCm).toBeCloseTo(22 * 2.54);
  expect(readings.get('ikon-cop')?.snowDepthCm).toBeCloseTo(22 * 2.54);

  // Feed parsing anchors Schweitzer Basin cleanly.
  const szmPair = [blocks.get('ikon-szm'), structuredClone(pair[1])];
  szmPair[1].utc_offset_seconds = schweitzer.utcOffsetHours * 3600;
  const szmFeed = parseOpenMeteoResortPayload(schweitzer, szmPair, readings.get('ikon-szm'));
  expect(szmFeed.sourceLabel).toBe('Open-Meteo + SNOTEL 738');
  expect(szmFeed.openingSnowpack?.anchor?.depthCm).toBeCloseTo(20 * 2.54);
  expect(szmFeed.openingSnowpack?.source).toEqual({
    kind: 'station',
    name: 'Schweitzer Basin SNOTEL',
    observedAt: `${date}T13:00:00.000Z`,
  });

  // Strictly causal journal fallback when live AWDB is completely unavailable.
  const dir = await mkdtemp(join(tmpdir(), 'snotel-fallback-'));
  const journal = openJournal(dir);
  try {
    const station = validationStation(schweitzer);
    const szmBlock = blocks.get('ikon-szm');
    const cutoff = Math.min(nowMs, openingStationCutoff(szmBlock, schweitzer, `${date}T06:15`));
    // Stale (>12h), valid pre-cutoff (4h old), post-cutoff (future obs), and late receipt (received > nowMs).
    saveOpeningDepthInputs(journal, schweitzer, station, [
      { metric: 'depthCm', at: cutoff - 13 * 3600_000, value: 11 },
      { metric: 'depthCm', at: Date.parse(`${date}T10:00:00Z`), value: 58.42 },
    ], new Date(`${date}T10:22:00Z`));
    saveOpeningDepthInputs(journal, schweitzer, station, [
      { metric: 'depthCm', at: Date.parse(`${date}T14:00:00Z`), value: 77 },
    ], new Date(`${date}T14:52:00Z`)); // received AFTER nowMs (14:23Z) -> must not leak!

    const fallback = cachedOpeningDepthReading(journal, schweitzer, szmBlock, nowMs);
    expect(fallback).toMatchObject({
      triplet: '738:ID:SNTL',
      stationName: 'Schweitzer Basin SNOTEL',
      snowDepthCm: 58.42,
      observedAt: `${date}T10:00:00.000Z`,
    });

    // If only stale readings exist (>12h old at cutoff), fallback returns null.
    const lateNow = Date.parse(`${date}T23:00:00Z`);
    const lateBlock = structuredClone(szmBlock);
    lateBlock.current.time = `${date}T15:00`;
    // Cutoff caps at 08:00 local (16:00Z), so 10:00Z is still 6h before 16:00Z — test against next day instead.
    const nextDay = '2025-02-02';
    const nextBlock = structuredClone(szmBlock);
    nextBlock.current.time = `${nextDay}T06:15`;
    expect(cachedOpeningDepthReading(journal, schweitzer, nextBlock, Date.parse(`${nextDay}T14:23:00Z`))).toBeNull();
  } finally {
    journal.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('batches unique SNOTEL triplets during collectStationObservations instead of issuing one request per resort', async () => {
  const feedback = openFeedbackStore(':memory:');
  try {
    const now = new Date('2026-12-07T20:00:00Z');
    const awdbCalls = [];
    const fakeFetch = async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'wcc.sc.egov.usda.gov') {
        const triplets = parsed.searchParams.get('stationTriplets').split(',');
        awdbCalls.push(triplets);
        const body = triplets
          .filter(t => t === '738:ID:SNTL' || t === '380:CO:SNTL')
          .map(triplet => ({
            stationTriplet: triplet,
            data: [
              {
                stationElement: { elementCode: 'SNWD', storedUnitCode: 'in', ordinal: 1, durationName: 'HOURLY' },
                values: [{ date: '2026-12-07 09:00', value: 23, qcFlag: 'V' }],
              },
              {
                stationElement: { elementCode: 'TOBS', storedUnitCode: 'degF', ordinal: 1, durationName: 'HOURLY' },
                values: [{ date: '2026-12-07 09:00', value: 23, qcFlag: 'V' }],
              },
            ],
          }));
        return Response.json(body);
      }
      if (parsed.hostname === 'cdec.water.ca.gov') return Response.json([]);
      if (parsed.hostname === 'www.env.gov.bc.ca') return new Response('Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD\n');
      if (parsed.hostname === 'www.jma.go.jp') return new Response(null, { status: 404 });
      throw new Error('Unexpected URL: ' + url);
    };

    const polls = new Map();
    await collectStationObservations(feedback, now, fakeFetch, (resort, error) => {
      polls.set(resort.id, error ?? null);
    }, undefined, { retryDelayMs: 0 });

    // 31 SNOTEL/SCAN resorts share 26 unique triplets -> 6 batched AWDB requests of <=5 triplets each.
    expect(SNOTEL_BATCH_SIZE).toBe(5);
    expect(awdbCalls.length).toBe(6);
    expect(awdbCalls.every(chunk => chunk.length <= SNOTEL_BATCH_SIZE)).toBe(true);
    expect(awdbCalls.flat().length).toBe(26);
    expect(new Set(awdbCalls.flat()).size).toBe(26);
    expect(polls.get('ikon-szm')).toBeNull();
    expect(polls.get('epic-crested-butte-co')).toBeNull();

    const rows = feedback.prepare(`SELECT resort, station, metric, value FROM station_observations
      WHERE resort IN ('ikon-szm', 'epic-crested-butte-co') ORDER BY resort, metric`).all();
    expect(rows).toEqual([
      { resort: 'epic-crested-butte-co', station: '380:CO:SNTL', metric: 'depthCm', value: 23 * 2.54 },
      { resort: 'epic-crested-butte-co', station: '380:CO:SNTL', metric: 'tempC', value: -5 },
      { resort: 'ikon-szm', station: '738:ID:SNTL', metric: 'depthCm', value: 23 * 2.54 },
      { resort: 'ikon-szm', station: '738:ID:SNTL', metric: 'tempC', value: -5 },
    ]);
  } finally {
    feedback.close();
  }
});

it('recovers from a chunk-level AWDB 504 plus a transient per-triplet 504 via per-station retry', async () => {
  const feedback = openFeedbackStore(':memory:');
  try {
    const now = new Date('2026-12-08T15:00:00Z');
    const seen = new Map();
    const fakeFetch = async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'wcc.sc.egov.usda.gov') {
        const key = parsed.searchParams.get('stationTriplets');
        const triplets = key.split(',');
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        // Simulate chunk 1 (containing 784:CA:SNTL) returning 504 on both batch attempts,
        // and 784:CA:SNTL also returning one transient 504 before succeeding on its retry.
        if (triplets.length > 1 && triplets.includes('784:CA:SNTL')) {
          return new Response('Gateway Timeout', { status: 504 });
        }
        if (key === '784:CA:SNTL' && count === 1) {
          return new Response('Gateway Timeout', { status: 504 });
        }
        return Response.json(triplets.map(triplet => ({
          stationTriplet: triplet,
          data: [
            {
              stationElement: { elementCode: 'SNWD', storedUnitCode: 'in', ordinal: 1, durationName: 'HOURLY' },
              values: [{ date: '2026-12-08 06:00', value: 32, qcFlag: 'V' }],
            },
            {
              stationElement: { elementCode: 'TOBS', storedUnitCode: 'degF', ordinal: 1, durationName: 'HOURLY' },
              values: [{ date: '2026-12-08 06:00', value: 23, qcFlag: 'V' }],
            },
          ],
        })));
      }
      if (parsed.hostname === 'cdec.water.ca.gov') return Response.json([]);
      if (parsed.hostname === 'www.env.gov.bc.ca') return new Response('Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD\n');
      if (parsed.hostname === 'www.jma.go.jp') return new Response(null, { status: 404 });
      throw new Error('Unexpected URL: ' + url);
    };

    const polls = new Map();
    await collectStationObservations(feedback, now, fakeFetch, (resort, error) => {
      polls.set(resort.id, error ?? null);
    }, undefined, { retryDelayMs: 0 });

    // Every SNOTEL resort succeeded with zero poll errors after chunk fallback + single-triplet retry.
    expect([...polls.values()].filter(Boolean)).toHaveLength(0);
    expect(seen.get('784:CA:SNTL')).toBe(2);
  } finally {
    feedback.close();
  }
});

it('handles Eastern SCAN UTC-5 timestamps, CDEC event (:00) filtering, and BC depth/temp-only stations', async () => {
  // 1. Stowe (2041:VT:SCAN) reports in EST (UTC-5): 07:00 EST -> 12:00Z, not 15:00Z.
  const stowe = RESORT_LIST.find(r => r.id === 'epic-stowe-vt');
  const stoweStation = validationStation(stowe);
  expect(stoweStation).toMatchObject({ provider: 'SNOTEL', id: '2041:VT:SCAN', utcOffsetHours: -5 });
  const scanPayload = [{
    stationTriplet: '2041:VT:SCAN',
    data: [
      {
        stationElement: { elementCode: 'SNWD', storedUnitCode: 'in', ordinal: 1, durationName: 'HOURLY' },
        values: [{ date: '2026-12-08 07:00', value: 3, qcFlag: 'V' }],
      },
      {
        stationElement: { elementCode: 'TOBS', storedUnitCode: 'degF', ordinal: 1, durationName: 'HOURLY' },
        values: [{ date: '2026-12-08 07:00', value: 23, qcFlag: 'V' }],
      },
    ],
  }];
  const stoweSamples = parseStationData(stoweStation, scanPayload);
  expect(stoweSamples).toEqual([
    { at: Date.parse('2026-12-08T12:00:00.000Z'), metric: 'depthCm', value: 3 * 2.54 },
    { at: Date.parse('2026-12-08T12:00:00.000Z'), metric: 'tempC', value: -5 },
  ]);
  const stoweBlock = { utc_offset_seconds: -5 * 3600, current: { time: '2026-12-08T07:30' }, hourly: { time: ['2026-12-08T07:30'] } };
  const batch = await fetchSnotelBatchReadings(
    [stowe],
    new Map([[stowe.id, stoweBlock]]),
    async () => Response.json(scanPayload),
    Date.parse('2026-12-08T12:30:00Z'),
    { retryDelayMs: 0 },
  );
  expect(batch.get('epic-stowe-vt')).toMatchObject({
    triplet: '2041:VT:SCAN',
    snowDepthCm: 3 * 2.54,
    observedAt: '2026-12-08T12:00:00.000Z',
  });

  // 2. Snow Valley (CDEC YLP, durCode='E'): builds dur_code=E URL, keeps exact :00 hourly rows, drops :15/:45.
  const snowValley = RESORT_LIST.find(r => r.id === 'ikon-svmr');
  const ylpStation = validationStation(snowValley);
  expect(ylpStation).toMatchObject({ provider: 'CDEC', id: 'YLP', durCode: 'E', depth: true, temperature: true });
  expect(new URL(regionalSnowStationUrl(ylpStation, '2026-12-06', '2026-12-09')).searchParams.get('dur_code')).toBe('E');
  const ylpJson = [
    { stationId: 'YLP', durCode: 'E', SENSOR_NUM: 18, units: 'INCHES', value: 4, obsDate: '2026-12-8 6:00', dataFlag: ' ' },
    { stationId: 'YLP', durCode: 'E', SENSOR_NUM: 18, units: 'INCHES', value: 5, obsDate: '2026-12-8 6:15', dataFlag: ' ' },
    { stationId: 'YLP', durCode: 'E', SENSOR_NUM: 4, units: 'DEG F', value: 23, obsDate: '2026-12-8 6:00', dataFlag: ' ' },
    { stationId: 'YLP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 99, obsDate: '2026-12-8 6:00', dataFlag: ' ' },
  ];
  expect(parseStationData(ylpStation, ylpJson)).toEqual([
    { at: Date.parse('2026-12-08T14:00:00.000Z'), metric: 'depthCm', value: 4 * 2.54 },
    { at: Date.parse('2026-12-08T14:00:00.000Z'), metric: 'tempC', value: -5 },
  ]);
  const svBlock = { utc_offset_seconds: -8 * 3600, current: { time: '2026-12-08T07:00' }, hourly: { time: ['2026-12-08T07:00'] } };
  const ylpAnchor = await fetchRegionalDepthReading(snowValley, svBlock, async () => Response.json(ylpJson), Date.parse('2026-12-08T15:00:00Z'));
  expect(ylpAnchor).toMatchObject({ triplet: 'YLP', snowDepthCm: 4 * 2.54, observedAt: '2026-12-08T14:00:00.000Z' });

  // 3. Fernie (BC 2C09Q depth+temp) and Kicking Horse (BC 2A31P temp-only).
  const fernie = RESORT_LIST.find(r => r.id === 'epic-fernie-alpine-resort-bc');
  const kh = RESORT_LIST.find(r => r.id === 'epic-kicking-horse-bc');
  expect(validationStation(fernie)).toMatchObject({ provider: 'BC Snow Survey', id: '2C09Q', depth: true, temperature: true });
  expect(validationStation(kh)).toMatchObject({ provider: 'BC Snow Survey', id: '2A31P', temperature: true });
  expect(validationStation(kh).depth).toBeUndefined();
  expect(await fetchRegionalDepthReading(kh, svBlock, async () => { throw new Error('should not fetch'); }, Date.now())).toBeNull();

  // 4. Shared CDEC station (YLP across Snow Valley, Snow Summit, Bear Mountain) deduplicates to 1 fetch with transient retry.
  const ylpResorts = ['ikon-svmr', 'ikon-bbm-ss', 'ikon-bbm-bm'].map(id => RESORT_LIST.find(r => r.id === id));
  const sharedCache = new Map();
  let ylpCalls = 0;
  const flakyYlpFetch = async () => {
    ylpCalls += 1;
    if (ylpCalls === 1) throw new Error('fetch failed');
    return Response.json(ylpJson);
  };
  const ylpResults = await Promise.all(
    ylpResorts.map(resort => fetchRegionalDepthReading(
      resort,
      svBlock,
      flakyYlpFetch,
      Date.parse('2026-12-08T15:00:00Z'),
      { cache: sharedCache, retryDelayMs: 0 },
    )),
  );
  // 1 failed attempt + 1 retry shared across all 3 resorts = 2 calls total (not 3–6 parallel bursts).
  expect(ylpCalls).toBe(2);
  for (const reading of ylpResults) {
    expect(reading).toMatchObject({ triplet: 'YLP', snowDepthCm: 4 * 2.54, observedAt: '2026-12-08T14:00:00.000Z' });
  }
});

it('rejects CDEC ultrasonic depth faults contradicting snow-pillow SWE or adjacent negative transducer faults while keeping valid 0 cm readings', () => {
  const june = RESORT_LIST.find(r => r.id === 'june-ca');
  const mhpStation = validationStation(june);
  expect(new URL(regionalSnowStationUrl(mhpStation, '2026-12-15', '2026-12-17')).searchParams.get('SensorNums')).toBe('3,4,18');

  // Reproduces Dec 16 MHP fault: Sensor 3 SWE = 6.24 in (15.85 cm), Sensor 18 emits -184 in (flag N) and midday 0/1 in (blank flag).
  const faultyMhp = [
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 3, units: 'INCHES', value: 6.24, obsDate: '2026-12-16 10:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 3, units: 'INCHES', value: 6.24, obsDate: '2026-12-16 11:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 4, units: 'DEG F', value: 30, obsDate: '2026-12-16 10:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: -184, obsDate: '2026-12-16 9:00', dataFlag: 'N' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 0, obsDate: '2026-12-16 10:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 1, obsDate: '2026-12-16 11:00', dataFlag: ' ' },
  ];
  const parsedFaulty = parseStationData(mhpStation, faultyMhp);
  expect(parsedFaulty.filter(s => s.metric === 'depthCm')).toEqual([]);
  expect(parsedFaulty.filter(s => s.metric === 'tempC')).toEqual([
    { at: Date.parse('2026-12-16T18:00:00.000Z'), metric: 'tempC', value: (30 - 32) * 5 / 9 },
  ]);

  // Adjacent negative fault guard also works without SWE present (e.g. ultrasonic-only station).
  const faultWithoutSwe = [
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: -183, obsDate: '2026-12-16 9:00', dataFlag: 'N' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 1, obsDate: '2026-12-16 11:00', dataFlag: ' ' },
  ];
  expect(parseStationData(mhpStation, faultWithoutSwe)).toEqual([]);

  // Genuine bare-ground 0 cm reading (SWE = 0, no negative ultrasonic fault, -9999 missing sentinel ignored) is preserved.
  const bareGround = [
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 3, units: 'INCHES', value: 0, obsDate: '2026-11-01 10:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: -9999, obsDate: '2026-11-01 9:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 0, obsDate: '2026-11-01 10:00', dataFlag: ' ' },
  ];
  expect(parseStationData(mhpStation, bareGround)).toEqual([
    { at: Date.parse('2026-11-01T18:00:00.000Z'), metric: 'depthCm', value: 0 },
  ]);

  // Genuine deep snowpack reading (depth 18 in = 45.72 cm >= SWE 6.24 in = 15.85 cm) is preserved.
  const healthySnowpack = [
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 3, units: 'INCHES', value: 6.24, obsDate: '2026-12-04 10:00', dataFlag: ' ' },
    { stationId: 'MHP', durCode: 'H', SENSOR_NUM: 18, units: 'INCHES', value: 18, obsDate: '2026-12-04 10:00', dataFlag: ' ' },
  ];
  expect(parseStationData(mhpStation, healthySnowpack)).toEqual([
    { at: Date.parse('2026-12-04T18:00:00.000Z'), metric: 'depthCm', value: 18 * 2.54 },
  ]);
});

it('sends polite AWDB headers, retries transient 403/404 gateway hiccups, and does not retry permanent 400 errors', async () => {
  const heavenly = RESORT_LIST.find(r => r.id === 'heavenly-tahoe');
  const block = { utc_offset_seconds: -8 * 3600, current: { time: '2026-12-17T07:00' }, hourly: { time: ['2026-12-17T07:00'] } };
  const blocks = new Map([[heavenly.id, block]]);
  const seenHeaders = [];
  let calls = 0;
  const flakyGateway = async (_url, init) => {
    calls += 1;
    seenHeaders.push(init?.headers);
    if (calls === 1) return new Response('Forbidden', { status: 403 });
    return Response.json([{
      stationTriplet: heavenly.snotelTriplet,
      data: [{
        stationElement: { elementCode: 'SNWD', ordinal: 1, durationName: 'HOURLY', storedUnitCode: 'in' },
        values: [{ date: '2026-12-17 06:00', value: 16, qcFlag: 'V' }],
      }],
    }]);
  };
  const recovered = await fetchSnotelBatchReadings(
    [heavenly],
    blocks,
    flakyGateway,
    Date.parse('2026-12-17T15:00:00Z'),
    { retries: 1, retryDelayMs: 0, pacingDelayMs: 0 },
  );
  expect(calls).toBe(2);
  expect(seenHeaders[0]?.['User-Agent']).toContain('snow-on-the-slopes');
  expect(seenHeaders[0]?.Accept).toBe('application/json');
  expect(recovered.get(heavenly.id)).toMatchObject({ snowDepthCm: 16 * 2.54 });

  // Permanent HTTP 400 fails immediately without retrying or redundantly re-fetching a 1-triplet chunk.
  let badCalls = 0;
  const badRequest = async () => {
    badCalls += 1;
    return new Response('Bad Request', { status: 400 });
  };
  const failed = await fetchSnotelBatchReadings(
    [heavenly],
    blocks,
    badRequest,
    Date.parse('2026-12-17T15:00:00Z'),
    { retries: 2, retryDelayMs: 0, pacingDelayMs: 0 },
  );
  expect(failed.size).toBe(0);
  expect(badCalls).toBe(1);
});

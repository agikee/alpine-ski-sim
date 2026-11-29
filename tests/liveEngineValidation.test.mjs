import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { parseStationData, storeStationSamples, validationStation } from '../server/station-observations.mjs';
import { saveForecast } from '../server/capture-forecasts.mjs';
import { engineValidationReport } from '../server/engine-validation.mjs';
import { getResortProfile, RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { resortClock } from '../src/sim/trailReports.ts';

const station = id => validationStation(getResortProfile(id));

it('reads only supported, correctly identified, hourly measurements in physical units', () => {
  for (const resort of RESORT_LIST) {
    const manifest = JSON.parse(readFileSync('config/resorts/' + resort.id + '.json', 'utf8'));
    const configured = validationStation(resort);
    if (manifest.station) expect(configured, resort.id).toMatchObject(manifest.station);
    else expect(configured, resort.id).toBeUndefined();
  }
  const nr = station('heavenly-tahoe');
  const el = { durationName: 'HOURLY', elementCode: 'SNWD', storedUnitCode: 'in', ordinal: 1 };
  expect(parseStationData(nr, [{ stationTriplet: nr.id, data: [{ stationElement: el, values: [
    { date: '2026-02-30 09:00', value: 10 }, { date: '2026-04-12 24:00', value: 10 },
    { date: '2026-04-12 09:10', value: 10 }, { date:null, value:5 },
    { date: '2026-04-12 09:00', value: 10, qcFlag: 'V' }, { date: '2026-04-12 10:00', value: 300, qcFlag: 'S' },
  ] }] }])).toEqual([{ at: Date.parse('2026-04-12T17:00Z'), metric: 'depthCm', value: 25.4 }]);
  const june = station('june-ca');
  const cdec = { stationId: june.id, obsDate: '2026-04-12 9:00', durCode: 'H', SENSOR_NUM: 4, value: 32, units: 'DEG F', dataFlag: ' ' };
  expect(parseStationData(june, [cdec, { ...cdec, value: -9999 }, { ...cdec, dataFlag: 'B' }]))
    .toEqual([{ at: Date.parse('2026-04-12T17:00Z'), metric: 'tempC', value: 0 }]);
  const cypress = station('cypress-bc');
  const csv = 'Location ID,Elevation,DateTime,SD,Unit_SD,Grade_SD\n' +
    '3A30P,1215,2026-11-23T16:00:00+00:00,0,cm,Undefined\n' +
    '3A30P,1215,2026-11-23T16:00:00,35,cm,Good\n' +
    '3A30P,1215,2026-02-30T16:00:00Z,35,cm,Good\n' +
    '3A30P,1215,2026-11-23T16:15:00+00:00,10,cm,Good\n' +
    '3A30P,1215,2026-11-23T17:00:00+00:00,,cm,Good\n' +
    '3A30P,1215,2026-11-23T18:00:00+00:00,30,cm,Invalid';
  expect(parseStationData(cypress, csv)).toEqual([{ at: Date.parse('2026-11-23T16:00Z'), metric: 'depthCm', value: 0 }]);
  const jma = { prefNumber: 16, observationNumber: 217, temp: [-2, 0], snow: [50, 0] };
  expect(parseStationData(station('niseko-jp'), { '20261123080000': jma, '20261123081000': jma,
    '20261123090000': { ...jma, temp: [2, 1] }, '20261123100000': { ...jma, observationNumber: 281 } }))
    .toEqual([{ at: Date.parse('2026-11-22T23:00Z'), metric: 'tempC', value: -2 }]);
  expect(resortClock('bc_coast', new Date('2025-11-23T16:00Z')).hour).toBe(8);
  expect(resortClock('bc_coast', new Date('2026-11-23T16:00Z')).hour).toBe(9);
});

it('compares later independent readings with the first issued forecast per resort, metric and model', async () => {
  const db = openFeedbackStore(':memory:');
  try {
    const day = JSON.parse(gunzipSync(readFileSync('tests/fixtures/palisades-tahoe-conditions.json.gz'))).days[0];
    const resort = getResortProfile('palisades-tahoe');
    const sector = await loadResortSectorTerrain(resort.id);
    const issue = new Date(day.date + 'T16:30:00Z'); // 08:30 PST
    const feed = { ...parseOpenMeteoResortPayload(resort, day.archivePair), fetchedAtMs: +issue };
    await saveForecast(db, resort, sector, { ...feed, forecastDate: '2099-01-01' }, issue);
    expect(db.prepare('SELECT count(*) n FROM station_forecasts').get().n).toBe(0);
    await saveForecast(db, resort, sector, feed, issue);
    const getForecast = () => db.prepare("SELECT * FROM station_forecasts WHERE hour=9 AND metric='depthCm'").get();
    const first = getForecast();
    expect(first.issuedAt).toBe(issue.toISOString());
    await saveForecast(db, resort, sector, { ...feed, hourlySlots: feed.hourlySlots.map(s => ({ ...s, baseSnowDepthCm: 5 })) }, new Date(+issue + 60000));
    expect(getForecast()).toEqual(first);
    const ref = station(resort.id);
    const at = Date.parse(day.date + 'T17:00:00Z');
    const samples = [{ at, metric: 'depthCm', value: first.value + 3 }];
    expect(await storeStationSamples(db, resort, ref, samples, issue)).toBe(0);
    expect(await storeStationSamples(db, resort, ref, samples, new Date(at))).toBe(1);
    expect(await storeStationSamples(db, resort, ref, samples, new Date(at))).toBe(0);
    const other = getResortProfile('kirkwood-tahoe');
    await storeStationSamples(db, other, station(other.id), [{ at, metric: 'tempC', value: -2 }], new Date(at));
    const result = (await engineValidationReport(db)).find(r => r.resort === resort.id);
    expect(result.stationScores.find(r => r.metric === 'depthCm')).toMatchObject({ matchedDays: 1, matched: 1, issued: 8, model: first.model, mae: 3, bias: -3 });
    expect(result.stationScores.find(r => r.metric === 'tempC')).toMatchObject({ matched: 0, mae: null, bias: null });
    expect(result.trailSurfaces.matchedHours).toBe(0);
  } finally { db.close(); }
});

it('archives only the supported metrics for each Canadian and Japanese station before first chair', async () => {
  const day = JSON.parse(gunzipSync(readFileSync('tests/fixtures/heavenlyConditionsValidation.json.gz'))).days[0];
  const db = openFeedbackStore(':memory:');
  try {
    for (const [id, offset, metrics] of [
      ['cypress-bc', '-08:00', ['depthCm']], ['whistler-bc', '-08:00', ['depthCm', 'tempC']],
      ['niseko-jp', '+09:00', ['tempC']], ['rusutsu-jp', '+09:00', ['tempC']],
      ['furano-jp', '+09:00', ['tempC']], ['zao-onsen-jp', '+09:00', []],
    ]) {
      const resort = getResortProfile(id);
      const sector = await loadResortSectorTerrain(id);
      const issue = new Date(day.date + 'T06:15:00' + offset);
      const weather = day.archivePair.map(block => ({ ...block, current: { ...block.current, time: day.date + 'T06:00' } }));
      const feed = { ...parseOpenMeteoResortPayload(resort, weather), fetchedAtMs: +issue };
      await saveForecast(db, resort, sector, feed, issue);
      const scores = (await engineValidationReport(db)).find(r => r.resort === id).stationScores;
      expect(scores.map(s => s.metric)).toEqual(metrics);
      expect(scores.every(s => s.issued === 9 && s.matched === 0)).toBe(true);
    }
  } finally { db.close(); }
});

import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { projectedOpeningDepth, correctedDepth } from '../src/sim/openingDepth.ts';
import { openingDepthDescription } from '../src/sim/forecastTrust.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { captureDepthShadow, depthShadowReport, saveOpeningDepthInputs, juneStationTrial } from '../server/station-depth-shadow.mjs';
import { scoringStation } from '../server/engine-validation.mjs';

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

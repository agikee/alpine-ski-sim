import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { openJournal, saveOpeningDepthInputs } from '../server/opening-journal.mjs';
import { japanDepthSites, japanDepthVersion, japanPointDepth, collectJapanDepthInputs } from '../server/japan-depth-trial.mjs';
import { captureDepthShadow, depthShadowReport, daytimeDepthVersion } from '../server/station-depth-shadow.mjs';
import { validationStation } from '../server/station-observations.mjs';

const niseko = RESORT_REGISTRY['niseko-jp'], furano = RESORT_REGISTRY['furano-jp'];
const site = japanDepthSites[niseko.id];
const hourMs = 3600000;
const stationRow = (id, snow) => ({ prefNumber: Number(id.slice(0, 2)), observationNumber: Number(id.slice(2)), snow });
const sample = (at, value) => ({ at, value, metric: 'depthCm' });

it('reads only unflagged on-hour snow from the requested JMA station and block, including zero', async () => {
  const row = snow => stationRow(site.id, snow);
  const request = async () => Response.json({
    '20261128060000': { ...row([0, 0]), temp: [12, 1] }, '20261128070000': row([25, 1]),
    '20261128071000': row([45, 0]), '20261128080000': stationRow(site.nearby.id, [18, 0]),
    '20261128090000': row([52, 0]),
  });
  expect(await japanPointDepth(site, '20261128_06', request)).toEqual([sample(Date.parse('2026-11-28T06:00:00+09:00'), 0)]);
  expect(await japanPointDepth(site, '20261128_06', async () => new Response(null, { status: 404 }))).toBeNull();
});

it('retains successful sites when a point feed fails and preserves the first receipt on retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ski-jma-')), journal = openJournal(dir);
  const time = Date.parse('2026-11-28T07:30:00+09:00');
  let recovered = false;
  const request = async url => {
    if (url.includes('/map/')) return new Response(null, { status: 404 });
    const [, id, block] = url.match(/point\/(\d+)\/(\d{8}_\d{2})\.json$/);
    if (id === site.id && !recovered) return new Response(null, { status: 503 });
    if (block !== '20261128_06') return new Response(null, { status: 404 });
    return Response.json({ '20261128070000': stationRow(id, [recovered ? 25 : 0, 0]),
      '20261128080000': stationRow(id, [12, 0]) });
  };
  try {
    await expect(collectJapanDepthInputs(journal, { clock: () => new Date(time), request })).rejects.toThrow('503');
    expect(journal.prepare('SELECT count(*) n FROM depth_inputs').get().n).toBe(3);
    recovered = true;
    await collectJapanDepthInputs(journal, { clock: () => new Date(time + 60000), request });
    expect(journal.prepare('SELECT count(*) n FROM depth_inputs').get().n).toBe(4);
    expect(journal.prepare('SELECT received,depth FROM depth_inputs WHERE station=?').get(site.nearby.id)).toEqual({ received: time, depth: 0 });
  } finally { journal.close(); await rm(dir, { recursive: true, force: true }); }
});

it('fills point gaps for all four sites from one hourly map, rejecting flagged or missing depths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ski-jma-')), journal = openJournal(dir);
  const time = Date.parse('2026-11-28T09:30:00+09:00');
  const maps = [];
  const request = async url => {
    if (url.includes('/point/')) return Response.json({});
    maps.push(url);
    if (!url.endsWith('/20261128090000.json')) return new Response(null, { status: 404 });
    return Response.json({ '16286': { snow: [3, 0] }, '16217': { snow: [0, 0] },
      '12626': { snow: [99, 1] }, '12691': { snow: [null, 0] } });
  };
  try {
    await collectJapanDepthInputs(journal, { clock: () => new Date(time), request });
    expect(maps).toHaveLength(2);
    expect(journal.prepare('SELECT station,depth FROM depth_inputs ORDER BY station').all()).toEqual([
      { station: '16217', depth: 0 }, { station: '16286', depth: 3 },
    ]);
  } finally { journal.close(); await rm(dir, { recursive: true, force: true }); }
});

it('freezes future Japan station forecasts, requires a pre-opening receipt for the anchor and scores as of receipt time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ski-jma-')), journal = openJournal(dir);
  const { days } = JSON.parse(gunzipSync(await readFile(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
  const day = days[0], seven = Date.parse(day.date + 'T07:00:00+09:00');
  const issued = new Date(seven + 6 * hourMs + 5 * 60000);
  try {
    for (const resort of [niseko, furano]) {
      const source = japanDepthSites[resort.id];
      const feed = parseOpenMeteoResortPayload(resort, day.archivePair);
      Object.assign(feed, { fetchedAtMs: +issued, publication: { revision: 'first' } });
      saveOpeningDepthInputs(journal, resort, source, [sample(seven, 12)], new Date(seven + (resort === niseko ? 5 : 65) * 60000));
      expect(await captureDepthShadow(journal, resort, feed, +issued, seven + hourMs, () => issued)).toBe(3);
      feed.publication.revision = 'later';
      expect(await captureDepthShadow(journal, resort, feed, +issued, seven + hourMs, () => issued)).toBe(0);
      expect(validationStation(resort).depth).toBeFalsy();
    }
    const target = seven + 7 * hourMs;
    saveOpeningDepthInputs(journal, niseko, site, [sample(target, 0)], new Date(target + 60000));
    saveOpeningDepthInputs(journal, niseko, site.nearby, [sample(target, 4)], new Date(target + 120000));
    const options = { experiment: japanDepthVersion, trial: { firstDate: day.date, lastDate: day.date, members: [niseko, furano] } };
    const report = async at => (await depthShadowReport(journal, null, new Date(at), options)).resorts;
    expect((await report(target))[0]).toMatchObject({ issued: 3, matched: 0, meanGaugeDifferenceCm: null });
    expect((await report(target + 60000))[0]).toMatchObject({ matched: 1, pairedGaugeHours: 0 });
    const [n, f] = await report(target + 120000);
    expect(n).toMatchObject({ matched: 1, stationAnchored: 1, withOpeningInput: { matched: 1, persistence: 12 }, pairedGaugeHours: 1,
      meanGaugeDifferenceCm: 4, byDate: [{ input: { revision: 'first', observed: seven } }] });
    expect(f).toMatchObject({ matched: 0, withOpeningInput: { matched: 0, candidate: null }, byDate: [{ input: { observed: null, received: null } }] });
    for (const db of [null,{ query:async () => { throw new Error('Connection lost'); } }]) {
      const partial = await depthShadowReport(journal,db,new Date(target+120000),{...options,experiment:daytimeDepthVersion});
      expect(partial.status).toBe('partial');
      expect(partial.resorts[0]).toMatchObject({observationsAvailable:true,paired:{hours:1,persistence:12}});
    }
    // A same-hour issue must never score even if both gauges are available.
    journal.prepare('UPDATE depth_shadow SET issuedAt=? WHERE resort=? AND hour=14').run(new Date(target).toISOString(), niseko.id);
    expect((await report(target + 120000))[0].matched).toBe(0);
  } finally { journal.close(); await rm(dir, { recursive: true, force: true }); }
});

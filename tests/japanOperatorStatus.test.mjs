import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { publishedAccuracyCoverage } from '../server/accuracy-coverage.mjs';
import { dailyScorecard } from '../server/daily-scorecard.mjs';
import { dailyValidation } from '../server/daily-validation.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { openJournal, recordOperationsStatus } from '../server/opening-journal.mjs';
import { fetchResortOperations, parseResortOperations } from '../server/resort-operations.mjs';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { importedResorts, resortStatusPage } from '../src/sim/resorts/importedResorts.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

const cleanup = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

function rusutsuFixture(updateSec, overrides = {}) {
  return {
    other: { update: String(updateSec), info: null },
    lift: [
      { k: 'ig', nm: 'イゾラゴンドラ', stat: '運転中', sh: '9', sm: '15', eh: '15', em: '30', remark: '' },
      { k: 'i2q', nm: 'イゾラ第2クワッド', stat: '減速運転', sh: '9', sm: '25', eh: '15', em: '15', remark: '' },
      { k: 'i5p', nm: 'イゾラ第5ペアリフト', stat: '待機調査中', sh: '0', sm: '0', eh: '0', em: '0', remark: '' },
      { k: 'w1q', nm: 'ウエスト第1クワッド', stat: '運行待ち', sh: '9', sm: '0', eh: '15', em: '45', remark: '' },
      { k: 'wg', nm: '羊蹄ゴンドラ', stat: '運休/本日営業終了', sh: '0', sm: '0', eh: '0', em: '0', remark: '' },
      { k: 'e1p', nm: 'イースト第1ペアリフト', stat: '未定義状態', sh: '0', sm: '0', eh: '0', em: '0', remark: '' },
    ],
    trail: {
      isola: [
        { k: 'mi-igu', nm: 'イゾラグランコース - 上部', stat: 'オープン', lv: '中級', remark: null },
        { k: 'mi-igm', nm: 'イゾラグランコース - 中部', stat: 'オープン', lv: '中級', remark: null },
        { k: 'mi-igl', nm: 'イゾラグランコース - 下部', stat: 'オープン', lv: '中級', remark: null },
        { k: 'mi-fu', nm: 'フリコ沢コース - 上部', stat: 'オープン', lv: '初級', remark: null },
        { k: 'mi-fm', nm: 'フリコ沢コース - 中部', stat: 'クローズ', lv: '初級', remark: null },
        { k: 'mi-fl', nm: 'フリコ沢コース - 下部', stat: 'オープン', lv: '初級', remark: null },
        { k: 'mi-igb', nm: 'イゾラグラン迂回コース', stat: '一部規制あり', lv: '初級', remark: null },
        { k: 'mi-isb', nm: 'イゾラ山頂迂回コース', stat: 'オープン', lv: '初級', remark: null },
        { k: 'mi-ia', nm: 'イゾラAコース', stat: '不明', lv: '上級', remark: null },
      ],
      east: [
        { k: 'em-ab', nm: 'アクロスBコース', stat: 'クローズ', lv: '上級', remark: null },
      ],
      west: [
        { k: 'wm-fm', nm: 'ファミリーコース', stat: 'オープン', lv: '初級', remark: null },
      ],
      spark: [
        { k: 'sp-fp', nm: 'フリーダムパーク', stat: 'クローズ', lv: '初級', remark: null },
      ],
      kpark: [
        { k: 'kp-csp', nm: 'サムライキッズパーク', stat: 'オープン', lv: '初級', remark: null },
      ],
      parking: [
        { k: 'p-emp', nm: 'イーストMt. 駐車場', stat: 'オープン', lv: '', remark: null },
      ],
      trail: [
        { k: 'rt-vp', nm: 'ビュールート', stat: 'オープン', lv: '', remark: null },
      ],
    },
    ...overrides,
  };
}

describe('Japan operator status sources', () => {
  it('parses fresh Rusutsu lift and trail status, aggregates zoned runs, and rejects stale or undated feeds', async () => {
    const resort = getResortProfile('rusutsu-jp');
    const config = importedResorts['rusutsu-jp'].operations;
    const sector = await loadResortSectorTerrain('rusutsu-jp');
    const now = new Date('2026-12-06T01:30:00Z'); // 10:30 JST
    const freshSec = Math.floor((+now - 10 * 60_000) / 1000); // 10:20 JST
    const parsed = parseResortOperations(rusutsuFixture(freshSec), config, resort, sector, now);

    expect(parsed).not.toBeNull();
    expect(parsed.date).toBe('2026-12-06');
    expect(parsed.hour).toBe(10);
    expect(parsed.observedAt).toBe(new Date(freshSec * 1000).toISOString());
    expect(parsed.lift).toBe('open');
    expect(parsed.hours).toEqual({ open: 9.25, close: 15.5 });
    expect(parsed.lifts).toEqual({
      'Isola Gondola': 'open',
      'Isola No2 Quad': 'open',
      'Isola No5 Pair Lift': 'closed',
    });
    expect(parsed.groomed).toEqual({});
    // Isola Grand has all 3 zones open; Furikozawa has middle zone closed; Isola Grand Bypass is restricted (hold -> closed on sector).
    const idOf = name => sector.trailSummaries.find(t => t.name === name).id;
    expect(parsed.trails[idOf('Isola Grand')]).toBe('open');
    expect(parsed.trails[idOf('Furikozawa')]).toBe('closed');
    expect(parsed.trails[idOf('Isola Grand Bypass')]).toBe('closed');
    expect(parsed.trails[idOf('Isola Top Bypass')]).toBe('open');
    expect(parsed.trails[idOf('Across B')]).toBe('closed');
    expect(parsed.trails[idOf('Isola-A')]).toBeUndefined();

    // Atlas preserves hold status and excludes kpark/parking/summer trails and unknown statuses.
    expect(parsed.atlas.lifts).toMatchObject({
      isolagondola: 'open',
      isolano2quad: 'open',
      isolano5pairlift: 'hold',
      westno1quad: 'hold',
      westgondola: 'closed',
    });
    expect(parsed.atlas.lifts.eastno1pairlift).toBeUndefined();
    expect(parsed.atlas.trails).toMatchObject({
      isolagrand: 'open',
      furikozawa: 'closed',
      isolagrandbypass: 'hold',
      isolatopbypass: 'open',
      family: 'open',
      freedompark: 'closed',
    });
    expect(parsed.atlas.trails.isolaa).toBeUndefined();
    expect(parsed.atlas.trails.samuraikidspark).toBeUndefined();
    expect(parsed.atlas.trails.eastmtparking).toBeUndefined();
    expect(parsed.atlas.trails.viewroute).toBeUndefined();

    // Accuracy coverage reports configured provider and matched atlas counts.
    const network = JSON.parse(readFileSync('public/resort-networks/rusutsu-jp.json', 'utf8'));
    const feed = { resortId: resort.id, fetchedAtMs: +now, localTimeIso: '2026-12-06T10:00',
      forecastDate: '2026-12-06', completeForecast: true, operations: parsed };
    const cov = publishedAccuracyCoverage(resort, network, feed, now);
    expect(cov.operations.configuredProvider).toBe('rusutsu');
    expect(cov.operations.state).toBe('current');
    expect(cov.operations.lifts.withStatus).toBeGreaterThanOrEqual(5);
    expect(cov.operations.trails.withStatus).toBeGreaterThanOrEqual(6);

    // Reject stale (> 60m), future, wrong local JST date, missing/invalid update timestamps.
    expect(parseResortOperations(rusutsuFixture(Math.floor((+now - 3_600_001) / 1000)), config, resort, sector, now)).toBeNull();
    expect(parseResortOperations(rusutsuFixture(Math.floor((+now + 60_000) / 1000)), config, resort, sector, now)).toBeNull();
    // 00:05 JST vs 23:55 JST previous day (only 10m old, but prior local JST date).
    const earlyMorning = new Date('2026-12-05T15:05:00Z'); // 2026-12-06 00:05 JST
    const prevNightSec = Math.floor(Date.parse('2026-12-05T14:55:00Z') / 1000); // 2026-12-05 23:55 JST
    expect(parseResortOperations(rusutsuFixture(prevNightSec), config, resort, sector, earlyMorning)).toBeNull();
    expect(parseResortOperations(rusutsuFixture(''), config, resort, sector, now)).toBeNull();
    expect(parseResortOperations(rusutsuFixture('not-a-timestamp'), config, resort, sector, now)).toBeNull();
  });

  it('parses per-item fresh Niseko Yukiyama rows without refreshing stale items or fabricating grooming', async () => {
    const resort = getResortProfile('niseko-jp');
    const config = importedResorts['niseko-jp'].operations;
    const sector = await loadResortSectorTerrain('niseko-jp');
    const now = new Date('2026-12-06T06:25:00Z'); // 15:25 JST
    const freshA = '2026-12-06T06:10:50.000000Z'; // 15:10:50 JST (14m old)
    const freshB = '2026-12-06T06:00:00.000000Z'; // 15:00:00 JST (25m old)
    const stale = '2026-12-06T02:29:54.000000Z'; // 11:29:54 JST (>3h old)
    const prevDay = '2026-12-05T09:07:10.000000Z';
    const raw = {
      lifts: [
        { id: 250, name: 'Ace Gondola - 10 Person', status: 'OPERATION_SLOWED', start_time: '8:30', end_time: '16:30', groomed: 'なし', updateDate: freshA },
        { id: 251, name: 'King Gondola - 8 Person', status: 'OPERATING', start_time: '8:30', end_time: '16:30', groomed: 'なし', updateDate: stale },
        { id: 252, name: 'King Holiday Pair Lift', status: 'STANDBY', start_time: '8:30', end_time: '16:30', groomed: 'なし', updateDate: freshB },
        { id: 1315, name: 'Annupuri Gondola', status: 'TODAY_CLOSED', start_time: '8:30', end_time: '15:00', groomed: 'なし', updateDate: prevDay },
        { id: 999, name: 'Future Chair', status: 'OPERATING', start_time: '8:30', end_time: '16:00', updateDate: '2026-12-06T06:30:00Z' },
        { id: 998, name: 'Unzoned Chair', status: 'OPERATING', start_time: '8:30', end_time: '16:00', updateDate: '2026-12-06T15:15:00' },
        { id: 997, name: 'Unknown Status Chair', status: 'MYSTERY', start_time: '8:30', end_time: '16:00', updateDate: freshA },
      ],
      courses: [
        { id: 1, name: 'Super', status: 'OPEN', groomed: 'あり', updateDate: freshA },
        { id: 2, name: 'Sennoki', status: 'OPEN', groomed: 'あり', updateDate: freshB },
        { id: 3, name: 'Kokutai', status: 'OPEN', groomed: 'あり', updateDate: freshA },
        { id: 4, name: 'Dai-ni no kabe', status: 'CLOSED', groomed: 'なし', updateDate: freshA },
        { id: 5, name: 'Alpen', status: 'OPEN', groomed: 'あり', updateDate: stale },
        { id: 6, name: '', status: 'OPEN', groomed: 'あり', updateDate: freshA },
      ],
    };

    const parsed = parseResortOperations(raw, config, resort, sector, now);
    expect(parsed).not.toBeNull();
    expect(parsed.date).toBe('2026-12-06');
    expect(parsed.observedAt).toBe('2026-12-06T06:00:00.000Z');
    expect(parsed.lift).toBe('open');
    expect(parsed.hours).toEqual({ open: 8.5, close: 16.5 });
    expect(parsed.lifts).toEqual({ 'Ace Gondola': 'open', 'King Holiday Pair #1': 'closed' });
    expect(parsed.groomed).toEqual({});

    const idOf = name => sector.trailSummaries.find(t => t.name === name).id;
    expect(parsed.trails[idOf('Super to Sennoki')]).toBe('open');
    expect(parsed.trails[idOf('Kokutai & Ni-Kabe')]).toBe('closed');
    expect(parsed.trails[idOf('Alpen')]).toBeUndefined();

    // Stale King Gondola, previous-day Annupuri Gondola, future, unzoned, unknown, and empty-name rows are excluded.
    expect(parsed.atlas.lifts).toMatchObject({ acegondola: 'open', kingholidaypair1: 'hold' });
    expect(parsed.atlas.lifts.kinggondola).toBeUndefined();
    expect(parsed.atlas.lifts.nisekoannupurigondola).toBeUndefined();
    expect(parsed.atlas.lifts.futurechair).toBeUndefined();
    expect(parsed.atlas.lifts.unzonedchair).toBeUndefined();
    expect(parsed.atlas.lifts.unknownstatuschair).toBeUndefined();
    expect(parsed.atlas.trails.alpen).toBeUndefined();
    expect(parsed.atlas.trails.supertosennoki).toBe('open');

    // If one leg of a composite trail is stale, the composite trail must remain unverified (neither open nor closed).
    raw.courses[1].updateDate = stale;
    const partial = parseResortOperations(raw, config, resort, sector, now);
    expect(partial.trails[idOf('Super to Sennoki')]).toBeUndefined();
    expect(partial.atlas.trails.supertosennoki).toBeUndefined();

    // If every item is stale, the entire feed returns null.
    expect(parseResortOperations(raw, config, resort, sector, new Date(+now + 2 * 3_600_000))).toBeNull();
  });

  it('fetches all four Niseko Yukiyama areas in parallel and tolerates a single-area HTTP error', async () => {
    const resort = getResortProfile('niseko-jp');
    const now = new Date('2026-12-06T06:20:00Z'); // 15:20 JST
    const requested = [];
    const mockFetch = async url => {
      requested.push(url);
      const parsedUrl = new URL(url);
      const areaId = parsedUrl.searchParams.get('skiareaId');
      const type = parsedUrl.searchParams.get('facilityType');
      if (areaId === '393') return new Response('unavailable', { status: 503 });
      if (areaId === '390' && type === 'lift') {
        return Response.json({ results: [{ id: 250, name: 'Ace Gondola - 10 Person', status: 'OPERATING', start_time: '8:30', end_time: '16:30', updateDate: '2026-12-06T06:10:00Z' }] });
      }
      return Response.json({ results: [] });
    };
    const obs = await fetchResortOperations(resort, now, mockFetch);
    expect(requested).toHaveLength(8);
    expect(obs).toMatchObject({ resortId: 'niseko-jp', lift: 'open', lifts: { 'Ace Gondola': 'open' } });
  });

  it('provides verified official status page links for all four Japan resorts while keeping Furano and Zao unverified', async () => {
    expect(resortStatusPage('niseko-jp')).toBe('https://www.niseko.ne.jp/en/niseko-lift-status/');
    expect(resortStatusPage('rusutsu-jp')).toBe('https://rusutsu.com/en/lift-and-trail-status/');
    expect(resortStatusPage('furano-jp')).toBe('https://furapuri.com/ski/');
    expect(resortStatusPage('zao-onsen-jp')).toBe('https://zaomountainresort.com/ropeway-lift-information/');

    expect(importedResorts['furano-jp'].operations).toBeUndefined();
    expect(importedResorts['zao-onsen-jp'].operations).toBeUndefined();

    const now = new Date('2026-12-06T01:30:00Z'); // 10:30 JST
    let fetched = 0;
    const guardFetch = async () => { fetched++; return Response.json({}); };
    expect(await fetchResortOperations(getResortProfile('furano-jp'), now, guardFetch)).toBeNull();
    expect(await fetchResortOperations(getResortProfile('zao-onsen-jp'), now, guardFetch)).toBeNull();
    expect(fetched).toBe(0);
  });

  it('records Japan operator status coverage in the daily validator and scorecard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ski-jp-ops-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const now = new Date('2026-12-06T01:30:00Z'); // 10:30 JST
    const journal = openJournal(dir, now);
    cleanup.push(() => journal.close());
    const feedback = openFeedbackStore(':memory:');
    cleanup.push(() => feedback.close());

    const rusutsu = getResortProfile('rusutsu-jp');
    const niseko = getResortProfile('niseko-jp');
    const furano = getResortProfile('furano-jp');
    const zao = getResortProfile('zao-onsen-jp');

    const sector = await loadResortSectorTerrain('rusutsu-jp');
    const freshSec = Math.floor((+now - 5 * 60_000) / 1000);
    const ops = parseResortOperations(rusutsuFixture(freshSec), importedResorts['rusutsu-jp'].operations, rusutsu, sector, now);
    recordOperationsStatus(journal, rusutsu, ops, now);
    // A subsequent failed ski-hour poll must not erase an already observed day's proof.
    recordOperationsStatus(journal, rusutsu, null, new Date(+now + 10 * 60_000));
    recordOperationsStatus(journal, niseko, null, now);
    recordOperationsStatus(journal, furano, null, now);

    const report = await dailyValidation(journal, feedback, now, [rusutsu, niseko, furano, zao]);
    const byId = Object.fromEntries(report.resorts.map(r => [r.resort, r.operations]));
    expect(byId['rusutsu-jp']).toMatchObject({
      configuredProvider: 'rusutsu',
      statusPageUrl: 'https://rusutsu.com/en/lift-and-trail-status/',
      state: 'observed',
      primaryLift: 'open',
      attempts: 2,
    });
    expect(byId['rusutsu-jp'].matchedLifts).toBeGreaterThanOrEqual(5);
    expect(byId['rusutsu-jp'].matchedTrails).toBeGreaterThanOrEqual(6);
    expect(byId['niseko-jp']).toMatchObject({
      configuredProvider: 'yukiyama',
      statusPageUrl: 'https://www.niseko.ne.jp/en/niseko-lift-status/',
      state: 'unverified',
      attempts: 1,
    });
    expect(byId['furano-jp']).toMatchObject({
      configuredProvider: null,
      statusPageUrl: 'https://furapuri.com/ski/',
      state: 'unverified',
    });
    expect(byId['zao-onsen-jp']).toMatchObject({
      configuredProvider: null,
      statusPageUrl: 'https://zaomountainresort.com/ropeway-lift-information/',
      state: 'unverified',
    });

    const markdown = dailyScorecard(report);
    expect(markdown).toContain('## Operator lift and trail status');
    expect(markdown).toContain('| Rusutsu Resort | 2026-12-06 | rusutsu | observed |');
    expect(markdown).toContain('| Niseko United | 2026-12-06 | yukiyama | unverified |');
    expect(markdown).toContain('| Furano Ski Resort | 2026-12-06 | link-only | unverified (status link) |');
    expect(markdown).toContain('| Zao Onsen Ski Resort | 2026-12-06 | link-only | unverified (status link) |');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { dailyValidation, fixedTrialComparison } from '../server/daily-validation.mjs';
import { dailyScorecard } from '../server/daily-scorecard.mjs';
import { lapseAdjustTempC } from '../server/nws-weather-shadow.mjs';
import {
  JMA_USER_AGENT,
  JP_JMA_SITES,
  collectJmaWeatherShadow,
  jmaWeatherShadowReport,
  jpStationResorts,
  normalizeJmaPrecipPhase,
  parseJmaOfficeForecast,
} from '../server/jma-weather-shadow.mjs';

const cleanup = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function createTempStores(at = new Date('2026-12-08T08:00:00Z')) {
  const dir = mkdtempSync(join(tmpdir(), 'jma-shadow-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const journal = openJournal(dir, at);
  cleanup.push(() => journal.close());
  const feedback = openFeedbackStore(':memory:');
  cleanup.push(() => feedback.close());
  return { dir, journal, feedback };
}

function makeOffice016000Payload({
  reportDatetime = '2026-12-08T17:00:00+09:00',
  tempDefines = ['2026-12-09T00:00:00+09:00', '2026-12-09T09:00:00+09:00'],
  kutchanTemps = ['-3', '-1'],
  popDefines = ['2026-12-08T18:00:00+09:00', '2026-12-09T00:00:00+09:00', '2026-12-09T06:00:00+09:00'],
  shiribeshiPops = ['20', '40', '30'],
  wxDefines = ['2026-12-08T17:00:00+09:00', '2026-12-09T00:00:00+09:00', '2026-12-10T00:00:00+09:00'],
  shiribeshiCodes = ['200', '205', '204'],
  shiribeshiWeathers = ['くもり', 'くもり　時々　雪', 'くもり　時々　雪'],
} = {}) {
  return [
    {
      reportDatetime,
      timeSeries: [
        {
          timeDefines: wxDefines,
          areas: [{ area: { code: '016030', name: '後志地方' }, weatherCodes: shiribeshiCodes, weathers: shiribeshiWeathers }],
        },
        {
          timeDefines: popDefines,
          areas: [{ area: { code: '016030', name: '後志地方' }, pops: shiribeshiPops }],
        },
        {
          timeDefines: tempDefines,
          areas: [{ area: { code: '16217', name: '倶知安' }, temps: kutchanTemps }],
        },
      ],
    },
  ];
}

describe('jma-weather-shadow parsing and precipitation phase normalization', () => {
  it('selects all 4 Japan JMA station-backed resorts and skips non-JMA resorts', () => {
    const selected = jpStationResorts();
    expect(selected).toHaveLength(4);
    expect(new Set(selected.map(t => t.resort.id))).toEqual(new Set([
      'niseko-jp',
      'rusutsu-jp',
      'furano-jp',
      'zao-onsen-jp',
    ]));
    expect(JP_JMA_SITES['niseko-jp'].officeCode).toBe('016000');
    expect(JP_JMA_SITES['rusutsu-jp'].officeCode).toBe('016000');
    expect(JP_JMA_SITES['furano-jp'].officeCode).toBe('012000');
    expect(JP_JMA_SITES['zao-onsen-jp'].officeCode).toBe('060000');
  });

  it('normalizes Japanese weather phrases and JMA weather codes into precipitation phases', () => {
    expect(normalizeJmaPrecipPhase('200', 'くもり')).toBe('none');
    expect(normalizeJmaPrecipPhase('205', 'くもり　時々　雪')).toBe('snow');
    expect(normalizeJmaPrecipPhase('300', '雨')).toBe('rain');
    expect(normalizeJmaPrecipPhase('206', 'くもり　一時　雨か雪')).toBe('mixed');
    expect(normalizeJmaPrecipPhase('206', 'くもり　一時　みぞれ')).toBe('sleet');
    // Fallback to JMA weather code when text is absent
    expect(normalizeJmaPrecipPhase('204')).toBe('snow');
    expect(normalizeJmaPrecipPhase('400')).toBe('snow');
    expect(normalizeJmaPrecipPhase('300')).toBe('rain');
    expect(normalizeJmaPrecipPhase('303')).toBe('mixed');
    expect(normalizeJmaPrecipPhase('100')).toBe('none');
  });

  it('enforces strict pre-target causality including JMA 05:00/11:00 JST duplicate 00:00 exclusion', () => {
    // At 05:00 JST, JMA emits today 09:00 (max), today 00:00 (past duplicate!), tomorrow 00:00 (min), tomorrow 09:00 (max).
    const payload = makeOffice016000Payload({
      reportDatetime: '2026-12-08T05:00:00+09:00',
      tempDefines: [
        '2026-12-08T09:00:00+09:00',
        '2026-12-08T00:00:00+09:00',
        '2026-12-09T00:00:00+09:00',
        '2026-12-09T09:00:00+09:00',
      ],
      kutchanTemps: ['1', '1', '-4', '-1'],
    });
    const receivedAt = Date.parse('2026-12-08T05:15:00+09:00');
    const parsed = parseJmaOfficeForecast(payload, JP_JMA_SITES['niseko-jp'], { receivedAt });
    const tempEntries = parsed.entries.filter(e => e.metric === 'daily_min_c' || e.metric === 'daily_max_c');

    expect(tempEntries.map(e => [e.targetDate, e.metric, e.tempC])).toEqual([
      ['2026-12-08', 'daily_max_c', 1],
      ['2026-12-09', 'daily_min_c', -4],
      ['2026-12-09', 'daily_max_c', -1],
    ]);
  });
});

describe('collectJmaWeatherShadow deduplication, retries, throttling, and immutability', () => {
  it('deduplicates office 016000 across Niseko and Rusutsu, retries 503 once, throttles, and preserves earliest rows', async () => {
    const t0 = new Date('2026-12-08T08:15:00Z'); // 17:15 JST
    const { journal } = createTempStores(t0);
    const niseko = RESORT_REGISTRY['niseko-jp'];
    const rusutsu = RESORT_REGISTRY['rusutsu-jp'];

    const calls = [];
    let failOnce = true;
    let kutchanTemps = ['-3', '-1'];

    const mockFetch = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      if (url.endsWith('/016000.json')) {
        if (failOnce) {
          failOnce = false;
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => makeOffice016000Payload({ kutchanTemps }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const r1 = await collectJmaWeatherShadow(journal, {
      now: t0,
      request: mockFetch,
      resorts: [niseko, rusutsu],
      pacingDelayMs: 0,
      retryDelayMs: 0,
    });
    expect(r1).toMatchObject({
      skipped: false,
      resorts: 2,
      officeFetches: 1,
      deduplicatedResorts: 1,
      errors: 0,
    });
    expect(r1.inserted).toBe(14); // 7 targets (2 temp + 3 pop + 2 wx) * 2 resorts
    expect(calls.every(c => c.headers['User-Agent'] === JMA_USER_AGENT)).toBe(true);

    // Throttled within 60 minutes.
    const callsBefore = calls.length;
    const r2 = await collectJmaWeatherShadow(journal, {
      now: new Date(+t0 + 20 * 60_000),
      request: mockFetch,
      resorts: [niseko, rusutsu],
      pacingDelayMs: 0,
    });
    expect(r2).toMatchObject({ skipped: true, reason: 'throttled' });
    expect(calls.length).toBe(callsBefore);

    // Revised forecast after 61 min must NOT overwrite earlier stored daily_max_c (-1°C).
    kutchanTemps = ['5', '9'];
    const r3 = await collectJmaWeatherShadow(journal, {
      now: new Date(+t0 + 61 * 60_000),
      request: mockFetch,
      resorts: [niseko, rusutsu],
      pacingDelayMs: 0,
      retryDelayMs: 0,
    });
    expect(r3).toMatchObject({ skipped: false, inserted: 0, errors: 0 });

    const maxTarget = Date.parse('2026-12-09T09:00:00+09:00');
    const nisekoRow = journal.prepare("SELECT temp_c, adjusted_temp_c FROM jma_weather_shadow WHERE resort=? AND metric='daily_max_c' AND target_at=?")
      .get(niseko.id, maxTarget);
    const rusutsuRow = journal.prepare("SELECT temp_c, adjusted_temp_c FROM jma_weather_shadow WHERE resort=? AND metric='daily_max_c' AND target_at=?")
      .get(rusutsu.id, maxTarget);
    expect(nisekoRow.temp_c).toBe(-1);
    expect(nisekoRow.adjusted_temp_c).toBeCloseTo(-1, 5); // 176 m -> 176 m
    expect(rusutsuRow.temp_c).toBe(-1);
    expect(rusutsuRow.adjusted_temp_c).toBeCloseTo(lapseAdjustTempC(-1, 176, 440, rusutsu.lapseRateCPerKm ?? 6.4), 5);
  });
});

describe('jmaWeatherShadowReport, dailyValidation, and dailyScorecard integration', () => {
  it('scores settled JST daily min/max with >=18 obs hours, pairs Open-Meteo 08-16 JST, and preserves fixedTrialComparison', async () => {
    const start = new Date('2026-12-01T00:00:00Z');
    const { journal, feedback } = createTempStores(start);
    const niseko = RESORT_REGISTRY['niseko-jp'];
    const rusutsu = RESORT_REGISTRY['rusutsu-jp'];

    const insertJma = journal.prepare('INSERT INTO jma_weather_shadow VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const insertObs = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    const insertFc = feedback.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');

    // Settled JST date 2026-12-07 (before todayJst 2026-12-08):
    // 24 observed hours at Kutchan (16217): min = -6.0°C (at 04:00 JST), max = -1.0°C (at 13:00 JST).
    const minTarget = Date.parse('2026-12-07T00:00:00+09:00');
    const maxTarget = Date.parse('2026-12-07T09:00:00+09:00');
    const issued = Date.parse('2026-12-06T17:00:00+09:00');
    const received = Date.parse('2026-12-06T17:10:00+09:00');

    // Niseko JMA forecasts: daily_min_c = -5.5 (err 0.5), daily_max_c = -1.5 (err 0.5).
    insertJma.run(niseko.id, '16217', '016000', '16217', '2026-12-07', 'daily_min_c', minTarget, issued, received, 176, 176, -5.5, -5.5, null, null, null);
    insertJma.run(niseko.id, '16217', '016000', '16217', '2026-12-07', 'daily_max_c', maxTarget, issued, received, 176, 176, -1.5, -1.5, null, null, null);
    insertJma.run(niseko.id, '16217', '016000', '016030', '2026-12-07', 'pop_6h', maxTarget - 3 * 3_600_000, issued, received, 176, 176, null, null, 40, null, null);
    insertJma.run(niseko.id, '16217', '016000', '016030', '2026-12-07', 'weather_code', minTarget, issued, received, 176, 176, null, null, null, 'snow', '204');

    // Upcoming target on todayJst (2026-12-08) should stay in upcomingTempTargets, not settled.
    const todayMax = Date.parse('2026-12-08T09:00:00+09:00');
    insertJma.run(niseko.id, '16217', '016000', '16217', '2026-12-08', 'daily_max_c', todayMax, Date.parse('2026-12-07T17:00:00+09:00'), Date.parse('2026-12-07T17:05:00+09:00'), 176, 176, -2.0, -2.0, null, null, null);

    // Rusutsu settled JST date 2026-12-07 with only 10 observed hours (< 18 threshold) -> must NOT score!
    insertJma.run(rusutsu.id, '16281', '016000', '16217', '2026-12-07', 'daily_max_c', maxTarget, issued, received, 176, 440, -1.5, -3.19, null, null, null);

    for (let h = 0; h < 24; h++) {
      const obsUtc = new Date(Date.parse('2026-12-07T00:00:00+09:00') + h * 3_600_000).toISOString();
      const val = h === 4 ? -6.0 : h === 13 ? -1.0 : -3.5;
      insertObs.run(niseko.id, '16217', '2026-12-07', h, 'tempC', obsUtc, val);
      if (h < 10) insertObs.run(rusutsu.id, '16281', '2026-12-07', h, 'tempC', obsUtc, -4.0);
    }
    // Open-Meteo causal forecasts for Niseko ski hours 08:00..16:00 JST (9 hours >= 7):
    // model max = -2.5 (err 1.5 vs obs -1.0), weather max = -2.0 (err 1.0 vs obs -1.0).
    const omIssued = '2026-12-06T22:00:00.000Z'; // 07:00 JST
    for (let h = 8; h <= 16; h++) {
      const modelVal = h === 13 ? -2.5 : -4.0;
      const weatherVal = h === 13 ? -2.0 : -4.5;
      insertFc.run(niseko.id, '16217', '2026-12-07', h, 'tempC', omIssued, 'v5', 'rev1', 176, modelVal, weatherVal);
    }

    const now = new Date('2026-12-08T05:00:00Z'); // 2026-12-08 14:00 JST
    const report = await dailyValidation(journal, feedback, now, [niseko, rusutsu]);
    const jma = report.regionalWeatherShadow.japanJma;

    expect(jma.provider).toBe('JMA');
    expect(jma.status).toBe('available');
    expect(jma.summary.settledTempTargets).toBe(3); // Niseko min/max + Rusutsu max
    expect(jma.summary.upcomingTempTargets).toBe(1); // Niseko 2026-12-08 max
    expect(jma.summary.dailyMax.matchedDays).toBe(1); // Rusutsu (<18h) excluded
    expect(jma.summary.dailyMax.jmaAdjustedMae).toBeCloseTo(0.5, 5);
    expect(jma.summary.dailyMax.paired).toMatchObject({
      days: 1,
      adjustedBetter: 1,
      adjustedWorse: 0,
      adjustedTied: 0,
    });
    expect(jma.summary.dailyMax.paired.openMeteoModelMae).toBeCloseTo(1.5, 5);
    expect(jma.summary.dailyMax.paired.openMeteoWeatherMae).toBeCloseTo(1.0, 5);
    expect(jma.summary.dailyMin.matchedDays).toBe(1);
    expect(jma.summary.dailyMin.jmaAdjustedMae).toBeCloseTo(0.5, 5);

    const md = dailyScorecard(report);
    expect(md).toContain('### Japan weather shadow (JMA)');
    expect(md).toContain('0.50 / 0.50 / 1.50 / 1.00');
    expect(md).toContain('Niseko United');

    const offline = await jmaWeatherShadowReport(journal, null, now, [niseko, rusutsu]);
    expect(offline.status).toBe('feedback-unavailable');
    expect(offline.summary.settledTempTargets).toBe(3);

    const fixed = await fixedTrialComparison(feedback, report.trial, now.toISOString(), journal);
    expect(fixed.regionalWeatherShadow).toBeUndefined();
  });

  it('scores daily_max_c with 9 ski-day observations (08-16 JST) while still requiring >=18 hours for daily_min_c', async () => {
    const start = new Date('2026-12-01T00:00:00Z');
    const { journal, feedback } = createTempStores(start);
    const niseko = RESORT_REGISTRY['niseko-jp'];

    const insertJma = journal.prepare('INSERT INTO jma_weather_shadow VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const insertObs = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    const insertFc = feedback.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');

    const minTarget = Date.parse('2026-12-07T00:00:00+09:00');
    const maxTarget = Date.parse('2026-12-07T09:00:00+09:00');
    const issued = Date.parse('2026-12-06T17:00:00+09:00');
    const received = Date.parse('2026-12-06T17:10:00+09:00');

    insertJma.run(niseko.id, '16217', '016000', '16217', '2026-12-07', 'daily_min_c', minTarget, issued, received, 176, 176, -6.0, -6.0, null, null, null);
    insertJma.run(niseko.id, '16217', '016000', '16217', '2026-12-07', 'daily_max_c', maxTarget, issued, received, 176, 176, -1.5, -1.5, null, null, null);

    // Only ski hours 08:00-16:00 JST recorded (9 hours: >= 7 daytime, < 18 full-day).
    const omIssued = '2026-12-06T22:00:00.000Z';
    for (let h = 8; h <= 16; h++) {
      const obsUtc = new Date(Date.parse('2026-12-07T00:00:00+09:00') + h * 3_600_000).toISOString();
      insertObs.run(niseko.id, '16217', '2026-12-07', h, 'tempC', obsUtc, h === 13 ? -1.0 : -3.0);
      insertFc.run(niseko.id, '16217', '2026-12-07', h, 'tempC', omIssued, 'v5', 'rev1', 176, h === 13 ? -2.0 : -4.0, h === 13 ? -1.8 : -4.0);
    }

    const report = await jmaWeatherShadowReport(journal, feedback, new Date('2026-12-08T05:00:00Z'), [niseko]);
    expect(report.summary.dailyMax.matchedDays).toBe(1);
    expect(report.summary.dailyMax.jmaAdjustedMae).toBeCloseTo(0.5, 5);
    expect(report.summary.dailyMax.paired.openMeteoModelMae).toBeCloseTo(1.0, 5);
    expect(report.summary.dailyMin.matchedDays).toBe(0);
  });
});

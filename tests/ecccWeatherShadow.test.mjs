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
  BC_ECCC_SITES,
  ECCC_USER_AGENT,
  bcStationResorts,
  collectEcccWeatherShadow,
  convertEcccTempC,
  convertEcccWindKmh,
  ecccWeatherShadowReport,
  normalizeEcccPrecipPhase,
  parseEcccCitypage,
} from '../server/eccc-weather-shadow.mjs';

const cleanup = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function createTempStores(at = new Date('2026-12-08T12:00:00Z')) {
  const dir = mkdtempSync(join(tmpdir(), 'eccc-shadow-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const journal = openJournal(dir, at);
  cleanup.push(() => journal.close());
  const feedback = openFeedbackStore(':memory:');
  cleanup.push(() => feedback.close());
  return { dir, journal, feedback };
}

function makeCitypagePayload({
  issuedIso = '2026-12-08T15:51:00Z',
  forecasts = [
    {
      timestamp: '2026-12-08T16:00:00Z',
      temperature: { units: { en: 'C' }, value: { en: 3 } },
      wind: { speed: { units: { en: 'km/h' }, value: { en: 10 } } },
      lop: { units: { en: '%' }, value: { en: 60 } },
      condition: { en: 'Periods of rain' },
    },
    {
      timestamp: '2026-12-08T17:00:00Z',
      temperature: { units: { en: 'C' }, value: { en: 1 } },
      wind: { speed: { units: { en: 'km/h' }, value: { en: 15 } } },
      lop: { units: { en: '%' }, value: { en: 80 } },
      condition: { en: 'Snow mixed with rain' },
    },
    {
      timestamp: '2026-12-08T18:00:00Z',
      temperature: { units: { en: 'C' }, value: { en: -1 } },
      wind: { speed: { units: { en: 'km/h' }, value: { en: 20 } } },
      lop: { units: { en: '%' }, value: { en: 90 } },
      condition: { en: 'Periods of snow' },
    },
  ],
} = {}) {
  return {
    properties: {
      lastUpdated: issuedIso,
      hourlyForecastGroup: {
        timestamp: { en: issuedIso },
        hourlyForecasts: forecasts,
      },
    },
  };
}

describe('eccc-weather-shadow parsing and unit conversions', () => {
  it('selects all 4 BC Snow Survey station-backed resorts and skips US/Japan/unstationed resorts', () => {
    const selected = bcStationResorts();
    expect(selected).toHaveLength(4);
    const ids = new Set(selected.map(t => t.resort.id));
    expect(ids).toEqual(new Set([
      'whistler-bc',
      'cypress-bc',
      'epic-fernie-alpine-resort-bc',
      'epic-kicking-horse-bc',
    ]));
    expect(BC_ECCC_SITES['whistler-bc'].siteId).toBe('bc-86');
    expect(BC_ECCC_SITES['cypress-bc'].siteId).toBe('bc-99');
    expect(BC_ECCC_SITES['epic-fernie-alpine-resort-bc'].siteId).toBe('bc-52');
    expect(BC_ECCC_SITES['epic-kicking-horse-bc'].siteId).toBe('bc-34');
  });

  it('normalizes ECCC English conditions into precipitation phases', () => {
    expect(normalizeEcccPrecipPhase('')).toBe('none');
    expect(normalizeEcccPrecipPhase('Mainly cloudy')).toBe('none');
    expect(normalizeEcccPrecipPhase('Periods of snow')).toBe('snow');
    expect(normalizeEcccPrecipPhase('A few flurries')).toBe('snow');
    expect(normalizeEcccPrecipPhase('Periods of rain')).toBe('rain');
    expect(normalizeEcccPrecipPhase('Chance of showers')).toBe('rain');
    expect(normalizeEcccPrecipPhase('Snow mixed with rain')).toBe('mixed');
    expect(normalizeEcccPrecipPhase('Ice pellets')).toBe('sleet');
    expect(normalizeEcccPrecipPhase('Freezing rain')).toBe('freezing_rain');
  });

  it('converts ECCC temperature and wind units and enforces bounds', () => {
    expect(convertEcccTempC({ units: { en: 'C' }, value: { en: -4 } })).toBe(-4);
    expect(convertEcccTempC({ units: { en: 'F' }, value: { en: 32 } })).toBeCloseTo(0, 6);
    expect(convertEcccTempC({ units: { en: 'C' }, value: { en: 120 } })).toBeNull();
    expect(convertEcccTempC({ units: { en: 'K' }, value: { en: 270 } })).toBeNull();

    expect(convertEcccWindKmh({ units: { en: 'km/h' }, value: { en: 25 } })).toBe(25);
    expect(convertEcccWindKmh({ units: { en: 'm/s' }, value: { en: 10 } })).toBeCloseTo(36, 6);
    expect(convertEcccWindKmh({ units: { en: 'kt' }, value: { en: 10 } })).toBeCloseTo(18.52, 6);
    expect(convertEcccWindKmh({ units: { en: 'km/h' }, value: { en: -5 } })).toBeNull();
  });

  it('parses ECCC hourlyForecasts with strict pre-target causality and horizon limit', () => {
    const receivedAt = Date.parse('2026-12-08T16:00:00Z');
    const parsed = parseEcccCitypage(makeCitypagePayload(), {
      receivedAt,
      maxHorizonMs: 2 * 3_600_000,
    });
    expect(parsed.issuedAt).toBe(Date.parse('2026-12-08T15:51:00Z'));
    // 16:00Z is <= receivedAt, so strictly excluded; 17:00Z and 18:00Z are retained.
    expect(parsed.hours.map(h => new Date(h.targetAt).toISOString())).toEqual([
      '2026-12-08T17:00:00.000Z',
      '2026-12-08T18:00:00.000Z',
    ]);
    expect(parsed.hours[0]).toMatchObject({ tempC: 1, lopPct: 80, precipPhase: 'mixed', windKmh: 15 });
    expect(parsed.hours[1]).toMatchObject({ tempC: -1, lopPct: 90, precipPhase: 'snow', windKmh: 20 });
  });
});

describe('collectEcccWeatherShadow throttling, retries, and immutability', () => {
  it('fetches BC sites with polite headers, retries 503 once, throttles for 60 min, and preserves earliest rows', async () => {
    const t0 = new Date('2026-12-08T16:00:00Z');
    const { journal } = createTempStores(t0);
    const whistler = RESORT_REGISTRY['whistler-bc'];
    const cypress = RESORT_REGISTRY['cypress-bc'];

    const calls = [];
    let failWhistlerOnce = true;
    let tempValue = 4;

    const mockFetch = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      if (url.includes('/bc-86')) {
        if (failWhistlerOnce) {
          failWhistlerOnce = false;
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => makeCitypagePayload({
            forecasts: [
              {
                timestamp: '2026-12-08T18:00:00Z',
                temperature: { units: { en: 'C' }, value: { en: tempValue } },
                wind: { speed: { units: { en: 'km/h' }, value: { en: 10 } } },
                lop: { units: { en: '%' }, value: { en: 70 } },
                condition: { en: 'Rain' },
              },
            ],
          }),
        };
      }
      if (url.includes('/bc-99')) {
        return {
          ok: true,
          status: 200,
          json: async () => makeCitypagePayload(),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const r1 = await collectEcccWeatherShadow(journal, {
      now: t0,
      request: mockFetch,
      resorts: [whistler, cypress],
      pacingDelayMs: 0,
      retryDelayMs: 0,
    });
    expect(r1).toMatchObject({ skipped: false, resorts: 2, siteFetches: 2, inserted: 3, errors: 0 });
    expect(calls.every(c => c.headers['User-Agent'] === ECCC_USER_AGENT && c.headers.Accept === 'application/geo+json')).toBe(true);

    // Throttled within 60 minutes.
    const callsAfterR1 = calls.length;
    const r2 = await collectEcccWeatherShadow(journal, {
      now: new Date(+t0 + 25 * 60_000),
      request: mockFetch,
      resorts: [whistler, cypress],
      pacingDelayMs: 0,
    });
    expect(r2).toMatchObject({ skipped: true, reason: 'throttled' });
    expect(calls.length).toBe(callsAfterR1);

    // After 61 min with a revised temp (+12°C), earlier stored 18:00Z row keeps original +4°C.
    tempValue = 12;
    const r3 = await collectEcccWeatherShadow(journal, {
      now: new Date(+t0 + 61 * 60_000),
      request: mockFetch,
      resorts: [whistler, cypress],
      pacingDelayMs: 0,
      retryDelayMs: 0,
    });
    expect(r3).toMatchObject({ skipped: false, inserted: 0, errors: 0 });

    const saved = journal.prepare('SELECT temp_c, adjusted_temp_c FROM eccc_weather_shadow WHERE resort=? AND target_at=?')
      .get(whistler.id, Date.parse('2026-12-08T18:00:00Z'));
    expect(saved.temp_c).toBe(4);
    expect(saved.adjusted_temp_c).toBeCloseTo(
      lapseAdjustTempC(4, BC_ECCC_SITES['whistler-bc'].siteElevationM, 1017, whistler.lapseRateCPerKm ?? 6.5),
      5,
    );
  });
});

describe('ecccWeatherShadowReport, dailyValidation, and dailyScorecard integration', () => {
  it('scores temp-equipped BC resorts, marks Cypress depth-only, and preserves fixedTrialComparison', async () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const { journal, feedback } = createTempStores(start);
    const whistler = RESORT_REGISTRY['whistler-bc'];
    const cypress = RESORT_REGISTRY['cypress-bc'];

    const insertEccc = journal.prepare('INSERT INTO eccc_weather_shadow VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const insertObs = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    const insertFc = feedback.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');

    // Whistler uses UTC-7 (America/Vancouver permanent PDT): 10:00 local = 17:00Z.
    // Observed Callaghan Creek (3A20P) = 1.5°C.
    // ECCC raw = 4.0°C (err 2.5), ECCC elev-adj = 1.9°C (err 0.4 -> beats OM!).
    // Open-Meteo model = 0.5°C (err 1.0), Open-Meteo weather = 0.0°C (err 1.5).
    const h1 = Date.parse('2026-12-08T17:00:00Z');
    insertEccc.run(whistler.id, '3A20P', 'bc-86', h1, h1 - 3_600_000, h1 - 1_800_000, 661.8, 1017, 4.0, 1.9, 80, 'rain', 10);
    insertObs.run(whistler.id, '3A20P', '2026-12-08', 10, 'tempC', '2026-12-08T17:00:00.000Z', 1.5);
    insertFc.run(whistler.id, '3A20P', '2026-12-08', 10, 'tempC', '2026-12-08T14:00:00.000Z', 'v5', 'rev1', 1017, 0.5, 0.0);

    // Non-causal ECCC row (issued after target_at) must be excluded.
    const hBad = Date.parse('2026-12-08T18:00:00Z');
    insertEccc.run(whistler.id, '3A20P', 'bc-86', hBad, hBad + 60_000, hBad + 60_000, 661.8, 1017, 2.0, 2.0, 50, 'none', 5);
    insertObs.run(whistler.id, '3A20P', '2026-12-08', 11, 'tempC', '2026-12-08T18:00:00.000Z', 2.0);

    // Cypress depth-only gauge (3A30P) stores upcoming & settled coverage without temp scoring.
    const hFuture = Date.parse('2026-12-08T22:00:00Z');
    insertEccc.run(cypress.id, '3A30P', 'bc-99', h1, h1 - 3_600_000, h1 - 1_800_000, 170.9, 1215, 9.0, 2.7, 100, 'rain', 20);
    insertEccc.run(cypress.id, '3A30P', 'bc-99', hFuture, h1 - 3_600_000, h1 - 1_800_000, 170.9, 1215, 8.0, 1.7, 90, 'rain', 15);

    const now = new Date('2026-12-08T20:00:00Z');
    const report = await dailyValidation(journal, feedback, now, [whistler, cypress]);
    const eccc = report.regionalWeatherShadow.canadaEccc;

    expect(eccc.provider).toBe('ECCC');
    expect(eccc.status).toBe('available');
    expect(eccc.summary).toMatchObject({
      bcStationResorts: 2,
      tempScoredResorts: 1,
      issuedHours: 2, // h1 for whistler + h1 for cypress (hBad excluded)
      futureHours: 1, // hFuture for cypress
      matchedTempHours: 1,
      coverage: { tempHours: 3, lopHours: 3, precipPhaseHours: 3, windHours: 3 },
    });
    expect(eccc.summary.paired).toMatchObject({
      hours: 1,
      dates: 1,
      adjustedBetter: 1,
      adjustedWorse: 0,
      adjustedTied: 0,
    });
    expect(eccc.summary.paired.ecccRawMae).toBeCloseTo(2.5, 5);
    expect(eccc.summary.paired.ecccAdjustedMae).toBeCloseTo(0.4, 5);
    expect(eccc.summary.paired.openMeteoModelMae).toBeCloseTo(1.0, 5);
    expect(eccc.summary.paired.openMeteoWeatherMae).toBeCloseTo(1.5, 5);

    const md = dailyScorecard(report);
    expect(md).toContain('### Canada BC weather shadow (ECCC)');
    expect(md).toContain('2.50 / 0.40 / 1.00 / 1.50');
    expect(md).toContain('Depth-only gauge');

    const offline = await ecccWeatherShadowReport(journal, null, now, [whistler, cypress]);
    expect(offline.status).toBe('feedback-unavailable');
    expect(offline.summary.issuedHours).toBe(2);

    const fixed = await fixedTrialComparison(feedback, report.trial, now.toISOString(), journal);
    expect(fixed.regionalWeatherShadow).toBeUndefined();
  });
});

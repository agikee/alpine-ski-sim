import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { dailyValidation, fixedTrialComparison } from '../server/daily-validation.mjs';
import { dailyScorecard } from '../server/daily-scorecard.mjs';
import {
  NWS_GRID_CACHE_TTL_MS,
  NWS_USER_AGENT,
  collectNwsWeatherShadow,
  convertNwsUnit,
  expandNwsSeries,
  lapseAdjustTempC,
  normalizeNwsPrecipPhase,
  nwsWeatherShadowReport,
  parseIsoDurationHours,
  parseNwsGridData,
  usStationResorts,
} from '../server/nws-weather-shadow.mjs';

const cleanup = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function createTempStores(at = new Date('2026-12-08T12:00:00Z')) {
  const dir = mkdtempSync(join(tmpdir(), 'nws-shadow-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const journal = openJournal(dir, at);
  cleanup.push(() => journal.close());
  const feedback = openFeedbackStore(':memory:');
  cleanup.push(() => feedback.close());
  return { dir, journal, feedback };
}

function makeGridPayload({
  updateTime = '2026-12-08T11:30:00+00:00',
  elevationM = 2200,
  tempValues = [
    { validTime: '2026-12-08T11:00:00+00:00/PT3H', value: -2.0 },
    { validTime: '2026-12-08T14:00:00+00:00/PT2H', value: 1.0 },
  ],
  snowValues = [
    { validTime: '2026-12-08T12:00:00+00:00/PT3H', value: 60 }, // 60 mm = 6 cm over 3h => 2 cm/h
  ],
  precipValues = [
    { validTime: '2026-12-08T12:00:00+00:00/PT6H', value: 12 }, // 12 mm over 6h => 2 mm/h
  ],
  windValues = [
    { validTime: '2026-12-08T12:00:00+00:00/PT4H', value: 10 }, // 10 m/s => 36 km/h
  ],
  windUom = 'wmoUnit:m_s-1',
  weatherValues = [
    { validTime: '2026-12-08T12:00:00+00:00/PT2H', value: [{ weather: 'snow', intensity: 'light' }] },
    { validTime: '2026-12-08T14:00:00+00:00/P2DT2H', value: [{ weather: null }] },
  ],
} = {}) {
  return {
    properties: {
      updateTime,
      elevation: { unitCode: 'wmoUnit:m', value: elevationM },
      temperature: { uom: 'wmoUnit:degC', values: tempValues },
      snowfallAmount: { uom: 'wmoUnit:mm', values: snowValues },
      quantitativePrecipitation: { uom: 'wmoUnit:mm', values: precipValues },
      windSpeed: { uom: windUom, values: windValues },
      weather: { values: weatherValues },
    },
  };
}

describe('nws-weather-shadow parsing and unit conversions', () => {
  it('selects all 35 US SNOTEL/CDEC station-backed resorts and skips non-US/unstationed resorts', () => {
    const selected = usStationResorts();
    expect(selected).toHaveLength(35);
    const ids = new Set(selected.map(t => t.resort.id));
    expect(ids.has('heavenly-tahoe')).toBe(true);
    expect(ids.has('june-ca')).toBe(true);
    expect(ids.has('ikon-svmr')).toBe(true);
    expect(ids.has('epic-stowe-vt')).toBe(true);
    expect(ids.has('whistler-bc')).toBe(false);
    expect(ids.has('niseko-jp')).toBe(false);
    expect(ids.has('epic-okemo-vt')).toBe(false);
  });

  it('parses ISO-8601 durations including PTnH, PnD, and PnDTmH', () => {
    expect(parseIsoDurationHours('PT1H')).toBe(1);
    expect(parseIsoDurationHours('PT3H')).toBe(3);
    expect(parseIsoDurationHours('P1D')).toBe(24);
    expect(parseIsoDurationHours('P3DT7H')).toBe(79);
    expect(parseIsoDurationHours('P8DT4H')).toBe(196);
    expect(parseIsoDurationHours('PT30M')).toBe(0.5);
    expect(parseIsoDurationHours('PT1H30M')).toBe(1.5);
    expect(parseIsoDurationHours('')).toBeNull();
    expect(parseIsoDurationHours('P')).toBeNull();
    expect(parseIsoDurationHours('PT')).toBeNull();
    expect(parseIsoDurationHours('PT0H')).toBeNull();
    expect(parseIsoDurationHours('invalid')).toBeNull();
  });

  it('converts NWS WMO units accurately and rejects unknown or out-of-range units', () => {
    expect(convertNwsUnit(-5, 'wmoUnit:degC', 'tempC')).toBe(-5);
    expect(convertNwsUnit(32, 'wmoUnit:degF', 'tempC')).toBeCloseTo(0, 6);
    expect(convertNwsUnit(273.15, 'wmoUnit:K', 'tempC')).toBeCloseTo(0, 6);
    expect(convertNwsUnit(200, 'wmoUnit:degC', 'tempC')).toBeNull();

    expect(convertNwsUnit(50, 'wmoUnit:mm', 'snowfallCm')).toBeCloseTo(5, 6);
    expect(convertNwsUnit(2, 'wmoUnit:in', 'snowfallCm')).toBeCloseTo(5.08, 6);
    expect(convertNwsUnit(15, 'wmoUnit:mm', 'precipMm')).toBe(15);
    expect(convertNwsUnit(1, 'wmoUnit:in', 'precipMm')).toBeCloseTo(25.4, 6);

    expect(convertNwsUnit(25, 'wmoUnit:km_h-1', 'windKmh')).toBe(25);
    expect(convertNwsUnit(10, 'wmoUnit:m_s-1', 'windKmh')).toBeCloseTo(36, 6);
    expect(convertNwsUnit(10, 'wmoUnit:kt', 'windKmh')).toBeCloseTo(18.52, 6);
    expect(convertNwsUnit(1000, 'wmoUnit:ft', 'elevationM')).toBeCloseTo(304.8, 6);
    expect(convertNwsUnit(10, 'wmoUnit:unknown', 'windKmh')).toBeNull();
  });

  it('normalizes NWS precipitation phases cleanly', () => {
    expect(normalizeNwsPrecipPhase(null)).toBe('none');
    expect(normalizeNwsPrecipPhase([{ weather: null }])).toBe('none');
    expect(normalizeNwsPrecipPhase([{ weather: 'snow_showers' }])).toBe('snow');
    expect(normalizeNwsPrecipPhase([{ weather: 'rain' }])).toBe('rain');
    expect(normalizeNwsPrecipPhase([{ weather: 'rain' }, { weather: 'snow' }])).toBe('mixed');
    expect(normalizeNwsPrecipPhase([{ weather: 'ice_pellets' }])).toBe('sleet');
    expect(normalizeNwsPrecipPhase([{ weather: 'freezing_rain' }, { weather: 'snow' }])).toBe('freezing_rain');
  });

  it('expands intensive vs extensive intervals onto UTC hours and enforces strict pre-target causality', () => {
    const receivedAt = Date.parse('2026-12-08T12:00:00Z');
    const payload = makeGridPayload();
    const parsed = parseNwsGridData(payload, { receivedAt, maxHorizonMs: 6 * 3_600_000 });

    expect(parsed.issuedAt).toBe(Date.parse('2026-12-08T11:30:00Z'));
    expect(parsed.gridElevationM).toBe(2200);
    // 11:00Z and 12:00Z are <= receivedAt so strictly excluded; 13:00Z..18:00Z are within 6h horizon.
    const hourMap = new Map(parsed.hours.map(h => [new Date(h.targetAt).toISOString(), h]));
    expect(hourMap.has('2026-12-08T11:00:00.000Z')).toBe(false);
    expect(hourMap.has('2026-12-08T12:00:00.000Z')).toBe(false);
    expect(hourMap.get('2026-12-08T13:00:00.000Z')).toMatchObject({
      tempC: -2,
      snowfallCm: 2, // 60 mm / 10 / 3h
      precipMm: 2,   // 12 mm / 6h
      precipPhase: 'snow',
      windKmh: 36,   // 10 m/s * 3.6
    });
    expect(hourMap.get('2026-12-08T14:00:00.000Z')).toMatchObject({
      tempC: 1,
      snowfallCm: 2,
      precipMm: 2,
      precipPhase: 'none',
      windKmh: 36,
    });
    expect(hourMap.get('2026-12-08T15:00:00.000Z')).toMatchObject({
      tempC: 1,
      snowfallCm: null,
      precipMm: 2,
      precipPhase: 'none',
      windKmh: 36,
    });
    // Horizon cutoff at receivedAt + 6h = 18:00Z; multi-day P2DT2H interval stops cleanly at 18:00Z.
    expect(hourMap.has('2026-12-08T18:00:00.000Z')).toBe(true);
    expect(hourMap.has('2026-12-08T19:00:00.000Z')).toBe(false);

    // Elevation lapse-rate adjustment: station 400 m above grid cools by 2.6°C at 6.5°C/km.
    expect(lapseAdjustTempC(-2.0, 2200, 2600, 6.5)).toBeCloseTo(-4.6, 6);
    expect(lapseAdjustTempC(-2.0, 2600, 2200, 6.5)).toBeCloseTo(0.6, 6);
  });

  it('expands standalone series cleanly across PnD multi-day intervals', () => {
    const start = Date.parse('2026-12-08T00:00:00Z');
    const series = {
      uom: 'wmoUnit:mm',
      values: [{ validTime: '2026-12-08T00:00:00+00:00/P1D', value: 24 }],
    };
    const map = expandNwsSeries(series, {
      mode: 'extensive',
      targetKind: 'precipMm',
      minTargetAt: start + 20 * 3_600_000,
      maxTargetAt: start + 23 * 3_600_000,
    });
    expect(map.size).toBe(4);
    for (const v of map.values()) expect(v).toBeCloseTo(1, 6);
  });
});

describe('collectNwsWeatherShadow caching, deduplication, immutability, and retries', () => {
  it('caches gridpoints for 30 days, deduplicates shared grid URLs, retries 503 once, and preserves earliest pre-target rows', async () => {
    const t0 = new Date('2026-12-08T12:00:00Z');
    const { journal } = createTempStores(t0);
    const brighton = RESORT_REGISTRY['ikon-bri'];
    const solitude = RESORT_REGISTRY['ikon-sol'];
    const sharedGridUrl = 'https://api.weather.gov/gridpoints/SLC/110,168';

    const calls = [];
    let gridCalls = 0;
    let gridTemp = -4.0;
    let failNextGridOnce = false;

    const mockFetch = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      if (url.startsWith('https://api.weather.gov/points/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            properties: {
              gridId: 'SLC',
              gridX: 110,
              gridY: 168,
              forecastGridData: sharedGridUrl,
            },
          }),
        };
      }
      if (url === sharedGridUrl) {
        gridCalls++;
        if (failNextGridOnce) {
          failNextGridOnce = false;
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => makeGridPayload({
            updateTime: '2026-12-08T11:30:00+00:00',
            elevationM: 2500,
            tempValues: [{ validTime: '2026-12-08T13:00:00+00:00/PT3H', value: gridTemp }],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    // First run: resolves both /points/ (2 calls) but fetches shared grid URL only ONCE!
    const r1 = await collectNwsWeatherShadow(journal, {
      now: t0,
      request: mockFetch,
      resorts: [brighton, solitude],
      pacingDelayMs: 0,
      retryDelayMs: 0,
      maxHorizonMs: 6 * 3_600_000,
    });
    expect(r1).toMatchObject({
      skipped: false,
      resorts: 2,
      gridResolutions: 2,
      gridFetches: 1,
      deduplicatedResorts: 1,
      errors: 0,
    });
    expect(r1.inserted).toBeGreaterThanOrEqual(6);
    expect(calls.every(c => c.headers['User-Agent'] === NWS_USER_AGENT && c.headers.Accept === 'application/geo+json')).toBe(true);

    // Immediate second run within 60 min throttle window is skipped with zero HTTP calls.
    const callsBeforeThrottle = calls.length;
    const r2 = await collectNwsWeatherShadow(journal, {
      now: new Date(+t0 + 30 * 60_000),
      request: mockFetch,
      resorts: [brighton, solitude],
      pacingDelayMs: 0,
    });
    expect(r2).toMatchObject({ skipped: true, reason: 'throttled' });
    expect(calls.length).toBe(callsBeforeThrottle);

    // Third run after 61 min: uses cached grids (0 /points/ calls), retries transient 503,
    // and NEVER overwrites earlier stored 14:00Z/15:00Z temp (-4.0°C) with new +5.0°C revision!
    gridTemp = 5.0;
    failNextGridOnce = true;
    const t1 = new Date(+t0 + 61 * 60_000);
    const r3 = await collectNwsWeatherShadow(journal, {
      now: t1,
      request: mockFetch,
      resorts: [brighton, solitude],
      pacingDelayMs: 0,
      retryDelayMs: 0,
      maxHorizonMs: 6 * 3_600_000,
    });
    expect(r3).toMatchObject({ skipped: false, gridResolutions: 0, gridFetches: 1, errors: 0 });
    expect(gridCalls).toBe(3); // 1 from r1 + 1 failed 503 + 1 retry success

    const target14 = Date.parse('2026-12-08T14:00:00Z');
    const savedRow = journal.prepare('SELECT temp_c, adjusted_temp_c FROM nws_weather_shadow WHERE resort=? AND target_at=?')
      .get(brighton.id, target14);
    expect(savedRow.temp_c).toBe(-4.0);
    expect(savedRow.adjusted_temp_c).toBeCloseTo(lapseAdjustTempC(-4.0, 2500, 2679, brighton.lapseRateCPerKm ?? 6.5), 5);

    // Run after 31 days refreshes expired grid cache.
    const tExpired = new Date(+t0 + NWS_GRID_CACHE_TTL_MS + 3_600_000);
    const r4 = await collectNwsWeatherShadow(journal, {
      now: tExpired,
      request: mockFetch,
      resorts: [brighton, solitude],
      pacingDelayMs: 0,
      retryDelayMs: 0,
      maxHorizonMs: 6 * 3_600_000,
    });
    expect(r4.gridResolutions).toBe(2);
  });
});

describe('nwsWeatherShadowReport, dailyValidation, and dailyScorecard integration', () => {
  it('scores NWS raw and elevation-adjusted temp vs Open-Meteo on identical causal hours without altering fixedTrialComparison', async () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const { journal, feedback } = createTempStores(start);
    const heavenly = RESORT_REGISTRY['heavenly-tahoe'];
    const station = heavenly.snotelTriplet;

    // Cache Heavenly grid metadata.
    journal.prepare('INSERT INTO nws_grid_cache VALUES (?,?,?,?,?,?,?)').run(
      heavenly.id, 'REV', 45, 92, 'https://api.weather.gov/gridpoints/REV/45,92', 2200, Date.parse('2026-12-08T10:00:00Z'),
    );

    const insertNws = journal.prepare(`INSERT INTO nws_weather_shadow VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertObs = feedback.prepare('INSERT INTO station_observations VALUES (?,?,?,?,?,?,?)');
    const insertFc = feedback.prepare('INSERT INTO station_forecasts VALUES (?,?,?,?,?,?,?,?,?,?,?)');

    // Hour 1 (local 09:00 PST = 17:00Z): causal NWS + causal Open-Meteo.
    // Observed temp = -5.0°C.
    // NWS raw = -2.4°C (err 2.6), NWS elev-adj = -5.0°C (err 0.0 -> beats OM!).
    // Open-Meteo model = -3.5°C (err 1.5), Open-Meteo weather = -3.0°C (err 2.0).
    const h1 = Date.parse('2026-12-08T17:00:00Z');
    insertNws.run(heavenly.id, station, h1, h1 - 3_600_000, h1 - 1_800_000, 2200, 2603, -2.4, -5.0, 1.5, 1.2, 'snow', 22.0);
    insertObs.run(heavenly.id, station, '2026-12-08', 9, 'tempC', '2026-12-08T17:00:00.000Z', -5.0);
    insertFc.run(heavenly.id, station, '2026-12-08', 9, 'tempC', '2026-12-08T14:00:00.000Z', 'v5', 'rev1', 2603, -3.5, -3.0);

    // Hour 2 (local 10:00 PST = 18:00Z): causal NWS + causal Open-Meteo.
    // Observed temp = -3.0°C.
    // NWS raw = -1.0°C (err 2.0), NWS elev-adj = -3.6°C (err 0.6 -> beats OM!).
    // Open-Meteo model = -1.5°C (err 1.5), Open-Meteo weather = -1.0°C (err 2.0).
    const h2 = Date.parse('2026-12-08T18:00:00Z');
    insertNws.run(heavenly.id, station, h2, h2 - 3_600_000, h2 - 1_800_000, 2200, 2603, -1.0, -3.6, 0.0, 0.0, 'none', 18.0);
    insertObs.run(heavenly.id, station, '2026-12-08', 10, 'tempC', '2026-12-08T18:00:00.000Z', -3.0);
    insertFc.run(heavenly.id, station, '2026-12-08', 10, 'tempC', '2026-12-08T14:00:00.000Z', 'v5', 'rev1', 2603, -1.5, -1.0);

    // Hour 3 (local 11:00 PST = 19:00Z): NON-CAUSAL NWS (issued AFTER target_at) — MUST be excluded!
    const h3 = Date.parse('2026-12-08T19:00:00Z');
    insertNws.run(heavenly.id, station, h3, h3 + 60_000, h3 + 60_000, 2200, 2603, -3.0, -3.0, 0, 0, 'none', 10);
    insertObs.run(heavenly.id, station, '2026-12-08', 11, 'tempC', '2026-12-08T19:00:00.000Z', -3.0);
    insertFc.run(heavenly.id, station, '2026-12-08', 11, 'tempC', '2026-12-08T14:00:00.000Z', 'v5', 'rev1', 2603, -2.0, -2.0);

    // Hour 4 (local 12:00 PST = 20:00Z): causal NWS, LATE Open-Meteo (issued after target_at) —
    // counts toward matchedTempHours (n=3) but NOT toward paired (n=2)!
    const h4 = Date.parse('2026-12-08T20:00:00Z');
    insertNws.run(heavenly.id, station, h4, h4 - 3_600_000, h4 - 1_800_000, 2200, 2603, 0.0, -2.0, 0.0, 0.0, 'none', 15.0);
    insertObs.run(heavenly.id, station, '2026-12-08', 12, 'tempC', '2026-12-08T20:00:00.000Z', -2.0);
    insertFc.run(heavenly.id, station, '2026-12-08', 12, 'tempC', '2026-12-08T20:30:00.000Z', 'v5', 'rev1', 2603, -2.0, -2.0);

    // Hour 5 (future: 22:00Z > now=21:00Z): counted in futureHours + coverage, not matched.
    const h5 = Date.parse('2026-12-08T22:00:00Z');
    insertNws.run(heavenly.id, station, h5, h5 - 7_200_000, h5 - 5_400_000, 2200, 2603, -1.0, -3.6, 2.0, 2.0, 'snow', 25.0);

    const now = new Date('2026-12-08T21:00:00Z');
    const report = await dailyValidation(journal, feedback, now, [heavenly]);

    expect(report.regionalWeatherShadow.status).toBe('available');
    const summary = report.regionalWeatherShadow.summary;
    expect(summary.issuedHours).toBe(3); // h1, h2, h4 (h3 non-causal excluded!)
    expect(summary.futureHours).toBe(1); // h5
    expect(summary.matchedTempHours).toBe(3);
    expect(summary.nwsRawMae).toBeCloseTo((2.6 + 2.0 + 2.0) / 3, 5);
    expect(summary.nwsAdjustedMae).toBeCloseTo((0.0 + 0.6 + 0.0) / 3, 5);
    expect(summary.paired).toMatchObject({
      hours: 2,
      dates: 1,
      adjustedBetter: 2,
      adjustedWorse: 0,
      adjustedTied: 0,
    });
    expect(summary.paired.nwsRawMae).toBeCloseTo(2.3, 5);
    expect(summary.paired.nwsAdjustedMae).toBeCloseTo(0.3, 5);
    expect(summary.paired.openMeteoModelMae).toBeCloseTo(1.5, 5);
    expect(summary.paired.openMeteoWeatherMae).toBeCloseTo(2.0, 5);
    expect(summary.coverage).toEqual({
      tempHours: 4,
      snowfallHours: 4,
      precipHours: 4,
      precipPhaseHours: 4,
      windHours: 4,
    });

    // Scorecard includes the additive NWS regional shadow section.
    const md = dailyScorecard(report);
    expect(md).toContain('## Regional weather shadow (NWS)');
    expect(md).toContain('2.30 / 0.30 / 1.50 / 2.00');
    expect(md).toContain('Heavenly');

    // Offline feedback store degrades cleanly without failing.
    const offlineShadow = await nwsWeatherShadowReport(journal, null, now, [heavenly]);
    expect(offlineShadow.status).toBe('feedback-unavailable');
    expect(offlineShadow.summary.issuedHours).toBe(3);
    expect(offlineShadow.summary.futureHours).toBe(1);

    // Fixed trial comparison contract remains strictly unchanged (no regionalWeatherShadow attached).
    const fixed = await fixedTrialComparison(feedback, report.trial, now.toISOString(), journal);
    expect(fixed.regionalWeatherShadow).toBeUndefined();
  });
});

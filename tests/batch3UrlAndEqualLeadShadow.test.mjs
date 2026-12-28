import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSimUrlSearch, parseSimUrlState } from '../src/sim/urlState.ts';
import { openJournal } from '../server/opening-journal.mjs';
import { openFeedbackStore } from '../server/feedback-store.mjs';
import { collectNwsWeatherShadow, nwsWeatherShadowReport } from '../server/nws-weather-shadow.mjs';
import { collectEcccWeatherShadow, ecccWeatherShadowReport } from '../server/eccc-weather-shadow.mjs';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Batch 3 — Non-sticky URL hour & Equal-Lead Multi-Issue Weather Shadow', () => {
  it('omits hour from URL search while following live clock and preserves explicit scrubbed hour', () => {
    const liveSearch = buildSimUrlSearch(
      {
        resort: 'heavenly-tahoe',
        profile: 'frontside_carver',
        hour: undefined,
        wx: 'live',
        crowd: 280,
        mix: 'balanced',
      },
      '?resort=heavenly-tahoe&hour=10&wx=live',
    );
    expect(liveSearch).not.toContain('hour=');
    expect(parseSimUrlState(liveSearch).hour).toBeUndefined();

    const scrubbedSearch = buildSimUrlSearch(
      {
        resort: 'heavenly-tahoe',
        profile: 'frontside_carver',
        hour: 13.5,
        wx: 'live',
        crowd: 280,
        mix: 'balanced',
      },
      liveSearch,
    );
    expect(scrubbedSearch).toContain('hour=13.5');
    expect(parseSimUrlState(scrubbedSearch).hour).toBe(13.5);
  });

  it('stores multiple distinct NWS issues per target hour and scores equal-lead issues fairly against Open-Meteo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ski-eq-nws-'));
    const journal = openJournal(dir, new Date('2026-12-26T00:00:00Z'));
    const db = openFeedbackStore(join(dir, 'feedback.sqlite'));
    try {
      const heavenly = RESORT_LIST.find(r => r.id === 'heavenly-tahoe');
      const targetAtIso = '2026-12-28T18:00:00Z'; // 10:00 PST on 2026-12-28
      const targetMs = Date.parse(targetAtIso);

      // Issue 1 (40h lead, far off: 4.0 C vs obs -4.0 C)
      const gridUrl = 'https://api.weather.gov/gridpoints/REV/42,84';
      const makeReq = (updateTime, tempC) => async (url) => {
        if (String(url).includes('/points/')) {
          return jsonResponse({
            properties: {
              gridId: 'REV', gridX: 42, gridY: 84, forecastGridData: gridUrl,
              elevation: { value: 2641, unitCode: 'wmoUnit:m' },
            },
          });
        }
        return jsonResponse({
          properties: {
            updateTime,
            elevation: { value: 2641, unitCode: 'wmoUnit:m' },
            temperature: { uom: 'wmoUnit:degC', values: [{ validTime: `${targetAtIso}/PT1H`, value: tempC }] },
            snowfallAmount: { uom: 'wmoUnit:mm', values: [] },
            quantitativePrecipitation: { uom: 'wmoUnit:mm', values: [] },
            weather: { values: [] },
            windSpeed: { uom: 'wmoUnit:km_h-1', values: [] },
          },
        });
      };

      const first = await collectNwsWeatherShadow(journal, {
        now: new Date('2026-12-27T02:00:00Z'), // 40h before target
        request: makeReq('2026-12-27T01:00:00Z', 4.0),
        resorts: [heavenly],
        pacingDelayMs: 0,
        minIntervalMs: 0,
      });
      expect(first.inserted).toBe(1);
      expect(first.insertedIssues).toBe(1);

      // Issue 2 (4h lead, accurate: -3.5 C vs obs -4.0 C)
      const second = await collectNwsWeatherShadow(journal, {
        now: new Date('2026-12-28T14:30:00Z'), // 3.5h before target
        request: makeReq('2026-12-28T14:00:00Z', -3.5),
        resorts: [heavenly],
        pacingDelayMs: 0,
        minIntervalMs: 0,
      });
      expect(second.inserted).toBe(0); // Legacy first-seen table stays immutable
      expect(second.insertedIssues).toBe(1); // Multi-issue table records newer issue

      // Seed observation (-4.0 C) and Open-Meteo forecast issued at 13:30Z (4.5h lead, -2.5 C -> 1.5 C error)
      db.prepare(`INSERT INTO station_observations (resort, station, date, hour, metric, observedAt, value)
        VALUES (?,?,?,?,?,?,?)`).run(
        'heavenly-tahoe', heavenly.snotelTriplet, '2026-12-28', 10, 'tempC', targetAtIso, -4.0,
      );
      db.prepare(`INSERT INTO station_forecasts (resort, station, date, hour, metric, issuedAt, model, revision, elevationM, value, weatherValue)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        'heavenly-tahoe', heavenly.snotelTriplet, '2026-12-28', 10, 'tempC', '2026-12-28T13:30:00Z', 'v6', 'rev1', 2641, -2.5, -2.5,
      );

      const report = await nwsWeatherShadowReport(journal, db, new Date('2026-12-28T20:00:00Z'), [heavenly]);
      // Legacy first-seen row had 41h lead and 8.0 C error
      expect(report.summary.paired.meanNwsLeadHours).toBeCloseTo(41, 1);
      expect(report.summary.paired.meanOpenMeteoLeadHours).toBeCloseTo(4.5, 1);
      expect(report.summary.paired.nwsRawMae).toBeCloseTo(8.0, 2);
      // Equal-lead matched the 4h-lead NWS issue (0.5 C error vs Open-Meteo 1.5 C error)
      expect(report.summary.equalLead.within3hLead.hours).toBe(1);
      expect(report.summary.equalLead.within3hLead.meanNwsLeadHours).toBeCloseTo(4.0, 1);
      expect(report.summary.equalLead.within3hLead.nwsRawMae).toBeCloseTo(0.5, 2);
      expect(report.summary.equalLead.within3hLead.rawBetter).toBe(1);
      expect(targetMs).toBeGreaterThan(0);
    } finally {
      journal.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stores multiple ECCC issues and reports equal-lead comparison', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ski-eq-eccc-'));
    const journal = openJournal(dir, new Date('2026-12-26T00:00:00Z'));
    const db = openFeedbackStore(join(dir, 'feedback.sqlite'));
    try {
      const whistler = RESORT_LIST.find(r => r.id === 'whistler-bc');
      const targetAtIso = '2026-12-28T18:00:00Z';
      const makePayload = (issuedIso, tempC) => ({
        properties: {
          hourlyForecastGroup: {
            timestamp: issuedIso,
            hourlyForecasts: [{
              timestamp: targetAtIso,
              temperature: { value: { en: tempC }, units: { en: 'C' } },
              lop: { value: { en: 20 } },
              condition: { en: 'Cloudy' },
              wind: { speed: { value: { en: 10 }, units: { en: 'km/h' } } },
            }],
          },
        },
      });
      await collectEcccWeatherShadow(journal, {
        now: new Date('2026-12-27T19:00:00Z'),
        request: async () => jsonResponse(makePayload('2026-12-27T18:00:00Z', 10)),
        resorts: [whistler],
        pacingDelayMs: 0,
        minIntervalMs: 0,
      });
      const r2 = await collectEcccWeatherShadow(journal, {
        now: new Date('2026-12-28T15:00:00Z'),
        request: async () => jsonResponse(makePayload('2026-12-28T14:00:00Z', 2)),
        resorts: [whistler],
        pacingDelayMs: 0,
        minIntervalMs: 0,
      });
      expect(r2.inserted).toBe(0);
      expect(r2.insertedIssues).toBe(1);
      const report = await ecccWeatherShadowReport(journal, db, new Date('2026-12-28T20:00:00Z'), [whistler]);
      expect(report.summary.equalLead).toBeDefined();
    } finally {
      journal.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

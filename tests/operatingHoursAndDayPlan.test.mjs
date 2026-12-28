import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openJournal, operationsStatusCoverage, recordOperationsStatus } from '../server/opening-journal.mjs';
import { fetchResortOperations, inOperationsPollingWindow, isBlockedLiveOperationsProvider, operationsPollingWindow } from '../server/resort-operations.mjs';
import { buildDayPlan, planTiming, recommendedTripHour } from '../src/sim/dayPlan.ts';
import { operationAppliesToHour, operationAt } from '../src/sim/forecastTrust.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { importedResorts } from '../src/sim/resorts/importedResorts.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

const cleanup = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

function makeWeather(clock, date = '2026-12-06') {
  const prev = new Date(Date.parse(date + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
  const time = [prev, date].flatMap(d => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  const hourly = {
    time,
    temperature_2m: time.map(() => -5),
    rain: time.map(() => 0),
    snowfall: time.map(() => 1.5),
    snow_depth: time.map(() => 1.2),
    wind_speed_10m: time.map(() => 10),
  };
  return [0, 1].map(() => ({ current: { time: clock }, hourly: structuredClone(hourly) }));
}

describe('Resort operating hours, night-skiing polling, and day-plan eligibility', () => {
  it('extends operator polling into verified night-skiing hours while keeping day-only resorts quiet after 16:00', async () => {
    expect(operationsPollingWindow(importedResorts['rusutsu-jp'].operations)).toEqual({ startHour: 5, endHour: 20 });
    expect(operationsPollingWindow(importedResorts['niseko-jp'].operations)).toEqual({ startHour: 5, endHour: 20 });
    expect(operationsPollingWindow(importedResorts['cypress-bc'].operations)).toEqual({ startHour: 5, endHour: 22 });
    expect(operationsPollingWindow(importedResorts['epic-stevens-pass-wa'].operations)).toEqual({ startHour: 5, endHour: 22 });
    expect(operationsPollingWindow(importedResorts['ikon-bri'].operations)).toEqual({ startHour: 5, endHour: 21 });
    expect(operationsPollingWindow(importedResorts['heavenly-tahoe'].operations)).toEqual({ startHour: 5, endHour: 16 });
    expect(operationsPollingWindow(importedResorts['whistler-bc'].operations)).toEqual({ startHour: 5, endHour: 16 });
    expect(inOperationsPollingWindow(importedResorts['rusutsu-jp'].operations, 19)).toBe(true);
    expect(inOperationsPollingWindow(importedResorts['rusutsu-jp'].operations, 20)).toBe(false);
    expect(inOperationsPollingWindow(importedResorts['heavenly-tahoe'].operations, 16)).toBe(false);

    // 19:30 JST (10:30Z): Rusutsu (pollUntilHour: 20) polls and parses live night-skiing status.
    const rusutsu = getResortProfile('rusutsu-jp');
    const nightJst = new Date('2026-12-06T10:30:00Z');
    const freshSec = Math.floor((+nightJst - 5 * 60_000) / 1000);
    let rusutsuCalls = 0;
    const rusutsuFetch = async () => {
      rusutsuCalls++;
      return Response.json({
        other: { update: String(freshSec) },
        lift: [{ k: 'ig', nm: 'イゾラゴンドラ', stat: '運転中', sh: '9', sm: '0', eh: '20', em: '0', remark: '' }],
        trail: { isola: [], east: [], west: [{ k: 'wm-fm', nm: 'ファミリーコース', stat: 'オープン' }], spark: [] },
      });
    };
    const obs = await fetchResortOperations(rusutsu, nightJst, rusutsuFetch);
    expect(rusutsuCalls).toBe(1);
    expect(obs).toMatchObject({ resortId: 'rusutsu-jp', hour: 19, lift: 'open', hours: { open: 9, close: 20 } });

    // 20:05 JST (11:05Z): Rusutsu polling window is closed -> 0 HTTP calls.
    rusutsuCalls = 0;
    expect(await fetchResortOperations(rusutsu, new Date('2026-12-06T11:05:00Z'), rusutsuFetch)).toBeNull();
    expect(rusutsuCalls).toBe(0);

    // 16:10 PST (2026-12-07T00:10Z): Heavenly (day-only, default endHour: 16) stays quiet -> 0 HTTP calls.
    let heavenlyCalls = 0;
    const heavenly = getResortProfile('heavenly-tahoe');
    const heavenlyRes = await fetchResortOperations(heavenly, new Date('2026-12-07T00:10:00Z'), async () => {
      heavenlyCalls++;
      return new Response('', { status: 200 });
    });
    expect(heavenlyRes).toBeNull();
    expect(heavenlyCalls).toBe(0);

    // Daily validator journal respects resort-aware polling windows.
    const dir = mkdtempSync(join(tmpdir(), 'ski-night-ops-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const journal = openJournal(dir, nightJst);
    cleanup.push(() => journal.close());
    recordOperationsStatus(journal, rusutsu, null, nightJst);
    expect(operationsStatusCoverage(journal, rusutsu, '2026-12-06')).toMatchObject({ state: 'unverified', attempts: 1 });
    recordOperationsStatus(journal, rusutsu, obs, nightJst);
    expect(operationsStatusCoverage(journal, rusutsu, '2026-12-06')).toMatchObject({ state: 'observed', primaryLift: 'open', attempts: 2 });
    // After day-only close (16:10 PST), Heavenly does not log a false unverified attempt.
    recordOperationsStatus(journal, heavenly, null, new Date('2026-12-07T00:10:00Z'));
    expect(operationsStatusCoverage(journal, heavenly, '2026-12-06')).toMatchObject({ state: 'awaiting-poll', attempts: 0 });
    // Blocked live operator providers (Vail/Aspen) record 'blocked' during ski hours and skip futile live polling.
    expect(isBlockedLiveOperationsProvider('vail')).toBe(true);
    expect(isBlockedLiveOperationsProvider('aspen')).toBe(true);
    expect(isBlockedLiveOperationsProvider('reportpal')).toBe(false);
    recordOperationsStatus(journal, heavenly, null, new Date('2026-12-06T17:10:00Z'));
    expect(operationsStatusCoverage(journal, heavenly, '2026-12-06')).toMatchObject({ state: 'blocked', attempts: 1 });
  });

  it('clips day-plan windows accurately to fractional verified lift hours and supports extended close > 16', async () => {
    const resort = getResortProfile('rusutsu-jp');
    const sector = await loadResortSectorTerrain('rusutsu-jp');
    const now = new Date('2026-12-06T00:30:00Z'); // 09:30 JST
    const feed = { ...parseOpenMeteoResortPayload(resort, makeWeather('2026-12-06T09:00')), fetchedAtMs: +now };
    const snap = new MountainConditionsEngine(resort, sector).setLiveFeed(feed, 9.5);
    const timing = planTiming(sector);

    // Verified fractional hours 09:15–15:30: 08:00–09:15 closed, 09:15–15:30 eligible skiing, 15:30–16:00 closed.
    const fractionalOps = {
      resortId: resort.id, sectorId: sector.id, date: '2026-12-06', hour: 9,
      observedAt: now.toISOString(), lift: 'open', hours: { open: 9.25, close: 15.5 }, trails: {},
    };
    const plan = buildDayPlan(snap, sector, 'frontside_carver', 'expert', 8, fractionalOps, timing, 9);
    expect(plan[0]).toMatchObject({ start: 8, end: 9.25, pause: 'closed' });
    expect(plan[1]).toMatchObject({ start: 9.25, end: 10 });
    expect(plan[1].trail).toBeDefined();
    expect(plan.at(-2)?.end).toBe(15.5);
    expect(plan.at(-2)?.trail).toBeDefined();
    expect(plan.at(-1)).toMatchObject({ start: 15.5, end: 16, pause: 'closed' });

    const bestFrac = recommendedTripHour(snap, sector, 'frontside_carver', 'expert', fractionalOps, now);
    expect(bestFrac).not.toBeNull();
    expect(bestFrac).toBeGreaterThanOrEqual(10); // 09:00 is before 09:15 opening
    expect(bestFrac).toBeLessThanOrEqual(15);

    // Extended night-skiing hours 08:30–20:00: 08:00–08:30 closed, 08:30–16:00 eligible within daylight snow window.
    const nightOps = { ...fractionalOps, hours: { open: 8.5, close: 20 } };
    const nightPlan = buildDayPlan(snap, sector, 'frontside_carver', 'expert', 8, nightOps, timing, 9);
    expect(nightPlan[0]).toMatchObject({ start: 8, end: 8.5, pause: 'closed' });
    expect(nightPlan[1]).toMatchObject({ start: 8.5, end: 10 });
    expect(nightPlan.at(-1)?.end).toBe(16);
    expect(nightPlan.at(-1)?.pause).toBeUndefined();
    const bestNight = recommendedTripHour(snap, sector, 'frontside_carver', 'expert', nightOps, now);
    expect(bestNight).not.toBeNull();
    expect(bestNight).toBeGreaterThanOrEqual(9);
    expect(bestNight).toBeLessThan(16);
  });

  it('applies fresh cross-hour closures across remaining ski hours without projecting pre-opening closures', async () => {
    const resort = getResortProfile('rusutsu-jp');
    const sector = await loadResortSectorTerrain('rusutsu-jp');
    const observedAt = '2026-12-06T00:50:00.000Z'; // 09:50 JST (ops.hour = 9)
    const now = new Date('2026-12-06T01:05:00.000Z'); // 10:05 JST (15 min old, live currentHour = 10)
    const feed = { ...parseOpenMeteoResortPayload(resort, makeWeather('2026-12-06T10:00')), fetchedAtMs: +now };
    const snap = new MountainConditionsEngine(resort, sector).setLiveFeed(feed, 10);
    const timing = planTiming(sector);
    const loopTrails = timing.trailIds.map(idx => sector.trailSummaries[idx]);
    const closedTrail = loopTrails[0];

    const ops = {
      resortId: resort.id, sectorId: sector.id, date: '2026-12-06', hour: 9,
      observedAt, lift: 'open', hours: { open: 9, close: 16 },
      trails: { [closedTrail.id]: 'closed' },
    };

    // Point-in-time status badges stay bounded to ops.hour / currentHour.
    expect(operationAppliesToHour(ops, '2026-12-06', 9, 10)).toBe(true);
    expect(operationAppliesToHour(ops, '2026-12-06', 10, 10)).toBe(true);
    expect(operationAppliesToHour(ops, '2026-12-06', 14, 10)).toBe(false);
    expect(operationAt(ops, '2026-12-06', 10, closedTrail.id, 10)).toBe('closed');
    expect(operationAt(ops, '2026-12-06', 14, closedTrail.id, 10)).toBe('unknown');

    // Confirmed mid-day trail closure stays excluded across the rest of today's day plan (10:00–16:00).
    const plan = buildDayPlan(snap, sector, 'frontside_carver', 'expert', 10, ops, timing, 10);
    expect(plan.every(l => l.trail?.id !== closedTrail.id)).toBe(true);

    // Confirmed mid-day closed primary lift pauses the remaining day (10:00–16:00) and blocks recommendedTripHour.
    const liftClosedOps = {
      ...ops, lift: 'unknown', lifts: { [sector.podLifts[0].name]: 'closed' },
    };
    const closedPlan = buildDayPlan(snap, sector, 'frontside_carver', 'expert', 10, liftClosedOps, timing, 10);
    expect(closedPlan[0]).toMatchObject({ start: 10, end: 16, pause: 'closed' });
    expect(recommendedTripHour(snap, sector, 'frontside_carver', 'expert', liftClosedOps, now)).toBeNull();

    // Pre-opening closure snapshot (08:00 before 09:00 opening) must NOT block afternoon skiing.
    const preOpenOps = {
      ...liftClosedOps, hour: 8, hours: { open: 9, close: 16 },
      trails: { [closedTrail.id]: 'closed' },
    };
    const preOpenPlan = buildDayPlan(snap, sector, 'frontside_carver', 'expert', 8, preOpenOps, timing, 8);
    expect(preOpenPlan[0]).toMatchObject({ start: 8, end: 9, pause: 'closed' });
    expect(preOpenPlan.some(l => l.start >= 9 && l.trail)).toBe(true);

    // Stale (> 60 min) observation is rejected by recommendedTripHour.
    const staleNow = new Date('2026-12-06T02:00:00.000Z'); // 70 min after 09:50 JST
    expect(recommendedTripHour(snap, sector, 'frontside_carver', 'expert', ops, staleNow)).toBeNull();
  });
});

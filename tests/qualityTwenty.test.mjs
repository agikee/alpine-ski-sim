import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { stationForecastSamples } from '../server/engine-validation.mjs';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { buildResortPublication } from '../server/publish-forecasts.mjs';
import { forecastCaptureBatches } from '../server/capture-forecasts.mjs';
import { compareQuality } from '../scripts/compare-simulation-quality.mjs';

const dataset = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/heavenlyConditionsValidation.json.gz', import.meta.url))));
const resort = RESORT_LIST.find(r => r.id === dataset.resortId);
const day = dataset.days[0];
const copy = d => structuredClone(d.archivePair);

it('pairs summit hours by timestamp, rejects missing history, and accepts the real spring clock change', () => {
  const raw = copy(day), clean = parseOpenMeteoResortPayload(resort, raw);
  for (const values of Object.values(raw[1].hourly)) values.unshift(values[0]);
  raw[1].hourly.time[0] = '2021-11-30T07:00';
  expect(parseOpenMeteoResortPayload(resort, raw).hourlySlots).toEqual(clean.hourlySlots);
  for (const block of raw) {
    const missing = block.hourly.time.indexOf(day.date + 'T03:00');
    for (const values of Object.values(block.hourly)) values.splice(missing, 1);
  }
  expect(parseOpenMeteoResortPayload(resort, raw).completeForecast).toBe(false);
  const duplicated = copy(day);
  for (const block of duplicated) {
    const i = block.hourly.time.indexOf(day.date + 'T12:00');
    for (const values of Object.values(block.hourly)) values.splice(i, 0, values[i]);
  }
  expect(parseOpenMeteoResortPayload(resort, duplicated).completeForecast).toBe(false);
  const outOfRange = { ...resort, snotelElevationM: resort.summitElevationM + 100 };
  const station = { triplet: resort.snotelTriplet, stationName: 'outside', snowDepthCm: 999, observedAt: day.openingInput.utc };
  const checked = parseOpenMeteoResortPayload(outOfRange, day.archivePair, station);
  expect(checked.snotel).toBeNull();
  const spring = dataset.days.find(d => d.date === '2026-03-08');
  expect(parseOpenMeteoResortPayload(resort, spring.archivePair).completeForecast).toBe(true);
});

it('uses a signed depth gradient, reported phase totals and elevation-specific fresh cover only in the trial', async () => {
  const raw = copy(day);
  for (const [index, block] of raw.entries()) {
    const h = block.hourly;
    h.snow_depth.fill(index ? 0.5 : 1);
    h.snowfall.fill(index ? 3 : 0);
    h.rain.fill(index ? 0 : 2);
    h.temperature_2m.fill(-4);
    h.wet_bulb_temperature_2m = h.time.map(() => index ? -7 : -6);
    h.shortwave_radiation.fill(null);
  }
  const regular = parseOpenMeteoResortPayload(resort, raw);
  const feed = parseOpenMeteoResortPayload(resort, raw, null, day.date, true);
  expect(regular.elevationWeather).toBeUndefined();
  await expect(buildResortPublication(resort, feed)).rejects.toThrow('private replay');
  expect(forecastCaptureBatches(resort, {}, feed)).toEqual([]);
  expect(feed.elevationWeather).toEqual({ freshBaseCm: 0, freshSummitCm: 72 });
  expect(feed.hourlySlots[0]).toMatchObject({ baseSnowDepthCm: 100, summitSnowDepthCm: 50, shortwaveMissing: true });
  const engine = new MountainConditionsEngine(resort);
  const opening = engine.setLiveFeed(feed, 8);
  expect(opening.summitDepthCm).toBeLessThan(opening.baseDepthCm);
  const h = engine.solveAtHour(9).currentPoint;
  expect(h.wetBulbTempC).toBe(-6);
  expect(h.rainMmHr).toBe(2);
  expect(engine.snapshot.baseDepthCm).toBeCloseTo(100);
  const idx = raw[1].hourly.time.indexOf(day.date + 'T10:00');
  raw[1].hourly.snowfall[idx] = 12;
  const pulse = parseOpenMeteoResortPayload(resort, raw, null, day.date, true);
  expect(engine.setLiveFeed(pulse, 9.25).currentPoint.snowfallCmHr).toBe(12);
  expect(engine.solveAtHour(10.25).currentPoint.snowfallCmHr).toBe(3);
  raw[0].hourly.rain.fill(0);
  raw[0].hourly.wet_bulb_temperature_2m.fill(2);
  const dryBase = parseOpenMeteoResortPayload(resort, raw, null, day.date, true);
  expect(engine.setLiveFeed(dryBase, 10).isRainingAtBase).toBe(false);
});

it('advances fractional snow physics and restores the exact result after a rewind', async () => {
  const sector = await loadResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
  engine.setOverrides({ snowfallCmHr: 5, basePeakTempC: -8 });
  const whole = engine.solveAtHour(10).summitDepthCm;
  const middle = engine.solveAtHour(10.125).summitDepthCm;
  const next = engine.solveAtHour(10.25).summitDepthCm;
  expect(middle).toBeGreaterThan(whole);
  expect(middle).toBeLessThan(next);
  engine.solveAtHour(15);
  expect(engine.solveAtHour(10.125).summitDepthCm).toBeCloseTo(middle, 9);
});

it('scores the hourly depth summaries identically to full solves and supports older editions', async () => {
  const sector = await loadResortSectorTerrain(resort.id);
  const feed = parseOpenMeteoResortPayload(resort, day.archivePair);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 });
  const station = { depth: true, temperature: true, elevationFraction: 0.4, elevationM: resort.baseElevationM + 0.4 * (resort.summitElevationM - resort.baseElevationM) };
  const solve = vi.spyOn(engine, 'solveAtHour');
  const fast = stationForecastSamples(resort, engine, feed, { hour: 7 }, station);
  expect(solve).not.toHaveBeenCalled();
  for (const p of engine.snapshot.hourly) { delete p.summitDepthCm; delete p.baseDepthCm; }
  const legacy = stationForecastSamples(resort, engine, feed, { hour: 7 }, station);
  expect(solve).toHaveBeenCalledTimes(9);
  expect(fast).toEqual(legacy);
});

it('rejects a holdout comparison if either side changes the target observation', () => {
  const row = { metric: 'snowDepthCm', split: 'holdout', utc: 'a', date: '2026-01-01', observed: 2, simulated: 1, baseline: 1 };
  const a = { station: { id: 'one' }, resortId: 'r', rows: [row] };
  expect(() => compareQuality(a, { ...a, rows: [{ ...row, observed: 3 }] })).toThrow('Different observation');
  const surface = { ...row, metric: 'trailSurface', observed: 'firm', simulated: 'soft', baseline: 'soft', location: { trailId: 'a', progress: 0.5 } };
  const reports = { ...a, rows: [surface, { ...surface, location: { ...surface.location, trailId: 'b' } }] };
  expect(compareQuality(reports, { ...reports, rows: reports.rows.map(item => ({ ...item, simulated: 'firm' })) }).trailSurfaces.holdout)
    .toMatchObject({ reports: 2, currentMissedFirm: 2, trialMissedFirm: 0 });
  const b = { ...a, rows: [row, { ...row, utc: 'b', baseline: null, simulated: 99 }] };
  expect(compareQuality(b, b).metrics['holdout/snowDepthCm']).toMatchObject({
    hours: 2, baselineHours: 1, baselineMAE: 1, currentMAEWithBaseline: 1, currentMAE: 49,
  });
  expect(compareQuality(a, { ...a, rows: [{ ...row, simulated: 2 }] }).metrics['holdout/snowDepthCm']).toMatchObject({ hours: 1, betterDates: 1, trialMAE: 0, currentMAE: 1 });
});

it('keeps riders and lifts stationary at zero time and respects sub-millisecond steps', () => {
  const sim = new SkierSimulation();
  const start = sim.simTime;
  for (const dt of [0, -1, NaN, Infinity]) sim.step(dt);
  expect(sim.simTime).toBe(start);
  sim.step(0.0002);
  expect(sim.simTime - start).toBeCloseTo(0.0002, 8);
});

it('stops a rider sweeping across a whole terminal while allowing a parallel near miss and a high airborne crossing', async () => {
  const { TerminalFootprint } = await import('../src/sim/SlopeContacts.ts');
  const terminal = new TerminalFootprint(0, 0, 0, Math.PI / 4, 1.5);
  const rider = { x: 22, z: 0, y: 0, vx: 24, vz: 0, yaw: 0 };
  expect(terminal.resolve(rider, -22, 0)).toBe(true);
  expect(terminal.contains(rider)).toBe(false);
  expect(terminal.resolve({ ...rider, x: 22, z: 16 }, -22, 16)).toBe(false);
  expect(terminal.resolve({ ...rider, x: 22, y: terminal.top + 1, airborne: true }, -22, 0)).toBe(false);
});

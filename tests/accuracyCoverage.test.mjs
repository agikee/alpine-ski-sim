import { expect, it } from 'vitest';
import { publishedAccuracyCoverage } from '../server/accuracy-coverage.mjs';
import { crowdCoverage, crowdEvidence } from '../server/crowd-validation.mjs';
import { parseResortOperations } from '../server/resort-operations.mjs';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

const resort = getResortProfile('heavenly-tahoe');

it('retains out-of-sector evidence, rejects ambiguous names, and expires the atlas coverage independently', () => {
  const now = new Date('2026-02-14T17:10:00Z');
  const config = { provider: 'vail', area: 'California', url: 'https://example.test/' };
  const sector = { id: 'default', spec: { lift: { name: 'Canyon Express' } }, trailSummaries: [{ id: 'main', name: 'Main' }] };
  const source = { Date: now.toISOString(), IsSuccessful: true,
    Lifts: [{ Name: 'Canyon Express', Status: 'Open' }, { Name: 'Ridge Lift', Status: 'On Hold' }],
    GroomingAreas: [{ Name: 'California', Trails: [{ Name: 'Main', IsOpen: true }, { Name: 'Link', IsOpen: true }] },
      { Name: 'Nevada', Trails: [{ Name: 'Traverse', IsOpen: false }, { Name: 'Link', IsOpen: false }] }] };
  const operations = parseResortOperations(`FR.TerrainStatusFeed = ${JSON.stringify(source)};\n`, config, resort, sector, now);
  expect(operations.trails).toEqual({ main: 'open' });
  expect(operations.atlas).toEqual({ lifts: { canyonexpress: 'open', ridgelift: 'hold' }, trails: { main: 'open', traverse: 'closed' } });
  const feature = (name, kind, extra = {}) => ({ id: name, name, kind, ref: '', ...extra });
  const network = { resortId: resort.id, features: [feature('Main', 'run'), feature('Traverse', 'run'), feature('Link', 'run'),
    feature('Canyon Express', 'lift'), feature('Ridge Lift', 'lift'), feature('Ridge Connector', 'lift', { aliases: ['Ridge Lift'] })], listings: [] };
  const feed = { resortId: resort.id, fetchedAtMs: +now, localTimeIso: '2026-02-14T09:00', forecastDate: '2026-02-14',
    completeForecast: true, operations };
  expect(publishedAccuracyCoverage(resort, network, feed, now)).toMatchObject({ forecast: { state: 'Weather forecast' },
    operations: { state: 'current', lifts: { mapped: 3, withStatus: 1 }, trails: { mapped: 3, withStatus: 2 } } });
  expect(publishedAccuracyCoverage(resort, network, feed, new Date(+now + 3_600_001)).operations)
    .toMatchObject({ state: 'stale', lifts: { withStatus: 0 }, trails: { withStatus: 0 } });
});

it('only uses visit counts available before the target ski day and compares the forecast with a simple baseline', () => {
  const observations = crowdEvidence({ version: 1, observations: [
    ['2026-02-01', 400], ['2026-02-02', 100], ['2026-02-05', 200], ['2026-02-07', 300],
    ['2026-02-14', 900, '2026-02-24'], ['2026-02-21', 500], ['2026-02-28', 600],
    ['2026-02-15', 2000, '2026-03-15'],
  ].map(([date, uniqueVisitors, available = date]) => ({ resort: resort.id, date, uniqueVisitors, availableAt: available + 'T23:00:00Z' })) });
  expect(crowdCoverage(observations, resort.id, '2026-02-22').estimate).toEqual({
    method: 'weekday or weekend', samples: 3, estimate: 400, historicalRange: [340, 460], baseline: 300,
  });
  expect(crowdCoverage(observations, resort.id, '2026-03-07')).toMatchObject({ observedDates: 7, scoredDates: 4,
    estimate: { method: 'same weekday', estimate: 550, samples: 4 }, mae: expect.any(Number), baselineMae: expect.any(Number) });
  expect(crowdCoverage(observations, 'niseko-jp', '2026-03-07')).toMatchObject({ estimate: null, scoredDates: 0, mae: null });
});

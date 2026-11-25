import { expect, it } from 'vitest';
import { measureBetaAvailability, trialWindow } from '../server/heavenly-beta-trial.mjs';

it('scores only completed ski checkpoints and reports stale forecasts and unknown lift status separately', () => {
  const date = '2026-11-25';
  const now = new Date(date + 'T16:45Z');
  const feed = (minute, operations) => ({ fetchedAtMs: Date.parse(date + 'T' + minute + 'Z'),
    forecastDate: date, localTimeIso: date + 'T08:00', completeForecast: true, operations });
  const editions = [
    feed('16:00', { date, observedAt: date + 'T16:00Z', lift: 'open' }),
    feed('16:40', { date, observedAt: date + 'T15:00Z', lift: 'closed' }),
  ];
  expect(measureBetaAvailability(editions, trialWindow(date, 3, now))).toEqual({ from: date, through: date, days: {
    [date]: { editions: 2, skiCheckpoints: 4, freshForecasts: 3, staleOrMissingForecasts: 1,
      confirmedLiftStatus: 3, unknownLiftStatus: 1 },
  } });
});

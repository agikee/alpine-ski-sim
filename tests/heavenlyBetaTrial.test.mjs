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
      confirmedLiftStatus: 3, unknownLiftStatus: 1, unknownLiftReasons: { expiredObservation: 1 } },
  } });
});

it('accounts for each unknown lift checkpoint without inferring a closure', () => {
  const date = '2026-11-25';
  const at = time => Date.parse(date + 'T' + time + 'Z');
  const feed = (time, operations) => ({ fetchedAtMs: at(time), forecastDate: date,
    localTimeIso: date + 'T08:00', completeForecast: true, operations });
  const observation = { date, observedAt: date + 'T16:30Z' };
  const editions = [
    feed('16:15'), feed('16:30', { ...observation, lift: 'scheduled' }),
    feed('16:45', { ...observation, lift: 'unknown' }),
    feed('17:00', { ...observation, lift: 'open', resortId: 'another-resort' }),
    feed('17:15', { ...observation, lift: 'closed' }),
  ];
  const now = new Date(at('17:15'));
  const day = measureBetaAvailability(editions, trialWindow(date, 1, now)).days[date];
  expect(day.skiCheckpoints).toBe(6);
  expect(day.confirmedLiftStatus).toBe(1);
  expect(day.unknownLiftStatus).toBe(5);
  expect(day.unknownLiftReasons).toEqual({ noEdition: 1, noPublishedObservation: 1, scheduledOnly: 1,
    noConfirmedPrimaryLift: 1, inapplicableObservation: 1 });
});

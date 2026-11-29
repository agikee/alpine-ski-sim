import { shiftDate } from './opening-journal.mjs';

// All currently supported resorts have completed a given local ski date by the next Pacific midnight.
const pacific = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric',
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function midnightBatchAt(date) {
  const target = Date.parse(date + 'T00:15:00Z');
  // Translate the Pacific wall time to an instant using the offset on the target date.
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const wall = Date.parse(pacific.format(instant).replace(' ', 'T') + 'Z');
    if (wall === target) return instant;
    instant += target - wall;
  }
  throw new Error('Could not resolve Pacific feedback batch time.');
}

export function feedbackBatchWindow(now = new Date()) {
  const date = pacific.format(now).slice(0, 10);
  const todayAt = midnightBatchAt(date);
  const before = +now < todayAt;
  return { throughSkiDate: shiftDate(date, before ? -2 : -1), nextAt: before ? todayAt : midnightBatchAt(shiftDate(date, 1)) };
}

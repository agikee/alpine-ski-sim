import { RESORT_REGISTRY } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';

const isDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
const weekday = date => new Date(date).getUTCDay();
const weekend = date => [0, 6].includes(weekday(date));
const quantile = (sorted, q) => {
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  return Math.round(sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower));
};

export function crowdEvidence(packet) {
  if (packet?.version !== 1 || !Array.isArray(packet.observations)) throw new Error('Expected a version 1 visit observation packet.');
  const seen = new Set();
  return packet.observations.map(({ resort, date, uniqueVisitors, availableAt }, i) => {
    const profile = Object.hasOwn(RESORT_REGISTRY, resort) && RESORT_REGISTRY[resort];
    const instant = new Date(availableAt);
    const availableDay = profile && Number.isFinite(+instant) && typeof availableAt === 'string' &&
      /(?:Z|[+-]\d\d:\d\d)$/.test(availableAt) && resortClock(profile.regionId, instant).date;
    if (!profile || !isDate(date) || !availableDay || availableDay < date || !Number.isSafeInteger(uniqueVisitors) || uniqueVisitors < 0) {
      throw new Error(`Invalid visit observation at row ${i + 1}.`);
    }
    const key = `${resort}/${date}`;
    if (seen.has(key)) throw new Error(`Duplicate visit observation for ${key}.`);
    seen.add(key);
    return { resort, date, uniqueVisitors, availableDay };
  });
}

function estimate(history, date) {
  const known = history.filter(row => row.date < date && row.availableDay < date);
  const sameWeekday = known.filter(row => weekday(row.date) === weekday(date));
  const sameDayType = known.filter(row => weekend(row.date) === weekend(date));
  const [method, matching] = sameWeekday.length >= 3 ? ['same weekday', sameWeekday]
    : sameDayType.length >= 3 ? ['weekday or weekend', sameDayType] : ['all prior dates', known];
  const visits = matching.map(row => row.uniqueVisitors).sort((a, b) => a - b);
  const baseline = known.map(row => row.uniqueVisitors).sort((a, b) => a - b);
  if (visits.length < 3) return null;
  return { method, samples: visits.length, estimate: quantile(visits, 0.5),
    historicalRange: [quantile(visits, 0.2), quantile(visits, 0.8)], baseline: quantile(baseline, 0.5) };
}

export function crowdCoverage(observations, resort, date) {
  const history = observations.filter(row => row.resort === resort);
  const errors = [];
  for (const row of history.filter(row => row.availableDay <= date && row.date < date)) {
    const prediction = estimate(history, row.date);
    if (!prediction) continue;
    errors.push([Math.abs(prediction.estimate - row.uniqueVisitors), Math.abs(prediction.baseline - row.uniqueVisitors)]);
  }
  const mae = column => errors.length ? errors.reduce((sum, row) => sum + row[column], 0) / errors.length : null;
  return { observedDates: history.filter(row => row.availableDay <= date && row.date < date).length,
    estimate: estimate(history, date), scoredDates: errors.length, mae: mae(0), baselineMae: mae(1) };
}

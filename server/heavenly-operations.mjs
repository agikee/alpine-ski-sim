import { OPERATIONS_SOURCE } from '../src/sim/forecastTrust.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { parseResortOperations } from './resort-operations.mjs';
import { writeFeedbackBatches } from './feedback-store.mjs';

const resort = getResortProfile('heavenly-tahoe');
const config = imported[resort.id].operations;

export function parseOperations(html, sector, now = new Date()) {
  const result = parseResortOperations(html, config, resort, sector, now);
  return result && withCompleteTrailStatuses(result, sector);
}

function withCompleteTrailStatuses(result, sector) {
  return { ...result, trails: Object.fromEntries(sector.trailSummaries.map(trail => [trail.id,
    result.lift === 'closed' || result.trails[trail.id] === 'closed' ? 'closed'
      : result.lift === 'open' ? result.trails[trail.id] ?? 'unknown' : 'unknown'])) };
}

export async function captureOperations(db, sector, now = new Date(), alreadyFetched) {
  let observation;
  if (alreadyFetched?.resortId === resort.id && alreadyFetched?.sectorId === sector.id) {
    observation = withCompleteTrailStatuses(alreadyFetched, sector);
  } else {
    const response = await fetch(OPERATIONS_SOURCE, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Official status HTTP ${response.status}`);
    observation = parseOperations(await response.text(), sector, now);
  }
  if (!observation) return;
  const { observedAt, date, hour, ...detail } = observation;
  await writeFeedbackBatches(db, [{ table: 'pilot_operations', rows: [[observedAt, date, hour, JSON.stringify(detail)]],
    conflict: 'ON CONFLICT (observedAt) DO NOTHING' }]);
}

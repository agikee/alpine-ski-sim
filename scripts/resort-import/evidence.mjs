import { check, httpsUrl, timestamp } from './manifest.mjs';

export function inventoryCoverage(pin, asOf) {
  if (!pin) return { status: 'missing', sources: [], listings: 0 };
  const { sources, listings, capturedAt } = pin;
  check(timestamp(capturedAt) <= asOf && Array.isArray(sources) && sources.length && sources.every(httpsUrl) &&
    Array.isArray(listings) && listings.length && listings.every(row => Array.isArray(row) && row.length === 3 &&
    ['run', 'lift'].includes(row[0]) && typeof row[1] === 'string' && row[1].trim() && typeof row[2] === 'string'),
  'Invalid operator inventory snapshot');
  return { status: 'ready', sources, capturedAt, listings: listings.length };
}

export function observationsCoverage(pin, asOf) {
  if (!pin) return { status: 'missing', observations: [] };
  check(Array.isArray(pin.observations), 'Expected observations array');
  const observations = pin.observations.map(row => {
    const { kind, source, observedAt } = row;
    const observed = timestamp(observedAt);
    check(['operator', 'station', 'firsthand'].includes(kind) && httpsUrl(source) && observed <= asOf &&
      observedAt.includes('T'), 'Invalid observation source or observedAt');
    return { ...row, status: asOf - observed > 24 * 3600_000 ? 'stale' : 'recent' };
  });
  return { status: observations.some(row => row.status === 'recent') ? 'ready' : observations.length ? 'stale' : 'missing', observations };
}

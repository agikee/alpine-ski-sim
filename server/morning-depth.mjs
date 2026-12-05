import { scoringStation } from './engine-validation.mjs';
import { validationStation } from './station-observations.mjs';
import { firstDepthReceipt, wallTime } from './opening-journal.mjs';

const hourMs = 3600000;

// Interpret the wall clock using the resort's rules on that date, including coastal BC.
export function resortInstant(region, date, hhmm) {
  const target = Date.parse(date + 'T' + hhmm + ':00Z');
  let at = target;
  for (let i = 0; i < 3; i++) {
    const wall = wallTime(region, at);
    const offset = target - (Date.parse(wall.date + 'T00:00Z') + wall.minutes * 60000);
    if (!offset) return at;
    at += offset;
  }
  throw new Error('Unresolvable local opening: ' + date + ' ' + hhmm);
}

export function recordMorningEdition(db, resort, edition, savedAt) {
  const time = +new Date(savedAt), revision = edition.publication?.revision;
  if (!revision || !edition.completeForecast || edition.isStaleFallback || edition.resortId !== resort.id ||
      !Number.isFinite(time) || !Number.isFinite(edition.fetchedAtMs) || edition.fetchedAtMs > time ||
      edition.forecastDate !== wallTime(resort.regionId, time).date) return;
  const snow = edition.openingSnowpack, input = edition.snotel;
  const observed = Date.parse(input?.observedAt);
  const expectedStation = scoringStation(resort);
  const matchesStation = Boolean(input?.triplet && (input.triplet === resort.snotelTriplet || (expectedStation?.depth && input.triplet === expectedStation.id)));
  const proven = snow && matchesStation &&
    observed % hourMs === 0 && observed <= edition.fetchedAtMs && Number.isFinite(input.snowDepthCm) &&
    input.snowDepthCm >= 0 && input.snowDepthCm < 1500 &&
    (snow.source?.kind === 'station' || (!snow.source && edition.sourceLabel === 'Open-Meteo + SNOTEL ' + input.triplet.split(':')[0]));
  const weatherOnly = !input && (snow?.source?.kind === 'weather' || (snow && !snow.source && edition.depthTrendAvailable));
  const basis = proven ? 'station' : snow?.source?.kind === 'fallback' ? 'incomplete-weather' : weatherOnly ? 'weather' : 'unknown';
  db.prepare(`INSERT INTO morning_depth_editions VALUES (?,?,?,?,?,?,?) ON CONFLICT(resort,date) DO UPDATE SET
    savedAt=excluded.savedAt,revision=excluded.revision,basis=excluded.basis,station=excluded.station,observed=excluded.observed
    WHERE excluded.savedAt < morning_depth_editions.savedAt`)
    .run(resort.id, edition.forecastDate, time, revision, basis, proven ? input.triplet : null, proven ? observed : null);
  // Edition completion proves receipt by this time. A later archive restore must
  // never use the restore time as evidence that a reading was present at opening.
  if (proven) firstDepthReceipt(db).run(resort.id, input.triplet, observed, edition.fetchedAtMs, input.snowDepthCm);
}

export function morningDepthCoverage(db, resort, date, opening, now) {
  const configured = validationStation(resort);
  const station = scoringStation(resort);
  const deadline = resortInstant(resort.regionId, date, opening.cutoffLocal);
  const at = Math.min(+now, deadline);
  const monitored = Date.parse(db.prepare('SELECT started FROM morning_depth_monitor WHERE id=1').get().started) < deadline;
  const edition = db.prepare('SELECT * FROM morning_depth_editions WHERE resort=? AND date=? AND savedAt<=?').get(resort.id, date, +now);
  const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  const result = { station: configured?.id ?? null, cutoffAt: iso(deadline), cutoffSource: opening.cutoffSource,
    status: null, observedAt: null, receivedBy: null, ageMinutes: null,
    firstEdition: edition ? { revision: edition.revision, savedAt: iso(edition.savedAt), beforeOpening: edition.savedAt < deadline,
      basis: edition.basis, station: edition.station, observedAt: iso(edition.observed),
      ageMinutes: edition.observed == null ? null : Math.round((edition.savedAt - edition.observed) / 60000) } : null };
  if (edition?.basis === 'weather') {
    result.firstEdition.reason = !station?.depth ? 'no-eligible-depth-station' : 'no-accepted-station-reading-in-edition';
  }
  if (!station?.depth) {
    result.status = configured?.depth ? 'station-outside-elevation-range' : 'no-configured-depth-station';
    return result;
  }
  // The engine takes its opening input no later than 08:00. Operators can open
  // chairs later; a newer reading then cannot initialize the 08:00 snowpack.
  const cutoff = Math.min(at, resortInstant(resort.regionId, date, '08:00'));
  const rows = db.prepare(`SELECT observed,received FROM depth_inputs WHERE resort=? AND station=? AND
    observed BETWEEN ? AND ? AND received<=? ORDER BY observed DESC`).all(resort.id, station.id, cutoff - 48 * hourMs, cutoff, +now);
  const byOpening = rows.find(r => r.received < deadline && r.received <= at && r.observed <= r.received);
  const fresh = byOpening && cutoff - byOpening.observed <= 12 * hourMs;
  const late = rows.find(r => cutoff - r.observed <= 12 * hourMs && r.received >= deadline);
  const evidence = fresh ? byOpening : late ?? byOpening;
  if (evidence) Object.assign(result, { observedAt: iso(evidence.observed), receivedBy: iso(evidence.received),
    ageMinutes: Math.round((at - evidence.observed) / 60000) });
  result.status = fresh ? (+now < deadline ? 'available-so-far' : 'available-before-opening') :
    +now < deadline ? 'pending' : !monitored ? 'receipt-monitor-started-after-opening' :
    late ? 'received-after-opening' : byOpening ? 'reading-too-old' : 'no-recorded-eligible-reading';
  return result;
}

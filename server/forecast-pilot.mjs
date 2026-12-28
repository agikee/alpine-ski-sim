import { weatherJson } from './weather-provider.mjs';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { buildDayPlan, planTiming } from '../src/sim/dayPlan.ts';
import { buildOpenMeteoResortUrl, fetchLiveResortWeather, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { activeCalibration, simpleSurface } from '../src/sim/surfaceCalibration.ts';
import { PILOT_RESORT, FORECAST_ENGINE_VERSION, currentOperations, goodSnowHour } from '../src/sim/forecastTrust.ts';
import { SURFACE_CATEGORY, resortClock } from '../src/sim/trailReports.ts';
import { captureOperations } from './heavenly-operations.mjs';
import { queryFeedback, writeFeedbackBatches } from './feedback-store.mjs';

const resort = RESORT_LIST.find(item => item.id === PILOT_RESORT);

export function pilotWindow(now) {
  const { date, hour } = resortClock(resort.regionId, now);
  if (hour >= 6 && hour < 8) return { date, edition: 'morning' };
  if (hour >= 18 && hour < 22) {
    const tomorrow = new Date(date + 'T12:00:00Z');
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    return { date: tomorrow.toISOString().slice(0, 10), edition: 'evening' };
  }
  return null;
}

export async function savePilotForecast(db, sector, feed, now = new Date()) {
  const window = pilotWindow(now);
  const local = resortClock(resort.regionId, now);
  const age = now.getTime() - feed.fetchedAtMs;
  if (!window || feed.elevationWeather || !feed.completeForecast || feed.resortId !== resort.id || feed.isStaleFallback ||
      feed.forecastDate !== window.date || !Number.isFinite(age) || age < 0 || age > 20 * 60_000 ||
      feed.localTimeIso.slice(0, 10) !== local.date || Math.abs(local.hour - feed.localHour) > 1) return 0;
  const snap = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 }).snapshot;
  const [row] = await queryFeedback(db, 'SELECT date, hour, observedAt AS "observedAt", trails FROM pilot_operations WHERE observedAt <= ? ORDER BY observedAt DESC LIMIT 1',
    now.toISOString());
  const operations = currentOperations(snap.operations ?? (row && { ...row, ...JSON.parse(row.trails) }), snap, now.getTime());
  const legs = buildDayPlan(snap, sector, 'frontside_carver', 'intermediate', 8, operations, planTiming(sector));
  const storm = snap.hourly.some(p => p.snowfallCmHr >= 0.5 || (p.rainMmHr ?? 0) >= 0.2 || (p.windGustKmh ?? 0) >= 65);
  const temps = snap.hourly.map(p => p.baseTempC);
  const freezeThaw = Math.min(...temps) < 0 && Math.max(...temps) >= 0;
  const rows = [];
  const issuedAt = now.toISOString();
  for (const point of snap.hourly.filter(p => p.hour < 16)) {
    const leg = legs.find(l => l.start <= point.hour && point.hour < l.end);
    for (const trail of sector.trailSummaries) {
      const snow = point.trailSnow[trail.trailIdx];
      const baseline = simpleSurface(snow.inputs.temp, snow.groomed, point.hour, snap.overrides.overnightFreshCm);
      const recommended = leg?.trail?.id === trail.id;
      const prediction = {
        surface: SURFACE_CATEGORY[snow.surface], baseline, recommended,
        good: recommended && goodSnowHour(snow),
        baselineGood: recommended && ['soft', 'fresh', 'groomed'].includes(baseline),
        storm, freezeThaw, model: FORECAST_ENGINE_VERSION, calibration: activeCalibration.version,
        publicationRevision: snap.publicationRevision, weatherTime: feed.localTimeIso, operationsAsOf: operations?.observedAt, inputs: snow.inputs,
      };
      rows.push([window.date, window.edition, trail.id, point.hour, issuedAt, JSON.stringify(prediction)]);
    }
  }
  const [saved] = await writeFeedbackBatches(db, [
    { table: 'pilot_forecasts', rows, conflict: 'ON CONFLICT (date, edition, trail, hour) DO NOTHING' },
  ]);
  return saved;
}

export async function capturePilot(db, now = new Date(), published, requestWeather = weatherJson) {
  const window = pilotWindow(now);
  const { hour } = resortClock(resort.regionId, now);
  const sector = await loadResortSectorTerrain(resort.id);
  let statusFailure;
  if (hour >= 6 && hour < 16) {
    try { await captureOperations(db, sector, now, published?.[resort.id]?.operations); }
    catch (error) { statusFailure = error; }
  }
  const saved = window ? await captureEdition(db, sector, window, now, published, requestWeather) : 0;
  if (statusFailure) throw new Error('Pilot operations capture unavailable', { cause: statusFailure });
  return saved;
}

async function captureEdition(db, sector, window, now, published, requestWeather) {
  if ((await queryFeedback(db, 'SELECT 1 FROM pilot_forecasts WHERE date=? AND edition=? LIMIT 1', window.date, window.edition)).length) return 0;
  const publishedFeed = published?.[resort.id];
  if (publishedFeed?.forecastDate === window.date) return savePilotForecast(db, sector, publishedFeed, now);
  let feed;
  if (window.edition === 'evening') {
    feed = parseOpenMeteoResortPayload(resort, await requestWeather(buildOpenMeteoResortUrl(resort)), null, window.date);
  } else {
    feed = published ? published[resort.id] : await fetchLiveResortWeather(resort, true);
    if (!feed) return 0;
  }
  return savePilotForecast(db, sector, feed, new Date());
}

function counts() {
  return { issued: 0, surfaceMatches: 0, baselineMatches: 0, reported: 0, disputed: 0,
    model: recommendationCounts(), baseline: recommendationCounts() };
}
function recommendationCounts() {
  return { good: 0, surfaceChecked: 0, firmOrWet: 0, operationsChecked: 0, closed: 0, assessed: 0, misses: 0, missRate: null };
}
function scorePick(item, label, access) {
  item.good++;
  const adverse = label === 'icy' || label === 'firm' || label === 'wet';
  if (label) { item.surfaceChecked++; if (adverse) item.firmOrWet++; }
  if (access !== 'unknown') { item.operationsChecked++; if (access === 'closed') item.closed++; }
  if (access === 'closed' || (access === 'open' && label)) {
    item.assessed++;
    if (access === 'closed' || adverse) item.misses++;
    item.missRate = item.misses / item.assessed;
  }
}

export async function pilotReport(db) {
  const editions = Object.fromEntries(['evening', 'morning'].map(key => [key,
    Object.fromEntries(['all', 'storm', 'freezeThaw', 'other'].map(group => [group, counts()]))]));
  const votes = new Map();
  const reports = await queryFeedback(db, `SELECT date,trail,hour,surface,CAST(count(*) AS INTEGER) AS n
    FROM reports WHERE resort=? GROUP BY date,trail,hour,surface ORDER BY n DESC`, PILOT_RESORT);
  for (const r of reports) {
    const key = [r.date, r.trail, r.hour].join('|');
    const tally = votes.get(key) ?? { total: 0, top: r };
    tally.total += r.n;
    votes.set(key, tally);
  }
  const access = new Map();
  let latest;
  const operations = await queryFeedback(db, 'SELECT date, hour, observedAt AS "observedAt", trails FROM pilot_operations ORDER BY observedAt');
  for (const row of operations) {
    latest = { date: row.date, hour: row.hour, observedAt: row.observedAt, ...JSON.parse(row.trails) };
    for (const [trail, status] of Object.entries(latest.trails)) {
      if (status === 'unknown') continue;
      const key = [row.date, trail, row.hour].join('|');
      // Mixed open/closed observations in an hour cannot verify the entire window.
      access.set(key, access.has(key) && access.get(key) !== status ? 'unknown' : status);
    }
  }
  const snapshots = {};
  const byDate = { evening: {}, morning: {} };
  const forecastSql = `SELECT date, edition, hour, trail, issuedAt AS "issuedAt", prediction
    FROM pilot_forecasts ORDER BY date, edition, hour, trail`;
  const forecasts = db.prepare ? db.prepare(forecastSql).iterate() : await queryFeedback(db, forecastSql);
  for (const row of forecasts) {
    const p = JSON.parse(row.prediction), key = [row.date, row.trail, row.hour].join('|');
    if (snapshots[row.edition]?.date !== row.date) {
      snapshots[row.edition] = { date: row.date, issuedAt: row.issuedAt, hours: [] };
    }
    if (p.recommended) snapshots[row.edition].hours.push({ hour: row.hour, trail: row.trail, surface: p.surface, good: p.good });
    const tally = votes.get(key);
    const label = tally && tally.top.n * 2 > tally.total ? tally.top.surface : null;
    const groups = ['all'];
    if (p.storm) groups.push('storm');
    if (p.freezeThaw) groups.push('freezeThaw');
    if (groups.length === 1) groups.push('other');
    const day = byDate[row.edition][row.date] ??= counts();
    for (const bucket of [day, ...groups.map(group => editions[row.edition][group])]) {
      bucket.issued++;
      if (label) {
        bucket.reported++;
        if (p.surface === label) bucket.surfaceMatches++;
        if (p.baseline === label) bucket.baselineMatches++;
      } else if (tally) bucket.disputed++;
      if (p.good) scorePick(bucket.model, label, access.get(key) ?? 'unknown');
      if (p.baselineGood) scorePick(bucket.baseline, label, access.get(key) ?? 'unknown');
    }
  }
  return { resortId: PILOT_RESORT, experimental: true, editions, byDate, snapshots, operations: latest ?? null };
}

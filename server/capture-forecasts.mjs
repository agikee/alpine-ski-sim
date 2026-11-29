import { FORECAST_ENGINE_VERSION } from '../src/sim/forecastTrust.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { fetchLiveResortsBatch } from '../src/sim/liveResortFeed.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { activeCalibration, simpleSurface } from '../src/sim/surfaceCalibration.ts';
import { stationForecastRows, scoringStation } from './engine-validation.mjs';
import { queryFeedback, writeFeedbackBatches } from './feedback-store.mjs';
import { PILOT_RESORT } from '../src/sim/forecastTrust.ts';

export function forecastCaptureBatches(resort, sector, feed, now = new Date()) {
  const local = resortClock(resort.regionId, now);
  if (feed?.resortId !== resort.id || feed.elevationWeather || !feed.completeForecast || feed.isStaleFallback || feed.localTimeIso.slice(0, 10) !== local.date ||
      feed.forecastDate !== local.date || !Number.isFinite(feed.localHour) || Math.floor(feed.localHour) > local.hour ||
      local.hour - Math.floor(feed.localHour) > 1 ||
      !Number.isFinite(feed.fetchedAtMs) || feed.fetchedAtMs > now.getTime() || now.getTime() - feed.fetchedAtMs > 3600000) return [];
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 });
  const snapshot = engine.snapshot;
  const version = `${FORECAST_ENGINE_VERSION}/${activeCalibration.version}`;
  const issuedAt = now.toISOString();
  const rows = [];
  for (const { hour, trailSnow } of snapshot.hourly) {
    // If the morning capture was missed, only future windows are eligible.
    if (hour <= local.hour || hour >= 16) continue;
    for (const trail of sector.trailSummaries) {
      const snow = trailSnow?.[trail.trailIdx];
      if (!snow?.inputs || !Object.values(snow.inputs).every(Number.isFinite)) continue;
      const forecast = {
        publicationRevision: snapshot.publicationRevision, inputs: snow.inputs, surface: snow.surface, modelVersion: version,
        baseline: simpleSurface(snow.inputs.temp, snow.groomed, hour, snapshot.overrides.overnightFreshCm),
      };
      rows.push([resort.id, trail.id, local.date, hour, issuedAt, JSON.stringify(forecast)]);
    }
  }
  return [
    { table: 'forecasts', rows, conflict: 'ON CONFLICT (resort, trail, date, hour) DO NOTHING' },
    { table: 'station_forecasts', rows: stationForecastRows(resort, engine, feed, local, issuedAt, version),
      conflict: 'ON CONFLICT (resort, station, date, hour, metric) DO NOTHING' },
  ];
}

export async function saveForecast(db, resort, sector, feed, now = new Date()) {
  const batches = forecastCaptureBatches(resort, sector, feed, now);
  if (!batches.length) return 0;
  const [saved] = await writeFeedbackBatches(db, batches);
  return saved;
}

export async function captureForecasts(db, published, clock = () => new Date()) {
  const pending = new Map();
  for (const resort of RESORT_LIST) {
    if (resort.id === PILOT_RESORT && db.heavenlyCaptureIsCloudManaged) continue;
    if (published && !published[resort.id]) continue;
    const { date, hour } = resortClock(resort.regionId, clock());
    if (hour < 6 || hour >= 16) continue;
    // Capture is transactional. A prior successful capture covered all later hours that day.
    const station = scoringStation(resort);
    const hasTrailForecasts = hour >= 15 ||
      (await queryFeedback(db, 'SELECT 1 FROM forecasts WHERE resort=? AND date=? LIMIT 1', resort.id, date)).length > 0;
    if (hasTrailForecasts && (!station ||
      (await queryFeedback(db, 'SELECT 1 FROM station_forecasts WHERE resort=? AND station=? AND date=? LIMIT 1',
        resort.id, station.id, date)).length)) continue;
    const group = pending.get(resort.regionId) ?? [];
    group.push(resort);
    pending.set(resort.regionId, group);
  }
  let total = 0;
  const failures = [];
  for (const [region, resorts] of pending) {
    try {
      const feeds = published ?? await fetchLiveResortsBatch(resorts, true);
      for (const resort of resorts) {
        if (!feeds[resort.id]) continue;
        try {
          const sector = await loadResortSectorTerrain(resort.id);
          total += await saveForecast(db, resort, sector, feeds[resort.id], clock());
        } catch (error) { failures.push(`${resort.id}: ${error.message}`); }
      }
    } catch (error) { failures.push(`${region}: ${error.message}`); }
  }
  if (failures.length) throw new Error(`Saved ${total} forecast windows. ${failures.join(', ')}`);
  return total;
}

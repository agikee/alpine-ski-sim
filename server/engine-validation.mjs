import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { depthAtElevationFraction } from '../src/sim/openingDepth.ts';
import { matchedReports } from './train-feedback.mjs';
import { validationStation } from './station-observations.mjs';
import { queryFeedback } from './feedback-store.mjs';

export function scoringStation(resort) {
  const station = validationStation(resort);
  if (!station) return undefined;
  const elevationFraction = (station.elevationM - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM);
  const depth = station.depth && elevationFraction >= 0 && elevationFraction <= 1;
  const temperature = station.temperature && elevationFraction >= -0.2 && elevationFraction <= 1.2;
  return depth || temperature ? { ...station, elevationFraction, depth, temperature } : undefined;
}

// Called inside the same transaction as trail forecasts. Store the first eligible
// forecast before each hour; later weather updates cannot rewrite the comparison.
export function stationForecastRows(resort, engine, feed, local, issuedAt, version) {
  return stationForecastSamples(resort, engine, feed, local).map(({ station, hour, metric, value, weatherValue }) =>
    [resort.id, station.id, local.date, hour, metric, issuedAt, version, feed.publication?.revision ?? null,
      station.elevationM, value, weatherValue]);
}

export function stationForecastSamples(resort, engine, feed, local, station = scoringStation(resort)) {
  if (!station) return [];
  const { elevationFraction } = station;
  const rows = [];
  const openingPoint = engine.snapshot.hourly.find(p => p.hour === 8);
  for (const slot of feed.hourlySlots) {
    if (slot.hour <= local.hour || slot.hour < 8 || slot.hour > 16) continue;
    const point = engine.snapshot.hourly.find(p => p.hour === slot.hour);
    // Older editions lack the two depth summaries. Reconstruct those hours with the original solver.
    const needsDepth = station.depth && feed.depthTrendAvailable;
    const snap = !point || (needsDepth && ![point.baseDepthCm, point.summitDepthCm].every(Number.isFinite))
      ? engine.solveAtHour(slot.hour) : undefined;
    const depth = snap ?? point;
    const weather = snap?.currentPoint ?? point;
    function record(metric, value, weatherValue) {
      if (Number.isFinite(value) && Number.isFinite(weatherValue)) rows.push({ station, hour: slot.hour, metric, value, weatherValue });
    }
    if (needsDepth) {
      const openRef = openingPoint && [openingPoint.baseDepthCm, openingPoint.summitDepthCm].every(Number.isFinite)
        ? openingPoint : depth;
      record('depthCm', depthAtElevationFraction(feed, openRef, depth, elevationFraction),
        slot.baseSnowDepthCm + elevationFraction * (slot.summitSnowDepthCm - slot.baseSnowDepthCm));
    }
    if (station.temperature) {
      record('tempC', engine.getTempAtElevation(weather.baseTempC, station.elevationM, weather.summitTempC),
        slot.baseTempC + elevationFraction * (slot.summitTempC - slot.baseTempC));
    }
  }
  return rows;
}

export async function engineValidationReport(db) {
  const stationScores = await queryFeedback(db, `SELECT f.resort, f.station, f.elevationM AS "elevationM", f.model, f.metric,
    CAST(count(*) AS INTEGER) issued, CAST(count(o.value) AS INTEGER) matched, CAST(count(DISTINCT o.date) AS INTEGER) AS "matchedDays",
    avg(abs(f.value-o.value)) mae, avg(f.value-o.value) bias, avg(abs(f.weatherValue-o.value)) AS "weatherMae"
    FROM station_forecasts f LEFT JOIN station_observations o ON
      o.resort=f.resort AND o.station=f.station AND o.date=f.date AND o.hour=f.hour AND o.metric=f.metric AND o.observedAt > f.issuedAt
    GROUP BY f.resort,f.station,f.elevationM,f.model,f.metric ORDER BY f.resort,f.model,f.metric,f.station,f.elevationM`);
  const observations = await queryFeedback(db, `SELECT resort, station, metric, CAST(count(*) AS INTEGER) samples, max(observedAt) latest
    FROM station_observations GROUP BY resort,station,metric ORDER BY metric,resort,station`);
  const { byResort: surfaces } = await matchedReports(db);
  return RESORT_LIST.map(resort => ({
    resort: resort.id, station: validationStation(resort) ?? null,
    observations: observations.filter(row => row.resort === resort.id),
    stationScores: stationScores.filter(row => row.resort === resort.id),
    trailSurfaces: surfaces[resort.id] ?? { received: 0, matchedHours: 0, disputedHours: 0, asIssuedByVersion: {} },
  }));
}

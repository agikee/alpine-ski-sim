import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };
import { matchAtlasOperations, networkDirectory } from '../src/sim/resorts/resortNetwork.ts';
import { currentOperations, forecastSource, OPERATIONS_MAX_AGE_MS, PILOT_RESORT } from '../src/sim/forecastTrust.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { scoringStation } from './engine-validation.mjs';
import { validationStation } from './station-observations.mjs';
import { queryFeedback } from './feedback-store.mjs';
import { trailAccuracyReport } from './trail-accuracy.mjs';
import { forecastDirectory } from './published-files.mjs';
import { readBetaForecast } from './heavenly-beta.mjs';
import { crowdCoverage } from './crowd-validation.mjs';

async function readPublication(root, resortId) {
  try { return JSON.parse(await readFile(join(root, resortId, 'latest.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

export function publishedAccuracyCoverage(resort, network, feed, now) {
  const entries = networkDirectory(network);
  const mapped = entries.filter(entry => entry.features.length > 0 && entry.aliases.size > 0);
  const matchingFeed = feed?.resortId === resort.id ? feed : undefined;
  const weatherObservation = matchingFeed?.localTimeIso && {
    ...matchingFeed, cached: matchingFeed.isStaleFallback, complete: matchingFeed.completeForecast,
  };
  const snapshot = { resort, dataSource: 'live_api', weatherObservation };
  const operation = matchingFeed?.operations;
  const current = currentOperations(operation, snapshot, +now);
  const matches = matchAtlasOperations(entries, current?.atlas);
  const operationAge = operation && +now - Date.parse(operation.observedAt);
  const coverage = kind => {
    const rows = mapped.filter(entry => entry.kind === kind);
    return { mapped: rows.length, withStatus: rows.filter(entry => matches.has(entry)).length };
  };
  return {
    forecast: { state: !matchingFeed ? 'missing' : forecastSource(snapshot, now),
      date: matchingFeed?.forecastDate ?? null, revision: matchingFeed?.publication?.revision ?? null,
      model: matchingFeed?.publication?.model ?? null,
      fetchedAt: matchingFeed ? new Date(matchingFeed.fetchedAtMs).toJSON() : null },
    operations: { configuredProvider: imported[resort.id]?.operations?.provider ?? null,
      state: current ? 'current' : operationAge > OPERATIONS_MAX_AGE_MS ? 'stale' : 'unverified',
      observedAt: operation?.observedAt ?? null, primaryLift: current?.lift ?? 'unknown',
      atlasAvailable: Boolean(current?.atlas), lifts: coverage('lift'), trails: coverage('run') },
  };
}

export async function accuracyCoverageReport(db, { root = forecastDirectory(), now = new Date(), visits = [], cloudHeavenly = false } = {}) {
  const cloud = cloudHeavenly && await readBetaForecast(db);
  const scores = await trailAccuracyReport(db);
  const stationRows = await queryFeedback(db, `SELECT resort, station, metric, CAST(count(*) AS INTEGER) AS samples,
    CAST(count(DISTINCT date) AS INTEGER) AS days, max(observedAt) AS latest
    FROM station_observations GROUP BY resort, station, metric ORDER BY resort, station, metric`);
  const resorts = await Promise.all(RESORT_LIST.map(async resort => {
    const mapPath = new URL(`../public/resort-networks/${resort.id}.json`, import.meta.url);
    const useCloud = resort.id === PILOT_RESORT && cloudHeavenly;
    const source = useCloud ? 'Heavenly beta archive' : 'local forecast archive';
    const [network, feed] = await Promise.all([readFile(mapPath, 'utf8').then(JSON.parse),
      useCloud ? (cloud ? JSON.parse(cloud) : undefined) : readPublication(root, resort.id)]);
    const { forecast, operations } = publishedAccuracyCoverage(resort, network, feed, now);
    const trail = scores.byResort[resort.id];
    const scoring = scoringStation(resort);
    return { resort: resort.id, region: resort.regionId, forecast: { source, ...forecast }, operations,
      station: { configured: validationStation(resort) ?? null, eligibleMetrics: [scoring?.depth && 'depthCm', scoring?.temperature && 'tempC'].filter(Boolean),
        observations: stationRows.filter(row => row.resort === resort.id) },
      trail: { archivedHours: trail.archivedTrailHours, archivedDates: trail.archivedDates, latestDate: trail.latestArchivedDate,
        received: trail.received, matchedHours: trail.model.scored, matchedDates: trail.dates },
      crowd: crowdCoverage(visits, resort.id, resortClock(resort.regionId, now).date) };
  }));
  return { asOf: now.toISOString(), resorts };
}

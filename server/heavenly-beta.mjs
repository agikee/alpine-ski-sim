import { createHash, timingSafeEqual } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { buildOpenMeteoResortUrl, fetchStationForWeather, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { PILOT_RESORT } from '../src/sim/forecastTrust.ts';
import { resortClock, SURFACES } from '../src/sim/trailReports.ts';
import { forecastCaptureBatches } from './capture-forecasts.mjs';
import { readActiveCloudCalibration } from './cloud-calibration.mjs';
import { readActiveStationBiasCalibration } from './station-bias-calibration.mjs';
import { receiveReport } from './feedback-api.mjs';
import { insertFeedbackBatches, queryFeedback } from './feedback-store.mjs';
import { buildResortPublication } from './publish-forecasts.mjs';
import { fetchResortOperations } from './resort-operations.mjs';
import { issuedBefore } from './train-feedback.mjs';
import { weatherJson } from './weather-provider.mjs';
import { applyRuntimeCalibration } from '../src/sim/surfaceCalibration.ts';
import { applyRuntimeStationBiases } from '../src/sim/stationBiasCalibration.ts';

const resort = getResortProfile(PILOT_RESORT);
export const betaSchema = `
  CREATE TABLE IF NOT EXISTS heavenly_beta_editions (
    revision text PRIMARY KEY CHECK (revision ~ '^[0-9a-f]{24}$'),
    fetched_at bigint NOT NULL UNIQUE,
    payload bytea NOT NULL CHECK (octet_length(payload) <= 131072)
  );
`;

export async function readBetaForecastRecord(db, edition = 'latest') {
  const [row] = edition === 'latest'
    ? await queryFeedback(db, 'SELECT revision, payload FROM heavenly_beta_editions ORDER BY fetched_at DESC LIMIT 1')
    : await queryFeedback(db, 'SELECT revision, payload FROM heavenly_beta_editions WHERE revision=?', edition);
  return row && { revision: row.revision, bytes: gunzipSync(row.payload) };
}

export async function readBetaForecast(db, edition = 'latest') {
  const record = await readBetaForecastRecord(db, edition);
  return record?.bytes;
}

export async function heavenlyWeather() {
  const pair = await weatherJson(buildOpenMeteoResortUrl(resort));
  if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Incomplete Heavenly weather locations');
  const [station, operations] = await Promise.all([
    fetchStationForWeather(resort, pair[0]),
    fetchResortOperations(resort).catch(() => null),
  ]);
  const feed = parseOpenMeteoResortPayload(resort, pair, station);
  if (operations?.date === feed.forecastDate) feed.operations = operations;
  return feed;
}

export async function refreshHeavenlyBeta(db, loadWeather = heavenlyWeather, clock = () => new Date()) {
  const feed = await loadWeather();
  const now = clock();
  const local = resortClock(resort.regionId, now);
  const providerHour = Number(feed.localTimeIso?.slice(11, 13));
  if (feed.forecastDate !== local.date || feed.localTimeIso?.slice(0, 10) !== local.date ||
      !Number.isFinite(providerHour) || providerHour > local.hour || local.hour - providerHour > 1 ||
      !Number.isSafeInteger(feed.fetchedAtMs) || feed.fetchedAtMs > +now || +now - feed.fetchedAtMs >= 20 * 60_000) {
    throw new Error('Heavenly weather feed is stale');
  }
  const sector = await loadResortSectorTerrain(resort.id);
  const [activeCal, stationBias] = await Promise.all([
    readActiveCloudCalibration(db),
    readActiveStationBiasCalibration(db),
  ]);
  applyRuntimeCalibration(activeCal);
  if (stationBias) applyRuntimeStationBiases(stationBias);
  return db.transaction(async connection => {
    const previous = await readBetaForecast(connection);
    const prior = previous && JSON.parse(previous);
    const output = await buildResortPublication(resort, feed, prior, sector);
    if (prior && output.fetchedAtMs <= prior.fetchedAtMs) return { newEdition: false };
    // A published ski-hour and its first eligible validation inputs commit together.
    const batches = local.hour >= 6 && local.hour < 16 ? forecastCaptureBatches(resort, sector, output, now) : [];
    const [trailHours = 0] = await insertFeedbackBatches(connection, batches);
    const { revision } = output.publication;
    await queryFeedback(connection, 'INSERT INTO heavenly_beta_editions (revision, fetched_at, payload) VALUES (?, ?, ?)',
      revision, output.fetchedAtMs, gzipSync(JSON.stringify(output)));
    return { newEdition: true, revision, trailHours, sourceTime: feed.localTimeIso, hasOperations: Boolean(feed.operations) };
  }, { lock: 'alpine-heavenly-beta' });
}

export const hashInvite = value => createHash('sha256').update(value).digest('hex');

export async function receiveBetaReport(db, payload, code, codeHashes, now = new Date()) {
  const hash = typeof code === 'string' && /^[A-Za-z0-9_-]{16}$/.test(code) ? hashInvite(code) : '';
  if (!hash || !codeHashes.some(candidate => /^[a-f0-9]{64}$/.test(candidate) &&
      timingSafeEqual(Buffer.from(candidate), Buffer.from(hash)))) {
    return { status: 403, error: 'Enter a valid Heavenly beta invite code.' };
  }
  const { resortId, trail, date, hour, surface } = payload ?? {};
  const local = resortClock(resort.regionId, now);
  if (resortId !== PILOT_RESORT || typeof trail !== 'string' || !/^[\w-]{1,80}$/.test(trail) ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > local.date ||
      !Number.isInteger(hour) || hour < 8 || hour >= 16 || (date === local.date && hour > local.hour) ||
      typeof surface !== 'string' || !Object.hasOwn(SURFACES, surface)) {
    return { status: 400, error: 'Choose a Heavenly trail, past ski hour and surface.' };
  }
  const [record] = await queryFeedback(db, `SELECT capturedAt AS "capturedAt", inputs
    FROM forecasts WHERE resort=? AND trail=? AND date=? AND hour=?`, resortId, trail, date, hour);
  const revision = record && JSON.parse(record.inputs).publicationRevision;
  const [published] = revision && /^[a-f0-9]{24}$/.test(revision)
    ? await queryFeedback(db, 'SELECT 1 FROM heavenly_beta_editions WHERE revision=?', revision) : [];
  if (!published || !issuedBefore({ resort: resortId, date, hour, capturedAt: record.capturedAt })) {
    return { status: 422, error: 'There’s no beta forecast saved before this trail and hour. Choose a covered ski hour.' };
  }
  // One vote per invitation and trail-hour, even across a retry on another device.
  const value = hashInvite(JSON.stringify([hash, resortId, trail, date, hour])).slice(0, 32);
  const id = value.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  const result = await receiveReport(db, { id, resortId, trail, date, hour, surface }, now);
  if (result.status === 409) return { status: 409, error: 'This invite already submitted a different report for that trail and hour.' };
  return result;
}

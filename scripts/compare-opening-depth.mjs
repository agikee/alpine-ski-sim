import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { correctedDepth, projectedOpeningDepth } from '../src/sim/openingDepth.ts';
import { replayWeather } from './condition-replay.mjs';
import { depthScores } from '../server/station-depth-shadow.mjs';
import { scoringStation } from '../server/engine-validation.mjs';
import { parseStationData, regionalSnowStationUrl } from '../server/station-observations.mjs';
import { shiftDate } from '../server/opening-journal.mjs';
import { resortClock } from '../src/sim/trailReports.ts';
import { compareJuneSources } from './june-depth-comparison.mjs';
import { openConfiguredFeedbackStore, queryFeedback } from '../server/feedback-store.mjs';

const { values } = parseArgs({ options: { dataset: { type: 'string' }, cache: { type: 'string' }, 'weather-only': { type: 'boolean' },
  from: { type: 'string' }, through: { type: 'string' }, 'reconstruct-inputs': { type: 'boolean' }, 'june-sources': { type: 'boolean' } } });
if ((values['reconstruct-inputs'] || values['june-sources']) && (!values.from || !values.through ||
    !(Date.parse(values.through) - Date.parse(values.from) >= 0 && Date.parse(values.through) - Date.parse(values.from) <= 7 * 86400000)))
  throw new Error('Choose a dated window of up to one week to reconstruct regional station inputs');

function openingComparison(feed, resort, issuedAt) {
  const station = scoringStation(resort);
  if (!station?.depth || feed.resortId !== resort.id) return {};
  const fraction = station.elevationFraction;
  const reading = feed.openingSnowpack && feed.snotel;
  const use = reading?.triplet === station.id && Date.parse(reading.observedAt) <= issuedAt;
  return { anchorAt: use ? reading.observedAt : null,
    opening: projectedOpeningDepth(feed, fraction, use ? { fraction, depthCm: reading.snowDepthCm } : undefined) };
}

async function historical(path) {
  const dataset = JSON.parse(gunzipSync(await readFile(path)));
  const resort = RESORT_LIST.find(resort => resort.id === dataset.resortId);
  if (scoringStation(resort)?.id !== dataset.station.id) throw new Error('Station mismatch');
  const sector = await loadResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
  const seasons = new Map();
  for (const day of dataset.days) {
    const feed = replayWeather(resort, dataset.station, day, !values['weather-only']);
    const opening = day.observations.find(o => o.local === day.date + 'T08:00');
    if (!opening || !feed.depthTrendAvailable) continue;
    const fraction = scoringStation(resort).elevationFraction;
    const first = engine.setLiveFeed(feed, 8);
    const modelAtOpening = first.baseDepthCm + fraction * (first.summitDepthCm - first.baseDepthCm);
    const reference = openingComparison(feed, resort, Date.parse(opening.utc));
    const key = day.season + ' ' + day.split;
    const rows = seasons.get(key) ?? [];
    for (const obs of day.observations) {
      const hour = Number(obs.local.slice(11, 13));
      if (hour <= 8 || hour > 16 || !Number.isFinite(obs.depthCm)) continue;
      const snap = engine.solveAtHour(hour);
      const current = snap.baseDepthCm + fraction * (snap.summitDepthCm - snap.baseDepthCm);
      const slot = feed.hourlySlots.find(slot => slot.hour === hour);
      rows.push({ date: day.date, observed: obs.depthCm, current, anchorAt: reference.anchorAt,
        weather: slot.baseSnowDepthCm + fraction * (slot.summitSnowDepthCm - slot.baseSnowDepthCm),
        candidate: correctedDepth(reference.opening, modelAtOpening, current) });
    }
    seasons.set(key, rows);
  }
  return { resort: resort.id, weatherOnly: !!values['weather-only'], seasons: Object.fromEntries(
    [...seasons].map(([season, rows]) => [season, depthScores(rows)])) };
}

async function edition(resort, revision) {
  if (!/^[a-f0-9]{24}$/.test(revision)) return;
  const file = values.cache && join(values.cache, revision + '.json');
  if (file) {
    try { const feed = JSON.parse(await readFile(file)); if (feed.publication?.revision === revision && feed.resortId === resort) return feed; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const hosts = ['http://localhost:5189'];
  if (resort === 'heavenly-tahoe') hosts.push('https://snow-on-the-slopes.vercel.app');
  for (const origin of hosts) {
    const response = await fetch(origin + '/forecasts/' + resort + '/' + revision + '.json', { signal: AbortSignal.timeout(20000) });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error('Archive returned HTTP ' + response.status);
    if (!response.headers.get('content-type')?.includes('json')) continue;
    const feed = await response.json();
    if (feed.publication?.revision !== revision || feed.resortId !== resort) continue;
    if (file) await writeFile(file, JSON.stringify(feed), { mode: 0o600 });
    return feed;
  }
}

async function issued() {
  const db = await openConfiguredFeedbackStore(process.env, { readOnly: true });
  let rows;
  try {
    rows = await queryFeedback(db, `SELECT f.resort,f.station,f.date,f.hour,f.revision,f.issuedAt AS "issuedAt",
      f.value AS current,f.weatherValue AS weather,o.value AS observed FROM station_forecasts f JOIN station_observations o
      ON f.resort=o.resort AND f.station=o.station AND f.date=o.date AND f.hour=o.hour AND f.metric=o.metric AND o.observedAt>f.issuedAt
      WHERE f.metric='depthCm' AND f.date BETWEEN ? AND ? ORDER BY f.resort,f.date,f.hour`, values.from ?? '0001-01-01', values.through ?? '9999-12-31');
  } finally { await db.close(); }
  if (values.cache) await mkdir(values.cache, { recursive: true, mode: 0o700 });
  if (values['june-sources']) return compareJuneSources(rows.filter(row => row.resort === 'june-ca'), values.from, values.through, edition);
  const regionalInputs = new Map();
  if (values['reconstruct-inputs']) for (const resort of RESORT_LIST) {
    const station = scoringStation(resort);
    if (!station?.depth || station.provider === 'SNOTEL') continue;
    const url = regionalSnowStationUrl(station, shiftDate(values.from, -1), values.through);
    if (!url) continue;
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Station archive HTTP ' + response.status);
    const raw = station.provider === 'BC Snow Survey' ? await response.text() : await response.json();
    regionalInputs.set(resort.id, parseStationData(station, raw).filter(s => s.metric === 'depthCm').sort((a, b) => b.at - a.at));
  }
  let lastRevision, replay;
  for (const row of rows) {
    const resort = RESORT_LIST.find(r => r.id === row.resort);
    if (lastRevision !== row.revision) {
      const feed = await edition(row.resort, row.revision);
      let reference;
      if (feed?.forecastDate === row.date && scoringStation(resort)?.id === row.station) {
        const fraction = scoringStation(resort).elevationFraction;
        const sector = await loadResortSectorTerrain(resort.id);
        const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
        const snap = engine.setLiveFeed(feed, 8);
        reference = { ...openingComparison(feed, resort, Date.parse(row.issuedAt)), fraction, feed, engine,
          modelAtOpening: snap.baseDepthCm + fraction * (snap.summitDepthCm - snap.baseDepthCm) };
        if (regionalInputs.has(resort.id)) {
          // These sources preserve observation times, but their original delivery times are unknown.
          // Bound the reconstruction by both the opening hour and the weather edition's clock.
          const issue = Date.parse(row.issuedAt);
          const date = feed.forecastDate;
          const reading = regionalInputs.get(resort.id).find(sample => {
            const when = resortClock(resort.regionId, new Date(sample.at));
            const stamp = when.date + 'T' + String(when.hour).padStart(2, '0') + ':00';
            const cutoff = [date + 'T08:00', feed.localTimeIso.slice(0, 16)].sort()[0];
            const age = Date.parse(cutoff + 'Z') - Date.parse(stamp + 'Z');
            return sample.at <= Math.min(issue, feed.fetchedAtMs) && age >= 0 && age <= 12 * 3600000;
          });
          if (reading) {
            reference.anchorAt = new Date(reading.at).toISOString();
            reference.opening = projectedOpeningDepth(feed, fraction, { fraction, depthCm: reading.value });
          }
        }
      }
      lastRevision = row.revision;
      replay = reference;
    }
    if (!replay) continue;
    const snap = replay.engine.solveAtHour(row.hour);
    const slot = replay.feed.hourlySlots.find(slot => slot.hour === row.hour);
    if (Math.abs(slot.baseSnowDepthCm + replay.fraction * (slot.summitSnowDepthCm - slot.baseSnowDepthCm) - row.weather) > 0.001 ||
        Math.abs(snap.baseDepthCm + replay.fraction * (snap.summitDepthCm - snap.baseDepthCm) - row.current) > 0.001)
      throw new Error('Archived model or weather value mismatch for ' + row.resort + ' ' + row.date);
    Object.assign(row, { candidate: correctedDepth(replay.opening, replay.modelAtOpening, row.current), anchorAt: replay.anchorAt });
  }
  return RESORT_LIST.map(({ id }) => {
    const group = rows.filter(row => row.resort === id);
    return { resort: id, archivedMatches: group.length, ...depthScores(group) };
  });
}

console.log(JSON.stringify(values.dataset ? await historical(values.dataset) : await issued(), null, 2));

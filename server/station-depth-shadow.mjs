import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { correctedDepth, depthAtElevationFraction, projectedOpeningDepth } from '../src/sim/openingDepth.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { resortClock } from '../src/sim/trailReports.ts';
import { queryFeedback } from './feedback-store.mjs';
import { scoringStation, stationForecastSamples } from './engine-validation.mjs';
import { parseStationData, regionalSnowStationUrl } from './station-observations.mjs';
import { saveOpeningDepthInputs, shiftDate } from './opening-journal.mjs';

import { japanDepthVersion, japanDepthSites, matchJapanDepth } from './japan-depth-trial.mjs';
import { resortInstant } from './morning-depth.mjs';
import { daytimeDepthInputs, daytimeStationDepth, depthWeatherRegimes } from '../src/sim/daytimeDepth.ts';
import daytimeModel from './daytime-depth-model.json' with { type: 'json' };

export const daytimeDepthVersion = daytimeModel.version;

export { saveOpeningDepthInputs } from './opening-journal.mjs';

const version = 'opening-depth-elevation-v1';
export const juneStationTrial = { version: 'june-virginia-lakes-depth-v1', resort: 'june-ca', id: '846:CA:SNTL',
  provider: 'SNOTEL', name: 'Virginia Lakes Ridge', elevationM: 9400 * 0.3048, depth: true };
const hourMs = 3_600_000;

export async function collectJuneTrialInput(journal, now = new Date(), request = fetch, morningOnly = true) {
  const resort = RESORT_LIST.find(r => r.id === juneStationTrial.resort);
  const {date,hour} = resortClock(resort.regionId, now);
  if (morningOnly && (hour < 5 || hour > 8)) return;
  const url = regionalSnowStationUrl(juneStationTrial, shiftDate(date,-1), shiftDate(date,1));
  const response = await request(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Virginia Lakes Ridge HTTP ' + response.status);
  const samples = parseStationData(juneStationTrial, await response.json());
  saveOpeningDepthInputs(journal, resort, juneStationTrial, samples, new Date());
}

export async function captureDepthShadow(journal, resort, feed, sourceMs, cutoffMs, clock = () => new Date()) {
  const start = clock();
  const local = resortClock(resort.regionId, start);
  const trialSite = japanDepthSites[resort.id];
  const primaryVersion = trialSite ? japanDepthVersion : version;
  const station = trialSite ? { ...trialSite, elevationFraction:
    (trialSite.elevationM - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM) } : scoringStation(resort);
  if (!station?.depth || !feed.completeForecast || !feed.depthTrendAvailable || feed.isStaleFallback ||
      feed.resortId !== resort.id || feed.forecastDate !== local.date || local.hour < 6 || local.hour >= 16 ||
      !feed.publication?.revision || ![sourceMs, feed.fetchedAtMs].every(ms => Number.isFinite(ms) && ms <= +start && +start - ms <= hourMs) ||
      !Number.isFinite(cutoffMs) || cutoffMs > sourceMs) return 0;
  const first = journal.prepare('SELECT 1 FROM depth_shadow WHERE version=? AND resort=? AND station=? AND date=? LIMIT 1');
  const primarySaved = first.get(primaryVersion, resort.id, station.id, local.date);
  const seven = resortInstant(resort.regionId, local.date, '07:00');
  // A 06:00 edition can freeze the original trial. Continue checking for the
  // independent 07:00 reading and preserve the first qualifying daytime edition.
  const daytimeReading = cutoffMs >= seven && !first.get(daytimeDepthVersion, resort.id, station.id, local.date)
    ? journal.prepare(`SELECT observed,received,depth FROM depth_inputs WHERE resort=? AND station=? AND observed=?
      AND received>=observed AND received<=? AND depth>=0 AND depth<1500`).get(resort.id, station.id, seven, Math.min(+start, seven + hourMs - 1))
    : null;
  if (primarySaved && !daytimeReading) return 0;
  const latest = journal.prepare(`SELECT observed,received,depth FROM depth_inputs WHERE resort=? AND station=? AND observed<=?
    AND received>=observed AND received<=? AND depth>=0 AND depth<1500 ORDER BY observed DESC LIMIT 1`);
  let reading;
  if (!trialSite && feed.openingSnowpack && feed.snotel?.triplet === station.id)
    reading = { observed: Date.parse(feed.snotel.observedAt), received: feed.fetchedAtMs, depth: feed.snotel.snowDepthCm };
  else if (station.provider !== 'SNOTEL') {
    // A morning reading downloaded after first chair cannot establish the opening anchor for Japan.
    const receiptLimit = trialSite ? Math.min(+start, resortInstant(resort.regionId, local.date, '08:00') - 1) : +start;
    reading = latest.get(resort.id, station.id, cutoffMs, receiptLimit);
  }
  const fraction = station.elevationFraction;
  const comparisons = primarySaved ? [] : [{ version: primaryVersion, source: station, fraction, reading }];
  if (!primarySaved && resort.id === juneStationTrial.resort) comparisons.push({ version: juneStationTrial.version, source: juneStationTrial,
    fraction: (juneStationTrial.elevationM - resort.baseElevationM) / (resort.summitElevationM - resort.baseElevationM),
    reading: latest.get(resort.id, juneStationTrial.id, cutoffMs, +start) });
  if (daytimeReading) comparisons.push({ version: daytimeDepthVersion, source: station, fraction, reading: daytimeReading,
    features: daytimeDepthInputs(feed, fraction), regimes: depthWeatherRegimes(feed.hourlySlots) });
  const sector = await loadResortSectorTerrain(resort.id);
  const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector, { feed, hour: 8 });
  const snap = engine.snapshot;
  const modelAtOpening = depthAtElevationFraction(feed, snap, snap, fraction);
  const rows = stationForecastSamples(resort, engine, feed, local, station);
  const issued = clock();
  const end = resortClock(resort.regionId, issued);
  if (end.date !== local.date || +issued < +start) return 0;
  const insert = journal.prepare('INSERT OR IGNORE INTO depth_shadow VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const paired = journal.prepare('INSERT INTO paired_depth_controls VALUES (?,?,?,?,?,?,?,?,?,?)');
  let saved = 0;
  journal.exec('BEGIN IMMEDIATE');
  try {
    for (const c of comparisons) {
      if (first.get(c.version, resort.id, station.id, local.date)) continue;
      const r = c.reading;
      const eligible = r && Number.isFinite(r.depth) && r.depth >= 0 && r.depth < 1500 &&
        Number.isFinite(r.observed) && r.observed <= cutoffMs && cutoffMs-r.observed <= 12*hourMs &&
        r.received >= r.observed && r.received <= +start;
      const opening = projectedOpeningDepth(feed, fraction, eligible ? {fraction:c.fraction,depthCm:r.depth} : undefined);
      let changes = 0;
      for (const { hour, metric, value: current, weatherValue: weather } of rows) {
        if (metric !== 'depthCm' || hour <= end.hour) continue;
        if (c.features && (hour <= 8 || !c.features.has(hour))) continue;
        const candidate = c.features ? daytimeStationDepth(r.depth, c.features.get(hour), daytimeModel.weights)
          : correctedDepth(opening, modelAtOpening, current);
        if (candidate === undefined) continue;
        const changed = insert.run(c.version, resort.id, station.id, local.date, hour, issued.toISOString(), feed.publication.revision,
          eligible ? new Date(r.observed).toISOString() : null, candidate, current, weather).changes;
        changes += changed;
        if (changed && c.features) {
          paired.run(c.version, resort.id, station.id, local.date, hour, feed.publication.revision, issued.toISOString(),
            correctedDepth(opening, modelAtOpening, current), r.depth, c.regimes.get(hour) ?? 'unknown');
        }
      }
      if (changes) journal.prepare('INSERT OR IGNORE INTO depth_shadow_inputs VALUES (?,?,?,?,?,?,?,?,?)').run(
        c.version,resort.id,local.date,c.source.id,eligible ? r.observed : null,eligible ? r.received : null,
        cutoffMs,issued.toISOString(),feed.publication.revision);
      if (c.version === primaryVersion) saved += changes;
    }
    journal.exec('COMMIT');
  } catch (error) { journal.exec('ROLLBACK'); throw error; }
  return saved;
}

export function depthScores(rows) {
  const paired = rows.filter(row => ['observed', 'candidate', 'current', 'weather'].every(k => Number.isFinite(row[k])));
  const mae = key => paired.length ? paired.reduce((sum, row) => sum + Math.abs(row[key] - row.observed), 0) / paired.length : null;
  return { matched: paired.length, days: new Set(paired.map(row => row.date)).size,
    stationAnchored: paired.filter(row => row.anchorAt).length,
    candidate: mae('candidate'), current: mae('current'), weather: mae('weather') };
}

function pairedScores(rows) {
  const paired = rows.filter(r => ['observed','candidate','current','elevation','persistence','weather'].every(k => Number.isFinite(r[k])));
  const metrics = ['current','elevation','candidate','persistence','weather'];
  const scores = Object.fromEntries(metrics.map(k => [k, paired.length ?
    paired.reduce((sum,r) => sum + Math.abs(r[k] - r.observed), 0) / paired.length : null]));
  return { hours: paired.length, dates: new Set(paired.map(r => r.date)).size, ...scores };
}

export async function depthShadowReport(journal, db, now, { trial, experiment = version } = {}) {
  const japan = experiment === japanDepthVersion;
  const daytime = experiment === daytimeDepthVersion;
  if (!db && !japan && !daytime) return { version: experiment, status: 'unavailable' };
  const from = new Date(+now - 7 * 24 * hourMs).toISOString();
  const filter = trial ? 'date BETWEEN ? AND ? AND issuedAt<=?' : 'issuedAt BETWEEN ? AND ?';
  const rows = journal.prepare('SELECT * FROM depth_shadow WHERE version=? AND ' + filter + ' ORDER BY resort,date,hour')
    .all(experiment, ...(trial ? [trial.firstDate, trial.lastDate, now.toISOString()] : [from, now.toISOString()]));
  let standardAvailable = !!db;
  if (japan) matchJapanDepth(journal, rows, now);
  else if (rows.length && db) {
    const from = rows.reduce((date, row) => row.date < date ? row.date : date, rows[0].date);
    const through = rows.reduce((date, row) => row.date > date ? row.date : date, rows[0].date);
    let observed;
    try {
      observed = await queryFeedback(db, `SELECT resort,station,date,hour,value,observedAt AS "observedAt" FROM station_observations
        WHERE metric='depthCm' AND date BETWEEN ? AND ? AND observedAt<=?`, from, through, now.toISOString());
    } catch (error) {
      if (!daytime) throw error;
      standardAvailable = false;
      observed = [];
    }
    const key = r => [r.resort,r.station,r.date,r.hour].join('|');
    const lookup = new Map(observed.map(row => [key(row), row]));
    const regions = new Map(RESORT_LIST.map(r => [r.id, r.regionId]));
    for (const row of rows) {
      const match = lookup.get(key(row));
      if (!match || !regions.has(row.resort)) continue;
      const at = Date.parse(match.observedAt);
      if (at % hourMs !== 0 || !(at > Date.parse(row.issuedAt) && at <= +now)) continue;
      const local = resortClock(regions.get(row.resort), new Date(at));
      if (local.date === row.date && local.hour === row.hour && Number.isFinite(match.value) && match.value >= 0 && match.value < 1500)
        row.observed = match.value;
    }
  }
  if (daytime) {
    matchJapanDepth(journal, rows, now);
    const receipt = journal.prepare('SELECT depth FROM depth_inputs WHERE resort=? AND station=? AND observed=? AND received<=?');
    const controls = journal.prepare(`SELECT elevation,persistence,regime FROM paired_depth_controls
      WHERE version=? AND resort=? AND station=? AND date=? AND hour=? AND issuedAt=? AND revision=?`);
    for (const r of rows) {
      r.openingDepth = receipt.get(r.resort, r.station, Date.parse(r.anchorAt), Date.parse(r.issuedAt))?.depth;
      Object.assign(r, controls.get(experiment, r.resort, r.station, r.date, r.hour, r.issuedAt, r.revision));
    }
  }
  return { version: experiment, status: daytime && !standardAvailable ? 'partial' : 'available', ...(trial ? { firstDate: trial.firstDate, lastDate: trial.lastDate } : { issuedSince: from }),
    resorts: (trial?.members ?? RESORT_LIST).filter(r => japan ? japanDepthSites[r.id] : experiment !== juneStationTrial.version || r.id === juneStationTrial.resort).map(resort => {
    const issued = rows.filter(row => row.resort === resort.id);
    const outcomes = { improved: 0, worsened: 0, tied: 0 };
    for (const row of issued.filter(r => Number.isFinite(r.observed))) {
      const delta = Math.abs(row.candidate - row.observed) - Math.abs(row.current - row.observed);
      outcomes[delta < -0.01 ? 'improved' : delta > 0.01 ? 'worsened' : 'tied']++;
    }
    const pairs = issued.filter(r => Number.isFinite(r.observed) && Number.isFinite(r.nearbyDepth));
    const anchored = issued.filter(r => Number.isFinite(r.observed) && Number.isFinite(r.openingDepth));
    const persistence = anchored.length ? anchored.reduce((sum, r) => sum + Math.abs(r.openingDepth - r.observed), 0) / anchored.length : null;
    const site = japanDepthSites[resort.id];
    return { resort: resort.id, depthStation: japan || (daytime && !!site) || scoringStation(resort)?.depth === true,
      ...(daytime ? {
        observationsAvailable: !!site || standardAvailable,
        withOpeningInput: { ...depthScores(anchored), persistence },
        paired: pairedScores(issued),
        byRegime: Object.fromEntries(['dry','rain-only','snow','unknown'].map(regime =>
          [regime, pairedScores(issued.filter(r => r.regime === regime))])),
        pairedByDate: [...new Set(issued.map(r => r.date))].map(date => ({ date, ...pairedScores(issued.filter(r => r.date === date)) })),
      } : {}),
      ...(japan ? { withOpeningInput: { ...depthScores(anchored), persistence }, station: site.name, nearbyStation: site.nearby.name, pairedGaugeHours: pairs.length,
        meanGaugeDifferenceCm: pairs.length ? pairs.reduce((sum, r) => sum + Math.abs(r.observed - r.nearbyDepth), 0) / pairs.length : null } : {}),
      issued: issued.length,
      ...depthScores(issued), outcomes,
      byDate: [...new Set(issued.map(r => r.date))].map(date => ({ date, ...depthScores(issued.filter(r => r.date === date)),
        input: journal.prepare('SELECT station,observed,received,cutoff,issuedAt,revision FROM depth_shadow_inputs WHERE version=? AND resort=? AND date=?')
          .get(experiment,resort.id,date) ?? null })) };
  }) };
}

import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { buildOpenMeteoBatchUrl, parseOpenMeteoResortPayload } from '../src/sim/liveResortFeed.ts';
import { FORECAST_ENGINE_VERSION } from '../src/sim/forecastTrust.ts';
import { activeCalibration, simpleSurface } from '../src/sim/surfaceCalibration.ts';
import { resortClock, resortTimeZone, SURFACE_CATEGORY } from '../src/sim/trailReports.ts';
import { openConfiguredFeedbackStore, queryFeedback } from '../server/feedback-store.mjs';
import { issuedBefore } from '../server/train-feedback.mjs';
import { firmToSoftWindows, minutesOutsideBracket, scoreTrailHours } from '../server/trail-accuracy.mjs';
import { withOpeningEnergy } from './condition-replay.mjs';

const version = 'opening-energy-v1';
const { positionals: [action], values } = parseArgs({ allowPositionals: true,
  options: { directory: { type: 'string' }, 'holdout-resort': { type: 'string', default: 'furano-jp' } } });
const root = values.directory ?? join(homedir(), '.alpine-ski-sim', 'validation', version);
const holdout = values['holdout-resort'];
if (!RESORT_LIST.some(resort => resort.id === holdout)) throw new Error('Unknown held-out resort');

async function readSaved(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// A resort can add trails after its first issue. Keep the original issue for
// every trail-hour and store later coverage in a separate immutable file.
async function readIssues(folder, date) {
  const files = await readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = files.filter(name => /^\d{4}-\d{2}-\d{2}(?:\.[a-f0-9]{24})?\.json$/.test(name) &&
    (!date || name.startsWith(date + '.')));
  const issues = await Promise.all(names.map(name => readSaved(join(folder, name))));
  return issues.filter(issue => issue?.version === version).sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

// Never replace a first-issued pair, even if two validators start together.
async function saveFirst(folder, path, capture) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temp = join(folder, '.' + randomUUID());
  try {
    await writeFile(temp, JSON.stringify(capture), { flag: 'wx', mode: 0o600 });
    await link(temp, path);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return false;
  } finally { await rm(temp, { force: true }); }
}

function targetDate(resort, now) {
  const { date } = resortClock(resort.regionId, now);
  const tomorrow = new Date(date + 'T00:00:00Z');
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return tomorrow.toISOString().slice(0, 10);
}

function weatherAtResort(pair, resort, now) {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: resortTimeZone(resort.regionId, now),
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const local = time => format.format(new Date(time + 'Z')).replace(' ', 'T');
  return pair.map(block => ({ ...block, current: { ...block.current, time: local(block.current.time) },
    hourly: { ...block.hourly, time: block.hourly.time.map(local) } }));
}

function forecastPairs(engine, sector, feed, candidateFeed) {
  const current = engine.setLiveFeed(feed, 8);
  const rows = current.hourly.filter(({ hour }) => hour < 16)
    .flatMap(({ hour, trailSnow }) => sector.trailSummaries.map(trail => {
      const snow = trailSnow[trail.trailIdx];
      return { trail: trail.id, hour, index: trail.trailIdx, model: snow.surface,
        baseline: simpleSurface(snow.inputs.temp, snow.groomed, hour, current.overrides.overnightFreshCm) };
    }));
  const candidate = engine.setLiveFeed(candidateFeed, 8);
  return rows.map(({ index, ...row }) => ({
    ...row, candidate: candidate.hourly[row.hour - 8].trailSnow[index].surface,
  }));
}

async function capture() {
  const now = new Date();
  const pending = new Map();
  const result = [];
  for (const resort of RESORT_LIST) {
    const date = targetDate(resort, now);
    const folder = join(root, resort.id);
    const issues = await readIssues(folder, date);
    const existing = new Set(issues.flatMap(issue => issue.rows.map(row => row.trail)));
    let sector;
    try { sector = await loadResortSectorTerrain(resort.id); }
    catch (error) {
      result.push({ resort: resort.id, date, state: 'unavailable', reason: error.message });
      continue;
    }
    const missing = sector.trailSummaries.map(trail => trail.id).filter(id => !existing.has(id)).sort();
    if (!missing.length) {
      const current = new Set(sector.trailSummaries.map(trail => trail.id));
      const hours = new Set(issues.flatMap(issue => issue.rows.filter(row => current.has(row.trail)).map(row => row.trail + '/' + row.hour)));
      result.push({ resort: resort.id, date, state: 'already archived', pairedTrailHours: hours.size });
      continue;
    }
    const suffix = issues.length ? '.' + createHash('sha256').update(JSON.stringify(missing)).digest('hex').slice(0, 24) : '';
    const path = join(folder, date + suffix + '.json');
    const group = pending.get(resort.regionId) ?? [];
    group.push({ resort, date, folder, path, sector, missing: new Set(missing) });
    pending.set(resort.regionId, group);
  }
  for (const group of pending.values()) {
    const url = new URL(buildOpenMeteoBatchUrl(group.map(row => row.resort)));
    // Keep the experiment on the public endpoint, even on a configured production host.
    url.hostname = 'api.open-meteo.com';
    url.searchParams.set('timezone', 'GMT');
    let raw;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error('Open-Meteo HTTP ' + response.status);
      raw = await response.json();
      if (!Array.isArray(raw) || raw.length !== group.length * 2) throw new Error('Unmatched weather locations');
    } catch (error) {
      group.forEach(({ resort, date }) => result.push({ resort: resort.id, date, state: 'unavailable', reason: error.message }));
      continue;
    }
    for (const [index, { resort, date, folder, path, sector, missing }] of group.entries()) {
      try {
        const archivePair = weatherAtResort(raw.slice(index * 2, index * 2 + 2), resort, now);
        const feed = parseOpenMeteoResortPayload(resort, archivePair, null, date);
        const candidate = withOpeningEnergy(feed, { date, archivePair });
        if (!feed.completeForecast || !candidate) throw new Error('Incomplete opening or ski-hour weather');
        const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
        const pairs = forecastPairs(engine, sector, feed, candidate);
        const capturedAt = new Date().toISOString();
        const rows = pairs.filter(({ trail, hour }) => missing.has(trail) && issuedBefore({ resort: resort.id, date, hour, capturedAt }));
        if (!rows.length) throw new Error('No future ski hours');
        const saved = await saveFirst(folder, path, { resort: resort.id, date, capturedAt, version, weather: feed,
          candidateOpeningSurface: candidate.openingSurface,
          engine: `${FORECAST_ENGINE_VERSION}/${activeCalibration.version}`, source: url.href,
          reference: 'weather-only', terrain: sector.id, rows });
        const pairedTrailHours = saved ? rows.length : (await readSaved(path)).rows.length;
        result.push({ resort: resort.id, date, capturedAt, state: saved ? 'archived' : 'already archived', pairedTrailHours });
      } catch (error) { result.push({ resort: resort.id, date, state: 'unavailable', reason: error.message }); }
    }
  }
  return result;
}

async function report() {
  const db = await openConfiguredFeedbackStore(process.env, { readOnly: true });
  try {
    // The paired forecasts live in this archive. A missing production forecast for
    // the same hour must not discard a firsthand observation of the trail.
    const reports = await queryFeedback(db, `
      SELECT resort, trail, date, hour, surface, CAST(count(*) AS INTEGER) AS votes,
        SUM(count(*)) OVER (PARTITION BY resort, trail, date, hour) AS total
      FROM reports GROUP BY resort, trail, date, hour, surface
    `);
    const received = reports.reduce((sum, row) => sum + row.votes, 0);
    const observations = reports.filter(row => 2 * row.votes > Number(row.total));
    const result = [];
    const paired = [];
    for (const resort of RESORT_LIST) {
      const folder = join(root, resort.id);
      const archive = new Map();
      for (const capture of await readIssues(folder)) {
        const hours = archive.get(capture.date) ?? new Map();
        for (const row of capture.rows) {
          const key = row.trail + '/' + row.hour;
          if (!hours.has(key)) hours.set(key, { row, capture });
        }
        archive.set(capture.date, hours);
      }
      const scored = [];
      for (const { date, trail, hour, surface } of observations.filter(row => row.resort === resort.id)) {
        const issued = archive.get(date)?.get(trail + '/' + hour);
        if (!issued || !issuedBefore({ resort: resort.id, date, hour, capturedAt: issued.capture.capturedAt })) continue;
        scored.push({ ...issued.row, resort: resort.id, date, surface, capture: issued.capture });
      }
      paired.push(...scored);
      result.push({ resort: resort.id, archiveDates: [...archive.keys()].sort(), pairedTrailHours: [...archive.values()]
        .reduce((sum, hours) => sum + hours.size, 0), ...scorePairs(scored) });
    }
    const dates = [...new Set(paired.filter(row => row.resort !== holdout).map(row => row.date))].sort();
    const fromDate = dates.at(-Math.max(2, Math.ceil(dates.length / 4))) ?? null;
    const later = fromDate ? paired.filter(row => row.date >= fromDate) : [];
    return { firsthandReports: received, resorts: result,
      laterDates: { fromDate, ...scorePairs(later.filter(row => row.resort !== holdout)) },
      heldOutResort: { resort: holdout, fromDate, ...scorePairs(later.filter(row => row.resort === holdout)) } };
  } finally { await db.close(); }
}

function scorePairs(rows) {
  const score = key => scoreTrailHours(rows.map(row => ({ ...row, issuedSurface: row[key] })));
  const { model, baseline, dates } = score('model');
  const times = firmToSoftWindows(rows).map(({ firm, soft }) => {
    const hourly = firm.capture.rows.filter(row => row.trail === firm.trail);
    const first = condition => hourly.find(condition)?.hour ?? null;
    const measure = predictedHour => ({
      predictedHour, minutesOutsideBracket: minutesOutsideBracket(predictedHour, firm.hour, soft.hour),
    });
    return {
      resort: firm.resort, date: firm.date, trail: firm.trail, firmHour: firm.hour, softHour: soft.hour,
      current: measure(first(row => SURFACE_CATEGORY[row.model] === 'soft')),
      baseline: measure(first(row => row.baseline === 'soft')),
      candidate: measure(first(row => SURFACE_CATEGORY[row.candidate] === 'soft')),
    };
  });
  return { dates, model, baseline, candidate: score('candidate').model,
    timeToSoftening: { observedTransitions: times.length, samples: times } };
}

if (action !== 'capture' && action !== 'report') throw new Error('Choose capture or report');
const result = action === 'capture' ? await capture() : await report();
console.log(JSON.stringify({ version, action, asOf: new Date().toISOString(), result }, null, 2));
if (action === 'capture' && result.every(row => row.state === 'unavailable')) process.exitCode = 1;

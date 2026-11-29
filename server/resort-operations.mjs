import { resortClock } from '../src/sim/trailReports.ts';
import { OPERATIONS_MAX_AGE_MS } from '../src/sim/forecastTrust.ts';
import { mapNameKey } from '../src/sim/resorts/resortNetwork.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { resortInstant } from './morning-depth.mjs';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };

const validAge = (stamp, now) => {
  const at = Date.parse(stamp);
  const age = now.getTime() - at;
  return age >= 0 && age <= OPERATIONS_MAX_AGE_MS;
};

function operatingStatus(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase().replaceAll(' ', '_') : '';
  if (key === 'open') return 'open';
  if (['closed', 'closed_for_season'].includes(key)) return 'closed';
  if (['on_hold', 'hold', 'standby', 'suspended'].includes(key)) return 'hold';
  if (['scheduled', 'expected'].includes(key)) return 'scheduled';
  return 'unknown';
}

const rideStatus = status => status === 'hold' ? 'closed' : status;

function clockHour(value, date) {
  const match = /^(?:(\d{4}-\d\d-\d\d)T)?(\d{1,2}):([0-5]\d)(?::00)?(?: (AM|PM))?$/.exec(value ?? '');
  if (!match || (match[1] && match[1] !== date)) return NaN;
  let h = Number(match[2]);
  if (match[4]) {
    if (h < 1 || h > 12) return NaN;
    h = h % 12 + (match[4] === 'PM' ? 12 : 0);
  }
  return h < 24 ? h + Number(match[3]) / 60 : NaN;
}

function readVail(html, config, now) {
  for (const match of html.matchAll(/FR\.TerrainStatusFeed\s*=\s*(\{[^\r\n]+?\});\s*(?:<|\r?\n)/g)) {
    let feed;
    try { feed = JSON.parse(match[1]); } catch { continue; }
    if (!feed.IsSuccessful || !validAge(feed.Date, now) || !Array.isArray(feed.GroomingAreas) ||
        !Array.isArray(feed.Lifts) || !feed.Lifts.some(lift => typeof lift.Status === 'string')) continue;
    const areas = config.area ? feed.GroomingAreas.filter(area => area.Name === config.area) : feed.GroomingAreas;
    const trailsIn = regions => regions.flatMap(area => (area.Trails ?? []).map(trail => ({
      name: trail.Name, status: typeof trail.IsOpen === 'boolean' ? trail.IsOpen ? 'open' : 'closed' : 'unknown',
      groomed: typeof trail.IsGroomed === 'boolean' ? trail.IsGroomed : undefined,
    })));
    return {
      observedAt: feed.Date,
      lifts: feed.Lifts.map(lift => ({ name: lift.Name, status: operatingStatus(lift.Status), open: lift.OpenTime, close: lift.CloseTime })),
      trails: trailsIn(areas),
      ...(config.area && { atlasTrails: trailsIn(feed.GroomingAreas) }),
    };
  }
}

export function reportPalAreas(feed, config) {
  return (feed.facilities?.areas?.area ?? []).filter(area =>
    !/nordic|uphill|snowshoe/i.test(area.name) && (!config.areaNames || config.areaNames.includes(area.name)));
}

// RCR publishes a separate clock for its lift board. The snow bulletin and
// grooming table can be updated months apart from the lifts.
export function rcrLiftBoard(html, region) {
  const date = /getElementById\('snowReportTH_SnowreportLiftsSaveDate'\)\.innerHTML\s*=\s*"([A-Z]+) (\d{1,2}), (\d{4}) \| (\d{1,2}):([0-5]\d)(am|pm)\s*"/i.exec(html);
  if (!date) return;
  const months = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const month = months.indexOf(date[1].toUpperCase()) + 1;
  if (!month || +date[4] < 1 || +date[4] > 12) return;
  const day = date[3] + '-' + String(month).padStart(2, '0') + '-' + date[2].padStart(2, '0');
  const hour = +date[4] % 12 + (date[6].toLowerCase() === 'pm' ? 12 : 0);
  let at;
  try { at = resortInstant(region, day, String(hour).padStart(2, '0') + ':' + date[5]); }
  catch { return; }
  const sameHour = time => {
    const local = resortClock(region, new Date(time));
    return local.date === day && local.hour === hour;
  };
  if (!sameHour(at) || sameHour(at - 3_600_000) || sameHour(at + 3_600_000)) return;
  const section = html.slice(date.index + date[0].length).split(/getElementById\('snowReportTH_Snowreport\w+SaveDate'\)/, 1)[0];
  const lifts = [];
  for (const row of section.matchAll(/getElementById\('(snowReport\w+Status)'\)\.innerHTML\s*=\s*"\s*([^<":]+):\s*<span\b[^>]*>([^<>]+)<\/span>/gi)) {
    if (/park|tube/i.test(row[1])) continue;
    lifts.push({ name: row[2].trim(), status: operatingStatus(row[3]) });
  }
  return { observedAt: new Date(at).toISOString(), lifts, trails: [] };
}

function readRcr(raw, region, now) {
  const board = rcrLiftBoard(raw, region);
  if (board && validAge(board.observedAt, now)) return board;
}

function readReportPal(feed, config, now) {
  const { liftsUpdated, trailsUpdated } = feed;
  const liftCurrent = validAge(liftsUpdated, now), trailCurrent = validAge(trailsUpdated, now);
  if (!liftCurrent && !trailCurrent) return;
  const dates = [liftCurrent ? liftsUpdated : '', trailCurrent ? trailsUpdated : ''].filter(Boolean);
  const areas = reportPalAreas(feed, config);
  return {
    observedAt: dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0],
    lifts: liftCurrent ? areas.flatMap(area => (area.lifts?.lift ?? []).map(lift => ({
      name: lift.name, status: operatingStatus(lift.status), open: lift.openTime, close: lift.closeTime,
    }))) : [],
    trails: trailCurrent ? areas.flatMap(area => (area.trails?.trail ?? []).map(trail => ({
      name: trail.name, status: operatingStatus(trail.status), groomed: typeof trail.groomed === 'boolean' ? trail.groomed : undefined,
    }))) : [],
  };
}

// Copper timestamps each item in Unix seconds. A fresh change to one trail
// cannot refresh the other trails, the lift hours, or a grooming observation.
export function copperWinterRows(feed) {
  const winter = row => row && ['winter', 'all'].includes(row.season);
  return {
    lifts: (Array.isArray(feed?.lift) ? feed.lift : []).filter(winter),
    trails: (Array.isArray(feed?.trail) ? feed.trail : []).filter(row => winter(row) && row.include === true &&
      ['alpine_trail', 'terrain_park_trail'].includes(row.type)),
  };
}

function readCopper(feed, region, now) {
  const rows = copperWinterRows(feed);
  const today = resortClock(region, now).date;
  let earliest = Infinity;
  const current = items => items.flatMap(item => {
    const at = item.updated * 1000;
    if (!Number.isSafeInteger(item.updated) || at > +now || +now - at > OPERATIONS_MAX_AGE_MS ||
        resortClock(region, new Date(at)).date !== today) return [];
    const status = operatingStatus(item.status);
    if (!item.name || status === 'unknown') return [];
    earliest = Math.min(at, earliest);
    return [{ name: item.name, status }];
  });
  const lifts = current(rows.lifts), trails = current(rows.trails);
  if (Number.isFinite(earliest)) return { observedAt:new Date(earliest).toISOString(), lifts, trails };
}

export function alterraDownhillAreas(feed) {
  return (feed.MountainAreas ?? []).filter(area => {
    const zone = area.Name?.trim().toLowerCase();
    return !/bike|hiking|summer|uphill|^nordic$|^night session$/.test(zone) &&
      (zone !== 'snowshoe' || feed.Name?.trim().toLowerCase() === 'snowshoe');
  });
}

export function alterraResortBoard(raw, config) {
  if (!config.resortName) return raw;
  if (!Array.isArray(raw?.Resorts)) return;
  const matches = raw.Resorts.filter(row => row?.Name === config.resortName);
  return matches.length === 1 ? matches[0] : undefined;
}

function readAspen(board, now) {
  // The grooming inventory is undated. Only a time-zoned, current lift bulletin can confirm access.
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(board?.lastUpdated ?? '') || !validAge(board.lastUpdated, now) ||
      !Array.isArray(board.liftStatuses)) return;
  const lifts = board.liftStatuses.filter(row => row.liftName).map(row => {
    const [open, close] = (row.hoursOfOperation ?? '').split(' - ');
    return { name: row.liftName, status: operatingStatus(row.status), open, close };
  });
  return { observedAt: board.lastUpdated, lifts, trails: [] };
}

function readAlterra(feed, now) {
  if (!feed || !validAge(feed.LastUpdate, now) || !Array.isArray(feed.MountainAreas)) return;
  const alpine = alterraDownhillAreas(feed);
  const map = entries => entries.filter(item => validAge(item.UpdateDate, now)).map(item => ({
    name: item.Name, status: operatingStatus(item.StatusEnglish),
  }));
  // This feed includes a Grooming attribute in the inventory. Treat daily grooming
  // as unknown until an explicitly timestamped daily report confirms it.
  return { observedAt: feed.LastUpdate,
    lifts: map(alpine.flatMap(area => area.Lifts ?? [])),
    trails: map(alpine.flatMap(area => area.Trails ?? []).filter(trail => trail.Nordic !== 'Yes' && !/^snowshoe$/i.test(trail.Difficulty))),
  };
}

function uniqueByName(rows) {
  const byName = new Map();
  for (const row of rows) {
    if (typeof row.name !== 'string') continue;
    const key = mapNameKey(row.name);
    if (!key) continue;
    byName.set(key, byName.has(key) ? undefined : row);
  }
  return byName;
}

function atlasStatuses(rows, aliases) {
  const statuses = new Map([...rows].filter(([, row]) => row && row.status !== 'unknown')
    .map(([key, row]) => [key, row.status]));
  for (const [name, rawNames] of Object.entries(aliases ?? {})) {
    const keys = (Array.isArray(rawNames) ? rawNames : [rawNames]).map(mapNameKey);
    const observations = keys.map(key => rows.get(key)?.status);
    const status = observations.includes('closed') ? 'closed' : observations.includes('hold') ? 'hold'
      : observations.length && observations.every(value => value === observations[0]) ? observations[0] : undefined;
    const nameKey = mapNameKey(name);
    if (!nameKey || !status || status === 'unknown') continue;
    if (rows.has(nameKey) && rows.get(nameKey)?.status !== status) statuses.delete(nameKey);
    else statuses.set(nameKey, status);
  }
  return Object.fromEntries(statuses);
}

export function parseResortOperations(raw, config, resort, sector, now = new Date()) {
  const data = config.provider === 'vail' ? readVail(raw, config, now)
    : config.provider === 'aspen' ? readAspen(raw, now)
    : config.provider === 'rcr' ? readRcr(raw, resort.regionId, now)
    : config.provider === 'reportpal' ? readReportPal(raw, config, now)
    : config.provider === 'copper' ? readCopper(raw, resort.regionId, now) : readAlterra(alterraResortBoard(raw, config), now);
  if (!data) return null;
  const mappedLifts = uniqueByName(data.lifts);
  const mappedTrails = uniqueByName(data.trails);
  const atlas = {
    lifts: atlasStatuses(mappedLifts, config.liftAliases),
    trails: atlasStatuses(data.atlasTrails ? uniqueByName(data.atlasTrails) : mappedTrails, config.trailAliases),
  };
  const { date, hour } = resortClock(resort.regionId, new Date(data.observedAt));
  const { date: today } = resortClock(resort.regionId, now);
  if (date !== today) return null;
  const primary = mappedLifts.get(mapNameKey(config.liftAliases?.[sector.spec.lift.name] ?? sector.spec.lift.name));
  const trails = {};
  const groomed = {};
  const lifts = {};
  for (const lift of sector.podLifts ?? [{ name: sector.spec.lift.name }]) {
    const observed = mappedLifts.get(mapNameKey(config.liftAliases?.[lift.name] ?? lift.name));
    if (observed && observed.status !== 'unknown') lifts[lift.name] = rideStatus(observed.status);
  }
  for (const trail of sector.trailSummaries) {
    const names = config.trailAliases?.[trail.name] ?? [trail.name];
    const results = names.map(name => mappedTrails.get(mapNameKey(name)));
    if (results.some(item => rideStatus(item?.status) === 'closed')) trails[trail.id] = 'closed';
    else if (results.every(item => item?.status === 'open')) trails[trail.id] = 'open';
    if (results.every(item => typeof item?.groomed === 'boolean')) groomed[trail.id] = results.every(item => item.groomed);
  }
  const hasAtlas = Object.keys(atlas.lifts).length || Object.keys(atlas.trails).length;
  if (!Object.keys(trails).length && !Object.keys(groomed).length && !Object.keys(lifts).length && !hasAtlas) return null;
  const open = clockHour(primary?.open, date), close = clockHour(primary?.close, date);
  return {
    resortId: resort.id, sectorId: sector.id, date, hour, source: config.url,
    observedAt: new Date(data.observedAt).toISOString(),
    hours: open < close ? { open, close } : undefined,
    lift: rideStatus(primary?.status) ?? 'unknown', lifts, trails, groomed,
    ...(hasAtlas && { atlas }),
  };
}

export async function fetchResortOperations(resort, now = new Date(), request = fetch, sharedBoards) {
  const config = imported[resort.id]?.operations;
  const { hour } = resortClock(resort.regionId, now);
  if (!config || hour < 5 || hour >= 16) return null;
  async function readBoard() {
    const response = await request(config.url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return ['vail', 'rcr'].includes(config.provider) ? response.text() : response.json();
  }
  const cache = config.resortName ? sharedBoards : undefined;
  const pending = cache?.get(config.url) ?? readBoard();
  cache?.set(config.url, pending);
  const raw = await pending;
  if (!raw) return null;
  const sector = await loadResortSectorTerrain(resort.id);
  return parseResortOperations(raw, config, resort, sector, now);
}

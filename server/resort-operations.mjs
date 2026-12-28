import { resortClock, resortTimeZone } from '../src/sim/trailReports.ts';
import { OPERATIONS_MAX_AGE_MS } from '../src/sim/forecastTrust.ts';
import { mapNameKey } from '../src/sim/resorts/resortNetwork.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { resortInstant } from './morning-depth.mjs';
import imported from '../src/sim/resorts/generated/imported-resorts.json' with { type: 'json' };

export const DEFAULT_OPERATIONS_START_HOUR = 5;
export const DEFAULT_OPERATIONS_END_HOUR = 16;
// Vail blocks server-side HTTP with error/403 pages (0/352 resort-days observed) and Aspen's
// public JSON omits timestamps (lastUpdated: null, 0/88 resort-days). Skip futile live polling
// while keeping their parsers intact for tests and future licensed/permitted feeds.
export const BLOCKED_LIVE_OPERATIONS_PROVIDERS = new Set(['vail', 'aspen']);
export const isBlockedLiveOperationsProvider = (provider) => BLOCKED_LIVE_OPERATIONS_PROVIDERS.has(provider);

export function operationsPollingWindow(config) {
  const endHour = Number.isSafeInteger(config?.pollUntilHour) && config.pollUntilHour > DEFAULT_OPERATIONS_END_HOUR && config.pollUntilHour <= 23
    ? config.pollUntilHour : DEFAULT_OPERATIONS_END_HOUR;
  return { startHour: DEFAULT_OPERATIONS_START_HOUR, endHour };
}

export function inOperationsPollingWindow(config, hour) {
  const { startHour, endHour } = operationsPollingWindow(config);
  return Number.isFinite(hour) && hour >= startHour && hour < endHour;
}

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
  const raw = typeof value === 'string' ? value.trim() : '';
  const match = /^(?:(\d{4}-\d\d-\d\d)T)?(\d{1,2})(?::([0-5]\d)(?::00)?)?(?:\s*(AM?|PM?))?$/i.exec(raw);
  if (!match || (match[1] && match[1] !== date)) return NaN;
  const meridiem = match[4]?.toUpperCase();
  // Require minutes when no AM/PM meridiem is present (reject bare integers like "9").
  if (!match[3] && !meridiem) return NaN;
  let h = Number(match[2]);
  const m = match[3] ? Number(match[3]) : 0;
  if (meridiem) {
    if (h < 1 || h > 12) return NaN;
    h = h % 12 + (meridiem.startsWith('P') ? 12 : 0);
  }
  return h < 24 ? h + m / 60 : NaN;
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
  const current = (items, includeHours) => items.flatMap(item => {
    const at = item.updated * 1000;
    if (!Number.isSafeInteger(item.updated) || at > +now || +now - at > OPERATIONS_MAX_AGE_MS ||
        resortClock(region, new Date(at)).date !== today) return [];
    const status = operatingStatus(item.status);
    if (!item.name || status === 'unknown') return [];
    earliest = Math.min(at, earliest);
    const [open, close] = includeHours && typeof item.hours === 'string' ? item.hours.split('-').map(part => part.trim()) : [];
    return [{ name: item.name, status, ...(open && close ? { open, close } : {}) }];
  });
  const lifts = current(rows.lifts, true), trails = current(rows.trails, false);
  if (Number.isFinite(earliest)) return { observedAt: new Date(earliest).toISOString(), lifts, trails };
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

function readAlterra(feed, region, now) {
  if (!feed || !validAge(feed.LastUpdate, now) || !Array.isArray(feed.MountainAreas)) return;
  const alpine = alterraDownhillAreas(feed);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: resortTimeZone(region, now), weekday: 'long' }).format(now);
  const map = (entries, includeHours) => entries.filter(item => validAge(item.UpdateDate, now)).map(item => {
    const dayHours = includeHours ? item.Hours?.[weekday] : undefined;
    const open = typeof dayHours?.Open === 'string' && dayHours.Open.trim() ? dayHours.Open.trim() : undefined;
    const close = typeof dayHours?.Close === 'string' && dayHours.Close.trim() ? dayHours.Close.trim() : undefined;
    return { name: item.Name, status: operatingStatus(item.StatusEnglish), ...(open && close ? { open, close } : {}) };
  });
  // This feed includes a Grooming attribute in the inventory. Treat daily grooming
  // as unknown until an explicitly timestamped daily report confirms it.
  return { observedAt: feed.LastUpdate,
    lifts: map(alpine.flatMap(area => area.Lifts ?? []), true),
    trails: map(alpine.flatMap(area => area.Trails ?? []).filter(trail => trail.Nordic !== 'Yes' && !/^snowshoe$/i.test(trail.Difficulty)), false),
  };
}

// Official English names from Rusutsu's published output-lift.js and output-trail.js tables.
const RUSUTSU_LIFT_NAMES = {
  wg: 'Yotei gondola', w1q: 'West No.1 Quad Lift', w2q: 'West No.2 Quad Lift', wtp: 'West Tiger Pair Lift',
  eg1: 'East No.1 Gondola', eg2: 'East No.2 Gondola', eq: 'East Quad Lift', e1p: 'East No.1 Pair Lift',
  e2p: 'East No.2 Pair Lift', tp: 'Tower Pair Lift', ig: 'Isola Gondola', a1p: 'Across No.1 Pair Lift',
  a2p: 'Across No.2 Pair Lift', i1q: 'Isola No.1 Quad Lift', i2q: 'Isola No.2 Quad Lift',
  i3q: 'Isola No.3 Quad Lift', i4qq: 'Isola No.4 Quad Lift', i5p: 'Isola No.5 Pair Lift',
};
const RUSUTSU_TRAIL_ZONES = ['west', 'east', 'isola', 'spark'];
const RUSUTSU_TRAIL_NAMES = {
  'wm-fm': 'Family', 'wm-wl': 'White Lover', 'wm-bu': 'Bambi - Upper Zone', 'wm-bl': 'Bambi - Lower Zone',
  'wm-ev': 'Eva', 'wm-el': 'Elite', 'wm-n': 'Natural', 'wm-tg': 'Tiger',
  'wm-rbu': 'Rainbow - Upper Zone', 'wm-rbm': 'Rainbow - Middle Zone', 'wm-rbl': 'Rainbow - Lower Zone',
  'wm-dm': 'Dynamic', 'wm-su': 'Sky - Upper Zone', 'wm-sl': 'Sky - Lower Zone',
  'wm-gu': 'Giant - Upper Zone', 'wm-gl': 'Giant - Lower Zone',
  'em-ev': 'East Vivaldi', 'em-et': 'Easy Trail', 'em-fb': 'Fuboru',
  'em-etu': 'East Tignes - Upper Zone', 'em-etl': 'East Tignes - Lower Zone',
  'em-se': 'Super East', 'em-aa': 'Across A', 'em-ab': 'Across B', 'em-j': 'Joint',
  'mi-fu': 'Furikozawa - Upper Zone', 'mi-fm': 'Furikozawa - Middle Zone', 'mi-fl': 'Furikozawa - Lower Zone',
  'mi-igu': 'Isola Grand - Upper Zone', 'mi-igm': 'Isola Grand - Middle Zone', 'mi-igl': 'Isola Grand - Lower Zone',
  'mi-ia': 'Isola A', 'mi-ib': 'Isola B', 'mi-ic': 'Isola C', 'mi-id': 'Isola D',
  'mi-idb': 'Isola D Bypass', 'mi-isb': 'Isola Summit Bypass', 'mi-igb': 'Isola Grand Bypass',
  'mi-sbau': 'Steamboat A - Upper Zone', 'mi-sbal': 'Steamboat A - Lower Zone',
  'mi-sbbu': 'Steamboat B - Upper Zone', 'mi-sbbm': 'Steamboat B - Middle Zone', 'mi-sbbl': 'Steamboat B - Lower Zone',
  'mi-r1': 'Rusutsu No. 1', 'mi-hc': 'Heavenly Canyon', 'mi-hs': 'Heavenly Spirit',
  'mi-hv': 'Heavenly View', 'mi-hra': 'Heavenly Ridge A', 'mi-hrb': 'Heavenly Ridge B', 'mi-ht': 'Heavenly Trail',
  'sp-scp': 'Side Country Park', 'sp-fp': 'Freedom Park', 'sp-dp': 'Debut Park',
};

function rusutsuLiftStatus(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === '運転中' || key === '減速運転') return 'open';
  if (key === '運行待ち' || key === '待機調査中') return 'hold';
  if (key === '運休' || key === '運休/本日営業終了' || key === '本日営業終了') return 'closed';
  return 'unknown';
}

function rusutsuTrailStatus(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === 'オープン') return 'open';
  if (key === '一部規制あり') return 'hold';
  if (key === 'クローズ') return 'closed';
  return 'unknown';
}

function formatClock(hourValue, minuteValue) {
  const hour = Number(hourValue), minute = Number(minuteValue);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour >= 24 || minute < 0 || minute >= 60) return;
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
}

function readRusutsu(feed, now) {
  const rawUpdate = String(feed?.other?.update ?? '').trim();
  if (!/^\d{9,11}$/.test(rawUpdate) || !Array.isArray(feed?.lift)) return;
  const observedAt = new Date(Number(rawUpdate) * 1000).toISOString();
  if (!validAge(observedAt, now)) return;
  const lifts = feed.lift.flatMap(item => {
    const name = RUSUTSU_LIFT_NAMES[item?.k];
    if (!name) return [];
    const open = formatClock(item.sh, item.sm), close = formatClock(item.eh, item.em);
    const hasHours = open && close && open !== close;
    return [{ name, status: rusutsuLiftStatus(item.stat), ...(hasHours && { open, close }) }];
  });
  // Keep alpine zones and terrain parks; exclude kids park, parking, and summer trekking trails.
  const trails = RUSUTSU_TRAIL_ZONES.flatMap(zone => (Array.isArray(feed?.trail?.[zone]) ? feed.trail[zone] : []).flatMap(item => {
    const name = RUSUTSU_TRAIL_NAMES[item?.k];
    if (!name) return [];
    return [{ name, status: rusutsuTrailStatus(item.stat) }];
  }));
  return { observedAt, lifts, trails };
}

function yukiyamaLiftStatus(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (key === 'OPERATING' || key === 'OPERATION_SLOWED') return 'open';
  if (key === 'STANDBY' || key === 'OPERATION_TEMPORARILY_SUSPENDED') return 'hold';
  if (key === 'TODAY_CLOSED' || key === 'SUSPENDED') return 'closed';
  return 'unknown';
}

function yukiyamaCourseStatus(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (key === 'OPEN') return 'open';
  if (key === 'PARTIALLY_OPEN' || key === 'PARTIAL_OPEN') return 'hold';
  if (key === 'CLOSED' || key === 'TODAY_CLOSED') return 'closed';
  return 'unknown';
}

// Yukiyama timestamps each lift and course individually in ISO UTC. Like Copper,
// a fresh change on one item cannot refresh stale items or confirm daily grooming.
function readYukiyama(feed, region, now) {
  const today = resortClock(region, now).date;
  let earliest = Infinity;
  const current = (items, mapStatus, includeHours) => (Array.isArray(items) ? items : []).flatMap(item => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const updated = typeof item?.updateDate === 'string' ? item.updateDate.trim() : '';
    if (!name || !/(?:Z|[+-]\d{2}:\d{2})$/.test(updated) || !validAge(updated, now)) return [];
    const at = Date.parse(updated);
    if (resortClock(region, new Date(at)).date !== today) return [];
    const status = mapStatus(item.status);
    if (status === 'unknown') return [];
    earliest = Math.min(at, earliest);
    return [{ name, status, ...(includeHours && { open: item.start_time, close: item.end_time }) }];
  });
  const lifts = current(feed?.lifts, yukiyamaLiftStatus, true);
  const trails = current(feed?.courses, yukiyamaCourseStatus, false);
  if (Number.isFinite(earliest)) return { observedAt: new Date(earliest).toISOString(), lifts, trails };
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
    : config.provider === 'copper' ? readCopper(raw, resort.regionId, now)
    : config.provider === 'rusutsu' ? readRusutsu(raw, now)
    : config.provider === 'yukiyama' ? readYukiyama(raw, resort.regionId, now)
    : readAlterra(alterraResortBoard(raw, config), resort.regionId, now);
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
  if (!config || !inOperationsPollingWindow(config, hour)) return null;
  if (request === fetch && isBlockedLiveOperationsProvider(config.provider) && process.env.ALPINE_POLL_BLOCKED_OPERATORS !== '1') {
    return null;
  }
  async function readBoard() {
    if (config.provider === 'yukiyama') {
      const areaIds = Array.isArray(config.areaIds) ? config.areaIds : [];
      if (!areaIds.length) return null;
      const readList = async facilityType => {
        const settled = await Promise.allSettled(areaIds.map(async areaId => {
          const url = new URL(config.url);
          url.searchParams.set('facilityType', facilityType);
          url.searchParams.set('lang', 'en');
          url.searchParams.set('skiareaId', String(areaId));
          const response = await request(url.href, { signal: AbortSignal.timeout(8000) });
          if (!response.ok) return null;
          const body = await response.json();
          return Array.isArray(body?.results) ? body.results : null;
        }));
        const lists = settled.filter(result => result.status === 'fulfilled' && Array.isArray(result.value)).map(result => result.value);
        return lists.length ? lists.flat() : null;
      };
      const [lifts, courses] = await Promise.all([readList('lift'), readList('course')]);
      return lifts || courses ? { lifts: lifts ?? [], courses: courses ?? [] } : null;
    }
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

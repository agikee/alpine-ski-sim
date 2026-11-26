import { resortClock } from '../src/sim/trailReports.ts';
import { OPERATIONS_MAX_AGE_MS } from '../src/sim/forecastTrust.ts';
import { mapNameKey } from '../src/sim/resorts/resortNetwork.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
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

function readReportPal(feed, now) {
  const { liftsUpdated, trailsUpdated } = feed;
  const liftCurrent = validAge(liftsUpdated, now), trailCurrent = validAge(trailsUpdated, now);
  if (!liftCurrent && !trailCurrent) return;
  const dates = [liftCurrent ? liftsUpdated : '', trailCurrent ? trailsUpdated : ''].filter(Boolean);
  const areas = feed.facilities?.areas?.area ?? [];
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

function readAlterra(feed, now) {
  if (!validAge(feed.LastUpdate, now) || !Array.isArray(feed.MountainAreas)) return;
  const map = entries => entries.filter(item => validAge(item.UpdateDate, now)).map(item => ({
    name: item.Name, status: operatingStatus(item.StatusEnglish),
  }));
  // This feed includes a Grooming attribute in the inventory. Treat daily grooming
  // as unknown until an explicitly timestamped daily report confirms it.
  return { observedAt: feed.LastUpdate,
    lifts: map(feed.MountainAreas.flatMap(area => area.Lifts ?? [])),
    trails: map(feed.MountainAreas.flatMap(area => area.Trails ?? [])),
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
    : config.provider === 'reportpal' ? readReportPal(raw, now) : readAlterra(raw, now);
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

export async function fetchResortOperations(resort, now = new Date(), request = fetch) {
  const config = imported[resort.id]?.operations;
  const { hour } = resortClock(resort.regionId, now);
  if (!config || hour < 5 || hour >= 16) return null;
  const response = await request(config.url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const [raw, sector] = await Promise.all([
    config.provider === 'vail' ? response.text() : response.json(), loadResortSectorTerrain(resort.id),
  ]);
  return parseResortOperations(raw, config, resort, sector, now);
}

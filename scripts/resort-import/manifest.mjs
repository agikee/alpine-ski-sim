import { datedSolarTerms } from '../../src/sim/datedSolarTerms.ts';
import { DEFAULT_FORECAST_SCENARIOS } from '../../src/sim/resorts/forecastScenarios.ts';
import { REGION_TIME_ZONES } from '../../src/sim/trailReports.ts';

const resortId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const regionId = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const text = value => typeof value === 'string' && value.trim().length > 0;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function httpsUrl(value) {
  try { return new URL(value).protocol === 'https:'; }
  catch { return false; }
}

export function timestamp(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)?$/.test(value),
    'Expected YYYY-MM-DD or a UTC timestamp');
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10), 'Invalid date or timestamp');
  return ms;
}

const tuningFields = {
  characterTag: text,
  lapseRateCPerKm: x => range(x, 0, 20),
  ridgeExposure: x => range(x, 0.1, 3),
  midElevationM: Number.isFinite,
  downhillCompassBearingDeg: x => range(x, 0, 360),
  westTrailName: text,
  eastTrailName: text,
  steepPitchName: text,
  summitZoneName: text,
  baseZoneName: text,
  hasDistantLakeVista: x => typeof x === 'boolean',
  vistaType: x => ['lake_tahoe', 'mt_yotei', 'high_sierra', 'coast_glaciers'].includes(x),
  modeledPodLabel: text,
};

function validateScenarios(overrides) {
  check(isObject(overrides), 'simulation.scenarios must be an object');
  for (const [id, override] of Object.entries(overrides)) {
    const scenario = DEFAULT_FORECAST_SCENARIOS[id];
    check(Object.hasOwn(DEFAULT_FORECAST_SCENARIOS, id) && isObject(override), 'Unknown scenario ' + id);
    for (const [field, value] of Object.entries(override)) {
      if (field === 'defaults') {
        check(isObject(value), 'Scenario defaults must be an object');
        for (const [name, val] of Object.entries(value)) {
          check(Object.hasOwn(scenario.defaults, name) && Number.isFinite(val), 'Invalid scenario default ' + name);
        }
      } else {
        check(Object.hasOwn(scenario, field) && field !== 'id' && typeof scenario[field] === typeof value &&
          (typeof value !== 'number' || Number.isFinite(value)) &&
          (field !== 'defaultSeason' || ['jan', 'feb', 'mar'].includes(value)),
        'Invalid scenario override ' + field);
      }
    }
  }
}

export function validateManifest(raw) {
  check(isObject(raw), 'Expected a resort manifest object');
  const { id, region, catalog, base, summit, map, simulation = {}, station, operations } = raw;
  check(raw.version === 1 && resortId.test(id ?? '') && typeof id === 'string', 'Expected a version 1 resort manifest and a stable kebab-case ID');
  const coordinates = point => point && range(point.lat, -85, 85) && range(point.lon, -180, 180);
  check(catalog && text(catalog.place) && text(catalog.country) &&
    Array.isArray(catalog.passes) && catalog.passes.every(pass => ['Epic', 'Ikon'].includes(pass)) &&
    (catalog.aliases === undefined || (Array.isArray(catalog.aliases) && catalog.aliases.every(text))) &&
    (catalog.localName === undefined || text(catalog.localName)) &&
    (catalog.region == null || (typeof catalog.region === 'string' && regionId.test(catalog.region))) &&
    (catalog.name === undefined || text(catalog.name)) &&
    (catalog.point === undefined || coordinates(catalog.point)), 'Invalid directory listing');
  const canonicalZone = zone => new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  if (raw.kind === 'forecast-only') {
    check(text(raw.name) && coordinates(raw.point) && !region && !map && !base && !summit && !raw.simulation && !station && !operations,
      'A forecast-only manifest requires a name and a single location');
    if (raw.timeZone !== undefined) canonicalZone(raw.timeZone);
    return raw;
  }
  check(raw.kind === undefined, 'Unknown resort manifest kind');
  check(raw.pickerOrder === undefined || (Number.isSafeInteger(raw.pickerOrder) && raw.pickerOrder >= 0), 'Invalid pickerOrder');
  for (const field of ['name', 'shortName', 'location']) check(text(raw[field]), 'Missing ' + field);
  check(region && text(region.id) && regionId.test(region.id) && text(region.name) && text(region.subLabel) && text(region.timeZone),
    'Expected a region with id, name, subLabel and timeZone');
  const zone = canonicalZone(region.timeZone);
  if (Object.hasOwn(REGION_TIME_ZONES, region.id)) {
    check(zone === canonicalZone(REGION_TIME_ZONES[region.id]), 'Time zone conflicts with existing region ' + region.id);
  }
  for (const [label, point] of Object.entries({ base, summit })) {
    check(coordinates(point) && range(point.elevationM, -100, 6500), 'Invalid ' + label + ' coordinates or elevation');
  }
  check(summit.elevationM > base.elevationM, 'Summit elevation must exceed base elevation');
  check(!raw.officialTrailMapUrl || httpsUrl(raw.officialTrailMapUrl), 'Invalid officialTrailMapUrl');
  check(!raw.officialStatusPageUrl || httpsUrl(raw.officialStatusPageUrl), 'Invalid officialStatusPageUrl');
  if (map) {
    check(Array.isArray(map.areaIds) && map.areaIds.length > 0 && new Set(map.areaIds).size === map.areaIds.length &&
      map.areaIds.every(key => typeof key === 'string' && /^(node|way|relation|skimap)\/[1-9]\d*$/.test(key)), 'Expected OpenStreetMap or Skimap.org area IDs');
    check(!map.coverageFile || (text(map.coverageFile) && !map.coverageFile.split('/').includes('..') && !map.coverageFile.startsWith('/')),
      'coverageFile must be a repository-relative path');
    check(!map.defaultArea || text(map.defaultArea), 'Invalid defaultArea');
    if (map.defaultLiftId || map.defaultRunId) {
      check(text(map.defaultLiftId) && text(map.defaultRunId) && !map.coverageFile && !map.existingSector,
        'Explicit default area requires both a lift ID and a run ID with no competing sector source');
    }
    check(map.existingSector === undefined || typeof map.existingSector === 'boolean', 'Invalid existingSector');
  }
  check(isObject(simulation), 'simulation must be an object');
  for (const [key, value] of Object.entries(simulation)) {
    if (key === 'scenarios') validateScenarios(value);
    else check(Object.hasOwn(tuningFields, key) && tuningFields[key](value), 'Invalid simulation field ' + key);
  }
  if (simulation.midElevationM !== undefined) {
    check(range(simulation.midElevationM, base.elevationM, summit.elevationM), 'Mid elevation must lie inside the vertical range');
  }
  if (station) {
    check(['JMA', 'BC Snow Survey', 'CDEC', 'SNOTEL'].includes(station.provider) && /^[a-z\d:-]+$/i.test(station.id ?? '') &&
      text(station.name) && range(station.elevationM, -100, 6500) && (station.temperature === true || station.depth === true) &&
      [station.temperature, station.depth].every(metric => metric === undefined || typeof metric === 'boolean') &&
      (station.utcOffsetHours === undefined || (Number.isSafeInteger(station.utcOffsetHours) && station.utcOffsetHours >= -12 && station.utcOffsetHours <= 14)) &&
      (station.durCode === undefined || (station.provider === 'CDEC' && ['H', 'E'].includes(station.durCode))), 'Invalid validation station');
  }
  if (operations) {
    const liftAliases = Object.values(operations.liftAliases ?? {});
    const trailAliases = Object.values(operations.trailAliases ?? {});
    check(['vail', 'alterra', 'reportpal', 'copper', 'rcr', 'aspen', 'rusutsu', 'yukiyama'].includes(operations.provider) && httpsUrl(operations.url) &&
      (operations.provider === 'aspen' ? httpsUrl(operations.inventoryUrl) : operations.inventoryUrl === undefined) &&
      (operations.statusPageUrl === undefined || httpsUrl(operations.statusPageUrl)) &&
      (operations.area === undefined || text(operations.area)) &&
      (operations.resortName === undefined || (operations.provider === 'alterra' && text(operations.resortName))) &&
      (operations.areaNames === undefined || (operations.provider === 'reportpal' && Array.isArray(operations.areaNames) &&
        operations.areaNames.length > 0 && operations.areaNames.every(text))) &&
      (operations.provider === 'yukiyama' ? Array.isArray(operations.areaIds) && operations.areaIds.length > 0 &&
        operations.areaIds.every(id => Number.isSafeInteger(id) && id > 0) : operations.areaIds === undefined) &&
      (operations.pollUntilHour === undefined || (Number.isSafeInteger(operations.pollUntilHour) &&
        operations.pollUntilHour >= 17 && operations.pollUntilHour <= 23)) &&
      liftAliases.every(text) && trailAliases.every(names => Array.isArray(names) && names.length && names.every(text)),
    'Invalid operations provider or aliases');
  }
  return raw;
}

export function directoryRow(manifest) {
  const { id, name, catalog, base, region } = manifest;
  const { point = manifest.point ?? base, name: catalogName = name, region: catalogRegion, ...listing } = catalog;
  return { ...listing, id, name: catalogName, lat: point.lat, lon: point.lon,
    region: catalogRegion === null ? undefined : catalogRegion ?? region?.id };
}

export function profileFromManifest(manifest, sector) {
  const { id, name, shortName, location, region, base, summit, simulation, officialTrailMapUrl, station } = manifest;
  const utcOffsetHours = region.id === 'bc_coast' ? -8 : regionUtcOffset(region);
  const westTrailName = sector?.trails[0]?.name ?? 'West side';
  return {
    id, name, shortName, region: location, regionId: region.id, latitudeDeg: base.lat, longitudeDeg: base.lon, utcOffsetHours,
    ...((base.lat !== summit.lat || base.lon !== summit.lon) && {
      forecastPoints: { base: { lat: base.lat, lon: base.lon }, summit: { lat: summit.lat, lon: summit.lon } },
    }),
    baseElevationM: base.elevationM, midElevationM: Math.round((base.elevationM + summit.elevationM) / 2), summitElevationM: summit.elevationM,
    officialTrailMapUrl, downhillCompassBearingDeg: sector?.bearingDeg ?? 180,
    westTrailName, eastTrailName: sector?.trails[1]?.name ?? 'East side', steepPitchName: westTrailName,
    summitZoneName: 'Summit', baseZoneName: 'Base', modeledPodLabel: sector?.podName,
    ...(station?.provider === 'SNOTEL' && {
      snotelTriplet: station.id,
      snotelName: station.name,
      snotelElevationM: station.elevationM,
      ...(station.utcOffsetHours !== undefined && { snotelUtcOffsetHours: station.utcOffsetHours }),
    }),
    ...simulation,
  };
}

function regionUtcOffset(region) {
  const known = datedSolarTerms('2026-01-15', region.id);
  if (Object.hasOwn(REGION_TIME_ZONES, region.id)) return known.utcOffsetHours;
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: region.timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(Date.UTC(2026, 0, 15, 12))).find(part => part.type === 'timeZoneName').value;
  const match = zone.match(/^GMT([+-])(\d\d):(\d\d)$/);
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) + Number(match[3]) / 60) : 0;
}

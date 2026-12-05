import type { LinkedLiftRideSource } from '../liftTiming.ts';
import type { AtlasOperations, AtlasOperatingStatus } from '../forecastTrust.ts';

// Local metres east and south of the north-west origin. Optional height is metres ASL.
export type MapPoint = [number, number, number?];
export interface NetworkFeature {
  id: string;
  name: string;
  label?: string;
  aliases?: string[];
  rideSeconds?: number;
  rideTimeSource?: 'map';
  recordedRideUrl?: string;
  publishedRideUrl?: string;
  nominalRideUrl?: string;
  ref: string;
  kind: 'run' | 'park' | 'lift';
  grade: string;
  ratingSource?: string;
  geometrySource?: string;
  operatorMatched?: boolean;
  area: boolean;
  paths: MapPoint[][];
}
export interface NetworkArea {
  name: string;
  liftId: string;
  runId: string;
  returnToLift?: true;
  descent?: { id: string; name: string; sections: NetworkSection[] };
}
export interface NetworkSection { runId: string; stationAccess?: true; from?: [number, number]; to?: [number, number] }
export interface NetworkCourse {
  runId: string;
  liftId: string;
  name: string;
  finish: string;
  limit: string;
  publishedMeters: number;
  overviewMeters?: number;
  namedSectionCount?: number;
  source: string;
  mapSource: string;
  sections: {runId: string; label: string; source: string}[];
}
export interface NetworkTransfer {
  id: string;
  name: string;
  source: string;
  fromLiftId: string;
  toLiftId: string;
  sections: NetworkSection[];
}
interface NetworkTransferGap {
  name: string;
  fromLiftId: string;
  toLiftId: string;
  evidenceNeeded: string;
}
interface NetworkTransferNotice {
  text: string;
  source: string;
  itineraryId?: string;
  gaps?: NetworkTransferGap[];
}
export interface OperatorPiste {
  name: string;
  localName: string;
  level: string;
  lengthM: number;
  dropM?: number;
  sections: string[];
  servingLiftIds?: string[];
}
export interface ResortNetwork {
  operatorSurvey?: { checked: string; source: string; guide: string; pistes: OperatorPiste[] };
  resortId: string;
  snapshot: string;
  origin: [number, number];
  metersPerDegreeLon: number;
  size: [number, number];
  features: NetworkFeature[];
  listings: Array<['run' | 'lift', string, string]>;
  sources: string[];
  terrainSource?: { url: string; name: string };
  areas?: NetworkArea[];
  courses?: NetworkCourse[];
  defaultArea?: string;
  transfers?: NetworkTransfer[];
  transferNotice?: NetworkTransferNotice;
}
export function unavailableItinerary(network: ResortNetwork, id: string): NetworkTransferNotice | undefined {
  const notice = network.transferNotice;
  return notice?.itineraryId === id && notice.gaps?.length ? notice : undefined;
}
export interface NetworkEntry {
  name: string;
  kind: 'run' | 'lift';
  aliases: Set<string>;
  zones: Set<string>;
  features: NetworkFeature[];
  listed: boolean;
}
export const mapNameKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function routeNames(feature: NetworkFeature) {
  return feature.name.split(/,\s*/).map(name => name.trim()).filter(Boolean);
}
export function displayName(f: NetworkFeature) {
  if (f.label) return f.label;
  const names = routeNames(f);
  const translated = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(f.name);
  const label = translated ? names.find(n => /^[\x20-\x7e]+$/.test(n)) || names[0] : f.name;
  return label || f.ref || ('Unnamed ' + (f.grade && f.kind === 'lift' ? f.grade.replaceAll('_', ' ') : f.kind));
}

/** Follow the vertices in 3D when all heights are available. Keep plan distance explicit otherwise. */
export function measureMapLine(points: MapPoint[], terrain?: NetworkTerrain) {
  const height = (p: MapPoint) => p[2] ?? terrain?.height(p[0], p[1]);
  const hasHeights = !!terrain || points.every(p => p[2] !== undefined);
  let lengthM = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    lengthM += Math.hypot(b[0] - a[0], b[1] - a[1], hasHeights ? height(b)! - height(a)! : 0);
  }
  const start = points.length ? height(points[0]) : undefined;
  const end = points.length ? height(points[points.length - 1]) : undefined;
  return { lengthM, hasHeights, dropM: start === undefined || end === undefined ? undefined : Math.abs(start - end) };
}

/** Boarding cable length from the mapped plan line and terminal rise. */
export function liftCableMeters(points: MapPoint[], terrain?: NetworkTerrain): number {
  if (points.length < 2) return 0;
  let horizontalM = 0;
  for (let i = 1; i < points.length; i++) {
    horizontalM += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  const height = ([x, y, z]: MapPoint) => terrain ? Math.round(terrain.height(x, y)) : z;
  const base = height(points[0]), summit = height(points.at(-1)!);
  return Math.hypot(horizontalM, base !== undefined && summit !== undefined ? summit - base : 0);
}

export function linkedLiftRide(feature: NetworkFeature): { source: LinkedLiftRideSource; url: string } | undefined {
  const { recordedRideUrl, publishedRideUrl, nominalRideUrl } = feature;
  if (recordedRideUrl?.startsWith('https://')) return { source: 'recorded', url: recordedRideUrl };
  if (publishedRideUrl?.startsWith('https://')) return { source: 'published', url: publishedRideUrl };
  if (nominalRideUrl?.startsWith('https://')) return { source: 'nominal', url: nominalRideUrl };
}

export function describeMapLine(feature: NetworkFeature, terrain?: NetworkTerrain) {
  if (feature.area) return 'Mapped area';
  const {lengthM, hasHeights, dropM} = measureMapLine(feature.paths[0], terrain);
  const distance = (lengthM / 1000).toFixed(2) + (hasHeights ? ' km mapped' : ' km on map');
  return dropM === undefined ? distance : distance + ' · ' + Math.round(dropM) + ' m vertical';
}

export function networkDirectory(network: ResortNetwork): NetworkEntry[] {
  const entries: NetworkEntry[] = [];
  const named = new Map<string, NetworkEntry>();
  const byAlias = new Map<string, Set<NetworkEntry>>();
  const key = (kind: string, name: string) => kind + '/' + mapNameKey(name);
  function add(name: string, kind: 'run' | 'lift', hasName = true) {
    const existing = hasName ? named.get(key(kind, name)) : undefined;
    if (existing) return existing;
    const entry: NetworkEntry = { name, kind, aliases: new Set(), zones: new Set(), features: [], listed: false };
    if (hasName) named.set(key(kind, name), entry);
    entries.push(entry);
    return entry;
  }
  const pisteByName = new Map(network.operatorSurvey?.pistes.map(p => [mapNameKey(p.name), p]));
  const surveyed = new Set(network.operatorSurvey?.pistes.flatMap(p => p.sections));
  for (const f of network.features) {
    const kind = f.kind === 'lift' ? 'lift' : 'run';
    const names = routeNames(f);
    // North American features can belong to several signed routes. Japanese exports
    // also supply Japanese and English labels for the same feature.
    const translated = network.resortId.endsWith('-jp') || surveyed.has(f.id);
    const labels = translated || !names.length ? [displayName(f)] : names;
    for (const label of new Set(labels)) {
      const entry = add(label, kind, !!(f.label || f.name || f.ref));
      if (!entry.features.includes(f)) entry.features.push(f);
      const aliases = translated ? [f.label, ...names, f.ref] : f.name || f.ref ? [label] : [];
      for (const alias of [...aliases, ...(f.aliases ?? [])].filter((value): value is string => !!value)) {
        entry.aliases.add(alias);
        const aliasKey = key(kind, alias);
        const matches = byAlias.get(aliasKey) ?? new Set<NetworkEntry>();
        matches.add(entry); byAlias.set(aliasKey, matches);
      }
    }
  }
  const unmappedPistes = new Map<string, NetworkEntry>();
  for (const [kind, name, zone] of network.listings) {
    const alias = byAlias.get(key(kind, name));
    const piste = kind === 'run' ? pisteByName.get(mapNameKey(name)) : undefined;
    const entry = piste && !piste.sections.length ? unmappedPistes.get(piste.name) ?? add(name, kind, false) :
      named.get(key(kind, name)) ?? (alias?.size === 1 ? [...alias][0] : add(name, kind));
    if (piste) {
      entry.aliases.add(piste.localName);
      if (!piste.sections.length) unmappedPistes.set(piste.name, entry);
    }
    entry.aliases.add(name); entry.listed = true;
    if (zone) entry.zones.add(zone);
  }
  return entries.sort((a, b) => Number(!a.aliases.size) - Number(!b.aliases.size) || a.name.localeCompare(b.name));
}

export function matchAtlasOperations(entries: NetworkEntry[], operations: AtlasOperations | undefined) {
  const matched = new Map<NetworkEntry, AtlasOperatingStatus>();
  if (!operations) return matched;
  const byName = new Map<string, NetworkEntry | undefined>();
  for (const entry of entries) {
    if (!entry.aliases.size) continue;
    for (const name of new Set([entry.name, ...entry.aliases].map(mapNameKey).filter(Boolean))) {
      const key = `${entry.kind}/${name}`;
      byName.set(key, byName.has(key) ? undefined : entry);
    }
  }
  const conflicting = new Set<NetworkEntry>();
  for (const kind of ['run', 'lift'] as const) {
    const statuses = kind === 'run' ? operations.trails : operations.lifts;
    for (const [name, status] of Object.entries(statuses ?? {})) {
      if (!['open', 'closed', 'hold', 'scheduled'].includes(status)) continue;
      const entry = byName.get(`${kind}/${name}`);
      if (!entry || conflicting.has(entry)) continue;
      const previous = matched.get(entry);
      if (previous && previous !== status) {
        conflicting.add(entry);
        matched.delete(entry);
      } else matched.set(entry, status);
    }
  }
  return matched;
}

export class NetworkTerrain {
  private readonly heights: Int16Array;
  readonly cols: number;
  readonly rows: number;
  readonly step: number;
  readonly margin: number;

  constructor(cols: number, rows: number, step: number, margin: number, encoded: string) {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    if (bytes.length !== cols * rows * 2) throw new Error('Incomplete elevation grid');
    this.cols = cols;
    this.rows = rows;
    this.step = step;
    this.margin = margin;
    const view = new DataView(bytes.buffer);
    this.heights = Int16Array.from({ length: cols * rows }, (_, i) => view.getInt16(i * 2, true));
  }
  height(x: number, y: number): number {
    const xx = Math.max(0, Math.min(this.cols - 1, (x + this.margin) / this.step));
    const yy = Math.max(0, Math.min(this.rows - 1, (y + this.margin) / this.step));
    const i = Math.min(Math.floor(xx), this.cols - 2), j = Math.min(Math.floor(yy), this.rows - 2);
    const h = this.heights, k = j * this.cols + i;
    const top = h[k] + (xx - i) * (h[k + 1] - h[k]);
    const bottom = h[k + this.cols] + (xx - i) * (h[k + this.cols + 1] - h[k + this.cols]);
    return top + (yy - j) * (bottom - top);
  }
}
const networkCache = new Map<string, ResortNetwork>();
const terrainCache = new Map<string, NetworkTerrain>();
const networkInFlight = new Map<string, Promise<ResortNetwork>>();
const terrainInFlight = new Map<string, Promise<NetworkTerrain>>();

export function clearNetworkCache(): void {
  networkCache.clear();
  terrainCache.clear();
  networkInFlight.clear();
  terrainInFlight.clear();
}

async function readJson(path: string) {
  const response = await fetch('/resort-networks/' + path + '.json', { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Map unavailable');
  return response.json();
}
export async function loadNetwork(id: string): Promise<ResortNetwork> {
  const cached = networkCache.get(id);
  if (cached) return cached;
  const pending = networkInFlight.get(id);
  if (pending) return pending;
  const job = (async () => {
    const data = await readJson(id);
    if (data.resortId !== id || !data.features?.length || !Array.isArray(data.listings)) throw new Error('Invalid resort map');
    networkCache.set(id, data);
    return data as ResortNetwork;
  })();
  networkInFlight.set(id, job);
  void job.catch(() => undefined).finally(() => {
    if (networkInFlight.get(id) === job) networkInFlight.delete(id);
  });
  return job;
}
export async function loadNetworkTerrain(network: ResortNetwork) {
  const key = `${network.resortId}:${network.origin[0]},${network.origin[1]}`;
  const cached = terrainCache.get(key);
  if (cached) return cached;
  const pending = terrainInFlight.get(key);
  if (pending) return pending;
  const job = (async () => {
    const data = await readJson('terrain/' + network.resortId);
    const { origin, cols, rows, step, margin } = data;
    if (!Array.isArray(origin) || origin.length !== 2 || !origin.every((value, i) => value === network.origin[i]))
      throw new Error('Terrain origin mismatch');
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2 || cols * rows > 10_000_000 ||
        !Number.isFinite(step) || step <= 0 || !Number.isFinite(margin) || margin < 0 ||
        (cols-1)*step < network.size[0]+margin || (rows-1)*step < network.size[1]+margin)
      throw new Error('Terrain grid does not cover this resort');
    const terrain = new NetworkTerrain(data.cols, data.rows, data.step, data.margin, data.elevations);
    terrainCache.set(key, terrain);
    return terrain;
  })();
  terrainInFlight.set(key, job);
  void job.catch(() => undefined).finally(() => {
    if (terrainInFlight.get(key) === job) terrainInFlight.delete(key);
  });
  return job;
}

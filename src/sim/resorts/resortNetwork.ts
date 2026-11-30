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
export interface ResortNetwork {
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
  for (const f of network.features) {
    const kind = f.kind === 'lift' ? 'lift' : 'run';
    const names = routeNames(f);
    // North American features can belong to several signed routes. Japanese exports
    // also supply Japanese and English labels for the same feature.
    const translated = network.resortId.endsWith('-jp');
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
  for (const [kind, name, zone] of network.listings) {
    const alias = byAlias.get(key(kind, name));
    const entry = named.get(key(kind, name)) ?? (alias?.size === 1 ? [...alias][0] : add(name, kind));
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
async function readJson(path: string) {
  const response = await fetch('/resort-networks/' + path + '.json');
  if (!response.ok) throw new Error('Map unavailable');
  return response.json();
}
export async function loadNetwork(id: string): Promise<ResortNetwork> {
  const data = await readJson(id);
  if (data.resortId !== id || !data.features?.length || !Array.isArray(data.listings)) throw new Error('Invalid resort map');
  return data;
}
export async function loadNetworkTerrain(network: ResortNetwork) {
  const data = await readJson('terrain/' + network.resortId);
  if (!data.origin?.every((value: number, i: number) => value === network.origin[i])) throw new Error('Terrain origin mismatch');
  return new NetworkTerrain(data.cols, data.rows, data.step, data.margin, data.elevations);
}

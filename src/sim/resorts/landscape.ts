import type { BakedSectorSpec } from './sectorTypes.ts';
import { mapNameKey, type NetworkFeature, type NetworkTerrain, type ResortNetwork } from './resortNetwork.ts';

export interface SectorRegistration {
  east: number;
  south: number;
  ground: number;
  localX: number;
  localY: number;
  localZ: number;
  angle: number;
  scale: number;
}

// Register the terrain against both terminals. An older hand-built sector's query
// bbox is not necessarily the footprint of its rotated elevation grid.
export function registerLandscape(network: ResortNetwork, terrain: NetworkTerrain, spec: BakedSectorSpec,
  baseY: number): SectorRegistration | undefined {
  if (network.resortId !== spec.resortId) return;
  const angle = spec.bearingDeg * Math.PI / 180;
  const scale = spec.worldUnitsPerMeter;
  const c = -Math.cos(angle), s = Math.sin(angle);
  const [south, west, north, east] = spec.bbox;
  const cx = ((west + east) / 2 - network.origin[0]) * network.metersPerDegreeLon;
  const cz = (network.origin[1] - (south + north) / 2) * 111195;
  const { lift } = spec;
  // Network sectors use an exactly centred rotated bbox. Legacy sectors retain
  // their OSM way name and rounded scale/bearing instead.
  const exact = !!spec.networkElevation;
  const candidates = [];
  for (const f of network.features) {
    if (f.kind !== 'lift' || f.area || (lift.sourceId && lift.sourceId !== f.id)) continue;
    if (!exact) {
      const key = mapNameKey(lift.name);
      const names = [f.name, f.label, f.ref, ...(f.aliases ?? []), ...f.name.split(', ')];
      const liftCodes = lift.name.split(/\s+/).filter(word => /^[A-Za-z]+\d+$/.test(word)).map(mapNameKey);
      if (!names.some(name => name && (mapNameKey(name) === key || liftCodes.includes(mapNameKey(name))))) continue;
      if (!f.paths[0]?.some(([x, z]) => {
        const lon = network.origin[0] + x / network.metersPerDegreeLon, lat = network.origin[1] - z / 111195;
        return lon >= west && lon <= east && lat >= south && lat <= north;
      })) continue;
    }
    const path = f.paths[0];
    if (!path?.length) continue;
    const first = path[0], last = path[path.length - 1];
    const [bottom, top] = terrain.height(first[0], first[1]) < terrain.height(last[0], last[1]) ? [first, last] : [last, first];
    const ex = top[0] - bottom[0], sz = top[1] - bottom[1];
    const dx = (c * ex - s * sz) * scale, dz = (s * ex + c * sz) * scale;
    if (Math.hypot(dx - lift.summitX + lift.baseX, dz - lift.summitZ + lift.baseZ) / scale > (exact ? 2 : 12)) continue;
    if (exact && Math.hypot((c * (bottom[0]-cx) - s * (bottom[1]-cz)) * scale - lift.baseX,
      (s * (bottom[0]-cx) + c * (bottom[1]-cz)) * scale - lift.baseZ) / scale > 2) continue;
    candidates.push({ east: bottom[0], south: bottom[1], ground: terrain.height(bottom[0], bottom[1]),
      localX: lift.baseX, localY: baseY, localZ: lift.baseZ, angle, scale });
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

// Distance to a mapped segment in the original east/south metre coordinates.
export function nearestMappedLine(features: NetworkFeature[], x: number, z: number, radius: number) {
  let best: NetworkFeature | undefined, limit = radius * radius;
  for (const feature of features) {
    if (feature.area) continue;
    for (const path of feature.paths) {
      for (let i = 1; i < path.length; i++) {
        const a = path[i-1], b = path[i], dx = b[0]-a[0], dz = b[1]-a[1];
        const t = Math.min(1, Math.max(0, ((x-a[0])*dx + (z-a[1])*dz) / (dx*dx + dz*dz || 1)));
        const d = (x-a[0]-t*dx)**2 + (z-a[1]-t*dz)**2;
        if (d < limit) { best = feature; limit = d; }
      }
    }
  }
  return best;
}

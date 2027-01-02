import { formatDisplaySectorName } from './resorts/displayNames.ts';
import { canModel } from './resorts/networkSector.ts';
import { displayName, mapNameKey, type NetworkFeature, type NetworkTerrain, type ResortNetwork } from './resorts/resortNetwork.ts';
import type { MountainConditionsSnapshot } from './MountainConditionsEngine.ts';
import type { CompassOctant } from './types.ts';

export type ZoneWindStatus = 'sheltered' | 'moderate' | 'exposed';
export type ZoneSurfaceLabel = 'Powder' | 'Corduroy' | 'Spring corn' | 'Soft / slush' | 'Firm';

export interface MountainZoneComparisonItem {
  liftId: string;
  name: string;
  baseElevM: number;
  topElevM: number;
  verticalDropM: number;
  aspect: CompassOctant;
  bandTag: 'Upper' | 'Mid' | 'Lower';
  tempC: number;
  windKmh: number;
  windStatus: ZoneWindStatus;
  surfaceLabel: ZoneSurfaceLabel;
  surfaceTier: 'good' | 'warn' | 'low';
  zoneScore: number;
  whyTag: string;
  isRecommended: boolean;
  isVerifiedArea: boolean;
}

const OCTANTS: readonly CompassOctant[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function bearingToOctant(dx: number, dySouth: number): CompassOctant {
  // Network coordinates: +X = East, +Y = South, so North is -Y.
  const rad = Math.atan2(dx, -dySouth);
  const deg = ((rad * 180) / Math.PI + 360) % 360;
  return OCTANTS[Math.round(deg / 45) % 8];
}

interface LiftZoneCandidate {
  lift: NetworkFeature;
  name: string;
  nameKey: string;
  baseElevM: number;
  topElevM: number;
  verticalDropM: number;
  midX: number;
  midY: number;
  aspect: CompassOctant;
  isVerifiedArea: boolean;
}

function extractLiftCandidate(
  lift: NetworkFeature,
  terrain: NetworkTerrain,
  verifiedLiftIds: Set<string>,
): LiftZoneCandidate | null {
  const line = lift.paths?.[0];
  if (!line || line.length < 2) return null;
  const p0 = line[0];
  const p1 = line[line.length - 1];
  const z0 = typeof p0[2] === 'number' && Number.isFinite(p0[2]) ? p0[2] : terrain.height(p0[0], p0[1]);
  const z1 = typeof p1[2] === 'number' && Number.isFinite(p1[2]) ? p1[2] : terrain.height(p1[0], p1[1]);
  if (!Number.isFinite(z0) || !Number.isFinite(z1)) return null;

  const topPt = z1 >= z0 ? p1 : p0;
  const botPt = z1 >= z0 ? p0 : p1;
  const topElevM = Math.round(Math.max(z0, z1));
  const baseElevM = Math.round(Math.min(z0, z1));
  const verticalDropM = topElevM - baseElevM;
  if (verticalDropM < 45) return null;

  const rawName = (lift.name || lift.ref || '').trim();
  if (!rawName) return null;
  const cleanName = formatDisplaySectorName(displayName(lift));
  if (!cleanName || /^unnamed/i.test(cleanName)) return null;

  // Slope faces from top down toward bottom
  const aspect = bearingToOctant(botPt[0] - topPt[0], botPt[1] - topPt[1]);

  return {
    lift,
    name: cleanName,
    nameKey: mapNameKey(cleanName),
    baseElevM,
    topElevM,
    verticalDropM,
    midX: 0.5 * (p0[0] + p1[0]),
    midY: 0.5 * (p0[1] + p1[1]),
    aspect,
    isVerifiedArea: verifiedLiftIds.has(lift.id),
  };
}

function interpolateElevTemp(elevM: number, snap: MountainConditionsSnapshot): number {
  const { baseElevationM, midElevationM, summitElevationM } = snap.resort;
  const { baseTempC, midTempC, summitTempC } = snap.currentPoint;
  if (elevM <= baseElevationM) {
    const lapse = (midTempC - baseTempC) / Math.max(80, midElevationM - baseElevationM);
    return baseTempC + lapse * (elevM - baseElevationM);
  }
  if (elevM <= midElevationM) {
    const t = (elevM - baseElevationM) / Math.max(1, midElevationM - baseElevationM);
    return baseTempC + t * (midTempC - baseTempC);
  }
  if (elevM <= summitElevationM) {
    const t = (elevM - midElevationM) / Math.max(1, summitElevationM - midElevationM);
    return midTempC + t * (summitTempC - midTempC);
  }
  const lapse = (summitTempC - midTempC) / Math.max(80, summitElevationM - midElevationM);
  return summitTempC + lapse * (elevM - summitElevationM);
}

/**
 * Selects up to `maxZones` diverse, modelable lift zones across a resort's real network
 * and scores each zone's live temperature, wind exposure, snow surface, and shelter
 * against the active weather snapshot so skiers can choose the best side of the mountain.
 */
export function computeMountainZones(
  network: ResortNetwork,
  terrain: NetworkTerrain,
  snap: MountainConditionsSnapshot,
  maxZones = 5,
): MountainZoneComparisonItem[] {
  const verifiedLiftIds = new Set((network.areas ?? []).map((a) => a.liftId));
  const rawCandidates: LiftZoneCandidate[] = [];
  for (const f of network.features) {
    if (f.kind !== 'lift' || !canModel(f)) continue;
    const cand = extractLiftCandidate(f, terrain, verifiedLiftIds);
    if (cand) rawCandidates.push(cand);
  }
  if (rawCandidates.length < 2) return [];

  // Prefer substantial lifts (>= 85m vertical) when at least 2 exist
  const substantial = rawCandidates.filter((c) => c.verticalDropM >= 85 || c.isVerifiedArea);
  const pool = substantial.length >= 2 ? substantial : rawCandidates;

  // Deduplicate same-name lifts (keep the highest-drop one)
  const byName = new Map<string, LiftZoneCandidate>();
  for (const c of pool) {
    const prev = byName.get(c.nameKey);
    if (
      !prev ||
      Number(c.isVerifiedArea) > Number(prev.isVerifiedArea) ||
      (c.isVerifiedArea === prev.isVerifiedArea && c.verticalDropM > prev.verticalDropM)
    ) {
      byName.set(c.nameKey, c);
    }
  }
  const unique = [...byName.values()].sort(
    (a, b) =>
      Number(b.isVerifiedArea) - Number(a.isVerifiedArea) ||
      b.verticalDropM - a.verticalDropM ||
      b.topElevM - a.topElevM,
  );
  if (unique.length < 2) return [];

  // Pick up to `maxZones` maximizing spatial + elevation diversity while keeping top drops
  const selected: LiftZoneCandidate[] = [];
  const minDist = 260;

  // First include verified areas up to maxZones - 1 if other higher/lower lifts exist
  for (const c of unique) {
    if (selected.length >= maxZones) break;
    if (!c.isVerifiedArea) continue;
    selected.push(c);
  }

  // Ensure highest summit zone and a lower/mid sheltered zone are represented when distinct
  const byTopDesc = [...unique].sort((a, b) => b.topElevM - a.topElevM || b.verticalDropM - a.verticalDropM);
  const byBaseAsc = [...unique].sort((a, b) => a.baseElevM - b.baseElevM || b.verticalDropM - a.verticalDropM);
  const tryAdd = (c: LiftZoneCandidate | undefined, relaxDist = false): void => {
    if (!c || selected.length >= maxZones) return;
    if (selected.some((s) => s.lift.id === c.lift.id)) return;
    if (
      !relaxDist &&
      selected.some((s) => Math.hypot(s.midX - c.midX, s.midY - c.midY) < minDist && Math.abs(s.topElevM - c.topElevM) < 90)
    ) {
      return;
    }
    selected.push(c);
  };

  tryAdd(byTopDesc[0]);
  tryAdd(byBaseAsc.find((c) => c.verticalDropM >= 120) ?? byBaseAsc[0]);
  for (const c of unique) {
    if (selected.length >= maxZones) break;
    tryAdd(c, false);
  }
  if (selected.length < Math.min(maxZones, unique.length)) {
    for (const c of unique) {
      if (selected.length >= maxZones) break;
      tryAdd(c, true);
    }
  }
  if (selected.length < 2) return [];

  const minResortM = Math.min(snap.resort.baseElevationM, ...selected.map((s) => s.baseElevM));
  const maxResortM = Math.max(snap.resort.summitElevationM, ...selected.map((s) => s.topElevM));
  const elevSpanM = Math.max(120, maxResortM - minResortM);
  const summitWindKmh = snap.currentPoint.summitWindKmh;
  const freshCm = snap.overrides.overnightFreshCm;
  const freezeM = snap.currentPoint.freezingLevelM;
  const isAfternoon = snap.selectedHour >= 13;
  const isNorthHemisphere = snap.resort.latitudeDeg >= 0;

  const items: MountainZoneComparisonItem[] = selected.map((c) => {
    const midElevM = Math.round(0.5 * (c.baseElevM + c.topElevM));
    const elevFrac = clamp((midElevM - minResortM) / elevSpanM, 0, 1);
    const topFrac = clamp((c.topElevM - minResortM) / elevSpanM, 0, 1);
    const bandTag: 'Upper' | 'Mid' | 'Lower' =
      elevFrac >= 0.64 ? 'Upper' : elevFrac >= 0.34 ? 'Mid' : 'Lower';

    // Solar aspect temperature nudge on sunny days
    const sunnyFactor = clamp(1 - snap.currentPoint.cloudCover * 0.85, 0.1, 1);
    const sunFacing = isNorthHemisphere
      ? c.aspect === 'S' || c.aspect === 'SE' || c.aspect === 'SW'
      : c.aspect === 'N' || c.aspect === 'NE' || c.aspect === 'NW';
    const shadeFacing = isNorthHemisphere
      ? c.aspect === 'N' || c.aspect === 'NE' || c.aspect === 'NW'
      : c.aspect === 'S' || c.aspect === 'SE' || c.aspect === 'SW';
    const aspectTempDelta = sunFacing ? 1.2 * sunnyFactor : shadeFacing ? -0.9 * sunnyFactor : 0;
    const tempC = Math.round((interpolateElevTemp(midElevM, snap) + aspectTempDelta) * 10) / 10;

    // Wind scales strongly with elevation exposure (summit ridge 100%, mid trees ~65%, lower ~42%)
    const exposureFactor = 0.38 + 0.62 * Math.pow(topFrac, 1.15);
    const windKmh = Math.round(summitWindKmh * exposureFactor);
    const windStatus: ZoneWindStatus =
      windKmh >= 54 ? 'exposed' : windKmh >= 34 ? 'moderate' : 'sheltered';

    // Surface classification by zone elevation vs freezing level + fresh snow + time of day
    const rainAtZone = (snap.currentPoint.rainMmHr ?? 0) > 0.3 && midElevM < freezeM + 80;
    const elevFreshCm = freshCm * (0.65 + 0.55 * elevFrac);
    let surfaceLabel: ZoneSurfaceLabel;
    let surfaceTier: 'good' | 'warn' | 'low';
    let surfaceBaseScore: number;

    if (rainAtZone || tempC >= 4.2) {
      surfaceLabel = 'Soft / slush';
      surfaceTier = rainAtZone ? 'low' : 'warn';
      surfaceBaseScore = rainAtZone ? 4.4 : 6.0;
    } else if (tempC >= 1.2 && (isAfternoon || sunnyFactor > 0.45)) {
      surfaceLabel = 'Spring corn';
      surfaceTier = tempC <= 3.2 ? 'good' : 'warn';
      surfaceBaseScore = tempC <= 3.2 ? 7.8 : 6.8;
    } else if (elevFreshCm >= 9 && tempC <= 0.5) {
      surfaceLabel = 'Powder';
      surfaceTier = 'good';
      surfaceBaseScore = clamp(8.4 + Math.min(1.2, (elevFreshCm - 9) * 0.045), 8.4, 9.6);
    } else if (tempC <= -12 && elevFreshCm < 2) {
      surfaceLabel = 'Firm';
      surfaceTier = 'warn';
      surfaceBaseScore = 7.0;
    } else if (tempC <= 1.2 && midElevM >= freezeM - 100) {
      surfaceLabel = 'Corduroy';
      surfaceTier = 'good';
      surfaceBaseScore = 8.2 + (shadeFacing && isAfternoon ? 0.3 : 0);
    } else {
      surfaceLabel = 'Soft / slush';
      surfaceTier = 'warn';
      surfaceBaseScore = 6.5;
    }

    // Wind penalty (heavy above 50 km/h) + vertical drop bonus
    const windPenalty =
      windKmh >= 68 ? 2.6 : windKmh >= 54 ? 1.5 : windKmh >= 40 ? 0.65 : windKmh >= 28 ? 0.2 : 0;
    const vertBonus = clamp((c.verticalDropM - 180) / 700, -0.25, 0.55);
    const zoneScore = Math.round(clamp(surfaceBaseScore - windPenalty + vertBonus, 2.0, 9.9) * 10) / 10;

    let whyTag: string;
    if (summitWindKmh >= 48 && windStatus === 'sheltered') {
      whyTag = 'Sheltered from summit wind';
    } else if (windStatus === 'exposed') {
      whyTag = 'Wind-exposed upper lift';
    } else if (rainAtZone) {
      whyTag = 'Below snow line';
    } else if (midElevM > freezeM + 120 && snap.currentPoint.baseTempC > 1.5) {
      whyTag = 'Stays colder above freeze line';
    } else if (surfaceLabel === 'Powder') {
      whyTag = shadeFacing ? 'Shaded cold powder' : 'Deepest upper snow';
    } else if (surfaceLabel === 'Spring corn') {
      whyTag = sunFacing ? 'Sun-softened corn' : 'Mild mid-day snow';
    } else if (c.verticalDropM >= 380) {
      whyTag = 'Long vertical lap';
    } else {
      whyTag = bandTag === 'Upper' ? 'Cold upper groomers' : bandTag === 'Lower' ? 'Sheltered lower cruising' : 'Balanced mid-mountain snow';
    }

    return {
      liftId: c.lift.id,
      name: c.name,
      baseElevM: c.baseElevM,
      topElevM: c.topElevM,
      verticalDropM: c.verticalDropM,
      aspect: c.aspect,
      bandTag,
      tempC,
      windKmh,
      windStatus,
      surfaceLabel,
      surfaceTier,
      zoneScore,
      whyTag,
      isRecommended: false,
      isVerifiedArea: c.isVerifiedArea,
    };
  });

  items.sort((a, b) => b.zoneScore - a.zoneScore || b.verticalDropM - a.verticalDropM);
  if (items.length > 0) items[0].isRecommended = true;
  return items;
}

import { reviewedMapUrl } from './courseReviews.ts';
import mappedProfiles from './generated/mapped-profiles.json' with { type: 'json' };
import type { RegionId, RegionSpec, ResortProfile } from '../types.ts';
import { importedResorts, importedProfile } from './importedResorts.ts';
import { HEAVENLY_TAHOE_PROFILE } from './heavenlyTahoe.ts';
import { DEFAULT_FORECAST_SCENARIOS } from './forecastScenarios.ts';

export { HEAVENLY_TAHOE_PROFILE, DEFAULT_FORECAST_SCENARIOS };

const order = (id: string) => importedResorts[id].pickerOrder ?? Number.MAX_SAFE_INTEGER;

export const RESORT_LIST = Object.keys(importedResorts)
  .filter(id => importedResorts[id].profile)
  .map(id => importedProfile(id, DEFAULT_FORECAST_SCENARIOS))
  .sort((a, b) => order(a.id) - order(b.id) || a.name.localeCompare(b.name));

const regions = new Map<RegionId, RegionSpec>();
const regionCounts = new Map<RegionId, number>();
for (const resort of RESORT_LIST) {
  const region = importedResorts[resort.id].region;
  if (!region) continue;
  if (!regions.has(region.id)) regions.set(region.id, region);
  regionCounts.set(region.id, (regionCounts.get(region.id) ?? 0) + 1);
}
export const REGION_LIST: RegionSpec[] = [...regions.values()].map(region => {
  const count = regionCounts.get(region.id)!;
  return { id: region.id, name: region.name, subLabel: `${region.subLabel} · ${count} Resort${count === 1 ? '' : 's'}` };
});

export const DEFAULT_RESORT_ID = HEAVENLY_TAHOE_PROFILE.id;

export const RESORT_REGISTRY: Record<string, ResortProfile> = Object.fromEntries(
  RESORT_LIST.map(resort => [resort.id, resort]),
);

// The scheduled forecast cohort is independent of maps opened on demand.
export const SIMULATOR_REGISTRY: Record<string, ResortProfile> = {
  ...Object.fromEntries(Object.values(mappedProfiles).map(profile => [profile.id, { ...profile, officialTrailMapUrl: reviewedMapUrl(profile.id), scenarios: DEFAULT_FORECAST_SCENARIOS }])),
  ...RESORT_REGISTRY,
};

function mappedRegion(id: RegionId): ResortProfile | undefined {
  return id.startsWith('mapped-') ? SIMULATOR_REGISTRY[id.slice(7)] : undefined;
}

export function getResortProfile(id: string): ResortProfile {
  return Object.hasOwn(SIMULATOR_REGISTRY, id) ? SIMULATOR_REGISTRY[id] : HEAVENLY_TAHOE_PROFILE;
}

export function getRegionSpec(id: RegionId): RegionSpec {
  const resort = mappedRegion(id);
  if (resort) return { id, name: resort.region, subLabel: resort.name };
  return REGION_LIST.find(region => region.id === id) ?? REGION_LIST[0];
}

export function getResortsByRegion(regionId: RegionId): ResortProfile[] {
  const resort = mappedRegion(regionId);
  if (resort) return [resort];
  return RESORT_LIST.filter(resort => resort.regionId === regionId);
}

export interface ComparisonRegionGroup extends RegionSpec {
  country: string;
  resortIds: string[];
}

const RAW_GLOBAL_COMPARISON_GROUPS: Array<{
  id: RegionId;
  name: string;
  country: string;
  resortIds: string[];
}> = [
  {
    id: 'south_korea_gangwon',
    name: 'Pyeongchang & Gangwon',
    country: 'South Korea',
    resortIds: ['kr-phoenix-pyeongchang', 'ikon-mnyp', 'kr-alpensia', 'kr-high1', 'kr-welli-hilli-park', 'kr-vivaldi-park'],
  },
  {
    id: 'south_korea_seoul',
    name: 'Seoul Area',
    country: 'South Korea',
    resortIds: ['kr-konjiam', 'kr-jisan-forest', 'kr-elysian-gangchon', 'kr-oak-valley'],
  },
  {
    id: 'japan_hakuba',
    name: 'Hakuba Valley',
    country: 'Japan',
    resortIds: ['epic-hakuba-happo-one-20', 'epic-hakuba-goryu-20', 'epic-hakuba-47-20', 'epic-hakuba-cortina-20', 'epic-hakuba-iwatake-20'],
  },
  {
    id: 'swiss_alps',
    name: 'Swiss Alps',
    country: 'Switzerland',
    resortIds: ['epic-verbier-ch', 'ikon-zer', 'ikon-stmz', 'epic-crans-montana-vs', 'epic-andermatt-sedrun-ur'],
  },
  {
    id: 'french_alps',
    name: 'French Alps',
    country: 'France',
    resortIds: ['epic-val-thorens-fr', 'epic-courchevel-fr', 'epic-meribel-fr', 'ikon-cha-grands-montets', 'ikon-mege'],
  },
  {
    id: 'austrian_alps',
    name: 'Austrian Alps',
    country: 'Austria',
    resortIds: ['epic-st-antonst-christoph-at', 'epic-lechzurs-at', 'epic-solden-7', 'epic-saalbach-7', 'epic-mayrhofen-at'],
  },
  {
    id: 'italian_alps',
    name: 'Italian Alps & Dolomites',
    country: 'Italy',
    resortIds: ['epic-madonna-di-campiglio-it', 'ikon-dos-alt', 'ikon-dos-ara', 'epic-folgarida-marilleva-it', 'epic-pontedilegno-tonale-it'],
  },
  {
    id: 'australian_alps',
    name: 'Australian Alps',
    country: 'Australia',
    resortIds: ['epic-perisher-nsw', 'ikon-tbo', 'epic-falls-creek-vic', 'epic-mount-hotham-vic', 'ikon-mtb'],
  },
  {
    id: 'new_zealand_alps',
    name: 'Southern Alps',
    country: 'New Zealand',
    resortIds: ['ikon-snz-cor', 'ikon-snz-rmk', 'ikon-snz-hut'],
  },
];

export const GLOBAL_COMPARISON_REGIONS: ComparisonRegionGroup[] = RAW_GLOBAL_COMPARISON_GROUPS
  .map((group) => {
    const resortIds = group.resortIds.filter((id) => Object.hasOwn(SIMULATOR_REGISTRY, id));
    return {
      id: group.id,
      name: group.name,
      country: group.country,
      subLabel: `${group.country} · ${resortIds.length} Resorts`,
      resortIds,
    };
  })
  .filter((group) => group.resortIds.length >= 2);

const GLOBAL_GROUP_BY_ID = new Map<RegionId, ComparisonRegionGroup>(
  GLOBAL_COMPARISON_REGIONS.map((g) => [g.id, g]),
);
const GLOBAL_GROUP_BY_RESORT = new Map<string, RegionId>();
for (const group of GLOBAL_COMPARISON_REGIONS) {
  for (const id of group.resortIds) {
    if (!GLOBAL_GROUP_BY_RESORT.has(id)) GLOBAL_GROUP_BY_RESORT.set(id, group.id);
  }
}

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * sinLon * sinLon;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function nearbyComparisonResorts(anchor: ResortProfile, maxTotal = 5, maxKm = 280): ResortProfile[] {
  const candidates = Object.values(SIMULATOR_REGISTRY)
    .filter((r) => r.id !== anchor.id && Number.isFinite(r.latitudeDeg) && Number.isFinite(r.longitudeDeg))
    .map((r) => ({ resort: r, distKm: haversineKm(anchor.latitudeDeg, anchor.longitudeDeg, r.latitudeDeg, r.longitudeDeg) }))
    .filter((x) => x.distKm <= maxKm)
    .sort((a, b) => a.distKm - b.distKm);
  return [anchor, ...candidates.slice(0, Math.max(0, maxTotal - 1)).map((x) => x.resort)];
}

export function getComparisonRegionForResort(resort: ResortProfile): RegionId {
  const curated = GLOBAL_GROUP_BY_RESORT.get(resort.id);
  if (curated) return curated;
  if (resort.regionId && getResortsByRegion(resort.regionId).length >= 2) {
    return resort.regionId;
  }
  return resort.regionId ?? `mapped-${resort.id}`;
}

export function getComparisonResorts(regionId: RegionId): ResortProfile[] {
  const curated = GLOBAL_GROUP_BY_ID.get(regionId);
  if (curated) {
    return curated.resortIds.map((id) => SIMULATOR_REGISTRY[id]).filter(Boolean);
  }
  const direct = getResortsByRegion(regionId);
  if (direct.length >= 2) return direct;
  if (direct.length === 1) {
    const anchor = direct[0];
    const curatedForAnchor = GLOBAL_GROUP_BY_RESORT.get(anchor.id);
    if (curatedForAnchor) {
      const group = GLOBAL_GROUP_BY_ID.get(curatedForAnchor)!;
      return group.resortIds.map((id) => SIMULATOR_REGISTRY[id]).filter(Boolean);
    }
    return nearbyComparisonResorts(anchor, 5, 280);
  }
  return direct;
}

export function getComparisonRegionSpec(id: RegionId): RegionSpec {
  const curated = GLOBAL_GROUP_BY_ID.get(id);
  if (curated) return { id: curated.id, name: curated.name, subLabel: curated.subLabel };
  const mapped = mappedRegion(id);
  if (mapped) {
    const curatedForMapped = GLOBAL_GROUP_BY_RESORT.get(mapped.id);
    if (curatedForMapped) {
      const group = GLOBAL_GROUP_BY_ID.get(curatedForMapped)!;
      return { id: group.id, name: group.name, subLabel: group.subLabel };
    }
    const nearby = nearbyComparisonResorts(mapped, 5, 280);
    return {
      id,
      name: nearby.length > 1 ? `${mapped.shortName} & nearby` : mapped.region,
      subLabel: nearby.length > 1 ? `${mapped.region} · ${nearby.length} Resorts` : mapped.name,
    };
  }
  const base = getRegionSpec(id);
  const direct = getResortsByRegion(id);
  if (direct.length === 1) {
    const nearby = nearbyComparisonResorts(direct[0], 5, 280);
    if (nearby.length > 1) {
      return { id: base.id, name: `${base.name} & nearby`, subLabel: `${nearby.length} Nearby Resorts` };
    }
  }
  return base;
}

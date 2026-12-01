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

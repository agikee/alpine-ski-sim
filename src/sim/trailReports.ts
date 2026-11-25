import type { PerceivedSurface, RegionId } from './types.ts';
import { importedResorts } from './resorts/importedResorts.ts';

export const SURFACES = {
  firm: 'Firm or icy', groomed: 'Groomed corduroy', fresh: 'Fresh powder',
  soft: 'Soft corn snow', wet: 'Wet or slushy', bumps: 'Bumps or moguls',
};
export type ReportedSurface = keyof typeof SURFACES;

export const SURFACE_CATEGORY: Record<PerceivedSurface, ReportedSurface> = {
  'Blue Ice': 'firm', 'Packed Chalk': 'firm', 'Sun Crust': 'firm', 'Corduroy': 'groomed',
  'Fresh Powder': 'fresh', 'Spring Corn': 'soft', 'Heavy Slush': 'wet', 'Moguls': 'bumps',
};

export const REGION_TIME_ZONES: Record<RegionId, string> = Object.fromEntries(
  Object.values(importedResorts).flatMap(({ region }) => region ? [[region.id, region.timeZone]] : []),
);

export function resortTimeZone(region: RegionId, instant: Date): string {
  // Coastal BC kept UTC−7 after the March 2026 change. Some Node/browser tzdata still rolls it back in November.
  return region === 'bc_coast' && instant.getTime() >= Date.UTC(2026, 2, 8, 10)
    ? 'Etc/GMT+7' : REGION_TIME_ZONES[region] ?? REGION_TIME_ZONES.lake_tahoe;
}

export function resortClock(region: RegionId = 'lake_tahoe', instant = new Date()) {
  const zone = resortTimeZone(region, instant);
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (name: Intl.DateTimeFormatPartTypes) => clock.find((item) => item.type === name)!.value;
  return { date: [part('year'), part('month'), part('day')].join('-'), hour: Number(part('hour')) };
}

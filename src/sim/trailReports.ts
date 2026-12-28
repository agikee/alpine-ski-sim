import previousTrails from './resorts/historical-report-trails.json' with { type: 'json' };
import mapped from '../../config/mapped-resorts.json' with { type: 'json' };
import type { PerceivedSurface, RegionId } from './types.ts';
import { importedResorts } from './resorts/importedResorts.ts';

const historicalTrails: Record<string, Record<string, string>> = previousTrails;

// Reports and their first-issued forecasts must keep the same trail key across map revisions.
export function historicalReportTrail(resortId: string, trailId: string): string | undefined {
  const trails = Object.hasOwn(historicalTrails, resortId) ? historicalTrails[resortId] : undefined;
  return trails && Object.hasOwn(trails, trailId) ? trails[trailId] : undefined;
}

export const SURFACES = {
  icy: 'Icy or boilerplate', firm: 'Firm or chalky', groomed: 'Groomed corduroy', fresh: 'Fresh powder',
  soft: 'Soft corn snow', wet: 'Wet or slushy', bumps: 'Bumps or moguls',
};
export type ReportedSurface = keyof typeof SURFACES;

export const SURFACE_CATEGORY: Record<PerceivedSurface, ReportedSurface> = {
  'Blue Ice': 'icy', 'Packed Chalk': 'firm', 'Sun Crust': 'firm', 'Corduroy': 'groomed',
  'Fresh Powder': 'fresh', 'Spring Corn': 'soft', 'Heavy Slush': 'wet', 'Moguls': 'bumps',
};

export const REGION_TIME_ZONES: Record<RegionId, string> = Object.fromEntries(
  [...Object.values(importedResorts).flatMap(({ region }) => region ? [[region.id, region.timeZone]] : []),
    ...Object.entries(mapped.areas).map(([id, area]) => ['mapped-' + id, area.timeZone])],
);

export function resortTimeZone(region: RegionId, instant: Date, zone = REGION_TIME_ZONES[region] ?? REGION_TIME_ZONES.lake_tahoe): string {
  // Older browser and Node timezone databases still turn these clocks back in November 2026.
  if ((region === 'bc_coast' || zone === 'America/Vancouver') && instant.getTime() >= Date.UTC(2026, 2, 8, 10)) return 'Etc/GMT+7';
  if (zone === 'America/Edmonton' && instant.getTime() >= Date.UTC(2026, 10, 1, 8)) return 'Etc/GMT+6';
  return zone;
}

const resortFormatters = new Map<string, Intl.DateTimeFormat>();

export function resortClock(region: RegionId = 'lake_tahoe', instant = new Date()) {
  const zone = resortTimeZone(region, instant);
  let formatter = resortFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    });
    resortFormatters.set(zone, formatter);
  }
  const clock = formatter.formatToParts(instant);
  const part = (name: Intl.DateTimeFormatPartTypes) => clock.find((item) => item.type === name)!.value;
  return { date: [part('year'), part('month'), part('day')].join('-'), hour: Number(part('hour')) };
}

import { resortTimeZone } from './trailReports.ts';
import type { RegionId } from './types.ts';

export interface DatedSolarTerms {
  date: string;
  utcOffsetHours: number;
  declinationRad: number;
  equationOfTimeMinutes: number;
}

// Shared by repeated scrubs and resorts on the same local date.
const cache = new Map<string, DatedSolarTerms>();

export function datedSolarTerms(date: string, region: RegionId = 'lake_tahoe'): DatedSolarTerms | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const noon = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(noon.getTime()) || noon.toISOString().slice(0, 10) !== date) return undefined;
  const zone = resortTimeZone(region, noon);
  const key = date + '|' + zone;
  const cached = cache.get(key);
  if (cached) return cached;
  const year = noon.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const yearMs = Date.UTC(year + 1, 0, 1) - start;
  // NOAA fractional-year approximation evaluated once per ski day.
  const gamma = 2 * Math.PI * (noon.getTime() - start - 43_200_000) / yearMs;
  const sin = Math.sin(gamma), cos = Math.cos(gamma);
  const sin2 = Math.sin(2 * gamma), cos2 = Math.cos(2 * gamma);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
    .formatToParts(noon).find(part => part.type === 'timeZoneName')?.value;
  const match = offset?.match(/^GMT([+-])(\d{1,2})(?::(\d\d))?$/);
  const utcOffsetHours = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) + Number(match[3] ?? 0) / 60) : 0;
  const terms = Object.freeze({
    date,
    utcOffsetHours,
    declinationRad: 0.006918 - 0.399912 * cos + 0.070257 * sin - 0.006758 * cos2 + 0.000907 * sin2
      - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma),
    equationOfTimeMinutes: 229.18 * (0.000075 + 0.001868 * cos - 0.032077 * sin - 0.014615 * cos2 - 0.040849 * sin2),
  });
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(key, terms);
  return terms;
}

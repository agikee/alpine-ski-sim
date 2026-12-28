import resorts from './publicForecastResorts.json' with { type: 'json' };

export const PUBLIC_FORECAST_REFRESH_MINUTES = 60;
export const PUBLIC_FORECAST_AFTER_HOURS_MINUTES = 240;
export const PUBLIC_FORECAST_GRACE_MINUTES = 15;

// Scheduled non-pilot resorts drop to a 4-hour Open-Meteo cadence outside 05:00-17:59 local time.
export const isAfterHoursLocalHour = (hour: number): boolean => hour < 5 || hour >= 18;
// The publisher resumes hourly refreshes at 04:00 local so every resort already has a <60m edition
// when the strict 05:00 ski-hour freshness window begins.
export const isPublisherAfterHoursLocalHour = (hour: number): boolean => hour < 4 || hour >= 18;

export function isScheduledAfterHours(
  id: string,
  regionId?: string,
  localHour?: number,
): boolean {
  return Boolean(
    regionId &&
    !regionId.startsWith('mapped-') &&
    typeof localHour === 'number' &&
    Number.isFinite(localHour) &&
    isAfterHoursLocalHour(localHour) &&
    resorts.includes(id),
  );
}

// Allow one missed 15-minute weather observation after the scheduled refresh
// (hourly during 05:00-17:59 ski hours; 4-hourly overnight for scheduled resorts).
export const publicForecastMaxAge = (
  id: string,
  defaultMs: number,
  regionId?: string,
  localHour?: number,
): number => {
  if (!resorts.includes(id)) return defaultMs;
  const refreshMinutes = isScheduledAfterHours(id, regionId, localHour)
    ? PUBLIC_FORECAST_AFTER_HOURS_MINUTES
    : PUBLIC_FORECAST_REFRESH_MINUTES;
  return (refreshMinutes + PUBLIC_FORECAST_GRACE_MINUTES) * 60_000;
};

export const publicForecastMaxHourLag = (
  id: string,
  regionId?: string,
  localHour?: number,
): number => (isScheduledAfterHours(id, regionId, localHour) ? 4 : 1);

import resorts from './publicForecastResorts.json' with { type: 'json' };

export const PUBLIC_FORECAST_REFRESH_MINUTES = 60;
// Allow one missed 15-minute weather observation after the hourly scheduled refresh.
export const publicForecastMaxAge = (id: string, defaultMs: number): number =>
  resorts.includes(id) ? (PUBLIC_FORECAST_REFRESH_MINUTES + 15) * 60_000 : defaultMs;

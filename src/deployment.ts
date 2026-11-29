/// <reference types="vite/client" />
import publicForecastResorts from './sim/publicForecastResorts.json' with { type: 'json' };

export const IS_SITES_DEMO = import.meta.env.MODE === 'sites-demo';
export const IS_HEAVENLY_BETA = import.meta.env.MODE === 'heavenly-beta';
export const liveWeatherAvailable = (resortId: string) =>
  !IS_SITES_DEMO && (!IS_HEAVENLY_BETA || resortId === 'heavenly-tahoe' || publicForecastResorts.includes(resortId));
export const trailReportingAvailable = (resortId: string) =>
  !IS_SITES_DEMO && (!IS_HEAVENLY_BETA || resortId === 'heavenly-tahoe');

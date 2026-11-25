import { importedProfile } from './importedResorts.ts';
import { DEFAULT_FORECAST_SCENARIOS } from './forecastScenarios.ts';

export const HEAVENLY_TAHOE_PROFILE = importedProfile('heavenly-tahoe', DEFAULT_FORECAST_SCENARIOS);
export const HEAVENLY_TAHOE_SCENARIOS = HEAVENLY_TAHOE_PROFILE.scenarios!;

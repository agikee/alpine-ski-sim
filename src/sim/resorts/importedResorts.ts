import records from './generated/imported-resorts.json' with { type: 'json' };
import type { RegionSpec, ResortProfile, ScenarioId, ScenarioSpec } from '../types.ts';

type ImportedProfile = Omit<ResortProfile, 'scenarios'> & {
  scenarios?: Partial<Record<ScenarioId, Partial<Omit<ScenarioSpec, 'defaults'>> & { defaults?: Partial<ScenarioSpec['defaults']> }>>;
};

interface ImportedResort {
  capability: 'playable' | 'weather-only' | 'unavailable';
  region?: RegionSpec & { timeZone: string };
  pickerOrder?: number;
  profile?: ImportedProfile;
}

// The importer validates enum values before generating the JSON.
export const importedResorts = records as Readonly<Record<string, ImportedResort>>;

export function importedProfile(id: string, defaults: Record<ScenarioId, ScenarioSpec>): ResortProfile {
  const { scenarios: overrides, ...profile } = importedResorts[id].profile!;
  const scenarios = { ...defaults };
  for (const key of Object.keys(overrides ?? {}) as ScenarioId[]) {
    const override = overrides![key]!;
    scenarios[key] = { ...defaults[key], ...override, defaults: { ...defaults[key].defaults, ...override.defaults } };
  }
  return { ...profile, scenarios };
}

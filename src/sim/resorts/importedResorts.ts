import records from './generated/imported-resorts.json' with { type: 'json' };
import type { DepthStationSpec, RegionSpec, ResortProfile, ScenarioId, ScenarioSpec } from '../types.ts';

type ImportedProfile = Omit<ResortProfile, 'scenarios'> & {
  scenarios?: Partial<Record<ScenarioId, Partial<Omit<ScenarioSpec, 'defaults'>> & { defaults?: Partial<ScenarioSpec['defaults']> }>>;
};

interface ImportedStation {
  provider: 'SNOTEL' | 'BC Snow Survey' | 'CDEC' | 'JMA';
  id: string;
  name: string;
  elevationM: number;
  depth?: boolean;
  temperature?: boolean;
  utcOffsetHours?: number;
  durCode?: 'H' | 'E';
}

interface ImportedResort {
  capability: 'playable' | 'weather-only' | 'unavailable';
  region?: RegionSpec & { timeZone: string };
  pickerOrder?: number;
  station?: ImportedStation;
  operations?: {
    provider: 'vail' | 'alterra' | 'reportpal' | 'copper' | 'rcr' | 'aspen' | 'rusutsu' | 'yukiyama';
    url: string;
    resortName?: string;
    inventoryUrl?: string;
    statusPageUrl?: string;
    areaIds?: number[];
    pollUntilHour?: number;
  };
  officialStatusPageUrl?: string;
  profile?: ImportedProfile;
}

// The importer validates enum values before generating the JSON.
export const importedResorts = records as Readonly<Record<string, ImportedResort>>;

// Vail publishes its feed on the skier-facing report page. The other configured URLs serve raw JSON.
export function vailStatusPage(resortId: string): string | undefined {
  const operations = importedResorts[resortId]?.operations;
  return operations?.provider === 'vail' ? operations.url : undefined;
}

export function resortStatusPage(resortId: string): string | undefined {
  const record = importedResorts[resortId];
  return record?.operations?.statusPageUrl ?? record?.officialStatusPageUrl ?? vailStatusPage(resortId);
}

export function importedProfile(id: string, defaults: Record<ScenarioId, ScenarioSpec>,
  records: Readonly<Record<string, ImportedResort>> = importedResorts): ResortProfile {
  const record = records[id];
  const { scenarios: overrides, ...profile } = record.profile!;
  const scenarios = { ...defaults };
  for (const key of Object.keys(overrides ?? {}) as ScenarioId[]) {
    const override = overrides![key]!;
    scenarios[key] = { ...defaults[key], ...override, defaults: { ...defaults[key].defaults, ...override.defaults } };
  }
  const station = record.station;
  const depthStation: DepthStationSpec | undefined = station?.depth &&
    (station.provider === 'SNOTEL' || station.provider === 'BC Snow Survey' || station.provider === 'CDEC')
    ? { provider: station.provider, id: station.id, name: station.name, elevationM: station.elevationM }
    : undefined;
  return { ...profile, ...(depthStation ? { depthStation } : {}), scenarios };
}

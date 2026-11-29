import type { BakedSectorSpec } from './sectorTypes.ts';
import { IMPORTED_SECTOR_LOADERS } from './generated/sector-importers.ts';
import mappedProfiles from './generated/mapped-profiles.json' with { type: 'json' };
import { RESORT_LIST } from './resortRegistry.ts';
import heavenlySector from './sectors/heavenly-tahoe.ts';

const LOADED_SPECS: Record<string, BakedSectorSpec> = {
  'heavenly-tahoe': heavenlySector,
};

const SECTOR_IMPORTERS: Record<string, () => Promise<{ default: BakedSectorSpec }>> = IMPORTED_SECTOR_LOADERS;

export const KNOWN_SECTOR_IDS: readonly string[] = RESORT_LIST.map(resort => resort.id).filter(id => Object.hasOwn(SECTOR_IMPORTERS, id));

const IN_FLIGHT = new Map<string, Promise<BakedSectorSpec>>();

export function registerBakedSectorSpecs(specs: Record<string, BakedSectorSpec>): void {
  Object.assign(LOADED_SPECS, specs);
}

export function hasLoadedBakedSectorSpec(resortId: string): boolean {
  return Boolean(LOADED_SPECS[resortId]);
}

export function getLoadedBakedSectorSpec(resortId: string): BakedSectorSpec {
  return LOADED_SPECS[resortId] ?? LOADED_SPECS['heavenly-tahoe'];
}

export async function loadBakedSectorSpec(resortId: string): Promise<BakedSectorSpec> {
  const mapped = Object.hasOwn(mappedProfiles, resortId) && !Object.hasOwn(SECTOR_IMPORTERS, resortId);
  const key = mapped || Object.hasOwn(SECTOR_IMPORTERS, resortId) ? resortId : 'heavenly-tahoe';
  if (LOADED_SPECS[key]) return LOADED_SPECS[key];

  let pending = IN_FLIGHT.get(key);
  if (!pending) {
    const load: Promise<{ default: BakedSectorSpec }> = mapped
      ? import(`./mapped-sectors/${key}.ts`)
      : SECTOR_IMPORTERS[key]();
    pending = load
      .then((mod) => {
        LOADED_SPECS[key] = mod.default;
        IN_FLIGHT.delete(key);
        return mod.default;
      })
      .catch((err) => {
        IN_FLIGHT.delete(key);
        throw err;
      });
    IN_FLIGHT.set(key, pending);
  }
  return pending;
}

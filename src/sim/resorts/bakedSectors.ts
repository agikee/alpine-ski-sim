// Barrel importing all baked resort sectors (used by benchmark Web Worker & Vitest).
// The main browser thread uses sectorLoader.ts to lazy-load non-default resorts on demand.
import type { BakedSectorSpec } from './sectorTypes.ts';
import { IMPORTED_SECTORS } from './generated/sector-specs.ts';

export type { BakedLandmarkSpec, BakedSecondaryLiftSpec, BakedSectorSpec, BakedTrailSpec } from './sectorTypes.ts';

export const BAKED_RESORT_SECTORS: Record<string, BakedSectorSpec> = IMPORTED_SECTORS;

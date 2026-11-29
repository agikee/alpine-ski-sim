import { setImmediate } from 'node:timers/promises';
import { beforeEach } from 'vitest';
import { BAKED_RESORT_SECTORS } from '../src/sim/resorts/bakedSectors.ts';
import { registerBakedSectorSpecs } from '../src/sim/resorts/sectorLoader.ts';

registerBakedSectorSpecs(BAKED_RESORT_SECTORS);

// A whole file of synchronous resort cases can keep Vitest from receiving its
// result acknowledgements even when each individual case finishes on time.
beforeEach(() => setImmediate());

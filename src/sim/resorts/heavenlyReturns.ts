import type { BakedSectorSpec } from './sectorTypes.ts';

// Heavenly network map coordinates. Ridge Bowl and the final Ridge Run line
// share the point [2099, 4857]. This return is across the hill at base elevation.
const canyonBase = [2254, 4775];
const canyonSummit = [2899, 5735];
const lowerRidgeRun = [
  [2099, 4857], // The join from Ridge Bowl
  // The remaining points are from the final portion of OSM way 313466690.
  [2154, 4782],
  [2193, 4753],
  [2213, 4746],
  [2271, 4736],
];

export function withHeavenlyReturns(spec: BakedSectorSpec): BakedSectorSpec {
  const [baseX, baseY] = canyonBase;
  const [summitX, summitY] = canyonSummit;
  const span = Math.hypot(baseX - summitX, baseY - summitY);
  const east = (baseX - summitX) / span, south = (baseY - summitY) / span;
  const scale = spec.worldUnitsPerMeter;
  const points = lowerRidgeRun.map(([x, y]) => ({
    x: spec.lift.summitX + ((x - summitX) * south - (y - summitY) * east) * scale,
    z: spec.lift.summitZ + ((x - summitX) * east + (y - summitY) * south) * scale,
  }));
  return {
    ...spec,
    trails: spec.trails.map(trail => trail.name === 'Ridge Bowl'
      ? { ...trail, mappedReturn: true, points: [...trail.points.slice(0, (trail.coreEndIdx ?? trail.points.length - 1) + 1),
        ...points.slice(1)] }
      : trail),
  };
}

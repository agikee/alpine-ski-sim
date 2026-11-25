// Measure straight-line terminal gaps against the same rated lines and relief
// used by the atlas. Passing the distance screen does not attest continuity.
import { readFileSync } from 'node:fs';
import { NetworkTerrain, displayName } from '../src/sim/resorts/resortNetwork.ts';
import { STATION_ACCESS_LIMIT_M, canModel } from '../src/sim/resorts/networkSector.ts';

const id = process.argv[2] ?? 'zao-onsen-jp';
const assets = new URL('../public/resort-networks/', import.meta.url);
const read = key => JSON.parse(readFileSync(new URL(key + '.json', assets), 'utf8'));
const network = read(id);
const grid = read('terrain/' + id);
if (!network.transferNotice?.gaps?.length) throw new Error(id + ': no connector gaps to audit');
if (!grid.origin.every((value, i) => value === network.origin[i])) throw new Error('Terrain origin mismatch');
const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
const height = ([x, y]) => terrain.height(x, y);
const meters = value => Number(value.toFixed(1));
const ratedLines = network.features.filter(f => f.kind === 'run' && canModel(f));

function terminals(liftId) {
  const lift = network.features.find(f => f.id === liftId && f.kind === 'lift');
  if (!lift) throw new Error('Unknown lift ' + liftId);
  const points = lift.paths[0];
  return [points[0], points.at(-1)].sort((a, b) => height(b) - height(a));
}

function nearestRatedLine([x, y]) {
  let nearest;
  for (const feature of ratedLines) {
    const line = feature.paths[0];
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i];
      const dx = bx - ax, dy = by - ay;
      const lengthSquared = dx * dx + dy * dy;
      if (!lengthSquared) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
      const point = [ax + t * dx, ay + t * dy];
      const horizontal = Math.hypot(x - point[0], y - point[1]);
      if (!nearest || horizontal < nearest.horizontal) nearest = { feature, point, horizontal };
    }
  }
  if (!nearest) throw new Error('No rated line found');
  const vertical = height([x, y]) - height(nearest.point);
  return {
    featureId: nearest.feature.id, featureName: displayName(nearest.feature),
    horizontalM: meters(nearest.horizontal), terminalMinusLineElevationM: meters(vertical),
    withinAccessBounds: nearest.horizontal <= STATION_ACCESS_LIMIT_M.horizontal && Math.abs(vertical) <= STATION_ACCESS_LIMIT_M.vertical,
  };
}

const gaps = network.transferNotice.gaps.map(({ name, fromLiftId, toLiftId, evidenceNeeded }) => {
  const [departure] = terminals(fromLiftId);
  const [, arrival] = terminals(toLiftId);
  return { name, fromLiftId, toLiftId, departure: nearestRatedLine(departure), arrival: nearestRatedLine(arrival), evidenceNeeded };
});
console.log(JSON.stringify({
  resortId: id,
  snapshot: network.snapshot,
  operatorItinerary: network.transferNotice.source,
  limitsM: STATION_ACCESS_LIMIT_M,
  gaps,
}, null, 2));

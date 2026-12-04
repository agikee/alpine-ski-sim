import type { CompiledTrail, PodLiftSpec, TrailJunction } from './ResortSectorTerrain.ts';
import { queueFrontPosition } from './SlopeContacts.ts';

export const STATION_APPROACH_M = { horizontal: 50, vertical: 20 };

type Point = { x: number; z: number };
type Segment = { x: number; z: number; dx: number; dz: number; length: number; start: number };
const cross = (ax: number, az: number, bx: number, bz: number) => ax * bz - az * bx;
const EPS = 1e-6;

function segments(trail: CompiledTrail, coreOnly: boolean): Segment[] {
  const out: Segment[] = [];
  const { points } = trail.spec;
  const start = coreOnly ? trail.coreStartIdx : 0;
  const end = coreOnly ? trail.coreEndIdx : points.length - 1;
  for (let i = start; i < end; i++) {
    const { x, z } = points[i], dx = points[i + 1].x - x, dz = points[i + 1].z - z;
    const length = Math.hypot(dx, dz);
    if (length > EPS) out.push({ x, z, dx, dz, length, start: trail.cumDist[i] });
  }
  return out;
}

function intersection(a: Segment, b: Segment) {
  const denom = cross(a.dx, a.dz, b.dx, b.dz);
  if (Math.abs(denom) <= EPS || a.dx * b.dx + a.dz * b.dz < -0.15 * a.length * b.length) return;
  const dx = b.x - a.x, dz = b.z - a.z;
  const u = cross(dx, dz, b.dx, b.dz) / denom;
  const v = cross(dx, dz, a.dx, a.dz) / denom;
  if (u < -EPS || u > 1 + EPS || v < -EPS || v > 1 + EPS) return;
  return { x: a.x + a.dx * u, z: a.z + a.dz * u, from: a.start + a.length * u, to: b.start + b.length * v };
}

// Crossings of mapped cores can create a switch. Modeled access ramps and near misses cannot.
export function buildDirectedJunctions(trails: readonly CompiledTrail[], scale: number): TrailJunction[] {
  const graph: TrailJunction[] = [];
  const cores = trails.map(trail => segments(trail, true));
  for (let left = 0; left < trails.length; left++) {
    for (let right = left + 1; right < trails.length; right++) {
      for (const a of cores[left]) {
        for (const b of cores[right]) {
          const hit = intersection(a, b);
          if (!hit) continue;
          const connection = graph.find(j => Math.hypot(hit.x - j.worldX, hit.z - j.worldZ) < 0.5 * scale);
          const node = connection ?? { id: graph.length + 1, worldX: hit.x, worldZ: hit.z, radius: 5 * scale, branches: [], exits: [] };
          if (!connection) graph.push(node);
          const from = Math.max(0, Math.min(1, hit.from / trails[left].totalLen));
          const to = Math.max(0, Math.min(1, hit.to / trails[right].totalLen));
          for (const [trailIdx, progress01] of [[left, from], [right, to]]) {
            if (!node.branches.some(branch => branch.trailIdx === trailIdx)) node.branches.push({ trailIdx, progress01 });
          }
          if (hit.from > 1 * scale && trails[right].totalLen - hit.to >= 8 * scale &&
              !node.exits.some(exit => exit.fromTrailIdx === left && exit.trailIdx === right)) {
            node.exits.push({ fromTrailIdx: left, trailIdx: right, progress01: to });
          }
          if (hit.to > 1 * scale && trails[left].totalLen - hit.from >= 8 * scale &&
              !node.exits.some(exit => exit.fromTrailIdx === right && exit.trailIdx === left)) {
            node.exits.push({ fromTrailIdx: right, trailIdx: left, progress01: from });
          }
        }
      }
    }
  }
  return graph.filter(node => node.exits.length > 0);
}

export interface LiftTrailAccess { trailIdx: number; progress01: number; distanceM: number }

export function liftTrailAccess(
  trails: readonly CompiledTrail[], lift: PodLiftSpec, scale: number, elevation: (x: number, z: number) => number, exit: boolean,
  terminalScale = 1, mappedStation = false,
): LiftTrailAccess[] {
  const start = lift.path?.at(0);
  const terminal: Point = exit ? { x: lift.summitX, z: lift.summitZ }
    : queueFrontPosition(lift.baseX, lift.baseZ, start ? lift.baseX + start.dirX : lift.summitX, start ? lift.baseZ + start.dirZ : lift.summitZ, terminalScale, lift.index);
  const terminalY = elevation(terminal.x, terminal.z);
  return trails.flatMap((trail, trailIdx) => {
    let best: LiftTrailAccess | undefined;
    // A short station approach needs a continuation in the correct direction.
    // Baked feeders are eligible for access, but never introduce branching junctions.
    for (const s of segments(trail, false)) {
      const u = Math.max(0, Math.min(1, ((terminal.x - s.x) * s.dx + (terminal.z - s.z) * s.dz) / (s.length * s.length)));
      const progress = s.start + s.length * u;
      if (exit ? trail.totalLen - progress < 12 * scale : progress < 12 * scale) continue;
      const x = s.x + s.dx * u, z = s.z + s.dz * u;
      const distanceM = Math.hypot(x - terminal.x, z - terminal.z) / scale;
      if (distanceM > STATION_APPROACH_M.horizontal || (best && distanceM >= best.distanceM)) continue;
      if (Math.abs(elevation(x, z) - terminalY) / scale > STATION_APPROACH_M.vertical) continue;
      best = { trailIdx, progress01: Math.max(0, Math.min(1, progress / trail.totalLen)), distanceM };
    }
    if (best) return [best];
    // The queue is drawn beside the station. A surveyed lap can end within walking
    // distance of the station pin even when the drawn queue is on its far side.
    if (mappedStation && !exit) {
      const last = trail.spec.points[trail.spec.points.length - 1];
      const distanceM = Math.hypot(last.x - lift.baseX, last.z - lift.baseZ) / scale;
      const climbM = Math.abs(elevation(last.x, last.z) - elevation(lift.baseX, lift.baseZ)) / scale;
      if (distanceM <= STATION_APPROACH_M.horizontal && climbM <= STATION_APPROACH_M.vertical)
        return [{ trailIdx, progress01: 1, distanceM }];
    }
    return [];
  });
}

// For each number of downhill trail changes, store the last point on each
// trail from which an open lift can still be reached. A switch must leave
// downhill distance before the next switch, including on cyclic networks.
export function liftReachability(trailCount: number, junctions: readonly TrailJunction[],
  entries: readonly (readonly LiftTrailAccess[])[], openMask: number): Float64Array[] {
  let latest = new Float64Array(trailCount).fill(-1);
  for (let i = 0; i < entries.length; i++) {
    if (!(openMask & (1 << i))) continue;
    for (const e of entries[i]) latest[e.trailIdx] = Math.max(latest[e.trailIdx], e.progress01);
  }
  const levels = [latest];
  for (;;) {
    const next = latest.slice();
    let changed = false;
    for (const node of junctions) {
      for (const exit of node.exits) {
        if (latest[exit.trailIdx] <= exit.progress01 + EPS) continue;
        const from = node.branches.find(b => b.trailIdx === exit.fromTrailIdx)!;
        if (from.progress01 > next[from.trailIdx]) {
          next[from.trailIdx] = from.progress01;
          changed = true;
        }
      }
    }
    if (!changed) return levels;
    levels.push(next);
    latest = next;
  }
}

export function remainingTrailChanges(levels: readonly Float64Array[], trail: number, progress: number, afterJunction = false): number {
  const hops = levels.findIndex(latest => afterJunction ? latest[trail] > progress + EPS : latest[trail] >= progress - EPS);
  return hops < 0 ? Infinity : hops;
}

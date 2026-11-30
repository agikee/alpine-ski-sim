import type { SkierAgent } from './types.ts';

// Terminal meshes use scene units even on geographically compressed resort terrain.
export const STATION_DECK = { width: 8.8, depth: 11.2, boothOuterX: 6.26 };
export const SECONDARY_TERMINAL_SCALE = 0.84;
export const CORRAL_FRONT_DISTANCE = 7.4;
export const BULLWHEEL_RADIUS = 2.9;

export function queueFrontPosition(baseX: number, baseZ: number, summitX: number, summitZ: number, terminalScale: number, index: number) {
  const length = Math.max(1, Math.hypot(summitX - baseX, summitZ - baseZ));
  const dx = (summitX - baseX) / length, dz = (summitZ - baseZ) / length;
  const apron = CORRAL_FRONT_DISTANCE * terminalScale * (index === 0 ? 1 : SECONDARY_TERMINAL_SCALE);
  return { x: baseX - dz * BULLWHEEL_RADIUS * terminalScale - dx * apron,
    z: baseZ + dx * BULLWHEEL_RADIUS * terminalScale - dz * apron };
}
export const BODY_RADIUS = 0.48;

function alignVelocity(rider: SkierAgent, maxTurn = Math.PI) {
  rider.speed = Math.hypot(rider.vx, rider.vz);
  if (rider.speed > 0.15) {
    const difference = Math.atan2(rider.vx, rider.vz) - rider.yaw;
    const turn = Math.atan2(Math.sin(difference), Math.cos(difference));
    rider.yaw += Math.max(-maxTurn, Math.min(maxTurn, turn));
  }
}

/** Oriented footprint of the raised platform and projecting operator booth. */
export class TerminalFootprint {
  readonly x: number;
  readonly z: number;
  readonly top: number;
  private readonly sin: number;
  private readonly cos: number;
  readonly extentX: number;
  readonly extentZ: number;
  private readonly halfX: number;
  private readonly halfZ: number;

  constructor(x: number, z: number, elevation: number, yaw: number, scale: number, riderScale = 1) {
    this.sin = Math.sin(yaw);
    this.cos = Math.cos(yaw);
    const left = -STATION_DECK.width / 2;
    const offset = (STATION_DECK.boothOuterX + left) * 0.5 * scale;
    this.x = x + offset * this.cos;
    this.z = z - offset * this.sin;
    this.halfX = (STATION_DECK.boothOuterX - left) * 0.5 * scale + BODY_RADIUS * riderScale;
    this.halfZ = STATION_DECK.depth * 0.5 * scale + BODY_RADIUS * riderScale;
    this.extentX = Math.abs(this.cos) * this.halfX + Math.abs(this.sin) * this.halfZ;
    this.extentZ = Math.abs(this.sin) * this.halfX + Math.abs(this.cos) * this.halfZ;
    this.top = elevation + 5.5 * scale;
  }

  avoidance(x: number, z: number, yaw: number, reach: number): number {
    const dx = this.x - x, dz = this.z - z;
    if (Math.abs(dx) > reach + 9 || Math.abs(dz) > reach + 9) return 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const forward = dx * fx + dz * fz;
    if (forward <= 0 || forward > reach + 6) return 0;
    const side = dx * fz - dz * fx;
    // Project both local axes onto the rider's cross-track axis.
    const clearance = this.halfX * Math.abs(this.cos * fz + this.sin * fx) +
      this.halfZ * Math.abs(this.sin * fz - this.cos * fx) + 0.8;
    if (Math.abs(side) >= clearance) return 0;
    return (side >= 0 ? -1 : 1) * Math.min(1.2, (reach + 7 - forward) / Math.max(3, reach) + 0.22);
  }

  private crosses(x: number, z: number, targetX: number, targetZ: number, margin: number): boolean {
    const sx = x - this.x, sz = z - this.z;
    const lx = sx * this.cos - sz * this.sin, lz = sx * this.sin + sz * this.cos;
    const tx = targetX - x, tz = targetZ - z;
    const dx = tx * this.cos - tz * this.sin, dz = tx * this.sin + tz * this.cos;
    let enter = 0, exit = 1;
    for (const [p, d, padding] of [[lx, dx, this.halfX + margin], [lz, dz, this.halfZ + margin]]) {
      if (Math.abs(d) < 1e-6) {
        if (Math.abs(p) > padding) return false;
      } else {
        const t1 = (-padding - p) / d, t2 = (padding - p) / d;
        enter = Math.max(enter, Math.min(t1, t2));
        exit = Math.min(exit, Math.max(t1, t2));
        if (enter > exit) return false;
      }
    }
    return true;
  }

  contains(point: { x: number; z: number }, clearance = 0): boolean {
    return this.crosses(point.x, point.z, point.x, point.z, clearance);
  }

  bypass(x: number, z: number, target: { x: number; z: number }, yaw: number) {
    if (!this.crosses(x, z, target.x, target.z, 0.3) || this.crosses(target.x, target.z, target.x, target.z, 1)) return;
    const margin = 1.35;
    const corners = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([side, end]) => {
      const localX = side * (this.halfX + margin), localZ = end * (this.halfZ + margin);
      return { x: this.x + localX * this.cos + localZ * this.sin, z: this.z - localX * this.sin + localZ * this.cos };
    });
    let bestCost = Infinity;
    let bestPath: typeof corners | undefined;
    for (let entry = 0; entry < corners.length; entry++) {
      const start = corners[entry];
      if (this.crosses(x, z, start.x, start.z, 0)) continue;
      const dx = start.x - x, dz = start.z - z, length = Math.hypot(dx, dz);
      const turnCost = 3 * (1 - (Math.sin(yaw) * dx + Math.cos(yaw) * dz) / Math.max(length, 0.01));
      for (const index of [entry, (entry + 1) % 4, (entry + 3) % 4]) {
        const end = corners[index];
        if (this.crosses(end.x, end.z, target.x, target.z, 0.65)) continue;
        const cost = length + Math.hypot(end.x - start.x, end.z - start.z) +
          Math.hypot(target.x - end.x, target.z - end.z) + turnCost;
        if (cost < bestCost) {
          bestCost = cost;
          bestPath = index === entry ? [start, target] : [start, end, target];
        }
      }
    }
    return bestPath;
  }

  resolve(rider: SkierAgent, fromX: number, fromZ: number): boolean {
    if (rider.airborne && rider.y > this.top) return false;
    const dx = rider.x - this.x, dz = rider.z - this.z;
    const ax = fromX - this.x, az = fromZ - this.z;
    if (Math.min(ax, dx) > this.extentX || Math.max(ax, dx) < -this.extentX ||
        Math.min(az, dz) > this.extentZ || Math.max(az, dz) < -this.extentZ) return false;
    const x = dx * this.cos - dz * this.sin, z = dx * this.sin + dz * this.cos;
    const sx = ax * this.cos - az * this.sin, sz = ax * this.sin + az * this.cos;
    const overlapX = this.halfX - Math.abs(x), overlapZ = this.halfZ - Math.abs(z);
    let useX: boolean;
    if (overlapX > 0 && overlapZ > 0) {
      useX = Math.abs(sx) >= this.halfX || (Math.abs(sz) < this.halfZ && overlapX < overlapZ);
    } else {
      // Both ends can lie outside the platform when a fast rider crosses a corner or thin deck.
      if (Math.abs(sx) <= this.halfX && Math.abs(sz) <= this.halfZ) return false;
      const vx = x - sx, vz = z - sz;
      if ((!vx && Math.abs(sx) >= this.halfX) || (!vz && Math.abs(sz) >= this.halfZ)) return false;
      const entryX = vx ? ((vx > 0 ? -this.halfX : this.halfX) - sx) / vx : -Infinity;
      const entryZ = vz ? ((vz > 0 ? -this.halfZ : this.halfZ) - sz) / vz : -Infinity;
      const exitX = vx ? ((vx > 0 ? this.halfX : -this.halfX) - sx) / vx : Infinity;
      const exitZ = vz ? ((vz > 0 ? this.halfZ : -this.halfZ) - sz) / vz : Infinity;
      if (Math.max(entryX, entryZ, 0) >= Math.min(exitX, exitZ, 1)) return false;
      useX = entryX >= entryZ;
    }
    const sign = Math.sign(useX ? (sx || x) : (sz || z)) || 1;
    const nx = sign * (useX ? this.cos : this.sin);
    const nz = sign * (useX ? -this.sin : this.cos);
    const push = (useX ? this.halfX - sign * x : this.halfZ - sign * z) + 0.001;
    rider.x += nx * push;
    rider.z += nz * push;
    const inward = rider.vx * nx + rider.vz * nz;
    if (inward < 0) {
      rider.vx -= inward * nx;
      rider.vz -= inward * nz;
      alignVelocity(rider);
    }
    return true;
  }
}

/** Sweep the relative motion of two rider bodies. Remove only their closing velocity so a glancing pair can slide apart. Returns impact speed or -1 for a miss. */
export function resolveRiderContact(
  a: SkierAgent, b: SkierAgent, startX: number, startZ: number, aFixed: boolean, bFixed: boolean, bodyScale = 1,
): number {
  const endX = a.x - b.x, endZ = a.z - b.z;
  const diameter = bodyScale * BODY_RADIUS * ((a.archetype === 'snake_kid' ? 0.78 : 1) + (b.archetype === 'snake_kid' ? 0.78 : 1));
  if ((aFixed && bFixed) || Math.abs(a.y - b.y) > 1.65 ||
      (Math.min(startX, endX) >= diameter || Math.max(startX, endX) <= -diameter ||
       Math.min(startZ, endZ) >= diameter || Math.max(startZ, endZ) <= -diameter)) return -1;

  let nx = startX, nz = startZ;
  const gap = nx * nx + nz * nz - diameter * diameter;
  if (gap > 0) {
    const dx = endX - startX, dz = endZ - startZ;
    const travelSq = dx * dx + dz * dz, approach = nx * dx + nz * dz;
    const discriminant = approach * approach - travelSq * gap;
    if (approach >= 0 || discriminant <= 0) return -1;
    const time = gap / (-approach + Math.sqrt(discriminant));
    if (time > 1) return -1;
    nx += dx * time;
    nz += dz * time;
  }
  let length = Math.hypot(nx, nz);
  if (length < 1e-6) {
    // Coincident spawns have no geometric normal. Let riders moving apart continue in that direction.
    nx = endX || (endZ ? 0 : 1);
    nz = endZ;
    length = Math.hypot(nx, nz);
  }
  nx /= length;
  nz /= length;
  const overlap = diameter - endX * nx - endZ * nz;
  if (overlap <= 0) return -1;
  const weightA = aFixed ? 0 : bFixed ? 1 : 0.5;
  const weightB = 1 - weightA;
  a.x += nx * overlap * weightA;
  a.z += nz * overlap * weightA;
  b.x -= nx * overlap * weightB;
  b.z -= nz * overlap * weightB;
  const closing = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
  if (closing > 0) {
    // Glancing contact redirects travel immediately. A skier's stance can only turn gradually.
    if (weightA) { a.vx += nx * closing * weightA; a.vz += nz * closing * weightA; alignVelocity(a, 0.25); }
    if (weightB) { b.vx -= nx * closing * weightB; b.vz -= nz * closing * weightB; alignVelocity(b, 0.25); }
  }
  return Math.max(0, closing);
}

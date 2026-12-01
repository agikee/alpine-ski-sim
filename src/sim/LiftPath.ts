export interface LiftPoint { x: number; z: number }

/** Distance along the mapped cable, from boarding to unloading. */
export class LiftPath {
  readonly fractions: number[];
  readonly length: number;
  private readonly points: LiftPoint[];

  constructor(base: LiftPoint, summit: LiftPoint, via: readonly LiftPoint[] = []) {
    this.points = [base];
    const distances = [0];
    for (const p of [...via, summit]) {
      const prev = this.points[this.points.length - 1];
      const distance = Math.hypot(p.x - prev.x, p.z - prev.z);
      if (!distance) continue;
      this.points.push(p);
      distances.push(distances[distances.length - 1] + distance);
    }
    this.length = distances[distances.length - 1];
    this.fractions = distances.map(d => d / (this.length || 1));
  }

  distanceTo(x: number, z: number): number {
    let best = Infinity;
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i-1], b = this.points[i];
      const dx = b.x-a.x, dz = b.z-a.z;
      const t = Math.max(0, Math.min(1, ((x-a.x)*dx + (z-a.z)*dz)/(dx*dx+dz*dz)));
      best = Math.min(best, Math.hypot(x-a.x-t*dx,z-a.z-t*dz));
    }
    return this.points.length > 1 ? best : Math.hypot(x-this.points[0].x,z-this.points[0].z);
  }

  at(t: number) {
    if (this.points.length === 1) return { ...this.points[0], dirX: 0, dirZ: -1 };
    const f = Math.max(0, Math.min(1, t));
    let first = 0, last = this.points.length - 1;
    while (last - first > 1) {
      const mid = (first + last) >>> 1;
      if (this.fractions[mid] <= f) first = mid;
      else last = mid;
    }
    const a = this.points[first], b = this.points[last];
    const span = this.fractions[last] - this.fractions[first];
    const along = (f - this.fractions[first]) / span;
    const dx = b.x - a.x, dz = b.z - a.z;
    return { x: a.x + dx * along, z: a.z + dz * along,
      dirX: dx / (span * this.length), dirZ: dz / (span * this.length) };
  }
}

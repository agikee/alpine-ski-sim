import type { BakedSectorSpec } from '../sim/resorts/sectorTypes.ts';

// Draw the ride corridors on the render grid. The coarser DEM grid can have
// samples farther apart than the entire trail on a multi-kilometre descent.
export function rasterizeMappedPistes(spec: BakedSectorSpec, cols: number, rows: number, mask: Float32Array) {
  mask.fill(0);
  const { minX, maxX, minZ, maxZ } = spec.worldBounds;
  const dx = (maxX-minX)/(cols-1), dz = (maxZ-minZ)/(rows-1);
  const feather = Math.max(2 * spec.worldUnitsPerMeter, Math.max(dx, dz) * 0.65);
  function stroke(ax: number, az: number, bx: number, bz: number, radius: number) {
    const pad = radius + feather;
    const x0 = Math.max(0, Math.ceil((Math.min(ax,bx)-pad-minX)/dx));
    const x1 = Math.min(cols-1, Math.floor((Math.max(ax,bx)+pad-minX)/dx));
    const z0 = Math.max(0, Math.ceil((Math.min(az,bz)-pad-minZ)/dz));
    const z1 = Math.min(rows-1, Math.floor((Math.max(az,bz)+pad-minZ)/dz));
    const vx = bx-ax, vz = bz-az, len2 = vx*vx + vz*vz;
    for (let j = z0; j <= z1; j++) {
      for (let i = x0; i <= x1; i++) {
        const x = minX + i*dx - ax, z = minZ + j*dz - az;
        const t = len2 ? Math.max(0, Math.min(1, (x*vx+z*vz)/len2)) : 0;
        const dist = Math.hypot(x-t*vx, z-t*vz);
        const alpha = Math.max(0, Math.min(1, (pad-dist)/(2*feather)));
        const index = j*cols+i;
        mask[index] = Math.max(mask[index], alpha*alpha*(3-2*alpha));
      }
    }
  }
  for (const trail of spec.trails) {
    for (let i = 1; i < trail.points.length; i++) {
      const a = trail.points[i-1], b = trail.points[i];
      stroke(a.x, a.z, b.x, b.z, trail.halfWidth);
    }
  }
  const { lift } = spec;
  stroke(lift.baseX, lift.baseZ, lift.baseX, lift.baseZ, 20*spec.worldUnitsPerMeter);
  stroke(lift.summitX, lift.summitZ, lift.summitX, lift.summitZ, 16*spec.worldUnitsPerMeter);
}

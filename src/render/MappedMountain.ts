import * as THREE from 'three';
import { reviewedSummit } from '../sim/resorts/courseReviews.ts';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { registerLandscape, nearestMappedLine } from '../sim/resorts/landscape.ts';
import { type NetworkCourse, type NetworkTerrain, type ResortNetwork } from '../sim/resorts/resortNetwork.ts';

export function computeAlpineReliefColor(elevNorm: number, slopeY: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, elevNorm));
  // Lower valley winter pine-slate -> mid-mountain frosted snow -> bright alpine summit snow
  let r: number;
  let g: number;
  let b: number;
  if (t < 0.35) {
    const u = t / 0.35;
    r = 0.48 + (0.74 - 0.48) * u;
    g = 0.59 + (0.81 - 0.59) * u;
    b = 0.61 + (0.88 - 0.61) * u;
  } else if (t < 0.72) {
    const u = (t - 0.35) / 0.37;
    r = 0.74 + (0.89 - 0.74) * u;
    g = 0.81 + (0.93 - 0.81) * u;
    b = 0.88 + (0.97 - 0.88) * u;
  } else {
    const u = (t - 0.72) / 0.28;
    r = 0.89 + (0.97 - 0.89) * u;
    g = 0.93 + (0.985 - 0.93) * u;
    b = 0.97 + (1.0 - 0.97) * u;
  }
  // Steep alpine cliff faces expose cool granite slate through the snowpack
  const rockMask = Math.max(0, Math.min(1, (0.82 - slopeY) / 0.28)) * 0.55;
  r = r * (1 - rockMask) + 0.46 * rockMask;
  g = g * (1 - rockMask) + 0.52 * rockMask;
  b = b * (1 - rockMask) + 0.60 * rockMask;
  return [r, g, b];
}

/**
 * Builds an outward-facing slate-granite architectural plinth skirt around the
 * 4 outer perimeter chains of a terrain PlaneGeometry plus a solid base cap,
 * turning the floating topographic sheet into a museum-grade 3D relief block.
 */
export function buildReliefPlinthGeometry(
  positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  cols: number,
  rows: number,
  baseY: number,
): THREE.BufferGeometry {
  const segCount = 2 * cols + 2 * rows;
  // 2 triangles (6 vertices) per perimeter segment + 2 triangles (6 vertices) for the bottom cap
  const totalVerts = (segCount + 1) * 6;
  const posArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);
  let cursor = 0;

  const topR = 0.34, topG = 0.40, topB = 0.49;
  const botR = 0.16, botG = 0.18, botB = 0.25;

  const pushTri = (
    ax: number, ay: number, az: number, ar: number, ag: number, ab: number,
    bx: number, by: number, bz: number, br: number, bg: number, bb: number,
    cx: number, cy: number, cz: number, cr: number, cg: number, cb: number,
  ) => {
    posArr[cursor] = ax; posArr[cursor + 1] = ay; posArr[cursor + 2] = az;
    colArr[cursor] = ar; colArr[cursor + 1] = ag; colArr[cursor + 2] = ab;
    cursor += 3;
    posArr[cursor] = bx; posArr[cursor + 1] = by; posArr[cursor + 2] = bz;
    colArr[cursor] = br; colArr[cursor + 1] = bg; colArr[cursor + 2] = bb;
    cursor += 3;
    posArr[cursor] = cx; posArr[cursor + 1] = cy; posArr[cursor + 2] = cz;
    colArr[cursor] = cr; colArr[cursor + 1] = cg; colArr[cursor + 2] = cb;
    cursor += 3;
  };

  const pushWall = (idxA: number, idxB: number) => {
    const ax = positions.getX(idxA), ay = positions.getY(idxA), az = positions.getZ(idxA);
    const bx = positions.getX(idxB), by = positions.getY(idxB), bz = positions.getZ(idxB);
    pushTri(ax, ay, az, topR, topG, topB, ax, baseY, az, botR, botG, botB, bx, by, bz, topR, topG, topB);
    pushTri(bx, by, bz, topR, topG, topB, ax, baseY, az, botR, botG, botB, bx, baseY, bz, botR, botG, botB);
  };

  const stride = cols + 1;
  // South edge (+Z outward): j = rows, i = 0 -> cols
  for (let i = 0; i < cols; i++) pushWall(rows * stride + i, rows * stride + i + 1);
  // East edge (+X outward): i = cols, j = rows -> 0
  for (let j = rows; j > 0; j--) pushWall(j * stride + cols, (j - 1) * stride + cols);
  // North edge (-Z outward): j = 0, i = cols -> 0
  for (let i = cols; i > 0; i--) pushWall(i, i - 1);
  // West edge (-X outward): i = 0, j = 0 -> rows
  for (let j = 0; j < rows; j++) pushWall(j * stride, (j + 1) * stride);

  // Solid bottom cap (-Y outward)
  const nw = 0;
  const ne = cols;
  const sw = rows * stride;
  const se = rows * stride + cols;
  pushTri(
    positions.getX(nw), baseY, positions.getZ(nw), botR, botG, botB,
    positions.getX(ne), baseY, positions.getZ(ne), botR, botG, botB,
    positions.getX(se), baseY, positions.getZ(se), botR, botG, botB,
  );
  pushTri(
    positions.getX(nw), baseY, positions.getZ(nw), botR, botG, botB,
    positions.getX(se), baseY, positions.getZ(se), botR, botG, botB,
    positions.getX(sw), baseY, positions.getZ(sw), botR, botG, botB,
  );

  const plinthGeo = new THREE.BufferGeometry();
  plinthGeo.setAttribute('position', new THREE.BufferAttribute(posArr.subarray(0, cursor), 3));
  plinthGeo.setAttribute('color', new THREE.BufferAttribute(colArr.subarray(0, cursor), 3));
  plinthGeo.computeVertexNormals();
  return plinthGeo;
}

function runStrokeColor(grade: string): string {
  switch (grade) {
    case 'novice':
    case 'easy':
      return '#1d8a4e';
    case 'intermediate':
      return '#2262d6';
    case 'advanced':
    case 'expert':
    case 'freeride':
      return '#1c2434';
    default:
      return '#527396';
  }
}

// One draped texture keeps every source vertex and multipart outline without
// building a separate mesh, or adding a draw call, for every run or chair.
function trailTexture(
  network: ResortNetwork,
  west: number,
  north: number,
  width: number,
  depth: number,
  course?: NetworkCourse,
  backdropOnly = false,
) {
  const canvas = document.createElement('canvas');
  const pxPerM = Math.min(1, 2048 / Math.max(width, depth));
  canvas.width = Math.ceil(width * pxPerM);
  canvas.height = Math.ceil(depth * pxPerM);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / depth, -west * canvas.width / width, -north * canvas.height / depth);
  // Neutral white canvas lets the winter-alpine vertex-color relief shine through cleanly.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(west, north, width, depth);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const layer of ['area', 'run', 'lift']) {
    for (const f of network.features) {
      if ((f.area ? 'area' : f.kind === 'lift' ? 'lift' : 'run') !== layer) continue;
      ctx.beginPath();
      for (const path of f.paths) {
        if (path.length < 2) continue;
        ctx.moveTo(path[0][0], path[0][1]);
        for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0], path[i][1]);
        if (f.area) ctx.closePath();
      }
      if (f.area) {
        ctx.fillStyle = backdropOnly ? 'rgba(242, 248, 255, 0.36)' : 'rgba(235, 246, 255, 0.55)';
        ctx.fill('evenodd');
      } else if (f.kind === 'lift') {
        if (backdropOnly) {
          ctx.strokeStyle = 'rgba(56, 74, 98, 0.34)';
          ctx.lineWidth = Math.max(3, 1.4 / pxPerM);
          ctx.setLineDash([ctx.lineWidth * 3, ctx.lineWidth * 1.6]);
          ctx.stroke();
        } else {
          const liftW = Math.max(7, 3.2 / pxPerM);
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
          ctx.lineWidth = liftW * 1.65;
          ctx.stroke();
          ctx.strokeStyle = '#c81e2b';
          ctx.lineWidth = liftW;
          ctx.setLineDash([liftW * 2.6, liftW * 1.35]);
          ctx.stroke();
        }
      } else if (backdropOnly) {
        // Subtle natural snow-cut ski glades on surrounding mountains behind the active 3D lift sector.
        ctx.setLineDash([]);
        const gladeW = Math.max(10, 3.4 / pxPerM);
        ctx.strokeStyle = 'rgba(176, 198, 218, 0.24)';
        ctx.lineWidth = gladeW * 1.35;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(245, 250, 255, 0.62)';
        ctx.lineWidth = gladeW;
        ctx.stroke();
      } else {
        ctx.setLineDash([]);
        // Crisp pale snow casing then bold difficulty-coded centerline so trails pop across wide resorts.
        const coreW = Math.max(14, 6.2 / pxPerM);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.lineWidth = coreW * 1.65;
        ctx.stroke();
        ctx.strokeStyle = runStrokeColor(f.grade);
        ctx.lineWidth = coreW;
        ctx.stroke();
      }
    }
  }
  if (course) {
    ctx.setLineDash([]);
    ctx.lineWidth = Math.max(14, 6 / pxPerM);
    ctx.strokeStyle = '#1866b1';
    for (const section of course.sections) {
      const path = network.features.find(f => f.id === section.runId)!.paths[0];
      ctx.beginPath();
      ctx.moveTo(path[0][0], path[0][1]);
      for (const p of path.slice(1)) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      if (section === course.sections.at(-1)) {
        const [x,z] = path.at(-1)!;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, z, ctx.lineWidth * 1.6, 0, 2*Math.PI);
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export class MappedMountain {
  readonly scene = new THREE.Scene();
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  readonly context: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  private readonly plinth: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  readonly bounds: THREE.Box3;
  readonly baseDirection = new THREE.Vector2(0, 1);
  private readonly registrationBounds = new THREE.Vector4();
  private readonly mapToSector = new THREE.Matrix4();
  private readonly registered = { value: 0 };
  readonly labels: { name: string; point: THREE.Vector3 }[] = [];

  private readonly ray = new THREE.Raycaster();
  private readonly material: THREE.MeshLambertMaterial;
  private readonly baseMap: THREE.CanvasTexture;
  private readonly contextMap: THREE.CanvasTexture;
  private readonly textureBounds: [number, number, number, number];
  private selectedCourse?: NetworkCourse;

  constructor(readonly network: ResortNetwork, readonly terrain: NetworkTerrain) {
    // Keep source DEM nodes, in metres, including a small real-terrain apron.
    const { step, margin } = terrain;
    const apron = Math.min(margin, Math.max(96, Math.max(...network.size) * 0.075));
    const start = Math.max(0, Math.floor((margin - apron) / step));
    const west = start * step - margin, north = west;
    const cols = Math.min(terrain.cols - 1, Math.ceil((network.size[0] + margin + apron) / step)) - start;
    const rows = Math.min(terrain.rows - 1, Math.ceil((network.size[1] + margin + apron) / step)) - start;
    const width = cols * step, depth = rows * step;
    this.textureBounds = [west, north, width, depth];
    const geo = new THREE.PlaneGeometry(width, depth, cols, rows);
    const positions = geo.getAttribute('position');
    let minH = Infinity;
    let maxH = -Infinity;
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const x = west + i * step, z = north + j * step;
        const h = terrain.height(x, z);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        positions.setXYZ(j * (cols + 1) + i, x, h, z);
      }
    }
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const normals = geo.getAttribute('normal');
    const vCount = positions.count;
    const colors = new Float32Array(vCount * 3);
    const spanH = Math.max(1, maxH - minH);
    const reliefColor = new THREE.Color();
    for (let k = 0; k < vCount; k++) {
      const elevNorm = (positions.getY(k) - minH) / spanH;
      const slopeY = normals.getY(k);
      const [r, g, b] = computeAlpineReliefColor(elevNorm, slopeY);
      // Convert sRGB hypsometric ramp to linear vertex color space so valleys stay pine-slate & summits stay crisp snow.
      reliefColor.setRGB(r, g, b, THREE.SRGBColorSpace);
      colors[k * 3] = reliefColor.r;
      colors[k * 3 + 1] = reliefColor.g;
      colors[k * 3 + 2] = reliefColor.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.baseMap = trailTexture(network, west, north, width, depth);
    this.contextMap = trailTexture(network, west, north, width, depth, undefined, true);
    this.material = new THREE.MeshLambertMaterial({ map: this.baseMap, vertexColors: true });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = 'Whole resort terrain';
    const scale = 480 / Math.max(width, depth);
    const centre = geo.boundingBox!.getCenter(new THREE.Vector3());
    this.mesh.scale.setScalar(scale);
    this.mesh.position.copy(centre).multiplyScalar(-scale);
    this.scene.add(this.mesh);
    this.bounds = new THREE.Box3().setFromObject(this.mesh);
    const plinthBaseY = minH - Math.max(95, spanH * 0.18);
    const plinthGeo = buildReliefPlinthGeometry(positions, cols, rows, plinthBaseY);
    const plinthMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.plinth = new THREE.Mesh(plinthGeo, plinthMat);
    this.plinth.name = 'Whole resort relief plinth';
    this.plinth.scale.copy(this.mesh.scale);
    this.plinth.position.copy(this.mesh.position);
    this.scene.add(this.plinth);
    this.scene.background = new THREE.Color(0xc8dcf0);
    // Raking Swiss-cartography oblique lighting carves sunlit snow ridges & cool glacial shadow bowls
    this.scene.add(new THREE.HemisphereLight(0xf4f8ff, 0x4b688d, 0.96));
    const sun = new THREE.DirectionalLight(0xfff9ee, 2.55);
    sun.position.set(-3.2, 3.6, 2.8);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xa9ccf8, 0.58);
    fill.position.set(3.6, 1.9, -2.4);
    this.scene.add(fill);

    const outer = this.material.clone();
    outer.map = this.contextMap;
    outer.onBeforeCompile = shader => {
      shader.uniforms.sectorBounds = { value: this.registrationBounds };
      shader.vertexShader = 'uniform vec4 sectorBounds;\nvarying vec2 sectorXZ;\n' + shader.vertexShader.replace('#include <project_vertex>', `
        vec4 ctxWorld = modelMatrix * vec4(transformed, 1.0);
        sectorXZ = ctxWorld.xz;
        vec2 ctxIn = min(sectorXZ - sectorBounds.xy, sectorBounds.zw - sectorXZ);
        float ctxDepth = min(ctxIn.x, ctxIn.y);
        if (ctxDepth > 0.0) {
          ctxWorld.y -= smoothstep(0.0, 26.0, ctxDepth) * 42.0;
        }
        vec4 mvPosition = viewMatrix * ctxWorld;
        gl_Position = projectionMatrix * mvPosition;
      `);
      shader.fragmentShader = 'uniform vec4 sectorBounds; varying vec2 sectorXZ;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
        #include <clipping_planes_fragment>
        vec2 fIn = min(sectorXZ - sectorBounds.xy, sectorBounds.zw - sectorXZ);
        if (min(fIn.x, fIn.y) > 16.0) discard;
      `);
    };
    this.material.onBeforeCompile = shader => {
      shader.uniforms.activeSectorBounds = { value: this.registrationBounds };
      shader.uniforms.mapToSector = { value: this.mapToSector };
      shader.uniforms.registered = this.registered;
      shader.vertexShader = 'uniform mat4 mapToSector; varying vec2 liftArea; varying float metresASL;\n' +
        shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\nliftArea = (mapToSector * vec4(position, 1.0)).xz; metresASL = position.y;');
      shader.fragmentShader = 'uniform vec4 activeSectorBounds; uniform float registered; varying vec2 liftArea; varying float metresASL;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `
          #include <map_fragment>
          float contour = abs(fract(metresASL / 50.0 + 0.5) - 0.5) * 50.0;
          diffuseColor.rgb *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, max(0.7, fwidth(metresASL)), contour));
          vec2 edges = min(liftArea - activeSectorBounds.xy, activeSectorBounds.zw - liftArea);
          float inset = min(edges.x, edges.y);
          float pixel = max(fwidth(inset), 0.05);
          float border = 1.0 - smoothstep(0.0, pixel * 2.2, abs(inset));
          float halo = (1.0 - smoothstep(pixel * 1.6, pixel * 4.0, abs(inset))) * 0.5;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), registered * halo);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.267, 0.247, 0.898), registered * border);
        `);
    };
    // Space station names across the map. Keep unnamed installations drawn.
    const stations = network.features.filter(f => f.kind === 'lift' && !f.area).map(f => {
      const line = f.paths[0], first = line[0], last = line[line.length - 1];
      const firstHigher = terrain.height(first[0], first[1]) > terrain.height(last[0], last[1]);
      const [p, base] = firstHigher ? [first, last] : [last, first];
      const name = reviewedSummit(network.resortId, f.id) || f.label || f.name.split(', ').find(n => /^[a-zA-Z]/.test(n)) || f.name || f.ref;
      return { name, point: this.mesh.localToWorld(new THREE.Vector3(p[0], terrain.height(p[0], p[1]), p[1])),
        baseDirection: new THREE.Vector2(base[0]-p[0], base[1]-p[1]),
        span: Math.hypot(first[0]-last[0], first[1]-last[1]) };
    }).sort((a, b) => b.span - a.span);
    if (stations[0]?.span) this.baseDirection.copy(stations[0].baseDirection).normalize();
    for (const station of stations) {
      if (this.labels.length === 5) break;
      if (!station.name) continue;
      if (this.labels.every(l => Math.hypot(l.point.x-station.point.x, l.point.z-station.point.z) > 66))
        this.labels.push(station);
    }
    this.context = new THREE.Mesh(geo, outer);
    this.context.name = 'Mapped surrounding terrain';
    this.context.visible = false;
  }

  selectCourse(id?: string) {
    const course = this.network.courses?.find(c => c.runId === id);
    if (course === this.selectedCourse) return;
    if (this.material.map !== this.baseMap) this.material.map?.dispose();
    this.material.map = course ? trailTexture(this.network, ...this.textureBounds, course) : this.baseMap;
    this.selectedCourse = course;
  }

  align(sector: ResortSectorTerrain) {
    const { spec } = sector;
    const pose = registerLandscape(this.network, this.terrain, spec, sector.getElevation(spec.lift.baseX, spec.lift.baseZ));
    this.context.visible = !!pose;
    this.registered.value = pose ? 1 : 0;
    if (!pose) return;
    const m = this.context;
    m.rotation.y = Math.PI + pose.angle;
    m.scale.setScalar(pose.scale);
    const offset = new THREE.Vector3(pose.east, pose.ground, pose.south)
      .multiplyScalar(pose.scale).applyQuaternion(m.quaternion);
    m.position.set(pose.localX, pose.localY, pose.localZ).sub(offset);
    m.updateMatrix();
    this.mapToSector.copy(m.matrix);
    const b = sector.worldBounds;
    this.registrationBounds.set(b.minX, b.minZ, b.maxX, b.maxZ);
  }

  featureAt(ndc: THREE.Vector2, camera: THREE.PerspectiveCamera, viewportHeight: number) {
    this.ray.setFromCamera(ndc, camera);
    const hit = this.ray.intersectObject(this.mesh, false)[0];
    if (!hit) return;
    const point = this.mesh.worldToLocal(hit.point);
    const pixelsToM = 2 * hit.distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / (viewportHeight * this.mesh.scale.x);
    return nearestMappedLine(this.network.features, point.x, point.z, Math.min(50, Math.max(8, pixelsToM * 7)));
  }

  dispose() {
    this.context.removeFromParent();
    this.selectCourse();
    this.mesh.geometry.dispose();
    this.plinth.geometry.dispose();
    this.plinth.material.dispose();
    this.baseMap.dispose();
    this.contextMap.dispose();
    this.material.dispose();
    this.context.material.dispose();
    this.scene.clear();
  }
}

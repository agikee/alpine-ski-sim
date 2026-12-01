import * as THREE from 'three';
import { reviewedSummit } from '../sim/resorts/courseReviews.ts';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { registerLandscape, nearestMappedLine } from '../sim/resorts/landscape.ts';
import { type NetworkCourse, type NetworkTerrain, type ResortNetwork } from '../sim/resorts/resortNetwork.ts';

// One draped texture keeps every source vertex and multipart outline without
// building a separate mesh, or adding a draw call, for every run or chair.
function trailTexture(network: ResortNetwork, west: number, north: number, width: number, depth: number, course?: NetworkCourse) {
  const canvas = document.createElement('canvas');
  const pxPerM = Math.min(1, 2048 / Math.max(width, depth));
  canvas.width = Math.ceil(width * pxPerM);
  canvas.height = Math.ceil(depth * pxPerM);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / depth, -west * canvas.width / width, -north * canvas.height / depth);
  ctx.fillStyle = '#67887d';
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
        ctx.fillStyle = '#d4e1de';
        ctx.fill('evenodd');
      } else {
        const lift = f.kind === 'lift';
        ctx.strokeStyle = lift ? '#263448' : '#f6fbfa';
        // Cartographic strokes distinguish lines from surveyed piste polygons.
        ctx.lineWidth = Math.max(lift ? 4 : 10, (lift ? 1.8 : 3.5) / pxPerM);
        ctx.setLineDash(lift ? [ctx.lineWidth * 3, ctx.lineWidth * 1.6] : []);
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
  readonly bounds: THREE.Box3;
  readonly baseDirection = new THREE.Vector2(0, 1);
  private readonly registrationBounds = new THREE.Vector4();
  private readonly mapToSector = new THREE.Matrix4();
  private readonly registered = { value: 0 };
  readonly labels: { name: string; point: THREE.Vector3 }[] = [];

  private readonly ray = new THREE.Raycaster();
  private readonly material: THREE.MeshLambertMaterial;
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
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const x = west + i * step, z = north + j * step;
        positions.setXYZ(j * (cols + 1) + i, x, terrain.height(x, z), z);
      }
    }
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    const map = trailTexture(network, west, north, width, depth);
    this.material = new THREE.MeshLambertMaterial({ map });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = 'Whole resort terrain';
    const scale = 480 / Math.max(width, depth);
    const centre = geo.boundingBox!.getCenter(new THREE.Vector3());
    this.mesh.scale.setScalar(scale);
    this.mesh.position.copy(centre).multiplyScalar(-scale);
    this.scene.add(this.mesh);
    this.bounds = new THREE.Box3().setFromObject(this.mesh);
    this.scene.background = new THREE.Color(0xdbe6e9);
    this.scene.add(new THREE.HemisphereLight(0xeef5ff, 0x789992, 1.65));
    const sun = new THREE.DirectionalLight(0xfff6e1, 2.1);
    sun.position.set(-3, 3, -2);
    this.scene.add(sun);

    const outer = this.material.clone();
    outer.onBeforeCompile = shader => {
      shader.uniforms.sectorBounds = { value: this.registrationBounds };
      shader.vertexShader = 'varying vec2 sectorXZ;\n' + shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nsectorXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
      shader.fragmentShader = 'uniform vec4 sectorBounds; varying vec2 sectorXZ;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nif (all(greaterThanEqual(sectorXZ, sectorBounds.xy)) && all(lessThanEqual(sectorXZ, sectorBounds.zw))) discard;');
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
          float border = 1.0 - smoothstep(0.0, pixel * 1.6, abs(inset));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.40, 0.09), registered * border);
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
    const original = this.context.material.map;
    if (this.material.map !== original) this.material.map?.dispose();
    this.material.map = course ? trailTexture(this.network, ...this.textureBounds, course) : original;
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
    this.material.map?.dispose();
    this.material.dispose();
    this.context.material.dispose();
    this.scene.clear();
  }
}

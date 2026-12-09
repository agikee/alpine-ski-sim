import * as THREE from 'three';
import { getBaseElevation, getEastTrailCenterX, getWestTrailCenterX, ridgedFbm } from '../sim/BowlTerrain.ts';
import type { MountainConditionsSnapshot } from '../sim/MountainConditionsEngine.ts';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import type { LightingMode, PerformanceMode } from '../sim/types.ts';

interface FloodlightUnit {
  pole: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial>;
  fixture: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  lens: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  cone: THREE.Mesh;
  light: THREE.PointLight;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface FloodlightPlacement {
  x: number;
  z: number;
  aimX: number;
  aimZ: number;
  castPointLight: boolean;
}

export const NIGHT_FLOODLIGHT_INTENSITY = 1900;

export function computeRidgeAnchorBounds(sector: ResortSectorTerrain): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
} {
  const sb = sector.snowBounds;
  const liftBaseY = sector.getElevation(sector.spec.lift.baseX, sector.spec.lift.baseZ);
  const liftSummitY = sector.getElevation(sector.spec.lift.summitX, sector.spec.lift.summitZ);
  const lowY = Math.min(liftBaseY, liftSummitY);
  const highY = Math.max(liftBaseY, liftSummitY, sector.localSummitY);
  return {
    minX: sb.minX + 14,
    maxX: sb.maxX - 14,
    minZ: sb.minZ + 8,
    maxZ: sb.minZ + (sb.maxZ - sb.minZ) * 0.40,
    minY: lowY + (highY - lowY) * 0.68,
    maxY: highY,
  };
}

export function computeSectorFloodlightPlacements(sector: ResortSectorTerrain): FloodlightPlacement[] {
  const placements: FloodlightPlacement[] = [];
  const isNiseko = sector.spec.resortId === 'niseko-jp';
  const rankedTrails = sector.compiledTrails
    .map((ct, idx) => ({
      ct,
      idx,
      span: ct.totalLen * Math.max(0.12, ct.coreEndP - ct.coreStartP),
      isEasyOrInt: ct.spec.difficulty === 'easy' || ct.spec.difficulty === 'intermediate',
    }))
    .sort((a, b) => {
      const aScore = a.span * (a.isEasyOrInt ? 1.25 : 0.78);
      const bScore = b.span * (b.isEasyOrInt ? 1.25 : 0.78);
      return bScore - aScore;
    });
  const primaryNightIdx = rankedTrails[0]?.idx ?? sector.primaryGroomTrailIdx;
  const trailIndices = isNiseko
    ? [
        primaryNightIdx,
        ...rankedTrails
          .filter((x) => x.idx !== primaryNightIdx && x.isEasyOrInt)
          .slice(0, 2)
          .map((x) => x.idx),
      ]
    : [primaryNightIdx];
  const sb = sector.snowBounds;
  let pointLightsUsed = 0;
  for (const tIdx of trailIndices) {
    const ct = sector.compiledTrails[tIdx];
    if (!ct) continue;
    const pSpan = Math.max(0.12, ct.coreEndP - ct.coreStartP);
    const polesOnRun = isNiseko ? (tIdx === primaryNightIdx ? 6 : 4) : 8;
    for (let i = 0; i < polesOnRun; i++) {
      const prog = ct.coreStartP + (0.08 + (i / Math.max(1, polesOnRun - 1)) * 0.84) * pSpan;
      const pt = sector.samplePointAtProgress(tIdx, prog);
      const preferredSide = i % 2 === 0 ? -1 : 1;
      let chosenX: number | null = null;
      let chosenZ: number | null = null;
      // Keep night floodlight poles strictly off-piste (never inside adjacent merged ski runs).
      const candidateOffsets = [4.0, 6.5, 9.5, 13.0];
      outer: for (const extra of candidateOffsets) {
        for (const side of [preferredSide, -preferredSide]) {
          const offset = (ct.spec.halfWidth + extra) * side;
          const cx = pt.x + pt.rightX * offset;
          const cz = pt.z + pt.rightZ * offset;
          if (cx < sb.minX + 6 || cx > sb.maxX - 6 || cz < sb.minZ + 6 || cz > sb.maxZ - 6) continue;
          const info = sector.getTrailInfo(cx, cz);
          if ((info.outsidePisteDist ?? 0) >= 1.2) {
            chosenX = cx;
            chosenZ = cz;
            break outer;
          }
        }
      }
      if (chosenX === null || chosenZ === null) continue;
      const tooClose = placements.some((existing) => Math.hypot(existing.x - chosenX!, existing.z - chosenZ!) < 18);
      if (tooClose) continue;
      const castPointLight = pointLightsUsed < 8 && (!isNiseko || i % 2 === 0 || tIdx === primaryNightIdx);
      if (castPointLight) pointLightsUsed++;
      placements.push({
        x: chosenX,
        z: chosenZ,
        aimX: pt.x,
        aimZ: pt.z + pt.tangentZ * 10,
        castPointLight,
      });
    }
  }
  return placements;
}

export class AlpineAtmosphere {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fillLight: THREE.DirectionalLight;
  public readonly skyMesh: THREE.Mesh;
  public readonly distantMountains: THREE.Mesh;
  private readonly yoteiVolcanoMesh: THREE.Mesh;
  public readonly fog: THREE.FogExp2;
  public readonly sunDirection = new THREE.Vector3(-0.68, 0.34, -0.65).normalize();

  private readonly skyUniforms: {
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uGroundColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uNightFactor: { value: number };
    uCloudCover: { value: number };
  };

  private readonly distMountainUniforms: {
    uAerialHazeColor: { value: THREE.Color };
    uNightFactor: { value: number };
    uCloudCover: { value: number };
    uHasLakeVista: { value: number };
    uVistaType: { value: number };
  };

  private readonly coneMat: THREE.ShaderMaterial;
  private readonly floodlights: FloodlightUnit[] = [];
  private readonly floodGroup = new THREE.Group();
  private readonly weatherPoints: THREE.Points;
  private readonly weatherPos: Float32Array;
  private readonly weatherSeeds: Float32Array;
  public readonly spindriftPoints: THREE.Points;
  private readonly spindriftPos: Float32Array;
  private readonly spindriftSeeds: Float32Array;
  private ridgeAnchorBounds = { minX: -185, maxX: 185, minZ: -295, maxZ: -115, minY: 96, maxY: 162 };
  private ridgeElevFn: (x: number, z: number) => number = getBaseElevation;
  private activeSnowfallCmHr = 0;
  private activeWindKmh = 20;
  private activeWindRelRad = 0;
  private activeWindGustKmh = 25;
  private particleDensityScale = 0.85;
  private mode: LightingMode = 'golden_hour';
  private readonly cTmpA = new THREE.Color();
  private readonly cTmpB = new THREE.Color();
  private readonly cTmpC = new THREE.Color();
  private readonly vTargetOffset = new THREE.Vector3(0, 62, 10);
  private shadowSunDist = 360;

  constructor(scene: THREE.Scene, private readonly renderer: THREE.WebGLRenderer) {
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;

    // 1. Primary Alpine Sun DirectionalLight (1536x1536 soft diorama shadows; High tier uses 2048x2048)
    this.sunLight = new THREE.DirectionalLight(0xffd4a3, 3.15);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1536, 1536);
    this.sunLight.shadow.camera.near = 25;
    this.sunLight.shadow.camera.far = 960;
    this.sunLight.shadow.camera.left = -215;
    this.sunLight.shadow.camera.right = 215;
    this.sunLight.shadow.camera.top = 325;
    this.sunLight.shadow.camera.bottom = -325;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.032;
    this.sunLight.target.position.set(0, 62, 10);
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // 2. High-Altitude Rayleigh Sky / Glacial Snow Bounce Fill
    this.hemiLight = new THREE.HemisphereLight(0x76b0f0, 0x41608e, 0.98);
    scene.add(this.hemiLight);

    // 3. Soft Opposite Rim / Bounce Fill
    this.fillLight = new THREE.DirectionalLight(0x88b4e6, 0.42);
    this.fillLight.position.set(160, 140, 220);
    scene.add(this.fillLight);

    // 4. Crisp High-Altitude Valley Mist
    this.fog = new THREE.FogExp2(0xcfd9e6, 0.00046);
    scene.fog = this.fog;

    // 5. Procedural Atmospheric Sky Dome + Cool Aerial Horizon Haze
    this.skyUniforms = {
      uZenithColor: { value: new THREE.Color(0x163d7a) },
      uHorizonColor: { value: new THREE.Color(0xe8d5c4) },
      uGroundColor: { value: new THREE.Color(0x6b82a3) },
      uSunDir: { value: this.sunDirection.clone() },
      uSunColor: { value: new THREE.Color(0xffe1b0) },
      uNightFactor: { value: 0.0 },
      uCloudCover: { value: 0.1 },
    };

    const skyGeo = new THREE.SphereGeometry(1650, 48, 32);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: this.skyUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uNightFactor;
        uniform float uCloudCover;
        varying vec3 vWorldDir;

        float starHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float skyHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float skyNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(skyHash21(i), skyHash21(i + vec2(1.0, 0.0)), u.x),
            mix(skyHash21(i + vec2(0.0, 1.0)), skyHash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = dir.y;
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0001);
          float overcast = clamp(uCloudCover, 0.0, 1.0) * (1.0 - uNightFactor);
          vec3 col;
          if (h >= 0.0) {
            float skyCurve = pow(max(0.0001, clamp(h, 0.0, 1.0)), mix(0.36, 0.48, overcast));
            col = mix(uHorizonColor, uZenithColor, skyCurve);
          } else {
            col = mix(uHorizonColor, uGroundColor, clamp(-h * 3.5, 0.0, 1.0));
          }

          // Procedural wispy high-altitude cirrus & layered alpine stratus deck (3-octave FBM)
          if (h > 0.005) {
            vec2 cloudUv = dir.xz / max(0.16, h + 0.18);
            float n1 = skyNoise(cloudUv * vec2(1.25, 2.05) + vec2(1.7, -0.9));
            float n2 = skyNoise(cloudUv * vec2(3.6, 4.8) - vec2(0.8, 2.1));
            float n3 = skyNoise(cloudUv * vec2(8.8, 11.2) + vec2(3.1, -1.4));
            float cloudShape = clamp(n1 * 0.54 + n2 * 0.30 + n3 * 0.16, 0.0, 1.0);
            float coverThresh = mix(0.74, 0.22, smoothstep(0.06, 0.92, overcast));
            float cloudDensity = smoothstep(coverThresh - 0.16, coverThresh + 0.22, cloudShape) * smoothstep(0.01, 0.20, h);
            float cloudOpacity = smoothstep(0.03, 0.32, overcast) * mix(0.32, 0.86, overcast);
            float silverRim = pow(sunDot, 6.0) * 0.24 * (1.0 - overcast * 0.45);
            vec3 cloudLit = mix(vec3(0.96, 0.98, 1.0), uSunColor * 0.95 + vec3(0.22), silverRim);
            vec3 clearCloudBase = vec3(0.84, 0.89, 0.96);
            vec3 stormCloudBase = mix(vec3(0.75, 0.80, 0.87), vec3(0.67, 0.73, 0.81), smoothstep(0.0, 0.72, h));
            vec3 cloudBase = mix(clearCloudBase, stormCloudBase, smoothstep(0.22, 0.85, overcast));
            vec3 cloudCol = mix(cloudBase, cloudLit, clamp(0.46 + (n1 * 0.6 + n3 * 0.4) * 0.42 - overcast * 0.18, 0.28, 0.98));
            float horizonSoft = mix(0.24, 0.88, smoothstep(0.02, 0.26, h));
            col = mix(col, cloudCol, cloudDensity * horizonSoft * cloudOpacity * (1.0 - uNightFactor));
          }

          float haloExp = mix(mix(42.0, 6.0, overcast), 145.0, uNightFactor);
          float wideGlow = pow(sunDot, mix(7.5, 2.8, overcast)) * mix(0.15, 0.08, overcast) * mix(1.0, 0.09, uNightFactor);
          float mieHalo = pow(sunDot, haloExp) * mix(0.42, 0.10, overcast) * mix(1.0, 0.24, uNightFactor);
          float sunVis = smoothstep(0.76, 0.18, overcast);
          float discInner = mix(0.99974, 0.99968, uNightFactor);
          float discOuter = mix(0.99993, 0.99982, uNightFactor);
          float sunDisc = smoothstep(discInner, discOuter, sunDot) * sunVis * mix(2.4, 1.38, uNightFactor);
          col += uSunColor * (wideGlow + mieHalo + sunDisc);

          if (uNightFactor > 0.15 && h > 0.03) {
            vec3 starGrid = dir * 180.0;
            vec3 cell = floor(starGrid);
            vec3 local = fract(starGrid) - 0.5;
            float st = starHash(cell);
            if (st > 0.962) {
              vec3 jitter = vec3(
                starHash(cell + vec3(13.1, 0.0, 0.0)) - 0.5,
                starHash(cell + vec3(0.0, 29.7, 0.0)) - 0.5,
                starHash(cell + vec3(0.0, 0.0, 47.3)) - 0.5
              ) * 0.52;
              float dist = length(local - jitter);
              float mag = smoothstep(0.962, 1.0, st);
              float radius = mix(0.14, 0.24, mag);
              float pinpoint = smoothstep(radius, 0.0, dist);
              float core = smoothstep(radius * 0.50, 0.0, dist);
              vec3 starTint = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.94, 0.84), starHash(cell + vec3(7.3, 19.1, 3.7)));
              float clearSky = (1.0 - uCloudCover * 0.88) * smoothstep(0.03, 0.12, h);
              col += starTint * (pinpoint * 0.65 + core * 1.35) * (0.45 + mag * 0.95) * uNightFactor * clearSky;
            }
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyMesh);

    this.distMountainUniforms = {
      uAerialHazeColor: { value: new THREE.Color(0xc5d5ea) },
      uNightFactor: { value: 0.0 },
      uCloudCover: { value: 0.1 },
      uHasLakeVista: { value: 1.0 },
      uVistaType: { value: 1.0 },
    };

    // 6. Fractured 360-deg Distant Alpine Mountain, Coast Glaciers, Lake Tahoe & Mount Yotei Stratocone Backdrop
    this.distantMountains = this.buildDistantAlpineRange();
    scene.add(this.distantMountains);

    this.yoteiVolcanoMesh = this.buildMountYoteiCone();
    this.yoteiVolcanoMesh.visible = false;
    scene.add(this.yoteiVolcanoMesh);

    // 7. Dynamic Falling Snow & Ridge Spindrift Volume (lightweight 1100 particles)
    const flakeCount = 1100;
    this.weatherPos = new Float32Array(flakeCount * 3);
    this.weatherSeeds = new Float32Array(flakeCount);
    for (let i = 0; i < flakeCount; i++) {
      this.weatherPos[i * 3] = (Math.sin(i * 12.9898) * 0.5) * 104;
      this.weatherPos[i * 3 + 1] = ((i * 0.6180339) % 1) * 46;
      this.weatherPos[i * 3 + 2] = (Math.cos(i * 78.233) * 0.5) * 104;
      this.weatherSeeds[i] = ((Math.sin(i * 93.7) * 43758.54) % 1 + 1) % 1;
    }
    const weatherGeo = new THREE.BufferGeometry();
    weatherGeo.setAttribute('position', new THREE.BufferAttribute(this.weatherPos, 3));

    const flakeRes = 32;
    const flakeData = new Uint8Array(flakeRes * flakeRes * 4);
    for (let iz = 0; iz < flakeRes; iz++) {
      const dz = (iz + 0.5) / (flakeRes * 0.5) - 1;
      for (let ix = 0; ix < flakeRes; ix++) {
        const dx = (ix + 0.5) / (flakeRes * 0.5) - 1;
        const r = Math.hypot(dx, dz);
        const a = r >= 1 ? 0 : Math.pow(1 - r, 1.25) * 0.98;
        const o = (iz * flakeRes + ix) * 4;
        flakeData[o] = 250;
        flakeData[o + 1] = 252;
        flakeData[o + 2] = 255;
        flakeData[o + 3] = Math.round(a * 255);
      }
    }
    const flakeTex = new THREE.DataTexture(flakeData, flakeRes, flakeRes, THREE.RGBAFormat);
    flakeTex.minFilter = THREE.LinearFilter;
    flakeTex.magFilter = THREE.LinearFilter;
    flakeTex.needsUpdate = true;

    const weatherMat = new THREE.PointsMaterial({
      map: flakeTex,
      color: 0xf8fbff,
      size: 1.15,
      transparent: true,
      alphaTest: 0.02,
      opacity: 0.86,
      depthWrite: false,
    });
    this.weatherPoints = new THREE.Points(weatherGeo, weatherMat);
    this.weatherPoints.frustumCulled = false;
    this.weatherPoints.visible = false;
    scene.add(this.weatherPoints);

    // 7b. Wind-Driven Ridge Spindrift Plumes (280 snow-dust streamers hugging windward ridges >= 26 km/h)
    const driftCount = 280;
    this.spindriftPos = new Float32Array(driftCount * 3);
    this.spindriftSeeds = new Float32Array(driftCount);
    for (let i = 0; i < driftCount; i++) {
      this.spindriftSeeds[i] = ((Math.sin(i * 47.3 + 1.9) * 43758.54) % 1 + 1) % 1;
    }
    this.resetSpindriftPositions();
    const driftGeo = new THREE.BufferGeometry();
    driftGeo.setAttribute('position', new THREE.BufferAttribute(this.spindriftPos, 3));
    const driftMat = new THREE.PointsMaterial({
      map: flakeTex,
      color: 0xf2f7ff,
      size: 2.15,
      transparent: true,
      alphaTest: 0.01,
      opacity: 0.42,
      depthWrite: false,
    });
    this.spindriftPoints = new THREE.Points(driftGeo, driftMat);
    this.spindriftPoints.frustumCulled = false;
    this.spindriftPoints.visible = false;
    scene.add(this.spindriftPoints);

    // 7. Fresnel Volumetric Beam Shader for Night Floodlights
    this.coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vNormalView = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          float fresnel = pow(max(dot(normalize(vNormalView), normalize(vViewPos)), 0.0), 2.8);
          float longitudinal = smoothstep(0.08, 0.58, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
          float alpha = fresnel * longitudinal * longitudinal * 0.11;
          gl_FragColor = vec4(1.0, 0.84, 0.58, alpha);
        }
      `,
    });

    this.buildFloodlights();
    scene.add(this.floodGroup);

    this.setMode('golden_hour');
  }

  private buildDistantAlpineRange(): THREE.Mesh {
    const innerR = 388;
    const outerR = 1480;
    const geo = new THREE.RingGeometry(innerR, outerR, 240, 44);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const tR = clamp((r - innerR) / (outerR - innerR), 0, 1);

      const southBlend = smoothstep(-120, 260, z);
      const innerBaseY = (1 - southBlend) * 32.0 + southBlend * 6.0;

      const ridgeBell = Math.sin(tR * Math.PI) * smoothstep(0.01, 0.18, tR);
      const harmonic =
        0.55 +
        0.30 * Math.sin(Math.atan2(z, x) * 5.0 + 0.9) +
        0.22 * Math.cos(Math.atan2(z, x) * 9.0 - 0.5);
      const peakH =
        ridgedFbm(x * 0.0052 + 3.2, z * 0.0052 - 1.7) * 0.64 +
        ridgedFbm(x * 0.015 - 1.4, z * 0.015 + 2.1) * 0.27 +
        ridgedFbm(x * 0.036 + 2.7, z * 0.036 - 0.9) * 0.09;
      let elev = innerBaseY + ridgeBell * (95 + 305 * peakH * harmonic);

      const lakeMask =
        smoothstep(320, 430, z) *
        (1 - smoothstep(260, 480, Math.abs(x))) *
        smoothstep(0.12, 0.25, tR) *
        (1 - smoothstep(0.62, 0.78, tR));
      elev = elev * (1 - lakeMask) + 3.2 * lakeMask;

      pos.setY(i, elev);
    }
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      fog: false,
    });
    mat.customProgramCacheKey = () => 'alpine-dist-range-v2';

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uAerialHazeColor = this.distMountainUniforms.uAerialHazeColor;
      shader.uniforms.uNightFactor = this.distMountainUniforms.uNightFactor;
      shader.uniforms.uCloudCover = this.distMountainUniforms.uCloudCover;
      shader.uniforms.uHasLakeVista = this.distMountainUniforms.uHasLakeVista;
      shader.uniforms.uVistaType = this.distMountainUniforms.uVistaType;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vDistWPos;
          varying vec3 vDistWNorm;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vDistWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vDistWNorm = normalize(mat3(modelMatrix) * objectNormal);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform vec3 uAerialHazeColor;
          uniform float uNightFactor;
          uniform float uCloudCover;
          uniform float uHasLakeVista;
          uniform float uVistaType;
          varying vec3 vDistWPos;
          varying vec3 vDistWNorm;
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec3 wn = normalize(vDistWNorm);
          float snowMask = smoothstep(0.64, 0.84, wn.y + smoothstep(90.0, 230.0, vDistWPos.y) * 0.16);
          float strataD = 0.5 + 0.5 * sin(vDistWPos.y * 0.22 + (vDistWPos.x + vDistWPos.z) * 0.04);

          vec3 valleyForest = vec3(0.13, 0.21, 0.24);
          vec3 peakSlate = mix(vec3(0.20, 0.25, 0.32), vec3(0.39, 0.44, 0.52), smoothstep(40.0, 200.0, vDistWPos.y) * (0.65 + 0.35 * strataD));
          vec3 rockBase = mix(valleyForest, peakSlate, smoothstep(18.0, 75.0, vDistWPos.y));
          // Directional arête / ridge light-vs-shadow sculpting + couloir snow chutes
          float ridgeLight = dot(wn, normalize(vec3(0.45, 0.65, -0.55)));
          vec3 peakCol = mix(rockBase, vec3(0.91, 0.95, 0.995), snowMask);
          peakCol *= 0.88 + 0.22 * clamp(ridgeLight * 0.5 + 0.5, 0.0, 1.0);

          // Subtle architectural topo contour bands on distant range
          float distContour = smoothstep(0.06, 0.0, abs(fract(vDistWPos.y / 38.0) - 0.5) - 0.45);
          peakCol = mix(peakCol, vec3(0.50, 0.62, 0.78), distContour * 0.12);

          // Glacial blue-ice pockets on Coast Range (Whistler) high saddles
          float glacierMask = step(1.5, uVistaType) * step(uVistaType, 2.5) * smoothstep(75.0, 145.0, vDistWPos.y) * smoothstep(0.60, 0.82, wn.y);
          peakCol = mix(peakCol, vec3(0.56, 0.78, 0.94), glacierMask * 0.45);

          // Optional distant lake basin (enabled only for resorts with a lake vista)
          float tahoeMask = smoothstep(7.2, 3.8, vDistWPos.y) * smoothstep(310.0, 390.0, vDistWPos.z) * uHasLakeVista;
          vec3 tahoeWater = mix(vec3(0.08, 0.26, 0.54), vec3(0.20, 0.28, 0.38), uCloudCover * 0.55);
          peakCol = mix(peakCol, tahoeWater, tahoeMask);

          float valleyMist = exp(-max(0.0, vDistWPos.y - 10.0) * 0.020) * 0.42 * (1.0 - smoothstep(0.0, 0.35, tahoeMask));
          peakCol = mix(peakCol, uAerialHazeColor, valleyMist);

          float distCam = length(vViewPosition);
          float cloudHaze = mix(0.24, 0.56, clamp(uCloudCover, 0.0, 1.0));
          float aerialHaze = smoothstep(540.0, 1650.0, distCam) * mix(cloudHaze, 0.44, uNightFactor);
          diffuseColor.rgb = mix(peakCol, uAerialHazeColor, aerialHaze);
          `,
        );
    };

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    return mesh;
  }

  /** Iconic sculpted Hokkaido Mount Yotei stratovolcano silhouette on the +Z Hirafu horizon. */
  private buildMountYoteiCone(): THREE.Mesh {
    const radialSegs = 72;
    const ringSegs = 24;
    const innerR = 26;
    const outerR = 390;
    const geo = new THREE.RingGeometry(innerR, outerR, radialSegs, ringSegs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const t = clamp((r - innerR) / (outerR - innerR), 0, 1);
      const theta = Math.atan2(z, x);

      const slopeProfile = Math.pow(1 - t, 1.48);
      const fluteGully =
        (0.045 * Math.sin(theta * 11 + 0.4) + 0.025 * Math.cos(theta * 19 - 0.8)) *
        Math.sin(t * Math.PI);
      const calderaDip = t < 0.06 ? (0.06 - t) * 240 : 0;
      const y = 342 * slopeProfile * (1 + fluteGully) - calderaDip;
      pos.setY(i, y);
    }
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, fog: false, side: THREE.DoubleSide });
    mat.customProgramCacheKey = () => 'alpine-yotei-v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uAerialHazeColor = this.distMountainUniforms.uAerialHazeColor;
      shader.uniforms.uNightFactor = this.distMountainUniforms.uNightFactor;
      shader.uniforms.uCloudCover = this.distMountainUniforms.uCloudCover;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 vYoteiWPos;\nvarying vec3 vYoteiWNorm;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\nvYoteiWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvYoteiWNorm = normalize(mat3(modelMatrix) * objectNormal);`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nuniform vec3 uAerialHazeColor;\nuniform float uNightFactor;\nuniform float uCloudCover;\nvarying vec3 vYoteiWPos;\nvarying vec3 vYoteiWNorm;`,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec3 yn = normalize(vYoteiWNorm);
          float yH = vYoteiWPos.y;
          float treeBelt = 1.0 - smoothstep(85.0, 155.0, yH);
          float snowCap = smoothstep(105.0, 185.0, yH + yn.y * 28.0);
          vec3 darkBasalt = vec3(0.24, 0.28, 0.36);
          vec3 spruceBase = vec3(0.13, 0.21, 0.25);
          vec3 colY = mix(darkBasalt, spruceBase, treeBelt * 0.72);
          colY = mix(colY, vec3(0.92, 0.96, 1.0), clamp(snowCap, 0.0, 1.0));
          float fluteBand = smoothstep(0.06, 0.0, abs(fract(yH / 42.0) - 0.5) - 0.44);
          colY = mix(colY, vec3(0.48, 0.60, 0.76), fluteBand * 0.12);
          float distY = length(vViewPosition);
          float hazeAmt = smoothstep(560.0, 1550.0, distY) * mix(mix(0.32, 0.66, clamp(uCloudCover, 0.0, 1.0)), 0.52, uNightFactor);
          diffuseColor.rgb = mix(colY, uAerialHazeColor, hazeAmt);
          `,
        );
    };

    const yotei = new THREE.Mesh(geo, mat);
    yotei.position.set(145, -6, 860);
    yotei.receiveShadow = false;
    yotei.castShadow = false;
    return yotei;
  }

  private resetSpindriftPositions(): void {
    const rb = this.ridgeAnchorBounds;
    const spanX = Math.max(20, rb.maxX - rb.minX);
    const spanZ = Math.max(20, rb.maxZ - rb.minZ);
    const count = this.spindriftSeeds.length;
    for (let i = 0; i < count; i++) {
      const seed = this.spindriftSeeds[i];
      const u = ((i * 0.6180339887) % 1 + 1) % 1;
      const v = ((seed * 3.17 + i * 0.13) % 1 + 1) % 1;
      const rx = rb.minX + u * spanX;
      const rz = rb.minZ + v * spanZ;
      const ry = this.ridgeElevFn(rx, rz) + 0.4 + seed * 4.8;
      this.spindriftPos[i * 3] = rx;
      this.spindriftPos[i * 3 + 1] = ry;
      this.spindriftPos[i * 3 + 2] = rz;
    }
    const attr = this.spindriftPoints?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (attr) attr.needsUpdate = true;
  }

  public rebuildFloodlights(sector: ResortSectorTerrain | null): void {
    const first = this.floodlights[0];
    if (first) {
      first.pole.geometry.dispose();
      first.pole.material.dispose();
      first.fixture.geometry.dispose();
      first.fixture.material.dispose();
      first.lens.geometry.dispose();
      first.lens.material.dispose();
      first.cone.geometry.dispose();
    }
    this.floodlights.length = 0;
    this.floodGroup.clear();
    this.distantMountains.visible = !sector;
    if (sector) {
      this.ridgeElevFn = sector.getElevation;
      this.ridgeAnchorBounds = computeRidgeAnchorBounds(sector);
    } else {
      this.ridgeElevFn = getBaseElevation;
      this.ridgeAnchorBounds = { minX: -185, maxX: 185, minZ: -295, maxZ: -115, minY: 96, maxY: 162 };
    }
    this.resetSpindriftPositions();
    this.buildFloodlights(sector);
    const isNight = this.mode === 'night';
    this.floodGroup.visible = isNight;
    for (const fl of this.floodlights) {
      fl.light.intensity = isNight ? NIGHT_FLOODLIGHT_INTENSITY : 0;
    }
  }

  private buildFloodlights(sector: ResortSectorTerrain | null = null): void {
    // Sub-grade grounded steel tower + dark-steel stadium hood with warm-amber front lens bank
    const poleGeo = new THREE.CylinderGeometry(0.14, 0.22, 13.0, 8);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x253041, roughness: 0.48, metalness: 0.68 });
    const headGeo = new THREE.BoxGeometry(1.72, 0.44, 0.44);
    const headMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.55 });
    const lensGeo = new THREE.BoxGeometry(1.48, 0.30, 0.08);
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0xfff7e6,
      emissive: 0xffd29a,
      emissiveIntensity: 3.4,
      roughness: 0.2,
    });
    const coneGeo = new THREE.ConeGeometry(8.5, 13.5, 24, 1, true);

    const placements: FloodlightPlacement[] = sector
      ? computeSectorFloodlightPlacements(sector)
      : [
          { x: getWestTrailCenterX(-185) - 34, z: -185, aimX: getWestTrailCenterX(-185), aimZ: -175, castPointLight: true },
          { x: getEastTrailCenterX(-165) + 35, z: -165, aimX: getEastTrailCenterX(-165), aimZ: -155, castPointLight: true },
          { x: -55, z: -72, aimX: 0, aimZ: -55, castPointLight: true },
          { x: 54, z: -18, aimX: 0, aimZ: -4, castPointLight: true },
          { x: -54, z: 36, aimX: 0, aimZ: 48, castPointLight: true },
          { x: 56, z: 96, aimX: 0, aimZ: 105, castPointLight: true },
          { x: -58, z: 165, aimX: 0, aimZ: 172, castPointLight: true },
          { x: 52, z: 235, aimX: 66, aimZ: 250, castPointLight: true },
        ];

    const elevFn = sector ? sector.getElevation : getBaseElevation;
    for (const p of placements) {
      const groundY = elevFn(p.x, p.z);
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(p.x, groundY + 5.1, p.z);
      pole.castShadow = false;
      this.floodGroup.add(pole);

      const fixture = new THREE.Mesh(headGeo, headMat);
      fixture.position.set(p.x, groundY + 11.6, p.z);
      fixture.lookAt(p.aimX, elevFn(p.aimX, p.aimZ), p.aimZ);
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(0, 0, 0.23);
      fixture.add(lens);
      this.floodGroup.add(fixture);

      const cone = new THREE.Mesh(coneGeo, this.coneMat);
      const dx = p.aimX - p.x;
      const dz = p.aimZ - p.z;
      const dy = elevFn(p.aimX, p.aimZ) - (groundY + 11.6);
      const dir = new THREE.Vector3(dx, dy, dz).normalize();
      cone.position.set(p.x + dir.x * 6.5, groundY + 11.6 + dir.y * 6.5, p.z + dir.z * 6.5);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().negate());
      this.floodGroup.add(cone);

      const light = new THREE.PointLight(0xffcb8c, 0, p.castPointLight ? 108 : 1, 1.7);
      light.position.set(p.x + dir.x * 5, groundY + 10.8, p.z + dir.z * 5);
      if (p.castPointLight) {
        this.floodGroup.add(light);
      }

      this.floodlights.push({ pole, fixture, lens, cone, light });
    }
  }

  public getMode(): LightingMode {
    return this.mode;
  }

  public setMode(mode: LightingMode): void {
    this.mode = mode;

    if (mode === 'golden_hour') {
      this.sunDirection.set(-0.68, 0.34, -0.65).normalize();
      this.sunLight.position.copy(this.sunDirection).multiplyScalar(360).add(new THREE.Vector3(0, 62, 10));
      this.sunLight.color.setHex(0xffd4a3);
      this.sunLight.intensity = 3.35;
      this.hemiLight.color.setHex(0x76b0f0);
      this.hemiLight.groundColor.setHex(0x41608e);
      this.hemiLight.intensity = 0.98;
      this.fillLight.color.setHex(0x88b4e6);
      this.fillLight.intensity = 0.42;
      this.fog.color.setHex(0xcfd9e6);
      this.fog.density = 0.00046;
      this.renderer.toneMappingExposure = 1.02;
      this.skyUniforms.uZenithColor.value.setHex(0x163d7a);
      this.skyUniforms.uHorizonColor.value.setHex(0xe8d5c4);
      this.skyUniforms.uGroundColor.value.setHex(0x6b82a3);
      this.skyUniforms.uSunColor.value.setHex(0xffe1b0);
      this.skyUniforms.uNightFactor.value = 0.0;
      this.distMountainUniforms.uAerialHazeColor.value.setHex(0xc5d5ea);
      this.distMountainUniforms.uNightFactor.value = 0.0;
      this.floodGroup.visible = false;
      for (const fl of this.floodlights) fl.light.intensity = 0;
    } else if (mode === 'morning') {
      this.sunDirection.set(0.55, 0.62, -0.56).normalize();
      this.sunLight.position.copy(this.sunDirection).multiplyScalar(360).add(new THREE.Vector3(0, 62, 10));
      this.sunLight.color.setHex(0xfff5ea);
      this.sunLight.intensity = 3.0;
      this.hemiLight.color.setHex(0x8bc2ff);
      this.hemiLight.groundColor.setHex(0x52739c);
      this.hemiLight.intensity = 1.02;
      this.fillLight.color.setHex(0x9ec6f2);
      this.fillLight.intensity = 0.38;
      this.fog.color.setHex(0xd6e6f6);
      this.fog.density = 0.00038;
      this.renderer.toneMappingExposure = 0.96;
      this.skyUniforms.uZenithColor.value.setHex(0x12489c);
      this.skyUniforms.uHorizonColor.value.setHex(0xdbeaf8);
      this.skyUniforms.uGroundColor.value.setHex(0x738eb3);
      this.skyUniforms.uSunColor.value.setHex(0xfff8e6);
      this.skyUniforms.uNightFactor.value = 0.0;
      this.distMountainUniforms.uAerialHazeColor.value.setHex(0xd0e2f7);
      this.distMountainUniforms.uNightFactor.value = 0.0;
      this.floodGroup.visible = false;
      for (const fl of this.floodlights) fl.light.intensity = 0;
    } else {
      this.sunDirection.set(0.45, 0.42, -0.78).normalize();
      this.sunLight.position.copy(this.sunDirection).multiplyScalar(360).add(new THREE.Vector3(0, 62, 10));
      this.sunLight.color.setHex(0x88b2f2);
      this.sunLight.intensity = 0.62;
      this.hemiLight.color.setHex(0x3e5f99);
      this.hemiLight.groundColor.setHex(0x253552);
      this.hemiLight.intensity = 0.60;
      this.fillLight.color.setHex(0x466ba6);
      this.fillLight.intensity = 0.26;
      this.fog.color.setHex(0x0b1730);
      this.fog.density = 0.00042;
      this.renderer.toneMappingExposure = 1.14;
      this.skyUniforms.uZenithColor.value.setHex(0x050b1c);
      this.skyUniforms.uHorizonColor.value.setHex(0x162d57);
      this.skyUniforms.uGroundColor.value.setHex(0x091326);
      this.skyUniforms.uSunColor.value.setHex(0xe2ecff);
      this.skyUniforms.uNightFactor.value = 1.0;
      this.distMountainUniforms.uAerialHazeColor.value.setHex(0x13264a);
      this.distMountainUniforms.uNightFactor.value = 1.0;
      this.floodGroup.visible = true;
      for (const fl of this.floodlights) fl.light.intensity = NIGHT_FLOODLIGHT_INTENSITY;
    }

    this.skyUniforms.uSunDir.value.copy(this.sunDirection);
    this.skyUniforms.uCloudCover.value = mode === 'night' ? 0.15 : 0.12;
    this.distMountainUniforms.uCloudCover.value = this.skyUniforms.uCloudCover.value;
  }

  public applyConditions(snap: MountainConditionsSnapshot, isNight: boolean): void {
    const vistaCode =
      snap.resort.vistaType === 'mt_yotei'
        ? 3.0
        : snap.resort.vistaType === 'coast_glaciers'
          ? 2.0
          : snap.resort.hasDistantLakeVista || snap.resort.vistaType === 'lake_tahoe'
            ? 1.0
            : 0.0;
    this.distMountainUniforms.uVistaType.value = vistaCode;
    this.yoteiVolcanoMesh.visible = this.distantMountains.visible && snap.resort.vistaType === 'mt_yotei';
    this.activeWindRelRad =
      (((snap.currentPoint.windDirectionDeg ?? 235) - snap.resort.downhillCompassBearingDeg) * Math.PI) / 180;
    this.activeWindGustKmh = snap.currentPoint.windGustKmh ?? snap.currentPoint.summitWindKmh;

    if (isNight) {
      this.activeSnowfallCmHr = snap.currentPoint.snowfallCmHr;
      this.activeWindKmh = snap.currentPoint.summitWindKmh;
      this.setMode('night');
      this.skyUniforms.uCloudCover.value = snap.currentPoint.cloudCover;
      this.distMountainUniforms.uCloudCover.value = snap.currentPoint.cloudCover;
      this.distMountainUniforms.uHasLakeVista.value = snap.resort.hasDistantLakeVista ? 1.0 : 0.0;
      return;
    }

    const pt = snap.currentPoint;
    this.activeSnowfallCmHr = pt.snowfallCmHr;
    this.activeWindKmh = pt.summitWindKmh;
    this.mode = snap.selectedHour < 13.0 ? 'morning' : 'golden_hour';

    const sd = snap.solar.sunDir;
    this.sunDirection.set(sd.x, sd.y, sd.z).normalize();
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(this.shadowSunDist).add(this.vTargetOffset);

    const elWarmth = clamp((pt.sunElevationDeg - 6) / 18, 0, 1);
    const alpenglow = snap.selectedHour >= 14.5 ? clamp((snap.selectedHour - 14.5) / 1.5, 0, 1) * (1 - clamp(pt.cloudCover, 0, 1) * 0.75) : 0;
    this.cTmpA.setHex(0xffb878).lerp(this.cTmpB.setHex(0xfff5e8), elWarmth * (1 - alpenglow * 0.65));
    this.sunLight.color.copy(this.cTmpA);

    const cloud = clamp(pt.cloudCover, 0, 1);
    const beamAtten = Math.max(0.36, 1 - cloud * 0.62) * (0.48 + 0.52 * clamp(pt.sunElevationDeg / 32, 0, 1));
    this.sunLight.intensity = (3.35 + alpenglow * 0.45) * beamAtten;

    this.hemiLight.color.setHex(0x7cb5ff).lerp(this.cTmpB.setHex(0xc5d3e3), cloud * 0.72);
    this.hemiLight.groundColor.setHex(0x3f6090).lerp(this.cTmpB.setHex(0x6d7d92), cloud * 0.55);
    this.hemiLight.intensity = 0.82 + cloud * 0.72;

    this.fillLight.color.setHex(0x95bee8);
    this.fillLight.intensity = 0.36 + cloud * 0.42;

    this.cTmpC.setHex(0xecd4be).lerp(this.cTmpB.setHex(0xcfe4fa), elWarmth);
    this.cTmpC.lerp(this.cTmpB.setHex(0xc0cad8), cloud * 0.88);
    this.skyUniforms.uHorizonColor.value.copy(this.cTmpC);
    this.fog.color.copy(this.cTmpC);
    const visFogBoost =
      pt.visibilityKm !== undefined && pt.visibilityKm < 6
        ? clamp((6 - pt.visibilityKm) / 6, 0, 1) * 0.0011
        : 0;
    this.fog.density =
      0.00022 + cloud * 0.00032 + Math.min(0.00055, pt.snowfallCmHr * 0.00016) + visFogBoost * 0.65;

    this.renderer.toneMappingExposure = 1.0 - cloud * 0.05;
    this.skyUniforms.uZenithColor.value
      .setHex(0x124ca6)
      .lerp(this.cTmpB.setHex(0x163d7a), 1 - elWarmth)
      .lerp(this.cTmpB.setHex(0x6c7c92), cloud * 0.85);
    this.skyUniforms.uGroundColor.value.setHex(0x6b82a3);
    this.skyUniforms.uSunColor.value.copy(this.cTmpA);
    this.skyUniforms.uSunDir.value.copy(this.sunDirection);
    this.skyUniforms.uNightFactor.value = 0.0;
    this.skyUniforms.uCloudCover.value = cloud;

    this.distMountainUniforms.uAerialHazeColor.value.copy(this.cTmpC);
    this.distMountainUniforms.uNightFactor.value = 0.0;
    this.distMountainUniforms.uCloudCover.value = cloud;
    this.distMountainUniforms.uHasLakeVista.value = snap.resort.hasDistantLakeVista ? 1.0 : 0.0;

    this.floodGroup.visible = false;
    for (const fl of this.floodlights) fl.light.intensity = 0;
    this.renderer.shadowMap.needsUpdate = true;
  }

  public fitShadowBounds(
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
    midY = 62,
    elevSpan = 160,
  ): void {
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;
    const halfSpanX = Math.max(160, (bounds.maxX - bounds.minX) * 0.5 + 35);
    const halfSpanZ = Math.max(180, (bounds.maxZ - bounds.minZ) * 0.5 + 35);
    const verticalPad = Math.max(0, elevSpan * 0.55 - 80);
    const halfFrustumY = halfSpanZ + verticalPad;
    this.shadowSunDist = Math.max(360, Math.max(halfSpanX, halfFrustumY) + elevSpan * 0.55);
    this.vTargetOffset.set(cx, midY, cz);
    this.sunLight.target.position.set(cx, midY, cz);
    this.sunLight.target.updateMatrixWorld();
    const sc = this.sunLight.shadow.camera;
    sc.left = -halfSpanX;
    sc.right = halfSpanX;
    sc.top = halfFrustumY;
    sc.bottom = -halfFrustumY;
    sc.far = Math.max(960, this.shadowSunDist * 2.4 + halfFrustumY);
    sc.updateProjectionMatrix();
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(this.shadowSunDist).add(this.vTargetOffset);
    this.renderer.shadowMap.needsUpdate = true;
  }

  public setPerformanceQuality(tier: PerformanceMode): void {
    const targetShadowSize = tier === 'high' ? 2048 : 1536;
    if (tier === 'fast') {
      this.renderer.shadowMap.enabled = false;
      this.renderer.shadowMap.autoUpdate = false;
      this.particleDensityScale = 0.45;
    } else if (tier === 'balanced') {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.autoUpdate = false;
      if (this.sunLight.shadow.mapSize.x !== targetShadowSize) {
        this.sunLight.shadow.mapSize.set(targetShadowSize, targetShadowSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
      this.renderer.shadowMap.needsUpdate = true;
      this.particleDensityScale = 0.85;
    } else {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.autoUpdate = true;
      if (this.sunLight.shadow.mapSize.x !== targetShadowSize) {
        this.sunLight.shadow.mapSize.set(targetShadowSize, targetShadowSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
      this.renderer.shadowMap.needsUpdate = true;
      this.particleDensityScale = 1.0;
    }
  }

  public updateWeatherParticles(dt: number, camPos: THREE.Vector3): void {
    const spindriftWindFactor = clamp((this.activeWindKmh - 26) / 62, 0, 1);
    if (spindriftWindFactor <= 0.01) {
      this.spindriftPoints.visible = false;
    } else {
      this.spindriftPoints.visible = true;
      const dMat = this.spindriftPoints.material as THREE.PointsMaterial;
      dMat.opacity = clamp(0.14 + spindriftWindFactor * 0.46, 0.12, 0.58);
      const dPos = this.spindriftPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      const dArr = dPos.array as Float32Array;
      const rb = this.ridgeAnchorBounds;
      const spanX = Math.max(20, rb.maxX - rb.minX);
      const spanZ = Math.max(20, rb.maxZ - rb.minZ);
      const driftSpdMs = ((this.activeWindKmh * 0.65 + this.activeWindGustKmh * 0.35) / 3.6) * 0.95;
      const dvx = Math.sin(this.activeWindRelRad) * driftSpdMs;
      const dvz = -Math.cos(this.activeWindRelRad) * driftSpdMs;
      const activeDriftCount = Math.min(
        this.spindriftSeeds.length,
        Math.max(40, Math.round((80 + spindriftWindFactor * 200) * this.particleDensityScale)),
      );
      this.spindriftPoints.geometry.setDrawRange(0, activeDriftCount);
      for (let i = 0; i < activeDriftCount; i++) {
        const i3 = i * 3;
        const seed = this.spindriftSeeds[i];
        let x = dArr[i3] + dvx * (0.75 + seed * 0.5) * dt;
        let z = dArr[i3 + 2] + dvz * (0.75 + seed * 0.5) * dt;
        let y = dArr[i3 + 1] + (Math.sin(seed * 19 + x * 0.08 + z * 0.08) * 1.4 - 0.35) * dt;
        let wrapped = false;
        if (x < rb.minX) {
          x += spanX;
          wrapped = true;
        } else if (x > rb.maxX) {
          x -= spanX;
          wrapped = true;
        }
        if (z < rb.minZ) {
          z += spanZ;
          wrapped = true;
        } else if (z > rb.maxZ) {
          z -= spanZ;
          wrapped = true;
        }
        const groundY = this.ridgeElevFn(x, z);
        if (wrapped || y < groundY + 0.25 || y > groundY + 7.5) {
          y = groundY + 0.45 + seed * 4.5;
        }
        dArr[i3] = x;
        dArr[i3 + 1] = y;
        dArr[i3 + 2] = z;
      }
      dPos.needsUpdate = true;
    }

    const spindrift = Math.max(0, (this.activeWindKmh - 52) / 45);
    const activeIntensity = clamp(this.activeSnowfallCmHr * 0.45 + spindrift * 0.75, 0, 1.5);
    if (activeIntensity < 0.05) {
      this.weatherPoints.visible = false;
      return;
    }

    this.weatherPoints.visible = true;
    const mat = this.weatherPoints.material as THREE.PointsMaterial;
    mat.opacity = clamp(0.45 + activeIntensity * 0.40, 0.42, 0.90);
    mat.size = clamp(1.05 + activeIntensity * 0.45, 1.05, 1.62);

    const posAttr = this.weatherPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const spanXZ = 104;
    const halfXZ = 52;
    const minY = camPos.y - 20;
    const spanY = 46;

    const fallSpeed = 3.2 + this.activeSnowfallCmHr * 1.4;
    const effWindMs = (this.activeWindKmh * 0.7 + this.activeWindGustKmh * 0.3) / 3.6;
    const windDriftX = Math.sin(this.activeWindRelRad) * effWindMs * 0.62;
    const windDriftZ = -Math.cos(this.activeWindRelRad) * effWindMs * 0.62;
    const activeCount = Math.min(
      this.weatherSeeds.length,
      Math.round((280 + activeIntensity * 680) * this.particleDensityScale),
    );
    this.weatherPoints.geometry.setDrawRange(0, activeCount);

    for (let i = 0; i < activeCount; i++) {
      const i3 = i * 3;
      const seed = this.weatherSeeds[i];
      let px = arr[i3] + (windDriftX + Math.sin(seed * 25 + arr[i3 + 1] * 0.2) * 1.4) * dt;
      let py = arr[i3 + 1] - (fallSpeed * (0.7 + seed * 0.6)) * dt;
      let pz = arr[i3 + 2] + windDriftZ * dt;

      if (py < minY || py > minY + spanY) {
        py = minY + (((py - minY) % spanY) + spanY) % spanY;
      }

      const dx = px - camPos.x;
      if (dx < -halfXZ) px += spanXZ * Math.ceil((-halfXZ - dx) / spanXZ);
      else if (dx > halfXZ) px -= spanXZ * Math.ceil((dx - halfXZ) / spanXZ);

      const dz = pz - camPos.z;
      if (dz < -halfXZ) pz += spanXZ * Math.ceil((-halfXZ - dz) / spanXZ);
      else if (dz > halfXZ) pz -= spanXZ * Math.ceil((dz - halfXZ) / spanXZ);

      arr[i3] = px;
      arr[i3 + 1] = py;
      arr[i3 + 2] = pz;
    }
    posAttr.needsUpdate = true;
  }

  public dispose(): void {
    // Textures and shaders disposed cleanly when WebGL context closes
  }
}

import * as THREE from 'three';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { rasterizeMappedPistes } from './mappedPistes.ts';
import {
  WORLD_MAX_X,
  WORLD_MAX_Z,
  WORLD_MIN_X,
  WORLD_MIN_Z,
  getTrailInfo,
} from '../sim/BowlTerrain.ts';
import { DEFAULT_BOWL_TERRAIN_PROVIDER, type MountainConditionsEngine } from '../sim/MountainConditionsEngine.ts';
import {
  MOGUL_MIN_M,
  MOGUL_RELIEF_M,
  MOGUL_SPAN_M,
  SNOW_GRID_SIZE,
  SNOW_MAX_X,
  SNOW_MAX_Z,
  SNOW_MIN_X,
  SNOW_MIN_Z,
  SNOW_SPAN_X,
  SNOW_SPAN_Z,
  SnowField,
} from '../sim/SnowField.ts';
import type { OverlayMode, TerrainSurfaceProvider } from '../sim/types.ts';
import { DEFAULT_TERRAIN_LAYER, FREEZING_LINE_COLOR, SNOW_SURFACES } from './terrainLayers.ts';

const OVERLAY_INDEX: Record<OverlayMode, number> = {
  realism: 0,
  stigmergy: 1,
  ttc: 2,
  sun_aspect: 3,
  snow_quality: 4,
};

function shaderColor(srgb: string): string {
  const linear = new THREE.Color(srgb).toArray();
  return `vec3(${linear.map(channel => channel.toFixed(5)).join(', ')})`;
}

export class BowlTerrainMesh {
  public readonly mesh: THREE.Mesh;
  private readonly seamSkirt: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  public readonly snowTexture: THREE.DataTexture;
  public readonly ttcTexture: THREE.DataTexture;
  public readonly weatherTexture: THREE.DataTexture;
  public readonly flowTexture: THREE.DataTexture;
  private readonly flowData = new Uint8Array(64 * 64 * 4);
  private readonly flowGridSize = 64;
  private readonly mapReference = {
    active: { value: 0 }, texture: { value: null as THREE.Texture | null },
    toMap: { value: new THREE.Matrix4() }, extent: { value: new THREE.Vector4() },
  };
  private activeSnowBounds = { minX: SNOW_MIN_X, maxX: SNOW_MAX_X, minZ: SNOW_MIN_Z, maxZ: SNOW_MAX_Z };
  private readonly gridSegX = 304;
  private readonly gridSegZ = 384;

  private syncAccumS = 0;

  private readonly uniforms: {
    uSnowMap: { value: THREE.DataTexture };
    uTtcMap: { value: THREE.DataTexture };
    uWeatherMap: { value: THREE.DataTexture };
    uFlowMap: { value: THREE.DataTexture };
    uWeatherRes: { value: number };
    uSnowSpanXZ: { value: THREE.Vector2 };
    uWorldBounds: { value: THREE.Vector4 };
    uWindVec: { value: THREE.Vector3 };
    uOverlayMode: { value: number };
    uShowMoguls: { value: number };
    uNightFactor: { value: number };
    uFreezingY: { value: number };
    uCloudCover: { value: number };
    uBaseDepthCm: { value: number };
    uBaseElevM: { value: number };
    uSummitElevM: { value: number };
    uImperialUnits: { value: number };
    uLocalBaseY: { value: number };
    uLocalSummitY: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uSimTime: { value: number };
  };

  constructor(
    private readonly snowField: SnowField,
    private readonly conditions?: MountainConditionsEngine,
    terrain: TerrainSurfaceProvider = DEFAULT_BOWL_TERRAIN_PROVIDER,
  ) {
    this.snowTexture = new THREE.DataTexture(
      snowField.packedRgba,
      snowField.size,
      snowField.size,
      THREE.RGBAFormat,
    );
    this.snowTexture.flipY = false;
    this.snowTexture.minFilter = THREE.LinearFilter;
    this.snowTexture.magFilter = THREE.LinearFilter;
    this.snowTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.snowTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.snowTexture.needsUpdate = true;

    this.ttcTexture = new THREE.DataTexture(
      snowField.ttcRgba,
      snowField.ttcGridSize,
      snowField.ttcGridSize,
      THREE.RGBAFormat,
    );
    this.ttcTexture.flipY = false;
    this.ttcTexture.minFilter = THREE.LinearFilter;
    this.ttcTexture.magFilter = THREE.LinearFilter;
    this.ttcTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.ttcTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.ttcTexture.needsUpdate = true;

    if (conditions) {
      this.weatherTexture = new THREE.DataTexture(
        conditions.weatherRgba,
        conditions.gridSize,
        conditions.gridSize,
        THREE.RGBAFormat,
      );
    } else {
      this.weatherTexture = new THREE.DataTexture(new Uint8Array([180, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    }
    this.weatherTexture.flipY = false;
    this.weatherTexture.minFilter = THREE.LinearFilter;
    this.weatherTexture.magFilter = THREE.LinearFilter;
    this.weatherTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.weatherTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.weatherTexture.needsUpdate = true;

    this.flowTexture = new THREE.DataTexture(
      this.flowData,
      this.flowGridSize,
      this.flowGridSize,
      THREE.RGBAFormat,
    );
    this.flowTexture.flipY = false;
    this.flowTexture.minFilter = THREE.LinearFilter;
    this.flowTexture.magFilter = THREE.LinearFilter;
    this.flowTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.flowTexture.wrapT = THREE.ClampToEdgeWrapping;

    this.uniforms = {
      uSnowMap: { value: this.snowTexture },
      uTtcMap: { value: this.ttcTexture },
      uWeatherMap: { value: this.weatherTexture },
      uFlowMap: { value: this.flowTexture },
      uWeatherRes: { value: conditions ? conditions.gridSize : 1.0 },
      uSnowSpanXZ: { value: new THREE.Vector2(SNOW_SPAN_X, SNOW_SPAN_Z) },
      uWorldBounds: { value: new THREE.Vector4(WORLD_MIN_X, WORLD_MIN_Z, WORLD_MAX_X - WORLD_MIN_X, WORLD_MAX_Z - WORLD_MIN_Z) },
      uWindVec: { value: new THREE.Vector3(0.707, 0.707, 0.35) },
      uOverlayMode: { value: OVERLAY_INDEX[DEFAULT_TERRAIN_LAYER] },
      uShowMoguls: { value: 1 },
      uNightFactor: { value: 0.0 },
      uFreezingY: { value: conditions ? conditions.snapshot.freezingLevelLocalY : 70.0 },
      uCloudCover: { value: conditions ? conditions.snapshot.currentPoint.cloudCover : 0.1 },
      uBaseDepthCm: { value: conditions ? conditions.snapshot.baseDepthCm : 100.0 },
      uBaseElevM: { value: conditions ? conditions.resort.baseElevationM : 1993 },
      uSummitElevM: { value: conditions ? conditions.resort.summitElevationM : 3068 },
      uImperialUnits: { value: 0.0 },
      uLocalBaseY: { value: 11.5 },
      uLocalSummitY: { value: 162.0 },
      uSunDir: { value: new THREE.Vector3(-0.68, 0.34, -0.65).normalize() },
      uSimTime: { value: 0.0 },
    };
    const widthX = WORLD_MAX_X - WORLD_MIN_X; // 420
    const lenZ = WORLD_MAX_Z - WORLD_MIN_Z; // 650
    const geo = new THREE.PlaneGeometry(widthX, lenZ, this.gridSegX, this.gridSegZ);

    const count = geo.attributes.position.count;
    geo.setAttribute('aPisteMask', new THREE.BufferAttribute(new Float32Array(count), 1));
    geo.setAttribute('aSnowUv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.0,
    });
    mat.customProgramCacheKey = () => 'alpine-snow-pbr-v7';

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowMap = this.uniforms.uSnowMap;
      shader.uniforms.uTtcMap = this.uniforms.uTtcMap;
      shader.uniforms.uWeatherMap = this.uniforms.uWeatherMap;
      shader.uniforms.uFlowMap = this.uniforms.uFlowMap;
      shader.uniforms.uMappedReference = this.mapReference.texture;
      shader.uniforms.uHasReference = this.mapReference.active;
      shader.uniforms.uToAtlas = this.mapReference.toMap;
      shader.uniforms.uAtlasExtent = this.mapReference.extent;
      shader.uniforms.uWeatherRes = this.uniforms.uWeatherRes;
      shader.uniforms.uSnowSpanXZ = this.uniforms.uSnowSpanXZ;
      shader.uniforms.uWorldBounds = this.uniforms.uWorldBounds;
      shader.uniforms.uWindVec = this.uniforms.uWindVec;
      shader.uniforms.uOverlayMode = this.uniforms.uOverlayMode;
      shader.uniforms.uShowMoguls = this.uniforms.uShowMoguls;
      shader.uniforms.uNightFactor = this.uniforms.uNightFactor;
      shader.uniforms.uFreezingY = this.uniforms.uFreezingY;
      shader.uniforms.uCloudCover = this.uniforms.uCloudCover;
      shader.uniforms.uBaseDepthCm = this.uniforms.uBaseDepthCm;
      shader.uniforms.uBaseElevM = this.uniforms.uBaseElevM;
      shader.uniforms.uSummitElevM = this.uniforms.uSummitElevM;
      shader.uniforms.uImperialUnits = this.uniforms.uImperialUnits;
      shader.uniforms.uLocalBaseY = this.uniforms.uLocalBaseY;
      shader.uniforms.uLocalSummitY = this.uniforms.uLocalSummitY;
      shader.uniforms.uSunDir = this.uniforms.uSunDir;
      shader.uniforms.uSimTime = this.uniforms.uSimTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aPisteMask;
          attribute vec2 aSnowUv;
          uniform sampler2D uSnowMap;
          uniform vec2 uSnowSpanXZ;
          uniform float uShowMoguls;
          varying vec3 vAlpineWorldPos;
          varying vec3 vAlpineWorldNormal;
          varying vec2 vAlpineSnowUv;
          varying float vAlpinePisteMask;

          vec2 alpineSmoothUvV(vec2 uv, float res) {
            vec2 p = clamp(uv, 0.0, 1.0) * res + 0.5;
            vec2 i = floor(p);
            vec2 f = p - i;
            f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
            return clamp((i + f - 0.5) / res, 0.0, 1.0);
          }
          `,
        )
        .replace(
          '#include <beginnormal_vertex>',
          /* glsl */ `
          #include <beginnormal_vertex>
          {
            float validUvN = step(0.0, aSnowUv.x) * step(aSnowUv.x, 1.0) * step(0.0, aSnowUv.y) * step(aSnowUv.y, 1.0);
            float mogulScaleN = mix(0.22, 0.72, uShowMoguls) * aPisteMask * validUvN;
            vec2 texStepN = vec2(1.0 / ${SNOW_GRID_SIZE}.0);
            float hLN = texture2D(uSnowMap, alpineSmoothUvV(aSnowUv - vec2(texStepN.x, 0.0), ${SNOW_GRID_SIZE}.0)).g;
            float hRN = texture2D(uSnowMap, alpineSmoothUvV(aSnowUv + vec2(texStepN.x, 0.0), ${SNOW_GRID_SIZE}.0)).g;
            float hDN = texture2D(uSnowMap, alpineSmoothUvV(aSnowUv - vec2(0.0, texStepN.y), ${SNOW_GRID_SIZE}.0)).g;
            float hUN = texture2D(uSnowMap, alpineSmoothUvV(aSnowUv + vec2(0.0, texStepN.y), ${SNOW_GRID_SIZE}.0)).g;
            float cellWorldX = max(0.5, (2.0 * uSnowSpanXZ.x) / ${SNOW_GRID_SIZE}.0);
            float cellWorldZ = max(0.5, (2.0 * uSnowSpanXZ.y) / ${SNOW_GRID_SIZE}.0);
            float dhDx = ((hRN - hLN) * ${MOGUL_SPAN_M.toFixed(2)} * mogulScaleN) / cellWorldX;
            float dhDz = ((hUN - hDN) * ${MOGUL_SPAN_M.toFixed(2)} * mogulScaleN) / cellWorldZ;
            objectNormal = normalize(objectNormal + vec3(-dhDx, 0.0, -dhDz) * 0.72);
          }
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          float validUv = step(0.0, aSnowUv.x) * step(aSnowUv.x, 1.0) * step(0.0, aSnowUv.y) * step(aSnowUv.y, 1.0);
          vec4 snowVert = texture2D(uSnowMap, alpineSmoothUvV(aSnowUv, ${SNOW_GRID_SIZE}.0));
          float mogulScaleV = mix(0.22, 0.72, uShowMoguls);
          float mogulDisp = (snowVert.g * ${MOGUL_SPAN_M.toFixed(2)} + (${MOGUL_MIN_M.toFixed(2)})) * mogulScaleV * aPisteMask * validUv;
          transformed.y += mogulDisp;
          vAlpineWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vAlpineWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
          vAlpineSnowUv = aSnowUv;
          vAlpinePisteMask = aPisteMask * validUv;
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uSnowMap;
          uniform sampler2D uTtcMap;
          uniform sampler2D uWeatherMap;
          uniform sampler2D uFlowMap;
          uniform sampler2D uMappedReference;
          uniform float uHasReference;
          uniform mat4 uToAtlas;
          uniform vec4 uAtlasExtent;
          uniform float uWeatherRes;
          uniform vec2 uSnowSpanXZ;
          uniform vec4 uWorldBounds;
          uniform vec3 uWindVec;
          uniform float uOverlayMode;
          uniform float uShowMoguls;
          uniform float uNightFactor;
          uniform float uFreezingY;
          uniform float uCloudCover;
          uniform float uBaseDepthCm;
          uniform float uBaseElevM;
          uniform float uSummitElevM;
          uniform float uImperialUnits;
          uniform float uLocalBaseY;
          uniform float uLocalSummitY;
          uniform vec3 uSunDir;
          uniform float uSimTime;
          varying vec3 vAlpineWorldPos;
          varying vec3 vAlpineWorldNormal;
          varying vec2 vAlpineSnowUv;
          varying float vAlpinePisteMask;

          float topoHash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          vec2 alpineSmoothUvF(vec2 uv, float res) {
            vec2 p = clamp(uv, 0.0, 1.0) * res + 0.5;
            vec2 i = floor(p);
            vec2 f = p - i;
            f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
            return clamp((i + f - 0.5) / res, 0.0, 1.0);
          }

          vec2 alpineFlowUv(vec2 worldXZ) {
            return clamp((worldXZ - uWorldBounds.xy) / max(uWorldBounds.zw, vec2(1.0)), 0.0, 1.0);
          }

          vec2 alpineFlowTan(vec2 worldXZ) {
            vec2 t = texture2D(uFlowMap, alpineFlowUv(worldXZ)).rg * 2.0 - 1.0;
            float l = length(t);
            return l > 0.05 ? t / l : vec2(0.0, 1.0);
          }

          // Returns vec4(passBandNeg1To1, mesoCombNeg1To1, fineCordNeg1To1, lapSeam01) using 4-corner trail tangents
          vec4 samplePatchCorduroy(vec2 wp, float fwWorld, float camDist) {
            const float TILE = 21.6;
            const float FREQ_PASS_HALF = 0.6041524; // 2*pi / 10.40m (alternating +/-5.20m PistenBully passes)
            const float FREQ_MESO = 8.055365;       // 2*pi / 0.78m mid-distance velvety comb grain
            const float FREQ_RIB = 33.069396;       // 2*pi / 0.19m crisp machined corduroy ribs

            float macroAtten = (1.0 - smoothstep(260.0, 440.0, camDist)) * (1.0 - smoothstep(0.95, 2.20, fwWorld));
            float mesoAtten = (1.0 - smoothstep(68.0, 210.0, camDist)) * (1.0 - smoothstep(0.14, 0.36, fwWorld));
            float fineAtten = (1.0 - smoothstep(24.0, 90.0, camDist)) * (1.0 - smoothstep(0.038, 0.108, fwWorld));
            float seamAtten = (1.0 - smoothstep(160.0, 340.0, camDist)) * (1.0 - smoothstep(0.55, 1.45, fwWorld));

            vec2 pCell = wp / TILE;
            vec2 iCell = floor(pCell);
            vec2 f = fract(pCell);
            vec2 u = f * f * (3.0 - 2.0 * f);

            vec2 c00 = iCell * TILE;
            vec2 c10 = (iCell + vec2(1.0, 0.0)) * TILE;
            vec2 c01 = (iCell + vec2(0.0, 1.0)) * TILE;
            vec2 c11 = (iCell + vec2(1.0, 1.0)) * TILE;

            vec2 t00 = alpineFlowTan(c00);
            vec2 t10 = alpineFlowTan(c10);
            vec2 t01 = alpineFlowTan(c01);
            vec2 t11 = alpineFlowTan(c11);

            float s00 = dot(wp - c00, vec2(-t00.y, t00.x));
            float s10 = dot(wp - c10, vec2(-t10.y, t10.x));
            float s01 = dot(wp - c01, vec2(-t01.y, t01.x));
            float s11 = dot(wp - c11, vec2(-t11.y, t11.x));

            float w00 = (1.0 - u.x) * (1.0 - u.y);
            float w10 = u.x * (1.0 - u.y);
            float w01 = (1.0 - u.x) * u.y;
            float w11 = u.x * u.y;
            float invNorm = inversesqrt(max(0.25, w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11));

            float laneRaw = w00 * cos(s00 * FREQ_PASS_HALF) + w10 * cos(s10 * FREQ_PASS_HALF)
              + w01 * cos(s01 * FREQ_PASS_HALF) + w11 * cos(s11 * FREQ_PASS_HALF);
            float passBand = clamp(laneRaw * invNorm * 1.45, -1.0, 1.0) * macroAtten;

            float seamRaw = w00 * pow(abs(sin(s00 * FREQ_PASS_HALF)), 22.0) + w10 * pow(abs(sin(s10 * FREQ_PASS_HALF)), 22.0)
              + w01 * pow(abs(sin(s01 * FREQ_PASS_HALF)), 22.0) + w11 * pow(abs(sin(s11 * FREQ_PASS_HALF)), 22.0);
            float lapSeam = clamp(seamRaw * invNorm, 0.0, 1.0) * seamAtten;

            float mesoRaw = w00 * cos(s00 * FREQ_MESO) + w10 * cos(s10 * FREQ_MESO)
              + w01 * cos(s01 * FREQ_MESO) + w11 * cos(s11 * FREQ_MESO);
            float mesoComb = clamp(mesoRaw * invNorm, -1.0, 1.0) * mesoAtten;

            float r00 = 0.86 * cos(s00 * FREQ_RIB) + 0.14 * cos(s00 * (FREQ_RIB * 2.0));
            float r10 = 0.86 * cos(s10 * FREQ_RIB) + 0.14 * cos(s10 * (FREQ_RIB * 2.0));
            float r01 = 0.86 * cos(s01 * FREQ_RIB) + 0.14 * cos(s01 * (FREQ_RIB * 2.0));
            float r11 = 0.86 * cos(s11 * FREQ_RIB) + 0.14 * cos(s11 * (FREQ_RIB * 2.0));
            float cordRaw = w00 * r00 + w10 * r10 + w01 * r01 + w11 * r11;
            float fineRib = clamp(cordRaw * invNorm, -1.0, 1.0) * fineAtten;
            return vec4(passBand, mesoComb, fineRib, lapSeam);
          }

          float topoNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(topoHash21(i), topoHash21(i + vec2(1.0, 0.0)), u.x),
              mix(topoHash21(i + vec2(0.0, 1.0)), topoHash21(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }

          float sampleWindSastrugi(vec2 wp, vec2 windDir) {
            vec2 wPerp = vec2(-windDir.y, windDir.x);
            float along = dot(wp, windDir);
            float across = dot(wp, wPerp);
            float warp = topoNoise(vec2(along * 0.072, across * 0.22));
            float detail = topoNoise(vec2(along * 0.18 + 4.3, across * 0.68 - 1.9));
            float ph = across * 0.78 + warp * 3.2 + detail * 1.1;
            float wave = 0.5 + 0.5 * sin(ph + 0.36 * sin(ph));
            return wave * 0.68 + detail * 0.32;
          }

          float sampleTrackedCarves(vec2 wp, vec2 tanDir) {
            vec2 rightDir = vec2(-tanDir.y, tanDir.x);
            float u = dot(wp, tanDir);
            float v = dot(wp, rightDir);
            float arcA = 1.0 - smoothstep(0.04, 0.24, abs(fract((v + sin(u * 0.19) * 1.45) * 0.68) - 0.5));
            float arcB = 1.0 - smoothstep(0.04, 0.22, abs(fract((v * 1.18 - sin(u * 0.23 + 1.9) * 1.25) * 0.82) - 0.5));
            float patchMod = topoNoise(vec2(u * 0.14, v * 0.45));
            float microChalk = topoNoise(vec2(u * 0.46 + 2.7, v * 1.85 - 1.3));
            float braided = mix(arcA, arcB, smoothstep(0.28, 0.72, patchMod));
            return clamp(braided * (0.48 + 0.52 * patchMod) * 0.72 + microChalk * 0.28, 0.0, 1.0);
          }
          `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec3 wNorm = normalize(vAlpineWorldNormal);
          float slopeCos = clamp(wNorm.y, 0.0, 1.0);
          float inBounds = step(0.0, vAlpineSnowUv.x) * step(vAlpineSnowUv.x, 1.0) * step(0.0, vAlpineSnowUv.y) * step(vAlpineSnowUv.y, 1.0);
          vec4 snowSample = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv, ${SNOW_GRID_SIZE}.0));

          float groomedMask = smoothstep(0.32, 0.80, vAlpinePisteMask);
          float corduroyVal = snowSample.r * groomedMask;
          float mogulH = (snowSample.g * ${MOGUL_SPAN_M.toFixed(2)} + (${MOGUL_MIN_M.toFixed(2)})) * vAlpinePisteMask;
          float iceVal = snowSample.b * vAlpinePisteMask;
          float grooveVal = (snowSample.a * 2.0 - 1.0) * vAlpinePisteMask;

          float camDist = length(vViewPosition);
          float fwCord = fwidth(vAlpineWorldPos.x) + fwidth(vAlpineWorldPos.z);
          vec4 flowData = texture2D(uFlowMap, alpineFlowUv(vAlpineWorldPos.xz));
          vec4 patchCord = samplePatchCorduroy(vAlpineWorldPos.xz, fwCord, camDist);

          // 1. Triplanar Fractured Granite Cliffs & Concave Couloir Snow Gullies
          vec2 triBlend = abs(wNorm.xz) / max(0.001, abs(wNorm.x) + abs(wNorm.z));
          float triRockA = topoNoise(vAlpineWorldPos.xy * vec2(0.14, 0.34));
          float triRockB = topoNoise(vAlpineWorldPos.zy * vec2(0.14, 0.34));
          float rockFracture = triRockA * triBlend.y + triRockB * triBlend.x;
          float strata = 0.5 + 0.5 * sin(vAlpineWorldPos.y * 0.62 + rockFracture * 3.8 + vAlpineWorldPos.x * 0.08);
          float slateGrain = topoNoise(vAlpineWorldPos.xy * 0.72 + vAlpineWorldPos.zy * 0.72);
          float couloirHold = smoothstep(0.51, 0.39, flowData.b) * 0.24;
          float cliffSteep = smoothstep(0.84, 0.56, slopeCos + couloirHold) * (1.0 - groomedMask);
          float ledgeSnow = smoothstep(0.56, 0.78, slopeCos + (strata - 0.5) * 0.20 + couloirHold * 0.4);
          float rockMask = clamp(cliffSteep * (1.0 - ledgeSnow * 0.74), 0.0, 1.0);
          float graniteCrevice = smoothstep(0.28, 0.75, abs(rockFracture * 2.0 - 1.0));
          vec3 slateCol = mix(vec3(0.17, 0.20, 0.25), vec3(0.35, 0.39, 0.46), strata * 0.48 + slateGrain * 0.36 + graniteCrevice * 0.16);
          float rimeFrost = smoothstep(0.45, 0.12, rockMask) * smoothstep(0.42, 0.78, strata);
          slateCol = mix(slateCol, vec3(0.76, 0.84, 0.93), rimeFrost * 0.42);

          // 2. Crisp Natural Snow, Wind Sastrugi, Carve Tracks & Trail-Tangent Corduroy Lanes
          vec2 windDirW = normalize(length(uWindVec.xy) > 0.01 ? uWindVec.xy : vec2(0.707, 0.707));
          float sastrugi = sampleWindSastrugi(vAlpineWorldPos.xz, windDirW);
          float grainMicro = topoNoise(vAlpineWorldPos.xz * 2.9);
          float ridgeExposure = smoothstep(0.45, 0.72, flowData.b) * 0.5 + flowData.a * 0.5;
          float windSastrugiStrength = mix(0.28, 0.85, uWindVec.z) * (0.45 + 0.55 * ridgeExposure);
          vec3 offPisteSnow = mix(vec3(0.865, 0.905, 0.958), vec3(0.955, 0.974, 0.996), mix(0.38, sastrugi, windSastrugiStrength));
          offPisteSnow *= 0.982 + 0.032 * grainMicro;

          float mesoWave = 0.5 + 0.5 * patchCord.y;
          float fineCord = 0.5 + 0.5 * patchCord.z;
          float lapSeamDark = patchCord.w * 0.048 * corduroyVal;

          vec3 groomedSnow = vec3(0.968, 0.982, 1.0) * (1.0 + patchCord.x * 0.036 * corduroyVal);
          groomedSnow *= mix(1.0, 0.968 + 0.032 * mesoWave, corduroyVal);
          groomedSnow = mix(groomedSnow, groomedSnow * mix(vec3(0.865, 0.918, 0.985), vec3(1.0), fineCord), corduroyVal * (0.28 + 0.45 * abs(patchCord.z)));
          groomedSnow *= 1.0 - lapSeamDark;
          groomedSnow *= 0.986 + 0.024 * grainMicro;

          // Anisotropic skied-chalk micro-scuff gated strictly by real rider-stamped groove intensity
          vec2 localTanC = normalize(length(flowData.rg * 2.0 - 1.0) > 0.05 ? flowData.rg * 2.0 - 1.0 : vec2(0.0, 1.0));
          float realWearMask = clamp(abs(grooveVal) * 2.5, 0.0, 1.0) * clamp((1.0 - corduroyVal * 0.58) * groomedMask, 0.0, 1.0);
          float carveTracksC = sampleTrackedCarves(vAlpineWorldPos.xz, localTanC) * realWearMask * (1.0 - smoothstep(0.18, 0.68, fwCord));
          groomedSnow = mix(groomedSnow, vec3(0.795, 0.87, 0.955), carveTracksC * 0.42);

          vec3 baseSnow = mix(offPisteSnow, groomedSnow, groomedMask);

          // Groomed piste-edge snowbank berm shading & shadow lip
          float edgeBank = sin(clamp((vAlpinePisteMask - 0.24) / 0.52, 0.0, 1.0) * 3.14159) * (1.0 - rockMask);
          baseSnow = mix(baseSnow, vec3(0.995, 0.998, 1.0), edgeBank * 0.14);

          // Sculpted optical mogul trough glaze vs crisp pushed-powder crest pillows
          float mogulReliefOpt = mix(0.35, 1.0, uShowMoguls);
          float mogulTroughMask = smoothstep(-0.02, -0.28, mogulH) * mogulReliefOpt;
          float troughFactor = clamp((mogulTroughMask * 0.46 + abs(grooveVal) * 0.14), 0.0, 0.54);
          float crestLit = smoothstep(0.03, 0.26, mogulH) * 0.24 * mogulReliefOpt;
          baseSnow = mix(baseSnow, vec3(0.68, 0.81, 0.95), troughFactor);
          baseSnow = mix(baseSnow, vec3(0.995, 0.998, 1.0), crestLit);

          // 3. Natural Optical Snow Surface States (with diagnostic color tints reserved for map overlays)
          float elevNorm = clamp((vAlpineWorldPos.y - uLocalBaseY) / max(1.0, uLocalSummitY - uLocalBaseY), 0.0, 1.0);
          vec4 wSample = texture2D(uWeatherMap, alpineSmoothUvF(vAlpineSnowUv, uWeatherRes));
          float wSun = wSample.r;
          float wWet = wSample.g * vAlpinePisteMask;
          float wPow = wSample.b;
          float wCrust = wSample.a * vAlpinePisteMask;
          float powMask = clamp(wPow * 1.15, 0.0, 1.0);
          float cornMask = smoothstep(0.06, 0.14, wWet) * (1.0 - smoothstep(0.27, 0.36, wWet));
          float slushMask = smoothstep(0.28, 0.64, wWet);
          float crustMask = clamp(wCrust * (1.0 - slushMask), 0.0, 1.0);
          float glareIceMask = smoothstep(0.08, 0.78, iceVal * 1.15 + (grainMicro - 0.5) * 0.12);

          // Dry Cold Powder: high-albedo crystalline snow white, preserving cool blue-shadowed ski trenches
          baseSnow = mix(baseSnow, vec3(0.985, 0.992, 1.0), powMask * 0.72 * vAlpinePisteMask);
          float powderTrench = clamp(carveTracksC * 0.65 + abs(grooveVal) * 0.32, 0.0, 1.0) * powMask * vAlpinePisteMask;
          baseSnow = mix(baseSnow, vec3(0.77, 0.86, 0.965), powderTrench * 0.46);
          // Hero Spring Corn: natural sun-warmed granular ivory
          baseSnow = mix(baseSnow, vec3(0.955, 0.944, 0.916), cornMask * 0.56);
          // Refrozen Sun Crust: cool wind-glazed dull steel-slate
          baseSnow = mix(baseSnow, vec3(0.755, 0.818, 0.892), crustMask * 0.68);
          // Warm Wet Slush: darker waterlogged damp snow with muddy/rutted traffic streaks
          vec3 slushCol = mix(vec3(0.685, 0.705, 0.725), vec3(0.555, 0.545, 0.530), clamp(carveTracksC * 0.75 + abs(grooveVal) * 0.45, 0.0, 1.0));
          baseSnow = mix(baseSnow, slushCol, slushMask * 0.80);
          // Scraped Glare Ice: cold translucent steel-blue boilerplate with visible skate/carve streaks
          vec3 iceCol = mix(vec3(0.50, 0.69, 0.865), vec3(0.39, 0.58, 0.77), clamp(carveTracksC * 0.65 + grainMicro * 0.35, 0.0, 1.0));
          baseSnow = mix(baseSnow, iceCol, glareIceMask * 0.84);

          // Thin-snowpack & early-season bare-ground / scree / dry-grass exposure (< 55 cm base)
          // Note: GLSL smoothstep requires edge0 < edge1 strictly on all WebGL/Metal/ANGLE drivers.
          float thinSeverity = 1.0 - smoothstep(4.0, 55.0, uBaseDepthCm);
          float thinCrit = 1.0 - smoothstep(2.0, 26.0, uBaseDepthCm);
          float thinElevFactor = 1.0 - smoothstep(0.05, 0.88, elevNorm) * 0.52;
          float thinPatchCoarse = topoNoise(vAlpineWorldPos.xz * 0.048 + vec2(3.1, -1.7));
          float thinPatchMed = topoNoise(vAlpineWorldPos.xz * 0.16 + vec2(-2.4, 5.2));
          float thinPatchFine = topoNoise(vAlpineWorldPos.xz * 0.58 + vec2(7.3, 1.9));
          float thinField = thinPatchCoarse * 0.50 + thinPatchMed * 0.34 + thinPatchFine * 0.16;
          vec3 dryGrassCol = vec3(0.48, 0.41, 0.27);
          vec3 alpineDirtCol = vec3(0.35, 0.28, 0.22);
          vec3 darkScreeCol = vec3(0.27, 0.28, 0.31);
          vec3 exposedEarthCol = mix(alpineDirtCol, dryGrassCol, smoothstep(0.35, 0.72, thinPatchMed) * (1.0 - elevNorm * 0.65));
          exposedEarthCol = mix(exposedEarthCol, darkScreeCol, smoothstep(0.56, 0.84, thinPatchFine) * (0.45 + 0.55 * elevNorm));
          // Off-piste hillsides expose earth, dry grass & scree strongly when snowpack is thin
          float offPisteThinSignal = thinSeverity * (0.58 + 0.36 * thinElevFactor + 0.22 * ridgeExposure + 0.18 * wSun);
          float offThresh = clamp(0.76 - offPisteThinSignal * 0.54, 0.12, 0.76);
          float thinOffPisteMask = smoothstep(offThresh, offThresh + 0.16, thinField) * (1.0 - vAlpinePisteMask) * (1.0 - smoothstep(38.0, 58.0, uBaseDepthCm));
          // On-piste runs hold a snowmaking ribbon longer, but expose brown scrapes, edges & rock sharks below ~42 cm
          float pisteEdgeFactor = 1.0 - smoothstep(0.35, 0.88, vAlpinePisteMask);
          float pisteWearSignal = clamp(iceVal * 0.90 + troughFactor * 0.80 + pisteEdgeFactor * 0.60 + thinCrit * 0.50, 0.0, 1.25);
          float pisteThresh = clamp(0.84 - thinSeverity * (0.34 + 0.30 * pisteWearSignal), 0.20, 0.84);
          float thinPisteMask = smoothstep(pisteThresh, pisteThresh + 0.14, thinField) * vAlpinePisteMask * (1.0 - smoothstep(26.0, 46.0, uBaseDepthCm));
          float thinCoverMask = clamp(max(thinOffPisteMask, thinPisteMask), 0.0, 1.0);
          baseSnow = mix(baseSnow, exposedEarthCol, thinCoverMask * 0.92);

          vec3 terrainAlbedo = mix(baseSnow, slateCol, rockMask);

          // Snow roughness: slicker specular glint on boilerplate ice & crust, matte on fresh powder & exposed earth
          float cordRough = mix(0.94, 0.90, clamp(corduroyVal, 0.0, 1.0));
          float stateRough = mix(cordRough, 0.96, powMask * vAlpinePisteMask);
          stateRough = mix(stateRough, 0.90, cornMask);
          stateRough = mix(stateRough, 0.74, crustMask);
          stateRough = mix(stateRough, 0.78, slushMask);
          stateRough = mix(stateRough, 0.58, glareIceMask);
          stateRough = mix(stateRough, 0.86, mogulTroughMask * 0.75);
          stateRough = mix(stateRough, 0.96, smoothstep(0.03, 0.25, mogulH) * mogulReliefOpt * 0.45);
          stateRough = mix(stateRough, 0.95, thinCoverMask);
          float alpineRoughness = mix(stateRough, 0.92, rockMask);
          float alpineSnowMask = (1.0 - rockMask) * (1.0 - thinCoverMask * 0.85) * inBounds;
          float alpinePowderMask = powMask * vAlpinePisteMask * (1.0 - rockMask) * (1.0 - thinCoverMask);
          float zenithOcc = mix(0.84, 1.0, smoothstep(0.35, 0.92, slopeCos));
          float troughAO = 1.0 - clamp((smoothstep(-0.01, -0.34, mogulH) * 0.36 + abs(grooveVal) * 0.12 + carveTracksC * 0.10 + edgeBank * 0.14) * mogulReliefOpt, 0.0, 0.44);
          float rockAO = 1.0 - max(rockMask, thinCoverMask * 0.65) * (1.0 - slateGrain) * 0.24;
          float alpineAO = zenithOcc * troughAO * rockAO;
          alpineRoughness = clamp(alpineRoughness + (grainMicro - 0.5) * 0.025, 0.55, 0.98);

          // 4. Sunlit-Warm vs. Ridge-Shade-Cool Sky Scattering + Wind-Drifting Cloud Shadows
          vec2 cloudUvA = vAlpineWorldPos.xz * 0.0038 - windDirW * (uSimTime * 0.016);
          float cloudNoise = topoNoise(cloudUvA) * 0.65 + topoNoise(cloudUvA * 2.15 + vec2(4.2, -2.7)) * 0.35;
          float brokenSkyVis = smoothstep(0.10, 0.72, uCloudCover) * (1.0 - smoothstep(0.86, 1.0, uCloudCover) * 0.55) * (1.0 - uNightFactor);
          float alpineCloudShadow = smoothstep(0.46, 0.72, cloudNoise) * brokenSkyVis * 0.85;
          float clearSky = 1.0 - smoothstep(0.35, 0.92, uCloudCover);
          float sunLit = smoothstep(0.14, 0.62, wSun) * clearSky * (1.0 - alpineCloudShadow * 0.75);
          vec3 shadeTint = mix(vec3(0.83, 0.89, 0.98), vec3(0.96, 0.97, 0.99), uCloudCover * 0.72);
          vec3 warmTint = vec3(1.03, 1.005, 0.96);
          terrainAlbedo *= mix(shadeTint, warmTint, sunLit);
          terrainAlbedo *= mix(vec3(1.0), vec3(0.86, 0.91, 0.98), alpineCloudShadow * 0.65);

          // Subtle diffuse wash under heavy overcast without muddy grey crush
          float luma = dot(terrainAlbedo, vec3(0.299, 0.587, 0.114));
          terrainAlbedo = mix(terrainAlbedo, vec3(luma) * vec3(0.955, 0.97, 0.995), smoothstep(0.66, 0.98, uCloudCover) * 0.24);

          // 5. Anti-Aliased Topographic Contour Lines (faded cleanly OUT near close cameras in default view)
          float elevM = mix(uBaseElevM, uSummitElevM, elevNorm);
          float elevUnit = mix(elevM, elevM * 3.28084, step(0.5, uImperialUnits));
          float minorInt = mix(50.0, 200.0, step(0.5, uImperialUnits));
          float majorInt = mix(200.0, 1000.0, step(0.5, uImperialUnits));

          float minorCoord = elevUnit / minorInt;
          float majorCoord = elevUnit / majorInt;
          float fwMin = max(fwidth(minorCoord), 0.002);
          float fwMaj = max(fwidth(majorCoord), 0.0005);
          float minorDist = abs(fract(minorCoord - 0.5) - 0.5) / fwMin;
          float majorDist = abs(fract(majorCoord - 0.5) - 0.5) / fwMaj;
          float contourMidVis = smoothstep(65.0, 170.0, camDist) * (1.0 - smoothstep(240.0, 500.0, camDist));
          float contourDiagVis = 1.0 - smoothstep(180.0, 460.0, camDist);
          float contourAtten = mix(contourMidVis * 0.36, contourDiagVis, step(0.5, uOverlayMode));
          float minorLine = (1.0 - smoothstep(0.65, 1.55, minorDist)) * 0.22 * contourAtten;
          float majorLine = (1.0 - smoothstep(0.75, 1.85, majorDist)) * 0.44 * contourAtten;
          vec3 contourInk = mix(vec3(0.38, 0.50, 0.64), vec3(0.16, 0.22, 0.30), rockMask);
          terrainAlbedo = mix(terrainAlbedo, contourInk, clamp(minorLine + majorLine, 0.0, 0.45));

          // 6. Crisp Dashed 0°C / 32°F Freezing-Level Contour Band (reserved for map overlays where the legend shows it)
          float freezeValid = smoothstep(uLocalBaseY + 1.5, uLocalBaseY + 5.0, uFreezingY) * smoothstep(uLocalSummitY - 2.0, uLocalSummitY - 8.0, uFreezingY);
          float freezeSlopeSin = max(0.24, sqrt(max(0.0, 1.0 - slopeCos * slopeCos)));
          float freezeDist = abs(vAlpineWorldPos.y - uFreezingY) / freezeSlopeSin;
          float freezeDash = step(0.36, fract((vAlpineWorldPos.x + vAlpineWorldPos.z) * 0.085));
          float freezeLine = smoothstep(3.1, 0.55, freezeDist) * freezeValid * freezeDash * clamp(vAlpinePisteMask + 0.35, 0.0, 1.0);

          if (uOverlayMode > 0.5 && uOverlayMode < 1.5 && vAlpinePisteMask > 0.05) {
            // 1 = Stigmergy Ice/Mogul Heatmap
            float iceH = clamp(iceVal * 1.45, 0.0, 1.0);
            float mogH = clamp(max(0.0, mogulH) * 2.2, 0.0, 1.0);
            vec3 heat = mix(terrainAlbedo * 0.76, vec3(0.08, 0.64, 0.98), iceH);
            heat = mix(heat, vec3(0.98, 0.48, 0.10), mogH * 0.88);
            terrainAlbedo = mix(terrainAlbedo, heat, 0.78 * vAlpinePisteMask);
          } else if (uOverlayMode > 1.5 && uOverlayMode < 2.5 && inBounds > 0.5) {
            // 2 = TTC Risk Heatmap
            vec4 ttcData = texture2D(uTtcMap, clamp(vAlpineSnowUv, 0.0, 1.0));
            float risk = clamp(ttcData.r * 1.35, 0.0, 1.0);
            vec3 riskCol = mix(vec3(0.12, 0.80, 0.38), vec3(0.98, 0.16, 0.12), risk);
            terrainAlbedo = mix(terrainAlbedo, riskCol, clamp(risk * 0.82, 0.0, 0.82) * vAlpinePisteMask);
          } else if (uOverlayMode > 2.5 && uOverlayMode < 3.5 && inBounds > 0.5) {
            // 3 = Sun & Melt Lens
            vec3 shadeCol = vec3(0.18, 0.32, 0.64);
            vec3 sunCol = vec3(0.98, 0.64, 0.16);
            vec3 aspectHeat = mix(shadeCol, sunCol, smoothstep(0.08, 0.62, wSun));
            aspectHeat = mix(aspectHeat, vec3(0.94, 0.32, 0.18), slushMask * 0.48);
            terrainAlbedo = mix(terrainAlbedo, aspectHeat, mix(0.50, 0.80, vAlpinePisteMask));
            terrainAlbedo = mix(terrainAlbedo, vec3(0.14, 0.92, 1.0), smoothstep(3.4, 0.55, freezeDist) * freezeValid * 0.92);
          } else if (uOverlayMode > 3.5 && inBounds > 0.5) {
            vec3 qualityCol = ${shaderColor(SNOW_SURFACES.mixed.color)};
            qualityCol = mix(qualityCol, ${shaderColor(SNOW_SURFACES.groomed.color)}, clamp(corduroyVal * 1.15, 0.0, 1.0));
            qualityCol = mix(qualityCol, ${shaderColor(SNOW_SURFACES.corn.color)}, clamp(cornMask * 1.15, 0.0, 1.0));
            qualityCol = mix(qualityCol, ${shaderColor(SNOW_SURFACES.powder.color)}, clamp(wPow * 1.35, 0.0, 1.0));
            qualityCol = mix(qualityCol, ${shaderColor(SNOW_SURFACES.slush.color)}, clamp(slushMask * 1.15, 0.0, 1.0));
            float hardRisk = clamp(max(iceVal * 1.35, wCrust * 1.15), 0.0, 1.0);
            qualityCol = mix(qualityCol, ${shaderColor(SNOW_SURFACES.ice.color)}, hardRisk);
            // Broad, stationary marks survive shadows and remain legible without hue.
            vec2 snowPos = vAlpineWorldPos.xz;
            float across = dot(snowPos, vec2(-localTanC.y, localTanC.x));
            float mark = corduroyVal * cos(across * 1.4);
            mark = mix(mark, smoothstep(0.48, 0.72, grainMicro) * 2.0 - 1.0, clamp(wPow, 0.0, 1.0));
            mark = mix(mark, sin(across * 0.75 + sin(dot(snowPos, localTanC) * 0.62)), slushMask);
            mark = mix(mark, cos((snowPos.x + snowPos.y) * 0.95), hardRisk);
            qualityCol *= 1.0 + mix(0.24, 0.32, max(hardRisk, slushMask)) * mark * (1.0 - smoothstep(0.75, 2.8, fwCord));
            float lensAlpha = 0.82 * clamp(vAlpinePisteMask + 0.18, 0.0, 1.0) * (1.0 - thinOffPisteMask * 0.88);
            terrainAlbedo = mix(terrainAlbedo, qualityCol, lensAlpha);
            // Let thin-cover bare earth/rock patches punch visibly through the surface lens on pistes too
            terrainAlbedo = mix(terrainAlbedo, mix(exposedEarthCol, vec3(0.46, 0.31, 0.20), 0.35), thinPisteMask * 0.88);
            terrainAlbedo = mix(terrainAlbedo, ${shaderColor(FREEZING_LINE_COLOR)}, freezeLine * 0.90);
          }

          // Keep neighbouring mapped corridors continuous across the ride window.
          // Only modeled runs carry the simulation's surface markings.
          if (uHasReference > 0.5 && vAlpinePisteMask < 0.98) {
            vec2 xy = (uToAtlas * vec4(vAlpineWorldPos, 1.0)).xz;
            vec2 uv = (xy - uAtlasExtent.xy) / uAtlasExtent.zw;
            if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
              float line = texture2D(uMappedReference, vec2(uv.x, 1.0 - uv.y)).r;
              float ink = smoothstep(0.42, 0.75, line) * (1.0 - vAlpinePisteMask) * (1.0 - thinOffPisteMask * 0.94) * (1.0 - rockMask);
              terrainAlbedo = mix(terrainAlbedo, vec3(0.90, 0.95, 0.94), ink);
            }
          }

          // Reserve painted amber/orange mogul contour ink for diagnostic heatmap overlays only
          if (uOverlayMode > 0.5 && uOverlayMode < 3.5 && uShowMoguls > 0.5 && inBounds > 0.5 && vAlpinePisteMask >= 0.45) {
            float relief = abs(snowSample.g * ${MOGUL_SPAN_M.toFixed(2)} + (${MOGUL_MIN_M.toFixed(2)}));
            float bumpContour = 1.0 - smoothstep(0.06, 0.24, abs(fract(relief * 12.5) - 0.5));
            float mildRing = smoothstep(0.065, 0.095, relief) * bumpContour * 0.48;
            float marked = smoothstep(${MOGUL_RELIEF_M.toFixed(2)}, ${(MOGUL_RELIEF_M + 0.025).toFixed(3)}, relief);
            vec3 bumpInk = mix(vec3(0.96, 0.58, 0.14), vec3(1.0, 0.36, 0.035), marked);
            terrainAlbedo = mix(terrainAlbedo, bumpInk, clamp(mildRing + marked * (0.72 + 0.22 * bumpContour), 0.0, 0.94));
          }
          diffuseColor.rgb = terrainAlbedo;
          `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          roughnessFactor = alpineRoughness;
          `,
        )
        .replace(
          '#include <aomap_fragment>',
          /* glsl */ `
          #include <aomap_fragment>
          reflectedLight.indirectDiffuse *= alpineAO;
          reflectedLight.directDiffuse *= mix(1.0, alpineAO, 0.42);
          `,
        )
        .replace(
          '#include <lights_fragment_end>',
          /* glsl */ `
          #include <lights_fragment_end>
          {
            vec3 wNormS = normalize(vAlpineWorldNormal);
            vec3 sunDirS = normalize(uSunDir);
            vec3 viewDirS = normalize(cameraPosition - vAlpineWorldPos);
            float ndlS = dot(wNormS, sunDirS);
            float sunVisS = (1.0 - smoothstep(0.35, 0.94, uCloudCover) * 0.72) * (1.0 - uNightFactor * 0.92) * (1.0 - alpineCloudShadow * 0.58);
            reflectedLight.directDiffuse *= mix(1.0, 0.70, alpineCloudShadow);
            float sssWrap = max(0.0, (ndlS + 0.45) / 1.45 - max(0.0, ndlS));
            float sssWeight = sssWrap * 0.48 * alpineSnowMask * sunVisS;
            reflectedLight.directDiffuse += vec3(0.32, 0.58, 0.88) * sssWeight * diffuseColor.rgb;

            // Keep slope matte & glare-free for maximum terrain/mogul/track readability (no sunlight specular reflection)
            vec3 halfVecS = normalize(sunDirS + viewDirS);
            vec2 flowTanS = alpineFlowTan(vAlpineWorldPos.xz);
            vec3 combTan = normalize(vec3(flowTanS.x, 0.0, flowTanS.y));
            float sinTH = sqrt(max(0.0, 1.0 - pow(clamp(dot(combTan, halfVecS), -1.0, 1.0), 2.0)));
            float anisoSpec = pow(sinTH, 7.0) * max(0.0, dot(wNormS, halfVecS)) * 0.0;
            reflectedLight.directSpecular = vec3(anisoSpec);
            reflectedLight.indirectSpecular = vec3(0.0);
          }
          `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          #include <normal_fragment_maps>
          vec2 texStep = vec2(1.0 / ${SNOW_GRID_SIZE}.0) * 1.15;
          float hL = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv - vec2(texStep.x, 0.0), ${SNOW_GRID_SIZE}.0)).g;
          float hR = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv + vec2(texStep.x, 0.0), ${SNOW_GRID_SIZE}.0)).g;
          float hD = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv - vec2(0.0, texStep.y), ${SNOW_GRID_SIZE}.0)).g;
          float hU = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv + vec2(0.0, texStep.y), ${SNOW_GRID_SIZE}.0)).g;

          vec4 ssNorm = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv, ${SNOW_GRID_SIZE}.0));
          float gL = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv - vec2(texStep.x, 0.0), ${SNOW_GRID_SIZE}.0)).a;
          float gR = texture2D(uSnowMap, alpineSmoothUvF(vAlpineSnowUv + vec2(texStep.x, 0.0), ${SNOW_GRID_SIZE}.0)).a;

          float camDistN = length(vViewPosition);
          float groomedN = smoothstep(0.32, 0.80, vAlpinePisteMask);
          float fwCordN = fwidth(vAlpineWorldPos.x) + fwidth(vAlpineWorldPos.z);
          float carveAttenN = (1.0 - smoothstep(45.0, 165.0, camDistN)) * (1.0 - smoothstep(0.16, 0.62, fwCordN));
          vec2 flowTanN = alpineFlowTan(vAlpineWorldPos.xz);
          vec2 flowRightN = vec2(-flowTanN.y, flowTanN.x);
          vec4 patchCordN = samplePatchCorduroy(vAlpineWorldPos.xz, fwCordN, camDistN);
          vec4 patchCordNR = samplePatchCorduroy(vAlpineWorldPos.xz + flowRightN * 0.35, fwCordN, camDistN);
          float passCrownN = (patchCordN.x - patchCordNR.x) * 0.42 + (patchCordN.w - patchCordNR.w) * 0.30;
          float cordSlopeN = (patchCordN.z * 0.26 + patchCordN.y * 0.13 + passCrownN * 0.14) * ssNorm.r * groomedN;

          // Sastrugi wind ripple normal on exposed off-piste snow
          vec2 wDirN = normalize(length(uWindVec.xy) > 0.01 ? uWindVec.xy : vec2(0.707, 0.707));
          vec2 wPerpN = vec2(-wDirN.y, wDirN.x);
          float sL = sampleWindSastrugi(vAlpineWorldPos.xz - wPerpN * 0.45, wDirN);
          float sR = sampleWindSastrugi(vAlpineWorldPos.xz + wPerpN * 0.45, wDirN);
          float sastrugiSlopeN = (sL - sR) * 0.32 * (1.0 - groomedN * 0.78) * mix(0.35, 1.0, uWindVec.z);

          // Real rider-stamped skied-chalk micro-scuff normal & close crystal micro-grain
          float realGrooveN = clamp(abs(ssNorm.a * 2.0 - 1.0) * 2.3, 0.0, 1.0);
          float trackedN = realGrooveN * clamp((1.0 - ssNorm.r * 0.72) * groomedN, 0.0, 1.0);
          float cL = sampleTrackedCarves(vAlpineWorldPos.xz - flowRightN * 0.18, flowTanN);
          float cR = sampleTrackedCarves(vAlpineWorldPos.xz + flowRightN * 0.18, flowTanN);
          float carveSlopeN = (cL - cR) * 0.24 * trackedN * carveAttenN;

          // Mogul wall shave micro-facet relief so bumps look sculpted rather than spherical
          float mogH = (ssNorm.g * ${MOGUL_SPAN_M.toFixed(2)} + (${MOGUL_MIN_M.toFixed(2)})) * vAlpinePisteMask;
          float mogFlank = smoothstep(-0.02, -0.18, mogH) * (1.0 - smoothstep(-0.18, -0.34, mogH)) * uShowMoguls;
          float shaveChatter = (cL - cR) * 0.12 * mogFlank * carveAttenN;

          float grainCloseN = 1.0 - smoothstep(14.0, 56.0, camDistN);
          float grX = topoNoise((vAlpineWorldPos.xz + vec2(0.14, 0.0)) * 3.1) - topoNoise((vAlpineWorldPos.xz - vec2(0.14, 0.0)) * 3.1);
          float grZ = topoNoise((vAlpineWorldPos.xz + vec2(0.0, 0.14)) * 3.1) - topoNoise((vAlpineWorldPos.xz - vec2(0.0, 0.14)) * 3.1);
          float grainAmpN = 0.085 * grainCloseN;

          float invCellX = 300.0 / max(80.0, uSnowSpanXZ.x);
          float invCellZ = 570.0 / max(120.0, uSnowSpanXZ.y);
          float rockSteepN = clamp(smoothstep(0.84, 0.56, normalize(vAlpineWorldNormal).y) * (1.0 - groomedN), 0.0, 1.0);
          float rkL = topoNoise((vAlpineWorldPos.xy - vec2(0.55, 0.0)) * vec2(0.16, 0.36));
          float rkR = topoNoise((vAlpineWorldPos.xy + vec2(0.55, 0.0)) * vec2(0.16, 0.36));
          float rkD = topoNoise((vAlpineWorldPos.zy - vec2(0.55, 0.0)) * vec2(0.16, 0.36));
          float rkU = topoNoise((vAlpineWorldPos.zy + vec2(0.55, 0.0)) * vec2(0.16, 0.36));
          float edgeBankN = cos(clamp((vAlpinePisteMask - 0.24) / 0.52, 0.0, 1.0) * 3.14159) * smoothstep(0.20, 0.35, vAlpinePisteMask) * (1.0 - smoothstep(0.70, 0.82, vAlpinePisteMask)) * 0.22;
          float dX = ((hL - hR) * 2.15 * invCellX + (gL - gR) * 0.55) * vAlpinePisteMask + (cordSlopeN + carveSlopeN + shaveChatter + edgeBankN) * flowRightN.x + sastrugiSlopeN * wPerpN.x + grX * grainAmpN + (rkL - rkR) * 0.72 * rockSteepN;
          float dZ = ((hD - hU) * 1.85 * invCellZ) * vAlpinePisteMask + (cordSlopeN + carveSlopeN + shaveChatter + edgeBankN) * flowRightN.y + sastrugiSlopeN * wPerpN.y + grZ * grainAmpN + (rkD - rkU) * 0.72 * rockSteepN;

          vec3 viewPerturb = (viewMatrix * vec4(dX, 0.0, dZ, 0.0)).xyz;
          normal = normalize(normal + viewPerturb);
          `,
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          // Keep 0°C freezing line readable in deep ridge shadows only when a freezing-line overlay is active
          if (uOverlayMode > 2.5) {
            float fValidE = smoothstep(uLocalBaseY + 1.5, uLocalBaseY + 5.0, uFreezingY) * smoothstep(uLocalSummitY - 2.0, uLocalSummitY - 8.0, uFreezingY);
            float fDistE = abs(vAlpineWorldPos.y - uFreezingY);
            float fDashE = step(0.36, fract((vAlpineWorldPos.x + vAlpineWorldPos.z) * 0.085));
            float camDistE = length(vViewPosition);
            float fCloseE = mix(0.24, 0.85, smoothstep(55.0, 150.0, camDistE));
            float fGlowE = smoothstep(1.55, 0.25, fDistE) * fValidE * fDashE * clamp(vAlpinePisteMask + 0.35, 0.0, 1.0) * fCloseE;
            totalEmissiveRadiance += vec3(0.05, 0.24, 0.32) * fGlowE * (1.0 - uNightFactor * 0.45);
          }

          // Sunlit crystal sparkle glare disabled for cleaner, glare-free slope readability
          `,
        );
    };

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    const skirtVerts = 2 * (this.gridSegX + this.gridSegZ) * 6;
    const skirtGeo = new THREE.BufferGeometry();
    skirtGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(skirtVerts * 3), 3));
    skirtGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(skirtVerts * 3), 3));
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0xe6eff8,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    this.seamSkirt = new THREE.Mesh(skirtGeo, skirtMat);
    this.seamSkirt.name = 'Sector perimeter seam skirt';
    this.seamSkirt.receiveShadow = true;
    this.seamSkirt.castShadow = false;
    this.mesh.add(this.seamSkirt);
    this.setTerrainProvider(terrain);
  }

  public setOverlayMode(mode: OverlayMode): void {
    this.uniforms.uOverlayMode.value = OVERLAY_INDEX[mode];
  }

  public setMogulsVisible(visible: boolean): void {
    this.uniforms.uShowMoguls.value = visible ? 1 : 0;
  }

  public setWeatherUniforms(freezingLocalY: number, cloudCover: number, baseDepthCm = 100): void {
    this.uniforms.uFreezingY.value = freezingLocalY;
    this.uniforms.uCloudCover.value = cloudCover;
    this.uniforms.uBaseDepthCm.value = baseDepthCm;
  }

  public setElevationUniforms(baseElevM: number, summitElevM: number, imperialUnits: boolean): void {
    this.uniforms.uBaseElevM.value = baseElevM;
    this.uniforms.uSummitElevM.value = summitElevM;
    this.uniforms.uImperialUnits.value = imperialUnits ? 1.0 : 0.0;
  }

  public setNightFactor(nightFactor: number): void {
    this.uniforms.uNightFactor.value = nightFactor;
  }

  public setSunDirection(dir: THREE.Vector3): void {
    this.uniforms.uSunDir.value.copy(dir).normalize();
  }

  public setWindVector(dirX: number, dirZ: number, windKmh: number): void {
    const len = Math.hypot(dirX, dirZ) || 1;
    const speed01 = Math.max(0, Math.min(1, windKmh / 90));
    this.uniforms.uWindVec.value.set(dirX / len, dirZ / len, speed01);
  }

  /** Share the upload cadence between snow wear and congestion; either texture can change on its own. */
  public syncTextures(dt = 0.085, forceNow = false): void {
    this.uniforms.uSimTime.value += dt;
    this.syncAccumS += dt;
    if ((this.snowField.dirty || this.snowField.ttcDirty) && (forceNow || this.syncAccumS >= 0.082)) {
      this.syncAccumS = 0;
      if (this.snowField.dirty) {
        this.snowTexture.needsUpdate = true;
        this.snowField.dirty = false;
      }
      if (this.snowField.ttcDirty) {
        this.ttcTexture.needsUpdate = true;
        this.snowField.ttcDirty = false;
      }
    }
    if (this.conditions && this.conditions.weatherDirty) {
      this.weatherTexture.needsUpdate = true;
      this.conditions.weatherDirty = false;
    }
  }

  public worldBounds(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    return { ...this.activeSnowBounds };
  }

  public setMapReference(context?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>): void {
    const active = context?.visible && context.material.map && context.geometry.boundingBox;
    this.mapReference.active.value = active ? 1 : 0;
    this.mapReference.texture.value = active ? context.material.map : null;
    if (active) {
      const { min, max } = active;
      this.mapReference.toMap.value.copy(context.matrix).invert();
      this.mapReference.extent.value.set(min.x, min.z, max.x-min.x, max.z-min.z);
    }
  }

  public setTerrainProvider(terrain: TerrainSurfaceProvider): void {
    const geo = this.mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const pisteAttr = geo.attributes.aPisteMask as THREE.BufferAttribute;
    const uvAttr = geo.attributes.aSnowUv as THREE.BufferAttribute;

    const wb = terrain.worldBounds;
    const wSpanX = Math.max(1e-3, wb.maxX - wb.minX);
    const wSpanZ = Math.max(1e-3, wb.maxZ - wb.minZ);
    const sb = terrain.snowBounds;
    this.activeSnowBounds = { ...sb };
    const snowSpanX = Math.max(1e-3, sb.maxX - sb.minX);
    const snowSpanZ = Math.max(1e-3, sb.maxZ - sb.minZ);
    this.uniforms.uSnowSpanXZ.value.set(snowSpanX, snowSpanZ);

    const nScratch = { x: 0, y: 1, z: 0 };
    const tScratch = {
      outsidePisteDist: 0,
      pisteMask: 1,
      nearestCenterX: 0,
      corridorHalfWidth: 24,
      islandMask: 0,
      nearestTrailIdx: 0,
    };
    const spec = (terrain as Partial<ResortSectorTerrain>).spec;
    const mapped = !!spec?.networkElevation;
    const strideX = this.gridSegX + 1;
    if (mapped) rasterizeMappedPistes(spec, strideX, this.gridSegZ + 1, pisteAttr.array as Float32Array);
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      const ix = i % strideX;
      const iz = (i / strideX) | 0;
      const x = wb.minX + (ix / this.gridSegX) * wSpanX;
      const z = wb.minZ + (iz / this.gridSegZ) * wSpanZ;
      pos.setXYZ(i, x, terrain.getElevation(x, z), z);

      if (terrain.getNormalInto) {
        terrain.getNormalInto(x, z, nScratch);
        norm.setXYZ(i, nScratch.x, nScratch.y, nScratch.z);
      } else {
        const n = terrain.getNormal(x, z);
        norm.setXYZ(i, n.x, n.y, n.z);
      }

      if (!mapped) {
        if (terrain.getTrailInfoInto) {
          terrain.getTrailInfoInto(x, z, tScratch);
          pisteAttr.setX(i, tScratch.pisteMask);
        } else {
          pisteAttr.setX(i, terrain.getTrailInfo(x, z).pisteMask);
        }
      }
      uvAttr.setXY(i, (x - sb.minX) / snowSpanX, (z - sb.minZ) / snowSpanZ);
    }

    pos.needsUpdate = true;
    norm.needsUpdate = true;
    pisteAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    this.updateSeamSkirt(pos, strideX);

    this.uniforms.uLocalBaseY.value = terrain.localBaseY;
    this.uniforms.uLocalSummitY.value = terrain.localSummitY;
    this.rebuildFlowMap(terrain);
  }

  /** Seals perimeter elevation deltas against surrounding mapped terrain so no sky cracks show at sector edges. */
  private updateSeamSkirt(pos: THREE.BufferAttribute, strideX: number): void {
    const sPos = this.seamSkirt.geometry.getAttribute('position') as THREE.BufferAttribute;
    const sNorm = this.seamSkirt.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const pArr = sPos.array as Float32Array;
    const nArr = sNorm.array as Float32Array;
    const drop = 45.0;
    let cursor = 0;

    const pushSeg = (idxA: number, idxB: number, outX: number, outZ: number) => {
      const ax = pos.getX(idxA), ay = pos.getY(idxA), az = pos.getZ(idxA);
      const bx = pos.getX(idxB), by = pos.getY(idxB), bz = pos.getZ(idxB);
      // Upward-tilted snow normals keep any visible lip seamlessly shaded like surrounding mountain snow
      const nx = outX * 0.45, ny = 0.89, nz = outZ * 0.45;
      const verts: [number, number, number][] = [
        [ax, ay, az], [ax, ay - drop, az], [bx, by, bz],
        [bx, by, bz], [ax, ay - drop, az], [bx, by - drop, bz],
      ];
      for (let v = 0; v < 6; v++) {
        pArr[cursor] = verts[v][0];
        pArr[cursor + 1] = verts[v][1];
        pArr[cursor + 2] = verts[v][2];
        nArr[cursor] = nx;
        nArr[cursor + 1] = ny;
        nArr[cursor + 2] = nz;
        cursor += 3;
      }
    };

    const segX = this.gridSegX;
    const segZ = this.gridSegZ;
    // South edge (+Z)
    for (let ix = 0; ix < segX; ix++) pushSeg(segZ * strideX + ix, segZ * strideX + ix + 1, 0, 1);
    // East edge (+X)
    for (let iz = segZ; iz > 0; iz--) pushSeg(iz * strideX + segX, (iz - 1) * strideX + segX, 1, 0);
    // North edge (-Z)
    for (let ix = segX; ix > 0; ix--) pushSeg(ix, ix - 1, 0, -1);
    // West edge (-X)
    for (let iz = 0; iz < segZ; iz++) pushSeg(iz * strideX, (iz + 1) * strideX, -1, 0);

    sPos.needsUpdate = true;
    sNorm.needsUpdate = true;
    this.seamSkirt.geometry.computeBoundingBox();
    this.seamSkirt.geometry.computeBoundingSphere();
  }

  /** Precomputes a 64x64 trail-tangent & terrain-concavity RGBA lookup for directional corduroy and couloir snow. */
  private rebuildFlowMap(terrain: TerrainSurfaceProvider): void {
    const n = this.flowGridSize;
    const wb = terrain.worldBounds;
    const spanX = Math.max(1e-3, wb.maxX - wb.minX);
    const spanZ = Math.max(1e-3, wb.maxZ - wb.minZ);
    this.uniforms.uWorldBounds.value.set(wb.minX, wb.minZ, spanX, spanZ);

    const compiled = (terrain as { compiledTrails?: ReadonlyArray<{ spec: { halfWidth: number; points: ReadonlyArray<{ x: number; z: number }> } }> }).compiledTrails;

    const total = n * n;
    const elevGrid = new Float32Array(total);
    const nyGrid = new Float32Array(total);
    const rawTanX = new Float32Array(total);
    const rawTanZ = new Float32Array(total);
    const smoothTanX = new Float32Array(total);
    const smoothTanZ = new Float32Array(total);
    const nScratch = { x: 0, y: 1, z: 0 };

    for (let iz = 0; iz < n; iz++) {
      const z = wb.minZ + ((iz + 0.5) / n) * spanZ;
      for (let ix = 0; ix < n; ix++) {
        const x = wb.minX + ((ix + 0.5) / n) * spanX;
        const idx = iz * n + ix;
        elevGrid[idx] = terrain.getElevation(x, z);

        if (terrain.getNormalInto) {
          terrain.getNormalInto(x, z, nScratch);
        } else {
          const nn = terrain.getNormal(x, z);
          nScratch.x = nn.x;
          nScratch.y = nn.y;
          nScratch.z = nn.z;
        }
        nyGrid[idx] = nScratch.y;

        const fallMag = Math.hypot(nScratch.x, nScratch.z);
        const fx = fallMag > 0.02 ? nScratch.x / fallMag : 0;
        const fz = fallMag > 0.02 ? nScratch.z / fallMag : 1;

        let sumX = fx * 0.22;
        let sumZ = fz * 0.22;

        if (compiled && compiled.length > 0) {
          for (let t = 0; t < compiled.length; t++) {
            const tr = compiled[t].spec;
            const pts = tr.points;
            const denom = Math.max(140, tr.halfWidth * tr.halfWidth * 1.6);
            for (let k = 0; k < pts.length - 1; k++) {
              const ax = pts[k].x;
              const az = pts[k].z;
              const dx = pts[k + 1].x - ax;
              const dz = pts[k + 1].z - az;
              const segLen = Math.hypot(dx, dz);
              if (segLen < 0.5) continue;
              const frac = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (segLen * segLen)));
              const px = ax + dx * frac;
              const pz = az + dz * frac;
              const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
              if (d2 > denom * 6.0) continue;
              const w = Math.exp(-d2 / denom);
              sumX += (dx / segLen) * w;
              sumZ += (dz / segLen) * w;
            }
          }
        } else {
          const tA = getTrailInfo(x, z - 2.0);
          const tB = getTrailInfo(x, z + 2.0);
          const dcx = (tB.nearestCenterX - tA.nearestCenterX) * 0.25;
          const dLen = Math.hypot(dcx, 1.0);
          const pisteBias = Math.exp(-Math.max(0, tA.outsidePisteDist) * 0.06);
          sumX += (dcx / dLen) * pisteBias;
          sumZ += (1.0 / dLen) * pisteBias;
        }

        const tLen = Math.hypot(sumX, sumZ) || 1;
        rawTanX[idx] = sumX / tLen;
        rawTanZ[idx] = sumZ / tLen;
      }
    }

    // One-pass 3x3 smoothing + concavity/exposure packing
    const cellStep = 0.5 * (spanX / (n - 1) + spanZ / (n - 1));
    for (let iz = 0; iz < n; iz++) {
      const iz0 = iz > 0 ? iz - 1 : 0;
      const iz1 = iz + 1 < n ? iz + 1 : n - 1;
      for (let ix = 0; ix < n; ix++) {
        const ix0 = ix > 0 ? ix - 1 : 0;
        const ix1 = ix + 1 < n ? ix + 1 : n - 1;
        const idx = iz * n + ix;

        let sx = 0;
        let sz = 0;
        for (let kz = iz0; kz <= iz1; kz++) {
          for (let kx = ix0; kx <= ix1; kx++) {
            const w = kz === iz && kx === ix ? 2 : 1;
            const kIdx = kz * n + kx;
            sx += rawTanX[kIdx] * w;
            sz += rawTanZ[kIdx] * w;
          }
        }
        const sLen = Math.hypot(sx, sz) || 1;
        smoothTanX[idx] = sx / sLen;
        smoothTanZ[idx] = sz / sLen;

        const hAvg =
          0.25 *
          (elevGrid[iz * n + ix0] +
            elevGrid[iz * n + ix1] +
            elevGrid[iz0 * n + ix] +
            elevGrid[iz1 * n + ix]);
        const lap = (hAvg - elevGrid[idx]) / Math.max(1.0, cellStep);
        // < 0.5 = concave gully/couloir, > 0.5 = convex ridge/crest
        const curvNorm = Math.max(0, Math.min(1, 0.5 - Math.max(-0.5, Math.min(0.5, lap * 1.4))));
        const expNorm = Math.max(0, Math.min(1, (1 - nyGrid[idx]) * 2.1 * (lap < 0 ? 1.25 : 0.72)));

        const o = idx * 4;
        this.flowData[o] = Math.round(Math.max(0, Math.min(1, 0.5 + 0.5 * smoothTanX[idx])) * 255);
        this.flowData[o + 1] = Math.round(Math.max(0, Math.min(1, 0.5 + 0.5 * smoothTanZ[idx])) * 255);
        this.flowData[o + 2] = Math.round(curvNorm * 255);
        this.flowData[o + 3] = Math.round(expNorm * 255);
      }
    }

    this.flowTexture.needsUpdate = true;
  }
}

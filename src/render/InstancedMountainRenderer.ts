import * as THREE from 'three';
import { CORRAL_FRONT_DISTANCE, SECONDARY_TERMINAL_SCALE } from '../sim/SlopeContacts.ts';
import {
  LIFT_BASE_X,
  LIFT_BASE_Z,
  LIFT_SUMMIT_X,
  LIFT_SUMMIT_Z,
  getBaseElevation,
  getEastTrailCenterX,
  getLiftCordHeightAtT,
  getLiftPylons,
  getSlopeAngleDeg,
  getTrailInfo,
  getWestTrailCenterX,
} from '../sim/BowlTerrain.ts';
import { LIFT_CHAIR_COUNT } from '../sim/ChairliftSystem.ts';
import { getSectorForestLayout, type TreeSpot } from '../sim/AlpineForestLayout.ts';
import { LiftPath } from '../sim/LiftPath.ts';
import type { ResortSectorTerrain } from '../sim/ResortSectorTerrain.ts';
import { MAX_SKIERS, SkierSimulation, type InterpolatedAgentPose } from '../sim/SkierSimulation.ts';
import type { PlacedObstacle, SkierAgent } from '../sim/types.ts';
import { buildProceduralDioramaKit } from './ProceduralDioramaAssets.ts';
import { findSafeChaletPlacement } from './chaletPlacement.ts';
import { computeDownhillDropInProgress } from '../sim/dropInPlacement.ts';

interface InstancedPartGroup {
  meshes: THREE.InstancedMesh[];
}

const MAX_OVERVIEW_RIDERS = 28;

function createOverviewRiderMarkers(): THREE.Points {
  // Refined alpine-ivory pin with crisp Mountain Atlas cobalt-slate rim readable across all six snow surface colors.
  const size = 32;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const center = radius < 0.58;
      const index = (y * size + x) * 4;
      pixels[index] = center ? 255 : 24;
      pixels[index + 1] = center ? 253 : 30;
      pixels[index + 2] = center ? 244 : 52;
      const edgeAlpha = Math.max(0, Math.min(1, (1 - radius) * 5.5));
      pixels[index + 3] = Math.round(255 * edgeAlpha * (center ? 0.96 : 0.88));
    }
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearFilter;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(MAX_OVERVIEW_RIDERS * 3, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setDrawRange(0, 0);
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({
    map, size: 7.5, sizeAttenuation: false, transparent: true, depthWrite: false, toneMapped: false, fog: false,
  }));
  points.name = 'Overview rider positions';
  points.frustumCulled = false;
  return points;
}

const MAX_SPRAY_PARTICLES = 1400;
const MAX_TRACK_SEGMENTS = 16384;
const TRACK_LIFETIME_SEC = 42.0;
const MAX_OBSTACLES = 64;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}

function buildInstancedGroup(
  parent: THREE.Object3D,
  sourceMeshes: THREE.Mesh[],
  maxCount: number,
  castShadow: boolean,
  receiveShadow: boolean,
  initInstanceColor = false,
): InstancedPartGroup {
  const meshes: THREE.InstancedMesh[] = [];
  const defaultColor = new THREE.Color(0xffffff);
  for (const src of sourceMeshes) {
    const mat = Array.isArray(src.material) ? src.material[0].clone() : src.material.clone();
    const im = new THREE.InstancedMesh(src.geometry, mat, maxCount);
    im.userData.disposeMat = true;
    im.count = 0;
    im.castShadow = castShadow;
    im.receiveShadow = receiveShadow;
    im.frustumCulled = false;
    if (initInstanceColor) {
      for (let i = 0; i < maxCount; i++) {
        im.setColorAt(i, defaultColor);
      }
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    parent.add(im);
    meshes.push(im);
  }
  return { meshes };
}

// A measured lift can have many more carriers than the generic diorama.
function ensureCarrierCapacity(group: InstancedPartGroup, count: number): void {
  if (!group.meshes.length || count <= group.meshes[0].instanceMatrix.count) return;
  group.meshes = group.meshes.map(old => {
    const mesh = new THREE.InstancedMesh(old.geometry, old.material, count);
    mesh.castShadow = old.castShadow;
    mesh.receiveShadow = old.receiveShadow;
    mesh.frustumCulled = false;
    mesh.userData = old.userData;
    old.parent?.add(mesh);
    old.removeFromParent();
    old.dispose();
    return mesh;
  });
}

function setGroupMatrix(group: InstancedPartGroup, index: number, mat: THREE.Matrix4): void {
  for (let i = 0; i < group.meshes.length; i++) {
    group.meshes[i].setMatrixAt(index, mat);
  }
}

function setGroupColor(group: InstancedPartGroup, index: number, color: THREE.Color): void {
  for (let i = 0; i < group.meshes.length; i++) {
    group.meshes[i].setColorAt(index, color);
  }
}

function commitGroup(group: InstancedPartGroup, count: number, updateColor = false): void {
  for (let i = 0; i < group.meshes.length; i++) {
    const im = group.meshes[i];
    im.count = count;
    im.instanceMatrix.needsUpdate = true;
    if (updateColor && im.instanceColor) {
      im.instanceColor.needsUpdate = true;
    }
  }
}

export class InstancedMountainRenderer {
  private skierTorso!: InstancedPartGroup;
  private skierPantsBoots!: InstancedPartGroup;
  private skierHelmetGoggles!: InstancedPartGroup;
  private skierPoles!: InstancedPartGroup;
  private skiBlade!: InstancedPartGroup;
  private patrolCross!: InstancedPartGroup;
  private boarderTorso!: InstancedPartGroup;
  private boarderLegsBoots!: InstancedPartGroup;
  private snowboardDeck!: InstancedPartGroup;

  private readonly vTmpA = new THREE.Vector3();
  private readonly vTmpB = new THREE.Vector3();
  private readonly vTmpC = new THREE.Vector3();
  private readonly vTmpD = new THREE.Vector3();

  private chairGroup!: InstancedPartGroup;
  private gondolaGroup!: InstancedPartGroup;
  private gondolaWindowMat: THREE.MeshLambertMaterial | null = null;
  private isGondolaSector = false;
  private safetyNetGroup!: InstancedPartGroup;
  private slowSignGroup!: InstancedPartGroup;
  private snowcatObject!: THREE.Object3D;
  private snowcatHeadlights: THREE.SpotLight[] = [];
  private snowcatBeaconMat: THREE.MeshLambertMaterial | null = null;
  private snowcatBeaconLight: THREE.PointLight | null = null;
  private rfidArmGroup: InstancedPartGroup | null = null;
  private rfidGateBases: Array<{ x: number; y: number; z: number; angle: number }> = [];
  private liftBullwheels: Array<{ mesh: THREE.Object3D; liftIdx: number }> = [];
  private lastRfidGateOpenRad = 0;
  private chaletWindowMats: THREE.MeshLambertMaterial[] = [];
  private dioramaKit!: ReturnType<typeof buildProceduralDioramaKit>;
  private readonly sectorPropsGroup = new THREE.Group();
  private readonly trailHighlightGroup = new THREE.Group();
  private readonly trailHoverGroup = new THREE.Group();
  private hoveredTrailKey = '';

  private gazeConesMesh!: THREE.InstancedMesh;
  private readonly skierShadowMesh: THREE.InstancedMesh;
  private readonly selectionRing: THREE.Mesh;
  private gazeConesVisible = false;
  private hadGazeCones = false;

  // Backlit Powder Spray Particles
  private readonly sprayPoints: THREE.Points;
  private readonly sprayPos = new Float32Array(MAX_SPRAY_PARTICLES * 3);
  private readonly sprayVel = new Float32Array(MAX_SPRAY_PARTICLES * 3);
  private readonly sprayLife = new Float32Array(MAX_SPRAY_PARTICLES);
  private readonly sprayMaxLife = new Float32Array(MAX_SPRAY_PARTICLES);
  private readonly sprayAlpha = new Float32Array(MAX_SPRAY_PARTICLES);
  private readonly spraySize = new Float32Array(MAX_SPRAY_PARTICLES);
  private readonly spraySeed = new Float32Array(MAX_SPRAY_PARTICLES);
  private readonly sprayCol = new Float32Array(MAX_SPRAY_PARTICLES * 3);
  private sprayCursor = 0;
  private hasActiveSpray = false;

  // Real-Time 3D Carved Ski / Snowboard Track Ribbon Ring Buffer
  private readonly snowTrackMesh: THREE.Mesh;
  private readonly snowTrackUniforms = {
    uSimTime: { value: 0 },
    uNightFactor: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52) },
    uCloudCover: { value: 0.2 },
  };
  private readonly trackPos = new Float32Array(MAX_TRACK_SEGMENTS * 4 * 3);
  private readonly trackUv = new Float32Array(MAX_TRACK_SEGMENTS * 4 * 2);
  private readonly trackMeta = new Float32Array(MAX_TRACK_SEGMENTS * 4 * 4);
  private readonly trackStyle = new Float32Array(MAX_TRACK_SEGMENTS * 4 * 4);
  private readonly trackCross = new Float32Array(MAX_TRACK_SEGMENTS * 4 * 2);
  private readonly lastTrackX = new Float32Array(MAX_SKIERS);
  private readonly lastTrackY = new Float32Array(MAX_SKIERS);
  private readonly lastTrackZ = new Float32Array(MAX_SKIERS);
  private readonly lastTrackLX = new Float32Array(MAX_SKIERS);
  private readonly lastTrackLY = new Float32Array(MAX_SKIERS);
  private readonly lastTrackLZ = new Float32Array(MAX_SKIERS);
  private readonly lastTrackHalfW = new Float32Array(MAX_SKIERS);
  private readonly lastTrackAgentRun = new Int32Array(MAX_SKIERS).fill(-1);
  private readonly hasTrackAnchor = new Uint8Array(MAX_SKIERS);
  private trackWriteCursor = 0;
  private prevSlopesGroomed = false;

  // Reusable scratch math objects (Zero GC inside render loop)
  private readonly mTmp = new THREE.Matrix4();
  private readonly mSkiL = new THREE.Matrix4();
  private readonly mSkiR = new THREE.Matrix4();
  private readonly vFwd = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3();
  private readonly vLeft = new THREE.Vector3();
  private readonly vBankUp = new THREE.Vector3();
  private readonly vBankLeft = new THREE.Vector3();
  private readonly vTorsoUp = new THREE.Vector3();
  private readonly vTorsoLeft = new THREE.Vector3();
  private readonly vTorsoFwd = new THREE.Vector3();
  private readonly vPoleUp = new THREE.Vector3();
  private readonly vPoleLeft = new THREE.Vector3();
  private readonly vPoleFwd = new THREE.Vector3();
  private readonly seatTransform = new THREE.Matrix4();
  private readonly vScale = new THREE.Vector3();
  private readonly vNorm = new THREE.Vector3();
  private readonly vGroundFwd = new THREE.Vector3();
  private readonly lastTestTorsoMat = new THREE.Matrix4();
  private readonly lastTestPantsMat = new THREE.Matrix4();
  private readonly lastTestPolesMat = new THREE.Matrix4();
  private readonly lastTestBoardTorsoMat = new THREE.Matrix4();
  private readonly lastTestBoardLegsMat = new THREE.Matrix4();
  private readonly lastTestBoardDeckMat = new THREE.Matrix4();
  private readonly nScratch = { x: 0, y: 1, z: 0 };
  private readonly poseScratch: InterpolatedAgentPose = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    carveLean: 0,
    headYaw: 0,
    boardSlideAngle: 0,
  };
  private readonly cTmp = new THREE.Color();
  private readonly qTmp = new THREE.Quaternion();
  private readonly pickRaycaster = new THREE.Raycaster();
  private readonly pickNdc = new THREE.Vector2();
  private readonly pickSphere = new THREE.Vector3();

  private readonly overviewRiders = createOverviewRiderMarkers();
  private readonly distantRiders = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position',
      new THREE.Float32BufferAttribute(MAX_SKIERS * 3, 3).setUsage(THREE.DynamicDrawUsage)),
    new THREE.PointsMaterial({ size: 2.5, sizeAttenuation: false, color: 0x213c49 }),
  );
  private loaded = false;

  constructor(private readonly scene: THREE.Scene) {
    this.distantRiders.geometry.setDrawRange(0, 0);
    this.distantRiders.frustumCulled = false;
    this.distantRiders.name = 'Distant riders';
    scene.add(this.overviewRiders, this.distantRiders);
    // 1. Initialize Fine Volumetric Backlit Powder Spray Particle System
    for (let i = 0; i < MAX_SPRAY_PARTICLES; i++) {
      this.spraySeed[i] = (i * 0.61803398875) % 1.0;
    }
    const sprayGeo = new THREE.BufferGeometry();
    sprayGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3));
    sprayGeo.setAttribute('color', new THREE.BufferAttribute(this.sprayCol, 3));
    sprayGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.sprayAlpha, 1));
    sprayGeo.setAttribute('aSize', new THREE.BufferAttribute(this.spraySize, 1));
    sprayGeo.setAttribute('aSeed', new THREE.BufferAttribute(this.spraySeed, 1));
    const sprayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        attribute float aSeed;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vSeed;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vSeed = aSeed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float worldSize = max(0.72, aSize);
          gl_PointSize = clamp((worldSize * 560.0) / max(1.0, -mv.z), 3.0, 96.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vSeed;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float r = length(uv);
          if (r > 0.5 || vAlpha <= 0.002) discard;
          // Rotate each powder puff uniquely so overlapping spray plumes form organic billowing clouds (never polka dots)
          float theta = vSeed * 6.2831853;
          float ct = cos(theta);
          float st = sin(theta);
          vec2 p = mat2(ct, -st, st, ct) * uv;
          float p0 = exp(-dot(p, p) * 10.5);
          vec2 d1 = p - vec2(0.15, 0.07);
          vec2 d2 = p - vec2(-0.14, 0.09);
          vec2 d3 = p - vec2(0.02, -0.14);
          float wisps = 0.62 * exp(-dot(d1, d1) * 18.0)
                      + 0.58 * exp(-dot(d2, d2) * 19.0)
                      + 0.55 * exp(-dot(d3, d3) * 17.5);
          float edgeFade = smoothstep(0.50, 0.14, r);
          float cloud = clamp((p0 * 0.68 + wisps * 0.65) * edgeFade, 0.0, 1.0);
          if (cloud <= 0.01) discard;
          // Subtle 3D volumetric shading: sunlit upper plume crest vs cool alpine shadow underside
          float sunSide = clamp(0.55 - uv.y * 0.85, 0.0, 1.0);
          vec3 shadowTint = vColor * vec3(0.88, 0.92, 0.98);
          vec3 litCol = mix(shadowTint, vec3(1.0, 0.995, 0.985), sunSide * 0.62 + cloud * 0.22);
          gl_FragColor = vec4(litCol, clamp(cloud * vAlpha, 0.0, 0.52));
        }
      `,
    });
    this.sprayPoints = new THREE.Points(sprayGeo, sprayMat);
    this.sprayPoints.frustumCulled = false;
    scene.add(this.sprayPoints);

    // 1b. Real-Time 3D Carved Ski & Snowboard Track Ribbon Ring Buffer
    const trackGeo = new THREE.BufferGeometry();
    const trackIndices = new Uint32Array(MAX_TRACK_SEGMENTS * 6);
    for (let s = 0; s < MAX_TRACK_SEGMENTS; s++) {
      const b = s * 4;
      const o = s * 6;
      trackIndices[o] = b;
      trackIndices[o + 1] = b + 1;
      trackIndices[o + 2] = b + 2;
      trackIndices[o + 3] = b + 1;
      trackIndices[o + 4] = b + 3;
      trackIndices[o + 5] = b + 2;
    }
    this.trackMeta.fill(-999);
    trackGeo.setAttribute('position', new THREE.BufferAttribute(this.trackPos, 3));
    trackGeo.setAttribute('uv', new THREE.BufferAttribute(this.trackUv, 2));
    trackGeo.setAttribute('aMeta', new THREE.BufferAttribute(this.trackMeta, 4));
    trackGeo.setAttribute('aStyle', new THREE.BufferAttribute(this.trackStyle, 4));
    trackGeo.setAttribute('aCrossXZ', new THREE.BufferAttribute(this.trackCross, 2));
    trackGeo.setIndex(new THREE.BufferAttribute(trackIndices, 1));
    const trackMat = new THREE.ShaderMaterial({
      uniforms: this.snowTrackUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      vertexShader: /* glsl */ `
        attribute vec4 aMeta;
        attribute vec4 aStyle;
        attribute vec2 aCrossXZ;
        varying vec2 vTrackUv;
        varying vec4 vMeta;
        varying vec4 vStyle;
        varying vec2 vCrossXZ;
        void main() {
          vTrackUv = uv;
          vMeta = aMeta;
          vStyle = aStyle;
          vCrossXZ = aCrossXZ;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uSimTime;
        uniform float uNightFactor;
        uniform vec3 uSunDir;
        uniform float uCloudCover;
        varying vec2 vTrackUv;
        varying vec4 vMeta;
        varying vec4 vStyle;
        varying vec2 vCrossXZ;

        float evalTrackProfile(
          float xLat,
          float isBoard,
          float lean,
          float skid,
          float sinAtt,
          float wedgeOrStance,
          float scaleB,
          float powAmt,
          float iceAmt,
          out float grooveMask,
          out float bermMask,
          out float chatterTex
        ) {
          float absSin = abs(sinAtt);
          float depthScale = (0.72 + 0.52 * powAmt) * (1.0 - iceAmt * 0.42);
          float lipScale = (0.58 + 0.65 * powAmt) * (1.0 - iceAmt * 0.55);
          grooveMask = 0.0;
          bermMask = 0.0;
          chatterTex = 1.0;

          if (isBoard < 0.5) {
            float sWedge = sin(max(0.0, wedgeOrStance));
            float stance = (0.14 + 0.36 * sWedge) * scaleB;
            float wL = clamp(0.56 - lean * 0.52, 0.22, 0.96);
            float wR = clamp(0.56 + lean * 0.52, 0.22, 0.96);
            float railW = (0.028 + 0.22 * sWedge + 0.20 * absSin + 0.035 * clamp(skid - 0.24, 0.0, 1.0)) * scaleB;
            float dL = abs(xLat - stance);
            float dR = abs(xLat + stance);
            float gL = (1.0 - smoothstep(railW * 0.35, railW, dL)) * wL;
            float gR = (1.0 - smoothstep(railW * 0.35, railW, dR)) * wR;
            float smearBlend = smoothstep(0.24, 0.62, max(absSin, sWedge * 0.95));
            float smearHalf = (0.68 * max(absSin, sWedge * 0.65) + 0.14) * scaleB;
            float smearCore = (1.0 - smoothstep(smearHalf * 0.58, smearHalf, abs(xLat))) * smearBlend * clamp(0.45 + skid * 0.55, 0.0, 1.0);
            chatterTex = mix(1.0, 0.85 + 0.15 * sin(xLat * 34.0 / max(0.5, scaleB)), smearBlend);
            grooveMask = clamp(max(max(gL, gR), smearCore * 0.92), 0.0, 1.0);

            float lipL = (1.0 - smoothstep(0.0, railW * 0.85 + 0.025 * scaleB, abs(dL - railW * 1.15))) * 0.42 * wL;
            float lipR = (1.0 - smoothstep(0.0, railW * 0.85 + 0.025 * scaleB, abs(dR - railW * 1.15))) * 0.42 * wR;
            float outSign = absSin > 0.25 ? (sinAtt >= 0.0 ? -1.0 : 1.0) : (lean >= 0.0 ? -1.0 : 1.0);
            float smearBerm = (1.0 - smoothstep(0.0, 0.11 * scaleB, abs(xLat - outSign * smearHalf * 0.94))) * smearBlend * (0.65 + 0.55 * skid);
            bermMask = clamp(max(max(lipL, lipR), smearBerm), 0.0, 1.25);
          } else {
            float absCos = sqrt(max(0.0, 1.0 - sinAtt * sinAtt));
            float swathW = (0.72 * absSin + 0.135 * absCos) * scaleB;
            float carveMix = smoothstep(0.10, 0.26, max(absSin, (skid - 0.18) * 0.85));
            float edgeX = clamp(lean * 1.8, -1.0, 1.0) * 0.125 * scaleB;
            float razorW = 0.032 * scaleB;
            float edgeGroove = 1.0 - smoothstep(razorW * 0.30, razorW, abs(xLat - edgeX));
            float edgeLip = (1.0 - smoothstep(0.0, 0.042 * scaleB, abs(abs(xLat - edgeX) - razorW * 1.18))) * 0.55;
            float smearGroove = (1.0 - smoothstep(swathW * 0.24, swathW, abs(xLat))) * 0.72;
            float chatterMod = 0.80 + 0.20 * sin(xLat * 24.0 / max(0.5, scaleB));
            chatterTex = mix(1.0, chatterMod, carveMix);
            grooveMask = clamp(mix(edgeGroove, smearGroove * clamp(0.58 + skid * 0.40, 0.0, 0.92), carveMix), 0.0, 1.0);

            float downSign = absSin > 0.18 ? (sinAtt >= 0.0 ? -1.0 : 1.0) : (lean >= 0.0 ? -1.0 : 1.0);
            float bermW = 0.16 * scaleB;
            float slideBerm = (1.0 - smoothstep(0.0, bermW, abs(xLat - downSign * swathW * 0.88))) * (0.42 + 0.36 * min(1.2, skid)) * carveMix;
            bermMask = clamp(max(edgeLip * (1.0 - carveMix * 0.65), slideBerm), 0.0, 1.05);
          }
          return -grooveMask * depthScale + bermMask * lipScale;
        }

        void main() {
          float age = (uSimTime - vMeta.x) / ${TRACK_LIFETIME_SEC.toFixed(1)};
          if (vMeta.x < -100.0 || age < 0.0 || age >= 1.0) discard;
          float fade = pow(1.0 - age, 1.65);
          float xLat = vTrackUv.x;
          float isBoard = vMeta.y;
          float lean = vMeta.z;
          float skid = vMeta.w;
          float sinAtt = vStyle.x;
          float wedgeOrStance = vStyle.y;
          float powAmt = vStyle.z;
          float scaleB = vStyle.w >= 1.5 ? 0.78 : 1.0;
          float iceAmt = vStyle.w >= 1.5 ? vStyle.w - 2.0 : vStyle.w;

          float grooveMask = 0.0;
          float bermMask = 0.0;
          float chatterTex = 1.0;
          evalTrackProfile(xLat, isBoard, lean, skid, sinAtt, wedgeOrStance, scaleB, powAmt, iceAmt, grooveMask, bermMask, chatterTex);

          float dummyG = 0.0;
          float dummyB = 0.0;
          float dummyT = 1.0;
          float hP = evalTrackProfile(xLat + 0.016, isBoard, lean, skid, sinAtt, wedgeOrStance, scaleB, powAmt, iceAmt, dummyG, dummyB, dummyT);
          float hM = evalTrackProfile(xLat - 0.016, isBoard, lean, skid, sinAtt, wedgeOrStance, scaleB, powAmt, iceAmt, dummyG, dummyB, dummyT);
          float dHdx = (hP - hM) / 0.032;

          vec2 cDir = normalize(length(vCrossXZ) > 0.01 ? vCrossXZ : vec2(1.0, 0.0));
          vec3 microN = normalize(vec3(-cDir.x * dHdx * 0.42, 1.0, -cDir.y * dHdx * 0.42));
          vec3 sunD = normalize(uSunDir);
          float sunVis = (1.0 - smoothstep(0.35, 0.94, uCloudCover) * 0.72) * (1.0 - uNightFactor * 0.88);
          float sunDelta = clamp((dot(microN, sunD) - dot(vec3(0.0, 1.0, 0.0), sunD)) * 2.4 * sunVis, -0.55, 0.65);

          vec3 baseGrooveCol = mix(vec3(0.55, 0.70, 0.87), vec3(0.18, 0.29, 0.46), uNightFactor);
          vec3 iceScuffCol = mix(vec3(0.70, 0.83, 0.94), vec3(0.26, 0.38, 0.56), uNightFactor);
          vec3 grooveCol = mix(baseGrooveCol, iceScuffCol, clamp(iceAmt * 0.65, 0.0, 0.7)) * chatterTex;
          vec3 lipCol = mix(vec3(0.995, 0.996, 1.0), vec3(0.62, 0.73, 0.88), uNightFactor);

          vec3 shadedGroove = grooveCol * (1.0 + sunDelta * 0.42);
          vec3 shadedLip = lipCol * (0.94 + max(0.0, sunDelta) * 0.22);
          float colMix = bermMask / max(0.001, grooveMask + bermMask);
          vec3 col = mix(shadedGroove, shadedLip, clamp(colMix, 0.0, 1.0));
          float railGlint = pow(max(0.0, dot(microN, normalize(sunD + vec3(0.0, 0.85, 0.0)))), 18.0) * 0.12 * sunVis * (0.4 + 0.6 * iceAmt);
          col = min(col + vec3(railGlint), vec3(1.0));

          float grooveOp = mix(0.58, 0.38, iceAmt) * (0.78 + 0.34 * powAmt);
          float rawAlpha = max(grooveMask * grooveOp, bermMask * 0.34) * (0.72 + 0.28 * min(1.2, skid + abs(lean) * 0.5));
          float alpha = clamp(rawAlpha * fade, 0.0, 0.74);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.snowTrackMesh = new THREE.Mesh(trackGeo, trackMat);
    this.snowTrackMesh.frustumCulled = false;
    scene.add(this.snowTrackMesh);

    // 2. Initialize 110-deg 3D Gaze Cone Sector Overlay
    const cleanSector = new THREE.RingGeometry(0.5, 15.0, 16, 1, Math.PI * 0.5 - (55 * Math.PI) / 180, (110 * Math.PI) / 180);
    cleanSector.rotateX(Math.PI / 2);

    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.gazeConesMesh = new THREE.InstancedMesh(cleanSector, coneMat, MAX_SKIERS);
    this.gazeConesMesh.count = 0;
    this.gazeConesMesh.visible = false;
    this.gazeConesMesh.frustumCulled = false;
    const white = new THREE.Color(0x38bdf8);
    for (let i = 0; i < MAX_SKIERS; i++) this.gazeConesMesh.setColorAt(i, white);
    if (this.gazeConesMesh.instanceColor) this.gazeConesMesh.instanceColor.needsUpdate = true;
    scene.add(this.gazeConesMesh);

    // 3. Soft Grounded Skier Contact Shadow Decals (pure DataTexture for headless Node + WebGL compatibility)
    const shRes = 64;
    const shData = new Uint8Array(shRes * shRes * 4);
    for (let iz = 0; iz < shRes; iz++) {
      const dz = (iz + 0.5) / (shRes * 0.5) - 1;
      for (let ix = 0; ix < shRes; ix++) {
        const dx = (ix + 0.5) / (shRes * 0.5) - 1;
        const r = Math.hypot(dx, dz);
        const alpha = r >= 1 ? 0 : Math.pow(1 - r, 2.2) * 0.44;
        const o = (iz * shRes + ix) * 4;
        shData[o] = 20;
        shData[o + 1] = 34;
        shData[o + 2] = 58;
        shData[o + 3] = Math.round(alpha * 255);
      }
    }
    const shTex = new THREE.DataTexture(shData, shRes, shRes, THREE.RGBAFormat);
    shTex.minFilter = THREE.LinearFilter;
    shTex.magFilter = THREE.LinearFilter;
    shTex.needsUpdate = true;

    const shGeo = new THREE.PlaneGeometry(0.84, 1.92);
    shGeo.rotateX(-Math.PI / 2);
    const shMat = new THREE.MeshBasicMaterial({
      map: shTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.skierShadowMesh = new THREE.InstancedMesh(shGeo, shMat, MAX_SKIERS);
    this.skierShadowMesh.count = 0;
    this.skierShadowMesh.frustumCulled = false;
    scene.add(this.skierShadowMesh);

    // 4. Selected Skier Subtle Glacial Telemetry Ring
    const ringGeo = new THREE.RingGeometry(0.88, 0.96, 40);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.selectionRing = new THREE.Mesh(ringGeo, ringMat);
    this.selectionRing.visible = false;
    scene.add(this.selectionRing);
  }

  public async loadAssets(sector: ResortSectorTerrain | null = null): Promise<void> {
    const kit = buildProceduralDioramaKit();
    this.dioramaKit = kit;
    this.scene.add(this.sectorPropsGroup);
    this.scene.add(this.trailHighlightGroup);
    this.scene.add(this.trailHoverGroup);

    // A. Procedural Expressive Skier & Snowboarder Figure Meshes (contact shadows handled by skierShadowMesh; castShadow toggled only in High mode)
    this.skierTorso = buildInstancedGroup(this.scene, kit.skierTorso, MAX_SKIERS, false, false, true);
    this.skierPantsBoots = buildInstancedGroup(this.scene, kit.skierPantsBoots, MAX_SKIERS, false, false);
    this.skierHelmetGoggles = buildInstancedGroup(this.scene, kit.skierHelmetGoggles, MAX_SKIERS, false, false);
    this.skierPoles = buildInstancedGroup(this.scene, kit.skierPoles, MAX_SKIERS, false, false);
    this.skiBlade = buildInstancedGroup(this.scene, kit.skiBlade, MAX_SKIERS * 2, false, false);
    this.patrolCross = buildInstancedGroup(this.scene, kit.patrolCross, 16, false, false);
    this.boarderTorso = buildInstancedGroup(this.scene, kit.boarderTorso, MAX_SKIERS, false, false, true);
    this.boarderLegsBoots = buildInstancedGroup(this.scene, kit.boarderLegsBoots, MAX_SKIERS, false, false);
    this.snowboardDeck = buildInstancedGroup(this.scene, kit.snowboardDeck, MAX_SKIERS, false, false);

    // B & C. Sector Terrain Props (Primary + Secondary Chairlifts / Gondola Cabins, Lodges, Pines & Birches)
    this.chairGroup = buildInstancedGroup(this.scene, kit.chair6Pack, LIFT_CHAIR_COUNT + 48, true, true);
    this.gondolaGroup = buildInstancedGroup(this.scene, kit.gondolaCabin, LIFT_CHAIR_COUNT, true, true);
    const winMesh = this.gondolaGroup.meshes[1];
    if (winMesh && winMesh.material instanceof THREE.MeshLambertMaterial) {
      this.gondolaWindowMat = winMesh.material;
    }
    this.rebuildSectorProps(sector);

    // D. Placed Obstacle Groups (Safety Nets & SLOW Signs)
    this.safetyNetGroup = buildInstancedGroup(this.scene, kit.safetyNet, MAX_OBSTACLES, true, false);
    this.slowSignGroup = buildInstancedGroup(this.scene, kit.slowSign, MAX_OBSTACLES, true, false);

    // E. Snowcat Groomer Object (initially hidden until dispatched)
    this.snowcatObject = kit.snowcat;
    this.snowcatBeaconMat = kit.snowcatBeaconMat;
    this.snowcatObject.visible = false;
    this.attachSnowcatHeadlights();
    const beaconLight = new THREE.PointLight(0xffa726, 0, 26, 1.8);
    beaconLight.position.set(0, 2.72, 0.95);
    this.snowcatObject.add(beaconLight);
    this.snowcatBeaconLight = beaconLight;
    this.scene.add(this.snowcatObject);

    this.loaded = true;
  }

  public rebuildSectorProps(sector: ResortSectorTerrain | null): void {
    const kit = this.dioramaKit;
    if (!kit) return;

    this.isGondolaSector = sector?.spec.lift.type === 'gondola' || sector?.spec.lift.type === 'cable_car';
    this.chaletWindowMats.length = 0;
    this.liftBullwheels.length = 0;
    this.setHighlightedTrail(null, -1);
    this.setHoveredTrail(null, -1);
    this.clearSnowTracks();
    this.sectorPropsGroup.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      if (obj instanceof THREE.Mesh && obj.userData.disposeGeo && obj.geometry) {
        obj.geometry.dispose();
      }
      if (obj instanceof THREE.Mesh && obj.userData.disposeMat && obj.material && !Array.isArray(obj.material)) {
        obj.material.dispose();
      }
    });
    this.sectorPropsGroup.clear();

    const baseX = sector ? sector.spec.lift.baseX : LIFT_BASE_X;
    const baseZ = sector ? sector.spec.lift.baseZ : LIFT_BASE_Z;
    const summitX = sector ? sector.spec.lift.summitX : LIFT_SUMMIT_X;
    const summitZ = sector ? sector.spec.lift.summitZ : LIFT_SUMMIT_Z;
    const elevFn = sector ? sector.getElevation : getBaseElevation;
    const slopeFn = sector ? sector.getSlopeDeg : getSlopeAngleDeg;
    const trailFn = sector ? sector.getTrailInfo : getTrailInfo;
    const cordFn = sector ? sector.getLiftCordHeightAtT : getLiftCordHeightAtT;
    const pylons = sector ? sector.getLiftPylons() : getLiftPylons();

    const path = sector?.podLifts[0].path ?? new LiftPath({x:baseX,z:baseZ},{x:summitX,z:summitZ});
    const angleAt = (line: LiftPath, t: number) => { const p = line.at(t); return Math.atan2(p.dirX, p.dirZ); };
    const liftAngle = angleAt(path, 0);
    const terminalScale = sector?.spec.mappedTransfer ? sector.spec.worldUnitsPerMeter : 1;

    const registerBullwheel = (term: THREE.Object3D, liftIdx: number): void => {
      const bw = term.getObjectByName('LiftBullwheel');
      if (bw) this.liftBullwheels.push({ mesh: bw, liftIdx });
    };

    const baseTerminal = kit.liftTerminal.clone(true);
    baseTerminal.position.set(baseX, elevFn(baseX, baseZ), baseZ);
    baseTerminal.rotation.y = liftAngle;
    baseTerminal.scale.setScalar(terminalScale);
    registerBullwheel(baseTerminal, 0);
    this.sectorPropsGroup.add(baseTerminal);

    const summitTerminal = kit.liftTerminal.clone(true);
    summitTerminal.position.set(summitX, elevFn(summitX, summitZ), summitZ);
    summitTerminal.rotation.y = angleAt(path, 1) + Math.PI;
    summitTerminal.scale.setScalar(terminalScale);
    registerBullwheel(summitTerminal, 0);
    this.sectorPropsGroup.add(summitTerminal);

    const allPylonPlacements: Array<{ x: number; z: number; angle: number }> = pylons.map((p, i) => ({
      x: p.x,
      z: p.z,
      angle: angleAt(path, (i+1)/(pylons.length+1)),
    }));

    this.buildLiftHaulCables(path, cordFn, sector?.podLifts[0].returnPath);

    if (sector && sector.podLifts.length > 1) {
      for (let pIdx = 1; pIdx < sector.podLifts.length; pIdx++) {
        const pod = sector.podLifts[pIdx];
        const secAngle = angleAt(pod.path, 0);
        const secBaseTerm = kit.liftTerminal.clone(true);
        secBaseTerm.position.set(pod.baseX, elevFn(pod.baseX, pod.baseZ), pod.baseZ);
        secBaseTerm.rotation.y = secAngle;
        secBaseTerm.scale.setScalar(SECONDARY_TERMINAL_SCALE * terminalScale);
        registerBullwheel(secBaseTerm, pIdx);
        this.sectorPropsGroup.add(secBaseTerm);

        const secSumTerm = kit.liftTerminal.clone(true);
        secSumTerm.position.set(pod.summitX, elevFn(pod.summitX, pod.summitZ), pod.summitZ);
        secSumTerm.rotation.y = angleAt(pod.path, 1) + Math.PI;
        secSumTerm.scale.setScalar(SECONDARY_TERMINAL_SCALE * terminalScale);
        registerBullwheel(secSumTerm, pIdx);
        this.sectorPropsGroup.add(secSumTerm);

        const secPylons = sector.getPodLiftPylons(pIdx);
        for (let k = 0; k < secPylons.length; k++) {
          allPylonPlacements.push({ x: secPylons[k].x, z: secPylons[k].z, angle: angleAt(pod.path, (k+1)/(secPylons.length+1)) });
        }
        this.buildLiftHaulCables(pod.path, (t, returning) =>
          sector.getPodLiftCordHeightAtT(pIdx, t, returning), pod.returnPath);
      }
    }

    const pylonGroup = buildInstancedGroup(this.sectorPropsGroup, kit.liftPylon, allPylonPlacements.length, true, true);
    for (let i = 0; i < allPylonPlacements.length; i++) {
      const p = allPylonPlacements[i];
      this.mTmp.makeRotationY(p.angle);
      this.mTmp.setPosition(p.x, elevFn(p.x, p.z), p.z);
      setGroupMatrix(pylonGroup, i, this.mTmp);
    }
    commitGroup(pylonGroup, allPylonPlacements.length);

    const registerChalet = (ch: THREE.Object3D): void => {
      ch.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshLambertMaterial) {
          if (o.material.emissiveIntensity > 0) {
            const mat = o.material.clone();
            o.material = mat;
            o.userData.disposeMat = true;
            this.chaletWindowMats.push(mat);
          }
        }
      });
    };

    const chaletLifts = sector?.podLifts.flatMap(lift => lift.returnPath ? [lift.path, lift.returnPath] : [lift.path]) ?? [path];
    const chaletTerminals = sector?.podLifts.flatMap(lift => [
      { x: lift.baseX, z: lift.baseZ },
      { x: lift.summitX, z: lift.summitZ },
    ]) ?? [{ x: baseX, z: baseZ }, { x: summitX, z: summitZ }];
    const chaletBounds = sector ? sector.worldBounds : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };

    const basePlacement = findSafeChaletPlacement({
      anchorX: baseX,
      anchorZ: baseZ,
      preferredSide: sector ? (baseX >= 0 ? -1 : 1) : -1,
      preferredDz: 12,
      bounds: chaletBounds,
      lifts: chaletLifts,
      terminals: chaletTerminals,
      trailFn,
      slopeFn,
    });
    const baseCx = basePlacement.x;
    const baseCz = basePlacement.z;
    const baseChaletYaw = basePlacement.yaw;
    const baseChalet = kit.chalet.clone(true);
    baseChalet.position.set(baseCx, elevFn(baseCx, baseCz), baseCz);
    baseChalet.rotation.y = baseChaletYaw;
    registerChalet(baseChalet);
    this.sectorPropsGroup.add(baseChalet);

    const summitPlacement = findSafeChaletPlacement({
      anchorX: summitX,
      anchorZ: summitZ,
      preferredSide: sector ? (summitX >= 0 ? -1 : 1) : -1,
      preferredDz: -8,
      bounds: chaletBounds,
      lifts: chaletLifts,
      terminals: chaletTerminals,
      trailFn,
      slopeFn,
    });
    const sumCx = summitPlacement.x;
    const sumCz = summitPlacement.z;
    const summitChalet = kit.chalet.clone(true);
    summitChalet.position.set(sumCx, elevFn(sumCx, sumCz), sumCz);
    summitChalet.rotation.y = summitPlacement.yaw;
    summitChalet.scale.setScalar(1.08);
    registerChalet(summitChalet);
    this.sectorPropsGroup.add(summitChalet);

    // 6 RFID Corral Wickets in Base Loading Plaza (static housings + animated swinging wicket arms)
    const rfidGroup = buildInstancedGroup(this.sectorPropsGroup, kit.rfidGate, 6, true, true);
    this.rfidArmGroup = buildInstancedGroup(this.sectorPropsGroup, kit.rfidArm, 6, true, false);
    this.rfidGateBases = [];
    const rx = Math.cos(liftAngle);
    const rz = -Math.sin(liftAngle);
    for (let i = 0; i < 6; i++) {
      const offset = (i - 2.5) * 1.05;
      const gx = baseX - rx * (2.9 + offset) - Math.sin(liftAngle) * CORRAL_FRONT_DISTANCE;
      const gz = baseZ - rz * (2.9 + offset) - Math.cos(liftAngle) * CORRAL_FRONT_DISTANCE;
      const gy = elevFn(gx, gz);
      this.mTmp.makeRotationY(liftAngle);
      this.mTmp.setPosition(gx, gy, gz);
      setGroupMatrix(rfidGroup, i, this.mTmp);
      // Hinged paddle pivots from the right-hand post (+0.39 local X)
      const hx = gx + rx * 0.39;
      const hz = gz + rz * 0.39;
      this.rfidGateBases.push({ x: hx, y: gy, z: hz, angle: liftAngle });
      this.mTmp.makeRotationY(liftAngle);
      this.mTmp.setPosition(hx, gy, hz);
      setGroupMatrix(this.rfidArmGroup, i, this.mTmp);
    }
    commitGroup(rfidGroup, 6);
    commitGroup(this.rfidArmGroup, 6);

    this.populateFrostedSpruces(
      kit.pineMeshGeo,
      kit.pineMeshMat,
      kit.birchMeshGeo,
      kit.birchMeshMat,
      kit.firMeshGeo,
      kit.firMeshMat,
      sector,
      baseCx,
      baseCz,
      sumCx,
      sumCz,
    );
    this.populateAlpineRocks(
      kit.rockMeshGeo,
      kit.rockMeshMat,
      sector,
      baseX,
      baseZ,
      summitX,
      summitZ,
      baseCx,
      baseCz,
      sumCx,
      sumCz,
      elevFn,
      slopeFn,
      trailFn,
    );
    this.populatePisteMarkers(kit.pisteMarker, sector, elevFn, trailFn, chaletTerminals, baseCx, baseCz, sumCx, sumCz);
    this.populateResortFurniture(
      kit,
      sector,
      baseX,
      baseZ,
      summitX,
      summitZ,
      baseCx,
      baseCz,
      sumCx,
      sumCz,
      baseChaletYaw,
      chaletLifts,
      chaletTerminals,
      elevFn,
      trailFn,
    );
  }

  private buildLiftHaulCables(
    path: LiftPath,
    cordFn: (t: number, returning?: boolean) => number,
    returnPath?: LiftPath,
  ): void {
    for (const side of [-1, 1]) {
      const cable = side < 0 && returnPath ? returnPath : path;
      const fractions = [...new Set([...cable.fractions, ...Array.from({length:49}, (_,i)=>i/48)])].sort((a,b)=>a-b);
      const pts = fractions.map(t => {
        const p = cable.at(t);
        return new THREE.Vector3(p.x - p.dirZ * 2.9 * side, cordFn(t, side < 0), p.z + p.dirX * 2.9 * side);
      });
      const curve = new THREE.CurvePath<THREE.Vector3>();
      for (let i = 1; i < pts.length; i++) curve.add(new THREE.LineCurve3(pts[i-1], pts[i]));
      const cableGeo = new THREE.TubeGeometry(curve, Math.max(96, pts.length*2), 0.055, 5, false);
      const cableMat = new THREE.MeshLambertMaterial({ color: 0x1b2028 });
      const cableMesh = new THREE.Mesh(cableGeo, cableMat);
      cableMesh.userData.disposeGeo = true;
      cableMesh.userData.disposeMat = true;
      this.sectorPropsGroup.add(cableMesh);
    }
  }

  private populateFrostedSpruces(
    pineGeo: THREE.BufferGeometry,
    pineMat: THREE.MeshStandardMaterial,
    birchGeo: THREE.BufferGeometry,
    birchMat: THREE.MeshStandardMaterial,
    firGeo: THREE.BufferGeometry,
    firMat: THREE.MeshStandardMaterial,
    sector: ResortSectorTerrain | null,
    baseCx: number,
    baseCz: number,
    sumCx: number,
    sumCz: number,
  ): void {
    const { pineSpots, birchSpots, firSpots } = getSectorForestLayout(sector);
    const keepClearOfChalets = (sp: TreeSpot): boolean =>
      Math.hypot(sp.x - baseCx, sp.z - baseCz) > 14.5 && Math.hypot(sp.x - sumCx, sp.z - sumCz) > 14.5;

    const emitForest = (
      geo: THREE.BufferGeometry,
      mat: THREE.MeshStandardMaterial,
      rawSpots: TreeSpot[],
    ): void => {
      const spots = rawSpots.filter(keepClearOfChalets);
      if (spots.length === 0) return;
      const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
      mesh.name = 'Mapped forest';
      mesh.count = spots.length;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;

      const dummyScale = new THREE.Vector3();
      const euler = new THREE.Euler();
      const mLean = new THREE.Matrix4();
      const treeTint = new THREE.Color();

      for (let i = 0; i < spots.length; i++) {
        const sp = spots[i];
        euler.set(sp.leanX, sp.rot, sp.leanZ, 'YXZ');
        mLean.makeRotationFromEuler(euler);
        dummyScale.set(sp.scale * (0.94 + (i % 5) * 0.03), sp.scale, sp.scale * (0.94 + (i % 4) * 0.03));
        mLean.scale(dummyScale);
        mLean.setPosition(sp.x, sp.y, sp.z);
        mesh.setMatrixAt(i, mLean);
        treeTint.setRGB(sp.tint * 0.98, sp.tint, sp.tint * 1.02);
        mesh.setColorAt(i, treeTint);
      }

      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.sectorPropsGroup.add(mesh);
    };

    emitForest(pineGeo, pineMat, pineSpots);
    emitForest(birchGeo, birchMat, birchSpots);
    emitForest(firGeo, firMat, firSpots);
  }

  private populateAlpineRocks(
    rockGeo: THREE.BufferGeometry,
    rockMat: THREE.MeshStandardMaterial,
    sector: ResortSectorTerrain | null,
    baseX: number,
    baseZ: number,
    summitX: number,
    summitZ: number,
    baseCx: number,
    baseCz: number,
    sumCx: number,
    sumCz: number,
    elevFn: (x: number, z: number) => number,
    slopeFn: (x: number, z: number) => number,
    trailFn: (x: number, z: number) => { outsidePisteDist?: number; islandMask: number },
  ): void {
    const wb = sector ? sector.worldBounds : { minX: -205, maxX: 205, minZ: -315, maxZ: 315 };
    const maxRocks = 145;
    const spots: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; pitch: number; roll: number }> = [];

    let seed = 49157;
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const lifts = sector?.podLifts.flatMap(lift => lift.returnPath ? [lift.path, lift.returnPath] : [lift.path]) ??
      [new LiftPath({ x: baseX, z: baseZ }, { x: summitX, z: summitZ })];
    const edgeMargin = 14;
    const minRockX = wb.minX + edgeMargin;
    const spanRockX = Math.max(10, wb.maxX - wb.minX - edgeMargin * 2);
    const minRockZ = wb.minZ + edgeMargin;
    const spanRockZ = Math.max(10, wb.maxZ - wb.minZ - edgeMargin * 2);
    for (let attempt = 0; attempt < 3600 && spots.length < maxRocks; attempt++) {
      const x = minRockX + nextRand() * spanRockX;
      const z = minRockZ + nextRand() * spanRockZ;
      const trail = trailFn(x, z);
      const outD = trail.outsidePisteDist ?? 0;
      if (outD < 6.2) continue;

      const slope = slopeFn(x, z);
      const clearLodges = Math.hypot(x - baseCx, z - baseCz) > 19 && Math.hypot(x - sumCx, z - sumCz) > 19;
      if (!clearLodges || lifts.some(path => path.distanceTo(x,z) <= 11.5)) continue;

      const onSteepRidge = slope >= 21.0;
      const onBoulderField = outD > 14.0 && slope >= 14.0 && nextRand() < 0.30;
      if (onSteepRidge || onBoulderField) {
        const baseScale = 0.85 + nextRand() * 1.55;
        const slopeSink = 0.45 + Math.min(1.2, (slope / 35) * 0.85) * baseScale;
        spots.push({
          x,
          y: elevFn(x, z) - slopeSink,
          z,
          sx: baseScale * (0.9 + nextRand() * 0.4),
          sy: baseScale * (0.75 + nextRand() * 0.45),
          sz: baseScale * (0.85 + nextRand() * 0.4),
          yaw: nextRand() * Math.PI * 2,
          pitch: (nextRand() - 0.5) * 0.34,
          roll: (nextRand() - 0.5) * 0.34,
        });
        // Add companion talus boulder beside large ridge outcrops
        if (onSteepRidge && spots.length < maxRocks && nextRand() < 0.48) {
          const ang = nextRand() * Math.PI * 2;
          const distT = 1.6 + nextRand() * 2.2;
          const tx = x + Math.cos(ang) * distT;
          const tz = z + Math.sin(ang) * distT;
          const talusScale = baseScale * (0.38 + nextRand() * 0.28);
          const talusSlope = slopeFn(tx, tz);
          spots.push({
            x: tx,
            y: elevFn(tx, tz) - (0.3 + Math.min(0.8, (talusSlope / 35) * 0.6) * talusScale),
            z: tz,
            sx: talusScale * 1.15,
            sy: talusScale * 0.72,
            sz: talusScale * 0.95,
            yaw: nextRand() * Math.PI * 2,
            pitch: (nextRand() - 0.5) * 0.42,
            roll: (nextRand() - 0.5) * 0.42,
          });
        }
      }
    }

    if (spots.length === 0) return;
    const mesh = new THREE.InstancedMesh(rockGeo, rockMat, spots.length);
    mesh.count = spots.length;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;

    const euler = new THREE.Euler();
    const m = new THREE.Matrix4();
    const sVec = new THREE.Vector3();
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      euler.set(sp.pitch, sp.yaw, sp.roll, 'YXZ');
      m.makeRotationFromEuler(euler);
      sVec.set(sp.sx, sp.sy, sp.sz);
      m.scale(sVec);
      m.setPosition(sp.x, sp.y, sp.z);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.sectorPropsGroup.add(mesh);
  }

  private populatePisteMarkers(
    markerMeshes: THREE.Mesh[],
    sector: ResortSectorTerrain | null,
    elevFn: (x: number, z: number) => number,
    trailFn: (x: number, z: number) => { outsidePisteDist?: number },
    terminals: ReadonlyArray<{ x: number; z: number }>,
    baseCx: number,
    baseCz: number,
    sumCx: number,
    sumCz: number,
  ): void {
    const markerSpots: Array<{ x: number; z: number; yaw: number; hex: number }> = [];
    const diffHex = (diff: string): number =>
      diff === 'easy' ? 0x22c55e : diff === 'intermediate' ? 0x38bdf8 : diff === 'advanced' ? 0xf97316 : 0xef4444;
    const tryAddMarker = (x: number, z: number, yaw: number, hex: number): void => {
      if (markerSpots.length >= 440) return;
      // Keep boundary poles strictly on outer piste edges, never inside merged runs, terminals, or chalets.
      if ((trailFn(x, z).outsidePisteDist ?? 0) < -2.2) return;
      if (Math.hypot(x - baseCx, z - baseCz) < 12.5 || Math.hypot(x - sumCx, z - sumCz) < 12.5) return;
      for (let i = 0; i < terminals.length; i++) {
        if (Math.hypot(x - terminals[i].x, z - terminals[i].z) < 10.5) return;
      }
      for (let i = 0; i < markerSpots.length; i++) {
        const dx = markerSpots[i].x - x;
        const dz = markerSpots[i].z - z;
        if (dx * dx + dz * dz < 100) return;
      }
      markerSpots.push({ x, z, yaw, hex });
    };

    if (sector) {
      for (let tIdx = 0; tIdx < sector.compiledTrails.length && markerSpots.length < 440; tIdx++) {
        const ct = sector.compiledTrails[tIdx];
        const hw = Math.max(6, ct.spec.halfWidth - 1.2);
        const hex = diffHex(ct.spec.difficulty);
        const startD = Math.max(22, ct.coreStartP * ct.totalLen);
        for (let d = startD; d < ct.totalLen - 22 && markerSpots.length < 440; d += 22) {
          const pt = sector.samplePointAtProgress(tIdx, d / ct.totalLen);
          tryAddMarker(pt.x - pt.rightX * hw, pt.z - pt.rightZ * hw, 0.08, hex);
          tryAddMarker(pt.x + pt.rightX * hw, pt.z + pt.rightZ * hw, -0.08, hex);
        }
      }
    } else {
      for (let z = -238; z <= -94; z += 20) {
        const cxW = getWestTrailCenterX(z);
        const tW = getTrailInfo(cxW, z);
        markerSpots.push({ x: cxW - tW.corridorHalfWidth + 1.5, z, yaw: 0.1, hex: 0x38bdf8 });
        markerSpots.push({ x: cxW + tW.corridorHalfWidth - 1.5, z, yaw: -0.1, hex: 0x38bdf8 });

        const cxE = getEastTrailCenterX(z);
        const tE = getTrailInfo(cxE, z);
        markerSpots.push({ x: cxE - tE.corridorHalfWidth + 1.5, z, yaw: 0.1, hex: 0x22c55e });
        markerSpots.push({ x: cxE + tE.corridorHalfWidth - 1.5, z, yaw: -0.1, hex: 0x22c55e });
      }

      for (let z = -70; z <= 220; z += 20) {
        const tr = getTrailInfo(0, z);
        markerSpots.push({ x: tr.nearestCenterX - tr.corridorHalfWidth + 2.0, z, yaw: 0.0, hex: 0x38bdf8 });
        markerSpots.push({ x: tr.nearestCenterX + tr.corridorHalfWidth - 2.0, z, yaw: 0.0, hex: 0x38bdf8 });
      }
    }

    const poleGroup = buildInstancedGroup(this.sectorPropsGroup, markerMeshes, Math.max(1, markerSpots.length), false, false, true);
    const colTmp = new THREE.Color();
    for (let i = 0; i < markerSpots.length; i++) {
      const ms = markerSpots[i];
      this.mTmp.makeRotationY(ms.yaw);
      this.mTmp.setPosition(ms.x, elevFn(ms.x, ms.z), ms.z);
      setGroupMatrix(poleGroup, i, this.mTmp);
      if (poleGroup.meshes.length > 1) {
        colTmp.setHex(ms.hex);
        poleGroup.meshes[1].setColorAt(i, colTmp);
      }
    }
    commitGroup(poleGroup, markerSpots.length);
    if (poleGroup.meshes.length > 1 && poleGroup.meshes[1].instanceColor) {
      poleGroup.meshes[1].instanceColor.needsUpdate = true;
    }
  }

  private populateResortFurniture(
    kit: ReturnType<typeof buildProceduralDioramaKit>,
    sector: ResortSectorTerrain | null,
    _baseX: number,
    _baseZ: number,
    summitX: number,
    summitZ: number,
    baseCx: number,
    baseCz: number,
    sumCx: number,
    sumCz: number,
    baseChaletYaw: number,
    lifts: ReadonlyArray<LiftPath>,
    terminals: ReadonlyArray<{ x: number; z: number }>,
    elevFn: (x: number, z: number) => number,
    trailFn: (x: number, z: number) => { outsidePisteDist?: number },
  ): void {
    const clearOfStructures = (x: number, z: number, minTermDist: number, minLiftDist: number): boolean => {
      if (Math.hypot(x - baseCx, z - baseCz) < 13.5 || Math.hypot(x - sumCx, z - sumCz) < 13.5) return false;
      for (let i = 0; i < terminals.length; i++) {
        if (Math.hypot(x - terminals[i].x, z - terminals[i].z) < minTermDist) return false;
      }
      for (let i = 0; i < lifts.length; i++) {
        if (lifts[i].distanceTo(x, z) < minLiftDist) return false;
      }
      return true;
    };

    // 1. Snowmaking Tower Fan Guns along primary/easy/intermediate groomer margins
    const gunSpots: Array<{ x: number; z: number; yaw: number }> = [];
    if (sector) {
      const groomTrails = sector.compiledTrails
        .map((ct, idx) => ({ ct, idx }))
        .filter((x) => x.idx === sector.primaryGroomTrailIdx || x.ct.spec.difficulty === 'easy' || x.ct.spec.difficulty === 'intermediate')
        .slice(0, 3);
      for (const { ct, idx } of groomTrails) {
        const hw = Math.max(7, ct.spec.halfWidth - 1.0);
        const step = Math.max(38, ct.totalLen / 9);
        for (let d = 34; d < ct.totalLen - 40 && gunSpots.length < 24; d += step) {
          const pt = sector.samplePointAtProgress(idx, d / ct.totalLen);
          const side = gunSpots.length % 2 === 0 ? 1 : -1;
          const gx = pt.x + pt.rightX * hw * side;
          const gz = pt.z + pt.rightZ * hw * side;
          // Never drop a snow gun inside an adjacent merged ski run, lift terminal, lift line, or chalet.
          if ((trailFn(gx, gz).outsidePisteDist ?? 0) < -1.0) continue;
          if (!clearOfStructures(gx, gz, 12.5, 8.0)) continue;
          const yaw = Math.atan2(-pt.rightX * side + pt.tangentX * 0.45, -pt.rightZ * side + pt.tangentZ * 0.45);
          gunSpots.push({ x: gx, z: gz, yaw });
        }
      }
    } else {
      for (let z = -210; z <= 180; z += 44) {
        const side = gunSpots.length % 2 === 0 ? 1 : -1;
        const cx = z < -90 ? getEastTrailCenterX(z) : 0;
        const tr = getTrailInfo(cx, z);
        const gx = tr.nearestCenterX + tr.corridorHalfWidth * 0.92 * side;
        if (!clearOfStructures(gx, z, 12.5, 8.0)) continue;
        gunSpots.push({ x: gx, z, yaw: Math.atan2(-side, 0.45) });
      }
    }
    if (gunSpots.length > 0) {
      const gunGroup = buildInstancedGroup(this.sectorPropsGroup, kit.snowGun, gunSpots.length, true, true);
      for (let i = 0; i < gunSpots.length; i++) {
        const gs = gunSpots[i];
        this.mTmp.makeRotationY(gs.yaw);
        this.mTmp.setPosition(gs.x, elevFn(gs.x, gs.z), gs.z);
        setGroupMatrix(gunGroup, i, this.mTmp);
      }
      commitGroup(gunGroup, gunSpots.length);
    }

    // 2. Trail Junction Timber Signposts at mid-mountain forks + summit unload plaza (kept strictly outside pistes, structures & player drop-ins)
    const signSpots: Array<{ x: number; z: number; yaw: number }> = [];
    const dropInPts: Array<{ x: number; z: number }> = [];
    if (sector) {
      for (let tIdx = 0; tIdx < sector.compiledTrails.length; tIdx++) {
        const ct = sector.compiledTrails[tIdx];
        const runShare = ct.spec.mappedReturn ? ct.coreEndP : 1;
        const baseDropProg = sector.spec.courseRide ? 0 : Math.min(0.78, Math.max(0.06, ct.coreStartP / runShare + 0.04)) * runShare;
        const dropProg = computeDownhillDropInProgress(sector, tIdx, baseDropProg);
        const pt = sector.samplePointAtProgress(tIdx, dropProg);
        dropInPts.push({ x: pt.x, z: pt.z });
      }
    }
    const pushSignIfEdge = (x: number, z: number, yaw: number): void => {
      if ((trailFn(x, z).outsidePisteDist ?? 0) < 2.2) return;
      if (!clearOfStructures(x, z, 11.5, 7.5)) return;
      for (let i = 0; i < dropInPts.length; i++) {
        if (Math.hypot(x - dropInPts[i].x, z - dropInPts[i].z) < 18) return;
      }
      signSpots.push({ x, z, yaw });
    };
    if (sector) {
      for (const jn of sector.junctions.slice(0, 10)) {
        const side = jn.worldX >= 0 ? -1 : 1;
        // Step outward from junction center to place the signpost cleanly off-piste at the snow margin.
        let sx = jn.worldX + side * 8.5;
        const sz = jn.worldZ - 3.5;
        for (let step = 0; step < 6 && (trailFn(sx, sz).outsidePisteDist ?? 0) < 2.5; step++) {
          sx += side * 5.0;
        }
        pushSignIfEdge(sx, sz, Math.atan2(-side * 0.3, 1.0));
      }
    }
    pushSignIfEdge(summitX - 9.5, summitZ + 7.5, 0.25);
    pushSignIfEdge(summitX + 9.5, summitZ + 7.5, -0.25);
    if (signSpots.length > 0) {
      const signGroup = buildInstancedGroup(this.sectorPropsGroup, kit.trailSignpost, signSpots.length, true, true);
      for (let i = 0; i < signSpots.length; i++) {
        const ss = signSpots[i];
        this.mTmp.makeRotationY(ss.yaw);
        this.mTmp.setPosition(ss.x, elevFn(ss.x, ss.z), ss.z);
        setGroupMatrix(signGroup, i, this.mTmp);
      }
      commitGroup(signGroup, signSpots.length);
    }

    // 3. Base Plaza Ski Racks aligned cleanly on the snow apron in front of the Base Day Lodge sun deck (deck ends at +9.1 m)
    const rackSpots: Array<{ x: number; z: number; yaw: number }> = [];
    const fwdX = Math.sin(baseChaletYaw);
    const fwdZ = Math.cos(baseChaletYaw);
    const rightX = Math.cos(baseChaletYaw);
    const rightZ = -Math.sin(baseChaletYaw);
    for (let i = 0; i < 5; i++) {
      const along = (i - 2) * 3.5;
      const rx = baseCx + fwdX * 11.4 + rightX * along;
      const rz = baseCz + fwdZ * 11.4 + rightZ * along;
      if ((trailFn(rx, rz).outsidePisteDist ?? 0) < 1.5) continue;
      rackSpots.push({ x: rx, z: rz, yaw: baseChaletYaw });
    }
    if (rackSpots.length > 0) {
      const rackGroup = buildInstancedGroup(this.sectorPropsGroup, kit.skiRack, rackSpots.length, true, true);
      for (let i = 0; i < rackSpots.length; i++) {
        const rs = rackSpots[i];
        this.mTmp.makeRotationY(rs.yaw);
        this.mTmp.setPosition(rs.x, elevFn(rs.x, rs.z), rs.z);
        setGroupMatrix(rackGroup, i, this.mTmp);
      }
      commitGroup(rackGroup, rackSpots.length);
    }
  }

  private attachSnowcatHeadlights(): void {
    const target = new THREE.Object3D();
    target.position.set(0, 0.2, 22);
    this.snowcatObject.add(target);

    for (const lx of [-0.75, 0.75]) {
      const spot = new THREE.SpotLight(0xfff1d6, 0, 72, Math.PI * 0.24, 0.45, 1.4);
      spot.position.set(lx, 1.5, 2.3);
      spot.target = target;
      this.snowcatObject.add(spot);
      this.snowcatHeadlights.push(spot);
    }
  }

  public setGazeConesVisible(visible: boolean): void {
    this.gazeConesVisible = visible;
    this.gazeConesMesh.visible = visible;
  }

  private clearRibbonGroup(group: THREE.Group): void {
    const mats = new Set<THREE.Material>();
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => mats.add(m));
        } else if (obj.material) {
          mats.add(obj.material);
        }
      }
    });
    mats.forEach((m) => m.dispose());
    group.clear();
  }

  private buildTrailRibbonGroup(
    group: THREE.Group,
    sector: ResortSectorTerrain | null,
    trailIdx: number,
    fillOpacity: number,
    railOpacity: number,
    yLiftOffset = 0,
  ): void {
    this.clearRibbonGroup(group);

    if (!sector || trailIdx < 0 || trailIdx >= sector.compiledTrails.length) {
      return;
    }

    const ct = sector.compiledTrails[trailIdx];
    const diff = ct.spec.difficulty;
    const pSpan = Math.max(0.12, ct.coreEndP - ct.coreStartP);
    const color =
      diff === 'easy'
        ? 0x22c55e
        : diff === 'intermediate'
          ? 0x38bdf8
          : diff === 'advanced'
            ? 0xf59e0b
            : 0xf87171;

    const steps = 72;
    const buildRibbonGeo = (
      sideOffsetAt: (hw: number) => [number, number],
      yLift: number,
    ): THREE.BufferGeometry => {
      const positions = new Float32Array((steps + 1) * 2 * 3);
      const indices: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const pt = sector.samplePointAtProgress(trailIdx, ct.coreStartP + (i / steps) * pSpan);
        const hw = pt.halfWidth * 0.92;
        const [offL, offR] = sideOffsetAt(hw);
        const lx = pt.x + pt.rightX * offL;
        const lz = pt.z + pt.rightZ * offL;
        const rx = pt.x + pt.rightX * offR;
        const rz = pt.z + pt.rightZ * offR;
        const ly = sector.getElevation(lx, lz) + yLift;
        const ry = sector.getElevation(rx, rz) + yLift;

        const v = i * 6;
        positions[v] = lx;
        positions[v + 1] = ly;
        positions[v + 2] = lz;
        positions[v + 3] = rx;
        positions[v + 4] = ry;
        positions[v + 5] = rz;

        if (i < steps) {
          const b = i * 2;
          indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeBoundingSphere();
      return geo;
    };

    const fillMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: fillOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const fillMesh = new THREE.Mesh(buildRibbonGeo((hw) => [-hw, hw], 0.30 + yLiftOffset), fillMat);
    group.add(fillMesh);

    const railMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: railOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    group.add(new THREE.Mesh(buildRibbonGeo((hw) => [-hw - 0.45, -hw + 0.45], 0.36 + yLiftOffset), railMat));
    group.add(new THREE.Mesh(buildRibbonGeo((hw) => [hw - 0.45, hw + 0.45], 0.36 + yLiftOffset), railMat));
  }

  /** Render a terrain-draped translucent corridor ribbon & boundary rails along the selected run. */
  public setHighlightedTrail(sector: ResortSectorTerrain | null, trailIdx: number): void {
    this.buildTrailRibbonGroup(this.trailHighlightGroup, sector, trailIdx, 0.14, 0.78, 0);
  }

  /** Render a subtle preview corridor along a hovered 3D slope (rebuilt only when hover changes). */
  public setHoveredTrail(sector: ResortSectorTerrain | null, trailIdx: number): void {
    const key = sector && trailIdx >= 0 ? `${sector.id}:${trailIdx}` : '';
    if (key === this.hoveredTrailKey) return;
    this.hoveredTrailKey = key;
    this.buildTrailRibbonGroup(this.trailHoverGroup, sector, trailIdx, 0.08, 0.42, -0.04);
  }

  public update(
    sim: SkierSimulation,
    dt: number,
    isNight: boolean,
    showSelectionRing = true,
    interpAlpha = 1,
    povAgentId = -1,
    overview = false,
    cameraPosition?: THREE.Vector3,
    detailDistance = Infinity,
  ): void {
    if (!this.loaded) return;
    const modelScale = sim.sectorTerrain?.spec.mappedTransfer ? sim.sectorTerrain.spec.worldUnitsPerMeter : 1;

    this.overviewRiders.visible = overview;
    if (overview) {
      // Sample the same IDs every frame so each dot follows one physical rider, even through lift transfers.
      const count = Math.min(MAX_OVERVIEW_RIDERS, sim.agents.length);
      const positions = this.overviewRiders.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let slot = 0; slot < count; slot++) {
        const id = Math.floor((slot + 0.5) * sim.agents.length / count);
        const pose = sim.getInterpolatedAgentPoseInto(id, interpAlpha, this.poseScratch);
        positions.setXYZ(slot, pose.x, pose.y + 2.6, pose.z);
      }
      positions.needsUpdate = true;
      this.overviewRiders.geometry.setDrawRange(0, count);
    }

    if (sim.snowField.slopesGroomed && !this.prevSlopesGroomed) {
      this.clearSnowTracks();
    }
    this.prevSlopesGroomed = sim.snowField.slopesGroomed;
    this.snowTrackUniforms.uSimTime.value = sim.simTime;
    this.snowTrackUniforms.uNightFactor.value = isNight ? 1.0 : 0.0;
    const solarDir = sim.conditions.snapshot.solar?.sunDir;
    if (solarDir) {
      this.snowTrackUniforms.uSunDir.value.set(solarDir.x, solarDir.y, solarDir.z).normalize();
    }
    this.snowTrackUniforms.uCloudCover.value = sim.conditions.snapshot.currentPoint?.cloudCover ?? 0.2;
    let dirtyTracks = false;

    // 1. Update Chairs or Gondola Cabins (+ Secondary Pod Chairs)
    const secondaryChairs = sim.secondaryLifts.reduce((n, lift) => n + lift.chairs.length, 0);
    ensureCarrierCapacity(this.chairGroup, secondaryChairs + (this.isGondolaSector ? 0 : sim.lift.chairs.length));
    if (this.isGondolaSector) ensureCarrierCapacity(this.gondolaGroup, sim.lift.chairs.length);
    let chairCount = 0;
    const appendChairList = (lift: SkierSimulation['lift']): void => {
      const chairs = lift.chairs;
      for (let i = 0; i < chairs.length; i++) {
        const ch = chairs[i];
        this.mTmp.makeRotationY(ch.yaw);
        if (ch.roll && Math.abs(ch.roll) > 1e-4) {
          this.mSkiR.makeRotationZ(ch.roll);
          this.mTmp.multiply(this.mSkiR);
        }
        this.mTmp.setPosition(ch.x, ch.y, ch.z);
        if (lift.seatsPerChair !== 6 || modelScale !== 1) {
          this.mTmp.scale(this.vScale.set(lift.seatsPerChair / 6 * modelScale, modelScale, modelScale));
        }
        setGroupMatrix(this.chairGroup, chairCount++, this.mTmp);
      }
    };

    if (this.isGondolaSector) {
      for (let i = 0; i < sim.lift.chairs.length; i++) {
        const ch = sim.lift.chairs[i];
        this.mTmp.makeRotationY(ch.yaw);
        if (ch.roll && Math.abs(ch.roll) > 1e-4) {
          this.mSkiR.makeRotationZ(ch.roll * 0.72);
          this.mTmp.multiply(this.mSkiR);
        }
        this.mTmp.setPosition(ch.x, ch.y, ch.z);
        if (modelScale !== 1) this.mTmp.scale(this.vScale.setScalar(modelScale));
        setGroupMatrix(this.gondolaGroup, i, this.mTmp);
      }
      commitGroup(this.gondolaGroup, sim.lift.chairs.length);
      for (let sIdx = 0; sIdx < sim.secondaryLifts.length; sIdx++) {
        appendChairList(sim.secondaryLifts[sIdx]);
      }
      commitGroup(this.chairGroup, chairCount);
    } else {
      appendChairList(sim.lift);
      for (let sIdx = 0; sIdx < sim.secondaryLifts.length; sIdx++) {
        appendChairList(sim.secondaryLifts[sIdx]);
      }
      commitGroup(this.chairGroup, chairCount);
      commitGroup(this.gondolaGroup, 0);
    }

    // 1b. Animate 6 Base RFID Loading Wicket Gates & Spinning Terminal Bullwheels
    const allLifts = sim.getAllLifts();
    for (let bi = 0; bi < this.liftBullwheels.length; bi++) {
      const bw = this.liftBullwheels[bi];
      const l = allLifts[bw.liftIdx] ?? sim.lift;
      if (!l.onWindHold) {
        bw.mesh.rotation.y += dt * 1.45 * l.windSpeedScale * l.haulSpeedMultiplier;
      }
    }
    if (this.rfidArmGroup && this.rfidGateBases.length > 0) {
      const baseOpen = clamp(sim.lift.loadingGateOpen, 0, 1);
      const openRad = baseOpen * 1.32;
      this.lastRfidGateOpenRad = openRad;
      for (let gi = 0; gi < this.rfidGateBases.length; gi++) {
        const gb = this.rfidGateBases[gi];
        const stagger = clamp(baseOpen * 1.15 - gi * 0.03, 0, 1);
        this.mTmp.makeRotationY(gb.angle - stagger * 1.32);
        this.mTmp.setPosition(gb.x, gb.y, gb.z);
        setGroupMatrix(this.rfidArmGroup, gi, this.mTmp);
      }
      commitGroup(this.rfidArmGroup, this.rfidGateBases.length);
    }

    // Hide the floating 3D trail corridor ribbons in close-up Ride/Follow/POV cameras for pure natural snow immersion
    const showCorridors = overview && !sim.isPlayerRiding() && povAgentId < 0;
    this.trailHighlightGroup.visible = showCorridors;
    this.trailHoverGroup.visible = showCorridors;

    // 2. Update All Riders (Grounded Skiers & Snowboarders + Seated Chair Riders + Contact Shadows)
    let skiBladeCount = 0;
    let skiBodyCount = 0;
    let patrolCrossCount = 0;
    let boardCount = 0;
    let boardDeckCount = 0;
    let helmetCount = 0;
    let coneCount = 0;
    let shadowCount = 0;
    let selectedAgent: SkierAgent | null = null;
    let selectedPoseX = 0;
    let selectedPoseY = 0;
    let selectedPoseZ = 0;

    // Scale the seated model about its actual seat, including the offsets of its gear.
    // Grounded riders and carriers already use the sector scale.
    const distantPositions = this.distantRiders.geometry.getAttribute('position') as THREE.BufferAttribute;
    let distantCount = 0;
    const detailRadiusSq = (detailDistance * modelScale) ** 2;
    const seatTransform = this.seatTransform;
    const seatPart = (group: InstancedPartGroup, index: number, part: THREE.Matrix4): void => {
      if (modelScale === 1) return setGroupMatrix(group, index, part);
      const pose = this.poseScratch;
      const m = seatTransform.copy(part).scale(this.vScale.setScalar(modelScale));
      const pos = part.elements;
      m.setPosition(pose.x + (pos[12] - pose.x) * modelScale, pose.y + (pos[13] - pose.y) * modelScale,
        pose.z + (pos[14] - pose.z) * modelScale);
      setGroupMatrix(group, index, m);
    };

    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i];
      const pose = sim.getInterpolatedAgentPoseInto(i, interpAlpha, this.poseScratch);
      if (a.id === sim.selectedSkierId) {
        selectedAgent = a;
        selectedPoseX = pose.x;
        selectedPoseY = pose.y;
        selectedPoseZ = pose.z;
      }
      if (overview && cameraPosition && a.id !== sim.selectedSkierId &&
          (pose.x - cameraPosition.x) ** 2 + (pose.y - cameraPosition.y) ** 2 + (pose.z - cameraPosition.z) ** 2 > detailRadiusSq) {
        // Whole-mountain view: draw distant bodies as points, with the same IDs and poses.
        if (!(a.state === 'riding_lift' && this.isGondolaSector && !a.assignedLiftIdx)) {
          distantPositions.setXYZ(distantCount++, pose.x, pose.y + modelScale, pose.z);
        }
        this.hasTrackAnchor[i] = 0;
        continue;
      }
      const isPovSelf = povAgentId >= 0 && a.id === povAgentId;
      const isBoarder = a.equipment === 'snowboard';

      if (a.state === 'riding_lift') {
        if (i < MAX_SKIERS) this.hasTrackAnchor[i] = 0;
        if (this.isGondolaSector && (!a.assignedLiftIdx || a.assignedLiftIdx === 0)) {
          continue; // enclosed cabin riders sit inside heated primary Gondola cabins
        }
        this.vFwd.set(Math.sin(pose.yaw), 0, Math.cos(pose.yaw)).normalize();
        // Match chair swing roll (a.carveLean = chair.roll around +vFwd) so seated riders stay locked to bench & footrest
        const seatRoll = a.carveLean || 0;
        const cosSeatR = Math.cos(seatRoll);
        const sinSeatR = Math.sin(seatRoll);
        // Unrolled chair left = (0,1,0) x vFwd = (vFwd.z, 0, -vFwd.x)
        const baseLeftX = this.vFwd.z;
        const baseLeftZ = -this.vFwd.x;
        this.vUp.set(baseLeftX * sinSeatR, cosSeatR, baseLeftZ * sinSeatR).normalize();
        this.vLeft.set(baseLeftX * cosSeatR, -sinSeatR, baseLeftZ * cosSeatR).normalize();

        if (isBoarder) {
          if (!isPovSelf) {
            // Rotate chest (-X_local) forward along chair travel (+vFwd) cleanly via +pi/2 yaw around vUp
            this.vTmpA.copy(this.vFwd).negate();
            this.mTmp.makeBasis(this.vTmpA, this.vUp, this.vLeft);
            this.mTmp.setPosition(
              pose.x + this.vUp.x * -0.80,
              pose.y + this.vUp.y * -0.80,
              pose.z + this.vUp.z * -0.80,
            );
            seatPart(this.boarderTorso, boardCount, this.mTmp);

            this.cTmp.setHex(a.jacketColor);
            setGroupColor(this.boarderTorso, boardCount, this.cTmp);

            // Helmet faces chair forward (+vFwd) centered over boarder shoulders
            this.mTmp.makeBasis(this.vLeft, this.vUp, this.vFwd);
            this.mTmp.setPosition(
              pose.x + this.vUp.x * -0.80,
              pose.y + this.vUp.y * -0.80,
              pose.z + this.vUp.z * -0.80,
            );
            seatPart(this.skierHelmetGoggles, helmetCount, this.mTmp);

            this.mTmp.makeBasis(this.vTmpA, this.vUp, this.vLeft);
            this.mTmp.scale(this.vScale.set(0.88, 0.72, 0.85));
            this.mTmp.setPosition(
              pose.x + this.vUp.x * -0.56,
              pose.y + this.vUp.y * -0.56,
              pose.z + this.vUp.z * -0.56,
            );
            seatPart(this.boarderLegsBoots, boardCount, this.mTmp);

            // Snowboard hangs forward-downward along chair travel (+vFwd) under strapped lead boot so it never clips neighbors
            const pitchDown = 0.42;
            const cosP = Math.cos(pitchDown);
            const sinP = Math.sin(pitchDown);
            this.vTmpB.copy(this.vFwd).multiplyScalar(cosP).addScaledVector(this.vUp, -sinP);
            this.vBankUp.copy(this.vUp).multiplyScalar(cosP).addScaledVector(this.vFwd, sinP);
            this.mSkiL.makeBasis(this.vLeft, this.vBankUp, this.vTmpB);
            const bootSide = a.stance === 'regular' ? 0.14 : -0.14;
            this.mSkiL.setPosition(
              pose.x + this.vLeft.x * bootSide + this.vUp.x * -0.56 + this.vFwd.x * 0.12,
              pose.y + this.vLeft.y * bootSide + this.vUp.y * -0.56 + this.vFwd.y * 0.12,
              pose.z + this.vLeft.z * bootSide + this.vUp.z * -0.56 + this.vFwd.z * 0.12,
            );
            seatPart(this.snowboardDeck, boardDeckCount++, this.mSkiL);

            boardCount++;
            helmetCount++;
          }
          continue;
        }

        if (!isPovSelf) {
          // Seated skier torso + helmet perched on SixPackChair bench + tucked horizontal skis
          // Offset -0.80m downward along seatUp because SkierTorso hips sit around y = 0.88m
          this.mTmp.makeBasis(this.vLeft, this.vUp, this.vFwd);
          this.mTmp.setPosition(
            pose.x + this.vUp.x * -0.80,
            pose.y + this.vUp.y * -0.80,
            pose.z + this.vUp.z * -0.80,
          );
          seatPart(this.skierTorso, skiBodyCount, this.mTmp);
          if (a.archetype === 'patrol' && patrolCrossCount < 16) {
            seatPart(this.patrolCross, patrolCrossCount++, this.mTmp);
          }
          seatPart(this.skierHelmetGoggles, helmetCount, this.mTmp);

          // Hide poles on lift chair cleanly
          this.mSkiL.makeScale(0, 0, 0);
          seatPart(this.skierPoles, skiBodyCount, this.mSkiL);

          this.mTmp.makeBasis(this.vLeft, this.vUp, this.vFwd);
          this.mTmp.scale(this.vScale.set(0.88, 0.72, 0.85));
          this.mTmp.setPosition(
            pose.x + this.vUp.x * -0.56,
            pose.y + this.vUp.y * -0.56,
            pose.z + this.vUp.z * -0.56,
          );
          seatPart(this.skierPantsBoots, skiBodyCount, this.mTmp);

          this.cTmp.setHex(a.jacketColor);
          setGroupColor(this.skierTorso, skiBodyCount, this.cTmp);

          // Skis flush underneath boot soles (-0.56 along seatUp) resting cleanly on the footrest bar
          const tipUp = 0.08;
          const cosT = Math.cos(tipUp);
          const sinT = Math.sin(tipUp);
          this.vTmpB.copy(this.vFwd).multiplyScalar(cosT).addScaledVector(this.vUp, sinT);
          this.vBankUp.copy(this.vUp).multiplyScalar(cosT).addScaledVector(this.vFwd, -sinT);

          this.mSkiL.makeBasis(this.vLeft, this.vBankUp, this.vTmpB);
          this.mSkiL.setPosition(
            pose.x + this.vLeft.x * 0.14 + this.vUp.x * -0.56,
            pose.y + this.vLeft.y * 0.14 + this.vUp.y * -0.56,
            pose.z + this.vLeft.z * 0.14 + this.vUp.z * -0.56,
          );
          seatPart(this.skiBlade, skiBladeCount++, this.mSkiL);

          this.mSkiR.makeBasis(this.vLeft, this.vBankUp, this.vTmpB);
          this.mSkiR.setPosition(
            pose.x - this.vLeft.x * 0.14 + this.vUp.x * -0.56,
            pose.y - this.vLeft.y * 0.14 + this.vUp.y * -0.56,
            pose.z - this.vLeft.z * 0.14 + this.vUp.z * -0.56,
          );
          seatPart(this.skiBlade, skiBladeCount++, this.mSkiR);

          skiBodyCount++;
          helmetCount++;
        }
        continue;
      }

      // Grounded Slope-Aligned or Ballistic Airborne Orthonormal Frame
      const n = sim.getNormalAtInto(pose.x, pose.z, this.nScratch);
      this.vNorm.set(n.x, n.y, n.z).normalize();
      const hX = Math.sin(pose.yaw);
      const hZ = Math.cos(pose.yaw);
      const dotHN = hX * this.vNorm.x + hZ * this.vNorm.z;
      this.vGroundFwd.set(hX - this.vNorm.x * dotHN, -this.vNorm.y * dotHN, hZ - this.vNorm.z * dotHN).normalize();

      if (a.airborne) {
        const airPitch = clamp(a.vy / Math.max(3.0, a.speed), -0.52, 0.42);
        this.vFwd.set(hX, airPitch, hZ).normalize();
        this.vUp.set(0, 1, 0);
        this.vLeft.crossVectors(this.vUp, this.vFwd).normalize();
        this.vUp.crossVectors(this.vFwd, this.vLeft).normalize();
      } else {
        this.vFwd.copy(this.vGroundFwd);
        this.vUp.copy(this.vNorm);
        this.vLeft.crossVectors(this.vNorm, this.vFwd).normalize();
      }

      // Physical centripetal bank angle (leaning INWARD toward turn!)
      const theta = a.airborne ? pose.carveLean * 0.45 : pose.carveLean;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      this.vBankUp.copy(this.vUp).multiplyScalar(cosT).addScaledVector(this.vLeft, sinT);
      this.vBankLeft.copy(this.vLeft).multiplyScalar(cosT).addScaledVector(this.vUp, -sinT);

      const scaleBody = (a.archetype === 'snake_kid' ? 0.78 : 1) * modelScale;
      const airTuckMod = a.airborne ? 0.86 : 1.0;
      const mogulAbs = a.airborne ? 0 : Math.abs(sim.snowField.sampleMogulHeightFast(pose.x, pose.z));
      const mogulFlex =
        Math.min(0.16, mogulAbs * 0.42) *
        (0.5 + 0.5 * Math.sin(a.turnPhase * 2.0));
      const groundY = a.airborne ? sim.getElevationAt(pose.x, pose.z) : pose.y;
      const airClearance = a.airborne ? Math.max(0, pose.y - groundY) : 0;
      const shadowScale = clamp(1 - airClearance * 0.08, 0.45, 1.0) * scaleBody;

      if (i < MAX_SKIERS) {
        if (this.recordSnowTrackStep(i, a, groundY, scaleBody, isBoarder, sim.simTime)) {
          dirtyTracks = true;
        }
      }

      const isPlayerTuck = sim.isPlayerRiding() && a.id === sim.playerAgentId && sim.getPlayerInput().tuck;

      if (isBoarder) {
        const absCarve = Math.abs(pose.carveLean);
        const absSlide = Math.abs(pose.boardSlideAngle);
        const isCleanEuroCarve =
          !a.airborne &&
          a.state === 'skiing' &&
          a.archetype !== 'beginner' &&
          absCarve > 0.42 &&
          absSlide < 0.24;
        const euroFactor = isCleanEuroCarve
          ? clamp((absCarve - 0.42) / 0.44, 0, 1) * clamp(1 - absSlide / 0.24, 0, 1)
          : 0;
        const baseCrouch =
          a.state === 'strapping_in'
            ? 0.56
            : a.state === 'hesitating'
              ? 0.64
              : a.state === 'resting'
                ? 0.88
                : isPlayerTuck
                  ? 0.76
                  : a.archetype === 'tucker'
                    ? a.speed > 15
                      ? 0.78
                      : 0.86
                    : a.archetype === 'mogulist'
                      ? 0.84
                      : a.archetype === 'freestyler'
                        ? a.airborne
                          ? 0.68
                          : 0.90
                        : a.archetype === 'beginner'
                          ? 1.04
                          : 1.0;
        const crouchY = clamp(baseCrouch * airTuckMod - mogulFlex - euroFactor * 0.20, 0.54, 1.0);
        const airBoardTweak =
          a.archetype === 'freestyler' && a.airborne
            ? Math.sin(a.id * 1.7 + (a.airTimeSec ?? 0) * 5.0) * 0.34
            : 0;
        // Deep euro-carve adds extra committed inward edge angle on clean high-G carves
        const boardTheta = clamp(theta + Math.sign(theta) * euroFactor * 0.20, -1.12, 1.12);
        const cosBT = Math.cos(boardTheta);
        const sinBT = Math.sin(boardTheta);
        this.vBankUp.copy(this.vUp).multiplyScalar(cosBT).addScaledVector(this.vLeft, sinBT);
        this.vBankLeft.copy(this.vLeft).multiplyScalar(cosBT).addScaledVector(this.vUp, -sinBT);

        const yawOnBoard = (a.stance === 'goofy' ? Math.PI : 0) + pose.boardSlideAngle + airBoardTweak;
        this.qTmp.setFromAxisAngle(this.vBankUp, yawOnBoard);
        this.vTmpA.copy(this.vBankLeft).applyQuaternion(this.qTmp);
        this.vTmpB.copy(this.vFwd).applyQuaternion(this.qTmp);

        if (!isPovSelf) {
          // 1. Lower Body (Legs & Boots) locked to board edge inclination & stance yaw
          this.mSkiR.makeBasis(this.vTmpA, this.vBankUp, this.vTmpB);
          if (scaleBody !== 1.0 || crouchY !== 1.0) {
            this.mSkiR.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
          }
          this.mSkiR.setPosition(pose.x, pose.y, pose.z);
          setGroupMatrix(this.boarderLegsBoots, boardCount, this.mSkiR);

          // 2. Upper Body (Torso) with hip-pinned waist continuity + athletic shoulder counter-alignment
          //    On clean euro-carves, upper body leans deep into the arc; on skidded turns, counter-angulates upright
          const hipY = 0.86 * scaleBody * crouchY;
          const hipWorldX = pose.x + this.vBankUp.x * hipY;
          const hipWorldY = pose.y + this.vBankUp.y * hipY;
          const hipWorldZ = pose.z + this.vBankUp.z * hipY;

          const torsoBankAngle =
            a.state === 'fallen'
              ? boardTheta
              : isCleanEuroCarve
                ? clamp(boardTheta * 1.04, -1.14, 1.14)
                : clamp(boardTheta * 0.72, -0.78, 0.78);
          const cosTT = Math.cos(torsoBankAngle);
          const sinTT = Math.sin(torsoBankAngle);
          this.vTorsoUp.copy(this.vUp).multiplyScalar(cosTT).addScaledVector(this.vLeft, sinTT);
          this.vTorsoLeft.copy(this.vLeft).multiplyScalar(cosTT).addScaledVector(this.vUp, -sinTT);

          // Upper/lower body twist: shoulders open ~20–32% toward downhill nose/turn direction
          const stanceSign = a.stance === 'goofy' ? -1 : 1;
          const shoulderOpenTwist = clamp(
            stanceSign * 0.24 - pose.boardSlideAngle * 0.34 + pose.carveLean * 0.16,
            -0.52,
            0.52,
          );
          const torsoYawOnBoard = yawOnBoard + shoulderOpenTwist;
          this.qTmp.setFromAxisAngle(this.vTorsoUp, torsoYawOnBoard);
          this.vTmpC.copy(this.vTorsoLeft).applyQuaternion(this.qTmp);
          this.vTmpD.copy(this.vFwd).applyQuaternion(this.qTmp);

          this.mTmp.makeBasis(this.vTmpC, this.vTorsoUp, this.vTmpD);
          if (scaleBody !== 1.0 || crouchY !== 1.0) {
            this.mTmp.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
          }
          // Pin local hip joint (0, 0.86, 0) onto exact world hip position -> zero waist gap (< 1e-3)
          this.mTmp.setPosition(
            hipWorldX - this.vTorsoUp.x * hipY,
            hipWorldY - this.vTorsoUp.y * hipY,
            hipWorldZ - this.vTorsoUp.z * hipY,
          );
          setGroupMatrix(this.boarderTorso, boardCount, this.mTmp);

          if (boardCount === 0) {
            this.lastTestBoardTorsoMat.copy(this.mTmp);
            this.lastTestBoardLegsMat.copy(this.mSkiR);
          }

          if (a.archetype === 'patrol' && patrolCrossCount < 16) {
            // Boarders have no rear avalanche pack; fit front (+0.186) & rear (-0.282) crosses flush to torso (±0.19)
            this.mSkiR.makeRotationY(-Math.PI / 2);
            this.mTmp.multiply(this.mSkiR);
            this.mSkiR.makeTranslation(0, 0, 0.038);
            this.mTmp.multiply(this.mSkiR);
            this.mSkiR.makeScale(1, 1, 0.82);
            this.mTmp.multiply(this.mSkiR);
            setGroupMatrix(this.patrolCross, patrolCrossCount++, this.mTmp);
          }

          this.cTmp.setHex(a.jacketColor);
          setGroupColor(this.boarderTorso, boardCount, this.cTmp);

          // 4. Helmet positioned above hip-pinned torso neck collar, looking downhill along travel (+headYaw)
          this.qTmp.setFromAxisAngle(this.vTorsoUp, pose.headYaw);
          const hL = this.vTmpA.copy(this.vTorsoLeft).applyQuaternion(this.qTmp);
          const hF = this.vTmpB.copy(this.vFwd).applyQuaternion(this.qTmp);
          this.mTmp.makeBasis(hL, this.vTorsoUp, hF);
          if (scaleBody !== 1.0) {
            this.mTmp.scale(this.vScale.set(scaleBody, scaleBody, scaleBody));
          }
          const neckHeightAboveHip = (1.32 * crouchY - 0.86 * crouchY) * scaleBody;
          const headBaseOffset = 1.32 * scaleBody;
          this.mTmp.setPosition(
            hipWorldX + this.vTorsoUp.x * (neckHeightAboveHip - headBaseOffset),
            hipWorldY + this.vTorsoUp.y * (neckHeightAboveHip - headBaseOffset),
            hipWorldZ + this.vTorsoUp.z * (neckHeightAboveHip - headBaseOffset),
          );
          setGroupMatrix(this.skierHelmetGoggles, helmetCount, this.mTmp);

          boardCount++;
          helmetCount++;
        }

        // 3. SnowboardDeck stays un-squashed vertically on snow contact point (also visible in 1st-person POV!)
        this.qTmp.setFromAxisAngle(this.vBankUp, yawOnBoard);
        this.vTmpA.copy(this.vBankLeft).applyQuaternion(this.qTmp);
        this.vTmpB.copy(this.vFwd).applyQuaternion(this.qTmp);
        this.mSkiL.makeBasis(this.vTmpA, this.vBankUp, this.vTmpB);
        if (scaleBody !== 1.0) {
          this.mSkiL.scale(this.vScale.set(scaleBody, scaleBody, scaleBody));
        }
        const boardTipNudge = isPovSelf ? 1.28 * scaleBody : 0;
        const boardEdgeLift = (a.airborne ? 0 : Math.abs(sinBT) * 0.11 + (isPovSelf ? 0.04 : 0)) * scaleBody;
        this.mSkiL.setPosition(
          pose.x + this.vFwd.x * boardTipNudge + this.vUp.x * boardEdgeLift,
          pose.y + this.vFwd.y * boardTipNudge + this.vUp.y * boardEdgeLift,
          pose.z + this.vFwd.z * boardTipNudge + this.vUp.z * boardEdgeLift,
        );
        setGroupMatrix(this.snowboardDeck, boardDeckCount, this.mSkiL);
        if (boardDeckCount === 0) {
          this.lastTestBoardDeckMat.copy(this.mSkiL);
        }
        boardDeckCount++;

        // Contact shadow projected cleanly onto underlying snow elevation along board yaw
        this.vLeft.crossVectors(this.vNorm, this.vGroundFwd).normalize();
        this.qTmp.setFromAxisAngle(this.vNorm, yawOnBoard);
        this.vTmpA.copy(this.vLeft).applyQuaternion(this.qTmp);
        this.vTmpB.copy(this.vGroundFwd).applyQuaternion(this.qTmp);
        this.mTmp.makeBasis(this.vTmpA, this.vNorm, this.vTmpB);
        this.mTmp.scale(this.vScale.set(shadowScale * 1.15, shadowScale, shadowScale * 0.92));
        this.mTmp.setPosition(pose.x + this.vNorm.x * 0.04, groundY + this.vNorm.y * 0.04, pose.z + this.vNorm.z * 0.04);
        this.skierShadowMesh.setMatrixAt(shadowCount++, this.mTmp);

        if (this.gazeConesVisible && a.state !== 'queued' && a.state !== 'fallen' && a.state !== 'resting' && a.state !== 'strapping_in') {
          const sightBias = a.stance === 'regular' ? -0.28 : 0.28;
          this.qTmp.setFromAxisAngle(this.vNorm, sightBias);
          this.vTmpA.copy(this.vLeft).applyQuaternion(this.qTmp);
          this.vTmpB.copy(this.vGroundFwd).applyQuaternion(this.qTmp);
          this.mTmp.makeBasis(this.vTmpA, this.vNorm, this.vTmpB);
          if (a.archetype === 'tucker') {
            this.mTmp.scale(this.vScale.set(0.65, 1.0, 1.35));
          }
          this.mTmp.setPosition(pose.x + this.vNorm.x * 0.22, groundY + this.vNorm.y * 0.22, pose.z + this.vNorm.z * 0.22);
          this.gazeConesMesh.setMatrixAt(coneCount, this.mTmp);
          this.cTmp.setHex(a.alertLevel === 2 ? 0xef4444 : a.alertLevel === 1 ? 0xf59e0b : 0x38bdf8);
          this.gazeConesMesh.setColorAt(coneCount, this.cTmp);
          coneCount++;
        }

        continue;
      }

      const baseSkiCrouch =
        a.state === 'resting'
          ? 0.88
          : isPlayerTuck
            ? 0.72
            : a.archetype === 'tucker'
              ? a.speed > 15
                ? 0.72
                : 0.80
              : a.archetype === 'mogulist'
                ? 0.85
                : a.archetype === 'freestyler'
                  ? a.airborne
                    ? 0.68
                    : 0.91
                  : a.archetype === 'beginner'
                    ? 1.04
                    : 1.0;
      const crouchY = clamp(baseSkiCrouch * airTuckMod - mogulFlex, 0.58, 1.0);

      if (!isPovSelf) {
        // 1. Lower Body (Legs & Boots banked sharply into the carve arc)
        this.mTmp.makeBasis(this.vBankLeft, this.vBankUp, this.vFwd);
        if (scaleBody !== 1.0 || crouchY !== 1.0) {
          this.mTmp.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
        }
        this.mTmp.setPosition(pose.x, pose.y, pose.z);
        setGroupMatrix(this.skierPantsBoots, skiBodyCount, this.mTmp);
        if (skiBodyCount === 0) this.lastTestPantsMat.copy(this.mTmp);

        // 2. Upper Body Hip Angulation + Downhill Counter-Rotation (pinned cleanly at hipY)
        const noAngulation = isPlayerTuck || a.archetype === 'beginner' || a.archetype === 'tucker';
        let counterYaw = 0;
        if (a.airborne || a.state === 'fallen') {
          this.vTorsoLeft.copy(this.vBankLeft);
          this.vTorsoUp.copy(this.vBankUp);
          this.vTorsoFwd.copy(this.vFwd);
        } else {
          const angKeep = noAngulation ? 0.90 : 0.58;
          const torsoTheta = theta * angKeep;
          const cosTT = Math.cos(torsoTheta);
          const sinTT = Math.sin(torsoTheta);
          this.vTorsoUp.copy(this.vUp).multiplyScalar(cosTT).addScaledVector(this.vLeft, sinTT);
          this.vTorsoLeft.copy(this.vLeft).multiplyScalar(cosTT).addScaledVector(this.vUp, -sinTT);
          this.vTorsoFwd.copy(this.vFwd);
          counterYaw = noAngulation ? 0 : clamp(-theta * 0.28, -0.24, 0.24);
          if (Math.abs(counterYaw) > 0.005) {
            this.qTmp.setFromAxisAngle(this.vTorsoUp, counterYaw);
            this.vTorsoLeft.applyQuaternion(this.qTmp);
            this.vTorsoFwd.applyQuaternion(this.qTmp);
          }
        }
        const hipY = 0.84 * scaleBody * crouchY;
        const torsoX = pose.x + (this.vBankUp.x - this.vTorsoUp.x) * hipY;
        const torsoY = pose.y + (this.vBankUp.y - this.vTorsoUp.y) * hipY;
        const torsoZ = pose.z + (this.vBankUp.z - this.vTorsoUp.z) * hipY;

        this.mTmp.makeBasis(this.vTorsoLeft, this.vTorsoUp, this.vTorsoFwd);
        if (scaleBody !== 1.0 || crouchY !== 1.0) {
          this.mTmp.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
        }
        this.mTmp.setPosition(torsoX, torsoY, torsoZ);
        setGroupMatrix(this.skierTorso, skiBodyCount, this.mTmp);
        if (skiBodyCount === 0) this.lastTestTorsoMat.copy(this.mTmp);
        if (a.archetype === 'patrol' && patrolCrossCount < 16) {
          setGroupMatrix(this.patrolCross, patrolCrossCount++, this.mTmp);
        }

        this.cTmp.setHex(a.jacketColor);
        setGroupColor(this.skierTorso, skiBodyCount, this.cTmp);

        // 3. Rhythmic Turn-Initiation Pole-Plant Reach
        const plantActive =
          a.state === 'skiing' &&
          !a.airborne &&
          !isPlayerTuck &&
          a.archetype !== 'tucker' &&
          a.archetype !== 'beginner';
        const plantAmp = plantActive
          ? clamp((a.turnFreq > 0.40 || a.speedCheckActive ? 0.95 : 0.52) * (Math.abs(theta) * 0.9 + 0.22), 0, 1.0)
          : 0;
        const plantSignal = Math.cos(a.turnPhase) * plantAmp;
        this.vPoleLeft.copy(this.vTorsoLeft);
        this.vPoleUp.copy(this.vTorsoUp);
        this.vPoleFwd.copy(this.vTorsoFwd);
        if (Math.abs(plantSignal) > 0.02) {
          this.qTmp.setFromAxisAngle(this.vPoleUp, -plantSignal * 0.28);
          this.vPoleLeft.applyQuaternion(this.qTmp);
          this.vPoleFwd.applyQuaternion(this.qTmp);
          this.qTmp.setFromAxisAngle(this.vPoleLeft, Math.abs(plantSignal) * 0.14);
          this.vPoleUp.applyQuaternion(this.qTmp);
          this.vPoleFwd.applyQuaternion(this.qTmp);
        }
        const handY = 0.98 * scaleBody * crouchY;
        const poleX = torsoX + (this.vTorsoUp.x - this.vPoleUp.x) * handY;
        const poleY = torsoY + (this.vTorsoUp.y - this.vPoleUp.y) * handY;
        const poleZ = torsoZ + (this.vTorsoUp.z - this.vPoleUp.z) * handY;
        this.mTmp.makeBasis(this.vPoleLeft, this.vPoleUp, this.vPoleFwd);
        if (scaleBody !== 1.0 || crouchY !== 1.0) {
          this.mTmp.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
        }
        this.mTmp.setPosition(poleX, poleY, poleZ);
        setGroupMatrix(this.skierPoles, skiBodyCount, this.mTmp);
        if (skiBodyCount === 0) this.lastTestPolesMat.copy(this.mTmp);

        // 4. Helmet & Mirrored Goggles anchored to angulated upper torso
        const helmetYaw = pose.headYaw - counterYaw * 0.35;
        if (Math.abs(helmetYaw) > 0.015) {
          this.qTmp.setFromAxisAngle(this.vTorsoUp, helmetYaw);
          const hL = this.vTmpA.copy(this.vTorsoLeft).applyQuaternion(this.qTmp);
          const hF = this.vTmpB.copy(this.vTorsoFwd).applyQuaternion(this.qTmp);
          this.mTmp.makeBasis(hL, this.vTorsoUp, hF);
        } else {
          this.mTmp.makeBasis(this.vTorsoLeft, this.vTorsoUp, this.vTorsoFwd);
        }
        if (scaleBody !== 1.0 || crouchY !== 1.0) {
          this.mTmp.scale(this.vScale.set(scaleBody, scaleBody * crouchY, scaleBody));
        }
        this.mTmp.setPosition(torsoX, torsoY, torsoZ);
        setGroupMatrix(this.skierHelmetGoggles, helmetCount, this.mTmp);
        skiBodyCount++;
        helmetCount++;
      }

      // Left & Right Skis (angled independently for Snowplow wedge & archetype stance widths)
      const w = a.wedgeAngle;
      const airSkiTweak =
        a.archetype === 'freestyler' && a.airborne
          ? Math.sin(a.id * 1.7 + (a.airTimeSec ?? 0) * 5.0) * 0.26
          : 0;
      const skiOffset =
        (a.archetype === 'beginner'
          ? 0.21
          : a.archetype === 'mogulist'
            ? 0.105
            : a.archetype === 'freestyler'
              ? 0.175
              : 0.14) * scaleBody;

      if (w > 0.01 || Math.abs(airSkiTweak) > 0.01) {
        this.qTmp.setFromAxisAngle(this.vBankUp, airSkiTweak - w);
        const sLL = this.vTmpA.copy(this.vBankLeft).applyQuaternion(this.qTmp);
        const sLF = this.vTmpB.copy(this.vFwd).applyQuaternion(this.qTmp);
        this.mSkiL.makeBasis(sLL, this.vBankUp, sLF);

        this.qTmp.setFromAxisAngle(this.vBankUp, airSkiTweak + w);
        const sRL = this.vTmpC.copy(this.vBankLeft).applyQuaternion(this.qTmp);
        const sRF = this.vTmpD.copy(this.vFwd).applyQuaternion(this.qTmp);
        this.mSkiR.makeBasis(sRL, this.vBankUp, sRF);
      } else {
        this.mSkiL.makeBasis(this.vBankLeft, this.vBankUp, this.vFwd);
        this.mSkiR.copy(this.mSkiL);
      }

      if (scaleBody !== 1.0) {
        this.mSkiL.scale(this.vScale.set(scaleBody, scaleBody, scaleBody));
        this.mSkiR.scale(this.vScale.set(scaleBody, scaleBody, scaleBody));
      }

      const tipNudge = isPovSelf ? 1.18 * scaleBody : 0;
      const skiEdgeLift = (a.airborne ? 0 : Math.abs(sinT) * 0.055 + (isPovSelf ? 0.035 : 0)) * scaleBody;
      this.mSkiL.setPosition(
        pose.x + this.vLeft.x * skiOffset + this.vFwd.x * tipNudge + this.vUp.x * skiEdgeLift,
        pose.y + this.vLeft.y * skiOffset + this.vFwd.y * tipNudge + this.vUp.y * skiEdgeLift,
        pose.z + this.vLeft.z * skiOffset + this.vFwd.z * tipNudge + this.vUp.z * skiEdgeLift,
      );
      this.mSkiR.setPosition(
        pose.x - this.vLeft.x * skiOffset + this.vFwd.x * tipNudge + this.vUp.x * skiEdgeLift,
        pose.y - this.vLeft.y * skiOffset + this.vFwd.y * tipNudge + this.vUp.y * skiEdgeLift,
        pose.z - this.vLeft.z * skiOffset + this.vFwd.z * tipNudge + this.vUp.z * skiEdgeLift,
      );

      setGroupMatrix(this.skiBlade, skiBladeCount++, this.mSkiL);
      setGroupMatrix(this.skiBlade, skiBladeCount++, this.mSkiR);

      // Soft contact shadow projected onto underlying snow elevation under skis
      this.vLeft.crossVectors(this.vNorm, this.vGroundFwd).normalize();
      this.mTmp.makeBasis(this.vLeft, this.vNorm, this.vGroundFwd);
      if (shadowScale !== 1.0) this.mTmp.scale(this.vScale.setScalar(shadowScale));
      this.mTmp.setPosition(pose.x + this.vNorm.x * 0.04, groundY + this.vNorm.y * 0.04, pose.z + this.vNorm.z * 0.04);
      this.skierShadowMesh.setMatrixAt(shadowCount++, this.mTmp);

      // Optional 3D 110-deg Vision Gaze Cone projected onto snow plane
      if (this.gazeConesVisible && a.state !== 'queued' && a.state !== 'fallen' && a.state !== 'resting' && a.state !== 'strapping_in') {
        this.mTmp.makeBasis(this.vLeft, this.vNorm, this.vGroundFwd);
        if (a.archetype === 'tucker') {
          this.mTmp.scale(this.vScale.set(0.65, 1.0, 1.35)); // Tucker narrow tunnel vision
        }
        this.mTmp.setPosition(pose.x + this.vNorm.x * 0.22, groundY + this.vNorm.y * 0.22, pose.z + this.vNorm.z * 0.22);
        this.gazeConesMesh.setMatrixAt(coneCount, this.mTmp);

        if (a.alertLevel === 2) {
          this.cTmp.setHex(0xef4444);
        } else if (a.alertLevel === 1) {
          this.cTmp.setHex(0xf59e0b);
        } else {
          this.cTmp.setHex(0x38bdf8);
        }
        this.gazeConesMesh.setColorAt(coneCount, this.cTmp);
        coneCount++;
      }
    }

    this.distantRiders.geometry.setDrawRange(0, distantCount);
    if (distantCount) distantPositions.needsUpdate = true;
    commitGroup(this.skierTorso, skiBodyCount, true);
    commitGroup(this.skierPantsBoots, skiBodyCount);
    commitGroup(this.skierPoles, skiBodyCount);
    commitGroup(this.skiBlade, skiBladeCount);
    commitGroup(this.patrolCross, patrolCrossCount);
    commitGroup(this.boarderTorso, boardCount, true);
    commitGroup(this.boarderLegsBoots, boardCount);
    commitGroup(this.snowboardDeck, boardDeckCount);
    commitGroup(this.skierHelmetGoggles, helmetCount);
    this.skierShadowMesh.count = shadowCount;
    this.skierShadowMesh.instanceMatrix.needsUpdate = true;

    if (this.gazeConesVisible) {
      this.gazeConesMesh.count = coneCount;
      this.gazeConesMesh.instanceMatrix.needsUpdate = true;
      if (this.gazeConesMesh.instanceColor) this.gazeConesMesh.instanceColor.needsUpdate = true;
      this.hadGazeCones = true;
    } else if (this.hadGazeCones) {
      this.gazeConesMesh.count = 0;
      this.hadGazeCones = false;
    }

    // 3. Selected Skier Telemetry Ring (hidden in Follow Cam so close-ups look purely photographic)
    if (showSelectionRing && selectedAgent && selectedAgent.state !== 'queued') {
      const n = sim.getNormalAtInto(selectedPoseX, selectedPoseZ, this.nScratch);
      this.vNorm.set(n.x, n.y, n.z);
      this.selectionRing.visible = true;
      this.selectionRing.position.set(
        selectedPoseX + n.x * 0.26,
        selectedPoseY + n.y * 0.26,
        selectedPoseZ + n.z * 0.26,
      );
      this.selectionRing.quaternion.setFromUnitVectors(this.vUp.set(0, 1, 0), this.vNorm);
    } else {
      this.selectionRing.visible = false;
    }

    // 4. Placed Obstacles (Orange B-Nets & SLOW Signs)
    let netCount = 0;
    let slowCount = 0;
    for (let i = 0; i < sim.obstacles.length; i++) {
      const obs: PlacedObstacle = sim.obstacles[i];
      const oy = sim.getElevationAt(obs.x, obs.z);
      this.mTmp.makeRotationY(obs.yaw);
      this.mTmp.setPosition(obs.x, oy, obs.z);
      if (obs.type === 'safety_net' && netCount < MAX_OBSTACLES) {
        setGroupMatrix(this.safetyNetGroup, netCount++, this.mTmp);
      } else if (obs.type === 'slow_sign' && slowCount < MAX_OBSTACLES) {
        setGroupMatrix(this.slowSignGroup, slowCount++, this.mTmp);
      }
    }
    commitGroup(this.safetyNetGroup, netCount);
    commitGroup(this.slowSignGroup, slowCount);

    // 5. Snowcat Groomer Pose, Headlights & Flashing Amber Strobe Beacon
    if (sim.snowcat.active) {
      this.snowcatObject.visible = true;
      const cat = sim.snowcat;
      const n = sim.getNormalAtInto(cat.x, cat.z, this.nScratch);
      this.vNorm.set(n.x, n.y, n.z);
      const hx = Math.sin(cat.yaw);
      const hz = Math.cos(cat.yaw);
      const dh = hx * n.x + hz * n.z;
      this.vFwd.set(hx - n.x * dh, -n.y * dh, hz - n.z * dh).normalize();
      this.vLeft.crossVectors(this.vNorm, this.vFwd).normalize();
      this.mTmp.makeBasis(this.vLeft, this.vNorm, this.vFwd);
      this.snowcatObject.quaternion.setFromRotationMatrix(this.mTmp);
      this.snowcatObject.position.set(cat.x, cat.y, cat.z);
      for (const spot of this.snowcatHeadlights) {
        spot.intensity = isNight ? 620 : 85;
      }
      const strobePulse = Math.pow(0.5 + 0.5 * Math.sin(sim.simTime * 20.0), 3.0);
      if (this.snowcatBeaconMat) {
        this.snowcatBeaconMat.emissiveIntensity = 0.6 + strobePulse * 3.8;
      }
      if (this.snowcatBeaconLight) {
        this.snowcatBeaconLight.intensity = (isNight ? 36 : 16) * (0.25 + strobePulse * 0.95);
      }
    } else {
      this.snowcatObject.visible = false;
      if (this.snowcatBeaconLight) {
        this.snowcatBeaconLight.intensity = 0;
      }
    }

    // Update chalet & gondola interior warm glow strength between day/night
    for (const wMat of this.chaletWindowMats) {
      wMat.emissiveIntensity = isNight ? 3.2 : 0.32;
    }
    if (this.gondolaWindowMat) {
      this.gondolaWindowMat.color.setHex(isNight ? 0xffdfa8 : 0x6ea4d8);
      this.gondolaWindowMat.emissiveIntensity = isNight ? 1.85 : 0.12;
    }

    if (dirtyTracks) {
      const geo = this.snowTrackMesh.geometry as THREE.BufferGeometry;
      (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aMeta as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aStyle as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aCrossXZ as THREE.BufferAttribute).needsUpdate = true;
    }

    // 6. Backlit Powder Spray Particles
    this.updateSprayParticles(sim, dt, isNight);
  }

  /** Resets all real-time 3D carved ski and snowboard tracks cleanly (e.g. resort swap or all-groomed). */
  public clearRiderEffects(): void {
    this.clearSnowTracks();
    this.sprayLife.fill(0);
    this.sprayAlpha.fill(0);
    this.hasActiveSpray = false;
    (this.sprayPoints.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  public clearSnowTracks(): void {
    this.trackWriteCursor = 0;
    this.trackMeta.fill(-999);
    this.lastTrackAgentRun.fill(-1);
    this.hasTrackAnchor.fill(0);
    const geo = this.snowTrackMesh.geometry as THREE.BufferGeometry;
    const metaAttr = geo.attributes.aMeta as THREE.BufferAttribute | undefined;
    if (metaAttr) metaAttr.needsUpdate = true;
  }

  /** Returns number of active un-expired 3D track segments currently visible at simTime (for telemetry & tests). */
  public getActiveTrackSegmentCount(simTime: number): number {
    let active = 0;
    for (let s = 0; s < MAX_TRACK_SEGMENTS; s++) {
      const birth = this.trackMeta[s * 16];
      if (birth > -100 && simTime - birth >= 0 && simTime - birth < TRACK_LIFETIME_SEC) {
        active++;
      }
    }
    return active;
  }

  /** Inspect buffer capacity, Uint32 indexing status, and latest written track quad width for automated tests. */
  public getTrackSegmentStats(simTime: number): {
    activeCount: number;
    maxSegments: number;
    usesUint32Indices: boolean;
    lastQuadWidth: number;
  } {
    const geo = this.snowTrackMesh.geometry as THREE.BufferGeometry;
    const lastSeg = (this.trackWriteCursor - 1 + MAX_TRACK_SEGMENTS) % MAX_TRACK_SEGMENTS;
    let lastQuadWidth = 0;
    if (this.trackMeta[lastSeg * 16] > -100) {
      const pBase = lastSeg * 12;
      lastQuadWidth = Math.hypot(
        this.trackPos[pBase + 6] - this.trackPos[pBase + 9],
        this.trackPos[pBase + 7] - this.trackPos[pBase + 10],
        this.trackPos[pBase + 8] - this.trackPos[pBase + 11],
      );
    }
    return {
      activeCount: this.getActiveTrackSegmentCount(simTime),
      maxSegments: MAX_TRACK_SEGMENTS,
      usesUint32Indices: geo.getIndex()?.array instanceof Uint32Array,
      lastQuadWidth,
    };
  }

  private computeTrackHalfWidthAndAttack(
    a: SkierAgent,
    travelYaw: number,
    scaleBody: number,
    isBoarder: boolean,
  ): { curHalfW: number; sinAtt: number } {
    if (isBoarder) {
      const attack = wrapAngle(a.yaw + a.boardSlideAngle - travelYaw);
      const sinAtt = Math.sin(attack);
      const absSin = Math.abs(sinAtt);
      const absCos = Math.abs(Math.cos(attack));
      const boardSwathHalfW = (0.72 * absSin + 0.14 * absCos) * scaleBody;
      return { curHalfW: boardSwathHalfW + 0.14 * scaleBody, sinAtt };
    }
    const attack = wrapAngle(a.yaw - travelYaw);
    const sinAtt = Math.sin(attack);
    const absSin = Math.abs(sinAtt);
    const skiStance = (0.14 + 0.36 * Math.sin(a.wedgeAngle)) * scaleBody;
    const skiSweep = (0.74 * absSin + 0.08 + 0.22 * Math.sin(a.wedgeAngle)) * scaleBody;
    return { curHalfW: Math.max(skiStance + 0.16 * scaleBody, skiSweep + 0.14 * scaleBody), sinAtt };
  }

  private recordSnowTrackStep(
    agentIdx: number,
    a: SkierAgent,
    groundY: number,
    scaleBody: number,
    isBoarder: boolean,
    simTime: number,
  ): boolean {
    const canTrack =
      !a.airborne &&
      (a.state === 'skiing' || a.state === 'hesitating' || a.state === 'hockey_stop') &&
      a.speed >= (a.state === 'hockey_stop' ? 0.75 : 1.65);
    if (!canTrack) {
      this.hasTrackAnchor[agentIdx] = 0;
      return false;
    }

    const curRun = a.runsCompleted ?? 0;
    if (curRun !== this.lastTrackAgentRun[agentIdx]) {
      this.hasTrackAnchor[agentIdx] = 0;
      this.lastTrackAgentRun[agentIdx] = curRun;
    }

    const ty = groundY + this.vNorm.y * 0.032;
    const tx = a.x + this.vNorm.x * 0.032;
    const tz = a.z + this.vNorm.z * 0.032;

    if (this.hasTrackAnchor[agentIdx] === 0) {
      const initVx = Math.hypot(a.vx, a.vz) > 0.2 ? a.vx : Math.sin(a.yaw);
      const initVz = Math.hypot(a.vx, a.vz) > 0.2 ? a.vz : Math.cos(a.yaw);
      this.vTmpC.set(initVx, 0, initVz);
      this.vTmpC.addScaledVector(this.vNorm, -this.vTmpC.dot(this.vNorm));
      if (this.vTmpC.lengthSq() < 1e-6) this.vTmpC.copy(this.vFwd);
      else this.vTmpC.normalize();
      this.vTmpD.crossVectors(this.vNorm, this.vTmpC).normalize();
      const tYaw0 = Math.atan2(initVx, initVz);
      const { curHalfW: halfW0 } = this.computeTrackHalfWidthAndAttack(a, tYaw0, scaleBody, isBoarder);
      this.lastTrackX[agentIdx] = tx;
      this.lastTrackY[agentIdx] = ty;
      this.lastTrackZ[agentIdx] = tz;
      this.lastTrackLX[agentIdx] = this.vTmpD.x;
      this.lastTrackLY[agentIdx] = this.vTmpD.y;
      this.lastTrackLZ[agentIdx] = this.vTmpD.z;
      this.lastTrackHalfW[agentIdx] = halfW0;
      this.hasTrackAnchor[agentIdx] = 1;
      return false;
    }

    const px = this.lastTrackX[agentIdx];
    const py = this.lastTrackY[agentIdx];
    const pz = this.lastTrackZ[agentIdx];
    const stepDist = Math.hypot(tx - px, tz - pz);
    const turningOrSliding =
      Math.abs(a.carveLean) > 0.30 || Math.abs(a.boardSlideAngle) > 0.22 || (a.slipIntensity ?? 0) > 0.45;
    const minStep = a.state === 'hockey_stop' ? 0.36 : turningOrSliding ? 0.52 : 0.95;
    if (stepDist < minStep) {
      return false;
    }

    this.vTmpC.set(tx - px, ty - py, tz - pz);
    this.vTmpC.addScaledVector(this.vNorm, -this.vTmpC.dot(this.vNorm));
    if (this.vTmpC.lengthSq() < 1e-6) this.vTmpC.copy(this.vFwd);
    else this.vTmpC.normalize();
    this.vTmpD.crossVectors(this.vNorm, this.vTmpC).normalize();
    const lx = this.vTmpD.x;
    const ly = this.vTmpD.y;
    const lz = this.vTmpD.z;
    const travelYaw = Math.atan2(tx - px, tz - pz);
    const { curHalfW, sinAtt } = this.computeTrackHalfWidthAndAttack(a, travelYaw, scaleBody, isBoarder);

    if (stepDist > 4.8) {
      this.lastTrackX[agentIdx] = tx;
      this.lastTrackY[agentIdx] = ty;
      this.lastTrackZ[agentIdx] = tz;
      this.lastTrackLX[agentIdx] = lx;
      this.lastTrackLY[agentIdx] = ly;
      this.lastTrackLZ[agentIdx] = lz;
      this.lastTrackHalfW[agentIdx] = curHalfW;
      return false;
    }

    const seg = this.trackWriteCursor;
    this.trackWriteCursor = (this.trackWriteCursor + 1) % MAX_TRACK_SEGMENTS;
    const plx = this.lastTrackLX[agentIdx];
    const ply = this.lastTrackLY[agentIdx];
    const plz = this.lastTrackLZ[agentIdx];
    const prevHalfW = this.lastTrackHalfW[agentIdx] > 0.05 ? this.lastTrackHalfW[agentIdx] : curHalfW;

    const pBase = seg * 12;
    this.trackPos[pBase] = px + plx * prevHalfW;
    this.trackPos[pBase + 1] = py + ply * prevHalfW;
    this.trackPos[pBase + 2] = pz + plz * prevHalfW;
    this.trackPos[pBase + 3] = px - plx * prevHalfW;
    this.trackPos[pBase + 4] = py - ply * prevHalfW;
    this.trackPos[pBase + 5] = pz - plz * prevHalfW;
    this.trackPos[pBase + 6] = tx + lx * curHalfW;
    this.trackPos[pBase + 7] = ty + ly * curHalfW;
    this.trackPos[pBase + 8] = tz + lz * curHalfW;
    this.trackPos[pBase + 9] = tx - lx * curHalfW;
    this.trackPos[pBase + 10] = ty - ly * curHalfW;
    this.trackPos[pBase + 11] = tz - lz * curHalfW;

    const uBase = seg * 8;
    this.trackUv[uBase] = prevHalfW;
    this.trackUv[uBase + 1] = 0;
    this.trackUv[uBase + 2] = -prevHalfW;
    this.trackUv[uBase + 3] = 0;
    this.trackUv[uBase + 4] = curHalfW;
    this.trackUv[uBase + 5] = 1;
    this.trackUv[uBase + 6] = -curHalfW;
    this.trackUv[uBase + 7] = 1;

    const cBase = seg * 8;
    this.trackCross[cBase] = plx;
    this.trackCross[cBase + 1] = plz;
    this.trackCross[cBase + 2] = plx;
    this.trackCross[cBase + 3] = plz;
    this.trackCross[cBase + 4] = lx;
    this.trackCross[cBase + 5] = lz;
    this.trackCross[cBase + 6] = lx;
    this.trackCross[cBase + 7] = lz;

    const equip = isBoarder ? 1.0 : 0.0;
    const skid = clamp((a.slipIntensity ?? 0) + (a.state === 'hockey_stop' ? 0.65 : 0), 0, 1.4);
    const styleY = isBoarder ? (a.stance === 'goofy' ? -1.0 : 1.0) : a.wedgeAngle;
    const styleZ = clamp(a.snowPowder ?? 0, 0, 1);
    const styleW = clamp(a.snowIce ?? 0, 0, 1) + (scaleBody < 0.9 ? 2.0 : 0.0);

    const mBase = seg * 16;
    for (let v = 0; v < 4; v++) {
      const mo = mBase + v * 4;
      this.trackMeta[mo] = simTime;
      this.trackMeta[mo + 1] = equip;
      this.trackMeta[mo + 2] = a.carveLean;
      this.trackMeta[mo + 3] = skid;

      this.trackStyle[mo] = sinAtt;
      this.trackStyle[mo + 1] = styleY;
      this.trackStyle[mo + 2] = styleZ;
      this.trackStyle[mo + 3] = styleW;
    }

    this.lastTrackX[agentIdx] = tx;
    this.lastTrackY[agentIdx] = ty;
    this.lastTrackZ[agentIdx] = tz;
    this.lastTrackLX[agentIdx] = lx;
    this.lastTrackLY[agentIdx] = ly;
    this.lastTrackLZ[agentIdx] = lz;
    this.lastTrackHalfW[agentIdx] = curHalfW;
    return true;
  }

  public setRiderCastShadows(enabled: boolean): void {
    if (!this.loaded) return;
    for (let i = 0; i < this.skierTorso.meshes.length; i++) {
      this.skierTorso.meshes[i].castShadow = enabled;
    }
    for (let i = 0; i < this.boarderTorso.meshes.length; i++) {
      this.boarderTorso.meshes[i].castShadow = enabled;
    }
  }

  private updateSprayParticles(sim: SkierSimulation, dt: number, isNight: boolean): void {
    if (sim.sprayQueue.length === 0 && !this.hasActiveSpray) {
      return;
    }

    // Consume new spray impulses queued by skiers
    while (sim.sprayQueue.length > 0) {
      const sp = sim.sprayQueue.pop()!;
      const burst = sp.intensity > 0.85 ? 4 : 3;
      for (let b = 0; b < burst; b++) {
        const idx = this.sprayCursor;
        this.sprayCursor = (this.sprayCursor + 1) % MAX_SPRAY_PARTICLES;
        const p3 = idx * 3;
        const jitterX = (Math.sin(idx * 17.3 + sim.simTime * 3.1) * 0.22);
        const jitterZ = (Math.cos(idx * 23.1 + sim.simTime * 2.7) * 0.22);
        this.sprayPos[p3] = sp.x + jitterX;
        this.sprayPos[p3 + 1] = sp.y + 0.08;
        this.sprayPos[p3 + 2] = sp.z + jitterZ;

        const kind = sp.surfaceKind ?? 'chalk';
        const vyScale = kind === 'powder' ? 1.28 : kind === 'ice' ? 0.60 : kind === 'slush' ? 0.72 : 1.0;
        const lifeScale = kind === 'powder' ? 1.38 : kind === 'ice' ? 0.52 : kind === 'slush' ? 0.78 : 1.0;
        const sizeScale = kind === 'powder' ? 1.32 : kind === 'ice' ? 0.58 : kind === 'slush' ? 0.86 : 1.0;

        this.sprayVel[p3] = sp.vx + jitterX * 1.55;
        this.sprayVel[p3 + 1] = (sp.vy + 0.48 + Math.abs(jitterX) * 0.82) * vyScale;
        this.sprayVel[p3 + 2] = sp.vz + jitterZ * 1.55;

        const maxL = clamp((0.46 + sp.intensity * 0.50) * lifeScale, 0.24, 1.50);
        this.sprayLife[idx] = maxL;
        this.sprayMaxLife[idx] = maxL;
        this.spraySize[idx] = (0.76 + sp.intensity * 0.42) * sizeScale;

        if (isNight) {
          this.sprayCol[p3] = 0.72;
          this.sprayCol[p3 + 1] = 0.80;
          this.sprayCol[p3 + 2] = 0.94;
        } else if (kind === 'ice') {
          // Crisp pale-cyan ice chip glint
          this.sprayCol[p3] = 0.82;
          this.sprayCol[p3 + 1] = 0.94;
          this.sprayCol[p3 + 2] = 1.0;
        } else if (kind === 'slush') {
          // Heavier cool-slate wet spring snow spray
          this.sprayCol[p3] = 0.84;
          this.sprayCol[p3 + 1] = 0.88;
          this.sprayCol[p3 + 2] = 0.92;
        } else {
          // Warm backlit sunlit powder shimmer!
          this.sprayCol[p3] = 1.0;
          this.sprayCol[p3 + 1] = 0.97;
          this.sprayCol[p3 + 2] = 0.92;
        }
      }
    }

    // Integrate active puffs with air drag, billow expansion & smooth alpha fade
    const drag = Math.exp(-dt * 2.1);
    let anyAlive = false;
    for (let i = 0; i < MAX_SPRAY_PARTICLES; i++) {
      if (this.sprayLife[i] <= 0) {
        this.sprayPos[i * 3 + 1] = -999;
        this.sprayAlpha[i] = 0;
        this.spraySize[i] = 0;
        continue;
      }
      this.sprayLife[i] -= dt;
      if (this.sprayLife[i] <= 0) {
        this.sprayPos[i * 3 + 1] = -999;
        this.sprayAlpha[i] = 0;
        this.spraySize[i] = 0;
        continue;
      }
      anyAlive = true;
      const p3 = i * 3;
      this.sprayVel[p3] *= drag;
      this.sprayVel[p3 + 1] = (this.sprayVel[p3 + 1] - 3.6 * dt) * drag;
      this.sprayVel[p3 + 2] *= drag;

      this.sprayPos[p3] += this.sprayVel[p3] * dt;
      this.sprayPos[p3 + 1] += this.sprayVel[p3 + 1] * dt;
      this.sprayPos[p3 + 2] += this.sprayVel[p3 + 2] * dt;

      this.spraySize[i] = Math.min(2.85, this.spraySize[i] + dt * 2.15);
      const lifeFrac = clamp(this.sprayLife[i] / Math.max(0.2, this.sprayMaxLife[i]), 0, 1);
      const fadeIn = clamp((1 - lifeFrac) * 6.5, 0.25, 1.0);
      this.sprayAlpha[i] = lifeFrac * lifeFrac * fadeIn * 0.38;
    }
    this.hasActiveSpray = anyAlive;

    (this.sprayPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayPoints.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayPoints.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayPoints.geometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
  }

  public pickSkierAtNdc(
    ndcX: number,
    ndcY: number,
    camera: THREE.Camera,
    agents: SkierAgent[],
  ): SkierAgent | null {
    this.pickNdc.set(ndcX, ndcY);
    this.pickRaycaster.setFromCamera(this.pickNdc, camera);
    const ray = this.pickRaycaster.ray;

    let best: SkierAgent | null = null;
    let bestDist = Infinity;

    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (a.state === 'queued') continue;
      this.pickSphere.set(a.x, a.y + (a.state === 'riding_lift' ? -0.4 : 0.85), a.z);
      const distToCam = ray.origin.distanceTo(this.pickSphere);
      const pickRadius = clamp(1.2 + distToCam * 0.014, 1.2, 4.8);
      if (ray.distanceSqToPoint(this.pickSphere) <= pickRadius * pickRadius) {
        if (distToCam < bestDist) {
          bestDist = distToCam;
          best = a;
        }
      }
    }
    return best;
  }

  public getFirstSkierBiomechanicsForTest(): {
    torso: THREE.Matrix4;
    pants: THREE.Matrix4;
    poles: THREE.Matrix4;
  } {
    return {
      torso: this.lastTestTorsoMat.clone(),
      pants: this.lastTestPantsMat.clone(),
      poles: this.lastTestPolesMat.clone(),
    };
  }

  public getFirstBoarderBiomechanicsForTest(): {
    torso: THREE.Matrix4;
    legs: THREE.Matrix4;
    deck: THREE.Matrix4;
  } {
    return {
      torso: this.lastTestBoardTorsoMat.clone(),
      legs: this.lastTestBoardLegsMat.clone(),
      deck: this.lastTestBoardDeckMat.clone(),
    };
  }

  public getRfidGateOpenAngleForTest(): number {
    return this.lastRfidGateOpenRad;
  }
}

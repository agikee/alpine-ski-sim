import * as THREE from 'three';
import { STATION_DECK } from '../sim/SlopeContacts.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface ProceduralDioramaKit {
  pineMeshGeo: THREE.BufferGeometry;
  pineMeshMat: THREE.MeshStandardMaterial;
  birchMeshGeo: THREE.BufferGeometry;
  birchMeshMat: THREE.MeshStandardMaterial;
  firMeshGeo: THREE.BufferGeometry;
  firMeshMat: THREE.MeshStandardMaterial;
  rockMeshGeo: THREE.BufferGeometry;
  rockMeshMat: THREE.MeshStandardMaterial;
  skierTorso: THREE.Mesh[];
  skierPantsBoots: THREE.Mesh[];
  skierHelmetGoggles: THREE.Mesh[];
  skierPoles: THREE.Mesh[];
  skiBlade: THREE.Mesh[];
  patrolCross: THREE.Mesh[];
  boarderTorso: THREE.Mesh[];
  boarderLegsBoots: THREE.Mesh[];
  snowboardDeck: THREE.Mesh[];
  liftTerminal: THREE.Group;
  liftPylon: THREE.Mesh[];
  chair6Pack: THREE.Mesh[];
  gondolaCabin: THREE.Mesh[];
  gondolaWindowMat: THREE.MeshLambertMaterial;
  chalet: THREE.Group;
  chaletWindowMats: THREE.MeshLambertMaterial[];
  rfidGate: THREE.Mesh[];
  rfidArm: THREE.Mesh[];
  pisteMarker: THREE.Mesh[];
  safetyNet: THREE.Mesh[];
  slowSign: THREE.Mesh[];
  snowGun: THREE.Mesh[];
  trailSignpost: THREE.Mesh[];
  skiRack: THREE.Mesh[];
  snowcat: THREE.Group;
  snowcatBeaconMat: THREE.MeshLambertMaterial;
}

/** Ensures uniform non-indexed BufferGeometry attributes (position, normal, color) before merging. */
function prepPart(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  if (g.attributes.uv) g.deleteAttribute('uv');
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge procedural diorama geometry parts');
  }
  merged.computeBoundingSphere();
  return merged;
}

function makeTransformedPart(
  geo: THREE.BufferGeometry,
  hex: number,
  tx = 0,
  ty = 0,
  tz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  if (rx !== 0) geo.rotateX(rx);
  if (ry !== 0) geo.rotateY(ry);
  if (rz !== 0) geo.rotateZ(rz);
  if (tx !== 0 || ty !== 0 || tz !== 0) geo.translate(tx, ty, tz);
  return prepPart(geo, hex);
}

function prepPartVerticalAO(
  geo: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number,
  minY: number,
  maxY: number,
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  if (g.attributes.uv) g.deleteAttribute('uv');
  const pos = g.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const cBot = new THREE.Color(bottomHex);
  const cTop = new THREE.Color(topHex);
  const cOut = new THREE.Color();
  const span = Math.max(1e-4, maxY - minY);
  for (let i = 0; i < count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - minY) / span));
    cOut.copy(cBot).lerp(cTop, t);
    colors[i * 3] = cOut.r;
    colors[i * 3 + 1] = cOut.g;
    colors[i * 3 + 2] = cOut.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function makeTransformedAoPart(
  geo: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number,
  minY: number,
  maxY: number,
  tx = 0,
  ty = 0,
  tz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  if (rx !== 0) geo.rotateX(rx);
  if (ry !== 0) geo.rotateY(ry);
  if (rz !== 0) geo.rotateZ(rz);
  if (tx !== 0 || ty !== 0 || tz !== 0) geo.translate(tx, ty, tz);
  return prepPartVerticalAO(geo, bottomHex, topHex, minY, maxY);
}

/**
 * Sculpted evergreen bough cone with natural radial bough scalloping and snow-laden outer branch droop
 * so subalpine pines & spire firs read like living alpine conifers instead of rigid geometric cones.
 */
function makeOrganicBoughCone(
  radius: number,
  height: number,
  radialSegments: number,
  seed: number,
  droopFrac = 0.12,
): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(radius, height, radialSegments, 1, false);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    // Modulate only the outer bottom bough skirt ring (preserve apex & base center)
    if (y < 0 && r > radius * 0.25) {
      const ang = Math.atan2(z, x);
      const lobe = 0.13 * Math.cos(ang * 3 + seed) + 0.08 * Math.sin(ang * 5 - seed * 1.7);
      const scale = 1 + lobe;
      const droop = -height * droopFrac * Math.max(-0.35, lobe + 0.05);
      pos.setXYZ(i, x * scale, y + droop, z * scale);
    }
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/**
 * 5-tier ambient-occluded subalpine spruce with scalloped drooping boughs & snow-drift base skirt (zero alpha overdraw).
 */
export function buildLowPolyPineAsset(): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
} {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Grounded flared snow-drift collar (extends below y=0 on steep bowls) + tapered bark trunk
  parts.push(
    makeTransformedAoPart(new THREE.ConeGeometry(1.22, 0.64, 9), 0xd5e2f0, 0xf2f7fc, -0.18, 0.46, 0, 0.14, 0),
  );
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 2.05, 7), 0x4b3120, 0, 0.96, 0));

  // 2. Five staggered organically scalloped evergreen bough whorls with winter pine AO + snow-draped mantles
  const tiers = [
    { baseY: 1.25, radius: 1.94, height: 2.18, botHex: 0x183d2e, topHex: 0x306a4e },
    { baseY: 2.34, radius: 1.60, height: 2.00, botHex: 0x1b4534, topHex: 0x357355 },
    { baseY: 3.40, radius: 1.28, height: 1.84, botHex: 0x1e4c3a, topHex: 0x3a7c5c },
    { baseY: 4.44, radius: 0.96, height: 1.68, botHex: 0x225440, topHex: 0x408563 },
    { baseY: 5.40, radius: 0.65, height: 1.54, botHex: 0x265d47, topHex: 0x48906b },
  ];

  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    const rotY = i * 0.78;
    const seed = i * 1.93 + 0.4;
    const cone = makeOrganicBoughCone(t.radius, t.height, 10, seed, 0.11);
    parts.push(
      makeTransformedAoPart(
        cone,
        t.botHex,
        t.topHex,
        t.baseY - 0.15,
        t.baseY + t.height,
        0,
        t.baseY + t.height * 0.5,
        0,
        0,
        rotY,
        0,
      ),
    );

    // Scalloped snow mantle drapes naturally over the upper 58% of every evergreen bough whorl
    const snowH = t.height * 0.58;
    const snowR = t.radius * 0.66;
    const snowCenterY = t.baseY + t.height * 0.75;
    const cap = makeOrganicBoughCone(snowR, snowH, 10, seed + 0.15, 0.09);
    parts.push(
      makeTransformedAoPart(
        cap,
        0xd4e2f2,
        0xf8fbff,
        snowCenterY - snowH * 0.5,
        snowCenterY + snowH * 0.5,
        0.015 * (i % 2 === 0 ? 1 : -1),
        snowCenterY,
        0.014,
        0.012,
        rotY,
        0,
      ),
    );
  }

  return {
    geometry: mergeParts(parts),
    material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.0 }),
  };
}

/**
 * Pale Hokkaido Shirakaba / subalpine winter silver birch with grounded snow-drift base,
 * asymmetric birch-bark lenticel patches, forked silver limbs & soft rime-frosted twig canopy clouds.
 */
export function buildSnowBirchAsset(): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
} {
  const parts: THREE.BufferGeometry[] = [];
  // Rooted snow-drift base mound (sunk slightly below y=0 so birches stay grounded on steep bowls)
  parts.push(
    makeTransformedAoPart(new THREE.ConeGeometry(0.98, 0.56, 8), 0xcfddec, 0xf4f8fd, -0.14, 0.42, 0, 0.14, 0),
  );
  // Tapered warm silver-white birch trunk with natural asymmetric charcoal bark knots (not zebra rings)
  parts.push(
    makeTransformedAoPart(new THREE.CylinderGeometry(0.068, 0.20, 4.45, 7), 0xd8dfe8, 0xf5f7fa, 0.0, 4.45, 0, 2.08, 0),
  );
  parts.push(makeTransformedPart(new THREE.BoxGeometry(0.11, 0.14, 0.07), 0x2c3543, 0.13, 0.88, 0.06, 0, 0.4, 0));
  parts.push(makeTransformedPart(new THREE.BoxGeometry(0.10, 0.11, 0.06), 0x2c3543, -0.11, 1.72, -0.05, 0, -0.5, 0));
  parts.push(makeTransformedPart(new THREE.BoxGeometry(0.09, 0.10, 0.06), 0x364152, 0.07, 2.58, -0.07, 0, 0.9, 0));
  parts.push(makeTransformedPart(new THREE.BoxGeometry(0.08, 0.08, 0.05), 0x3e4a5c, -0.06, 3.32, 0.06, 0, -0.3, 0));

  // Graceful multi-forked silver-birch primary limbs & finer upper crown twigs
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.028, 0.072, 2.30, 6), 0xe8eef5, 0.52, 3.72, 0.22, 0.18, 0, -0.46));
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.028, 0.070, 2.20, 6), 0xe8eef5, -0.48, 3.62, -0.20, -0.18, 0, 0.44));
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.024, 0.060, 2.05, 6), 0xecf1f7, -0.18, 4.22, 0.46, 0.42, 0, 0.16));
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.024, 0.060, 1.95, 6), 0xecf1f7, 0.20, 4.30, -0.44, -0.40, 0, -0.18));
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.018, 0.045, 1.50, 5), 0xd8dfe8, 0.24, 4.86, 0.16, 0.15, 0, -0.28));
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.018, 0.045, 1.45, 5), 0xd8dfe8, -0.22, 4.90, -0.15, -0.15, 0, 0.26));

  // Soft winter-birch rime-frosted crown tufts (detail=1 avoids sharp rock-like polyhedra; subtle warm-taupe twig shadow into crisp snow crest)
  const addFrostCluster = (
    radius: number,
    scaleY: number,
    x: number,
    y: number,
    z: number,
    rotY: number,
    lowHex: number,
    highHex: number,
  ) => {
    const g = new THREE.IcosahedronGeometry(radius, 1);
    g.scale(1.06, scaleY, 0.96);
    parts.push(
      makeTransformedAoPart(
        g,
        lowHex,
        highHex,
        y - radius * scaleY,
        y + radius * scaleY,
        x,
        y,
        z,
        0,
        rotY,
        0,
      ),
    );
  };

  // Lower-mid limb tip frost clouds (organic airy spacing so pale birch forks read cleanly)
  addFrostCluster(0.72, 0.68, 0.84, 3.96, 0.34, 0.3, 0xbec7d4, 0xf4f8fc);
  addFrostCluster(0.68, 0.66, -0.80, 3.82, -0.32, 1.1, 0xbec7d4, 0xf4f8fc);
  addFrostCluster(0.66, 0.68, -0.30, 4.42, 0.72, 2.0, 0xc5cedb, 0xf6fafe);
  addFrostCluster(0.62, 0.68, 0.32, 4.48, -0.68, 2.8, 0xc5cedb, 0xf6fafe);
  // Mid-upper snow-flocked secondary canopy
  addFrostCluster(0.60, 0.72, 0.50, 4.92, -0.14, 0.7, 0xcdd5e2, 0xf8fbff);
  addFrostCluster(0.58, 0.72, -0.48, 4.84, 0.22, 1.9, 0xcdd5e2, 0xf8fbff);
  // Crown crest frost puffs (maintains >5.5m natural winter birch height)
  addFrostCluster(0.62, 0.74, 0.18, 5.30, 0.14, 0.4, 0xd4dce8, 0xfafdff);
  addFrostCluster(0.58, 0.74, -0.18, 5.24, -0.12, 1.5, 0xd4dce8, 0xfafdff);
  addFrostCluster(0.50, 0.78, 0.0, 5.66, 0.02, 2.4, 0xdce4ef, 0xffffff);

  return {
    geometry: mergeParts(parts),
    material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 }),
  };
}

/**
 * Narrow high-altitude Subalpine Spire Fir (7 scalloped wind-sculpted needle whorls + rime snow pillows).
 */
export function buildSubalpineFirAsset(): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
} {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(
    makeTransformedAoPart(new THREE.ConeGeometry(0.96, 0.60, 8), 0xd4e1ef, 0xf2f7fc, -0.16, 0.44, 0, 0.14, 0),
  );
  parts.push(makeTransformedPart(new THREE.CylinderGeometry(0.11, 0.21, 2.25, 6), 0x492f1e, 0, 1.0, 0));

  for (let i = 0; i < 7; i++) {
    const frac = i / 6;
    const baseY = 1.42 + frac * 5.05;
    const h = 1.62 - frac * 0.40;
    const r = 1.24 - frac * 0.86;
    const rotY = i * 0.97;
    const seed = i * 2.17 + 1.1;
    parts.push(
      makeTransformedAoPart(
        makeOrganicBoughCone(r, h, 9, seed, 0.13),
        0x173a2c,
        0x326c50,
        baseY - 0.12,
        baseY + h,
        0,
        baseY + h * 0.5,
        0,
        0,
        rotY,
        0,
      ),
    );
    const capH = h * 0.60;
    const capR = r * 0.68;
    const capCenterY = baseY + h * 0.74;
    parts.push(
      makeTransformedAoPart(
        makeOrganicBoughCone(capR, capH, 9, seed + 0.18, 0.10),
        0xd4e2f2,
        0xf9fcff,
        capCenterY - capH * 0.5,
        capCenterY + capH * 0.5,
        0.014 * (i % 2 === 0 ? 1 : -1),
        capCenterY,
        0.012,
        0.01,
        rotY,
        0,
      ),
    );
  }

  return {
    geometry: mergeParts(parts),
    material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.0 }),
  };
}

/**
 * Faceted craggy granite outcrop cluster with sculpted wind-drifted snow pillows crowning upper faces.
 */
export function buildAlpineRockAsset(): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
} {
  const parts: THREE.BufferGeometry[] = [];

  // Wind-drifted snow apron collar anchoring the granite outcrop cleanly on steep slopes
  parts.push(
    makeTransformedAoPart(new THREE.ConeGeometry(2.12, 0.70, 10), 0xcbd9ea, 0xf2f7fc, -0.35, 0.35, 0.02, 0.0, 0.02),
  );

  const mainSlab = new THREE.DodecahedronGeometry(1.38, 0);
  mainSlab.scale(1.25, 0.94, 0.96);
  parts.push(makeTransformedAoPart(mainSlab, 0x2c3544, 0x627082, -1.0, 1.3, 0, 0.34, 0, 0.14, 0.35, -0.10));

  const shoulder = new THREE.IcosahedronGeometry(0.95, 0);
  shoulder.scale(1.12, 0.84, 0.90);
  parts.push(makeTransformedAoPart(shoulder, 0x354050, 0x6f7e91, -0.75, 0.85, 0.85, 0.20, 0.36, -0.18, 0.9, 0.22));

  const buttress = new THREE.DodecahedronGeometry(0.88, 0);
  buttress.scale(0.88, 1.12, 0.94);
  parts.push(makeTransformedAoPart(buttress, 0x242c38, 0x556274, -0.85, 0.95, -0.78, 0.28, -0.32, 0.22, -0.65, 0.16));

  // Wind-sculpted snow pillows seated flush into upper granite ledges (organic wind-drifted cap without hover)
  const mainSnowCap = new THREE.IcosahedronGeometry(1.12, 1);
  mainSnowCap.scale(1.14, 0.28, 0.86);
  parts.push(makeTransformedAoPart(mainSnowCap, 0xcad9ec, 0xf7fbff, 0.92, 1.50, -0.02, 1.18, 0.03, 0.14, 0.35, -0.09));

  const shoulderSnowCap = new THREE.IcosahedronGeometry(0.74, 1);
  shoulderSnowCap.scale(1.04, 0.24, 0.82);
  parts.push(makeTransformedAoPart(shoulderSnowCap, 0xcad9ec, 0xf6fafe, 0.54, 0.94, 0.84, 0.70, 0.35, -0.15, 0.9, 0.18));

  return {
    geometry: mergeParts(parts),
    material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 }),
  };
}

function buildSingleLambertMesh(geometry: THREE.BufferGeometry): THREE.Mesh[] {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  return [new THREE.Mesh(geometry, mat)];
}

/** Minimalist expressive alpine skier (+Z forward, y=0 at snow contact). */
function buildSkierMeshes() {
  // Torso (neutral light base so instanceColor jackets remain vivid & crisp)
  const torsoParts = [
    // Shell jacket core (hips around y=0.88, shoulders y=1.34) + insulated stand-up collar/neck gaiter
    makeTransformedPart(new THREE.CapsuleGeometry(0.18, 0.36, 4, 8), 0xffffff, 0, 1.12, -0.02, 0.14, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.088, 0.102, 0.12, 8), 0x334155, 0, 1.40, 0.02, 0.10, 0, 0),
    // Smooth rounded shoulder cap spanning cleanly into left (+X) and right (-X) arm sockets
    makeTransformedPart(new THREE.CapsuleGeometry(0.096, 0.30, 4, 8), 0xf8fafc, 0, 1.30, 0.035, 0.12, 0, Math.PI / 2),
    // Sculpted alpine freeride avalanche pack + shoulder harness straps + top-lid pocket & reflective strip
    makeTransformedPart(new THREE.CapsuleGeometry(0.105, 0.18, 4, 8), 0x334155, 0, 1.14, -0.165, 0.14, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.17, 0.055, 0.09), 0xe2e8f0, 0, 1.27, -0.175, 0.14, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.12, 0.028, 0.03), 0x94a3b8, 0, 1.10, -0.265, 0.14, 0, 0),
    // Pack shoulder straps wrapping over shoulders so pack looks anchored to jacket in Chase cam
    makeTransformedPart(new THREE.BoxGeometry(0.044, 0.16, 0.19), 0x1e293b, 0.105, 1.32, -0.03, 0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.044, 0.16, 0.19), 0x1e293b, -0.105, 1.32, -0.03, 0.12, 0, 0),
    // Left & Right upper/forearms angling cleanly from shoulders (x=±0.21, y=1.28) to mittens (x=±0.29, y=0.96, z=+0.26)
    makeTransformedPart(new THREE.CapsuleGeometry(0.064, 0.33, 3, 6), 0xf1f5f9, 0.242, 1.13, 0.125, -0.62, 0, 0.18),
    makeTransformedPart(new THREE.CapsuleGeometry(0.064, 0.33, 3, 6), 0xf1f5f9, -0.242, 1.13, 0.125, -0.62, 0, -0.18),
    // Mittens seated flush on wrists & pole grips
    makeTransformedPart(new THREE.SphereGeometry(0.065, 6, 5), 0x94a3b8, 0.30, 0.96, 0.27),
    makeTransformedPart(new THREE.SphereGeometry(0.065, 6, 5), 0x94a3b8, -0.30, 0.96, 0.27),
  ];

  // Pants & alpine boots (grounded around x = ±0.14 with smooth rounded hip pelvis eliminating waist gap)
  const pantsParts = [
    makeTransformedPart(new THREE.CapsuleGeometry(0.115, 0.16, 4, 8), 0x1e293b, 0, 0.80, -0.04, 0, 0, Math.PI / 2),
    makeTransformedPart(new THREE.CapsuleGeometry(0.082, 0.32, 3, 6), 0x1e293b, 0.14, 0.64, -0.02, -0.18, 0, 0),
    makeTransformedPart(new THREE.CapsuleGeometry(0.082, 0.32, 3, 6), 0x1e293b, -0.14, 0.64, -0.02, -0.18, 0, 0),
    makeTransformedPart(new THREE.CapsuleGeometry(0.075, 0.30, 3, 6), 0x1e293b, 0.14, 0.34, 0.04, 0.16, 0, 0),
    makeTransformedPart(new THREE.CapsuleGeometry(0.075, 0.30, 3, 6), 0x1e293b, -0.14, 0.34, 0.04, 0.16, 0, 0),
    // Molded ski boots
    makeTransformedPart(new THREE.BoxGeometry(0.11, 0.15, 0.28), 0x0f172a, 0.14, 0.11, 0.04),
    makeTransformedPart(new THREE.BoxGeometry(0.11, 0.15, 0.28), 0x0f172a, -0.14, 0.11, 0.04),
    makeTransformedPart(new THREE.BoxGeometry(0.115, 0.04, 0.08), 0x38bdf8, 0.14, 0.15, 0.10),
    makeTransformedPart(new THREE.BoxGeometry(0.115, 0.04, 0.08), 0x38bdf8, -0.14, 0.15, 0.10),
  ];

  // Shared Helmet + Mirrored Amber Goggles (y=1.56, facing +Z)
  const helmetParts = [
    makeTransformedPart(new THREE.SphereGeometry(0.145, 10, 8), 0xf8fafc, 0, 1.56, 0.04),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.075, 0.09), 0xf59e0b, 0, 1.56, 0.14),
    makeTransformedPart(new THREE.BoxGeometry(0.26, 0.055, 0.22), 0x1e293b, 0, 1.56, 0.02),
  ];

  // Coaxial ski poles built in local vertical shaft space before rotating/translating so grips, powder baskets & tips are 100% centered on each shaft
  // Note: rotateX(+0.62) tilts +Y top forward (+Z) into the mittens (x=±0.30, y=0.96, z=+0.27) and -Y tip backward (-Z) behind boots.
  const makeCoaxialPole = (side: 1 | -1): THREE.BufferGeometry[] => {
    const rx = 0.62;
    const rz = side * -0.04;
    const cx = side * 0.31;
    const cy = 0.56;
    const cz = -0.02;
    const buildLocal = (geo: THREE.BufferGeometry, hex: number, localY: number): THREE.BufferGeometry => {
      geo.translate(0, localY, 0);
      return makeTransformedPart(geo, hex, cx, cy, cz, rx, 0, rz);
    };
    return [
      // Tapered brushed-aluminum shaft
      buildLocal(new THREE.CylinderGeometry(0.012, 0.009, 1.05, 6), 0xcbd5e1, 0),
      // Ergonomic black rubber grip seated directly inside mittens (+0.45 along shaft)
      buildLocal(new THREE.CylinderGeometry(0.023, 0.020, 0.15, 8), 0x0f172a, 0.45),
      // Centered powder basket + steel collar + carbide tip near bottom of shaft (-0.42..-0.52)
      buildLocal(new THREE.CylinderGeometry(0.046, 0.042, 0.018, 10), 0x0f172a, -0.42),
      buildLocal(new THREE.CylinderGeometry(0.016, 0.012, 0.045, 6), 0x475569, -0.45),
    ];
  };
  const poleParts = [...makeCoaxialPole(1), ...makeCoaxialPole(-1)];

  // Single Alpine Carving Ski (centered X=0, seamless curved upturned cobalt shovel tip at +Z, racing stripe & binding plate)
  const skiParts = [
    makeTransformedPart(new THREE.BoxGeometry(0.105, 0.030, 1.44), 0x0f172a, 0, 0.020, -0.02),
    makeTransformedPart(new THREE.BoxGeometry(0.054, 0.033, 1.02), 0x38bdf8, 0, 0.022, 0.19),
    // Seamless upturned shovel ramp + flush rounded tip cap (+Z) & slight rounded tail (-Z)
    makeTransformedPart(new THREE.BoxGeometry(0.105, 0.028, 0.16), 0x38bdf8, 0, 0.044, 0.75, -0.34, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.0525, 0.0525, 0.028, 10), 0x38bdf8, 0, 0.071, 0.825, -0.34, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.0525, 0.0525, 0.028, 10), 0x1e293b, 0, 0.026, -0.74, 0.16, 0, 0),
    // Alpine ski binding toe/heel track
    makeTransformedPart(new THREE.BoxGeometry(0.092, 0.044, 0.28), 0x475569, 0, 0.046, -0.04),
  ];

  // Signature Ski Patrol crisp white chest & avalanche-pack medical cross emblem
  const patrolCrossParts = [
    makeTransformedPart(new THREE.BoxGeometry(0.062, 0.19, 0.028), 0xffffff, 0, 1.15, 0.186),
    makeTransformedPart(new THREE.BoxGeometry(0.19, 0.062, 0.028), 0xffffff, 0, 1.15, 0.186),
    makeTransformedPart(new THREE.BoxGeometry(0.052, 0.165, 0.028), 0xffffff, 0, 1.14, -0.288, 0.14, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.165, 0.052, 0.028), 0xffffff, 0, 1.14, -0.288, 0.14, 0, 0),
  ];

  return {
    skierTorso: buildSingleLambertMesh(mergeParts(torsoParts)),
    skierPantsBoots: buildSingleLambertMesh(mergeParts(pantsParts)),
    skierHelmetGoggles: buildSingleLambertMesh(mergeParts(helmetParts)),
    skierPoles: buildSingleLambertMesh(mergeParts(poleParts)),
    skiBlade: buildSingleLambertMesh(mergeParts(skiParts)),
    patrolCross: buildSingleLambertMesh(mergeParts(patrolCrossParts)),
  };
}

/**
 * Expressive sideways snowboarder: +Z is board nose/downslope, -X is toeside chest facing direction.
 * Zero poles; wider twin-tip deck + angled duck-stance boots + balanced front/rear arms.
 */
function buildBoarderMeshes() {
  const torsoParts = [
    // Relaxed freeride shell aligned side-on (torso oriented toward -X toeside)
    makeTransformedPart(new THREE.CapsuleGeometry(0.185, 0.36, 4, 8), 0xffffff, 0, 1.12, 0.0, 0, 0, -0.10),
    // Smooth rounded shoulder yoke spanning along +Z (lead shoulder) to -Z (back shoulder)
    makeTransformedPart(new THREE.CapsuleGeometry(0.09, 0.26, 4, 8), 0xf8fafc, -0.02, 1.32, 0.0, Math.PI / 2, 0, 0),
    // Athletic relaxed lead balance arm from shoulder (z=+0.21, y=1.31) out over nose (z=+0.42, y=1.02)
    makeTransformedPart(new THREE.CapsuleGeometry(0.062, 0.36, 3, 6), 0xf1f5f9, -0.05, 1.17, 0.315, -0.58, 0, -0.14),
    // Trailing balance arm from shoulder (z=-0.21, y=1.31) out over tail (z=-0.42, y=1.02)
    makeTransformedPart(new THREE.CapsuleGeometry(0.062, 0.36, 3, 6), 0xf1f5f9, 0.03, 1.17, -0.315, 0.58, 0, 0.10),
    // Dark snow mittens seated flush on the wrists
    makeTransformedPart(new THREE.SphereGeometry(0.066, 6, 5), 0x94a3b8, -0.09, 1.02, 0.42),
    makeTransformedPart(new THREE.SphereGeometry(0.066, 6, 5), 0x94a3b8, 0.06, 1.02, -0.42),
  ];

  const legsParts = [
    // Smooth rounded snowboard-pants hip/pelvis seat connecting torso cleanly into both thighs
    makeTransformedPart(new THREE.CapsuleGeometry(0.115, 0.15, 4, 8), 0x1e293b, 0.0, 0.80, 0.0, Math.PI / 2, 0, 0),
    // Athletic A-frame freeride thighs angling outward from hips (z=±0.12) to knees (z=±0.24)
    makeTransformedPart(new THREE.CapsuleGeometry(0.088, 0.34, 3, 6), 0x1e293b, -0.02, 0.65, 0.175, -0.34, 0, 0),
    makeTransformedPart(new THREE.CapsuleGeometry(0.088, 0.34, 3, 6), 0x1e293b, 0.02, 0.65, -0.175, 0.34, 0, 0),
    // Shins dropping cleanly from knees (z=±0.24) straight into angled bindings (z=±0.27)
    makeTransformedPart(new THREE.CapsuleGeometry(0.082, 0.30, 3, 6), 0x1e293b, -0.03, 0.33, 0.255, -0.08, 0, 0),
    makeTransformedPart(new THREE.CapsuleGeometry(0.082, 0.30, 3, 6), 0x1e293b, 0.03, 0.33, -0.255, 0.08, 0, 0),
    // Boots mounted orthogonally across board width (toes pointing toward -X)
    makeTransformedPart(new THREE.BoxGeometry(0.26, 0.15, 0.12), 0x0f172a, -0.03, 0.11, 0.27, 0, 0.22, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.26, 0.15, 0.12), 0x0f172a, -0.03, 0.11, -0.27, 0, -0.18, 0),
  ];

  // Sleek twin-tip freeride snowboard: brushed steel edge rails, seamless flush-matched upturned nose/tail,
  // alpine-sky center racing stripe & low-profile duck-stance bindings with brushed aluminum discs.
  const deckParts = [
    makeTransformedPart(new THREE.BoxGeometry(0.284, 0.014, 1.22), 0xcbd5e1, 0, 0.016, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.276, 0.030, 1.24), 0x1e293b, 0, 0.024, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.088, 0.033, 1.22), 0x38bdf8, 0, 0.025, 0),
    // Seamless flush-matched upturned twin-tip nose (+Z) and tail (-Z) (diameter 0.276 matches deck width exactly)
    makeTransformedPart(new THREE.CylinderGeometry(0.138, 0.138, 0.026, 14), 0x1e293b, 0, 0.046, 0.615, -0.26, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.138, 0.138, 0.026, 14), 0x1e293b, 0, 0.046, -0.615, 0.26, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.106, 0.106, 0.029, 14), 0xf97316, 0, 0.050, 0.635, -0.26, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.106, 0.106, 0.029, 14), 0xf97316, 0, 0.050, -0.635, 0.26, 0, 0),
    // Low-profile duck-stance freeride bindings aligned to boot angles (+13 deg / -10 deg)
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.022, 0.13), 0x111827, 0, 0.042, 0.27, 0, 0.22, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.022, 0.13), 0x111827, 0, 0.042, -0.27, 0, -0.18, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.046, 0.046, 0.026, 10), 0x94a3b8, 0, 0.045, 0.27),
    makeTransformedPart(new THREE.CylinderGeometry(0.046, 0.046, 0.026, 10), 0x94a3b8, 0, 0.045, -0.27),
    makeTransformedPart(new THREE.BoxGeometry(0.19, 0.022, 0.036), 0xf59e0b, -0.01, 0.056, 0.27, 0, 0.22, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.19, 0.022, 0.036), 0xf59e0b, -0.01, 0.056, -0.27, 0, -0.18, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.032, 0.16, 0.125), 0x0f172a, 0.095, 0.115, 0.27, 0, 0.22, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.032, 0.16, 0.125), 0x0f172a, 0.095, 0.115, -0.27, 0, -0.18, 0),
  ];

  return {
    boarderTorso: buildSingleLambertMesh(mergeParts(torsoParts)),
    boarderLegsBoots: buildSingleLambertMesh(mergeParts(legsParts)),
    snowboardDeck: buildSingleLambertMesh(mergeParts(deckParts)),
  };
}

/** Crisp architectural lift terminal, pylons, 6-pack chairs, chalets, props & snowcat. */
function buildStructures() {
  // 1. Lift Station Terminal (bullwheel guide frame at y=3.45 + operator booth & drive housing)
  const termGroup = new THREE.Group();
  const termMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const termParts = [
    // Deep concrete foundation skirt + snow-drift apron keep station deck anchored on sloped terrain while preserving deck top at y=0.955.
    makeTransformedPart(new THREE.BoxGeometry(STATION_DECK.width, 3.95, STATION_DECK.depth), 0x94a3b8, 0, -1.02, 0),
    makeTransformedAoPart(new THREE.BoxGeometry(STATION_DECK.width + 1.1, 0.42, STATION_DECK.depth + 1.1), 0xcfddec, 0xf2f7fc, -0.21, 0.21, 0, 0.04, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.15, 3.85, 1.5), 0x334155, -3.2, 2.25, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.15, 3.85, 1.5), 0x334155, 3.2, 2.25, 0),
    // Galvanized support column collars, base plates & diagonal steel truss bracing
    makeTransformedPart(new THREE.BoxGeometry(1.32, 0.34, 1.66), 0x64748b, -3.2, 1.12, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.32, 0.34, 1.66), 0x64748b, 3.2, 1.12, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.18, 2.35), 0x475569, -3.2, 3.65, 1.1, 0.55, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.18, 2.35), 0x475569, 3.2, 3.65, 1.1, 0.55, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.18, 2.35), 0x475569, -3.2, 3.65, -1.1, -0.55, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.18, 2.35), 0x475569, 3.2, 3.65, -1.1, -0.55, 0, 0),
    // Rubberized loading conveyor carpet + crisp white lane guides along boarding deck
    makeTransformedPart(new THREE.BoxGeometry(2.85, 0.04, 7.6), 0x1e293b, 0, 0.978, 0.8),
    makeTransformedPart(new THREE.BoxGeometry(0.10, 0.05, 7.5), 0xe2e8f0, -1.36, 0.982, 0.8),
    makeTransformedPart(new THREE.BoxGeometry(0.10, 0.05, 7.5), 0xe2e8f0, 1.36, 0.982, 0.8),
    // Cantilevered lift-operator booth + smoked panoramic glass mullions + warm desk sill + sloped snow roof + hillside pier
    makeTransformedPart(new THREE.BoxGeometry(2.3, 3.6, 2.8), 0x64748b, 4.9, -1.25, 2.4),
    makeTransformedPart(new THREE.BoxGeometry(2.6, 2.8, 3.2), 0x263248, 4.9, 1.85, 2.4),
    makeTransformedPart(new THREE.BoxGeometry(2.70, 1.04, 2.94), 0x1e3a5f, 4.9, 2.25, 2.4),
    makeTransformedPart(new THREE.BoxGeometry(2.72, 0.16, 2.96), 0x3b82f6, 4.9, 2.66, 2.4),
    makeTransformedPart(new THREE.BoxGeometry(2.68, 0.12, 2.90), 0xf59e0b, 4.9, 1.66, 2.4),
    // Dark anodized booth corner mullions, side entry door & sloped snow-capped booth overhang
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.12, 0.14), 0x0f172a, 3.58, 2.25, 0.96),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.12, 0.14), 0x0f172a, 6.22, 2.25, 0.96),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.12, 0.14), 0x0f172a, 3.58, 2.25, 3.84),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.12, 0.14), 0x0f172a, 6.22, 2.25, 3.84),
    makeTransformedPart(new THREE.BoxGeometry(0.12, 1.85, 0.96), 0x1e293b, 6.19, 1.48, 2.4),
    makeTransformedPart(new THREE.BoxGeometry(0.06, 0.24, 0.08), 0xcbd5e1, 6.27, 1.44, 2.04),
    makeTransformedPart(new THREE.BoxGeometry(2.96, 0.20, 3.52), 0x1e293b, 4.9, 3.30, 2.4, 0, 0, -0.06),
    makeTransformedPart(new THREE.BoxGeometry(2.86, 0.16, 3.42), 0xf4f8fc, 4.9, 3.46, 2.4, 0, 0, -0.06),
    // Overhead loading-bay gantry sign strip & dual guide-wheel return sheaves
    makeTransformedPart(new THREE.BoxGeometry(6.8, 0.42, 0.16), 0x0f172a, 0, 3.96, 5.95),
    makeTransformedPart(new THREE.BoxGeometry(6.4, 0.14, 0.18), 0x38bdf8, 0, 3.96, 5.96),
    makeTransformedPart(new THREE.CylinderGeometry(0.42, 0.42, 0.22, 10), 0x64748b, -2.65, 3.52, -4.6, 0, 0, Math.PI * 0.5),
    makeTransformedPart(new THREE.CylinderGeometry(0.42, 0.42, 0.22, 10), 0x64748b, 2.65, 3.52, -4.6, 0, 0, Math.PI * 0.5),
    // Paired edge markings make the raised platform ends visible beneath the roof.
    ...[-1, 1].flatMap(end => [
      makeTransformedPart(new THREE.BoxGeometry(8.6, 0.08, 0.52), 0x253044, 0, 0.98, end * 5.24),
      makeTransformedPart(new THREE.BoxGeometry(8.6, 0.10, 0.15), 0xffd457, 0, 0.99, end * 5.37),
    ]),
    // Entry/exit loading guide rails
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.05, 8.2), 0xf59e0b, -3.85, 1.25, 1.2),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 1.05, 8.2), 0xf59e0b, 3.85, 1.25, 1.2),
    makeTransformedPart(new THREE.CylinderGeometry(1.1, 1.25, 1.2, 10), 0x334155, 0, 4.05, -2.6),
    // Architectural Doppelmayr D-Line canopy + cobalt/amber fascia trim + standing-seam ribs & sculpted snow crown
    makeTransformedPart(new THREE.BoxGeometry(9.4, 1.32, 12.2), 0x1e293b, 0, 4.55, 0),
    makeTransformedPart(new THREE.BoxGeometry(9.52, 0.22, 12.32), 0x3b5278, 0, 4.92, 0),
    makeTransformedPart(new THREE.BoxGeometry(9.56, 0.12, 12.36), 0xf59e0b, 0, 4.08, 0),
    makeTransformedPart(new THREE.BoxGeometry(9.62, 0.18, 12.42), 0x334155, 0, 5.24, 0),
    // Recessed aluminum standing-seam roof deck & central skylight housing
    makeTransformedPart(new THREE.BoxGeometry(9.30, 0.12, 12.06), 0xcfd9e6, 0, 5.36, 0),
    ...[-3.4, -1.7, 0, 1.7, 3.4].map(rx =>
      makeTransformedPart(new THREE.BoxGeometry(0.14, 0.12, 11.96), 0x8da0b8, rx, 5.42, 0),
    ),
    // Softly crowned rooftop snow drift pillow + central drive-housing skylight ridge
    makeTransformedAoPart(new THREE.BoxGeometry(8.5, 0.20, 11.1), 0xdae6f4, 0xf8fbff, -0.10, 0.10, 0, 5.48, 0),
    makeTransformedPart(new THREE.BoxGeometry(2.6, 0.24, 6.2), 0x475569, 0, 5.62, -0.6),
    makeTransformedPart(new THREE.BoxGeometry(2.2, 0.12, 5.6), 0x93c5fd, 0, 5.74, -0.6),
  ];
  const termMesh = new THREE.Mesh(mergeParts(termParts), termMat);
  termMesh.castShadow = true;
  termMesh.receiveShadow = true;
  termGroup.add(termMesh);

  // Subtle recessed warm-white LED strips illuminating the loading bay underside at dawn/dusk
  const bayLightParts = [
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.05, 8.6), 0xfef3c7, -2.55, 3.88, 0.4),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 0.05, 8.6), 0xfef3c7, 2.55, 3.88, 0.4),
  ];
  const bayLightsMesh = new THREE.Mesh(
    mergeParts(bayLightParts),
    new THREE.MeshLambertMaterial({ color: 0xfef3c7, emissive: 0xfde68a, emissiveIntensity: 0.65 }),
  );
  termGroup.add(bayLightsMesh);

  // Separate spinning bullwheel + radial spokes child mesh animated live with lift haul speed
  const bullwheelParts = [
    makeTransformedPart(new THREE.CylinderGeometry(2.85, 2.85, 0.35, 16), 0xf59e0b, 0, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(5.5, 0.22, 0.38), 0x475569, 0, 0.17, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.38, 0.22, 5.5), 0x475569, 0, 0.17, 0),
  ];
  const bullwheelMesh = new THREE.Mesh(mergeParts(bullwheelParts), termMat);
  bullwheelMesh.name = 'LiftBullwheel';
  bullwheelMesh.position.set(0, 3.45, 0);
  bullwheelMesh.castShadow = true;
  termGroup.add(bullwheelMesh);

  // 2. Lift Tower Pylon (sheave beam right at y=12.75 matching getLiftCordHeightAtT)
  const pylonParts = [
    // Flared snow-drift collar + deep concrete pier keep lift towers anchored on steep pitches.
    makeTransformedAoPart(new THREE.ConeGeometry(1.72, 0.95, 8), 0xcfddec, 0xf2f7fc, -0.45, 0.50, 0, 0.02, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.68, 1.18, 4.4, 8), 0x8a99ad, 0, -0.95, 0),
    // Bright orange impact tower pad around base + bolted steel flange ring
    makeTransformedPart(new THREE.CylinderGeometry(0.64, 0.72, 2.1, 8), 0xf97316, 0, 1.95, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.76, 0.78, 0.16, 8), 0x475569, 0, 0.85, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.32, 0.56, 10.6, 8), 0x475569, 0, 7.4, 0),
    // Tower number plaque facing oncoming skiers
    makeTransformedPart(new THREE.BoxGeometry(0.66, 0.52, 0.08), 0xf8fafc, 0, 6.2, -0.46),
    makeTransformedPart(new THREE.BoxGeometry(0.56, 0.08, 0.09), 0x1e293b, 0, 6.38, -0.47),
    // Maintenance service ladder + safety hoop rungs on uphill face
    makeTransformedPart(new THREE.BoxGeometry(0.42, 11.4, 0.10), 0x94a3b8, 0, 6.8, 0.46),
    ...[4.2, 6.4, 8.6, 10.8].map(hy =>
      makeTransformedPart(new THREE.BoxGeometry(0.56, 0.08, 0.42), 0x64748b, 0, hy, 0.62),
    ),
    // Cross-arm beam + diagonal steel knee braces (\/ from mast x=±0.24 up to cross-arm x=±2.06)
    makeTransformedPart(new THREE.BoxGeometry(6.9, 0.46, 0.52), 0x334155, 0, 12.75, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 2.6, 0.24), 0x475569, -1.15, 11.65, 0, 0, 0, 0.78),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 2.6, 0.24), 0x475569, 1.15, 11.65, 0, 0, 0, -0.78),
    // Galvanized maintenance catwalk deck + twin safety handrails across the cross-arm
    makeTransformedPart(new THREE.BoxGeometry(5.6, 0.08, 0.68), 0x94a3b8, 0, 13.02, 0.34),
    makeTransformedPart(new THREE.BoxGeometry(5.6, 0.06, 0.06), 0xcbd5e1, 0, 13.86, 0.64),
    makeTransformedPart(new THREE.BoxGeometry(5.6, 0.05, 0.05), 0x94a3b8, 0, 13.46, 0.64),
    ...[-2.7, -0.9, 0.9, 2.7].map(rx =>
      makeTransformedPart(new THREE.BoxGeometry(0.06, 0.88, 0.06), 0x94a3b8, rx, 13.44, 0.64),
    ),
    // Doppelmayr yellow rocker beams + 8-wheel rubber-lined sheave train with silver wheel hubs
    makeTransformedPart(new THREE.BoxGeometry(0.42, 0.30, 3.05), 0xf59e0b, -2.9, 12.72, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 0.30, 3.05), 0xf59e0b, 2.9, 12.72, 0),
    ...[-1.14, -0.38, 0.38, 1.14].flatMap(sz => [
      makeTransformedPart(new THREE.CylinderGeometry(0.23, 0.23, 0.14, 10), 0x0f172a, -2.9, 12.92, sz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 8), 0x94a3b8, -2.9, 12.92, sz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.23, 0.23, 0.14, 10), 0x0f172a, 2.9, 12.92, sz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 8), 0x94a3b8, 2.9, 12.92, sz, 0, 0, Math.PI * 0.5),
    ]),
  ];

  // 3. Six-Pack Detachable Chair (y=0 = cable grip, y=-2.32 = bench seat matching ChairliftSystem)
  // Articulated detachable grip jaw + galvanized hanger + alpine-slate shell, side armrests & stainless footrest prongs.
  const chairParts = [
    // Machined silver-steel spring clamp jaw + high-vis yellow Doppelmayr detachable grip shroud
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.14, 0.54), 0x94a3b8, 0, 0.02, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.20, 0.34), 0xf59e0b, 0, -0.02, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.062, 0.062, 2.32, 6), 0x94a3b8, 0, -1.16, -0.20),
    // Angled hanger yoke connecting mast cleanly into backrest chassis
    makeTransformedPart(new THREE.BoxGeometry(0.46, 0.12, 0.28), 0x64748b, 0, -1.86, -0.22),
    // Brushed aluminum under-seat frame + seat bench
    makeTransformedPart(new THREE.BoxGeometry(3.28, 0.14, 0.54), 0x475569, 0, -2.32, 0.0),
    // Alpine-slate backrest shell + high-vis amber rear trim stripe
    makeTransformedPart(new THREE.BoxGeometry(3.28, 0.50, 0.12), 0x3b5278, 0, -2.01, -0.24),
    makeTransformedPart(new THREE.BoxGeometry(2.96, 0.10, 0.04), 0xf59e0b, 0, -2.01, -0.31),
    // Side safety armrests framing both ends of the 6-pack bench
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.34, 0.48), 0x475569, -1.62, -2.14, 0.0),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.34, 0.48), 0x475569, 1.62, -2.14, 0.0),
    // Padded dark-slate seat cushions + subtle seat dividers
    makeTransformedPart(new THREE.BoxGeometry(3.16, 0.06, 0.44), 0x1e293b, 0, -2.23, 0.02),
    ...[-1.04, 0.0, 1.04].map(dx =>
      makeTransformedPart(new THREE.BoxGeometry(0.04, 0.08, 0.42), 0x475569, dx, -2.20, 0.02),
    ),
    // Silver-steel safety restraint bar + vertical hangers + footrest bar with boot prongs
    makeTransformedPart(new THREE.BoxGeometry(3.22, 0.055, 0.055), 0xcbd5e1, 0, -1.78, 0.28),
    makeTransformedPart(new THREE.CylinderGeometry(0.032, 0.032, 1.06, 5), 0x94a3b8, -1.05, -2.31, 0.26),
    makeTransformedPart(new THREE.CylinderGeometry(0.032, 0.032, 1.06, 5), 0x94a3b8, 1.05, -2.31, 0.26),
    makeTransformedPart(new THREE.BoxGeometry(3.15, 0.065, 0.09), 0xcbd5e1, 0, -2.84, 0.25),
    ...[-1.30, -0.52, 0.52, 1.30].map(fx =>
      makeTransformedPart(new THREE.BoxGeometry(0.06, 0.05, 0.22), 0x94a3b8, fx, -2.84, 0.18),
    ),
    // Galvanized headrest/canopy frame bar
    makeTransformedPart(new THREE.BoxGeometry(3.32, 0.08, 0.42), 0x64748b, 0, -1.68, -0.10, -0.25, 0, 0),
  ];

  // 3b. Enclosed 8-Passenger Detachable Gondola Cabin (Doppelmayr CWA Omega V silhouette, y=0 grip -> y=-2.86 floor)
  const gondolaParts = [
    // Detachable haul-rope grip clamp jaws, spring box & guide rollers
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.22, 0.42), 0xf59e0b, 0, 0.0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.14, 0.46), 0x1e293b, 0, 0.08, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.06, 0.08, 8), 0x334155, -0.14, 0.02, 0.14, 0, 0, Math.PI * 0.5),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.06, 0.08, 8), 0x334155, -0.14, 0.02, -0.14, 0, 0, Math.PI * 0.5),
    // Swept galvanized suspension hanger arm + dual angled roof-yoke struts
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.065, 1.38, 8), 0x94a3b8, 0, -0.69, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.96, 0.12, 0.22), 0x64748b, 0, -1.36, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.42, 0.10), 0x64748b, -0.32, -1.22, 0, 0, 0, 0.52),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.42, 0.10), 0x64748b, 0.32, -1.22, 0, 0, 0, -0.52),
    // Aerodynamic CWA Omega V stepped roof fairing, tinted skylight vent & brushed grab rails
    makeTransformedPart(new THREE.BoxGeometry(1.76, 0.14, 2.08), 0xe2e8f0, 0, -1.42, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.95, 0.08, 1.35), 0x334155, 0, -1.35, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.08, 1.92), 0x94a3b8, -0.78, -1.35, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.08, 1.92), 0x94a3b8, 0.78, -1.35, 0),
    makeTransformedPart(new THREE.BoxGeometry(2.15, 0.24, 2.55), 0xf8fafc, 0, -1.52, 0),
    // 4 vertical dark structural corner window pillars + slim mid-door seam framing panoramic glass
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x263248, -0.99, -2.02, -1.20),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x263248, 0.99, -2.02, -1.20),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x263248, -0.99, -2.02, 1.20),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x263248, 0.99, -2.02, 1.20),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.90, 0.05), 0x1e293b, -1.00, -2.02, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.90, 0.05), 0x1e293b, 1.00, -2.02, 0),
    // Brushed-silver beltline trim + vibrant alpine-crimson lower body + exterior ski-quiver racks with stowed skis + slate bumper
    makeTransformedPart(new THREE.BoxGeometry(2.22, 0.07, 2.62), 0xe2e8f0, 0, -2.28, 0),
    makeTransformedPart(new THREE.BoxGeometry(2.18, 0.50, 2.58), 0xdc2626, 0, -2.56, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.16, 0.54, 0.76), 0x475569, -1.15, -2.52, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.16, 0.54, 0.76), 0x475569, 1.15, -2.52, 0),
    // Stowed alpine skis peeking cleanly above exterior cabin quivers
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.68, 0.10), 0x38bdf8, -1.16, -2.06, -0.18, 0, 0, -0.05),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.62, 0.14), 0xf59e0b, -1.16, -2.10, 0.16, 0, 0, -0.05),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.68, 0.10), 0x22c55e, 1.16, -2.06, -0.14, 0, 0, 0.05),
    makeTransformedPart(new THREE.BoxGeometry(2.05, 0.14, 2.45), 0x334155, 0, -2.86, 0),
  ];
  const gondolaWinGeo = new THREE.BoxGeometry(1.94, 0.84, 2.38);
  gondolaWinGeo.translate(0, -2.02, 0);
  const gondolaWindowMat = new THREE.MeshLambertMaterial({
    color: 0x6ea4d8,
    emissive: 0xffc778,
    emissiveIntensity: 0.12,
  });
  const gondolaCabin = [
    ...buildSingleLambertMesh(mergeParts(gondolaParts)),
    new THREE.Mesh(gondolaWinGeo, gondolaWindowMat),
  ];

  // 4. Multi-Gable Timber & Stone Alpine Day Lodge with Snow-Apron Collar, Sun Deck, Timber Facade & Chimney
  const chalet = new THREE.Group();
  const chaletWindowMats: THREE.MeshLambertMaterial[] = [];
  const chaletStructParts = [
    // Deep granite foundation skirt + wind-drifted snow-apron collar anchoring the lodge organically into snow slopes
    makeTransformedPart(new THREE.BoxGeometry(15.6, 6.0, 11.8), 0x64748b, 0, -1.45, 0),
    makeTransformedAoPart(new THREE.BoxGeometry(17.2, 0.52, 13.4), 0xcfddec, 0xf2f7fc, -0.26, 0.26, 0, 0.08, 0),
    // Stone chimney + weathered granite cornice band + snow cap & stainless flue cowl
    makeTransformedPart(new THREE.BoxGeometry(1.5, 10.6, 1.5), 0x475569, -4.6, 5.3, -2.6),
    makeTransformedPart(new THREE.BoxGeometry(1.66, 0.22, 1.66), 0x64748b, -4.6, 9.85, -2.6),
    makeTransformedPart(new THREE.BoxGeometry(1.78, 0.28, 1.78), 0xf8fafc, -4.6, 10.68, -2.6),
    makeTransformedPart(new THREE.CylinderGeometry(0.28, 0.32, 0.55, 8), 0x334155, -4.6, 11.05, -2.6),
    makeTransformedPart(new THREE.ConeGeometry(0.46, 0.24, 8), 0x94a3b8, -4.6, 11.42, -2.6),
    // Wrap-around warm larch-timber sun deck + front & side railings + cedar picnic tables + deep hillside pilings & knee braces
    makeTransformedPart(new THREE.BoxGeometry(16.6, 0.38, 4.6), 0xa8551e, 0, 1.60, 6.8),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 6.0, 0.42), 0x6b3d1a, -7.6, -1.4, 8.75),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 6.0, 0.42), 0x6b3d1a, -2.6, -1.4, 8.75),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 6.0, 0.42), 0x6b3d1a, 2.6, -1.4, 8.75),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 6.0, 0.42), 0x6b3d1a, 7.6, -1.4, 8.75),
    // Angled structural timber knee braces tying deck pilings into main deck girder
    ...[-7.6, -2.6, 2.6, 7.6].map((px) =>
      makeTransformedPart(new THREE.BoxGeometry(0.20, 1.35, 0.22), 0x5c3314, px, 1.02, 8.28, -0.68, 0, 0),
    ),
    // Front & wrap-around left/right end deck railings + corner & mid balusters (enclosing deck safely from 360°)
    makeTransformedPart(new THREE.BoxGeometry(16.6, 0.12, 0.14), 0x8f4616, 0, 2.52, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(16.4, 0.08, 0.10), 0x7c3a12, 0, 2.06, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.12, 4.46), 0x8f4616, -8.22, 2.52, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.10, 0.08, 4.40), 0x7c3a12, -8.22, 2.06, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.12, 4.46), 0x8f4616, 8.22, 2.52, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.10, 0.08, 4.40), 0x7c3a12, 8.22, 2.06, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, -8.22, 2.08, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, -8.22, 2.08, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, 8.22, 2.08, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, 8.22, 2.08, 6.82),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, -3.9, 2.08, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, 0.0, 2.08, 9.0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.92, 0.14), 0x8f4616, 3.9, 2.08, 9.0),
    // Twin cedar deck picnic tables with snow dusting
    ...[-4.2, 1.8].flatMap(tx => [
      makeTransformedPart(new THREE.BoxGeometry(2.1, 0.12, 0.95), 0x7c2d12, tx, 2.42, 6.9),
      makeTransformedPart(new THREE.BoxGeometry(1.9, 0.08, 0.82), 0xf1f5f9, tx, 2.50, 6.9),
      makeTransformedPart(new THREE.BoxGeometry(2.1, 0.10, 0.34), 0x9a3412, tx, 2.12, 7.65),
      makeTransformedPart(new THREE.BoxGeometry(2.1, 0.10, 0.34), 0x9a3412, tx, 2.12, 6.15),
    ]),
    // Main warm cedar great-room + corner timber posts + horizontal eave cornice + panoramic window mullions + side dining wing
    makeTransformedPart(new THREE.BoxGeometry(14.0, 4.4, 9.8), 0xc2651a, 0, 3.75, -0.2),
    // Heavy dark-timber corner posts & mid-wall log belt breaking up side/rear facades
    makeTransformedPart(new THREE.BoxGeometry(0.46, 4.5, 0.46), 0x451a03, -6.92, 3.75, -5.02),
    makeTransformedPart(new THREE.BoxGeometry(0.46, 4.5, 0.46), 0x451a03, 6.92, 3.75, -5.02),
    makeTransformedPart(new THREE.BoxGeometry(0.46, 4.5, 0.46), 0x451a03, -6.92, 3.75, 4.62),
    makeTransformedPart(new THREE.BoxGeometry(0.46, 4.5, 0.46), 0x451a03, 6.92, 3.75, 4.62),
    makeTransformedPart(new THREE.BoxGeometry(14.32, 0.24, 10.12), 0x451a03, 0, 5.75, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(14.26, 0.18, 10.06), 0x6b3210, 0, 1.85, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(11.0, 0.22, 10.22), 0x451a03, 0, 4.80, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(11.0, 0.22, 10.22), 0x451a03, 0, 2.30, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(10.8, 0.14, 10.20), 0x451a03, 0, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 2.65, 10.22), 0x451a03, -5.3, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(0.20, 2.65, 10.22), 0x451a03, -2.65, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(0.20, 2.65, 10.22), 0x451a03, 0.0, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(0.20, 2.65, 10.22), 0x451a03, 2.65, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 2.65, 10.22), 0x451a03, 5.3, 3.55, -0.15),
    // Side-wall & dining-wing framed timber mullions
    makeTransformedPart(new THREE.BoxGeometry(14.28, 0.20, 5.4), 0x451a03, 0, 4.55, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(14.28, 0.20, 5.4), 0x451a03, 0, 2.65, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(14.28, 1.95, 0.18), 0x451a03, 0, 3.60, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(6.8, 3.4, 6.4), 0x9a3412, 6.2, 3.25, 1.6),
    makeTransformedPart(new THREE.BoxGeometry(4.4, 0.18, 6.68), 0x451a03, 6.2, 4.18, 1.6),
    makeTransformedPart(new THREE.BoxGeometry(4.4, 0.18, 6.68), 0x451a03, 6.2, 2.45, 1.6),
    makeTransformedPart(new THREE.BoxGeometry(0.18, 1.75, 6.68), 0x451a03, 6.2, 3.32, 1.6),
    // Steep main gable slate roof + thick frosted snow blanket + wing roof
    makeTransformedPart(new THREE.ConeGeometry(11.6, 4.0, 4), 0x334155, 0, 7.85, -0.2, 0, Math.PI * 0.25, 0),
    makeTransformedPart(new THREE.ConeGeometry(11.4, 3.8, 4), 0xf8fafc, 0, 8.12, -0.2, 0, Math.PI * 0.25, 0),
    makeTransformedPart(new THREE.ConeGeometry(5.6, 2.5, 4), 0x334155, 6.2, 6.1, 1.6, 0, Math.PI * 0.25, 0),
    makeTransformedPart(new THREE.ConeGeometry(5.45, 2.35, 4), 0xf8fafc, 6.2, 6.32, 1.6, 0, Math.PI * 0.25, 0),
  ];
  const chaletBody = new THREE.Mesh(mergeParts(chaletStructParts), new THREE.MeshLambertMaterial({ vertexColors: true }));
  chaletBody.castShadow = true;
  chaletBody.receiveShadow = true;
  chalet.add(chaletBody);

  const windowMat = new THREE.MeshLambertMaterial({
    color: 0xffd28a,
    emissive: 0xffb347,
    emissiveIntensity: 0.35,
  });
  chaletWindowMats.push(windowMat);
  const winParts = [
    makeTransformedPart(new THREE.BoxGeometry(10.6, 2.4, 10.05), 0xffffff, 0, 3.55, -0.15),
    makeTransformedPart(new THREE.BoxGeometry(14.12, 1.80, 5.10), 0xffffff, 0, 3.60, -0.2),
    makeTransformedPart(new THREE.BoxGeometry(4.10, 1.62, 6.52), 0xffffff, 6.2, 3.32, 1.6),
  ];
  const winMesh = new THREE.Mesh(mergeParts(winParts), windowMat);
  chalet.add(winMesh);

  // 5. Open-Top Axess/Skidata RFID Ski-Pass Gate Pedestals (zero chest-height crossbar clipping skiers!), Difficulty-Tintable Piste Marker Pole, Safety B-Net, SLOW Sign, Snowmaking Tower, Timber Signpost, Ski Rack
  const rfidParts = [
    // Grounded ribbed snow-apron mat + brushed-steel base threshold + subtle yellow lane-edge guide strips
    makeTransformedAoPart(new THREE.BoxGeometry(1.26, 0.12, 1.12), 0xd4e2f0, 0xf2f7fc, -0.06, 0.06, 0, 0.02, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.96, 0.04, 0.94), 0x475569, 0, 0.06, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.06, 0.05, 0.96), 0xf59e0b, -0.44, 0.07, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.06, 0.05, 0.96), 0xf59e0b, 0.44, 0.07, 0),
    // Twin open-top sculpted slate-and-silver RFID reader pedestals (waist-to-shoulder height, clear headroom across lane)
    ...[-0.45, 0.45].flatMap((px) => {
      const inward = px < 0 ? 1 : -1;
      return [
        // Main pedestal tower column + brushed-aluminum front/back side rails
        makeTransformedPart(new THREE.BoxGeometry(0.14, 1.24, 0.86), 0x1e293b, px, 0.62, 0),
        makeTransformedPart(new THREE.BoxGeometry(0.16, 1.18, 0.08), 0x94a3b8, px, 0.62, 0.43),
        makeTransformedPart(new THREE.BoxGeometry(0.16, 1.18, 0.08), 0x94a3b8, px, 0.62, -0.43),
        // White contactless pass-scan antenna panel + alpine-cyan RFID wave badge facing inward into ski lane
        makeTransformedPart(new THREE.BoxGeometry(0.03, 0.72, 0.64), 0xe2e8f0, px + inward * 0.075, 0.68, 0),
        makeTransformedPart(new THREE.BoxGeometry(0.02, 0.24, 0.34), 0x38bdf8, px + inward * 0.088, 0.78, 0),
        // Angled top scanner bezel with Doppelmayr gold trim cap & bright green GO status LED strip
        makeTransformedPart(new THREE.BoxGeometry(0.18, 0.14, 0.90), 0x0f172a, px, 1.28, 0),
        makeTransformedPart(new THREE.BoxGeometry(0.19, 0.06, 0.92), 0xf59e0b, px, 1.37, 0),
        makeTransformedPart(new THREE.BoxGeometry(0.14, 0.05, 0.28), 0x22c55e, px, 1.40, 0.24),
      ];
    }),
  ];
  // Hinged RFID wicket barrier paddle pivoted at local origin (x=0, z=0) extending -X across lane
  const rfidArmParts = [
    // Brushed stainless vertical pivot hub collar
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.055, 0.26, 8), 0xcbd5e1, 0, 0.86, 0),
    // Sleek alpine-cyan barrier arm + white center stripe + high-vis yellow tip & rubber bumper
    makeTransformedPart(new THREE.BoxGeometry(0.76, 0.14, 0.045), 0x0ea5e9, -0.38, 0.86, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.56, 0.035, 0.055), 0xf8fafc, -0.34, 0.86, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.15, 0.15, 0.055), 0xfbbf24, -0.71, 0.86, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.16, 0.065), 0x1e293b, -0.79, 0.86, 0),
  ];
  const markerShaftParts = [
    makeTransformedAoPart(new THREE.ConeGeometry(0.22, 0.16, 6), 0xd4e2f0, 0xf2f7fc, -0.08, 0.08, 0, 0.04, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.065, 3.00, 6), 0xf1f5f9, 0, 1.05, 0),
  ];
  const markerBadgeParts = [
    makeTransformedPart(new THREE.CylinderGeometry(0.072, 0.072, 0.68, 6), 0xffffff, 0, 2.18, 0),
    makeTransformedPart(new THREE.SphereGeometry(0.115, 6, 5), 0xffffff, 0, 2.58, 0),
  ];
  const pisteMarker = [
    ...buildSingleLambertMesh(mergeParts(markerShaftParts)),
    ...buildSingleLambertMesh(mergeParts(markerBadgeParts)),
  ];
function createSafetyNetTexture(): THREE.DataTexture {
  const w = 64;
  const h = 32;
  const data = new Uint8Array(w * h * 4);
  const period = 10;
  for (let y = 0; y < h; y++) {
    const isBand = y < 3 || y >= h - 3;
    for (let x = 0; x < w; x++) {
      const d1 = (x + y) % period;
      const d2 = ((x - y) % period + period) % period;
      const isStrand = isBand || d1 <= 1 || d2 <= 1;
      const idx = (y * w + x) * 4;
      if (isStrand) {
        // High-vis alpine blaze-orange B-netting with subtle shade on top/bottom binding bands
        data[idx] = isBand ? 245 : 255;
        data[idx + 1] = isBand ? 78 : 96;
        data[idx + 2] = isBand ? 22 : 28;
        data[idx + 3] = 255;
      } else {
        data[idx] = 255;
        data[idx + 1] = 96;
        data[idx + 2] = 28;
        data[idx + 3] = 0;
      }
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSlowBannerTexture(): THREE.DataTexture {
  const w = 128;
  const h = 64;
  const data = new Uint8Array(w * h * 4);
  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    // Flip Y so y=0 is visual top of banner when DataTexture.flipY is false
    const row = h - 1 - y;
    const idx = (row * w + x) * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = 255;
  };
  // Fluorescent ski-patrol yellow background (#fde047) with bold black safety frame
  for (let y = 0; y < h; y++) {
    const border = y < 5 || y >= h - 5;
    for (let x = 0; x < w; x++) {
      const isFrame = border || x < 5 || x >= w - 5;
      if (isFrame) {
        setPx(x, y, 18, 22, 34);
      } else {
        setPx(x, y, 252, 214, 44);
      }
    }
  }
  // Crisp 5x7 block glyphs for "SLOW" scaled 4x5 pixels per cell -> centered cleanly
  const glyphs: string[][] = [
    ['01110', '10001', '10000', '01110', '00001', '10001', '01110'], // S
    ['10000', '10000', '10000', '10000', '10000', '10000', '11111'], // L
    ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], // O
    ['10001', '10001', '10001', '10101', '10101', '11011', '10001'], // W
  ];
  const cellW = 4;
  const cellH = 5;
  const letterGap = 6;
  const totalW = glyphs.length * 5 * cellW + (glyphs.length - 1) * letterGap;
  const startX = Math.floor((w - totalW) * 0.5);
  const startY = Math.floor((h - 7 * cellH) * 0.5);
  for (let gi = 0; gi < glyphs.length; gi++) {
    const ox = startX + gi * (5 * cellW + letterGap);
    const rows = glyphs[gi];
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < 5; c++) {
        if (rows[r][c] !== '1') continue;
        for (let dy = 0; dy < cellH; dy++) {
          for (let dx = 0; dx < cellW; dx++) {
            setPx(ox + c * cellW + dx, startY + r * cellH + dy, 15, 20, 32);
          }
        }
      }
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildTexturedSlowFaces(): THREE.Mesh {
  const front = new THREE.PlaneGeometry(1.74, 0.80);
  front.translate(0, 1.66, 0.056);
  const back = new THREE.PlaneGeometry(1.74, 0.80);
  back.rotateY(Math.PI);
  back.translate(0, 1.66, -0.056);

  const gF = front.toNonIndexed();
  const gB = back.toNonIndexed();
  const posA = gF.attributes.position.array as Float32Array;
  const posB = gB.attributes.position.array as Float32Array;
  const normA = gF.attributes.normal.array as Float32Array;
  const normB = gB.attributes.normal.array as Float32Array;
  const uvA = gF.attributes.uv.array as Float32Array;
  const uvB = gB.attributes.uv.array as Float32Array;

  const pos = new Float32Array(posA.length + posB.length);
  pos.set(posA, 0);
  pos.set(posB, posA.length);
  const norm = new Float32Array(normA.length + normB.length);
  norm.set(normA, 0);
  norm.set(normB, normA.length);
  const uv = new Float32Array(uvA.length + uvB.length);
  uv.set(uvA, 0);
  uv.set(uvB, uvA.length);

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  front.dispose();
  back.dispose();
  gF.dispose();
  gB.dispose();

  return new THREE.Mesh(
    merged,
    new THREE.MeshLambertMaterial({ map: createSlowBannerTexture(), color: 0xffffff }),
  );
}

  const netParts = [
    // Grounded high-vis fiberglass flex poles with orange warning caps and snow-drift collars
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.06, 2.25, 6), 0xf8fafc, -2.0, 0.56, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.06, 2.25, 6), 0xf8fafc, 0.0, 0.56, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.06, 2.25, 6), 0xf8fafc, 2.0, 0.56, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.068, 0.068, 0.22, 6), 0xff5a1f, -2.0, 1.62, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.068, 0.068, 0.22, 6), 0xff5a1f, 0.0, 1.62, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.068, 0.068, 0.22, 6), 0xff5a1f, 2.0, 1.62, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 0.16, 6), 0xe6eff8, -2.0, 0.04, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 0.16, 6), 0xe6eff8, 0.0, 0.04, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 0.16, 6), 0xe6eff8, 2.0, 0.04, 0),
    // Top & bottom tension cables anchoring the alpine B-net webbing
    makeTransformedPart(new THREE.BoxGeometry(4.08, 0.055, 0.055), 0x1e293b, 0, 1.44, 0),
    makeTransformedPart(new THREE.BoxGeometry(4.08, 0.055, 0.055), 0x1e293b, 0, 0.36, 0),
  ];
  const netWebbingGeo = new THREE.PlaneGeometry(4.04, 1.06);
  netWebbingGeo.translate(0, 0.90, 0);
  const safetyNet = [
    ...buildSingleLambertMesh(mergeParts(netParts)),
    new THREE.Mesh(
      netWebbingGeo,
      new THREE.MeshLambertMaterial({
        map: createSafetyNetTexture(),
        color: 0xffffff,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
      }),
    ),
  ];

  const slowParts = [
    // Grounded charcoal poles with high-vis orange upper sleeves & snow-drift base collars
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.062, 2.85, 6), 0x334155, -0.82, 0.85, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.062, 2.85, 6), 0x334155, 0.82, 0.85, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.066, 0.066, 0.26, 6), 0xf97316, -0.82, 2.18, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.066, 0.066, 0.26, 6), 0xf97316, 0.82, 2.18, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 0.16, 6), 0xe6eff8, -0.82, 0.04, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.26, 0.16, 6), 0xe6eff8, 0.82, 0.04, 0),
    // Solid backing slab so edges and top/bottom silhouette stay substantial from side angles
    makeTransformedPart(new THREE.BoxGeometry(1.78, 0.84, 0.10), 0x1e293b, 0, 1.66, 0),
  ];
  const slowSign = [
    ...buildSingleLambertMesh(mergeParts(slowParts)),
    buildTexturedSlowFaces(),
  ];

  // Articulated Tower Fan Snowmaking Gun (TechnoAlpin TF10-style: snow-drift collar, hydrant pedestal, strapped orange impact pad, twin water risers, U-yoke tilt cradle, impeller hub & twin stainless nucleator rings, weatherproof control cabinet & anemometer mast)
  const snowGunParts = [
    // Grounded snow-drift collar + chamfered concrete/steel hydrant pedestal + base flange plate
    makeTransformedAoPart(new THREE.ConeGeometry(0.98, 0.44, 10), 0xcfddec, 0xf2f7fc, -0.22, 0.22, 0, 0.04, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.82, 0.95, 0.82), 0x475569, 0, -0.12, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.66, 0.10, 0.66), 0x334155, 0, 0.38, 0),
    // Base hydrant valve body (alpine blue), brass shutoff wheel & pressurized supply hose riser
    makeTransformedPart(new THREE.CylinderGeometry(0.08, 0.09, 0.56, 8), 0x2563eb, -0.34, 0.56, 0.14),
    makeTransformedPart(new THREE.CylinderGeometry(0.11, 0.11, 0.04, 8), 0xd97706, -0.34, 0.86, 0.14),
    makeTransformedPart(new THREE.CylinderGeometry(0.042, 0.042, 0.44, 6), 0x0f172a, -0.26, 0.72, 0.09, 0, 0, -0.45),
    // High-visibility orange padded impact sleeve + twin charcoal retention cinch straps
    makeTransformedPart(new THREE.CylinderGeometry(0.25, 0.29, 1.12, 10), 0xf97316, 0, 0.96, 0.02),
    makeTransformedPart(new THREE.CylinderGeometry(0.265, 0.275, 0.07, 10), 0x1e293b, 0, 1.32, 0.02),
    makeTransformedPart(new THREE.CylinderGeometry(0.28, 0.29, 0.07, 10), 0x1e293b, 0, 0.66, 0.02),
    // Heavy steel tubular tower column + twin stainless water/air riser pipes + collar clamps
    makeTransformedPart(new THREE.CylinderGeometry(0.125, 0.165, 3.32, 10), 0x334155, 0, 1.88, 0.04, 0.04, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.036, 0.036, 2.86, 6), 0xcbd5e1, -0.19, 2.02, 0.04, 0.04, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.026, 0.026, 2.74, 6), 0x94a3b8, 0.17, 2.02, 0.04, 0.04, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.44, 0.07, 0.12), 0x1e293b, 0, 2.48, 0.06),
    makeTransformedPart(new THREE.BoxGeometry(0.44, 0.07, 0.12), 0x1e293b, 0, 1.82, 0.04),
    // Side-mounted weatherproof electrical control cabinet (light gray + dark fascia + green run LED + top weather sensor mast)
    makeTransformedPart(new THREE.BoxGeometry(0.32, 0.56, 0.28), 0xe2e8f0, 0.30, 1.98, -0.02),
    makeTransformedPart(new THREE.BoxGeometry(0.04, 0.36, 0.22), 0x1e293b, 0.45, 2.00, -0.02),
    makeTransformedPart(new THREE.BoxGeometry(0.04, 0.07, 0.07), 0x22c55e, 0.46, 2.12, 0.04),
    makeTransformedPart(new THREE.CylinderGeometry(0.014, 0.016, 0.92, 6), 0xcbd5e1, 0.34, 2.70, -0.04),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.03, 0.03), 0x334155, 0.34, 3.12, -0.04),
    makeTransformedPart(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 6), 0xf8fafc, 0.22, 3.15, -0.04),
    makeTransformedPart(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 6), 0xf8fafc, 0.46, 3.15, -0.04),
    // Articulated U-shaped steel tilt yoke cradle + chrome elevation hydraulic piston
    makeTransformedPart(new THREE.BoxGeometry(0.96, 0.14, 0.26), 0x1e293b, 0, 3.44, 0.09),
    makeTransformedPart(new THREE.BoxGeometry(0.11, 0.54, 0.22), 0x1e293b, -0.45, 3.72, 0.16),
    makeTransformedPart(new THREE.BoxGeometry(0.11, 0.54, 0.22), 0x1e293b, 0.45, 3.72, 0.16),
    makeTransformedPart(new THREE.CylinderGeometry(0.045, 0.045, 0.62, 6), 0xe2e8f0, 0, 3.40, -0.14, -0.48, 0, 0),
    // Signature TechnoAlpin golden-yellow tapered turbine barrel + charcoal rear intake bell & grille
    makeTransformedPart(new THREE.CylinderGeometry(0.48, 0.37, 1.32, 14), 0xf59e0b, 0, 3.84, 0.24, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.36, 0.31, 0.22, 12), 0x1e293b, 0, 3.56, -0.36, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.26, 0.26, 0.06, 10), 0x475569, 0, 3.51, -0.46, Math.PI * 0.37, 0, 0),
    // Front twin stainless nucleator nozzle rings + recessed dark turbine bore + aerodynamic center hub & 4 fan blades
    makeTransformedPart(new THREE.CylinderGeometry(0.54, 0.52, 0.16, 14), 0xe2e8f0, 0, 4.07, 0.78, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.45, 0.45, 0.09, 14), 0x0f172a, 0, 4.11, 0.86, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.36, 0.36, 0.05, 12), 0xcbd5e1, 0, 4.13, 0.90, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.31, 0.31, 0.06, 12), 0x1e293b, 0, 4.14, 0.91, Math.PI * 0.37, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.11, 0.13, 0.14, 10), 0xe2e8f0, 0, 4.12, 0.87, Math.PI * 0.37, 0, 0),
    // 4 subtle metallic turbine fan blades radiating from central spinner
    makeTransformedPart(new THREE.BoxGeometry(0.62, 0.04, 0.09), 0x94a3b8, 0, 4.12, 0.88, Math.PI * 0.37, 0, 0.25),
    makeTransformedPart(new THREE.BoxGeometry(0.09, 0.04, 0.62), 0x94a3b8, 0, 4.12, 0.88, Math.PI * 0.37, 0, -0.25),
    // Top amber warning strobe dome on barrel crown
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.07, 0.10, 8), 0xfef08a, 0, 4.30, 0.12),
  ];

  // Junction Timber Trail Signpost (heavy square cedar post, sloped shingled finial cap, snow-drift collar & 3 mathematically aligned directional trail blades with snow ledges and double-sided difficulty emblems)
  const makeTrailBlade = (
    dir: 1 | -1,
    y: number,
    yaw: number,
    length: number,
    color: number,
    emblem: 'circle' | 'square' | 'diamond',
  ): THREE.BufferGeometry[] => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const rotPt = (lx: number, lz: number): [number, number] => [lx * c + lz * s, -lx * s + lz * c];
    const centerDist = dir * (length * 0.5 + 0.04);
    const tipDist = dir * (length + 0.16);
    const embDist = dir * 0.34;
    const [bx, bz] = rotPt(centerDist, 0);
    const [tx, tz] = rotPt(tipDist, 0);
    const [exF, ezF] = rotPt(embDist, 0.056);
    const [exB, ezB] = rotPt(embDist, -0.056);
    const embGeo = (): THREE.BufferGeometry => {
      if (emblem === 'circle') {
        const g = new THREE.CylinderGeometry(0.085, 0.085, 0.025, 10);
        g.rotateX(Math.PI * 0.5);
        return g;
      }
      const g = new THREE.BoxGeometry(0.145, 0.145, 0.025);
      if (emblem === 'diamond') g.rotateZ(Math.PI * 0.25);
      return g;
    };
    const tipGeo = new THREE.ConeGeometry(0.19, 0.28, 4);
    tipGeo.rotateY(Math.PI * 0.25);
    tipGeo.rotateZ(dir === 1 ? -Math.PI * 0.5 : Math.PI * 0.5);
    tipGeo.scale(1, 0.78, 0.38);
    return [
      // Painted directional timber blade + thin frosted snow cap strip along top edge
      makeTransformedPart(new THREE.BoxGeometry(length, 0.30, 0.095), color, bx, y, bz, 0, yaw, 0),
      makeTransformedPart(new THREE.BoxGeometry(length * 0.94, 0.045, 0.105), 0xf1f5f9, bx, y + 0.165, bz, 0, yaw, 0),
      // Cleanly mitered pointed arrow tip locked flush onto the blade end
      makeTransformedPart(tipGeo, color, tx, y, tz, 0, yaw, 0),
      // Crisp white trail difficulty emblem on both front & back faces (zero Z-fighting)
      makeTransformedPart(embGeo(), 0xf8fafc, exF, y, ezF, 0, yaw, 0),
      makeTransformedPart(embGeo(), 0xf8fafc, exB, y, ezB, 0, yaw, 0),
    ];
  };

  const signpostParts = [
    // Grounded snow-drift collar + heavy chamfered cedar square timber post + dark base collar
    makeTransformedAoPart(new THREE.ConeGeometry(0.54, 0.38, 10), 0xcfddec, 0xf2f7fc, -0.19, 0.19, 0, 0.04, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 3.85, 0.24), 0x78350f, 0, 1.48, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.30, 0.28, 0.30), 0x451a03, 0, 0.28, 0),
    // Sloped alpine mini-gable wooden finial cap + clean snow blanket (replaces cartoon cone)
    makeTransformedPart(new THREE.ConeGeometry(0.32, 0.24, 4), 0x451a03, 0, 3.48, 0, 0, Math.PI * 0.25, 0),
    makeTransformedPart(new THREE.ConeGeometry(0.30, 0.20, 4), 0xf8fafc, 0, 3.56, 0, 0, Math.PI * 0.25, 0),
    // Green easy circle blade (+X), Blue intermediate square blade (-X), Black advanced diamond blade (+X angled)
    ...makeTrailBlade(1, 2.94, 0.24, 1.24, 0x16a34a, 'circle'),
    ...makeTrailBlade(-1, 2.48, -0.22, 1.32, 0x2563eb, 'square'),
    ...makeTrailBlade(1, 2.02, -0.32, 1.18, 0x1e293b, 'diamond'),
  ];

  // Base Plaza A-Frame Timber Ski Rack loaded with parked skis, bindings, poles & snowboards (grounded below y=0)
  const rackParts = [
    makeTransformedAoPart(new THREE.BoxGeometry(3.2, 0.16, 0.72), 0xcfddec, 0xf2f7fc, -0.08, 0.08, 0, 0.04, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.12, 0.92), 0x6b3d1a, -1.35, 0.06, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.12, 0.92), 0x6b3d1a, 1.35, 0.06, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.08, 1.85, 6), 0x78350f, -1.35, 0.52, 0, 0, 0, -0.12),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.08, 1.85, 6), 0x78350f, 1.35, 0.52, 0, 0, 0, 0.12),
    makeTransformedPart(new THREE.BoxGeometry(2.9, 0.10, 0.14), 0x92400e, 0, 1.25, 0),
    // Red racing skis + black bindings
    makeTransformedPart(new THREE.BoxGeometry(0.11, 1.55, 0.05), 0xd93829, -0.95, 0.78, 0.10, 0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.11, 1.55, 0.05), 0xd93829, -0.78, 0.78, 0.10, 0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.16, 0.09), 0x0f172a, -0.86, 0.74, 0.12, 0.12, 0, 0),
    // Sky-blue all-mountain skis + bindings
    makeTransformedPart(new THREE.BoxGeometry(0.11, 1.62, 0.05), 0x38bdf8, -0.25, 0.81, -0.10, -0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.11, 1.62, 0.05), 0x38bdf8, -0.08, 0.81, -0.10, -0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.16, 0.09), 0x0f172a, -0.16, 0.76, -0.12, -0.12, 0, 0),
    // Orange freeride snowboard + dual bindings
    makeTransformedPart(new THREE.BoxGeometry(0.28, 1.42, 0.05), 0xf97316, 0.55, 0.71, 0.10, 0.14, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.12, 0.09), 0x1e293b, 0.55, 0.94, 0.14, 0.14, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.12, 0.09), 0x1e293b, 0.55, 0.48, 0.08, 0.14, 0, 0),
    // Alpine-green skis + leaning aluminum poles
    makeTransformedPart(new THREE.BoxGeometry(0.11, 1.58, 0.05), 0x22c55e, 1.02, 0.79, -0.10, -0.11, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.015, 0.015, 1.25, 5), 0xcbd5e1, -1.16, 0.62, 0.14, 0.14, 0, 0.08),
    makeTransformedPart(new THREE.CylinderGeometry(0.015, 0.015, 1.25, 5), 0xcbd5e1, 1.18, 0.62, -0.14, -0.14, 0, -0.08),
  ];

  // 6. Flagship Crimson PistenBully 600 Snowcat Groomer (facing +Z with sloped armored tracks, smoked wrap-around cab, bracketed mirrors, 12-way winged plow & AlpinFlex tiller)
  const snowcat = new THREE.Group();
  const catParts = [
    // Twin wide serrated snow tracks with sloped front/rear ramps, crimson drive sprockets, bogie wheels & steel cross-grouser cleats
    makeTransformedPart(new THREE.BoxGeometry(1.10, 0.86, 4.70), 0x111827, -1.24, 0.45, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.10, 0.86, 4.70), 0x111827, 1.24, 0.45, 0),
    // Sloped front idler & rear sprocket track ramps
    makeTransformedPart(new THREE.BoxGeometry(1.08, 0.62, 0.72), 0x111827, -1.24, 0.56, 2.48, -0.44, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.08, 0.62, 0.72), 0x111827, 1.24, 0.56, 2.48, -0.44, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.08, 0.62, 0.72), 0x111827, -1.24, 0.56, -2.48, 0.44, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.08, 0.62, 0.72), 0x111827, 1.24, 0.56, -2.48, 0.44, 0, 0),
    ...[-1.95, -0.65, 0.65, 1.95].flatMap(wz => [
      makeTransformedPart(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 10), wz === -1.95 ? 0xdc2626 : 0x334155, -1.78, 0.44, wz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 10), wz === -1.95 ? 0xdc2626 : 0x334155, 1.78, 0.44, wz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8), 0x94a3b8, -1.80, 0.44, wz, 0, 0, Math.PI * 0.5),
      makeTransformedPart(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8), 0x94a3b8, 1.80, 0.44, wz, 0, 0, Math.PI * 0.5),
    ]),
    ...[-2.1, -1.5, -0.9, -0.3, 0.3, 0.9, 1.5, 2.1].flatMap(gz => [
      makeTransformedPart(new THREE.BoxGeometry(1.16, 0.055, 0.09), 0x475569, -1.24, 0.90, gz),
      makeTransformedPart(new THREE.BoxGeometry(1.16, 0.055, 0.09), 0x475569, 1.24, 0.90, gz),
    ]),
    makeTransformedPart(new THREE.BoxGeometry(1.68, 0.64, 4.75), 0x1f2937, 0, 0.72, -0.1),
    // Crimson alpine cab + silver side accent stripe + lower boarding steps
    makeTransformedPart(new THREE.BoxGeometry(2.38, 1.48, 2.68), 0xdc2626, 0, 1.56, 0.55),
    makeTransformedPart(new THREE.BoxGeometry(2.42, 0.12, 2.52), 0xe2e8f0, 0, 1.18, 0.52),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.06, 0.52), 0x94a3b8, -1.26, 0.96, 1.05),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.06, 0.52), 0x94a3b8, 1.26, 0.96, 1.05),
    // Smoked sapphire wrap-around cab glass + subtle sky reflection band + corner A-pillars + twin windshield wipers
    makeTransformedPart(new THREE.BoxGeometry(2.42, 0.78, 1.44), 0x1e3a5f, 0, 1.79, 1.20),
    makeTransformedPart(new THREE.BoxGeometry(2.43, 0.14, 1.45), 0x3b82f6, 0, 2.08, 1.20),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.86, 0.14), 0x0f172a, -1.16, 1.79, 1.86),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.86, 0.14), 0x0f172a, 1.16, 1.79, 1.86),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.54, 0.04), 0x0f172a, -0.44, 1.72, 1.94, 0, 0, -0.26),
    makeTransformedPart(new THREE.BoxGeometry(0.05, 0.54, 0.04), 0x0f172a, 0.44, 1.72, 1.94, 0, 0, -0.26),
    // Properly bracketed dual side mirrors attached to forward A-pillars (zero floating silhouette over window)
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.04, 0.04), 0x1e293b, -1.32, 2.06, 1.82),
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.04, 0.04), 0x1e293b, -1.32, 1.66, 1.82),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.42, 0.12), 0x0f172a, -1.46, 1.86, 1.82),
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.04, 0.04), 0x1e293b, 1.32, 2.06, 1.82),
    makeTransformedPart(new THREE.BoxGeometry(0.28, 0.04, 0.04), 0x1e293b, 1.32, 1.66, 1.82),
    makeTransformedPart(new THREE.BoxGeometry(0.08, 0.42, 0.12), 0x0f172a, 1.46, 1.86, 1.82),
    // Charcoal roof rack + forward snow-visor overhang
    makeTransformedPart(new THREE.BoxGeometry(2.28, 0.10, 2.66), 0x1e293b, 0, 2.34, 0.62),
    // Sloped rear engine deck + louvered intake grille + twin chrome exhaust stacks with dark heat-shields
    makeTransformedPart(new THREE.BoxGeometry(2.24, 0.72, 2.10), 0x991b1b, 0, 1.28, -1.55),
    makeTransformedPart(new THREE.BoxGeometry(1.88, 0.12, 1.65), 0x334155, 0, 1.68, -1.55),
    makeTransformedPart(new THREE.CylinderGeometry(0.075, 0.085, 1.38, 8), 0xcbd5e1, -0.82, 2.16, -0.92),
    makeTransformedPart(new THREE.CylinderGeometry(0.075, 0.085, 1.38, 8), 0xcbd5e1, 0.82, 2.16, -0.92),
    makeTransformedPart(new THREE.CylinderGeometry(0.105, 0.105, 0.68, 8), 0x334155, -0.82, 1.98, -0.92),
    makeTransformedPart(new THREE.CylinderGeometry(0.105, 0.105, 0.68, 8), 0x334155, 0.82, 1.98, -0.92),
    // Twin warm LED cab headlight pods + roof floodlight bar + rear tiller work-lights
    makeTransformedPart(new THREE.BoxGeometry(0.42, 0.22, 0.14), 0xfef3c7, -0.80, 1.34, 1.92),
    makeTransformedPart(new THREE.BoxGeometry(0.42, 0.22, 0.14), 0xfef3c7, 0.80, 1.34, 1.92),
    makeTransformedPart(new THREE.BoxGeometry(1.36, 0.14, 0.14), 0xfef9c3, 0, 2.38, 1.92),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.14, 0.12), 0xfef3c7, -0.78, 2.36, -0.70),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.14, 0.12), 0xfef3c7, 0.78, 2.36, -0.70),
    // Articulated 12-way alpine plow blade + angled side wings + yellow safety tips + chrome hydraulic arms
    makeTransformedPart(new THREE.BoxGeometry(3.85, 0.84, 0.34), 0x334155, 0, 0.56, 3.16, -0.18, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(3.85, 0.20, 0.12), 0x94a3b8, 0, 1.02, 3.04, -0.12, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.18, 0.80, 0.28), 0x475569, -2.35, 0.55, 3.36, -0.16, 0.34, 0),
    makeTransformedPart(new THREE.BoxGeometry(1.18, 0.80, 0.28), 0x475569, 2.35, 0.55, 3.36, -0.16, -0.34, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.20, 0.78, 0.30), 0xfacc15, -2.86, 0.55, 3.55, -0.16, 0.34, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.20, 0.78, 0.30), 0xfacc15, 2.86, 0.55, 3.55, -0.16, -0.34, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.24, 1.20), 0x334155, -0.95, 0.48, 2.55),
    makeTransformedPart(new THREE.BoxGeometry(0.24, 0.24, 1.20), 0x334155, 0.95, 0.48, 2.55),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.06, 1.10, 6), 0xe2e8f0, -0.62, 0.82, 2.58, 1.25, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.06, 0.06, 1.10, 6), 0xe2e8f0, 0.62, 0.82, 2.58, 1.25, 0, 0),
    // Rear hydraulic boom arms + wide AlpinFlex corduroy tiller hood + ribbed white finisher comb + red/white end wings
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.20, 1.05), 0x334155, -0.64, 0.58, -2.55, 0.26, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(0.22, 0.20, 1.05), 0x334155, 0.64, 0.58, -2.55, 0.26, 0, 0),
    makeTransformedPart(new THREE.CylinderGeometry(0.055, 0.055, 0.92, 6), 0xe2e8f0, 0, 0.76, -2.58, 1.15, 0, 0),
    makeTransformedPart(new THREE.BoxGeometry(5.8, 0.34, 0.98), 0xf8fafc, 0, 0.26, -3.22),
    makeTransformedPart(new THREE.BoxGeometry(5.6, 0.26, 0.44), 0xdc2626, 0, 0.52, -2.92),
    makeTransformedPart(new THREE.BoxGeometry(5.72, 0.14, 0.12), 0x1e293b, 0, 0.14, -3.72),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.52, 0.88), 0xef4444, -2.88, 0.42, -3.18),
    makeTransformedPart(new THREE.BoxGeometry(0.14, 0.52, 0.88), 0xef4444, 2.88, 0.42, -3.18),
    makeTransformedPart(new THREE.CylinderGeometry(0.16, 0.16, 0.25, 8), 0xf59e0b, 0, 2.40, 0.95),
  ];
  const catMesh = new THREE.Mesh(mergeParts(catParts), new THREE.MeshLambertMaterial({ vertexColors: true }));
  catMesh.castShadow = true;
  catMesh.receiveShadow = true;
  snowcat.add(catMesh);

  // Flashing amber roof strobe beacon for live watchable grooming passes
  const snowcatBeaconMat = new THREE.MeshLambertMaterial({
    color: 0xfbbf24,
    emissive: 0xff9f0a,
    emissiveIntensity: 0.4,
  });
  const beaconMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.22, 0.30, 8), snowcatBeaconMat);
  beaconMesh.position.set(0, 2.48, 0.95);
  snowcat.add(beaconMesh);

  return {
    liftTerminal: termGroup,
    liftPylon: buildSingleLambertMesh(mergeParts(pylonParts)),
    chair6Pack: buildSingleLambertMesh(mergeParts(chairParts)),
    gondolaCabin,
    gondolaWindowMat,
    chalet,
    chaletWindowMats,
    rfidGate: buildSingleLambertMesh(mergeParts(rfidParts)),
    rfidArm: buildSingleLambertMesh(mergeParts(rfidArmParts)),
    pisteMarker,
    safetyNet,
    slowSign,
    snowGun: buildSingleLambertMesh(mergeParts(snowGunParts)),
    trailSignpost: buildSingleLambertMesh(mergeParts(signpostParts)),
    skiRack: buildSingleLambertMesh(mergeParts(rackParts)),
    snowcat,
    snowcatBeaconMat,
  };
}

/** Builds all lightweight procedural diorama assets cleanly with zero external .glb fetches. */
export function buildProceduralDioramaKit(): ProceduralDioramaKit {
  const pine = buildLowPolyPineAsset();
  const birch = buildSnowBirchAsset();
  const fir = buildSubalpineFirAsset();
  const rock = buildAlpineRockAsset();
  const skier = buildSkierMeshes();
  const boarder = buildBoarderMeshes();
  const structures = buildStructures();

  return {
    pineMeshGeo: pine.geometry,
    pineMeshMat: pine.material,
    birchMeshGeo: birch.geometry,
    birchMeshMat: birch.material,
    firMeshGeo: fir.geometry,
    firMeshMat: fir.material,
    rockMeshGeo: rock.geometry,
    rockMeshMat: rock.material,
    ...skier,
    ...boarder,
    ...structures,
  };
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface BotanicalSpruceAssets {
  trunkGeometry: THREE.BufferGeometry;
  trunkMaterial: THREE.MeshStandardMaterial;
  canopyGeometry: THREE.BufferGeometry;
  canopyMaterial: THREE.MeshStandardMaterial;
  canopyDepthMaterial: THREE.MeshDepthMaterial;
  aoDiscGeometry: THREE.BufferGeometry;
  aoDiscMaterial: THREE.MeshBasicMaterial;
}

function seededRand(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates high-DPI 1024x1024 Norway Spruce bough diffuse+alpha texture with thousands
 * of feathery individual needles, clumped wind-drifted snow caps, and core AO shading.
 */
function createSpruceBoughTextures(): {
  map: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
} {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Transparent dark-pine RGB background prevents bright halos under bilinear mipfiltering
  ctx.clearRect(0, 0, size, size);

  const rand = seededRand(81421);

  // 1. Central woody branch spine & tapering forked sub-twigs
  ctx.lineCap = 'round';
  const drawBranch = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, color: string): void => {
    ctx.strokeStyle = color;
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      ctx.lineWidth = w0 + (w1 - w0) * t0;
      ctx.beginPath();
      ctx.moveTo(x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0);
      ctx.lineTo(x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1);
      ctx.stroke();
    }
  };

  drawBranch(512, 1004, 512, 52, 16, 3, '#2d1e15');

  const needlePalette = ['#09190f', '#0f2618', '#153220', '#1c4029', '#234a31'];

  // Paint ~24 paired sub-branches radiating up along spine
  const branchSpecs: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (let b = 0; b < 22; b++) {
    const t = b / 22;
    const yRoot = 960 - t * 870;
    const span = (1 - t * 0.78) * 395 * (0.82 + rand() * 0.3);
    const rise = 65 + (1 - t) * 75 + rand() * 35;

    for (const side of [-1, 1]) {
      const tipX = 512 + side * span;
      const tipY = Math.max(42, yRoot - rise);
      drawBranch(512, yRoot, tipX, tipY, 5.5 * (1 - t * 0.55), 1.5, '#332218');
      branchSpecs.push({ x0: 512, y0: yRoot, x1: tipX, y1: tipY });
    }
  }
  // Top apex shoot
  branchSpecs.push({ x0: 512, y0: 140, x1: 512, y1: 28 });

  // 2. Render ~5,200 crisp feathery pine needles along every twig
  for (const br of branchSpecs) {
    const len = Math.hypot(br.x1 - br.x0, br.y1 - br.y0);
    const ang = Math.atan2(br.y1 - br.y0, br.x1 - br.x0);
    const needleCount = Math.floor(len * 0.56);

    for (let n = 0; n < needleCount; n++) {
      const u = n / Math.max(1, needleCount);
      const px = br.x0 + (br.x1 - br.x0) * u + (rand() - 0.5) * 4;
      const py = br.y0 + (br.y1 - br.y0) * u + (rand() - 0.5) * 4;
      const side = n % 2 === 0 ? 1 : -1;
      const spread = ang + side * (0.42 + rand() * 0.58);
      const nLen = (18 + rand() * 24) * (1 - u * 0.32);

      // Darken needles deep toward base trunk (y -> 1000) for core canopy AO
      const coreAo = Math.min(1, 0.42 + (1 - py / size) * 0.45 + Math.abs(px - 512) / 512 * 0.45);
      ctx.strokeStyle = needlePalette[Math.floor(rand() * needlePalette.length)];
      ctx.globalAlpha = 0.85 * Math.min(1, coreAo + 0.15);
      ctx.lineWidth = 1.6 + rand() * 1.4;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(spread) * nLen, py + Math.sin(spread) * nLen);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1.0;

  // 3. Organic wet clumped alpine snow resting on upper branch surfaces (leaving green needle tips exposed!)
  ctx.globalCompositeOperation = 'source-atop';
  // Soft cool shaded snow base pockets
  for (let i = 0; i < 65; i++) {
    const t = rand();
    const y = 90 + t * 810;
    const maxW = (1 - (1 - t) * 0.25) * 260 * Math.pow(t, 0.35);
    const x = 512 + (rand() - 0.5) * maxW * 1.3;
    const rx = 20 + rand() * 44;
    const ry = 10 + rand() * 20;

    // Cool glacier-blue underside shadow of snow clump
    ctx.fillStyle = 'rgba(176, 198, 224, 0.86)';
    ctx.beginPath();
    ctx.ellipse(x, y + 5, rx * 0.96, ry * 0.95, (rand() - 0.5) * 0.4, 0, Math.PI * 2);
    ctx.fill();

    // Bright powdery snow crest
    ctx.fillStyle = 'rgba(241, 246, 252, 0.94)';
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.88, ry * 0.80, (rand() - 0.5) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Interior trunk AO radial shadow fade
  const aoGrad = ctx.createRadialGradient(512, 950, 20, 512, 820, 440);
  aoGrad.addColorStop(0.0, 'rgba(6, 12, 18, 0.62)');
  aoGrad.addColorStop(0.45, 'rgba(8, 16, 22, 0.22)');
  aoGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = aoGrad;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  // Soft Tree Snow-Well AO Decal Texture
  const aoCanvas = document.createElement('canvas');
  aoCanvas.width = 128;
  aoCanvas.height = 128;
  const aoCtx = aoCanvas.getContext('2d')!;
  const rad = aoCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  rad.addColorStop(0.0, 'rgba(26, 44, 72, 0.44)');
  rad.addColorStop(0.55, 'rgba(38, 60, 94, 0.18)');
  rad.addColorStop(1.0, 'rgba(48, 72, 108, 0.0)');
  aoCtx.fillStyle = rad;
  aoCtx.fillRect(0, 0, 128, 128);
  const aoMap = new THREE.CanvasTexture(aoCanvas);
  aoMap.needsUpdate = true;

  return { map, aoMap };
}

/** Creates one curved, snow-drooped V-cupped spruce bough card extending outward along +Z. */
function makeBoughCardGeometry(length: number, width: number, droopY: number): THREE.BufferGeometry {
  const segX = 2;
  const segZ = 3;
  const geo = new THREE.PlaneGeometry(width, length, segX, segZ);
  geo.rotateX(-Math.PI / 2); // now X in [-width/2, +width/2], Z in [-length/2, +length/2], UV.y=0 at -Z? Check below!

  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  // Re-map vertices so branch stem attaches at origin (z = 0, uv.y = 0 -> bottom of canvas) and tip at z = +length (uv.y = 1 -> top of canvas)
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vz = Math.max(0, pos.getZ(i) + length * 0.5); // clamp >= 0 prevents Math.pow(-eps, 1.35) === NaN!
    const t = Math.min(1, Math.max(0, vz / length)); // [0 .. 1]
    const uX = vx / (width * 0.5); // -1 .. +1

    // Natural graceful bough arch + slight upward needle curl at extreme tip + transverse V-cup
    const archY = -droopY * Math.pow(t, 1.35) + 0.12 * Math.max(0, t - 0.78) * length;
    const vCup = Math.abs(uX) * 0.14 * width * (1 - t * 0.5);
    pos.setXYZ(i, vx, archY + vCup, vz);

    // Canvas row y=1024 (stem base) corresponds to Three.js texture uv.y = 0 when flipY=true!
    uv.setXY(i, 0.5 + uX * 0.5, t);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds volumetric Norway spruce trunk + 48 golden-angle alpha-cutout bough cards
 * with hemispherical normal blending for photorealistic directional lighting & lacy shadows.
 */
export function buildBotanicalSpruceAssets(): BotanicalSpruceAssets {
  const { map, aoMap } = createSpruceBoughTextures();

  // 1. Furrowed Dark Spruce Trunk (anchored down to y = -1.1m so hillside bases never float)
  const trunkGeometry = new THREE.CylinderGeometry(0.055, 0.30, 12.2, 8, 1);
  trunkGeometry.translate(0, 5.0, 0);
  const trunkMaterial = new THREE.MeshStandardMaterial({
    color: 0x35251a,
    roughness: 0.92,
    metalness: 0.0,
  });

  // 2. 38 Golden-Angle Spiral Whorls + Top Leader Spire (crisp silhouette at 60 FPS)
  const rand = seededRand(99213);
  const boughGeos: THREE.BufferGeometry[] = [];
  const goldenAngle = 2.3999632; // ~137.508 deg
  const totalBoughs = 38;

  for (let i = 0; i < totalBoughs; i++) {
    const hFrac = i / (totalBoughs - 1); // 0 bottom -> 1 top
    const y = 1.25 + hFrac * 9.85 + (rand() - 0.5) * 0.25;
    const radiusScale = Math.pow(1 - hFrac * 0.84, 0.85);
    const bLen = (3.45 * radiusScale + 0.55) * (0.90 + rand() * 0.20);
    const bWidth = bLen * (0.76 + rand() * 0.14);
    const droop = bLen * (0.28 + (1 - hFrac) * 0.22);

    const card = makeBoughCardGeometry(bLen, bWidth, droop);
    const yaw = i * goldenAngle + (rand() - 0.5) * 0.24;
    const roll = (rand() - 0.5) * 0.22;
    const tiltUp = -0.18 + hFrac * 0.32;

    const m = new THREE.Matrix4()
      .makeTranslation(0, y, 0)
      .multiply(new THREE.Matrix4().makeRotationY(yaw))
      .multiply(new THREE.Matrix4().makeRotationX(tiltUp))
      .multiply(new THREE.Matrix4().makeRotationZ(roll));
    card.applyMatrix4(m);
    boughGeos.push(card);
  }

  // Crossed top spire tuft (y = 10.6 .. 12.1m)
  for (let s = 0; s < 3; s++) {
    const topCard = makeBoughCardGeometry(1.55, 0.95, 0.08);
    const m = new THREE.Matrix4()
      .makeTranslation(0, 10.65, 0)
      .multiply(new THREE.Matrix4().makeRotationY((s * Math.PI) / 3))
      .multiply(new THREE.Matrix4().makeRotationX(-Math.PI * 0.44));
    topCard.applyMatrix4(m);
    boughGeos.push(topCard);
  }

  const canopyGeometry = mergeGeometries(boughGeos, false)!;
  for (const g of boughGeos) g.dispose();

  // Hemispherical Normal Transfer: blend local card normal with spherical tree envelope normal
  const posAttr = canopyGeometry.attributes.position;
  const normAttr = canopyGeometry.attributes.normal;
  const hemiN = new THREE.Vector3();
  const localN = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    hemiN.set(x, (y - 3.0) * 0.28 + 1.8, z).normalize();
    localN.fromBufferAttribute(normAttr, i);
    localN.lerp(hemiN, 0.78).normalize();
    normAttr.setXYZ(i, localN.x, localN.y, localN.z);
  }
  canopyGeometry.computeBoundingSphere();

  const canopyMaterial = new THREE.MeshStandardMaterial({
    map,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.78,
    metalness: 0.0,
  });

  const canopyDepthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map,
    alphaTest: 0.42,
  });

  // 3. Tree Snow-Well AO Shadow Disc
  const aoDiscGeometry = new THREE.PlaneGeometry(5.6, 5.6);
  aoDiscGeometry.rotateX(-Math.PI / 2);
  const aoDiscMaterial = new THREE.MeshBasicMaterial({
    map: aoMap,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  return {
    trunkGeometry,
    trunkMaterial,
    canopyGeometry,
    canopyMaterial,
    canopyDepthMaterial,
    aoDiscGeometry,
    aoDiscMaterial,
  };
}

#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TerrariumSampler } from './terrain-dem.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '../src/sim/resorts/sectors');

const GRID_W = 129;
const GRID_H = 161;
const WORLD_MIN_X = -210;
const WORLD_MAX_X = 210;
const WORLD_MIN_Z = -325;
const WORLD_MAX_Z = 325;
const SNOW_MIN_X = -180;
const SNOW_MAX_X = 180;
const SNOW_MIN_Z = -295;
const SNOW_MAX_Z = 285;

const JP_TO_EN = new Map([
  ['ファミリーコース', 'Family Course'],
  ['アルペンコース', 'Alpen Course'],
  ['センターコース', 'Center Course'],
  ['フリココース', 'Furiko Course'],
  ['スーパーコース', 'Super Course'],
  ['白樺コース', 'Shirakaba Course'],
  ['高原コース', 'Kogen Course'],
  ['林間コース', 'Rinkan Forest'],
  ['国体コース', 'Kokutai Course'],
  ['望羊コース', 'Boyo Course'],
  ['ジャンボコース', 'Jumbo Course'],
  ['グリーンコース', 'Green Course'],
  ['温泉沢コース', 'Onsenzawa Bowl'],
  ['第2の壁', 'Daini Wall'],
  ['第1の壁', 'Daiichi Wall'],
  ['ダイナミックコース', 'Dynamic Course'],
  ['ホリデーコース', 'Holiday Course'],
  ['みはらしコース', 'Miharashi Course'],
  ['粉雪コース', 'Powder Snow Run'],
  ['パノラマコース', 'Panorama Course'],
  ['ようていサンセット', 'Yotei Sunset'],
  ['Youtei Sunset', 'Yotei Sunset'],
  ['見晴コース', 'Miharashi'],
  ['千の木コース', 'Sennoki'],
  ['Holiday', 'Holiday'],
  ['Green', 'Green'],
  ['Super', 'Super'],
  ['Miharashi', 'Miharashi'],
  ['Alpen', 'Alpen'],
  ['Sennoki', 'Sennoki'],
  ['Boyo', 'Boyo'],
  ['Konayuki', 'Konayuki'],
  ['Center', 'Center'],
  ['Shirakaba', 'Shirakaba'],
  ['Family', 'Family'],
  ['エースファミリークワッド', 'Ace Family Quad'],
  ['エースゴンドラ', 'Ace Gondola'],
  ['キングホリデー第1ペア', 'King Holiday Pair #1'],
  ['エース第3ペアリフト', 'Ace Pair Lift #3'],
  ['エース第4ペア', 'Ace Pair Lift #4'],
  ['キング第３リフト', 'King Lift #3'],
  ['キング第3リフト', 'King Lift #3'],
  ['スインギングモンキー', 'Swinging Monkey Lift'],
  ['ワンダーランドチェアA線', 'Wonderland Chair A'],
  ['KT22 Express', 'KT-22 Express'],
  ["Moseley's (aka West Face)", "Moseley's"],
  ['J7', 'J7 Rainbow Chair'],
  ['J6', 'J6 Chair'],
  ['イゾラゴンドラ', 'Isola Gondola'],
  ['イーストゴンドラ２号線', 'East Gondola #2'],
  ['イーストゴンドラ １号線', 'East Gondola #1'],
  ['イーストクワッド', 'East Quad'],
  ['イゾラ第１クワッド', 'Isola Quad #1'],
  ['イゾラ第２クワッド', 'Isola Quad #2'],
  ['イゾラ第３クワッド', 'Isola Quad #3'],
  ['イゾラ第4クワッド', 'Isola Quad #4'],
  ['イゾラ第５ペア', 'Isola Pair #5'],
  ['スティームボートA', 'Steamboat A'],
  ['スティームボートB', 'Steamboat B'],
  ['ヘブンリーキャニオン', 'Heavenly Canyon'],
  ['ヘブンリースピリット', 'Heavenly Spirit'],
  ['ヘブンリービュー', 'Heavenly View'],
  ['イゾラグラン', 'Isola Grand'],
]);

const RESORT_POD_CONFIGS = [
  {
    resortId: 'heavenly-tahoe',
    podId: 'heavenly-canyon',
    podName: 'Canyon & Ridge Sector',
    bbox: [38.916, -119.936, 38.936, -119.916],
    liftMatch: /Powderbowl Express|Gunbarrel Express|Canyon Express/i,
    preferMaxExtentM: 1700,
    targetRuns: 8,
  },
  {
    resortId: 'palisades-tahoe',
    podId: 'palisades-kt22',
    podName: 'KT-22 & Exhibition Sector',
    bbox: [39.180, -120.256, 39.198, -120.227],
    liftMatch: /KT-?22 Express/i,
    preferMaxExtentM: 1850,
    targetRuns: 10,
  },
  {
    resortId: 'kirkwood-tahoe',
    podId: 'kirkwood-cornice',
    podName: 'Cornice & Sentinel Bowl',
    bbox: [38.666, -120.082, 38.690, -120.056],
    liftMatch: /Cornice Express/i,
    preferMaxExtentM: 1750,
    targetRuns: 8,
  },
  {
    resortId: 'northstar-tahoe',
    podId: 'northstar-comstock',
    podName: 'Comstock & Backside Sector',
    bbox: [39.240, -120.145, 39.268, -120.118],
    liftMatch: /Comstock Express/i,
    preferMaxExtentM: 1900,
    targetRuns: 8,
  },
  {
    resortId: 'mammoth-ca',
    podId: 'mammoth-broadway',
    podName: 'Main Lodge / Stump Alley',
    bbox: [37.632, -119.044, 37.653, -119.024],
    liftMatch: /Broadway Express|Stump Alley Express|Face Lift Express/i,
    preferMaxExtentM: 1850,
    targetRuns: 8,
  },
  {
    resortId: 'june-ca',
    podId: 'june-rainbow',
    podName: 'June Rainbow Summit',
    bbox: [37.738, -119.090, 37.766, -119.055],
    liftMatch: /J7|Rainbow/i,
    preferMaxExtentM: 1600,
    targetRuns: 8,
  },
  {
    resortId: 'whistler-bc',
    podId: 'whistler-harmony',
    podName: 'Harmony Bowl Sector',
    bbox: [50.055, -122.965, 50.072, -122.942],
    liftMatch: /Peak Express|Harmony 6 Express/i,
    preferMaxExtentM: 1850,
    targetRuns: 8,
  },
  {
    resortId: 'cypress-bc',
    podId: 'cypress-strachan',
    podName: 'Mt. Strachan & Lions Express',
    bbox: [49.388, -123.220, 49.410, -123.190],
    liftMatch: /Lions Express Quad/i,
    preferMaxExtentM: 1650,
    targetRuns: 8,
  },
  {
    resortId: 'niseko-jp',
    podId: 'niseko-hirafu',
    podName: 'Grand Hirafu & Peak Gates',
    bbox: [42.856, 140.660, 42.879, 140.703],
    liftMatch: /Ace Gondola|エースゴンドラ/i,
    anchorBaseLatLon: { lat: 42.8615, lon: 140.6978 },
    anchorSummitLatLon: { lat: 42.8712, lon: 140.6632 },
    preferMaxExtentM: 2800,
    targetRuns: 10,
  },
  {
    resortId: 'rusutsu-jp',
    podId: 'rusutsu-isola',
    podName: 'Mt. Isola & Steamboat Sector',
    bbox: [42.709, 140.895, 42.748, 140.942],
    liftMatch: /Isola Gondola|イゾラゴンドラ/i,
    preferMaxExtentM: 2900,
    targetRuns: 8,
  },
];

const SIGNATURE_DIFFICULTY_OVERRIDES = new Map([
  ['Glacier Bowl', 'expert'],
  ['Peak Gate G3', 'expert'],
  ["Moseley's", 'expert'],
  ['Fingers', 'expert'],
  ['2nd West Face', 'expert'],
  ["Tom's Tumble", 'expert'],
  ['Easy Street', 'easy'],
  ['Bowl Chute 1', 'advanced'],
  ['Powder Bowl', 'advanced'],
  ['Harmony Bowl', 'advanced'],
  ['Little Whistler Bowl', 'advanced'],
]);

const PALISADES_PRIORITY_BONUSES = new Map([
  ["Moseley's", 1700],
  ['Fingers', 1650],
  ["Women's Downhill", 1550],
  ['Mountain Run', 1500],
  ['Easy Street', 1480],
  ['Red Dog Ridge', 1420],
  ['Rock Garden', 1360],
  ['Nose', 1300],
  ['Home Run', 1250],
  ['Sunnyside', 1200],
  ['2nd West Face', 1180],
  ["Julia's Gold", 1120],
  ['The Saddle', -600],
  ['Snow King Road', -600],
]);

const WHISTLER_PRIORITY_BONUSES = new Map([
  ['Glacier Bowl', 1500],
  ["Pika's Traverse", 1450],
  ['Harmony Bowl', 1400],
  ['Little Whistler Bowl', 1350],
  ['Harmony Ridge', 1200],
  ['Harmony Piste', 1150],
  ['GS Run', 1100],
  ['Ridge Run', 1050],
]);

const NISEKO_PRIORITY_BONUSES = new Map([
  ['Peak Gate G3', 2400],
  ['Super', 1600],
  ['Holiday', 1550],
  ['Miharashi', 1480],
  ['Yotei Sunset', 1440],
  ['Center', 1400],
  ['Konayuki', 1320],
  ['Alpen', 1260],
  ['Green', 1200],
  ['Shirakaba', 1150],
  ['Family', 880],
  ['Sennoki', 820],
  ['Boyo', 780],
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeName(rawName, tags = {}) {
  if (tags['name:en'] && tags['name:en'].trim()) {
    return tags['name:en'].trim();
  }
  const s = (rawName || '').trim();
  if (!s) return '';
  if (JP_TO_EN.has(s)) return JP_TO_EN.get(s);
  return s;
}

function normalizeDifficulty(raw, name = '', maxPitchDeg = 0) {
  const s = String(raw || '').toLowerCase();
  if (s === 'novice' || s === 'easy') return 'easy';
  if (s === 'intermediate') return 'intermediate';
  if (s === 'advanced') return 'advanced';
  if (s === 'expert' || s === 'freeride' || s === 'extreme') return 'expert';
  if (/glacier\s*bowl|face|wall/i.test(name)) return 'expert';
  if (/bowl|chute|cornice/i.test(name)) return 'advanced';
  if (maxPitchDeg >= 35) return 'expert';
  if (maxPitchDeg >= 27) return 'advanced';
  return 'intermediate';
}

async function fetchOsmBboxWays(bbox) {
  const [s, w, n, e] = bbox;
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w},${s},${e},${n}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AlpineSkiSim/1.0',
    },
  });
  if (!res.ok) throw new Error(`OSM 0.6 map.json HTTP ${res.status} for ${bbox.join(',')}`);
  const data = await res.json();
  const nodeMap = new Map();
  for (const el of data.elements || []) {
    if (el.type === 'node') nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
  }
  const ways = [];
  for (const el of data.elements || []) {
    if (el.type !== 'way' || !Array.isArray(el.nodes) || el.nodes.length < 2) continue;
    if (!el.tags?.aerialway && el.tags?.['piste:type'] !== 'downhill') continue;
    const geometry = el.nodes.map((id) => nodeMap.get(id)).filter(Boolean);
    if (geometry.length < 2) continue;
    const isClosed =
      el.tags?.area === 'yes' || (el.nodes.length > 2 && el.nodes[0] === el.nodes[el.nodes.length - 1]);
    ways.push({
      id: el.id,
      type: 'way',
      tags: el.tags,
      geometry,
      isClosed,
    });
  }
  return ways;
}

async function queryOverpass(ql) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
  ];
  for (const url of endpoints) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          signal: AbortSignal.timeout(45000),
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json',
            'User-Agent': 'AlpineSkiSim/1.0',
          },
          body: 'data=' + encodeURIComponent(ql),
        });
        if (!res.ok) {
          console.warn(`Overpass ${url} HTTP ${res.status}, retrying...`);
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        return await res.json();
      } catch (err) {
        console.warn(`Overpass ${url} error: ${err.message}`);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }
  throw new Error('All Overpass endpoints failed');
}

function projectBasis(baseLatLon, summitLatLon, midLat) {
  const cosMid = Math.cos((midLat * Math.PI) / 180);
  const metersPerDegLat = 111132;
  const metersPerDegLon = 111320 * cosMid;
  const dEast = (baseLatLon.lon - summitLatLon.lon) * metersPerDegLon;
  const dNorth = (baseLatLon.lat - summitLatLon.lat) * metersPerDegLat;
  const chordM = Math.hypot(dEast, dNorth);
  const bearingDeg = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;
  const brad = (bearingDeg * Math.PI) / 180;
  // Pure right-handed rotation from (East, -North) -> (X, Z), zero mirror flip, matching solar convention
  const exE = -Math.cos(brad);
  const exN = Math.sin(brad);
  const ezE = Math.sin(brad);
  const ezN = Math.cos(brad);
  return { chordM, bearingDeg, exE, exN, ezE, ezN, metersPerDegLat, metersPerDegLon };
}

function resamplePolyline(pts, spacingM = 16) {
  if (pts.length <= 2) return pts.slice();
  const out = [{ ...pts[0] }];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (d < 1e-3) continue;
    acc += d;
    if (acc >= spacingM || i === pts.length - 1) {
      out.push({ ...b });
      acc = 0;
    }
  }
  if (out.length === 1) out.push({ ...pts[pts.length - 1] });
  return out;
}

function polylineLength(pts) {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    sum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  return sum;
}

function resamplePolylineByFrac(pts, count = 16) {
  if (pts.length === 0) return [];
  if (pts.length === 1) return Array.from({ length: count }, () => ({ ...pts[0] }));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  const total = Math.max(1e-4, cum[cum.length - 1]);
  const out = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / (count - 1)) * total;
    while (j + 1 < cum.length && cum[j + 1] < target) j++;
    const a = pts[j];
    const b = pts[Math.min(pts.length - 1, j + 1)];
    const segLen = Math.max(1e-4, cum[Math.min(cum.length - 1, j + 1)] - cum[j]);
    const f = clamp((target - cum[j]) / segLen, 0, 1);
    out.push({
      x: a.x + (b.x - a.x) * f,
      z: a.z + (b.z - a.z) * f,
      dem: a.dem + (b.dem - a.dem) * f,
    });
  }
  return out;
}

/** Extract true fall-line medial centerline from a closed OSM piste area polygon. */
function extractPolygonMedialSpine(pts) {
  if (pts.length < 4) return pts;
  const ring =
    Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].z - pts[pts.length - 1].z) < 2
      ? pts.slice(0, -1)
      : pts.slice();
  if (ring.length < 3) return pts;

  let iTop = 0;
  let iBot = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i].dem > ring[iTop].dem + 0.5 || (Math.abs(ring[i].dem - ring[iTop].dem) <= 0.5 && ring[i].z < ring[iTop].z)) {
      iTop = i;
    }
    if (ring[i].dem < ring[iBot].dem - 0.5 || (Math.abs(ring[i].dem - ring[iBot].dem) <= 0.5 && ring[i].z > ring[iBot].z)) {
      iBot = i;
    }
  }
  if (iTop === iBot) return pts;

  const sideA = [];
  for (let idx = iTop; ; idx = (idx + 1) % ring.length) {
    sideA.push(ring[idx]);
    if (idx === iBot || sideA.length > ring.length + 1) break;
  }
  const sideB = [];
  for (let idx = iTop; ; idx = (idx - 1 + ring.length) % ring.length) {
    sideB.push(ring[idx]);
    if (idx === iBot || sideB.length > ring.length + 1) break;
  }

  const samples = 16;
  const rA = resamplePolylineByFrac(sideA, samples);
  const rB = resamplePolylineByFrac(sideB, samples);
  const spine = [];
  for (let i = 0; i < samples; i++) {
    spine.push({
      x: 0.5 * (rA[i].x + rB[i].x),
      z: 0.5 * (rA[i].z + rB[i].z),
      dem: 0.5 * (rA[i].dem + rB[i].dem),
    });
  }
  return spine;
}

/** Eliminate backward switchbacks/loops while keeping legitimate traverses smooth and downhill-progressing. */
function stripUphillReversals(pts) {
  if (pts.length <= 2) return pts.slice();
  const out = [{ ...pts[0] }];
  let maxZ = pts[0].z;
  for (let i = 1; i < pts.length; i++) {
    const p = { ...pts[i] };
    if (p.z < maxZ - 3.0) {
      continue;
    }
    if (p.z < maxZ) {
      p.z = maxZ;
    } else {
      maxZ = p.z;
    }
    const prev = out[out.length - 1];
    if (Math.hypot(p.x - prev.x, p.z - prev.z) >= 1.5 || i === pts.length - 1) {
      out.push(p);
    }
  }
  if (out.length < 2) {
    return [{ ...pts[0] }, { ...pts[pts.length - 1] }];
  }
  return out;
}

/** Subdivide long segments and resample cleanly so no straight segment jump exceeds stepWu. */
function subdivideAndResample(pts, stepWu = 14) {
  if (pts.length <= 1) return pts.slice();
  const fine = [{ x: pts[0].x, z: pts[0].z }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (d < 1.2 && i < pts.length - 1) continue;
    const divs = Math.max(1, Math.ceil(d / stepWu));
    for (let s = 1; s <= divs; s++) {
      const t = s / divs;
      fine.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  return fine;
}

function buildCurvedBridge(fromPt, toPt, steps = 4) {
  const pts = [];
  const dx = toPt.x - fromPt.x;
  const dz = toPt.z - fromPt.z;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const smoothT = t * t * (3 - 2 * t);
    pts.push({
      x: fromPt.x + dx * smoothT,
      z: fromPt.z + dz * t,
    });
  }
  return pts;
}

function smoothGridInPlace(grid, w, h, passes = 2) {
  const tmp = new Float32Array(w * h);
  for (let p = 0; p < passes; p++) {
    tmp.set(grid);
    for (let iz = 1; iz < h - 1; iz++) {
      for (let ix = 1; ix < w - 1; ix++) {
        const idx = iz * w + ix;
        const avg =
          tmp[idx] * 4 +
          tmp[idx - 1] +
          tmp[idx + 1] +
          tmp[idx - w] +
          tmp[idx + w] +
          0.5 * (tmp[idx - w - 1] + tmp[idx - w + 1] + tmp[idx + w - 1] + tmp[idx + w + 1]);
        grid[idx] = avg / 10;
      }
    }
  }
}

async function bakeResort(cfg, dem, allWays) {
  const [s, w, n, e] = cfg.bbox;
  const ways = allWays.filter((el) => {
    const g = el.geometry;
    return g.some((pt) => pt.lat >= s && pt.lat <= n && pt.lon >= w && pt.lon <= e);
  });

  // Fetch extra margin DEM around bbox so local-to-lat/lon inverse grid mapping never leaves cached tiles
  const marginLat = 0.012;
  const marginLon = 0.015;
  await dem.prefetchBbox(s - marginLat, w - marginLon, n + marginLat, e + marginLon);

  const lifts = ways.filter(
    (el) => el.tags?.aerialway && /^(chair_lift|gondola|cable_car|funitel|mixed_lift)$/.test(el.tags.aerialway),
  );
  if (lifts.length === 0) throw new Error(`No aerialway found in ${cfg.resortId}`);

  // Pick signature lift matching regex & closest to target sector scale (900..2200m), excluding short stations
  const scoredLifts = lifts
    .map((el) => {
      const p0 = el.geometry[0];
      const p1 = el.geometry[el.geometry.length - 1];
      const lenM = Math.hypot((p1.lon - p0.lon) * 111320 * Math.cos((p0.lat * Math.PI) / 180), (p1.lat - p0.lat) * 111132);
      const name = normalizeName(el.tags?.name, el.tags);
      const matchBonus = cfg.liftMatch.test(el.tags?.name || '') || cfg.liftMatch.test(name) ? 100 : 0;
      const lenScore = lenM >= 600 && lenM <= cfg.preferMaxExtentM ? 40 : lenM >= 400 ? 15 : 0;
      const nameBonus = name ? 10 : 0;
      return { el, name: name || 'Summit Express', lenM, score: matchBonus + lenScore + nameBonus };
    })
    .filter((l) => l.lenM >= 350);
  if (scoredLifts.length === 0) throw new Error(`No usable >350m aerialway found in ${cfg.resortId}`);
  scoredLifts.sort((a, b) => b.score - a.score || b.lenM - a.lenM);
  const chosenLift = scoredLifts[0];

  const g0 = chosenLift.el.geometry[0];
  const gLast = chosenLift.el.geometry[chosenLift.el.geometry.length - 1];
  const elev0 = dem.sampleElevM(g0.lat, g0.lon);
  const elevLast = dem.sampleElevM(gLast.lat, gLast.lon);
  const rawBaseLatLon = elev0 <= elevLast ? g0 : gLast;
  const rawSummitLatLon = elev0 <= elevLast ? gLast : g0;
  const baseLatLon = cfg.anchorBaseLatLon || rawBaseLatLon;
  const summitLatLon = cfg.anchorSummitLatLon || rawSummitLatLon;
  const baseDemM = dem.sampleElevM(baseLatLon.lat, baseLatLon.lon);
  const summitDemM = dem.sampleElevM(summitLatLon.lat, summitLatLon.lon);

  const midLat = (baseLatLon.lat + summitLatLon.lat) * 0.5;
  const midLon = (baseLatLon.lon + summitLatLon.lon) * 0.5;
  const basis = projectBasis(baseLatLon, summitLatLon, midLat);

  // Target lift chord length inside 420x650 world diorama (leaves clear base/summit aprons & flanks)
  const targetLiftSpan = 485;
  const worldUnitsPerMeter = clamp(targetLiftSpan / Math.max(400, basis.chordM), 0.19, 0.85);

  const latLonToLocalXZRaw = (lat, lon) => {
    const dE = (lon - midLon) * basis.metersPerDegLon;
    const dN = (lat - midLat) * basis.metersPerDegLat;
    return {
      x: (dE * basis.exE + dN * basis.exN) * worldUnitsPerMeter,
      z: (dE * basis.ezE + dN * basis.ezN) * worldUnitsPerMeter,
    };
  };

  // Evaluate raw trails first so we can laterally center the pod around the piste centroid (rather than clipping runs on one edge)
  const rawPistes = ways.filter((el) => el.tags?.['piste:type'] === 'downhill');
  const tempProjected = [];
  for (const el of rawPistes) {
    const pts = el.geometry.map((pt) => {
      const xz = latLonToLocalXZRaw(pt.lat, pt.lon);
      return { x: xz.x, z: xz.z, dem: dem.sampleElevM(pt.lat, pt.lon) };
    });
    if (pts[0].dem < pts[pts.length - 1].dem) pts.reverse();
    const midPt = pts[Math.floor(pts.length / 2)];
    if (Math.abs(midPt.x) < 250 && Math.abs(midPt.z) < 330) {
      tempProjected.push(midPt.x);
    }
  }
  const centroidShiftX =
    tempProjected.length > 0
      ? clamp(tempProjected.reduce((a, b) => a + b, 0) / tempProjected.length, -75, 75)
      : 0;

  const latLonToLocalXZ = (lat, lon) => {
    const raw = latLonToLocalXZRaw(lat, lon);
    return { x: raw.x - centroidShiftX, z: raw.z };
  };

  const localXZToLatLon = (wx, wz) => {
    const xRaw = (wx + centroidShiftX) / worldUnitsPerMeter;
    const zRaw = wz / worldUnitsPerMeter;
    const dE = xRaw * basis.exE + zRaw * basis.ezE;
    const dN = xRaw * basis.exN + zRaw * basis.ezN;
    return {
      lat: midLat + dN / basis.metersPerDegLat,
      lon: midLon + dE / basis.metersPerDegLon,
    };
  };

  const liftBaseRaw = latLonToLocalXZ(baseLatLon.lat, baseLatLon.lon);
  const liftSumRaw = latLonToLocalXZ(summitLatLon.lat, summitLatLon.lon);
  // Keep lift endpoints cleanly within diorama apron margins
  const liftBaseX = clamp(liftBaseRaw.x, -130, 130);
  const liftBaseZ = clamp(liftBaseRaw.z, 195, 265);
  const liftSummitX = clamp(liftSumRaw.x, -120, 120);
  const liftSummitZ = clamp(liftSumRaw.z, -278, -210);

  // Group ways by normalized name: prefer 1D centerlines (!isClosed) over area=yes polygons;
  // for polygon-only bowls (like Whistler's Glacier Bowl), extract fall-line medial spines!
  const rawGrouped = new Map();
  let unnamedIdx = 1;
  for (const el of rawPistes) {
    const rawName = normalizeName(el.tags?.name, el.tags);
    const ptsAll = el.geometry.map((pt) => {
      const xz = latLonToLocalXZ(pt.lat, pt.lon);
      return { x: xz.x, z: xz.z, dem: dem.sampleElevM(pt.lat, pt.lon) };
    });
    if (ptsAll.length < 2) continue;
    const isClosed = Boolean(el.isClosed || (ptsAll.length > 3 && Math.hypot(ptsAll[0].x - ptsAll[ptsAll.length - 1].x, ptsAll[0].z - ptsAll[ptsAll.length - 1].z) < 2));

    let cleanPts = isClosed ? extractPolygonMedialSpine(ptsAll) : ptsAll;
    if (cleanPts[0].dem < cleanPts[cleanPts.length - 1].dem) cleanPts.reverse();

    let maxSegDeg = 0;
    let topDem = -Infinity;
    for (let k = 0; k < cleanPts.length; k++) {
      if (cleanPts[k].dem > topDem) topDem = cleanPts[k].dem;
      if (k > 0) {
        const dsM = Math.max(
          2,
          Math.hypot(cleanPts[k].x - cleanPts[k - 1].x, cleanPts[k].z - cleanPts[k - 1].z) / worldUnitsPerMeter,
        );
        const dyM = Math.max(0, cleanPts[k - 1].dem - cleanPts[k].dem);
        maxSegDeg = Math.max(maxSegDeg, (Math.atan2(dyM, dsM) * 180) / Math.PI);
      }
    }

    const clipped = cleanPts.filter((p) => p.x >= -176 && p.x <= 176 && p.z >= -285 && p.z <= 275);
    if (clipped.length < 2) continue;
    const len = polylineLength(clipped);
    if (len < 42) continue;

    let name = rawName;
    let diff = normalizeDifficulty(el.tags?.['piste:difficulty'], name, maxSegDeg);
    if (!name) {
      if (cfg.resortId === 'niseko-jp') {
        if (topDem >= 820 && len >= 75) {
          name = 'Peak Gate G3';
          diff = 'expert';
        } else {
          continue; // skip tiny unnamed connectors on Niseko so real named courses win
        }
      } else if (cfg.resortId === 'palisades-tahoe') {
        continue; // Palisades sector has abundant named OSM pistes
      } else {
        name = `Bowl Chute ${unnamedIdx++}`;
        diff = normalizeDifficulty(el.tags?.['piste:difficulty'], name, maxSegDeg);
      }
    }
    if (SIGNATURE_DIFFICULTY_OVERRIDES.has(name)) {
      diff = SIGNATURE_DIFFICULTY_OVERRIDES.get(name);
    } else if (cfg.resortId === 'niseko-jp' && name === 'Holiday') {
      diff = 'easy';
    }

    const key = rawName ? `${name}::${diff}` : `${name}`;
    if (!rawGrouped.has(key)) {
      rawGrouped.set(key, { name, difficulty: diff, openSegs: [], closedSegs: [] });
    }
    const bucket = rawGrouped.get(key);
    if (isClosed) bucket.closedSegs.push(clipped);
    else bucket.openSegs.push(clipped);
  }

  const byName = new Map();
  for (const [key, b] of rawGrouped.entries()) {
    const segs = b.openSegs.length > 0 ? b.openSegs : b.closedSegs;
    if (segs.length > 0) {
      byName.set(key, { name: b.name, difficulty: b.difficulty, segments: segs });
    }
  }

  const candidateRuns = [];
  for (const entry of byName.values()) {
    // Concatenate contiguous downhill segments cleanly (no uphill stitching!)
    const remaining = entry.segments.map((sPts) => sPts.slice());
    remaining.sort((a, b) => a[0].z - b[0].z);
    while (remaining.length > 0) {
      const cur = remaining.shift();
      let grew = true;
      while (grew) {
        grew = false;
        const endPt = cur[cur.length - 1];
        let bestIdx = -1;
        let bestDist = 48;
        for (let j = 0; j < remaining.length; j++) {
          const stPt = remaining[j][0];
          const d = Math.hypot(stPt.x - endPt.x, stPt.z - endPt.z);
          if (d < bestDist && stPt.z >= endPt.z - 5 && stPt.dem <= endPt.dem + 6) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx >= 0) {
          cur.push(...remaining.splice(bestIdx, 1)[0]);
          grew = true;
        }
      }
      const monoPts = stripUphillReversals(cur);
      const len = polylineLength(monoPts);
      if (len < 48) continue;
      const isNamed = !entry.name.startsWith('Bowl Chute');
      const diffBonus =
        entry.difficulty === 'easy'
          ? 22
          : entry.difficulty === 'intermediate'
            ? 20
            : entry.difficulty === 'advanced'
              ? 16
              : 14;
      const resortBonus =
        cfg.resortId === 'niseko-jp'
          ? NISEKO_PRIORITY_BONUSES.get(entry.name) || 0
          : cfg.resortId === 'palisades-tahoe'
            ? PALISADES_PRIORITY_BONUSES.get(entry.name) ?? 0
            : cfg.resortId === 'whistler-bc'
              ? WHISTLER_PRIORITY_BONUSES.get(entry.name) || 0
              : 0;
      candidateRuns.push({
        name: entry.name,
        difficulty: entry.difficulty,
        rawPts: monoPts,
        len,
        score: len + (isNamed ? 180 : 0) + diffBonus + resortBonus,
      });
    }
  }

  candidateRuns.sort((a, b) => b.score - a.score);

  const targetCount = cfg.targetRuns || 8;
  const selected = [];
  const usedNames = new Set();
  for (const r of candidateRuns) {
    if (selected.length >= targetCount) break;
    if (usedNames.has(r.name)) continue;
    const mid = r.rawPts[Math.floor(r.rawPts.length / 2)];
    const tooClose = selected.some((sRun) => {
      const sm = sRun.rawPts[Math.floor(sRun.rawPts.length / 2)];
      return Math.hypot(sm.x - mid.x, sm.z - mid.z) < 12 && r.name === sRun.name;
    });
    if (tooClose) continue;
    usedNames.add(r.name);
    selected.push(r);
  }
  // If fewer unique names reached targetCount, fill remaining with long disjoint segments
  if (selected.length < targetCount) {
    for (const r of candidateRuns) {
      if (selected.length >= targetCount) break;
      if (selected.includes(r)) continue;
      selected.push(r);
    }
  }

  // Sort summit-starting runs first so feeder branches can snap smoothly to existing upper trunks
  const buildOrder = selected
    .map((r, origIdx) => ({ r, origIdx }))
    .sort((a, b) => a.r.rawPts[0].z - b.r.rawPts[0].z);

  const unloadX = clamp(liftSummitX - Math.sign(liftSummitX || 1) * 10, -145, 145);
  const unloadZ = clamp(liftSummitZ + 12, -268, -170);
  const collectorX = clamp(liftBaseX - Math.sign(liftBaseX || 1) * 6, -145, 145);
  const collectorZ = clamp(liftBaseZ - 10, 175, 255);

  const builtTrails = [];
  const rawTrailOut = new Array(selected.length);

  for (const { r, origIdx } of buildOrder) {
    const corePts = r.rawPts.map((p) => ({ x: p.x, z: p.z }));
    const rawCoreStart = { ...corePts[0] };
    const rawCoreEnd = { ...corePts[corePts.length - 1] };

    // Top feeder: snap smoothly to nearest neighboring trunk run above first point, or curve gently from summit unload
    const first = corePts[0];
    let topPrefix = [];
    if (Math.hypot(first.x - unloadX, first.z - unloadZ) > 38 && first.z > unloadZ + 40) {
      let bestTrunk = null;
      let bestIdx = -1;
      let bestD = 105;
      for (const bt of builtTrails) {
        for (let k = 1; k < bt.pts.length; k++) {
          const p = bt.pts[k];
          if (p.z > first.z - 14) continue;
          const d = Math.hypot(p.x - first.x, p.z - first.z);
          if (d < bestD) {
            bestD = d;
            bestTrunk = bt.pts;
            bestIdx = k;
          }
        }
      }
      if (bestTrunk && bestIdx >= 0) {
        const snapPt = bestTrunk[bestIdx];
        topPrefix = [...bestTrunk.slice(0, bestIdx + 1), ...buildCurvedBridge(snapPt, first, 4)];
      } else {
        const startPt = { x: unloadX, z: unloadZ };
        topPrefix = [startPt, ...buildCurvedBridge(startPt, first, 4)];
      }
    }

    // Bottom collector: snap smoothly to nearest lower trunk run toward base lift, or curve gently to collector
    const last = corePts[corePts.length - 1];
    let botSuffix = [];
    if (Math.hypot(last.x - collectorX, last.z - collectorZ) > 36 && last.z < collectorZ - 40) {
      let bestTrunk = null;
      let bestIdx = -1;
      let bestD = 105;
      for (const bt of builtTrails) {
        for (let k = 0; k < bt.pts.length - 1; k++) {
          const p = bt.pts[k];
          if (p.z < last.z + 14) continue;
          const d = Math.hypot(p.x - last.x, p.z - last.z);
          if (d < bestD) {
            bestD = d;
            bestTrunk = bt.pts;
            bestIdx = k;
          }
        }
      }
      if (bestTrunk && bestIdx >= 0) {
        const snapPt = bestTrunk[bestIdx];
        botSuffix = [...buildCurvedBridge(last, snapPt, 4), ...bestTrunk.slice(bestIdx)];
      } else {
        const endPt = { x: collectorX, z: collectorZ };
        botSuffix = [...buildCurvedBridge(last, endPt, 4), endPt];
      }
    }

    const stitched = [...topPrefix, ...corePts, ...botSuffix];
    const cleanMono = stripUphillReversals(stitched);
    const resampled = subdivideAndResample(cleanMono, 14).map((p) => ({
      x: Number(clamp(p.x, SNOW_MIN_X + 6, SNOW_MAX_X - 6).toFixed(1)),
      z: Number(clamp(p.z, SNOW_MIN_Z + 8, SNOW_MAX_Z - 14).toFixed(1)),
    }));

    // Locate coreStartIdx and coreEndIdx cleanly within resampled array
    let coreStartIdx = 0;
    if (topPrefix.length > 0) {
      let bestS = Infinity;
      for (let i = 0; i < resampled.length - 4; i++) {
        const d = Math.hypot(resampled[i].x - rawCoreStart.x, resampled[i].z - rawCoreStart.z);
        if (d < bestS) {
          bestS = d;
          coreStartIdx = i;
        }
      }
    }
    let coreEndIdx = resampled.length - 1;
    if (botSuffix.length > 0) {
      let bestE = Infinity;
      for (let i = Math.min(resampled.length - 1, coreStartIdx + 3); i < resampled.length; i++) {
        const d = Math.hypot(resampled[i].x - rawCoreEnd.x, resampled[i].z - rawCoreEnd.z);
        if (d < bestE) {
          bestE = d;
          coreEndIdx = i;
        }
      }
    }
    coreStartIdx = clamp(coreStartIdx, 0, Math.max(0, resampled.length - 4));
    coreEndIdx = clamp(coreEndIdx, Math.min(resampled.length - 1, coreStartIdx + 3), resampled.length - 1);

    builtTrails.push({ pts: resampled });
    const halfWidth =
      r.difficulty === 'easy'
        ? 25
        : r.difficulty === 'intermediate'
          ? 22
          : r.difficulty === 'advanced'
            ? 18
            : 16;
    rawTrailOut[origIdx] = {
      id: `${cfg.resortId}-tr-${origIdx}`,
      name: r.name,
      difficulty: r.difficulty,
      halfWidth,
      coreStartIdx,
      coreEndIdx,
      points: resampled,
    };
  }

  const trails = rawTrailOut;

  // Project secondary lifts in the sector for rich trail-map cartography
  const secondaryLifts = [];
  const seenLiftNames = new Set([chosenLift.name]);
  for (const l of scoredLifts) {
    if (l.el === chosenLift.el || secondaryLifts.length >= 6) continue;
    const lg0 = l.el.geometry[0];
    const lg1 = l.el.geometry[l.el.geometry.length - 1];
    const le0 = dem.sampleElevM(lg0.lat, lg0.lon);
    const le1 = dem.sampleElevM(lg1.lat, lg1.lon);
    const lb = le0 <= le1 ? lg0 : lg1;
    const ls = le0 <= le1 ? lg1 : lg0;
    const pBase = latLonToLocalXZ(lb.lat, lb.lon);
    const pSum = latLonToLocalXZ(ls.lat, ls.lon);
    if (
      Math.abs(pBase.x) > 195 ||
      Math.abs(pSum.x) > 195 ||
      Math.abs(pBase.z) > 295 ||
      Math.abs(pSum.z) > 295
    ) {
      continue;
    }
    if (Math.hypot(pSum.x - pBase.x, pSum.z - pBase.z) < 42) continue;
    const lName = l.name || 'Chairlift';
    if (seenLiftNames.has(lName)) continue;
    seenLiftNames.add(lName);
    secondaryLifts.push({
      name: lName,
      type: l.el.tags?.aerialway || 'chair_lift',
      x1: Number(clamp(pBase.x, SNOW_MIN_X + 4, SNOW_MAX_X - 4).toFixed(1)),
      z1: Number(clamp(pBase.z, SNOW_MIN_Z + 6, SNOW_MAX_Z - 6).toFixed(1)),
      x2: Number(clamp(pSum.x, SNOW_MIN_X + 4, SNOW_MAX_X - 4).toFixed(1)),
      z2: Number(clamp(pSum.z, SNOW_MIN_Z + 6, SNOW_MAX_Z - 6).toFixed(1)),
    });
  }

  // Resort landmarks (Gates, Peak vistas) for intuitive trail-map orientation
  const landmarks = [];
  if (cfg.resortId === 'niseko-jp') {
    const g3Trail = trails.find((t) => t.name === 'Peak Gate G3') || trails[0];
    const g3Pt = g3Trail.points[g3Trail.coreStartIdx || 0];
    landmarks.push({ label: 'G3 Peak Gate', kind: 'gate', x: g3Pt.x, z: Math.max(-276, g3Pt.z - 8) });
    const g4Pt = (trails.find((t) => t.name === 'Miharashi') || trails[1]).points[1];
    landmarks.push({ label: 'G4 Bowl', kind: 'gate', x: g4Pt.x, z: Math.max(-276, g4Pt.z - 6) });
    landmarks.push({ label: 'Mt. Yotei 1,898m ▸', kind: 'vista', x: 132, z: 256 });
  } else if (cfg.resortId === 'heavenly-tahoe') {
    landmarks.push({ label: 'Sky Ridge', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-280, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Lake Tahoe ▾', kind: 'vista', x: -16, z: 266 });
  } else if (cfg.resortId === 'palisades-tahoe') {
    const fingersTrail = trails.find((t) => t.name === 'Fingers') || trails.find((t) => t.name === "Moseley's");
    landmarks.push({ label: "Eagle's Nest", kind: 'gate', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({
      label: 'The Fingers',
      kind: 'gate',
      x: Number((fingersTrail?.points[fingersTrail.coreStartIdx || 0]?.x ?? liftSummitX - 18).toFixed(1)),
      z: Number((fingersTrail?.points[fingersTrail.coreStartIdx || 0]?.z ?? -40).toFixed(1)),
    });
    landmarks.push({ label: 'Olympic Village ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else if (cfg.resortId === 'kirkwood-tahoe') {
    landmarks.push({ label: 'Cornice Crest', kind: 'gate', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Carson Pass ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else if (cfg.resortId === 'northstar-tahoe') {
    landmarks.push({ label: 'Mt. Pluto', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Truckee Pines ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else if (cfg.resortId === 'june-ca') {
    landmarks.push({ label: 'Rainbow Summit', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'June Lake ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else if (cfg.resortId === 'whistler-bc') {
    const gTrail = trails.find((t) => t.name === 'Glacier Bowl') || trails[0];
    landmarks.push({ label: 'Glacier Rim', kind: 'gate', x: gTrail.points[0].x, z: gTrail.points[0].z });
    landmarks.push({ label: 'Harmony Ridge', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-280, liftSummitZ - 6).toFixed(1)) });
  } else if (cfg.resortId === 'cypress-bc') {
    landmarks.push({ label: 'Mt. Strachan', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Howe Sound ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else if (cfg.resortId === 'rusutsu-jp') {
    landmarks.push({ label: 'Mt. Isola 994m', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-278, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Lake Toya ▾', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(270, liftBaseZ + 12).toFixed(1)) });
  } else {
    landmarks.push({ label: 'Cornice Ridge', kind: 'peak', x: Number(liftSummitX.toFixed(1)), z: Number(Math.max(-280, liftSummitZ - 6).toFixed(1)) });
    landmarks.push({ label: 'Main Lodge', kind: 'vista', x: Number(liftBaseX.toFixed(1)), z: Number(Math.min(272, liftBaseZ + 12).toFixed(1)) });
  }

  // Sample 129x161 DEM height grid spanning WORLD_MIN_X..MAX_X x WORLD_MIN_Z..MAX_Z
  const demMeters = new Float32Array(GRID_W * GRID_H);
  let minDemGridM = Infinity;
  let maxDemGridM = -Infinity;
  for (let iz = 0; iz < GRID_H; iz++) {
    const wz = WORLD_MIN_Z + (iz / (GRID_H - 1)) * (WORLD_MAX_Z - WORLD_MIN_Z);
    for (let ix = 0; ix < GRID_W; ix++) {
      const wx = WORLD_MIN_X + (ix / (GRID_W - 1)) * (WORLD_MAX_X - WORLD_MIN_X);
      const { lat, lon } = localXZToLatLon(wx, wz);
      const eM = dem.sampleElevM(lat, lon);
      demMeters[iz * GRID_W + ix] = eM;
      if (eM < minDemGridM) minDemGridM = eM;
      if (eM > maxDemGridM) maxDemGridM = eM;
    }
  }

  // Convert to world Y keeping true physical aspect ratio (worldUnitsPerMeter identical along X, Y, Z!)
  const yGrid = new Float32Array(GRID_W * GRID_H);
  for (let i = 0; i < yGrid.length; i++) {
    yGrid[i] = 12.0 + (demMeters[i] - minDemGridM) * worldUnitsPerMeter;
  }

  // Softly smooth 30m DEM quantization steps before trail conditioning
  smoothGridInPlace(yGrid, GRID_W, GRID_H, 2);

  // Helper bilinear read on yGrid
  const readY = (wx, wz) => {
    const u = clamp(((wx - WORLD_MIN_X) / (WORLD_MAX_X - WORLD_MIN_X)) * (GRID_W - 1), 0, GRID_W - 1);
    const v = clamp(((wz - WORLD_MIN_Z) / (WORLD_MAX_Z - WORLD_MIN_Z)) * (GRID_H - 1), 0, GRID_H - 1);
    const ix0 = Math.floor(u);
    const iz0 = Math.floor(v);
    const ix1 = Math.min(GRID_W - 1, ix0 + 1);
    const iz1 = Math.min(GRID_H - 1, iz0 + 1);
    const fx = u - ix0;
    const fz = v - iz0;
    const a = yGrid[iz0 * GRID_W + ix0] * (1 - fx) + yGrid[iz0 * GRID_W + ix1] * fx;
    const b = yGrid[iz1 * GRID_W + ix0] * (1 - fx) + yGrid[iz1 * GRID_W + ix1] * fx;
    return a + (b - a) * fz;
  };

  // Hydrological trail conditioning: guarantee every ski trail descends monotonically toward base lift (no stalling pits!)
  const baseTargetY = readY(liftBaseX, liftBaseZ);
  const trailTargetY = trails.map((tr) => {
    const ys = tr.points.map((p) => readY(p.x, p.z));
    // Gentle minimum longitudinal gradient so long traverses stay shallow instead of carving deep gullies
    ys[ys.length - 1] = Math.min(ys[ys.length - 1], baseTargetY);
    const minGrad = tr.difficulty === 'easy' ? 0.024 : 0.045;
    for (let k = 1; k < ys.length; k++) {
      const d = Math.hypot(tr.points[k].x - tr.points[k - 1].x, tr.points[k].z - tr.points[k - 1].z);
      const minDrop = d * (k >= ys.length - 2 ? Math.min(0.03, minGrad) : minGrad);
      if (ys[k] > ys[k - 1] - minDrop) {
        ys[k] = ys[k - 1] - minDrop;
      }
      ys[k] = Math.max(baseTargetY - 2, ys[k]);
    }
    return ys;
  });

  // Blend conditioned trail heights smoothly across each corridor
  const corrAccum = new Float32Array(GRID_W * GRID_H);
  const weightAccum = new Float32Array(GRID_W * GRID_H);
  const cellStepX = (WORLD_MAX_X - WORLD_MIN_X) / (GRID_W - 1);
  const cellStepZ = (WORLD_MAX_Z - WORLD_MIN_Z) / (GRID_H - 1);

  for (let tIdx = 0; tIdx < trails.length; tIdx++) {
    const tr = trails[tIdx];
    const tys = trailTargetY[tIdx];
    const hw = tr.halfWidth + 10;
    for (let iz = 0; iz < GRID_H; iz++) {
      const wz = WORLD_MIN_Z + iz * cellStepZ;
      for (let ix = 0; ix < GRID_W; ix++) {
        const wx = WORLD_MIN_X + ix * cellStepX;
        let minD = Infinity;
        let projY = 0;
        for (let k = 0; k < tr.points.length - 1; k++) {
          const ax = tr.points[k].x;
          const az = tr.points[k].z;
          const bx = tr.points[k + 1].x;
          const bz = tr.points[k + 1].z;
          const dx = bx - ax;
          const dz = bz - az;
          const len2 = dx * dx + dz * dz + 1e-6;
          const t = clamp(((wx - ax) * dx + (wz - az) * dz) / len2, 0, 1);
          const d = Math.hypot(wx - (ax + dx * t), wz - (az + dz * t));
          if (d < minD) {
            minD = d;
            projY = tys[k] + (tys[k + 1] - tys[k]) * t;
          }
        }
        if (minD < hw) {
          const sMix = 1 - minD / hw;
          const wSmooth = sMix * sMix * (3 - 2 * sMix);
          const idx = iz * GRID_W + ix;
          corrAccum[idx] += projY * wSmooth;
          weightAccum[idx] += wSmooth;
        }
      }
    }
  }

  for (let i = 0; i < yGrid.length; i++) {
    const wTot = weightAccum[i];
    if (wTot > 0.001) {
      const blend = Math.min(1, wTot);
      const target = corrAccum[i] / wTot;
      yGrid[i] = yGrid[i] * (1 - blend) + target * blend;
    }
  }
  // Light final feather pass so groomed track walls join terrain with C1 continuity
  smoothGridInPlace(yGrid, GRID_W, GRID_H, 1);

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < yGrid.length; i++) {
    if (yGrid[i] < minY) minY = yGrid[i];
    if (yGrid[i] > maxY) maxY = yGrid[i];
  }
  const ySpan = Math.max(1e-3, maxY - minY);
  const u16 = new Uint16Array(yGrid.length);
  for (let i = 0; i < yGrid.length; i++) {
    u16[i] = Math.round(clamp((yGrid[i] - minY) / ySpan, 0, 1) * 65535);
  }
  const heightU16Base64 = Buffer.from(u16.buffer).toString('base64');

  const spec = {
    resortId: cfg.resortId,
    podId: cfg.podId,
    podName: cfg.podName,
    bbox: cfg.bbox,
    gridW: GRID_W,
    gridH: GRID_H,
    worldBounds: { minX: WORLD_MIN_X, maxX: WORLD_MAX_X, minZ: WORLD_MIN_Z, maxZ: WORLD_MAX_Z },
    snowBounds: { minX: SNOW_MIN_X, maxX: SNOW_MAX_X, minZ: SNOW_MIN_Z, maxZ: SNOW_MAX_Z },
    minY: Number(minY.toFixed(2)),
    maxY: Number(maxY.toFixed(2)),
    realBaseElevM: Math.round(baseDemM),
    realSummitElevM: Math.round(summitDemM),
    bearingDeg: Number(basis.bearingDeg.toFixed(1)),
    worldUnitsPerMeter: Number(worldUnitsPerMeter.toFixed(4)),
    lift: {
      name: chosenLift.name,
      type: chosenLift.el.tags?.aerialway || 'chair_lift',
      baseX: Number(liftBaseX.toFixed(1)),
      baseZ: Number(liftBaseZ.toFixed(1)),
      summitX: Number(liftSummitX.toFixed(1)),
      summitZ: Number(liftSummitZ.toFixed(1)),
    },
    secondaryLifts,
    landmarks,
    trails,
    heightU16Base64,
  };

  console.log(
    `[Baked ${cfg.resortId}] ${cfg.podName} | Bearing ${spec.bearingDeg}° | Scale ${spec.worldUnitsPerMeter} wu/m | Lift: ${spec.lift.name} (${spec.realBaseElevM}m->${spec.realSummitElevM}m) | Trails (${trails.length}): ${trails.map((t) => `${t.name}[${t.difficulty[0]}]`).join(', ')}`,
  );
  return spec;
}

async function main() {
  const waysById = new Map();
  let osmOk = true;
  try {
    for (const cfg of RESORT_POD_CONFIGS) {
      const wList = await fetchOsmBboxWays(cfg.bbox);
      for (const el of wList) {
        if (!waysById.has(el.id)) waysById.set(el.id, el);
      }
      console.log(`Fetched ${wList.length} ways via OSM 0.6 map.json for ${cfg.resortId}`);
    }
  } catch (err) {
    osmOk = false;
    console.warn(`OSM 0.6 map.json failed (${err.message}); falling back to Overpass...`);
  }

  let allWays;
  if (osmOk && waysById.size > 0) {
    allWays = Array.from(waysById.values());
  } else {
    const unionParts = RESORT_POD_CONFIGS.map(({ bbox: [s, w, n, e] }) =>
      `way["aerialway"~"chair_lift|gondola"](${s},${w},${n},${e});way["piste:type"="downhill"](${s},${w},${n},${e});`,
    ).join('');
    const ql = `[out:json][timeout:35];(${unionParts});out body tags geom;`;
    const osm = await queryOverpass(ql);
    allWays = (osm.elements || []).filter(
      (el) => el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2,
    );
  }
  console.log(`Total ${allWays.length} real OSM ways across ${RESORT_POD_CONFIGS.length} resort sectors.`);

  const dem = new TerrariumSampler();
  const sectors = {};
  for (const cfg of RESORT_POD_CONFIGS) {
    sectors[cfg.resortId] = await bakeResort(cfg, dem, allWays);
  }

  for (const [resortId, sector] of Object.entries(sectors)) {
    const target = resolve(OUT_DIR, resortId + '.ts');
    const content = '// Generated by scripts/bake-resort-sectors.mjs.\n'
      + 'import type { BakedSectorSpec } from "../sectorTypes.ts";\n\n'
      + 'const sector: BakedSectorSpec = ' + JSON.stringify(sector, null, 2) + ';\n\nexport default sector;\n';
    writeFileSync(target, content, 'utf8');
    console.log(`Wrote ${target}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

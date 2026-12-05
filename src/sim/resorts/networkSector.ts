import { acceptedLiftRideSec } from '../liftTiming.ts';
import type { BakedSectorSpec } from './sectorTypes.ts';
import type { ResortProfile, TrailDifficulty } from '../types.ts';
import { displayName, liftCableMeters, linkedLiftRide, mapNameKey, measureMapLine, unavailableItinerary, type MapPoint, type NetworkArea, type NetworkCourse, type NetworkFeature, type NetworkSection, type NetworkTerrain, type NetworkTransfer, type ResortNetwork } from './resortNetwork.ts';
import { getResortProfile } from './resortRegistry.ts';
import { STATION_APPROACH_M as STATION_ACCESS_LIMIT_M } from '../trailRouting.ts';

export { STATION_ACCESS_LIMIT_M };

const grades: Record<string, TrailDifficulty> = {
  novice: 'easy', easy: 'easy', intermediate: 'intermediate', advanced: 'advanced', expert: 'expert',
};
export function canModel(feature: NetworkFeature) {
  const path = feature.paths[0];
  if (feature.area || !path || path.length < 2) return false;
  if (feature.kind === 'lift') return distance(path[0], path[path.length - 1]) >= 1;
  return feature.kind === 'run' && !!grades[feature.grade];
}

function endpoints(feature: NetworkFeature, terrain: NetworkTerrain) {
  const points = feature.paths[0];
  const first = points[0], last = points[points.length - 1];
  return terrain.height(first[0], first[1]) >= terrain.height(last[0], last[1]) ? [first, last] : [last, first];
}
const distance = (a: MapPoint, b: MapPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const INTERSECT_EPS = 1e-6;

interface DownhillRun {
  feature: NetworkFeature;
  pts: MapPoint[];
  cum: number[];
  totalLen: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function buildDownhillRun(feature: NetworkFeature, terrain: NetworkTerrain): DownhillRun {
  const line = feature.paths[0];
  const [top] = endpoints(feature, terrain);
  const pts = top === line[0] ? line : [...line].reverse();
  const cum = [0];
  let minX = pts[0][0], maxX = pts[0][0], minY = pts[0][1], maxY = pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + distance(pts[i - 1], pts[i]));
    const [x, y] = pts[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { feature, pts, cum, totalLen: cum[cum.length - 1], minX, maxX, minY, maxY };
}

function closestPointOnRun(
  point: MapPoint,
  pointH: number,
  run: DownhillRun,
  terrain: NetworkTerrain,
  requireRemainingM: number,
  requireProgressM: number,
): { progress01: number; distM: number; vertM: number } | undefined {
  if (run.totalLen < Math.max(requireRemainingM, requireProgressM, 12)) return undefined;
  let best: { progress01: number; distM: number; vertM: number } | undefined;
  for (let i = 0; i < run.pts.length - 1; i++) {
    const a = run.pts[i], b = run.pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 <= INTERSECT_EPS) continue;
    const len = Math.sqrt(len2);
    const u = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len2));
    const progress = run.cum[i] + len * u;
    if (run.totalLen - progress < requireRemainingM || progress < requireProgressM) continue;
    const px = a[0] + dx * u, py = a[1] + dy * u;
    const distM = Math.hypot(px - point[0], py - point[1]);
    if (best && distM >= best.distM) continue;
    const vertM = Math.abs(terrain.height(px, py) - pointH);
    best = { progress01: progress / run.totalLen, distM, vertM };
  }
  return best;
}

// Match trailRouting.ts buildDirectedJunctions segment-intersection criteria so every
// selected feeder or return connector produces a real directed junction in ResortSectorTerrain.
function earliestJunctionBetween(
  from: DownhillRun,
  to: DownhillRun,
  maxToProgress01: number,
  minFromProgress01 = 0,
): { from01: number; to01: number } | undefined {
  if (from.maxX < to.minX - INTERSECT_EPS || to.maxX < from.minX - INTERSECT_EPS ||
      from.maxY < to.minY - INTERSECT_EPS || to.maxY < from.minY - INTERSECT_EPS) {
    return undefined;
  }
  let best: { from01: number; to01: number } | undefined;
  for (let i = 0; i < from.pts.length - 1; i++) {
    const a0 = from.pts[i], a1 = from.pts[i + 1];
    const adx = a1[0] - a0[0], ady = a1[1] - a0[1];
    const aLen = Math.hypot(adx, ady);
    if (aLen <= INTERSECT_EPS) continue;
    for (let j = 0; j < to.pts.length - 1; j++) {
      const b0 = to.pts[j], b1 = to.pts[j + 1];
      const bdx = b1[0] - b0[0], bdy = b1[1] - b0[1];
      const bLen = Math.hypot(bdx, bdy);
      if (bLen <= INTERSECT_EPS) continue;
      const denom = adx * bdy - ady * bdx;
      if (Math.abs(denom) <= INTERSECT_EPS || adx * bdx + ady * bdy < -0.15 * aLen * bLen) continue;
      const dx = b0[0] - a0[0], dy = b0[1] - a0[1];
      const u = (dx * bdy - dy * bdx) / denom;
      const v = (dx * ady - dy * adx) / denom;
      if (u < -INTERSECT_EPS || u > 1 + INTERSECT_EPS || v < -INTERSECT_EPS || v > 1 + INTERSECT_EPS) continue;
      const fromDist = from.cum[i] + aLen * u;
      const toDist = to.cum[j] + bLen * v;
      if (fromDist <= 1 || to.totalLen - toDist < 8) continue;
      const from01 = fromDist / from.totalLen;
      const to01 = toDist / to.totalLen;
      if (from01 < minFromProgress01 || to01 > maxToProgress01) continue;
      if (!best || to01 < best.to01) best = { from01, to01 };
    }
  }
  return best;
}

function exitAccessTier(distM: number, vertM: number): 0 | 1 | 2 | -1 {
  if (distM <= STATION_ACCESS_LIMIT_M.horizontal && vertM <= STATION_ACCESS_LIMIT_M.vertical) return 0; // strict
  if (distM <= 90 && vertM <= 8) return 1; // guaranteed plaza (even when lift also has strict exits)
  if (distM <= 120 && vertM <= 22) return 2; // fallback plaza (when lift has no strict exits)
  return -1;
}

function entryAccessTier(distM: number, vertM: number): 0 | 1 | -1 {
  if (distM <= STATION_ACCESS_LIMIT_M.horizontal && vertM <= STATION_ACCESS_LIMIT_M.vertical) return 0; // strict
  if (distM <= 125 && vertM <= 22) return 1; // plaza
  return -1;
}

function selectServingLiftForRun(
  lines: readonly NetworkFeature[],
  terrain: NetworkTerrain,
  selected: NetworkFeature,
  near: (candidate: NetworkFeature) => number,
  allowedLifts?: readonly string[],
): { lift: NetworkFeature; feeders: NetworkFeature[]; returnRuns: NetworkFeature[] } | undefined {
  const lifts = lines.filter(f => f.kind === 'lift' && (!allowedLifts?.length || allowedLifts.includes(f.id)));
  if (lifts.length === 0) return undefined;

  const selectedRun = buildDownhillRun(selected, terrain);
  const otherRuns = lines
    .filter(f => f.kind === 'run' && f !== selected)
    .map(f => buildDownhillRun(f, terrain));
  const liftInfos = lifts.map(feature => {
    const [top, base] = endpoints(feature, terrain);
    return {
      feature,
      top,
      base,
      topH: terrain.height(top[0], top[1]),
      baseH: terrain.height(base[0], base[1]),
      nearCost: near(feature),
    };
  });

  // Precompute downstream 1-hop runs that branch off `selected` (for return-to-lift scoring & connectors).
  const downstream1: { run: DownhillRun; from01: number; to01: number }[] = [];
  for (const r of otherRuns) {
    const j = earliestJunctionBetween(selectedRun, r, 0.98, 0.12);
    if (j) downstream1.push({ run: r, from01: j.from01, to01: j.to01 });
  }
  let downstream2: { d1: typeof downstream1[number]; run: DownhillRun; to01: number }[] | undefined;
  const getDownstream2 = () => {
    if (downstream2) return downstream2;
    downstream2 = [];
    for (const d1 of downstream1) {
      for (const r2 of otherRuns) {
        if (r2 === d1.run) continue;
        const j2 = earliestJunctionBetween(d1.run, r2, 0.98, Math.min(0.99, d1.to01 + 1e-4));
        if (j2) downstream2.push({ d1, run: r2, to01: j2.to01 });
      }
    }
    return downstream2;
  };

  const returnPlanCache = new Map<string, { returnRank: number; returnRuns: NetworkFeature[] }>();
  const getReturnPlan = (lf: typeof liftInfos[number]) => {
    let cached = returnPlanCache.get(lf.feature.id);
    if (cached) return cached;
    const direct = closestPointOnRun(lf.base, lf.baseH, selectedRun, terrain, 0, 12);
    if (direct && entryAccessTier(direct.distM, direct.vertM) >= 0) {
      cached = { returnRank: 0, returnRuns: [] };
      returnPlanCache.set(lf.feature.id, cached);
      return cached;
    }
    let bestDown: { run: DownhillRun; score: number } | undefined;
    for (const d of downstream1) {
      const hit = closestPointOnRun(lf.base, lf.baseH, d.run, terrain, 0, 12);
      if (!hit || hit.progress01 < d.to01 - INTERSECT_EPS) continue;
      const tier = entryAccessTier(hit.distM, hit.vertM);
      if (tier < 0) continue;
      // Prefer branching later along `selected` (more of the chosen run skied) and closer to the lift base.
      const score = tier * 200 + hit.distM - d.from01 * 150;
      if (!bestDown || score < bestDown.score) bestDown = { run: d.run, score };
    }
    if (bestDown) {
      cached = { returnRank: 1, returnRuns: [bestDown.run.feature] };
      returnPlanCache.set(lf.feature.id, cached);
      return cached;
    }
    let bestDown2: { runs: NetworkFeature[]; score: number } | undefined;
    for (const d2 of getDownstream2()) {
      const hit = closestPointOnRun(lf.base, lf.baseH, d2.run, terrain, 0, 12);
      if (!hit || hit.progress01 < d2.to01 - INTERSECT_EPS) continue;
      const tier = entryAccessTier(hit.distM, hit.vertM);
      if (tier < 0) continue;
      const score = tier * 200 + hit.distM + (d2.d1.run.totalLen + d2.run.totalLen) * 0.05 - d2.d1.from01 * 150;
      if (!bestDown2 || score < bestDown2.score) {
        bestDown2 = { runs: [d2.d1.run.feature, d2.run.feature], score };
      }
    }
    cached = bestDown2
      ? { returnRank: 2, returnRuns: bestDown2.runs }
      : { returnRank: 3, returnRuns: [] };
    returnPlanCache.set(lf.feature.id, cached);
    return cached;
  };

  interface Candidate {
    lift: NetworkFeature;
    feeders: NetworkFeature[];
    returnRuns: NetworkFeature[];
    hopBucket: number;
    returnRank: number;
    plazaTier: number;
    tieCost: number;
  }

  let best: Candidate | undefined;
  const consider = (cand: Candidate) => {
    if (!best) {
      best = cand;
      return;
    }
    const better =
      cand.hopBucket !== best.hopBucket ? cand.hopBucket < best.hopBucket :
      cand.returnRank !== best.returnRank ? cand.returnRank < best.returnRank :
      cand.plazaTier !== best.plazaTier ? cand.plazaTier < best.plazaTier :
      cand.tieCost < best.tieCost;
    if (better) best = cand;
  };

  // 1. Direct (0-hop): lift summit accesses the first quarter (<=0.25) of `selected`.
  for (const lf of liftInfos) {
    const hit = closestPointOnRun(lf.top, lf.topH, selectedRun, terrain, 12, 0);
    if (!hit || hit.progress01 > 0.25) continue;
    const tier = exitAccessTier(hit.distM, hit.vertM);
    if (tier < 0) continue;
    const ret = getReturnPlan(lf);
    consider({
      lift: lf.feature,
      feeders: [],
      returnRuns: ret.returnRuns,
      hopBucket: tier <= 1 ? 0 : 2,
      returnRank: ret.returnRank,
      plazaTier: tier,
      tieCost: hit.distM + lf.nearCost * 0.25,
    });
  }

  // 2. 1-hop upstream feeders: run U1 intersects first quarter of `selected`, and a lift unloads upstream on U1.
  const upstream1: { run: DownhillRun; from01: number; to01: number }[] = [];
  if (!best || best.hopBucket > 0) {
    for (const r of otherRuns) {
      const j = earliestJunctionBetween(r, selectedRun, 0.25, 0);
      if (j) upstream1.push({ run: r, from01: j.from01, to01: j.to01 });
    }
    for (const u1 of upstream1) {
      for (const lf of liftInfos) {
        const hit = closestPointOnRun(lf.top, lf.topH, u1.run, terrain, 12, 0);
        if (!hit || hit.progress01 > u1.from01 - 1e-4) continue;
        const tier = exitAccessTier(hit.distM, hit.vertM);
        if (tier < 0) continue;
        const ret = getReturnPlan(lf);
        consider({
          lift: lf.feature,
          feeders: [u1.run.feature],
          returnRuns: ret.returnRuns.filter(r => r !== u1.run.feature),
          hopBucket: tier <= 1 ? 1 : 2,
          returnRank: ret.returnRank,
          plazaTier: tier,
          tieCost: hit.distM + u1.run.totalLen * 0.15 + lf.nearCost * 0.25,
        });
      }
    }
  }

  // 3. 2-hop upstream feeders: run U2 feeds U1 upstream of U1->selected, and a lift unloads upstream on U2.
  if (!best && upstream1.length > 0) {
    for (const u1 of upstream1) {
      for (const r2 of otherRuns) {
        if (r2 === u1.run) continue;
        const j2 = earliestJunctionBetween(r2, u1.run, Math.max(0, u1.from01 - 1e-4), 0);
        if (!j2) continue;
        for (const lf of liftInfos) {
          const hit = closestPointOnRun(lf.top, lf.topH, r2, terrain, 12, 0);
          if (!hit || hit.progress01 > j2.from01 - 1e-4) continue;
          const tier = exitAccessTier(hit.distM, hit.vertM);
          if (tier < 0) continue;
          const ret = getReturnPlan(lf);
          consider({
            lift: lf.feature,
            feeders: [r2.feature, u1.run.feature],
            returnRuns: ret.returnRuns.filter(r => r !== r2.feature && r !== u1.run.feature),
            hopBucket: tier <= 1 ? 3 : 4,
            returnRank: ret.returnRank,
            plazaTier: tier,
            tieCost: hit.distM + (r2.totalLen + u1.run.totalLen) * 0.1 + lf.nearCost * 0.25,
          });
        }
      }
    }
  }

  if (best) return { lift: best.lift, feeders: best.feeders, returnRuns: best.returnRuns };

  // 4. Fallback when no lift reaches the top in <=2 hops: prefer a lift reachable on the downhill return
  //    (with summit above run base and a valid summit exit) before falling back to nearest('lift').
  const [, selectedBase] = endpoints(selected, terrain);
  const selectedBaseH = terrain.height(selectedBase[0], selectedBase[1]);
  let fallbackReturn: { lift: NetworkFeature; feeders: NetworkFeature[]; returnRuns: NetworkFeature[]; returnRank: number; nearCost: number } | undefined;
  for (const lf of liftInfos) {
    if (lf.topH < selectedBaseH + 5) continue;
    const ret = getReturnPlan(lf);
    if (ret.returnRank >= 3) continue;
    let exitRun: NetworkFeature | undefined;
    let bestExitDist = Infinity;
    for (const r of [selectedRun, ...otherRuns]) {
      const hit = closestPointOnRun(lf.top, lf.topH, r, terrain, 12, 0);
      if (hit && exitAccessTier(hit.distM, hit.vertM) >= 0 && hit.distM < bestExitDist) {
        bestExitDist = hit.distM;
        exitRun = r.feature;
      }
    }
    if (!exitRun) continue;
    if (!fallbackReturn ||
        ret.returnRank < fallbackReturn.returnRank ||
        (ret.returnRank === fallbackReturn.returnRank && lf.nearCost < fallbackReturn.nearCost)) {
      fallbackReturn = {
        lift: lf.feature,
        feeders: exitRun === selected ? [] : [exitRun],
        returnRuns: ret.returnRuns,
        returnRank: ret.returnRank,
        nearCost: lf.nearCost,
      };
    }
  }
  if (fallbackReturn) {
    return { lift: fallbackReturn.lift, feeders: fallbackReturn.feeders, returnRuns: fallbackReturn.returnRuns };
  }
  return undefined;
}

function joinSections(byId: Map<string, NetworkFeature>, id: string, name: string, sections: NetworkSection[], reviewedCourse = false): NetworkFeature {
  const path: MapPoint[] = [];
  const difficulty = ['novice', 'easy', 'intermediate', 'advanced', 'expert'];
  let hardest = -1;
  for (const section of sections) {
    const feature = byId.get(section.runId);
    const access = section.stationAccess && (section === sections[0] || section === sections.at(-1));
    // A reviewed base continuation can have a mapped downhill line without its own rating.
    const allowUnrated = access || (reviewedCourse && section !== sections[0]);
    if (!feature || feature.kind !== 'run' || feature.area || (!canModel(feature) && !(allowUnrated && !feature.grade)))
      throw new Error('Unmapped transfer section.');
    const line = feature.paths[0];
    const index = (point?: [number, number]) => point ? line.findIndex(p => distance(p, point) === 0) : -1;
    const from = section.from ? index(section.from) : 0;
    const to = section.to ? index(section.to) : line.length - 1;
    if (from < 0 || to < 0 || from === to) throw new Error('Transfer junction no longer matches the map.');
    const next = from < to ? line.slice(from, to + 1) : line.slice(to, from + 1).reverse();
    if (access) {
      const length = next.slice(1).reduce((sum, point, i) => sum + distance(next[i], point), 0);
      const heights = next.map(point => point[2]);
      if (sections.length < 2 || length > STATION_ACCESS_LIMIT_M.horizontal ||
          !heights.every((h): h is number => Number.isFinite(h)) ||
          Math.max(...heights) - Math.min(...heights) > STATION_ACCESS_LIMIT_M.vertical)
        throw new Error('Station access exceeds the mapped approach limits.');
    }
    const end = path.at(-1);
    const [start] = next;
    // A crossing at different mapped heights does not connect the two trails.
    if (end && (distance(end, start) !== 0 || (end[2] !== undefined && start[2] !== undefined && Math.abs(end[2] - start[2]) > 2))) throw new Error('Transfer sections are disconnected.');
    path.push(...(end ? next.slice(1) : next));
    hardest = Math.max(hardest, difficulty.indexOf(feature.grade));
  }
  if (path.length < 2) throw new Error('A descent needs at least two mapped points.');
  if (hardest < 0) throw new Error('A descent needs a rated trail.');
  return { id, name, ref: '', kind: 'run', grade: difficulty[hardest], area: false, paths: [path] };
}

export function measureCourse(network: ResortNetwork, terrain: NetworkTerrain, course: NetworkCourse) {
  const features = new Map(network.features.map(f => [f.id, f]));
  const lift = features.get(course.liftId);
  if (!lift || lift.kind !== 'lift' || !canModel(lift) || course.sections[0]?.runId !== course.runId ||
      new Set(course.sections.map(s => s.runId)).size !== course.sections.length ||
      !(course.publishedMeters > 0) || ![course.source, course.mapSource, ...course.sections.map(s => s.source)].every(s => s.startsWith('https://')))
    throw Error('Reviewed course evidence is incomplete.');
  for (const section of course.sections) {
    const feature = features.get(section.runId);
    if (!feature || feature.paths.length !== 1 || feature.paths[0].length < 2)
      throw Error('Reviewed section no longer has a single mapped line.');
  }
  const trace = joinSections(features, course.runId, course.name, course.sections, true);
  const sections = course.sections.map(s => {
    const path = features.get(s.runId)!.paths[0];
    if (terrain.height(path[0][0], path[0][1]) <= terrain.height(path.at(-1)![0], path.at(-1)![1])) throw Error('Course section is not oriented downhill.');
    return { ...s, meters: measureMapLine(path, terrain).lengthM };
  });
  const line = trace.paths[0], stations = endpoints(lift, terrain);
  const gaps = [line[0], line[line.length-1]].map((p, i) => ({
    horizontal: distance(p, stations[i]),
    vertical: Math.abs(terrain.height(p[0],p[1]) - terrain.height(stations[i][0],stations[i][1])),
  }));
  const meters = measureMapLine(line, terrain).lengthM;
  const count = course.namedSectionCount ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > sections.length) throw Error('Invalid named course extent.');
  const namedMeters = sections.slice(0, count).reduce((sum, s) => sum + s.meters, 0);
  const km = (m: number) => (m/1000).toFixed(2) + ' km';
  const text = `Ride ${km(meters)} to ${course.finish}. ${sections.map(s => s.label + ' ' + km(s.meters)).join(' + ')}. ${course.limit}`;
  return { trace, sections, meters, namedMeters, gaps, text };
}

export function courseSelection(network: ResortNetwork, terrain: NetworkTerrain, feature: NetworkFeature) {
  const course = network.courses?.find(c => c.runId === feature.id);
  if (!course) return;
  try {
    const review = measureCourse(network, terrain, course);
    const published = `Operator lists ${course.sections[0].label} at ${(course.publishedMeters/1000).toFixed(2)} km.`;
    const overview = course.overviewMeters ? ` Resort overview quotes ${course.overviewMeters/1000} km.` : '';
    const namedDistance = (course.namedSectionCount ?? 1) > 1 ? ` The mapped sections total ${(review.namedMeters/1000).toFixed(2)} km.` : '';
    const rating = network.operatorSurvey?.pistes.find(p => p.sections.includes(feature.id))?.level;
    return { playable: true, text: (rating ? rating + ' · ' : '') + review.text + ' ' + published + namedDistance + overview, source: course.source };
  } catch {
    return { playable: false, text: 'Course geometry changed. This descent needs a new map review.', source: course.mapSource };
  }
}

export function areaDescent(network: ResortNetwork, area: NetworkArea): NetworkFeature {
  const byId = new Map(network.features.map(feature => [feature.id, feature]));
  if (area.descent) {
    const { id, name, sections } = area.descent;
    if (!id || byId.has(id) || !name || sections[0]?.runId !== area.runId) throw new Error('Invalid named descent.');
    return joinSections(byId, id, name, sections);
  }
  const run = byId.get(area.runId);
  if (!run || run.kind !== 'run' || !canModel(run)) throw new Error('Missing mapped descent.');
  return run;
}

export function buildNetworkTransfer(network: ResortNetwork, terrain: NetworkTerrain, transfer: NetworkTransfer): BakedSectorSpec {
  if (unavailableItinerary(network, transfer.id)) throw new Error('This itinerary has unverified connectors.');
  const byId = new Map(network.features.map(feature => [feature.id, feature]));
  const departure = byId.get(transfer.fromLiftId), arrival = byId.get(transfer.toLiftId);
  if (!departure || !arrival || departure === arrival ||
      departure.kind !== 'lift' || arrival.kind !== 'lift' || !canModel(departure) || !canModel(arrival)) {
    throw new Error('Transfer requires two mapped lifts.');
  }
  const trace = joinSections(byId, transfer.id, transfer.name, transfer.sections);
  const path = trace.paths[0];
  const [unload] = endpoints(departure, terrain);
  const [, board] = endpoints(arrival, terrain);
  // The operator route establishes the access at each terminal. Bound the
  // station apron separately from the continuously mapped downhill line.
  const terminalAccess = (a: MapPoint, b: MapPoint) =>
    distance(a, b) <= STATION_ACCESS_LIMIT_M.horizontal &&
    Math.abs(terrain.height(a[0], a[1]) - terrain.height(b[0], b[1])) <= STATION_ACCESS_LIMIT_M.vertical;
  if (!path.length || !terminalAccess(unload, path[0]) || !terminalAccess(path[path.length - 1], board) ||
      terrain.height(path[0][0], path[0][1]) <= terrain.height(path[path.length - 1][0], path[path.length - 1][1])) {
    throw new Error('Transfer cannot reach both terminals on a downhill route.');
  }
  const hasAccess = distance(unload, path[0]) > 0;
  const start = hasAccess ? 1 : 0;
  if (hasAccess) path.unshift(unload);
  const end = path.length - 1;
  if (distance(path[end], board) > 0) path.push(board);
  return buildSector(network, terrain, departure, { transfer, trace, arrival, start, end });
}

// Build a local window, retaining every included feature in the same map projection.
// Runs may end at junctions. Their vertices are never extended to the nearest chair.
export function buildNetworkSector(network: ResortNetwork, terrain: NetworkTerrain, selected: NetworkFeature,
  resort?: Pick<ResortProfile, 'baseElevationM' | 'summitElevationM'>): BakedSectorSpec {
  return buildSector(network, terrain, selected, undefined, resort);
}

function buildSector(network: ResortNetwork, terrain: NetworkTerrain, selected: NetworkFeature,
  route?: { transfer: NetworkTransfer; trace: NetworkFeature; arrival: NetworkFeature; start: number; end: number },
  resort: Pick<ResortProfile, 'baseElevationM' | 'summitElevationM'> = getResortProfile(network.resortId)): BakedSectorSpec {
  if (!canModel(selected)) throw new Error('This feature has no rated ski line or lift line.');
  const lines = network.features.filter(canModel);
  const [selectedTop, selectedBase] = endpoints(selected, terrain);
  const near = (candidate: NetworkFeature) => {
    const [c, d] = endpoints(candidate, terrain);
    return distance(selectedTop, c) + distance(selectedBase, d);
  };
  function nearest(kind: NetworkFeature['kind'], allowed?: string[]) {
    let best: NetworkFeature | undefined;
    let minimum = Infinity;
    for (const f of lines) {
      if (f.kind !== kind || (allowed && !allowed.includes(f.id))) continue;
      const cost = near(f);
      if (cost < minimum) { minimum = cost; best = f; }
    }
    return best;
  }
  const area = network.areas?.find(item => item.liftId === selected.id);
  const course = selected.kind === 'run' && !route ? network.courses?.find(c => c.runId === selected.id) : undefined;
  const reviewed = course && measureCourse(network, terrain, course);
  const servingLifts = course ? [course.liftId] : network.operatorSurvey?.pistes.find(p => p.sections.includes(selected.id))?.servingLiftIds;
  const runPlan = selected.kind === 'run' && !route && !course
    ? selectServingLiftForRun(lines, terrain, selected, near, servingLifts)
    : undefined;
  const lift = selected.kind === 'lift' ? selected : runPlan?.lift ?? nearest('lift', servingLifts);
  const run = reviewed?.trace ?? route?.trace ?? (area ? areaDescent(network, area) : selected.kind === 'run' ? selected : nearest('run'));
  if (!lift || !run) throw new Error('This area lacks a mapped lift or rated run.');
  const priorityRuns = runPlan
    ? [...runPlan.feeders, ...runPlan.returnRuns].filter((f, i, arr) => f !== run && arr.indexOf(f) === i)
    : [];
  const [summit, base] = endpoints(lift, terrain);
  if (area?.descent && !route) {
    const line = run.paths[0];
    for (const [point, station] of [[line[0], summit], [line[line.length - 1], base]]) {
      if (distance(point, station) > STATION_ACCESS_LIMIT_M.horizontal ||
          Math.abs(terrain.height(point[0], point[1]) - terrain.height(station[0], station[1])) > STATION_ACCESS_LIMIT_M.vertical)
        throw new Error('Named descent misses a lift terminal.');
    }
    const first = line[0], last = line[line.length - 1];
    if (terrain.height(first[0], first[1]) <= terrain.height(last[0], last[1]))
      throw new Error('Named descent must travel downhill.');
  }
  const span = distance(summit, base);
  if (span < 1) throw new Error('Lift stations coincide.');
  const downX = (base[0] - summit[0]) / span, downY = (base[1] - summit[1]) / span;
  const rotate = (p: MapPoint) => ({ x: (p[0] - summit[0]) * downY - (p[1] - summit[1]) * downX,
    z: (p[0] - summit[0]) * downX + (p[1] - summit[1]) * downY });
  const isDefaultBaked = Boolean(area && area.name === network.defaultArea && !course && !route);
  const summitServed = !isDefaultBaked && !area && selected.kind === 'lift' && !route
    ? lines.filter(f => f.kind === 'run' && f !== run && distance(endpoints(f, terrain)[0], summit) <= 100)
    : [];
  const focus = [
    ...lift.paths.flat(),
    ...run.paths[0],
    ...priorityRuns.flatMap(f => f.paths[0]),
    ...summitServed.flatMap(f => f.paths[0]),
    ...(route?.arrival.paths.flat() ?? []),
  ].map(rotate);
  const xs = focus.map(p => p.x), zs = focus.map(p => p.z);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cz = (Math.max(...zs) + Math.min(...zs)) / 2;
  const scale = Math.min(1, 315 / Math.max(1, Math.max(...xs) - Math.min(...xs)), 510 / Math.max(1, Math.max(...zs) - Math.min(...zs)));
  const project = (point: MapPoint) => {
    const p = rotate(point);
    return { x: (p.x - cx) * scale, z: (p.z - cz) * scale };
  };
  function rideReference(shape: NetworkFeature) {
    const source = linkedLiftRide(shape)?.source;
    const rideSeconds = acceptedLiftRideSec(shape.rideSeconds, liftCableMeters(shape.paths[0]), source);
    return rideSeconds === undefined ? {} : { rideSeconds, ...(source && { rideTimeSource: source }) };
  }
  // Straight cables only need their terminals. Preserve intermediate vertices when
  // their omission would move the ride by more than the atlas's metre precision.
  function cable(shape: NetworkFeature) {
    const points = shape.paths[0], [top, bottom] = endpoints(shape, terrain);
    const dx = top[0]-bottom[0], dz = top[1]-bottom[1], length = dx*dx+dz*dz;
    const bends = points.some(p => {
      const t = Math.max(0, Math.min(1, ((p[0]-bottom[0])*dx+(p[1]-bottom[1])*dz) / (length || 1)));
      return Math.hypot(p[0]-bottom[0]-t*dx,p[1]-bottom[1]-t*dz) > 1;
    });
    const ordered = points[0] === bottom ? points : [...points].reverse();
    const other = shape.paths[1];
    // Only a second cable connecting the same two station pins is a return.
    const backwards = other && distance(other[0], top) < 1 && distance(other.at(-1)!, bottom) < 1;
    const forwards = other && distance(other[0], bottom) < 1 && distance(other.at(-1)!, top) < 1;
    const returning = backwards ? [...other].reverse() : forwards ? other : undefined;
    return { ...(bends && { via: ordered.slice(1,-1).map(project) }),
      ...(returning && { returnVia: returning.slice(1,-1).map(project) }) };
  }
  // Some lifts share terminal coordinates or display names (e.g. "Unnamed chair lift"
  // or two-stage lifts). Keep sourceId on those default sectors and on every dynamic
  // selection so trail-map sync and landscape registration always pick the exact line.
  const sharedStations = lines.some(f => {
    if (f === lift || f.kind !== 'lift') return false;
    const [top, bottom] = endpoints(f, terrain);
    return distance(base, bottom) <= 2 && distance(summit, top) <= 4;
  });
  const liftNameKey = mapNameKey(displayName(lift));
  const duplicateLiftName = lines.some(f => f !== lift && f.kind === 'lift' && mapNameKey(displayName(f)) === liftNameKey);
  const keepLiftSourceId = sharedStations || duplicateLiftName || !isDefaultBaked;
  const insideX = isDefaultBaked ? 170 : 205;
  const insideZ = isDefaultBaked ? 275 : 305;
  const inside = (f: NetworkFeature) => f.paths[0].every(point => {
    const { x, z } = project(point);
    return Math.abs(x) <= insideX && Math.abs(z) <= insideZ;
  });
  const sections = new Set([
    ...(area?.descent?.sections ?? []),
    ...(course?.sections ?? []),
  ].map(section => section.runId));
  const maxOthers = isDefaultBaked ? 9 : 24;
  const priorityIds = new Set(priorityRuns.map(f => f.id));
  const prioritized = route ? [] : priorityRuns.filter(f => !sections.has(f.id) && inside(f));
  const extraOthers = route ? [] : lines.filter(f => f.kind === 'run' && f !== run && !sections.has(f.id) && !priorityIds.has(f.id) && inside(f))
    .map(f => ({f, cost: near(f)})).sort((a, b) => a.cost - b.cost).slice(0, Math.max(0, maxOthers - prioritized.length)).map(item => item.f);
  const others = route ? [] : [...prioritized, ...extraOthers];
  const trails = [run, ...others].map(f => {
    if (route) return { id: f.id, name: f.name, difficulty: grades[f.grade], halfWidth: Math.max(2.0, 15 * scale),
      points: f.paths[0].map(project), coreStartIdx: route.start, coreEndIdx: route.end, mappedReturn: true };
    const line = f.paths[0];
    const downhill = endpoints(f, terrain)[0] === line[0] ? line : [...line].reverse();
    const points = downhill.map(project);
    return { id: f.id, name: displayName(f), difficulty: grades[f.grade], halfWidth: Math.max(2.0, 15 * scale), points };
  });
  const worldBounds = { minX: -210, maxX: 210, minZ: -325, maxZ: 325 };
  const gridW = 81, gridH = 101;
  const meters = new Float64Array(gridW * gridH);
  for (let j = 0; j < gridH; j++) {
    for (let i = 0; i < gridW; i++) {
      const x = (420 * i / (gridW - 1) - 210) / scale + cx;
      const z = (650 * j / (gridH - 1) - 325) / scale + cz;
      meters[j * gridW + i] = terrain.height(summit[0] + x * downY + z * downX, summit[1] - x * downX + z * downY);
    }
  }
  const low = Math.min(...meters), high = Math.max(low + 1, Math.max(...meters));
  const buffer = new ArrayBuffer(meters.length * 2), view = new DataView(buffer);
  meters.forEach((m, i) => view.setUint16(i * 2, Math.round(65535 * (m - low) / (high - low)), true));
  const bottom = project(base), top = project(summit);
  const [w, n] = network.origin;
  const bboxPoints = [[-210,-325],[-210,325],[210,-325],[210,325]].map(([x,z]) => {
    const a = x / scale + cx, b = z / scale + cz;
    return [n - (summit[1] - a * downX + b * downY) / 111195, w + (summit[0] + a * downY + b * downX) / network.metersPerDegreeLon];
  });
  return {
    resortId: network.resortId,
    podId: route ? 'network-' + route.transfer.id
      : area && area.name === network.defaultArea ? network.resortId + '-default' : 'network-' + selected.id,
    podName: course?.name ?? route?.transfer.name ?? area?.name ?? displayName(selected),
    ...(reviewed && { courseRide: reviewed.text }),
    ...(route && { mappedTransfer: true }),
    ...(!route && area?.returnToLift && { returnToLift: true as const }),
    networkElevation: { baseY: 12 + (resort.baseElevationM - low) * scale, summitY: 12 + (resort.summitElevationM - low) * scale },
    bbox: [Math.min(...bboxPoints.map(p=>p[0])), Math.min(...bboxPoints.map(p=>p[1])),
      Math.max(...bboxPoints.map(p=>p[0])), Math.max(...bboxPoints.map(p=>p[1]))],
    gridW, gridH, worldBounds, snowBounds: isDefaultBaked
      ? { minX: -180, maxX: 180, minZ: -295, maxZ: 285 }
      : { minX: -206, maxX: 206, minZ: -315, maxZ: 315 },
    minY: 12, maxY: 12 + (high - low) * scale, worldUnitsPerMeter: scale,
    realBaseElevM: Math.round(terrain.height(base[0], base[1])), realSummitElevM: Math.round(terrain.height(summit[0], summit[1])),
    bearingDeg: (Math.atan2(downX, -downY) * 180 / Math.PI + 360) % 360,
    lift: { name: displayName(lift), type: lift.grade, ...rideReference(lift),
      ...(keepLiftSourceId && { sourceId: lift.id }), ...cable(lift),
      baseX: bottom.x, baseZ: bottom.z, summitX: top.x, summitZ: top.z },
    secondaryLifts: (route ? [route.arrival] : isDefaultBaked
      ? lines.filter(f => f !== lift && f.kind === 'lift' && inside(f)).slice(0, 3)
      : lines.filter(f => f !== lift && f.kind === 'lift' && inside(f))
        .map(f => ({ f, cost: near(f) })).sort((a, b) => a.cost - b.cost).slice(0, 6).map(item => item.f)).map(f => {
      const [hi, lo] = endpoints(f, terrain).map(project);
      return { name: displayName(f), type: f.grade, ...rideReference(f), ...(!isDefaultBaked && { sourceId: f.id }), ...cable(f), x1: lo.x, z1: lo.z, x2: hi.x, z2: hi.z };
    }),
    trails, heightU16Base64: btoa(String.fromCharCode(...new Uint8Array(buffer))),
  };
}

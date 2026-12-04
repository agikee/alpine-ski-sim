import { acceptedLiftRideSec } from '../liftTiming.ts';
import type { BakedSectorSpec } from './sectorTypes.ts';
import type { ResortProfile, TrailDifficulty } from '../types.ts';
import { displayName, liftCableMeters, linkedLiftRide, measureMapLine, unavailableItinerary, type MapPoint, type NetworkArea, type NetworkCourse, type NetworkFeature, type NetworkSection, type NetworkTerrain, type NetworkTransfer, type ResortNetwork } from './resortNetwork.ts';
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
  const lift = selected.kind === 'lift' ? selected : nearest('lift', servingLifts);
  const run = reviewed?.trace ?? route?.trace ?? (area ? areaDescent(network, area) : selected.kind === 'run' ? selected : nearest('run'));
  if (!lift || !run) throw new Error('This area lacks a mapped lift or rated run.');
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
  // Some parallel installations share their terminal coordinates. Keep the
  // source identity in this case so their overlays can be registered uniquely.
  const sharedStations = lines.some(f => {
    if (f === lift || f.kind !== 'lift') return false;
    const [top, bottom] = endpoints(f, terrain);
    return distance(base, bottom) <= 2 && distance(summit, top) <= 4;
  });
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
  const others = route ? [] : lines.filter(f => f.kind === 'run' && f !== run && !sections.has(f.id) && inside(f))
    .map(f => ({f, cost: near(f)})).sort((a, b) => a.cost - b.cost).slice(0, maxOthers).map(item => item.f);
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
      ...(sharedStations && { sourceId: lift.id }), ...cable(lift),
      baseX: bottom.x, baseZ: bottom.z, summitX: top.x, summitZ: top.z },
    secondaryLifts: (route ? [route.arrival] : isDefaultBaked
      ? lines.filter(f => f !== lift && f.kind === 'lift' && inside(f)).slice(0, 3)
      : lines.filter(f => f !== lift && f.kind === 'lift' && inside(f))
        .map(f => ({ f, cost: near(f) })).sort((a, b) => a.cost - b.cost).slice(0, 6).map(item => item.f)).map(f => {
      const [hi, lo] = endpoints(f, terrain).map(project);
      return { name: displayName(f), type: f.grade, ...rideReference(f), ...cable(f), x1: lo.x, z1: lo.z, x2: hi.x, z2: hi.z };
    }),
    trails, heightU16Base64: btoa(String.fromCharCode(...new Uint8Array(buffer))),
  };
}

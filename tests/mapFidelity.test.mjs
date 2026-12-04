import { readFileSync, readdirSync } from 'node:fs';
import { it, expect } from 'vitest';
import { rasterizeMappedPistes } from '../src/render/mappedPistes.ts';
import { registerLandscape, nearestMappedLine } from '../src/sim/resorts/landscape.ts';
import { areaDescent, buildNetworkSector, buildNetworkTransfer, courseSelection, measureCourse } from '../src/sim/resorts/networkSector.ts';
import { loadBakedSectorSpec } from '../src/sim/resorts/sectorLoader.ts';
import { NetworkTerrain, networkDirectory, measureMapLine } from '../src/sim/resorts/resortNetwork.ts';
import { ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

const folder = 'public/resort-networks/';
const read = file => JSON.parse(readFileSync(folder + file + '.json', 'utf8'));
function mountain(id) {
  const net = read(id), g = read('terrain/' + id);
  return { net, dem: new NetworkTerrain(g.cols, g.rows, g.step, g.margin, g.elevations) };
}

it('checks the atlas and both terminals before overlaying a ride on a resort DEM', async () => {
  const unmatched = [];
  for (const file of readdirSync(folder).filter(n => n.endsWith('.json'))) {
    const id = file.slice(0,-5), { net, dem } = mountain(id);
    expect(read('terrain/' + id).origin, id).toEqual(net.origin);
    const spec = await loadBakedSectorSpec(id);
    const placement = registerLandscape(net, dem, spec, 0);
    if (!placement) unmatched.push(id);
    else expect(spec.resortId).toBe(id);
  }
  expect(unmatched).toEqual([]);
}, 30_000);

it('places Niseko’s default gondola and the downhill return on the same two atlas points', async () => {
  const { net, dem } = mountain('niseko-jp');
  const area = net.areas.find(a => a.name === net.defaultArea);
  const lift = net.features.find(f => f.id === area.liftId);
  const route = areaDescent(net, area);
  const line = route.paths[0], stations = lift.paths[0];
  expect([line[0], line.at(-1)]).toEqual([stations.at(-1), stations[0]]);
  expect(route.grade).toBe('advanced');
  expect(area.descent.sections.map(s => net.features.find(f => f.id === s.runId).name.split(', ').at(-1)))
    .toEqual(['Beginners access', 'Super', 'Super', 'Sennoki']);
  const sector = await loadBakedSectorSpec(net.resortId);
  expect(sector).toEqual(buildNetworkSector(net, dem, lift));
  const span = Math.hypot(sector.lift.summitX-sector.lift.baseX, sector.lift.summitZ-sector.lift.baseZ) / sector.worldUnitsPerMeter;
  expect(Math.round(span)).toBe(1606);
  // Full-precision station coordinates from OSM way 22650058, before atlas metre rounding.
  const surveyed = [[140.6977672, 42.8614515], [140.6800781, 42.8678225]];
  for (const [i, pin] of [stations[0], stations.at(-1)].entries()) {
    const [lon, lat] = surveyed[i];
    const east = (lon - net.origin[0]) * net.metersPerDegreeLon;
    const south = (net.origin[1] - lat) * 111195;
    expect(Math.hypot(east - pin[0], south - pin[1])).toBeLessThan(1);
  }
  expect(sector.trails[0].points).toHaveLength(line.length);
  expect(sector.lift.rideSeconds).toBe(300);
});

it('declines an ambiguous or misaligned lift even when its name matches', async () => {
  const id = 'ikon-mnyp', {net,dem} = mountain(id);
  const spec = await loadBakedSectorSpec(id);
  const lift = net.features.find(f => f.id === net.areas[0].liftId);
  expect(registerLandscape({...net, features:[...net.features, {...lift, id:'duplicate'}]}, dem, spec, 0)).toBeUndefined();
  expect(registerLandscape(net, dem, {...spec, bearingDeg:spec.bearingDeg+90}, 0)).toBeUndefined();
});

it.each([
  ['kr-phoenix-pyeongchang', 'Panorama', 'Phoenix Pyeongchang Gondola', 'Operator lists Panorama at 1.45 km.'],
  ['ikon-mnyp', 'Rainbow Paradise', 'Rainbow Gondola', 'Operator lists Rainbow Paradise at 5.60 km.'],
])('keeps the measured descent and serving lift together at %s', (id, name, lift, review) => {
  const { net, dem } = mountain(id);
  const run = net.features.find(f => f.name.includes(name));
  const spec = buildNetworkSector(net, dem, run);
  const sector = new ResortSectorTerrain(spec);
  const course = net.courses[0];
  const parts = course.sections.map(s => net.features.find(f => f.id === s.runId).paths[0]);
  const line = [...parts[0], ...parts[1].slice(1)], points = spec.trails[0].points;
  expect(points.length).toBe(line.length);
  expect(spec.lift.name).toContain(lift);
  expect(spec.returnToLift).toBeUndefined();
  const placement = registerLandscape(net, dem, spec, sector.getElevation(spec.lift.baseX, spec.lift.baseZ));
  // Independently reconstruct the lift-relative east/south axes from its terminals.
  const chair = net.features.find(f => f.kind === 'lift' && f.name.includes(lift)).paths[0];
  const [base, top] = [chair[0],chair.at(-1)].sort((a,b) => dem.height(...a) - dem.height(...b));
  const dx = base[0]-top[0], dz = base[1]-top[1], length = Math.hypot(dx,dz);
  for (const [i, p] of line.entries()) {
    const east = p[0]-base[0], south = p[1]-base[1];
    expect(points[i].x).toBeCloseTo(spec.lift.baseX + (east*dz-south*dx)/length*placement.scale, 7);
    expect(points[i].z).toBeCloseTo(spec.lift.baseZ + (east*dx+south*dz)/length*placement.scale, 7);
    const height = placement.ground + (sector.getElevation(points[i].x, points[i].z)-placement.localY)/placement.scale;
    expect(Math.abs(height-dem.height(...p))).toBeLessThan(10);
  }
  expect(courseSelection(net,dem,run).text).toContain(review);
  const report = measureCourse(net,dem,course);
  expect(Math.round(report.meters)).toBe(id === 'ikon-mnyp' ? 5012 : 2076);
  expect(report.trace.paths[0]).toEqual(line);
  expect(spec.courseRide).toContain(course.finish);
  expect(spec.trails[0].id).toBe(course.runId);
  expect(spec.trails.length).toBeGreaterThanOrEqual(1);
  expect(nearestMappedLine([run], ...line[1].slice(0,2), 1)).toBe(run);
});

it('disables a reviewed course if a section, lift or exact junction disappears', () => {
  const {net,dem} = mountain('ikon-mnyp'), course = net.courses[0];
  const first = net.features.find(f => f.id === course.runId);
  const second = net.features.find(f => f.id === course.sections[1].runId);
  for (const changed of [
    net.features.filter(f => f !== second),
    net.features.filter(f => f.id !== course.liftId),
    net.features.map(f => f !== second ? f : {...f, paths: [f.paths[0].slice(1)]}),
    net.features.map(f => f !== second ? f : {...f, paths: [[[...f.paths[0][0].slice(0,2), 2000], ...f.paths[0].slice(1)]]}),
  ]) {
    const network = {...net, features: changed};
    expect(courseSelection(network,dem,first)?.playable).toBe(false);
    expect(() => buildNetworkSector(network,dem,first)).toThrow();
  }
});

it('keeps a one-way course finish consistent during a seek and a player ride', () => {
  const {net,dem} = mountain('ikon-mnyp');
  const run = net.features.find(f => f.id === net.courses[0].runId);
  const sector = new ResortSectorTerrain(buildNetworkSector(net,dem,run));
  const sim = new SkierSimulation();
  sim.setSkierCount(1);
  sim.setResortWithSector(getResortProfile(net.resortId), sector);
  sim.seekTimeOfDay(15, false);
  const end = sector.compiledTrails[0].spec.points.at(-1);
  const a = sim.agents[0];
  expect(a.state).toBe('route_complete');
  expect(Math.hypot(a.x-end.x,a.z-end.z)).toBeLessThan(0.01);
  const player = sim.startPlayerRide(0,0);
  expect(player.x).toBeCloseTo(sector.compiledTrails[0].spec.points[0].x);
  Object.assign(player, {x:sim.lift.baseX, z:sim.lift.baseZ});
  sim.step(1/30);
  expect(sim.getLastPlayerLapSummary()).toBeNull();
  Object.assign(player, {x:end.x, z:end.z, airborne:false, lastTrailSeg:undefined});
  sim.step(1/30);
  expect(sim.getLastPlayerLapSummary()?.trailName).toContain('Rainbow Paradise');
});

it('uses the operator-listed Gold lift for both surveyed Gold Valley sections', () => {
  const {net,dem} = mountain('ikon-mnyp');
  const parts = net.features.filter(f => f.name.includes('Gold Valley'));
  expect(parts).toHaveLength(2);
  for (const part of parts) expect(buildNetworkSector(net,dem,part).lift.name).toBe('골드, Gold');
});

it('only operates lifts backed by the loaded sector', async () => {
  for (const id of ['heavenly-tahoe','june-ca','northstar-tahoe','kr-phoenix-pyeongchang','ikon-mnyp']) {
    const spec = await loadBakedSectorSpec(id);
    const expected = [spec.lift, ...(spec.secondaryLifts ?? [])].map(l => l.name);
    const names = new ResortSectorTerrain(spec).podLifts.map(l => l.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every(n => expected.includes(n))).toBe(true);
  }
});

it('keeps a narrow switchback visible at render resolution without filling the space between runs', () => {
  const cols = 201, rows = 201, mask = new Float32Array(cols*rows);
  rasterizeMappedPistes({
    worldUnitsPerMeter: 0.1, worldBounds: {minX:0,maxX:100,minZ:0,maxZ:100},
    trails: [{halfWidth:1.5,points:[{x:20,z:10},{x:20,z:80},{x:30,z:80},{x:30,z:10}]}],
    lift: {baseX:10,baseZ:10,summitX:90,summitZ:90},
  }, cols, rows, mask);
  const at = (x,z) => mask[2*z*cols+2*x];
  expect([at(20,50), at(25,80), at(30,50)]).toEqual([1,1,1]);
  expect([at(25,50), at(10,50)]).toEqual([0,0]);
});

it('follows both sides of the mapped Sun Peaks platter and carries the chair around its uphill bend', () => {
  const {net,dem} = mountain('ikon-spk');
  const platter = net.features.find(f => f.name === 'Morrisey Platter Poma Lift');
  const [up,down] = platter.paths;
  expect([up[0],up.at(-1)]).toEqual([down.at(-1),down[0]]);
  const spec = buildNetworkSector(net,dem,platter);
  const sector = new ResortSectorTerrain(spec);
  const {path,returnPath} = sector.podLifts[0];
  const physicalDistance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z)/spec.worldUnitsPerMeter;
  expect(physicalDistance(path.at(.68),returnPath.at(.68))).toBeGreaterThan(60);
  const sim = new SkierSimulation();
  sim.setResortWithSector(getResortProfile(net.resortId),sector);
  // Same fractional distance on opposite strands of the moving loop.
  const [ascending,descending] = sim.lift.chairs;
  ascending.s = .025+.45*.68;
  descending.s = .525+.45*(1-.68);
  sim.lift.step(0,sim.agents,0);
  expect(path.distanceTo(ascending.x,ascending.z)).toBeCloseTo(2.9,1);
  expect(returnPath.distanceTo(descending.x,descending.z)).toBeCloseTo(2.9,1);
  const upPoint = path.at(.68), downPoint = returnPath.at(.68);
  expect(ascending.x).toBeCloseTo(upPoint.x-upPoint.dirZ*2.9,6);
  expect(descending.x).toBeCloseTo(downPoint.x+downPoint.dirZ*2.9,6);
  expect(ascending.z).toBeCloseTo(upPoint.z+upPoint.dirX*2.9,6);
  expect(descending.z).toBeCloseTo(downPoint.z-downPoint.dirX*2.9,6);
  for (const [i,pylon] of sector.getLiftPylons().entries()) {
    const t = (i+1)/(sector.getLiftPylons().length+1);
    expect(physicalDistance(pylon,path.at(t))).toBeLessThan(.01);
  }
});

it('shows the resort rating and whole named course separately from each mapped section', () => {
  for (const [id, name, expectedGrade] of [
    ['kr-phoenix-pyeongchang', 'Panorama', 'intermediate'],
    ['kr-phoenix-pyeongchang', 'Dizzy', 'expert'],
    ['kr-phoenix-pyeongchang', 'Paradise', 'expert'],
    ['ikon-mnyp', 'Silver', 'expert'],
    ['ikon-mnyp', 'Gold Valley', 'advanced'],
  ]) {
    const {net, dem} = mountain(id);
    const piste = net.operatorSurvey.pistes.find(p => p.name === name);
    const mapped = networkDirectory(net).filter(e => e.name === name && e.kind === 'run' && e.listed);
    expect(mapped).toHaveLength(1);
    expect(mapped[0].aliases.has(piste.localName)).toBe(true);
    expect(mapped[0].features.map(f => f.id).sort()).toEqual([...piste.sections].sort());
    expect(mapped[0].features.every(f => f.grade === expectedGrade)).toBe(true);
    const primary = mapped[0].features.find(f => f.id === piste.sections[0]);
    expect(buildNetworkSector(net, dem, primary).trails[0].difficulty).toBe(expectedGrade);
  }
  const {net, dem} = mountain('ikon-mnyp');
  for (const [name, expected] of [['Gold Fantastic',1858], ['Gold Valley',1760]]) {
    const course = net.courses.find(c => c.name === name);
    const result = measureCourse(net, dem, course);
    expect(Math.round(result.namedMeters)).toBe(expected);
    expect(result.namedMeters).toBeCloseTo(result.meters);
    expect(course.publishedMeters).toBe(1850);
  }
  const phoenix = networkDirectory(mountain('kr-phoenix-pyeongchang').net);
  expect(phoenix.find(e => e.name === 'Kiwi' && e.listed)?.features).toEqual([]);
  expect(phoenix.find(e => e.name === 'Halfpipe' && e.listed)?.features).toEqual([]);
});

it('measures the 3D length of a bent line and falls back to plan length with unknown heights', () => {
  const path = [[0,0,30],[3,4],[6,0,6]];
  expect(measureMapLine(path, {height: () => 18})).toEqual({lengthM:26, dropM:24, hasHeights:true});
  expect(measureMapLine(path)).toEqual({lengthM:10, dropM:24, hasHeights:false});
});

it('restores source ways only once and keeps them selectable by their operator-listed name', () => {
  const pins = JSON.parse(readFileSync('config/piste-membership.json', 'utf8'));
  for (const [id, rows] of Object.entries(pins.resorts)) {
    const {net} = mountain(id);
    const restored = net.features.filter(f => f.operatorMatched);
    expect(restored.length, id).toBe(rows.length);
    const listed = networkDirectory(net).filter(e => e.listed).flatMap(e => e.features);
    for (const f of restored) {
      expect(listed, f.name).toContain(f);
      expect(net.features.filter(other => other.id === f.id)).toHaveLength(1);
      expect(f.geometrySource).toMatch(/^https:\/\/www\.openstreetmap\.org\/way\/\d+$/);
    }
  }
});

it('installs reviewed lift returns on the intended lift without replacing unrelated mountain areas', () => {
  const reviews = JSON.parse(readFileSync('config/reviewed-returns.json', 'utf8'));
  for (const [id, review] of Object.entries(reviews)) {
    const {net, dem} = mountain(id);
    expect(net.snapshot).toBe(review.snapshot);
    for (const pin of review.routes) {
      const matching = net.areas.filter(a => a.liftId === pin.area.liftId);
      expect(matching, id).toHaveLength(1);
      const [area] = matching;
      expect(area, id).toMatchObject({returnToLift:true, runId:pin.area.runId});
      const lift = net.features.find(f => f.id === area.liftId);
      const ride = buildNetworkSector(net, dem, lift);
      expect(ride.returnToLift, id).toBe(true);
      expect(ride.trails[0].id, id).toBe(area.descent?.id ?? area.runId);
    }
  }
  const {net} = mountain('zao-onsen-jp');
  expect(net.transfers.map(t => t.name)).toContain('Chuo Ropeway to Chuo No. 1 Pair');
});

it('connects the five verified Shiga Kogen sections to Bunadaira without changing the opening lift', () => {
  const {net, dem} = mountain('ikon-shig-hsy');
  const [trip] = net.transfers;
  const ride = buildNetworkTransfer(net, dem, trip);
  const opening = net.areas.find(a => a.name === net.defaultArea);
  expect(opening.liftId).toBe(trip.fromLiftId);
  expect(opening.returnToLift).toBeUndefined();
  expect(trip.sections).toHaveLength(5);
  expect(ride.mappedTransfer).toBe(true);
  expect(ride.secondaryLifts[0].name).toContain('Bunadaira');
  expect(ride.trails[0].points.length).toBeGreaterThan(100);
});

it('keeps Welli Hilli operator-only slopes searchable and uses published lift times on mapped lifts', () => {
  const {net, dem} = mountain('kr-welli-hilli-park');
  const alpha = networkDirectory(net).find(x => x.name === 'Alpha A2');
  expect(alpha).toMatchObject({listed: true, features: []});
  expect(net.operatorSurvey.pistes.find(p => p.name === 'Alpha A2')).toMatchObject({lengthM:598, level:'Beginner'});
  const delta = net.features.find(f => f.label === 'Delta');
  expect(buildNetworkSector(net, dem, delta).lift.rideSeconds).toBe(154);
});

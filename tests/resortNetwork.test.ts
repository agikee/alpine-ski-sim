import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import { NetworkTerrain, networkDirectory, unavailableItinerary, type ResortNetwork } from '../src/sim/resorts/resortNetwork.ts';
import { buildNetworkSector, buildNetworkTransfer, canModel } from '../src/sim/resorts/networkSector.ts';
import { getResortSectorTerrain, ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';

const read = (path: string) => JSON.parse(readFileSync(new URL('../public/resort-networks/' + path + '.json', import.meta.url), 'utf8'));

describe.each(RESORT_LIST)('$name resort-wide map', resort => {
  const network: ResortNetwork = read(resort.id);
  const raw = read('terrain/' + resort.id);
  const terrain = new NetworkTerrain(raw.cols, raw.rows, raw.step, raw.margin, raw.elevations);

  it('keeps all sourced map features and operator names discoverable', () => {
    expect(network.resortId).toBe(resort.id);
    expect(raw.origin).toEqual(network.origin);
    const directory = networkDirectory(network);
    expect(new Set(directory.flatMap(entry => entry.features)).size).toBe(network.features.length);
    expect(new Set(network.features.map(f => f.id)).size).toBe(network.features.length);
    for (const [kind,name,zone] of network.listings) {
      expect(directory.some(e => e.kind === kind && e.aliases.has(name) && (!zone || e.zones.has(zone)))).toBe(true);
    }
    expect(network.features.filter(f => f.kind === 'lift').length).toBeGreaterThanOrEqual(7);
    expect(network.features.filter(f => f.kind === 'run').length).toBeGreaterThanOrEqual(27);
    for (const f of network.features) {
      expect(f.paths.every(line => line.length >= (f.area ? 4 : 2))).toBe(true);
      for (const line of f.paths) {
        expect(line.every(([x,y]) => x>=0 && y>=0 && x<=network.size[0] && y<=network.size[1])).toBe(true);
        if (f.area) expect(line[0].slice(0,2)).toEqual(line.at(-1)!.slice(0,2));
      }
    }
  });

  it('builds a skiable scene on real terrain without extending a run to the lift', () => {
    const run = network.features.find(f => f.kind === 'run' && f.name && canModel(f))!;
    const spec = buildNetworkSector(network,terrain,run);
    const sector = new ResortSectorTerrain(spec);
    expect(spec.trails[0].id).toBe(run.id);
    expect(spec.heightU16Base64.length).toBeGreaterThan(1000);
    const [first,last] = [run.paths[0][0],run.paths[0].at(-1)!];
    const points = spec.trails[0].points;
    expect(Math.hypot(points[0].x-points.at(-1)!.x, points[0].z-points.at(-1)!.z)/spec.worldUnitsPerMeter)
      .toBeCloseTo(Math.hypot(first[0]-last[0],first[1]-last[1]),2);
    expect(sector.trailSummaries[0].lengthM).toBeGreaterThan(0);
    expect(sector.podLifts.every(lift => !lift.name.endsWith(' Lower Pod'))).toBe(true);
    const lift = network.features.find(f => f.kind === 'lift' && f.name)!;
    expect(buildNetworkSector(network,terrain,lift).podId).toBe('network-' + lift.id);
  });
});

it('includes both Palisades mountains and excludes Nordic-only terrain at Cypress', () => {
  const palisades: ResortNetwork = read('palisades-tahoe');
  expect(palisades.features.some(f => f.name === 'Alpine Bowl' && f.kind === 'lift')).toBe(true);
  expect(palisades.features.some(f => f.name?.includes('Funitel') && f.kind === 'lift')).toBe(true);
  const cypress: ResortNetwork = read('cypress-bc');
  expect(cypress.listings.every(row=>!row[2].includes('Nordic'))).toBe(true);
  const niseko: ResortNetwork = read('niseko-jp');
  expect(new Set(niseko.listings.map(row=>row[2]))).toEqual(new Set(['Niseko Village','Grand Hirafu','Annupuri','Hanazono']));
});

it.each([
  ['niseko-jp', ['Grand Hirafu', 'Hanazono', 'Niseko Village', 'Annupuri']],
  ['furano-jp', ['Furano Zone', 'Kitanomine Zone']],
  ['zao-onsen-jp', ['Uwanodai', 'Chuo', 'Paradise', 'Juhyo Summit', 'Utopia', 'Yokokura & Omori']],
])('opens the named mountain areas for %s from mapped lifts and rated runs', (id, names) => {
  const network: ResortNetwork = read(id);
  const grid = read('terrain/' + id);
  const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  expect(network.areas?.map(area => area.name)).toEqual(names);
  for (const area of network.areas!) {
    const lift = network.features.find(f => f.id === area.liftId)!;
    const spec = buildNetworkSector(network, terrain, lift);
    expect(lift.kind).toBe('lift');
    expect(spec.podName).toBe(area.name);
    expect(spec.trails[0].id).toBe(area.runId);
    expect(spec.realSummitElevM - spec.realBaseElevM).toBeGreaterThan(50);
    expect(new ResortSectorTerrain(spec).trailSummaries[0].lengthM).toBeGreaterThan(100);
    if (area.name === network.defaultArea) expect(spec).toEqual(getResortSectorTerrain(id).spec);
  }
});

it('matches Furano route codes and Japanese Zao lift names while preserving listings without geometry', () => {
  const furano = networkDirectory(read('furano-jp'));
  expect(furano.find(e => e.aliases.has('H1'))?.features).toHaveLength(2);
  expect(furano.find(e => e.listed && e.aliases.has('K1'))?.features).toHaveLength(4);
  expect(furano.find(e => e.aliases.has('Snow Escalator (Furano Zone)'))?.features).toHaveLength(0);
  const zao = networkDirectory(read('zao-onsen-jp'));
  expect(zao.find(e => e.listed && e.aliases.has('中央ゲレンデ'))?.features).toHaveLength(2);
  expect(zao.find(e => e.aliases.has('蔵王ロープウェイ山頂線'))).toMatchObject({
    name: 'Zao Ropeway Summit Line', listed: true, features: [expect.objectContaining({ kind: 'lift' })],
  });
});

it('opens only connected Japanese transfers and keeps their real lift terminals in the scene', () => {
  for (const [id, count] of [['zao-onsen-jp', 2], ['furano-jp', 1]] as const) {
    const network: ResortNetwork = read(id);
    const raw = read('terrain/' + id);
    const terrain = new NetworkTerrain(raw.cols, raw.rows, raw.step, raw.margin, raw.elevations);
    expect(network.transfers).toHaveLength(count);
    for (const transfer of network.transfers!) {
      const spec = buildNetworkTransfer(network, terrain, transfer);
      const sector = new ResortSectorTerrain(spec);
      expect(spec.mappedTransfer).toBe(true);
      expect(sector.podLifts).toHaveLength(2);
      expect(sector.trailSummaries).toHaveLength(1);
      const points = spec.trails[0].points;
      expect(points[0]).toEqual({ x: spec.lift.summitX, z: spec.lift.summitZ });
      expect(points.at(-1)).toEqual({ x: spec.secondaryLifts![0].x1, z: spec.secondaryLifts![0].z1 });

      // Even two lines separated by only a metre require a verified junction.
      const last = transfer.sections.at(-1)!;
      const feature = network.features.find(f => f.id === last.runId)!;
      const [x, y] = last.to ?? feature.paths[0].at(-1)!;
      const nearby = { ...feature, id: 'nearby-run', paths: [[[x + 1, y], [x + 2, y]]] as typeof feature.paths };
      expect(() => buildNetworkTransfer({ ...network, features: [...network.features, nearby] }, terrain, {
        ...transfer, sections: [...transfer.sections, { runId: nearby.id }],
      })).toThrow('disconnected');
    }
  }
});

it('matches the individual Wonderland chairs and preserves the unknown Ace Gondola ride time', () => {
  const network: ResortNetwork = read('niseko-jp');
  const entries = networkDirectory(network);
  expect(entries.find(e => e.name === 'Wonderland Chair A')?.features).toHaveLength(0);
  expect(entries.find(e => e.name === 'Wonderland Chair B')?.features[0].rideSeconds).toBe(300);
  expect(entries.find(e => e.name === 'Ace Gondola')?.features[0].rideSeconds).toBeUndefined();
});

it('gates the full Zao itinerary when either connector lacks verified geometry', () => {
  const network: ResortNetwork = read('zao-onsen-jp');
  const grid = read('terrain/zao-onsen-jp');
  const terrain = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);
  const itinerary = 'transfer-chuo-juhyo';
  const notice = unavailableItinerary(network, itinerary)!;
  expect(notice.gaps?.map(gap => gap.name)).toEqual(['Chuo to Paradise Pair', 'Utopia to Juhyo Kogen station']);
  for (const gap of notice.gaps!) {
    const missingOne = { ...network, transferNotice: { ...notice, gaps: [gap] } };
    expect(() => buildNetworkTransfer(missingOne, terrain, { ...network.transfers![0], id: itinerary }))
      .toThrow('unverified connectors');
  }
  for (const transfer of network.transfers!) {
    expect(unavailableItinerary(network, transfer.id)).toBeUndefined();
    expect(buildNetworkTransfer(network, terrain, transfer).mappedTransfer).toBe(true);
  }
});

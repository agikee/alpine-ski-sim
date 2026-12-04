import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadResortSectorTerrain, ResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { NetworkTerrain, type ResortNetwork } from '../src/sim/resorts/resortNetwork.ts';
import { buildNetworkSector, canModel } from '../src/sim/resorts/networkSector.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';

function assertProgressBounds(sector: ResortSectorTerrain, label: string): void {
  for (const j of sector.junctions) {
    for (const b of j.branches) {
      expect(b.progress01, `${label} junction ${j.id} branch t${b.trailIdx}`).toBeGreaterThanOrEqual(0);
      expect(b.progress01, `${label} junction ${j.id} branch t${b.trailIdx}`).toBeLessThanOrEqual(1);
    }
    for (const e of j.exits) {
      expect(e.progress01, `${label} junction ${j.id} exit t${e.trailIdx}`).toBeGreaterThanOrEqual(0);
      expect(e.progress01, `${label} junction ${j.id} exit t${e.trailIdx}`).toBeLessThanOrEqual(1);
    }
  }
  for (let li = 0; li < sector.podLifts.length; li++) {
    for (const ex of sector.liftExits[li]) {
      expect(ex.progress01, `${label} lift ${li} exit t${ex.trailIdx}`).toBeGreaterThanOrEqual(0);
      expect(ex.progress01, `${label} lift ${li} exit t${ex.trailIdx}`).toBeLessThanOrEqual(1);
    }
    for (const en of sector.liftEntries[li]) {
      expect(en.progress01, `${label} lift ${li} entry t${en.trailIdx}`).toBeGreaterThanOrEqual(0);
      expect(en.progress01, `${label} lift ${li} entry t${en.trailIdx}`).toBeLessThanOrEqual(1);
    }
  }
}

describe('seekTimeOfDay junction & lift-entry progress bounds and circulation', () => {
  it.each([
    'ikon-mnyp',
    'epic-breckenridge-co',
    'epic-big-boulder-pa',
    'heavenly-tahoe',
    'niseko-jp',
    'kr-phoenix-pyeongchang',
  ])('keeps all junction and lift progress01 values strictly within [0, 1] on %s', async (id) => {
    const sector = await loadResortSectorTerrain(id);
    assertProgressBounds(sector, id);
  }, 20_000);

  it('prevents route_complete seek-freezes on Mona Yongpyong default and key runs at 10:00 and keeps riders circulating', async () => {
    const resort = getResortProfile('ikon-mnyp');
    const defaultSector = await loadResortSectorTerrain('ikon-mnyp');
    const net = JSON.parse(readFileSync('public/resort-networks/ikon-mnyp.json', 'utf8')) as ResortNetwork;
    const grid = JSON.parse(readFileSync('public/resort-networks/terrain/ikon-mnyp.json', 'utf8'));
    const dem = new NetworkTerrain(grid.cols, grid.rows, grid.step, grid.margin, grid.elevations);

    const targets: Array<[string, ResortSectorTerrain]> = [['default', defaultSector]];
    for (const name of ['Mega Green', 'Pink', 'Red']) {
      const feat = net.features.find(f => canModel(f) && f.kind === 'run' && new RegExp(name, 'i').test(f.name));
      expect(feat, `ikon-mnyp ${name}`).toBeDefined();
      targets.push([name, new ResortSectorTerrain(buildNetworkSector(net, dem, feat!, resort))]);
    }

    for (const [label, sector] of targets) {
      assertProgressBounds(sector, `ikon-mnyp:${label}`);
      const sim = new SkierSimulation();
      sim.setResortWithSector(resort, sector);
      sim.seekTimeOfDay(10, false, true);

      expect(
        sim.agents.filter(a => a.state === 'route_complete').length,
        `ikon-mnyp ${label} route_complete right after seek(10)`,
      ).toBe(0);

      const startT = sim.simTime;
      while (sim.simTime < startT + 30) sim.step(1 / 15);
      expect(
        sim.agents.filter(a => a.state === 'route_complete').length,
        `ikon-mnyp ${label} route_complete after 30s live steps`,
      ).toBe(0);
      expect(
        sim.agents.filter(a => a.state === 'skiing' || a.state === 'riding_lift').length,
        `ikon-mnyp ${label} active riders`,
      ).toBeGreaterThan(50);
    }
  }, 30_000);

  it.each([
    ['niseko-jp', 'Super to Sennoki curved base approach'],
    ['heavenly-tahoe', 'Ridge Bowl authored mappedReturn apron'],
    ['epic-solden-7', 'curved base approach hairpin'],
    ['ikon-nordic-mountain', 'mid-mountain lift skip downstream junction turn'],
  ])('keeps %s (%s) at zero route_complete after seekTimeOfDay(10) and 30s live circulation', async (id) => {
    const resort = getResortProfile(id);
    const sector = await loadResortSectorTerrain(id);
    assertProgressBounds(sector, id);

    const sim = new SkierSimulation();
    sim.setResortWithSector(resort, sector);
    sim.seekTimeOfDay(10, false, true);

    expect(
      sim.agents.filter(a => a.state === 'route_complete').length,
      `${id} route_complete right after seek(10)`,
    ).toBe(0);

    const startT = sim.simTime;
    while (sim.simTime < startT + 30) sim.step(1 / 15);

    expect(
      sim.agents.filter(a => a.state === 'route_complete').length,
      `${id} route_complete after 30s live steps`,
    ).toBe(0);
    expect(
      sim.agents.filter(a => a.state === 'skiing' || a.state === 'riding_lift').length,
      `${id} active riders`,
    ).toBeGreaterThan(50);
  }, 30_000);
});

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { NetworkTerrain, type ResortNetwork } from '../src/sim/resorts/resortNetwork.ts';
import { computeMountainZones } from '../src/sim/zoneComparison.ts';

function loadNetworkAndTerrain(resortId: string): { network: ResortNetwork; terrain: NetworkTerrain } {
  const net = JSON.parse(
    fs.readFileSync(path.resolve('public/resort-networks', `${resortId}.json`), 'utf8'),
  ) as ResortNetwork;
  const tRaw = JSON.parse(
    fs.readFileSync(path.resolve('public/resort-networks/terrain', `${resortId}.json`), 'utf8'),
  );
  const terrain = new NetworkTerrain(tRaw.cols, tRaw.rows, tRaw.step, tRaw.margin, tRaw.elevations);
  return { network: net, terrain };
}

describe('In-resort Mountain Zones comparison', () => {
  it('discovers multi-elevation zones across flagship mega-resorts and Korean resorts', () => {
    for (const id of ['heavenly-tahoe', 'whistler-bc', 'kr-high1', 'kr-welli-hilli-park']) {
      const { network, terrain } = loadNetworkAndTerrain(id);
      const engine = new MountainConditionsEngine(getResortProfile(id));
      engine.setScenario('bluebird_corn', true);
      engine.setSeason('jan');
      const snap = engine.solveAtHour(10.0);
      const zones = computeMountainZones(network, terrain, snap, 5);
      expect(zones.length).toBeGreaterThanOrEqual(3);
      expect(zones.filter((z) => z.isRecommended)).toHaveLength(1);
      expect(zones[0].isRecommended).toBe(true);
      for (const z of zones) {
        expect(z.verticalDropM).toBeGreaterThanOrEqual(45);
        expect(z.zoneScore).toBeGreaterThanOrEqual(2);
        expect(z.zoneScore).toBeLessThanOrEqual(10);
      }
    }
  });

  it('favors sheltered lower/mid zones during high summit winds and high cold zones during warm base slush', () => {
    const { network, terrain } = loadNetworkAndTerrain('heavenly-tahoe');
    const engine = new MountainConditionsEngine(getResortProfile('heavenly-tahoe'));

    // High summit windstorm: sheltered lower/mid zone should outscore exposed summit lifts
    engine.setScenario('bluebird_corn', true);
    engine.setSeason('jan');
    engine.setOverrides({ summitWindKmh: 76, windGustKmh: 98, basePeakTempC: -3, overnightFreshCm: 5 });
    const windyZones = computeMountainZones(network, terrain, engine.solveAtHour(10.0), 5);
    const exposedUpper = windyZones.find((z) => z.windStatus === 'exposed');
    expect(exposedUpper).toBeDefined();
    expect(windyZones[0].windKmh).toBeLessThan(exposedUpper!.windKmh);
    expect(windyZones[0].zoneScore).toBeGreaterThan(exposedUpper!.zoneScore);

    // Warm spring afternoon with low-elevation slush & cold summit: upper zone should win
    engine.setScenario('bluebird_corn', true);
    engine.setSeason('mar');
    engine.setOverrides({ basePeakTempC: 10, summitWindKmh: 16, windGustKmh: 22, overnightFreshCm: 0 });
    const warmZones = computeMountainZones(network, terrain, engine.solveAtHour(14.0), 5);
    const lowest = [...warmZones].sort((a, b) => a.baseElevM - b.baseElevM)[0];
    expect(warmZones[0].topElevM).toBeGreaterThan(lowest.topElevM);
  });
});

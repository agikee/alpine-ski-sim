import { describe, expect, it } from 'vitest';
import {
  COMPASS_OCTANTS,
  buildRoseBucketMap,
  compassAspectDeg,
  computeSolarDaylight,
  octantFromAspectDeg,
} from '../src/sim/aspectSnowRose.ts';
import {
  DEFAULT_BOWL_TERRAIN_PROVIDER,
  HEAVENLY_TAHOE_PROFILE,
  MountainConditionsEngine,
  computeResortComparisonScores,
  computeSolarPosition,
} from '../src/sim/MountainConditionsEngine.ts';
import { loadResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import type { LiveResortWeatherPayload } from '../src/sim/liveResortFeed.ts';
import type { TerrainSurfaceProvider } from '../src/sim/types.ts';

/** Builds a simple planar terrain tilting downhill toward +Z with constant slope angle. */
function makePlanarTerrain(slopeDeg: number, id = 'planar-test'): TerrainSurfaceProvider {
  const rad = (slopeDeg * Math.PI) / 180;
  const ny = Math.cos(rad);
  const nz = Math.sin(rad);
  const span = 200;
  const maxY = Math.tan(rad) * span;
  return {
    id,
    localBaseY: 0,
    localSummitY: Math.max(1, maxY),
    worldBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    snowBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    getElevation: (_x, z) => ((100 - z) / span) * maxY,
    getNormal: () => ({ x: 0, y: ny, z: nz }),
    getSlopeDeg: () => slopeDeg,
    getTrailInfo: () => ({
      pisteMask: 1,
      islandMask: 0,
      nearestCenterX: 0,
      corridorHalfWidth: 100,
    }),
  };
}

/**
 * Builds a symmetric east-west ridgeline terrain:
 * - z > 0 slopes downhill toward +Z (bearing `downhillCompassBearingDeg`)
 * - z < 0 slopes downhill toward -Z (bearing `downhillCompassBearingDeg + 180°`)
 * Used to contrast sun-facing vs shaded opposing aspects on the same mountain.
 */
function makeTwoSidedRidgeTerrain(slopeDeg = 22): TerrainSurfaceProvider {
  const rad = (slopeDeg * Math.PI) / 180;
  const ny = Math.cos(rad);
  const nz = Math.sin(rad);
  const halfSpan = 100;
  const peakY = Math.tan(rad) * halfSpan;
  return {
    id: `ridge-test-${slopeDeg}`,
    localBaseY: 0,
    localSummitY: peakY,
    worldBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    snowBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    getElevation: (_x, z) => Math.max(0, (1 - Math.abs(z) / halfSpan) * peakY),
    getNormal: (_x, z) => (z >= 0 ? { x: 0, y: ny, z: nz } : { x: 0, y: ny, z: -nz }),
    getSlopeDeg: () => slopeDeg,
    getTrailInfo: () => ({
      pisteMask: 1,
      islandMask: 0,
      nearestCenterX: 0,
      corridorHalfWidth: 100,
    }),
  };
}

describe('Aspect × Elevation Snow Rose & Vertical Mountain Telemetry', () => {
  it('aligns compass aspect with computeSolarPosition azimuth geometry across rotated bearings', () => {
    // Verify that for any local normal (nx, nz) and downhill bearing, a sun at azimuth === compassAspectDeg
    // maximizes the horizontal dot product nx * sx + nz * sz in computeSolarPosition's world frame.
    const normals: Array<[number, number]> = [
      [0, 0.5],     // downhill (+Z)
      [0, -0.5],    // uphill (-Z)
      [-0.5, 0],    // +90° clockwise from downhill
      [0.5, 0],     // -90° counter-clockwise from downhill
      [-0.35, 0.35],
    ];
    for (const bearing of [0, 45, 135, 210, 355]) {
      for (const [nx, nz] of normals) {
        const aspect = compassAspectDeg(nx, nz, bearing);
        const relRad = ((aspect - bearing) * Math.PI) / 180;
        const sx = -Math.sin(relRad);
        const sz = Math.cos(relRad);
        const alignedDot = nx * sx + nz * sz;
        const oppositeDot = nx * -sx + nz * -sz;
        expect(alignedDot).toBeCloseTo(Math.hypot(nx, nz), 6);
        expect(alignedDot).toBeGreaterThan(oppositeDot);
      }
    }

    // Rotating downhillCompassBearingDeg shifts a planar slope's modeled rose octant cleanly.
    const planar = makePlanarTerrain(18, 'planar-rotate');
    const checks: Array<[number, (typeof COMPASS_OCTANTS)[number]]> = [
      [0, 'N'],
      [90, 'E'],
      [180, 'S'],
      [270, 'W'],
      [135, 'SE'],
    ];
    for (const [bearing, expectedOctant] of checks) {
      const resort = { ...HEAVENLY_TAHOE_PROFILE, downhillCompassBearingDeg: bearing };
      const engine = new MountainConditionsEngine(resort, planar);
      const rose = engine.solveAtHour(10).aspectRose!.current;
      expect(rose.totalWedges).toBe(24);
      expect(rose.modeledWedges).toBe(3);
      for (const cell of rose.cells) {
        if (cell.octant === expectedOctant) {
          expect(cell.coverage).toBe('modeled');
          expect(cell.cellCount).toBeGreaterThan(0);
          expect(cell.surface).not.toBeNull();
        } else {
          expect(cell.coverage).toBe('none');
          expect(cell.cellCount).toBe(0);
          expect(cell.surface).toBeNull();
          expect(cell.snowDepthCm).toBe(0);
          expect(cell.sunExposure).toBe(0);
        }
      }
    }
  });

  it('excludes flat terrain (<= 3 deg) and prioritizes on-piste cells within each bucket', () => {
    const flatTerrain = makePlanarTerrain(1.5, 'flat-lot');
    const flatEngine = new MountainConditionsEngine(HEAVENLY_TAHOE_PROFILE, flatTerrain);
    const flatRose = flatEngine.solveAtHour(10).aspectRose!.current;
    expect(flatRose.modeledWedges).toBe(0);
    expect(flatRose.cells.every((c) => c.coverage === 'none' && c.surface === null)).toBe(true);

    // Bucket with both on-piste (elev 2400m) and off-piste (elev 2200m) sloped cells prioritizes on-piste.
    const nx = new Float32Array([0, 0, 0]);
    const nz = new Float32Array([0.4, 0.4, -0.4]);
    const slope = new Float32Array([15, 15, 15]);
    const elevFrac = new Float32Array([0.5, 0.5, 0.5]);
    const elevM = new Float32Array([2400, 2200, 2300]);
    const piste = new Float32Array([0.9, 0.0, 0.0]); // cell 0 is on-piste N/mid; cell 1 is off-piste N/mid; cell 2 is off-piste S/mid
    const map = buildRoseBucketMap(nx, nz, slope, elevFrac, elevM, piste, 0, 2000, 3000);
    const nMid = 0 * 3 + 1; // N, mid
    const sMid = 4 * 3 + 1; // S, mid
    expect(map.cellRoseBucket[0]).toBe(nMid);
    expect(map.cellRoseBucket[1]).toBe(255); // excluded because N/mid has on-piste coverage
    expect(map.cellRoseBucket[2]).toBe(sMid); // included via sloped terrain fallback
    expect(map.bucketCellCount[nMid]).toBe(1);
    expect(map.bucketMeanElevM[nMid]).toBeCloseTo(2400, 3);
    expect(map.bucketCellCount[sMid]).toBe(1);
    expect(map.bucketMeanElevM[sMid]).toBeCloseTo(2300, 3);
  });

  it('captures morning (10:00) vs afternoon (14:00) solar progression on opposing S vs N aspects', () => {
    const ridge = makeTwoSidedRidgeTerrain(24);
    // Bearing 180° => +Z side faces South (180°), -Z side faces North (0°).
    const resort = { ...HEAVENLY_TAHOE_PROFILE, downhillCompassBearingDeg: 180 };
    const engine = new MountainConditionsEngine(resort, ridge);
    engine.setScenario('bluebird_corn');
    engine.setSeason('mar');
    engine.setOverrides({ basePeakTempC: 7.5, cloudCover: 0.05, snowfallCmHr: 0 });
    const snap = engine.solveAtHour(12);
    const rose = snap.aspectRose!;
    expect(rose.morning.hour).toBe(10);
    expect(rose.afternoon.hour).toBe(14);
    expect(rose.current.hour).toBe(12);

    const cell = (r: typeof rose.morning, octant: 'S' | 'N', band: 'base' | 'mid' | 'top') =>
      r.cells.find((c) => c.octant === octant && c.band === band)!;

    const southMorning = cell(rose.morning, 'S', 'mid');
    const northMorning = cell(rose.morning, 'N', 'mid');
    const southAfternoon = cell(rose.afternoon, 'S', 'mid');
    const northAfternoon = cell(rose.afternoon, 'N', 'mid');

    expect(southMorning.coverage).toBe('modeled');
    expect(northMorning.coverage).toBe('modeled');
    // South-facing slope receives significantly stronger direct sun than shaded North-facing slope.
    expect(southMorning.sunExposure).toBeGreaterThan(northMorning.sunExposure + 0.15);
    expect(southAfternoon.sunExposure).toBeGreaterThan(northAfternoon.sunExposure + 0.15);
    // By 14:00 in warm spring sun, south-facing mid softens into Spring Corn or Heavy Slush.
    expect(['Spring Corn', 'Heavy Slush']).toContain(southAfternoon.surface);
  });

  it('populates realistic aspectRose and VerticalMountainTelemetry on a real resort sector, including thermal inversions', async () => {
    const resort = getResortProfile('heavenly-tahoe');
    const sector = await loadResortSectorTerrain('heavenly-tahoe');
    const engine = new MountainConditionsEngine(sector.resortProfile(resort), sector);
    const snap = engine.solveAtHour(11);

    expect(snap.aspectRose).toBeDefined();
    expect(snap.aspectRose!.current.modeledWedges).toBeGreaterThan(0);
    expect(snap.aspectRose!.morning.hour).toBe(10);
    expect(snap.aspectRose!.afternoon.hour).toBe(14);

    const vt = snap.verticalTelemetry!;
    expect(vt).toBeDefined();
    expect(vt.baseElevM).toBe(resort.baseElevationM);
    expect(vt.midElevM).toBe(resort.midElevationM);
    expect(vt.summitElevM).toBe(resort.summitElevationM);
    expect(vt.dayMinFreezeM).toBeLessThanOrEqual(vt.freezingLevelM);
    expect(vt.dayMaxFreezeM).toBeGreaterThanOrEqual(vt.freezingLevelM);
    expect(vt.freezingLevelFrac01).toBeGreaterThanOrEqual(0);
    expect(vt.freezingLevelFrac01).toBeLessThanOrEqual(1);
    expect(vt.inversionActive).toBe(false);
    expect(vt.inversionHours).toBe(0);
    expect(vt.inversionStartHour).toBeNull();
    expect(vt.windGustKmh).toBeGreaterThanOrEqual(vt.windSpeedKmh);
    expect(vt.windCompassLabel).toBe(snap.compassWindLabel);

    // Thermal inversion live feed (summit warmer than base by > 0.5°C from 08:00..11:00)
    const invFeed: LiveResortWeatherPayload = {
      resortId: resort.id,
      fetchedAtMs: Date.now(),
      forecastDate: '2026-01-18',
      completeForecast: true,
      localTimeIso: '2026-01-18T10:00',
      localHour: 10,
      sourceLabel: 'Synthetic Inversion',
      snotel: null,
      settledBaseCm: 120,
      summitSnowDepthCm: 160,
      past24hSnowCm: 0,
      currentBaseTempC: -5,
      currentSummitTempC: 1,
      currentRhPct: 55,
      currentWindKmh: 18,
      currentWindGustKmh: 28,
      currentWindDirDeg: 245,
      currentVisibilityKm: 16,
      hourlySlots: Array.from({ length: 9 }, (_, i) => {
        const hour = 8 + i;
        const inverted = hour <= 11;
        return {
          hour,
          baseTempC: inverted ? -5 : 1,
          summitTempC: inverted ? 1 : -4,
          relativeHumidityPct: 55,
          wetBulbBaseC: inverted ? -6 : -1,
          wetBulbSummitC: inverted ? -1 : -5,
          snowfallCmHr: 0,
          rainMmHr: 0,
          baseSnowDepthCm: 120,
          summitSnowDepthCm: 160,
          freezingLevelM: inverted ? 3100 : 2200,
          cloudCover: 0.1,
          visibilityKm: 16,
          summitWindKmh: 18,
          windGustKmh: 28,
          windDirectionDeg: 245,
          shortwaveWm2: 350,
        };
      }),
    };
    const invSnap = engine.setLiveFeed(invFeed, 10);
    const invVt = invSnap.verticalTelemetry!;
    expect(invVt.inversionActive).toBe(true);
    expect(invVt.inversionStartHour).toBe(8);
    expect(invVt.inversionHours).toBe(4);
    expect(invVt.windSpeedKmh).toBeCloseTo(invSnap.currentPoint.summitWindKmh, 3);
    expect(invVt.windSpeedKmh).toBeCloseTo(18 * (resort.ridgeExposure ?? 1), 1);
    expect(invVt.windGustKmh).toBeCloseTo(invSnap.currentPoint.windGustKmh!, 3);
    expect(invVt.windGustKmh).toBeGreaterThan(invVt.windSpeedKmh);
    expect(invVt.windDirectionDeg).toBeCloseTo(245, 1);
    expect(invVt.windCompassLabel).toBe('WSW');
  });

  it('computes accurate sunrise, sunset, solar noon, and polar-night null bounds across timezones', () => {
    // Heavenly Tahoe (38.935°N, -119.94°E, UTC-8) in January
    const heavenly = computeSolarDaylight(
      HEAVENLY_TAHOE_PROFILE.latitudeDeg,
      'jan',
      HEAVENLY_TAHOE_PROFILE.longitudeDeg,
      HEAVENLY_TAHOE_PROFILE.utcOffsetHours,
    );
    expect(heavenly.sunriseHour).toBeGreaterThan(6.5);
    expect(heavenly.sunriseHour).toBeLessThan(7.8);
    expect(heavenly.sunsetHour).toBeGreaterThan(16.3);
    expect(heavenly.sunsetHour).toBeLessThan(17.5);
    expect(heavenly.solarPeakHour).toBeGreaterThan(11.5);
    expect(heavenly.solarPeakHour).toBeLessThan(12.5);

    // Niseko United (42.86°N, 140.68°E, UTC+9) in January (east of 135°E meridian => solar noon ~11:37 JST)
    const nisekoProfile = getResortProfile('niseko-jp');
    const niseko = computeSolarDaylight(
      nisekoProfile.latitudeDeg,
      'jan',
      nisekoProfile.longitudeDeg,
      nisekoProfile.utcOffsetHours,
    );
    expect(niseko.sunriseHour).toBeGreaterThan(6.5);
    expect(niseko.sunriseHour).toBeLessThan(7.5);
    expect(niseko.sunsetHour).toBeGreaterThan(15.8);
    expect(niseko.sunsetHour).toBeLessThan(17.0);
    expect(niseko.solarPeakHour).toBeCloseTo(11.62, 1);

    // Consistency with computeSolarPosition: sun is just above horizon right after sunrise and just below right before.
    const justAfter = computeSolarPosition(
      nisekoProfile.latitudeDeg,
      'jan',
      niseko.sunriseHour! + 0.25,
      nisekoProfile.downhillCompassBearingDeg,
      nisekoProfile.longitudeDeg,
      nisekoProfile.utcOffsetHours,
    );
    const justBefore = computeSolarPosition(
      nisekoProfile.latitudeDeg,
      'jan',
      niseko.sunriseHour! - 0.25,
      nisekoProfile.downhillCompassBearingDeg,
      nisekoProfile.longitudeDeg,
      nisekoProfile.utcOffsetHours,
    );
    expect(justAfter.elevationDeg).toBeGreaterThan(0);
    expect(justBefore.elevationDeg).toBeLessThan(0);

    // Polar night (78°N in January) returns null sunrise/sunset gracefully
    const polar = computeSolarDaylight(78, 'jan', 15, 1);
    expect(polar.sunriseHour).toBeNull();
    expect(polar.sunsetHour).toBeNull();
    expect(octantFromAspectDeg(359.5)).toBe('N');
    expect(octantFromAspectDeg(22.5)).toBe('NE');
  });

  it('keeps loadForComparison and computeResortComparisonScores fast and deterministic', () => {
    const engine = new MountainConditionsEngine();
    const cmp = engine.loadForComparison(
      HEAVENLY_TAHOE_PROFILE,
      DEFAULT_BOWL_TERRAIN_PROVIDER,
      'cold_powder',
      'jan',
      'both',
      10,
    );
    expect(cmp.aspectRose).toBeUndefined();
    expect(cmp.verticalTelemetry).toBeUndefined();

    const t0 = performance.now();
    const first = computeResortComparisonScores('cold_powder', 'jan');
    const second = computeResortComparisonScores('cold_powder', 'jan');
    const elapsedMs = performance.now() - t0;
    expect(first).toEqual(second);
    expect(elapsedMs).toBeLessThan(process.env.CI ? 15_000 : 5_000);
  });
});

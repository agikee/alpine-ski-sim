import { runnerTimeout } from './runnerTimeout.ts';
import { describe, expect, it } from 'vitest';
import { getSlopeAngleDeg } from '../src/sim/BowlTerrain.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';

describe('1024x1024 Persistent Snow-Carving Stigmergy Engine', () => {
  it('locates real track relief and clears the marker when the track is groomed', () => {
    const field = new SnowField();
    expect(field.strongestMogul).toBeNull();
    for (let i = 0; i < 80; i++) field.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, 30);
    field.recomputeStats();
    const peak = field.strongestMogul!;
    expect(Math.abs(peak.x)).toBeLessThan(4);
    expect(Math.abs(peak.z - 30)).toBeLessThan(4);
    expect(Math.abs(peak.heightM)).toBeGreaterThan(0.12);
    field.applyGroomerSwath(0, 30, 0, 14);
    field.recomputeStats();
    expect(field.strongestMogul).toBeNull();
  });

  it('initializes clean corduroy inside groomed piste', () => {
    const field = new SnowField();
    const s = field.sampleSnow(0, 30);
    expect(s.corduroy).toBeGreaterThan(0.9);
    expect(s.ice).toBe(0);
    expect(s.mogulHeight).toBeCloseTo(0, 2);
    expect(s.surfaceLabel).toBe('Corduroy');
  });

  it('scrapes glare blue ice and displaces downhill mogul mounds under steep braking skids', () => {
    const field = new SnowField();
    const slope = getSlopeAngleDeg(0, 30);
    expect(slope).toBeGreaterThan(22);

    // Simulate repeated beginner snowplow skids braking across the exact same spot
    for (let i = 0; i < 45; i++) {
      field.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, slope);
    }

    const scraped = field.sampleSnow(0, 30);
    // Contact spot is heavily worn, icy, and hollowed slightly downward
    expect(scraped.corduroy).toBeLessThan(0.35);
    expect(scraped.ice).toBeGreaterThan(0.28);
    expect(scraped.mogulHeight).toBeLessThan(-0.02);

    // Plowed snow accumulated into a downhill mogul bump ~1.45m downhill & outboard
    const downhillMound = field.sampleSnow(-0.35, 31.45);
    expect(downhillMound.mogulHeight).toBeGreaterThan(0.05);
  });

  it('restores groomed corduroy and erases ice/moguls when Snowcat passes', () => {
    const field = new SnowField();
    field.resetCondition('afternoon_ice');
    const before = field.sampleSnow(0, 28);
    expect(before.ice).toBeGreaterThan(0.25);

    field.applyGroomerSwath(0, 28, 0, 14.0);
    const after = field.sampleSnow(0, 28);
    expect(after.corduroy).toBeGreaterThan(0.95);
    expect(after.ice).toBeCloseTo(0, 2);
    expect(after.mogulHeight).toBeCloseTo(0, 2);
  });

  it('heals exposed ice over cycles of snowfall', () => {
    const field = new SnowField();
    field.resetCondition('afternoon_ice');
    const iceBefore = field.sampleSnow(0, 25).ice;

    // 16 calls sweep all 256 rows (16 rows per call)
    for (let cycle = 0; cycle < 32; cycle++) {
      field.stepSnowfall(0.05, 1.2);
    }
    const iceAfter = field.sampleSnow(0, 25).ice;
    expect(iceAfter).toBeLessThan(iceBefore * 0.75);
  });

  it('differentiates ski diamond moguls vs snowboard crest planing and wide wave berms', () => {
    const skiField = new SnowField();
    const boardField = new SnowField();
    const slope = getSlopeAngleDeg(0, 30);

    for (let i = 0; i < 16; i++) {
      skiField.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, slope, false, 0, 0.3);
      boardField.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, slope, true, 0.9, 0.3);
    }

    // Skis focus displaced snow into a taller central mound peak than wide snowboard passes
    expect(skiField.sampleSnow(0, 32.35).mogulHeight).toBeGreaterThan(
      boardField.sampleSnow(0, 32.35).mogulHeight * 1.35,
    );

    // Pre-existing mogul crest is planed flatter faster by snowboard edges than equivalent ski passes
    const peakA = new SnowField();
    const peakB = new SnowField();
    for (let i = 0; i < 30; i++) {
      peakA.stampSkiContact(0, 20, 0, 5.2, 1.1, 0.04, slope, false);
      peakB.stampSkiContact(0, 20, 0, 5.2, 1.1, 0.04, slope, false);
    }
    const beforeCrest = peakA.sampleSnow(0, 22.35).mogulHeight;
    expect(beforeCrest).toBeGreaterThan(0.15);

    for (let i = 0; i < 10; i++) {
      peakA.stampSkiContact(0, 22.35, 0, 5.2, 1.1, 0.04, slope, false);
      peakB.stampSkiContact(0, 22.35, 0, 5.2, 1.1, 0.04, slope, true, 0.8);
    }
    expect(peakB.sampleSnow(0, 22.35).mogulHeight).toBeLessThan(peakA.sampleSnow(0, 22.35).mogulHeight);
  });

  it('couples snow plasticity/crust to mogul growth and computes uphill mogul gradients', () => {
    const moistField = new SnowField();
    const crustyField = new SnowField();
    const n128 = 128 * 128;
    const zeros = new Float32Array(n128);
    const cord = new Float32Array(n128).fill(0.95);
    const wetHi = new Float32Array(n128).fill(0.38);
    const crustHi = new Float32Array(n128).fill(0.65);

    moistField.applyWeatherSnapshot(cord, zeros, zeros, wetHi, zeros, zeros, 128);
    crustyField.applyWeatherSnapshot(cord, zeros, zeros, zeros, zeros, crustHi, 128);

    const slope = getSlopeAngleDeg(0, 30);
    for (let i = 0; i < 16; i++) {
      moistField.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, slope, false);
      crustyField.stampSkiContact(0, 30, 0, 5.2, 1.1, 0.04, slope, false);
    }

    // Moist spring snow builds taller cohesive bumps with less brittle ice exposure than cold sun crust
    expect(moistField.sampleSnow(0, 32.35).mogulHeight).toBeGreaterThan(
      crustyField.sampleSnow(0, 32.35).mogulHeight * 1.25,
    );
    expect(moistField.sampleSnow(0, 30).ice).toBeLessThan(crustyField.sampleSnow(0, 30).ice);

    // Analytical ∂mogul/∂z gradient points positively uphill toward bump crest and turns negative behind it
    expect(moistField.sampleSnow(0, 31.6).mogulGradZ).toBeGreaterThan(0.02);
    expect(moistField.sampleSnow(0, 33.4).mogulGradZ).toBeLessThan(-0.02);
  });

  it('grows sunny-day moguls without auto-healing collapse, respects pitch gating, and preserves live wear during Play advance', () => {
    const sim = new SkierSimulation();
    const heavenly = getResortProfile('heavenly-tahoe');
    const sector = getResortSectorTerrain('heavenly-tahoe');
    sim.setResortWithSector(heavenly, sector);
    sim.setScenario('bluebird_corn');
    sim.setWeatherOverrides({ basePeakTempC: 8.5, cloudCover: 0.05, snowfallCmHr: 0 });
    sim.setTimeOfDay(14.5);
    sim.snowField.recomputeStats();

    const ridgeBowlIdx = sector.compiledTrails.findIndex((t) => t.spec.name === 'Ridge Bowl');
    const maggiesIdx = sector.compiledTrails.findIndex((t) => t.spec.name === "Maggie's");
    expect(ridgeBowlIdx).toBeGreaterThanOrEqual(0);
    expect(maggiesIdx).toBeGreaterThanOrEqual(0);

    const sumPosMogul = (): number => {
      let sum = 0;
      const mog = sim.snowField.mogul;
      for (let i = 0; i < mog.length; i++) {
        if (mog[i] > 0.04) sum += mog[i];
      }
      return sum;
    };

    const posBefore = sumPosMogul();
    const ridgeBeforeCm = sim.getTrailTelemetry(ridgeBowlIdx).mogulCm;

    for (let s = 0; s < 1800; s++) {
      sim.step(1 / 30);
    }
    sim.snowField.recomputeStats();

    const posAfter = sumPosMogul();
    const ridgeAfterCm = sim.getTrailTelemetry(ridgeBowlIdx).mogulCm;
    const maggiesAfterCm = sim.getTrailTelemetry(maggiesIdx).mogulCm;

    // Sunny warm afternoon skiing must grow/hold bumps rather than thermally flattening them away
    expect(posAfter).toBeGreaterThan(posBefore);
    expect(ridgeAfterCm).toBeGreaterThanOrEqual(ridgeBeforeCm);
    // Gentle ~10 deg green run must not accumulate deep ~45-60 cm expert bumps
    expect(maggiesAfterCm).toBeLessThanOrEqual(22);
    expect(maggiesAfterCm).toBeLessThan(ridgeAfterCm);

    // Advancing daylight forward with preserveLiveWear=true keeps live carved mogul relief
    const livePeakBefore = sim.getTelemetry().peakMogulReliefCm;
    sim.setTimeOfDay(15.25, false, true);
    sim.snowField.recomputeStats();
    expect(sim.getTelemetry().peakMogulReliefCm).toBeGreaterThanOrEqual(livePeakBefore);
  }, runnerTimeout(15_000, 60_000));
});

import { setImmediate } from 'node:timers/promises';
import { runnerTimeout } from './runnerTimeout.ts';
import { checkLocalSolveTarget } from './solveLatency.ts';
import { describe, expect, it } from 'vitest';
import { MountainConditionsEngine } from '../src/sim/MountainConditionsEngine.ts';
import { ALL_RESORT_SECTORS, getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';

describe('Option A: Real DEM + OpenStreetMap Resort Trail Map Sectors', () => {
  it('decodes finite DEM terrain, lifts, and mapped trails for every resort', () => {
    const expectedLifts: Record<string, string> = {
      'heavenly-tahoe': 'Canyon Express',
      'palisades-tahoe': 'KT-22 Express',
      'kirkwood-tahoe': 'Cornice Express',
      'northstar-tahoe': 'Comstock Express',
      'mammoth-ca': 'Stump Alley Express',
      'june-ca': 'J7 Rainbow Chair',
      'whistler-bc': 'Harmony 6 Express Chairlift',
      'cypress-bc': 'Lions Express Quad',
      'niseko-jp': 'Ace Gondola',
      'rusutsu-jp': 'Isola Gondola',
      'furano-jp': 'Downhill Romance No. 2',
      'zao-onsen-jp': 'Sunrise Pair',
      'epic-breckenridge-co': 'FIVE SuperChair',
      'ikon-wp': 'Sunnyside Express',
      'epic-keystone-co': 'Ranger',
      'ikon-bri': 'Snake Creek Express',
      'ikon-sol': 'Apex Express',
      'epic-vail-co': "Earl's Express Lift",
      'ikon-aba': 'Zuma Lift',
      'epic-beaver-creek-co': 'Red Buffalo Express Lift',
      'ikon-cop': 'Excelerator',
      'ikon-sb': 'Pony Express',
      'epic-stevens-pass-wa': "Kehr's Chair",
      'ikon-crm': 'Green Valley',
      'epic-afton-alps-mn': '9',
      'epic-mount-snow-vt': 'Outpost #10',
      'epic-okemo-vt': 'South Ridge Quad B',
      'epic-park-city-ut': 'Eagle Lift',
      'ikon-bbm-bm': 'Access Xpress',
      'ikon-bbm-ss': 'Chair 9',
      'ikon-bhr': 'Interconnect',
      'ikon-big': 'Powder Seeker 6',
      'ikon-blm': 'Orchard Express',
      'ikon-bmr': 'Meadows',
      'ikon-loo': 'Lincoln Express Quad',
      'ikon-slf': 'Double Runner East',
      'ikon-sno': 'Cascade',
      'ikon-snq': 'Pacific Crest',
      'ikon-snq-alp': 'Armstrong Express',
      'ikon-srv': 'Little White Cap Quad',
      'ikon-str': 'Sunrise Express',
      'ikon-sug': 'Sunshine Quad',
      'epic-fernie-alpine-resort-bc': 'White Pass Quad',
      'epic-kicking-horse-bc': 'Stairway to Heaven',
      'ikon-trb': 'Lowell Thomas Express',
      'epic-wildcat-nh': 'Bobcat Triple',
      'epic-nakiska-ab': 'Gold Chair',
      'epic-stowe-vt': 'Sensation Quad',
      'epic-crested-butte-co': 'Red Lady Express Lift',
      'ikon-szm': 'Lakeview Triple',
      'ikon-svmr': 'Chair 1',
      'ikon-asn-ajax': "Ruthie's",
      'ikon-asn-hil': "Cloud Nine",
      'ikon-asn-btm': "West Buttermilk Express",
      'ikon-asn-sm': "Coney Express",
    };

    const bearings = new Set<number>();
    for (const r of RESORT_LIST) {
      const sector = getResortSectorTerrain(r.id);
      const fromNetwork = !!sector.spec.networkElevation;
      expect(ALL_RESORT_SECTORS[r.id]).toBe(sector);
      expect(sector.spec.gridW).toBe(fromNetwork ? 81 : 129);
      expect(sector.spec.gridH).toBe(fromNetwork ? 101 : 161);
      expect(sector.spec.lift.name).toBe(expectedLifts[r.id]);
      expect(sector.localSummitY).toBeGreaterThan(sector.localBaseY + 35);
      expect(sector.compiledTrails.length).toBeGreaterThanOrEqual(fromNetwork ? 4 : 8);
      expect(sector.trailSummaries.length).toBe(sector.compiledTrails.length);
      expect(sector.trailCallouts.length).toBeGreaterThanOrEqual(fromNetwork ? 2 : 4);

      for (const s of sector.trailSummaries) {
        expect(s.lengthM).toBeGreaterThan(0);
        expect(Number.isFinite(s.avgSlopeDeg)).toBe(true);
        expect(Number.isFinite(s.maxSlopeDeg)).toBe(true);
        expect(s.maxSlopeDeg).toBeGreaterThanOrEqual(s.avgSlopeDeg);
        expect(sector.findNearestTrail(s.midWorldX, s.midWorldZ)).toBeGreaterThanOrEqual(0);
      }
      expect(sector.findNearestTrail(-999, -999)).toBe(-1);

      bearings.add(sector.spec.bearingDeg);

      // Elevation, normals & slope angles are finite everywhere inside bounds
      for (const tc of sector.trailCallouts) {
        const y = sector.getElevation(tc.worldX, tc.worldZ);
        const n = sector.getNormal(tc.worldX, tc.worldZ);
        expect(Number.isFinite(y)).toBe(true);
        expect(Number.isFinite(tc.slopeDeg)).toBe(true);
        expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 3);
      }

      // Lift haul cord clears underlying DEM terrain everywhere along chord
      for (let t = 0; t <= 1.001; t += 0.05) {
        const ct = Math.min(1, t);
        const lx = sector.spec.lift.baseX + (sector.spec.lift.summitX - sector.spec.lift.baseX) * ct;
        const lz = sector.spec.lift.baseZ + (sector.spec.lift.summitZ - sector.spec.lift.baseZ) * ct;
        const groundY = sector.getElevation(lx, lz);
        const cordY = sector.getLiftCordHeightAtT(ct);
        expect(cordY).toBeGreaterThan(groundY + 2.5);
      }
    }

    expect(bearings.size).toBe(RESORT_LIST.length);
  });

  it('simulates multi-trail skier routing, snowcat behavior, and cached conditions across all real sectors', async () => {
    const sim = new SkierSimulation();
    for (const resort of RESORT_LIST) {
      // Allow the worker to acknowledge runner messages between resort replays.
      await setImmediate();
      const sector = getResortSectorTerrain(resort.id);
      const snap = sim.setResortWithSector(resort, sector);
      expect(snap.resort.downhillCompassBearingDeg).toBe(Math.round(sector.spec.bearingDeg));

      // Verify multiple real trails have active assigned riders
      const usedTrails = new Set(
        sim.agents
          .map((a) => a.assignedTrailIdx)
          .filter((idx): idx is number => idx !== undefined),
      );
      expect(usedTrails.size).toBeGreaterThanOrEqual(4);

      sim.dispatchSnowcat();
      expect(sim.snowcat.active).toBe(false);
      for (let s = 0; s < 180; s++) {
        sim.step(1 / 30);
      }

      for (const a of sim.agents) {
        expect(Number.isFinite(a.x)).toBe(true);
        expect(Number.isFinite(a.y)).toBe(true);
        expect(Number.isFinite(a.z)).toBe(true);
        expect(Number.isFinite(a.speed)).toBe(true);
      }
      expect(Number.isFinite(sim.snowcat.y)).toBe(true);
      const tele = sim.getTrailTelemetry(0);
      expect(tele.riderCount).toBeGreaterThanOrEqual(0);
      expect(typeof tele.surfaceLabel).toBe('string');

      // Sample distinct hour changes on the warm engine. The median limits the
      // effect of short scheduling or garbage-collection pauses on shared runners.
      const eng = new MountainConditionsEngine(resort, sector);
      eng.solveAtHour(12.0);
      const warm = eng.solveAtHour(12.5);
      expect(warm.hourly).toHaveLength(9);
      const samples = [13, 13.5, 14, 14.5, 15].map((hour) => {
        const startedAt = performance.now();
        const conditions = eng.solveAtHour(hour);
        const elapsedMs = performance.now() - startedAt;
        expect(conditions.selectedHour).toBe(hour);
        expect(Number.isFinite(conditions.verdict.overallScore)).toBe(true);
        // Changing the selected hour should keep the precomputed daily forecast.
        expect(conditions.hourly).toHaveLength(warm.hourly.length);
        expect(conditions.hourly.every((point, index) => point === warm.hourly[index])).toBe(true);
        return elapsedMs;
      });
      samples.sort((a, b) => a - b);
      checkLocalSolveTarget(resort.id, samples[2]);
    }
  }, runnerTimeout(1_000 * RESORT_LIST.length, 4_000 * RESORT_LIST.length));

  it('grooms all slopes instantaneously without live snowcat and keeps them smooth until Natural Wear is restored', () => {
    const sim = new SkierSimulation();
    const heavenly = RESORT_LIST[0];
    const sector = getResortSectorTerrain(heavenly.id);
    sim.setResortWithSector(heavenly, sector);
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(15.5);
    sim.snowField.recomputeStats();
    expect(sim.snowField.peakMogulReliefM).toBeGreaterThan(0.15);

    sim.setSlopesGroomed(true);
    expect(sim.snowcat.active).toBe(false);
    expect(sim.snowField.peakMogulReliefM).toBe(0);
    expect(sim.snowField.strongestMogul).toBeNull();
    expect(sim.snowField.scrapedIcePct).toBe(0);

    sim.setTimeOfDay(16.0);
    for (let s = 0; s < 90; s++) {
      sim.step(1 / 30);
    }
    sim.snowField.recomputeStats();
    expect(sim.snowcat.active).toBe(false);
    expect(sim.snowField.peakMogulReliefM).toBe(0);
    expect(sim.snowField.scrapedIcePct).toBe(0);

    sim.setSlopesGroomed(false);
    sim.setTimeOfDay(15.5);
    sim.snowField.recomputeStats();
    expect(sim.snowField.peakMogulReliefM).toBeGreaterThan(0.15);
  });

  it('calibrates longitudinal trail slope angles and steep bowl difficulty tags without cross-slope inflation', () => {
    for (const r of RESORT_LIST) {
      const sector = getResortSectorTerrain(r.id);
      for (const s of sector.trailSummaries) {
        expect(s.avgSlopeDeg).toBeGreaterThanOrEqual(5);
        expect(s.maxSlopeDeg).toBeLessThanOrEqual(45);
      }
    }

    const heavenly = getResortSectorTerrain('heavenly-tahoe');
    const bowlChute = heavenly.trailSummaries.find((s) => s.name === 'Bowl Chute 1')!;
    const ridgeBowl = heavenly.trailSummaries.find((s) => s.name === 'Ridge Bowl')!;
    const maggies = heavenly.trailSummaries.find((s) => s.name === "Maggie's")!;
    expect(bowlChute.difficulty).toBe('advanced');
    expect(ridgeBowl.difficulty).toBe('advanced');
    expect(maggies.difficulty).toBe('easy');
    expect(maggies.avgSlopeDeg).toBeLessThanOrEqual(16);

    const mammoth = getResortSectorTerrain('mammoth-ca');
    const powderBowl = mammoth.trailSummaries.find((s) => s.name === 'Powder Bowl')!;
    const easyRider = mammoth.trailSummaries.find((s) => s.name === 'Easy Rider')!;
    expect(powderBowl.difficulty).toBe('advanced');
    expect(easyRider.difficulty).toBe('easy');
    expect(easyRider.avgSlopeDeg).toBeLessThanOrEqual(16);

    const whistler = getResortSectorTerrain('whistler-bc');
    const glacierBowl = whistler.trailSummaries.find((s) => s.name === 'Glacier Bowl')!;
    const harmonyBowl = whistler.trailSummaries.find((s) => s.name === 'Harmony Bowl')!;
    const littleWhistler = whistler.trailSummaries.find((s) => s.name === 'Little Whistler Bowl')!;
    const pikas = whistler.trailSummaries.find((s) => s.name === "Pika's Traverse")!;
    expect(glacierBowl.difficulty).toBe('expert');
    expect(harmonyBowl.difficulty).toBe('advanced');
    expect(littleWhistler.difficulty).toBe('advanced');
    expect(pikas.difficulty).toBe('easy');
    expect(pikas.avgSlopeDeg).toBeLessThanOrEqual(16);

    const niseko = getResortSectorTerrain('niseko-jp');
    const holiday = niseko.trailSummaries.find((s) => s.name === 'Holiday')!;
    expect(holiday.difficulty).toBe('easy');
    expect(holiday.avgSlopeDeg).toBeLessThanOrEqual(16);
  });

  it('starts every trail groomed at 08:00 morning opening, wears naturally by afternoon, and supports groomAllNow() & overrides', () => {
    const sim = new SkierSimulation();
    const heavenly = RESORT_LIST[0];
    const sector = getResortSectorTerrain(heavenly.id);
    sim.setResortWithSector(heavenly, sector);
    sim.setScenario('bluebird_corn');

    const easyIdx = sector.trailSummaries.findIndex((s) => s.difficulty === 'easy');
    const interIdx = sector.trailSummaries.findIndex((s) => s.name === 'Ridge Run');
    const advIndices = sector.trailSummaries
      .map((s, idx) => (s.difficulty === 'advanced' ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(easyIdx).toBeGreaterThanOrEqual(0);
    expect(interIdx).toBeGreaterThanOrEqual(0);
    expect(advIndices.length).toBeGreaterThanOrEqual(2);

    // Every morning (08:00 first chair) starts cleanly groomed corduroy across easy, intermediate, and black runs
    sim.setTimeOfDay(8.0);
    expect(sim.groomingMode).toBe('realistic');
    for (let t = 0; t < sector.compiledTrails.length; t++) {
      const morning = sim.getTrailTelemetry(t);
      expect(morning.isGroomed).toBe(true);
      expect(morning.mogulCm).toBe(0);
    }

    // By afternoon (15:30), natural wear builds bigger moguls on steep runs than on gentle easy pistes
    sim.setTimeOfDay(15.5);
    let steepAdvIdx = advIndices[0];
    let maxAdvMogul = -1;
    for (const idx of advIndices) {
      const m = sim.getTrailTelemetry(idx).mogulCm;
      if (m > maxAdvMogul) {
        maxAdvMogul = m;
        steepAdvIdx = idx;
      }
    }

    const easyDef = sim.getTrailTelemetry(easyIdx);
    const advDef = sim.getTrailTelemetry(steepAdvIdx);
    expect(easyDef.mogulCm).toBeLessThanOrEqual(22);
    expect(advDef.mogulCm).toBeGreaterThan(easyDef.mogulCm);
    expect(advDef.mogulCm).toBeGreaterThanOrEqual(14);

    // Mid-day Re-Groom (groomAllNow) resets slopes back to crisp 0 cm corduroy at 15:30
    sim.groomAllNow();
    sim.snowField.recomputeStats();
    expect(sim.snowField.peakMogulReliefM).toBe(0);
    expect(sim.getTrailTelemetry(steepAdvIdx).mogulCm).toBe(0);

    // Per-run toggle & programmatic All Groomed / Ungroomed API remain intact
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(15.5);
    sim.toggleTrailGroomed(steepAdvIdx);
    expect(sim.getTrailTelemetry(steepAdvIdx).mogulCm).toBe(0);

    sim.toggleTrailGroomed(interIdx);
    sim.toggleTrailGroomed(interIdx);
    expect(sim.getTrailTelemetry(interIdx).isGroomed).toBe(false);
    expect(sim.getTrailTelemetry(interIdx).mogulCm).toBeGreaterThan(0);

    sim.setGroomingMode('all_groomed');
    sim.snowField.recomputeStats();
    expect(sim.snowField.peakMogulReliefM).toBe(0);
    expect(sim.getTrailTelemetry(steepAdvIdx).isGroomed).toBe(true);

    sim.toggleTrailGroomed(0);
    expect(sim.getTrailTelemetry(0).isGroomed).toBe(false);

    sim.setGroomingMode('all_ungroomed');
    for (let t = 0; t < sector.compiledTrails.length; t++) {
      expect(sim.getTrailTelemetry(t).isGroomed).toBe(false);
    }
  });

  it('auto-detects mid-mountain OSM junctions, scores trails per archetype with reason tags, and keeps snakes coherent', () => {
    const sim = new SkierSimulation();
    for (const resort of RESORT_LIST) {
      const sector = getResortSectorTerrain(resort.id);
      if (!sector.spec.networkElevation) expect(sector.junctions.length).toBeGreaterThanOrEqual(3);
      for (const j of sector.junctions) {
        expect(j.branches.length).toBeGreaterThanOrEqual(2);
        expect(j.exits.length).toBeGreaterThan(0);
        for (const exit of j.exits) {
          expect(exit.fromTrailIdx).not.toBe(exit.trailIdx);
          const destination = sector.samplePointAtProgress(exit.trailIdx, exit.progress01);
          expect(Math.hypot(j.worldX - destination.x, j.worldZ - destination.z) / sector.spec.worldUnitsPerMeter).toBeLessThan(0.6);
        }
        expect(sector.findJunctionAt(j.worldX, j.worldZ)).not.toBeNull();
      }
    }

    const whistlerProfile = RESORT_LIST.find((r) => r.id === 'whistler-bc')!;
    const whistlerSector = getResortSectorTerrain(whistlerProfile.id);
    sim.setResortWithSector(whistlerProfile, whistlerSector);
    sim.setScenario('cold_powder');
    sim.setTimeOfDay(10.5);

    const easyIdx = whistlerSector.trailSummaries.findIndex((s) => s.difficulty === 'easy');
    const advIdx = whistlerSector.trailSummaries.findIndex((s) => s.difficulty === 'advanced' || s.difficulty === 'expert');
    expect(sim.scoreTrailForArchetype('tucker', advIdx)).toBeGreaterThan(
      sim.scoreTrailForArchetype('beginner', advIdx),
    );
    expect(sim.scoreTrailForArchetype('beginner', easyIdx)).toBeGreaterThan(
      sim.scoreTrailForArchetype('beginner', advIdx),
    );

    for (let t = 0; t < whistlerSector.compiledTrails.length; t++) {
      expect(sim.getTrailTelemetry(t).reasonTag.length).toBeGreaterThan(0);
    }

    for (const a of sim.agents) {
      if (a.archetype === 'snake_kid' && a.leaderId >= 0) {
        const leader = sim.agents[a.leaderId];
        expect(a.assignedTrailIdx).toBe(leader.assignedTrailIdx);
      }
    }
  });

  it('scales world-unit translation speed proportionally on wide sectors like Whistler', () => {
    const whistlerProfile = RESORT_LIST.find((r) => r.id === 'whistler-bc')!;
    const whistlerSector = getResortSectorTerrain(whistlerProfile.id);
    expect(whistlerSector.spec.worldUnitsPerMeter).toBeLessThan(0.35);

    const sim = new SkierSimulation();
    sim.setResortWithSector(whistlerProfile, whistlerSector);
    for (let s = 0; s < 90; s++) {
      sim.step(1 / 30);
    }

    const activeAgents = sim.agents.filter((a) => a.state === 'skiing');
    expect(activeAgents.length).toBeGreaterThan(10);
    for (const a of activeAgents) {
      expect(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)).toBe(true);
      expect(a.speed).toBeGreaterThan(1.0);
      expect(a.speed).toBeLessThan(26.0);
    }
  });

  it('provides clean Niseko United 10-run map with secondary lifts, landmarks, and zero uphill core reversals', () => {
    const nisekoProfile = RESORT_LIST.find((r) => r.id === 'niseko-jp')!;
    expect(nisekoProfile.vistaType).toBe('mt_yotei');

    const niseko = getResortSectorTerrain('niseko-jp');
    expect(niseko.compiledTrails.length).toBe(10);
    const diffs = new Set(niseko.compiledTrails.map((t) => t.spec.difficulty));
    expect(diffs).toEqual(new Set(['easy', 'intermediate', 'advanced', 'expert']));
    expect((niseko.spec.secondaryLifts ?? []).length).toBeGreaterThanOrEqual(3);
    expect((niseko.spec.landmarks ?? []).length).toBeGreaterThanOrEqual(2);

    const palisades = getResortSectorTerrain('palisades-tahoe');
    expect(palisades.compiledTrails.length).toBe(10);
    const pDiffs = new Set(palisades.compiledTrails.map((t) => t.spec.difficulty));
    expect(pDiffs).toEqual(new Set(['easy', 'intermediate', 'advanced', 'expert']));
    const pNames = palisades.compiledTrails.map((t) => t.spec.name);
    expect(pNames).toContain("Moseley's");
    expect(pNames).toContain('Easy Street');
    expect((palisades.spec.secondaryLifts ?? []).length).toBeGreaterThanOrEqual(2);
    expect((palisades.spec.landmarks ?? []).length).toBeGreaterThanOrEqual(2);

    for (const r of RESORT_LIST) {
      const sector = getResortSectorTerrain(r.id);
      for (let i = 0; i < sector.compiledTrails.length; i++) {
        const ct = sector.compiledTrails[i];
        expect(ct.coreStartP).toBeLessThan(ct.coreEndP);
        const corePts = sector.getCorePoints(i);
        expect(corePts.length).toBeGreaterThanOrEqual(2);
        // Legacy sectors are baked in the positive downhill axis. Atlas lines
        // follow their original geometry and can turn across or back up that axis.
        for (let k = 1; !sector.spec.networkElevation && k < corePts.length; k++) {
          const dz = corePts[k].z - corePts[k - 1].z;
          expect(dz).toBeGreaterThanOrEqual(-5);
        }
      }
    }
  });

  it('couples SimulationFactors cleanly to snow wear, rider aggression, lift haul speed, and 4x stability', () => {
    const nisekoProfile = RESORT_LIST.find((r) => r.id === 'niseko-jp')!;
    const niseko = getResortSectorTerrain(nisekoProfile.id);

    const runWithFactors = (wear: number, reckless: number): { trackedOut: number; avgSpeed: number } => {
      const sim = new SkierSimulation();
      sim.setResortWithSector(nisekoProfile, niseko);
      sim.setGroomingMode('all_ungroomed');
      sim.setSimulationFactors({
        snowWearRate: wear,
        recklessness: reckless,
        liftSpeed: 1.5,
        simSpeed: 2.0,
      });
      for (let s = 0; s < 45; s++) {
        sim.step(1 / 30);
      }
      sim.snowField.recomputeStats();
      const t = sim.getTelemetry();
      expect(sim.snowField.wearMultiplier).toBeCloseTo(wear, 5);
      expect(sim.lift.haulSpeedMultiplier).toBeCloseTo(1.5, 5);
      expect(t.trackedOutPct).toBeTypeOf('number');
      return { trackedOut: t.trackedOutPct ?? 0, avgSpeed: t.avgSpeedKmh };
    };

    const zeroWearSlow = runWithFactors(0, 0.5);
    const highWearFast = runWithFactors(2.5, 1.5);
    expect(zeroWearSlow.trackedOut).toBeLessThanOrEqual(highWearFast.trackedOut);
    expect(highWearFast.avgSpeed).toBeGreaterThan(zeroWearSlow.avgSpeed);

    const speedSim = new SkierSimulation();
    speedSim.setSimulationFactors({ simSpeed: 4.0 });
    for (let s = 0; s < 30; s++) {
      speedSim.step(1 / 30);
    }
    for (const a of speedSim.agents) {
      expect(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)).toBe(true);
    }
    const reset = speedSim.resetSimulationFactors();
    expect(reset.simSpeed).toBe(1.0);
    expect(reset.powderAffinity).toBe(0.55);
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import { buildProceduralDioramaKit } from '../src/render/ProceduralDioramaAssets.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { getSkierCategory, SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { RESORT_LIST } from '../src/sim/resorts/resortRegistry.ts';
import type { SkierTypeCategory } from '../src/sim/types.ts';

describe('8 Skier & Rider Types and Morning All-Groomed Policy', () => {
  const heavenly = RESORT_LIST[0];
  const sector = getResortSectorTerrain(heavenly.id);
  const sim = new SkierSimulation();

  beforeAll(() => {
    sim.setResortWithSector(heavenly, sector);
    sim.setScenario('bluebird_corn');
  });

  it('spawns all 8 skier/rider categories across skill presets with distinct Patrol uniform & 3D cross mesh', () => {
    const categories: SkierTypeCategory[] = [
      'beginner',
      'carver',
      'mogulist',
      'freestyler',
      'tucker',
      'school',
      'group',
      'patrol',
    ];

    sim.setSkillMix('balanced');
    const bal = sim.getArchetypeCounts();
    for (const c of categories) {
      expect(bal[c]).toBeGreaterThan(0);
    }

    sim.setSkillMix('beginner_holiday');
    const fam = sim.getArchetypeCounts();
    for (const c of categories) {
      expect(fam[c]).toBeGreaterThan(0);
    }

    sim.setSkillMix('expert_day');
    const exp = sim.getArchetypeCounts();
    for (const c of categories) {
      expect(exp[c]).toBeGreaterThan(0);
    }

    const expAdvCount = exp.mogulist + exp.freestyler + exp.tucker;
    const famAdvCount = fam.mogulist + fam.freestyler + fam.tucker;
    expect(expAdvCount).toBeGreaterThan(famAdvCount);
    expect(fam.beginner).toBeGreaterThan(exp.beginner);

    // Ski Patrol wears dedicated crimson parka (0xdc2626) + 3D white medical cross kit geometry
    const patrolAgents = sim.agents.filter((a) => a.archetype === 'patrol');
    expect(patrolAgents.length).toBeGreaterThanOrEqual(2);
    for (const p of patrolAgents) {
      expect(p.jacketColor).toBe(0xdc2626);
      expect(p.equipment).toBe('ski');
    }
    const nonPatrolRed = sim.agents.filter((a) => a.archetype !== 'patrol' && a.jacketColor === 0xdc2626);
    expect(nonPatrolRed.length).toBe(0);

    const kit = buildProceduralDioramaKit();
    expect(kit.patrolCross.length).toBeGreaterThan(0);
    expect(kit.patrolCross[0].geometry.attributes.position.count).toBeGreaterThanOrEqual(48);

    // Category spotter helper cycles distinct active agents
    sim.setSkillMix('balanced');
    const p1 = sim.findNextSkierByCategory('patrol', -1);
    expect(p1).not.toBeNull();
    expect(getSkierCategory(p1!.archetype)).toBe('patrol');
    const p2 = sim.findNextSkierByCategory('patrol', p1!.id);
    expect(p2).not.toBeNull();
    expect(p2!.id).not.toBe(p1!.id);

    const mog = sim.findNextSkierByCategory('mogulist', -1);
    const free = sim.findNextSkierByCategory('freestyler', -1);
    expect(mog).not.toBeNull();
    expect(free).not.toBeNull();
    expect(mog!.turnFreq).toBeGreaterThan(0.75);
  });

  it('starts every run groomed at 08:00, builds natural afternoon bumps, and resumes wear cleanly after groomAllNow()', () => {
    sim.setTimeOfDay(8.0);
    for (let t = 0; t < sector.compiledTrails.length; t++) {
      const m = sim.getTrailTelemetry(t);
      expect(m.isGroomed).toBe(true);
      expect(m.mogulCm).toBe(0);
    }

    sim.setTimeOfDay(15.5);
    const advIndices = sector.trailSummaries
      .map((s, idx) => (s.difficulty === 'advanced' ? idx : -1))
      .filter((idx) => idx >= 0);
    let steepAdvIdx = advIndices[0];
    let maxAdvMogul = -1;
    for (const idx of advIndices) {
      const mog = sim.getTrailTelemetry(idx).mogulCm;
      if (mog > maxAdvMogul) {
        maxAdvMogul = mog;
        steepAdvIdx = idx;
      }
    }
    expect(maxAdvMogul).toBeGreaterThanOrEqual(14);

    // Mogulist scores steep bumpy terrain much higher than Beginner does
    sim.refreshTrailConditionScores();
    const mogScore = sim.scoreTrailForArchetype('mogulist', steepAdvIdx);
    const begScore = sim.scoreTrailForArchetype('beginner', steepAdvIdx);
    expect(mogScore).toBeGreaterThan(begScore + 3.0);

    // Re-Groom at 15:30 drops relief to 0 cm corduroy
    sim.groomAllNow();
    sim.snowField.recomputeStats();
    expect(sim.snowField.peakMogulReliefM).toBe(0);
    expect(sim.getTrailTelemetry(steepAdvIdx).mogulCm).toBe(0);

    // Natural wear resumes if scrubbing forward after mid-day re-groom
    sim.setTimeOfDay(16.0);
    expect(sim.getTrailTelemetry(steepAdvIdx).mogulCm).toBeGreaterThan(0);

    // Freestylers launch cleanly off steep rollers/mogul lips on natural afternoon terrain
    sim.setScenario('bluebird_corn');
    sim.setTimeOfDay(15.5);
    let freeAirObserved = false;
    const freestylers = sim.agents.filter((a) => a.archetype === 'freestyler' && a.state === 'skiing');
    for (let k = 0; k < Math.min(4, freestylers.length); k++) {
      const f = freestylers[k];
      const pt = sector.samplePointAtProgress(steepAdvIdx, 0.34 + k * 0.10);
      f.assignedTrailIdx = steepAdvIdx;
      f.x = pt.x;
      f.z = pt.z;
      f.y = sim.getElevationAt(pt.x, pt.z);
      f.yaw = Math.atan2(pt.tangentX, pt.tangentZ);
      f.speed = 17.0;
      f.vx = Math.sin(f.yaw) * 17.0;
      f.vz = Math.cos(f.yaw) * 17.0;
    }
    for (let s = 0; s < 90; s++) {
      sim.step(1 / 30);
      if (sim.agents.some((a) => a.archetype === 'freestyler' && (a.airborne || (a.airTimeSec ?? 0) > 0))) {
        freeAirObserved = true;
        break;
      }
    }
    expect(freestylers.length).toBeGreaterThan(0);
    expect(freeAirObserved).toBe(true);
  });
});

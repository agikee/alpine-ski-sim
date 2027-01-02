import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { AlpineAtmosphere } from '../src/render/AlpineAtmosphere.ts';
import { AlpineCameraRig } from '../src/render/AlpineCameraRig.ts';
import { BowlTerrainMesh } from '../src/render/BowlTerrainMesh.ts';
import {
  MountainConditionsEngine,
  computeExperienceReport,
  computeRegionalRecommendation,
} from '../src/sim/MountainConditionsEngine.ts';
import {
  BenchmarkRequestCoordinator,
  evaluateRegionalPhysicsRecommendation,
} from '../src/sim/ResortPhysicsBenchmark.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { FIXED_PHYSICS_DT, SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';
import { TreeSpatialHash } from '../src/sim/AlpineForestLayout.ts';
import {
  LIVE_CACHE_TTL_MS,
  LIVE_STORAGE_KEY,
  clearLiveWeatherCache,
  fetchLiveResortWeather,
  rehydrateLiveWeatherCacheFromStorage,
  setLiveFetchRetryBaseDelayMsForTest,
  type LiveHourlySlot,
  type LiveResortWeatherPayload,
} from '../src/sim/liveResortFeed.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { buildSimUrlSearch, parseSimUrlState } from '../src/sim/urlState.ts';

function makeMockLivePayload(resortId: string, fetchedAtMs = Date.now(), label = 'Open-Meteo Test'): LiveResortWeatherPayload {
  const slots: LiveHourlySlot[] = [];
  for (let h = 8; h <= 16; h++) {
    slots.push({
      hour: h,
      baseTempC: -3,
      summitTempC: -8,
      relativeHumidityPct: 55,
      wetBulbBaseC: -5,
      wetBulbSummitC: -10,
      snowfallCmHr: 0.4,
      rainMmHr: 0,
      baseSnowDepthCm: 135,
      summitSnowDepthCm: 195,
      freezingLevelM: 2100,
      cloudCover: 0.25,
      visibilityKm: 20,
      summitWindKmh: 24,
      windGustKmh: 34,
      windDirectionDeg: 240,
      shortwaveWm2: 460,
    });
  }
  return {
    resortId,
    fetchedAtMs,
    localTimeIso: '2026-02-14T10:00',
    localHour: 10,
    sourceLabel: label,
    snotel: null,
    settledBaseCm: 135,
    summitSnowDepthCm: 195,
    past24hSnowCm: 16,
    currentBaseTempC: -3,
    currentSummitTempC: -8,
    currentRhPct: 55,
    currentWindKmh: 24,
    currentWindGustKmh: 34,
    currentWindDirDeg: 240,
    currentVisibilityKm: 20,
    hourlySlots: slots,
  };
}

describe('Goal 10 Next-Generation Alpine Simulation Upgrades', () => {
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const prevFetch = globalThis.fetch;

  afterEach(() => {
    setLiveFetchRetryBaseDelayMsForTest(250);
    clearLiveWeatherCache(true);
    (globalThis as unknown as { localStorage?: Storage }).localStorage = prevStorage;
    globalThis.fetch = prevFetch;
  });

  it('1. Reweights scores, filters personaTelemetry & shifts regional #1 pick across RiderProfiles', () => {
    const palisades = getResortProfile('palisades-tahoe');
    const eng = new MountainConditionsEngine(palisades);
    eng.setScenario('cold_powder');
    const snap = eng.solveAtHour(13.0);

    const bumpyTelemetry = {
      activeSkiers: 220,
      totalSkiers: 280,
      avgSpeedKmh: 38,
      scrapedIcePct: 5,
      mogulIndex: 28,
      peakMogulReliefCm: 28,
      nearMissPerMin: 2,
      wipeoutCount: 1,
      liftOccupancyAvg: 4.5,
      liftOccupancyPct: 75,
      liftQueueGroups: 4,
      liftQueueSingles: 2,
      liftWaitAvgSec: 6,
      singlesEfficiencyDeltaPct: 28,
      snowcatActive: false,
      trackedOutPct: 42,
      personaTelemetry: {
        family_beginner: { count: 40, avgSpeedKmh: 24, avgSpeedRatio: 0.62, avgSlipIntensity: 0.36, avgCarveG: 0.24, avgFatigue: 0.55, avgFear: 0.72, brakingSharePct: 48 },
        frontside_carver: { count: 80, avgSpeedKmh: 38, avgSpeedRatio: 0.88, avgSlipIntensity: 0.14, avgCarveG: 0.92, avgFatigue: 0.22, avgFear: 0.14, brakingSharePct: 16 },
        powder_freeride: { count: 55, avgSpeedKmh: 42, avgSpeedRatio: 0.94, avgSlipIntensity: 0.12, avgCarveG: 0.78, avgFatigue: 0.18, avgFear: 0.12, brakingSharePct: 10 },
        mogul_expert: { count: 45, avgSpeedKmh: 40, avgSpeedRatio: 0.96, avgSlipIntensity: 0.16, avgCarveG: 0.88, avgFatigue: 0.24, avgFear: 0.10, brakingSharePct: 14 },
      },
    };

    const expFamily = computeExperienceReport(snap, bumpyTelemetry, 'metric', 'family_beginner');
    const expMogul = computeExperienceReport(snap, bumpyTelemetry, 'metric', 'mogul_expert');
    expect(expMogul.overallScore).toBeGreaterThan(expFamily.overallScore + 0.8);
    const smoothFamily = expFamily.factors.find((f) => f.id === 'smoothness')!.score;
    const smoothMogul = expMogul.factors.find((f) => f.id === 'smoothness')!.score;
    expect(smoothMogul).toBeGreaterThan(smoothFamily + 2.0);

    // On a windy day in Tahoe, carvers/families favor sheltered Northstar while mogul/powder riders favor Palisades/Kirkwood curves
    const famRec = computeRegionalRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'flat_light_wind',
      season: 'feb',
      riderProfile: 'family_beginner',
    });
    const powRec = computeRegionalRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'cold_powder',
      season: 'jan',
      riderProfile: 'powder_freeride',
    });
    expect(famRec.winner.resort.id).toBe('northstar-tahoe');
    expect(powRec.winner.resort.id).not.toBe('northstar-tahoe');
  });

  it('2. Simulates cumulative diurnal wear (08:00 -> 15:30), rain-to-freeze ice crust & snow burial', () => {
    const sim = new SkierSimulation();
    const sector = getResortSectorTerrain('heavenly-tahoe');
    const morningBench = sim.runPhysicsBenchmark({
      resort: getResortProfile('heavenly-tahoe'),
      sector,
      scenarioId: 'bluebird_corn',
      season: 'feb',
      selectedHour: 8.25,
      equipmentMode: 'both',
      skierCount: 220,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: { simSpeed: 1, snowWearRate: 1.4, recklessness: 1, powderAffinity: 0.55, liftSpeed: 1 },
    });
    const afternoonBench = sim.runPhysicsBenchmark({
      resort: getResortProfile('heavenly-tahoe'),
      sector,
      scenarioId: 'bluebird_corn',
      season: 'feb',
      selectedHour: 15.5,
      equipmentMode: 'both',
      skierCount: 220,
      skillMix: 'balanced',
      singlesLineOpen: true,
      factors: { simSpeed: 1, snowWearRate: 1.4, recklessness: 1, powderAffinity: 0.55, liftSpeed: 1 },
    });
    expect(afternoonBench.telemetry.trackedOutPct).toBeGreaterThan(morningBench.telemetry.trackedOutPct ?? 0);
    expect(afternoonBench.telemetry.peakMogulReliefCm).toBeGreaterThanOrEqual(morningBench.telemetry.peakMogulReliefCm);

    // Direct rain -> refreeze boiler-plate ice test, then heavy snowfall burial recovery
    const field = new SnowField();
    field.groomAllSlopes();
    field.evolveDiurnalStep(1.5, {
      baseTempC: 5.0,
      summitTempC: 1.5,
      snowfallCmHr: 0,
      rainMmHr: 3.5,
      cloudCover: 0.9,
      crowdFactor: 1.0,
      equipmentMode: 'both',
    });
    field.evolveDiurnalStep(2.0, {
      baseTempC: -7.5,
      summitTempC: -12.0,
      snowfallCmHr: 0,
      rainMmHr: 0,
      cloudCover: 0.1,
      crowdFactor: 1.0,
      equipmentMode: 'both',
    });
    field.recomputeStats();
    const iceAfterFreeze = field.scrapedIcePct;
    expect(iceAfterFreeze).toBeGreaterThan(25);

    field.evolveDiurnalStep(2.5, {
      baseTempC: -8.0,
      summitTempC: -13.0,
      snowfallCmHr: 6.5,
      rainMmHr: 0,
      cloudCover: 0.9,
      crowdFactor: 0.6,
      equipmentMode: 'both',
    });
    field.recomputeStats();
    expect(field.scrapedIcePct).toBeLessThan(iceAfterFreeze * 0.7);
  });

  it('3. Operates secondary pod lifts and enforces partial summit wind holds with crowd spillover', () => {
    const sector = getResortSectorTerrain('kirkwood-tahoe');
    expect(sector.podLifts.length).toBeGreaterThanOrEqual(2);
    expect(sector.podLifts.some((p) => p.tier === 'lower_sheltered')).toBe(true);

    const sim = new SkierSimulation();
    sim.setResortWithSector(getResortProfile('kirkwood-tahoe'), sector);
    expect(sim.getAllLifts().length).toBeGreaterThanOrEqual(2);

    sim.setWeatherOverrides({ summitWindKmh: 20, windGustKmh: 28 });
    for (let s = 0; s < 40; s++) sim.stepFixed(1 / 30);
    expect(sim.lift.onWindHold).toBe(false);
    const calmTel = sim.getTelemetry();
    expect(calmTel.windHoldActive).toBe(false);

    sim.setWeatherOverrides({ summitWindKmh: 82, windGustKmh: 108 });
    for (let s = 0; s < 90; s++) sim.stepFixed(1 / 30);
    const holdTel = sim.getTelemetry();
    expect(sim.lift.onWindHold).toBe(true);
    expect(holdTel.windHoldActive).toBe(true);
    expect(holdTel.openLiftsCount).toBeGreaterThanOrEqual(1);
    expect(holdTel.openLiftsCount!).toBeLessThan(holdTel.totalLiftsCount!);
    expect(holdTel.liftWaitAvgSec).toBeGreaterThanOrEqual(calmTel.liftWaitAvgSec);
  });

  it('4. Scours windward crests and cross-loads leeward bowls (+powder drift)', () => {
    const field = new SnowField();
    const sector = getResortSectorTerrain('palisades-tahoe');
    field.setTerrainProvider(sector);
    field.groomAllSlopes();
    field.applyWindTransport(260, 62, sector.spec.bearingDeg, -6);
    field.recomputeStats();
    expect(field.windScouredPct).toBeGreaterThan(0.5);
    expect(field.leeLoadedPowderPct).toBeGreaterThan(0.5);

    const snowSample = field.sampleSnowInto(0, -140, {
      corduroy: 0, mogulHeight: 0, ice: 0, carveGroove: 0, slush: 0, powder: 0, crust: 0, breakableCrust: 0,
      localDepthCm: 100, mogulGradX: 0, mogulGradZ: 0, friction: 0.04, hazardCost: 0, surfaceLabel: 'Packed Chalk',
    });
    expect(Number.isFinite(snowSample.localDepthCm)).toBe(true);
  });

  it('5. Persists Open-Meteo feeds to localStorage (20m TTL), supports SWR & HTTP 429 cached fallback', async () => {
    const backing = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => { backing.set(k, v); },
      removeItem: (k: string) => { backing.delete(k); },
      clear: () => { backing.clear(); },
      key: (idx: number) => Array.from(backing.keys())[idx] ?? null,
      get length() { return backing.size; },
    };

    expect(LIVE_CACHE_TTL_MS).toBe(20 * 60 * 1000);
    setLiveFetchRetryBaseDelayMsForTest(0);
    clearLiveWeatherCache(true);

    const fresh = makeMockLivePayload('heavenly-tahoe', Date.now(), 'Open-Meteo Fresh');
    backing.set(LIVE_STORAGE_KEY, JSON.stringify({ 'heavenly-tahoe': fresh }));
    expect(rehydrateLiveWeatherCacheFromStorage()).toBe(1);

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(null, { status: 429 });
    }) as typeof fetch;

    // 1) Within 20-min fresh TTL -> zero network requests
    const hit = await fetchLiveResortWeather(getResortProfile('heavenly-tahoe'), false);
    expect(hit.sourceLabel).toBe('Open-Meteo Fresh');
    expect(fetchCalls).toBe(0);

    // 2) Forced refresh encountering HTTP 429 retries with backoff and falls back cleanly to cached payload
    const fallback = await fetchLiveResortWeather(getResortProfile('heavenly-tahoe'), true);
    expect(fetchCalls).toBe(3); // initial + 2 retries
    expect(fallback.isStaleFallback).toBe(true);
    expect(fallback.sourceLabel).toContain('(Cached)');

    // 3) Stale entry (> 20 min) returns immediately (SWR) while kicking off background refresh
    clearLiveWeatherCache(false);
    const stale = makeMockLivePayload('heavenly-tahoe', Date.now() - 25 * 60 * 1000, 'Open-Meteo Old');
    backing.set(LIVE_STORAGE_KEY, JSON.stringify({ 'heavenly-tahoe': stale }));
    rehydrateLiveWeatherCacheFromStorage();
    fetchCalls = 0;
    const swrResult = await fetchLiveResortWeather(getResortProfile('heavenly-tahoe'), false);
    expect(swrResult.sourceLabel).toBe('Open-Meteo Old (Cached)');
    expect(swrResult.isStaleFallback).toBe(true);
    await Promise.resolve();
    expect(fetchCalls).toBeGreaterThanOrEqual(1);
  });

  it('6. Coalesces rapid benchmark requests & cancels stale in-flight callbacks', async () => {
    const resolvers: Array<(r: ReturnType<typeof computeRegionalRecommendation>) => void> = [];
    let runnerCalls = 0;
    const coordinator = new BenchmarkRequestCoordinator(() => {
      runnerCalls++;
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });

    const dummyCtx = {
      regionId: 'lake_tahoe' as const,
      scenarioId: 'bluebird_corn' as const,
      season: 'feb' as const,
      selectedHour: 10,
      equipmentMode: 'both' as const,
    };
    const fakeRec = computeRegionalRecommendation({ regionId: 'lake_tahoe', scenarioId: 'bluebird_corn', season: 'feb' });

    const delivered: number[] = [];
    coordinator.schedule('active', dummyCtx, () => delivered.push(1));
    coordinator.schedule('active', dummyCtx, () => delivered.push(2));
    coordinator.schedule('active', dummyCtx, () => delivered.push(3));

    expect(runnerCalls).toBe(1);
    expect(coordinator.getLatestReqId('active')).toBe(3);

    // Finish job 1 -> should be ignored because reqId 3 superseded it, and job 2 coalesced away!
    resolvers[0](fakeRec);
    await new Promise((r) => setTimeout(r, 15));
    expect(delivered).toEqual([]);
    expect(runnerCalls).toBe(2); // ran job 1 and job 3 only (job 2 skipped!)

    resolvers[1](fakeRec);
    await new Promise((r) => setTimeout(r, 15));
    expect(delivered).toEqual([3]);
  });

  it('7. Maintains deterministic 1/60s fixed-timestep parity across 60 Hz & 120 Hz + smooth pose interpolation', () => {
    const sim60 = new SkierSimulation();
    const sim120 = new SkierSimulation();
    sim60.resetPhysicsAccumulator();
    sim120.resetPhysicsAccumulator();

    for (let f = 0; f < 60; f++) sim60.stepFixed(FIXED_PHYSICS_DT);
    for (let f = 0; f < 120; f++) sim120.stepFixed(1 / 120);

    expect(sim60.simTime).toBeCloseTo(sim120.simTime, 5);
    for (let i = 0; i < 40; i++) {
      expect(sim60.agents[i].x).toBeCloseTo(sim120.agents[i].x, 4);
      expect(sim60.agents[i].z).toBeCloseTo(sim120.agents[i].z, 4);
      expect(sim60.agents[i].speed).toBeCloseTo(sim120.agents[i].speed, 4);
    }

    const res = sim60.stepFixed(1 / 90);
    expect(res.alpha).toBeGreaterThan(0);
    expect(res.alpha).toBeLessThan(1);
    const activeIdx = sim60.agents.findIndex((a) => a.state === 'skiing' && a.speed > 4);
    const p0 = sim60.getInterpolatedAgentPoseInto(activeIdx, 0, { x: 0, y: 0, z: 0, yaw: 0, carveLean: 0, headYaw: 0, boardSlideAngle: 0 });
    const pHalf = sim60.getInterpolatedAgentPoseInto(activeIdx, 0.5, { x: 0, y: 0, z: 0, yaw: 0, carveLean: 0, headYaw: 0, boardSlideAngle: 0 });
    const p1 = sim60.getInterpolatedAgentPoseInto(activeIdx, 1.0, { x: 0, y: 0, z: 0, yaw: 0, carveLean: 0, headYaw: 0, boardSlideAngle: 0 });
    expect(pHalf.x).toBeCloseTo((p0.x + p1.x) * 0.5, 4);
    expect(pHalf.z).toBeCloseTo((p0.z + p1.z) * 0.5, 4);
  });

  it('steers away from a trunk on either side of a moving rider at any compass heading', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      for (const side of [-1, 1]) {
        const tree = { x: 3 * fx + side * fz, z: 3 * fz - side * fx, y:0, scale:1, rot:0,
          leanX:0, leanZ:0, tint:0, trunkRadius:0.36 };
        const forest = new TreeSpatialHash([tree], { minX:-10, maxX:10, minZ:-10, maxZ:10 });
        const avoidance = forest.computeAvoidanceInto(0,0,6*fx,6*fz,0.85,0.45,
          { steerYawDelta:0, speedScale:1, nearestClearanceM:0 });
        expect(Math.sign(avoidance.steerYawDelta)).toBe(-side);
      }
    }
  });

  it('8. Adds micro-terrain relief (zero at terminals) and enforces zero tree-trunk penetrations', () => {
    const sector = getResortSectorTerrain('heavenly-tahoe');
    // Terminal lift plazas have 0 micro relief
    expect(Math.abs(sector.sampleMicroReliefAt(sector.spec.lift.baseX, sector.spec.lift.baseZ))).toBeLessThan(1e-4);
    expect(Math.abs(sector.sampleMicroReliefAt(sector.spec.lift.summitX, sector.spec.lift.summitZ))).toBeLessThan(1e-4);

    // Mid-slope trails contain smooth positive/negative micro-relief variations
    let maxAbsRelief = 0;
    for (let k = 15; k <= 85; k += 10) {
      const pt = sector.samplePointAtProgress(sector.primaryGroomTrailIdx, k / 100);
      maxAbsRelief = Math.max(maxAbsRelief, Math.abs(sector.sampleMicroReliefAt(pt.x, pt.z)));
    }
    expect(maxAbsRelief).toBeGreaterThan(0.08);

    // Tree spatial-hash glade navigation guarantees zero trunk penetrations across storm runs
    const sim = new SkierSimulation();
    sim.setResortWithSector(getResortProfile('heavenly-tahoe'), sector);
    sim.setScenario('flat_light_wind');
    for (let s = 0; s < 120; s++) {
      sim.stepFixed(FIXED_PHYSICS_DT);
    }
    let penetrations = 0;
    for (const a of sim.agents) {
      if (a.state === 'riding_lift' || a.state === 'queued') continue;
      penetrations += sim.forestHash.countPenetrations(a.x, a.z, 0.22);
    }
    expect(penetrations).toBe(0);
  });

  it('9. Injects cloud shadows / ice sheen / sparkle shaders, spindrift particles & ski_pov camera', () => {
    // 1) Shader readability hooks & uSimTime advancement
    const terrainMesh = new BowlTerrainMesh(new SnowField());
    const mat = terrainMesh.mesh.material as THREE.MeshStandardMaterial;
    const mockShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <beginnormal_vertex>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <aomap_fragment>\n#include <lights_fragment_end>\n#include <normal_fragment_maps>\n#include <emissivemap_fragment>',
    } as unknown as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);
    expect(mockShader.fragmentShader).toContain('uSimTime');
    expect(mockShader.fragmentShader).toContain('alpineCloudShadow');
    expect(mockShader.fragmentShader).toContain('reflectedLight.indirectSpecular = vec3(0.0);');
    expect(mockShader.fragmentShader).toContain('glare-free slope readability');
    terrainMesh.syncTextures(0.05);
    expect(mockShader.uniforms.uSimTime.value).toBeCloseTo(0.05, 5);

    // 2) AlpineAtmosphere ridge spindrift visibility gating by wind speed
    const scene = new THREE.Scene();
    const mockRenderer = {
      shadowMap: { enabled: true, type: 0, autoUpdate: false, needsUpdate: false },
      toneMappingExposure: 1,
    } as unknown as THREE.WebGLRenderer;
    const atmosphere = new AlpineAtmosphere(scene, mockRenderer);
    const eng = new MountainConditionsEngine(getResortProfile('heavenly-tahoe'));
    eng.setOverrides({ summitWindKmh: 14, windGustKmh: 20 });
    atmosphere.applyConditions(eng.solveAtHour(10), false);
    atmosphere.updateWeatherParticles(0.05, new THREE.Vector3(0, 80, 120));
    expect(atmosphere.spindriftPoints.visible).toBe(false);

    eng.setOverrides({ summitWindKmh: 58, windGustKmh: 76 });
    atmosphere.applyConditions(eng.solveAtHour(10), false);
    atmosphere.updateWeatherParticles(0.05, new THREE.Vector3(0, 80, 120));
    expect(atmosphere.spindriftPoints.visible).toBe(true);

    // 3) 1st-person ski_pov camera placement and camera.up cleanup
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const prevDocument = (globalThis as unknown as { document?: unknown }).document;
    const noop = () => {};
    const mockDoc = { addEventListener: noop, removeEventListener: noop, pointerLockElement: null };
    const mockEl = {
      style: { touchAction: '' }, clientWidth: 1280, clientHeight: 800,
      ownerDocument: mockDoc, addEventListener: noop, removeEventListener: noop,
      getRootNode: () => mockDoc, setPointerCapture: noop, releasePointerCapture: noop, focus: noop,
    };
    (globalThis as unknown as { window: unknown }).window = { addEventListener: noop, removeEventListener: noop };
    (globalThis as unknown as { document: unknown }).document = mockDoc;
    try {
      const sim = new SkierSimulation();
      const cam = new THREE.PerspectiveCamera(48, 1280 / 800, 0.8, 2200);
      const rig = new AlpineCameraRig(cam, mockEl as unknown as HTMLElement);
      rig.setMode('ski_pov', sim);
      rig.update(sim, 1 / 60, 1);
      const povId = rig.getActiveFollowAgentId(sim);
      expect(povId).toBeGreaterThanOrEqual(0);
      const ag = sim.agents[povId];
      expect(cam.position.y).toBeGreaterThan(ag.y + 0.8);
      expect(cam.position.y).toBeLessThan(ag.y + 2.5);
      rig.setMode('drone', sim);
      expect(cam.up.y).toBeCloseTo(1, 5);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
      (globalThis as unknown as { document?: unknown }).document = prevDocument;
    }
  });

  it('10. Serializes shareable URL state cleanly & populates comparison factors and 08:00-16:00 sparkline data', () => {
    const q = buildSimUrlSearch({
      resort: 'palisades-tahoe',
      profile: 'powder_freeride',
      hour: 13.25,
      day: 'tomorrow',
      wx: 'cold_powder',
      crowd: 460,
      mix: 'expert_day',
    }, '?debug=1');
    expect(q).toContain('debug=1');
    const parsed = parseSimUrlState(q);
    expect(parsed).toEqual({
      resort: 'palisades-tahoe',
      profile: 'powder_freeride',
      hour: 13.25,
      day: 'tomorrow',
      wx: 'cold_powder',
      crowd: 460,
      mix: 'expert_day',
    });

    // Rejects invalid parameters without throwing
    const bad = parseSimUrlState('?resort=nope&profile=alien&hour=99&wx=lava&crowd=9999&mix=zero');
    expect(bad.resort).toBeUndefined();
    expect(bad.profile).toBeUndefined();
    expect(bad.wx).toBeUndefined();
    expect(bad.mix).toBeUndefined();
    expect(bad.hour).toBe(16);
    expect(bad.crowd).toBe(500);

    // Regional benchmark includes 5-factor bars, 08:00-16:00 sparkline curves & bestWindow
    const rec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'feb',
      selectedHour: 11,
      equipmentMode: 'both',
      riderProfile: 'frontside_carver',
    });
    for (const r of rec.rankings) {
      expect(r.factors).toHaveLength(5);
      expect(r.hourlyScores).toHaveLength(9);
      expect(r.hourlyScores![0].hour).toBe(8);
      expect(r.hourlyScores![8].hour).toBe(16);
      expect(r.bestWindow).toBeTruthy();
      expect(typeof r.windHoldActive).toBe('boolean');
    }
  });
});

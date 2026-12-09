import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AlpineAudio } from '../src/audio/AlpineAudio.ts';
import { BowlTerrainMesh } from '../src/render/BowlTerrainMesh.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import { SnowField } from '../src/sim/SnowField.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';

describe('Multi-Scale Tactile Slope Texture & Context-Aware Carving Audio', () => {
  const sharedSector = getResortSectorTerrain('heavenly-tahoe');
  const sharedSim = new SkierSimulation();
  sharedSim.setResortWithSector(getResortProfile('heavenly-tahoe'), sharedSector);

  it('injects multi-scale groomer passes, braided carves, asymmetric sastrugi & aniso sheen in BowlTerrainMesh', () => {
    const snowField = new SnowField();
    const terrainMesh = new BowlTerrainMesh(snowField);
    const mat = terrainMesh.mesh.material as THREE.MeshStandardMaterial;

    expect(mat.customProgramCacheKey()).toBe('alpine-snow-pbr-v7');
    expect(mat.customProgramCacheKey()).toContain('alpine-snow-pbr');

    terrainMesh.setTerrainProvider(sharedSector);

    const mockShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: [
        '#include <common>',
        '#include <beginnormal_vertex>',
        '#include <begin_vertex>',
      ].join('\n'),
      fragmentShader: [
        '#include <common>',
        '#include <color_fragment>',
        '#include <roughnessmap_fragment>',
        '#include <aomap_fragment>',
        '#include <lights_fragment_end>',
        '#include <normal_fragment_maps>',
        '#include <emissivemap_fragment>',
      ].join('\n'),
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);

    expect(mockShader.fragmentShader).toContain('FREQ_PASS_HALF');
    expect(mockShader.fragmentShader).toContain('FREQ_MESO');
    expect(mockShader.fragmentShader).toContain('FREQ_RIB');
    expect(mockShader.fragmentShader).toContain('sampleTrackedCarves');
    expect(mockShader.fragmentShader).toContain('arcA');
    expect(mockShader.fragmentShader).toContain('arcB');
    expect(mockShader.fragmentShader).toContain('sin(ph + 0.36 * sin(ph))');
    expect(mockShader.fragmentShader).toContain('anisoSpec');
    expect(mockShader.fragmentShader).toContain('mogulTroughMask');

    const img = terrainMesh.flowTexture.image as { width: number; height: number };
    expect(img.width).toBe(64);
    expect(img.height).toBe(64);
    expect((terrainMesh.mesh.geometry as THREE.BufferGeometry).attributes.position.count).toBe(305 * 385);
  });

  it('keeps carving audio silent in high aerial overview and active only when near riders or following', () => {
    const sim = sharedSim;
    for (let i = 0; i < 6; i++) sim.step(1 / 30);

    const audio = new AlpineAudio();
    expect(audio.isMuted()).toBe(true);

    // High aerial drone overview (> 92m above any skier) -> silent carving
    const camRight = { x: 1, z: 0 };
    const overviewDiag = audio.computeCarveAcoustics(
      sim,
      'drone',
      { x: 0, y: 380, z: 360 },
      camRight,
      1 / 30,
    );
    expect(overviewDiag.proximity).toBe(0);
    expect(overviewDiag.carveGain).toBe(0);
    expect(overviewDiag.cordZipGain).toBe(0);
    expect(overviewDiag.iceScrapeGain).toBe(0);
    expect(overviewDiag.surfaceMode).toBe('silent');

    // Find an active downhill skier for close proximity & follow tests
    const rider = sim.agents[0];
    rider.state = 'skiing';
    rider.airborne = false;
    rider.x = 0;
    rider.z = 0;
    rider.y = sim.getElevationAt(0, 0);
    rider.speed = 14;
    rider.carveLean = 0.68;
    sim.selectedSkierId = rider.id;

    // Close drone hover within 18m on right/left -> audible spatial carving
    const closeDiag = audio.computeCarveAcoustics(
      sim,
      'drone',
      { x: -16, y: rider.y + 6, z: 0 },
      camRight,
      1 / 30,
    );
    expect(closeDiag.proximity).toBeGreaterThan(0.2);
    expect(closeDiag.carveGain).toBeGreaterThan(0.02);
    expect(closeDiag.stereoPan).toBeGreaterThan(0.25);

    // Follow Cam -> full proximity + rhythmic turn-by-turn modulation (crest > flat transition)
    const apexDiag = audio.computeCarveAcoustics(
      sim,
      'follow',
      { x: rider.x, y: rider.y + 4, z: rider.z + 8 },
      camRight,
      0.2,
    );
    expect(apexDiag.proximity).toBe(1.0);
    expect(apexDiag.turnBite).toBeGreaterThan(0.5);
    expect(apexDiag.carveGain).toBeGreaterThan(0.08);

    rider.carveLean = 0;
    rider.wedgeAngle = 0;
    rider.boardSlideAngle = 0;
    rider.slipIntensity = 0;
    rider.carveG = 0;
    for (let k = 0; k < 12; k++) {
      audio.computeCarveAcoustics(
        sim,
        'follow',
        { x: rider.x, y: rider.y + 4, z: rider.z + 8 },
        camRight,
        0.05,
      );
    }
    const flatDiag = audio.computeCarveAcoustics(
      sim,
      'follow',
      { x: rider.x, y: rider.y + 4, z: rider.z + 8 },
      camRight,
      0.05,
    );
    expect(flatDiag.turnBite).toBeLessThan(apexDiag.turnBite * 0.25);
    expect(flatDiag.carveGain).toBeLessThan(apexDiag.carveGain * 0.25);
  });

  it('shapes acoustic timbre across corduroy zip, deep powder muffle, ice scrape, hockey stop & silence off-snow', () => {
    const sim = sharedSim;
    const camRight = { x: 1, z: 0 };

    const rider = sim.agents[0];
    rider.state = 'skiing';
    rider.airborne = false;
    rider.x = 0;
    rider.z = 20;
    rider.y = sim.getElevationAt(0, 20);
    rider.speed = 13.5;
    rider.carveLean = 0.65;
    rider.slipIntensity = 0.25;
    sim.selectedSkierId = rider.id;

    // 1. Fresh Groomed Corduroy -> corduroy zip + crisp frequency
    const audioCord = new AlpineAudio();
    sim.setGroomingMode('all_groomed');
    sim.setScenario('bluebird_corn');
    sim.snowField.corduroy.fill(0.95);
    sim.snowField.ice.fill(0);
    let cordDiag = audioCord.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.2);
    for (let i = 0; i < 6; i++) {
      cordDiag = audioCord.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    }
    expect(cordDiag.surfaceMode).toBe('corduroy');
    expect(cordDiag.cordZipGain).toBeGreaterThan(0.008);
    expect(cordDiag.cordZipFreqHz).toBeGreaterThan(110);
    expect(cordDiag.carveFreqHz).toBeGreaterThan(1000);

    // 2. Cold Deep Powder -> warm low-pass muffled carve freq (< 850 Hz) & zero cord zip
    const audioPow = new AlpineAudio();
    sim.setScenario('cold_powder');
    sim.setWeatherOverrides({ overnightFreshCm: 45, basePeakTempC: -8 });
    sim.snowField.corduroy.fill(0);
    let powDiag = audioPow.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.2);
    for (let i = 0; i < 6; i++) {
      powDiag = audioPow.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    }
    expect(powDiag.surfaceMode).toBe('powder');
    expect(powDiag.carveFreqHz).toBeLessThan(850);
    expect(powDiag.cordZipGain).toBe(0);

    // 3. Exposed Blue Ice + Hockey Stop -> strong iceScrapeGain
    const audioIce = new AlpineAudio();
    sim.setScenario('freeze_thaw_ice');
    sim.snowField.ice.fill(0.85);
    rider.state = 'hockey_stop';
    let iceDiag = audioIce.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.2);
    for (let i = 0; i < 6; i++) {
      iceDiag = audioIce.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    }
    expect(iceDiag.surfaceMode).toBe('hockey_stop');
    expect(iceDiag.iceScrapeGain).toBeGreaterThan(0.06);

    // 4. Snowboard deeper carve timbre vs skis on identical snow & speed
    const audioBoard = new AlpineAudio();
    sim.snowField.corduroy.fill(0.95);
    sim.snowField.ice.fill(0.0);
    rider.state = 'skiing';
    rider.airborne = false;
    rider.equipment = 'skis';
    let skiDiag = audioBoard.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.2);
    for (let i = 0; i < 4; i++) {
      skiDiag = audioBoard.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    }
    rider.equipment = 'snowboard';
    const boardDiag = audioBoard.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    expect(boardDiag.carveFreqHz).toBeLessThan(skiDiag.carveFreqHz);
    rider.equipment = 'skis';

    // 5. Airborne & Chairlift riding -> strictly silent edge audio (while snowcatGain stays populated)
    rider.airborne = true;
    const airDiag = audioIce.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    expect(airDiag.surfaceMode).toBe('silent');
    expect(airDiag.carveGain).toBe(0);
    expect(airDiag.iceScrapeGain).toBe(0);
    expect(typeof airDiag.snowcatGain).toBe('number');

    rider.airborne = false;
    rider.state = 'riding_lift';
    const liftDiag = audioIce.computeCarveAcoustics(sim, 'follow', { x: 0, y: rider.y + 4, z: 28 }, camRight, 0.05);
    expect(liftDiag.surfaceMode).toBe('silent');
    expect(liftDiag.carveGain).toBe(0);
  });
});

import { describe, it, expect } from 'vitest';
import { buildProceduralDioramaKit } from '../src/render/ProceduralDioramaAssets.ts';

describe('Procedural skier, snowboarder, and snowcat geometry integrity', () => {
  it('aligns skier pole grips inside mittens and sweeps pole tips cleanly backward', () => {
    const kit = buildProceduralDioramaKit();
    const polePos = kit.skierPoles[0].geometry.getAttribute('position');

    let topZSum = 0;
    let topCount = 0;
    let botZSum = 0;
    let botCount = 0;
    for (let i = 0; i < polePos.count; i++) {
      const y = polePos.getY(i);
      const z = polePos.getZ(i);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      if (y > 0.85) {
        topZSum += z;
        topCount++;
      } else if (y < 0.28) {
        botZSum += z;
        botCount++;
      }
    }

    expect(topCount).toBeGreaterThan(0);
    expect(botCount).toBeGreaterThan(0);
    const meanTopZ = topZSum / topCount;
    const meanBotZ = botZSum / botCount;
    // Grips sit forward near mittens (+0.20..+0.35), tips/baskets sweep back behind boots (-0.40..-0.18)
    expect(meanTopZ).toBeGreaterThan(0.18);
    expect(meanTopZ).toBeLessThan(0.36);
    expect(meanBotZ).toBeLessThan(-0.18);

    // Powder baskets near tips must stay coaxially centered on the swept shaft (no outward lateral drift)
    let rightBasketXSum = 0;
    let rightBasketCount = 0;
    let rightGripXSum = 0;
    let rightGripCount = 0;
    for (let i = 0; i < polePos.count; i++) {
      const x = polePos.getX(i);
      const y = polePos.getY(i);
      if (x <= 0) continue;
      if (y < 0.28) {
        rightBasketXSum += x;
        rightBasketCount++;
      } else if (y > 0.85) {
        rightGripXSum += x;
        rightGripCount++;
      }
    }
    expect(rightBasketCount).toBeGreaterThan(0);
    expect(rightGripCount).toBeGreaterThan(0);
    const meanRightBasketX = rightBasketXSum / rightBasketCount;
    const meanRightGripX = rightGripXSum / rightGripCount;
    // Shaft tilts slightly inward (-X) toward tip (rz=-0.04), so basket center must stay inward of grip (~0.296 vs ~0.325), never drifting outward (>0.32)
    expect(meanRightBasketX).toBeLessThan(meanRightGripX - 0.01);
    expect(meanRightBasketX).toBeGreaterThan(meanRightGripX - 0.05);
  });

  it('connects snowboarder arms cleanly from shoulders to mittens with finite vertices across all assets', () => {
    const kit = buildProceduralDioramaKit();
    const torsoPos = kit.boarderTorso[0].geometry.getAttribute('position');

    let leadArmYAtZ038 = [];
    let trailArmYAtZNeg038 = [];
    for (let i = 0; i < torsoPos.count; i++) {
      const y = torsoPos.getY(i);
      const z = torsoPos.getZ(i);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      if (z > 0.30 && z < 0.45) leadArmYAtZ038.push(y);
      if (z < -0.30 && z > -0.45) trailArmYAtZNeg038.push(y);
    }

    expect(leadArmYAtZ038.length).toBeGreaterThan(0);
    expect(trailArmYAtZNeg038.length).toBeGreaterThan(0);
    const avgLeadY = leadArmYAtZ038.reduce((a, b) => a + b, 0) / leadArmYAtZ038.length;
    const avgTrailY = trailArmYAtZNeg038.reduce((a, b) => a + b, 0) / trailArmYAtZNeg038.length;
    // Both arms angle downward from shoulders (1.32) toward mittens (1.01)
    expect(avgLeadY).toBeGreaterThan(0.95);
    expect(avgLeadY).toBeLessThan(1.24);
    expect(avgTrailY).toBeGreaterThan(0.95);
    expect(avgTrailY).toBeLessThan(1.24);
  });

  it('grounds the cantilevered lift terminal operator booth with a deep hillside support pier', () => {
    const kit = buildProceduralDioramaKit();
    const termMesh = kit.liftTerminal.children.find(c => c.isMesh && c.name !== 'LiftBullwheel');
    expect(termMesh).toBeTruthy();
    const pos = termMesh.geometry.getAttribute('position');
    let boothMinY = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (x > 3.6 && z > 0.8 && z < 4.0) {
        if (y < boothMinY) boothMinY = y;
      }
    }
    expect(boothMinY).toBeLessThanOrEqual(-2.5);
  });

  it('angles snowboarder thighs outward in an athletic A-frame from hips to boots (never bow-legged)', () => {
    const kit = buildProceduralDioramaKit();
    const legsPos = kit.boarderLegsBoots[0].geometry.getAttribute('position');
    let hipAbsZSum = 0;
    let hipCount = 0;
    let kneeAbsZSum = 0;
    let kneeCount = 0;
    for (let i = 0; i < legsPos.count; i++) {
      const y = legsPos.getY(i);
      const absZ = Math.abs(legsPos.getZ(i));
      expect(Number.isFinite(y)).toBe(true);
      if (y > 0.72 && y < 0.86) {
        hipAbsZSum += absZ;
        hipCount++;
      } else if (y > 0.38 && y < 0.54) {
        kneeAbsZSum += absZ;
        kneeCount++;
      }
    }
    expect(hipCount).toBeGreaterThan(0);
    expect(kneeCount).toBeGreaterThan(0);
    const meanHipZ = hipAbsZSum / hipCount;
    const meanKneeZ = kneeAbsZSum / kneeCount;
    // Knees sit wider along the board than the hip/pelvis join
    expect(meanKneeZ).toBeGreaterThan(meanHipZ + 0.05);
  });

  it('braces lift pylon cross-arms inward toward the mast (\\/ orientation) and seats snowgun masts inside grounded bases', () => {
    const kit = buildProceduralDioramaKit();
    // Pylon knee braces (|z| = 0.12): top corners sit wider (|x| ~ 2.15) than bottom corners near mast (|x| ~ 0.35)
    const pyPos = kit.liftPylon[0].geometry.getAttribute('position');
    let lowMaxX = 0;
    let highMaxX = 0;
    for (let i = 0; i < pyPos.count; i++) {
      if (Math.abs(pyPos.getZ(i)) > 0.18) continue;
      const x = Math.abs(pyPos.getX(i));
      const y = pyPos.getY(i);
      if (y > 10.4 && y < 11.1 && x > lowMaxX) lowMaxX = x;
      if (y > 12.3 && y < 12.75 && x > highMaxX) highMaxX = x;
    }
    expect(lowMaxX).toBeLessThan(0.8);
    expect(highMaxX).toBeGreaterThan(1.8);

    // Snowgun pedestal grounds below y=0 and mast stays squarely within base Z footprint [-0.41, 0.41]
    const gunPos = kit.snowGun[0].geometry.getAttribute('position');
    let gunMinY = Infinity;
    let mastBaseMaxAbsZ = 0;
    for (let i = 0; i < gunPos.count; i++) {
      const y = gunPos.getY(i);
      const absZ = Math.abs(gunPos.getZ(i));
      if (y < gunMinY) gunMinY = y;
      if (y > 0.05 && y < 0.8 && absZ > mastBaseMaxAbsZ) mastBaseMaxAbsZ = absZ;
    }
    expect(gunMinY).toBeLessThanOrEqual(-0.4);
    expect(mastBaseMaxAbsZ).toBeLessThanOrEqual(0.42);
  });

  it('angles skier arms outward from shoulders to mittens and closes the hip-to-torso gap', () => {
    const kit = buildProceduralDioramaKit();
    const torsoPos = kit.skierTorso[0].geometry.getAttribute('position');
    let shoulderMaxAbsX = 0;
    let wristMaxAbsX = 0;
    for (let i = 0; i < torsoPos.count; i++) {
      const absX = Math.abs(torsoPos.getX(i));
      const y = torsoPos.getY(i);
      const z = torsoPos.getZ(i);
      if (z < 0.02) continue;
      if (y > 1.24 && y < 1.38 && absX > shoulderMaxAbsX) shoulderMaxAbsX = absX;
      if (y > 0.90 && y < 1.04 && absX > wristMaxAbsX) wristMaxAbsX = absX;
    }
    expect(wristMaxAbsX).toBeGreaterThan(shoulderMaxAbsX + 0.03);

    const legsPos = kit.skierPantsBoots[0].geometry.getAttribute('position');
    let hipCenterHits = 0;
    for (let i = 0; i < legsPos.count; i++) {
      const absX = Math.abs(legsPos.getX(i));
      const y = legsPos.getY(i);
      if (y >= 0.72 && y <= 0.89 && absX <= 0.18) hipCenterHits++;
    }
    expect(hipCenterHits).toBeGreaterThanOrEqual(8);

    // Ski Patrol rear white medical cross must sit cleanly proud of the rear avalanche pack
    let torsoMinZ = Infinity;
    for (let i = 0; i < torsoPos.count; i++) {
      const z = torsoPos.getZ(i);
      if (z < torsoMinZ) torsoMinZ = z;
    }
    const crossPos = kit.patrolCross[0].geometry.getAttribute('position');
    let crossMinZ = Infinity;
    for (let i = 0; i < crossPos.count; i++) {
      const z = crossPos.getZ(i);
      if (z < crossMinZ) crossMinZ = z;
    }
    expect(crossMinZ).toBeLessThan(torsoMinZ);
  });
});

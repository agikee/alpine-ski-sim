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
});

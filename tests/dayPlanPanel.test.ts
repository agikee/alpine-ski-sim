import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('DayPlanPanel lazy chunk', () => {
  it('excludes DayPlanPanel.ts from the alpine-hud manual chunk in vite.config.ts', () => {
    const viteCfg = fs.readFileSync('vite.config.ts', 'utf8');
    expect(viteCfg).toContain("!id.includes('DayPlanPanel.ts')");
  });

  it('wires intent prefetching and offline retry fallback in AlpineHud.ts', () => {
    const hudSrc = fs.readFileSync('src/ui/AlpineHud.ts', 'utf8');
    expect(hudSrc).toContain("ensureDayPlanPanel()");
    expect(hudSrc).toContain("chunk:day-plan");
    expect(hudSrc).toContain("Could not load day plan offline.");
    expect(hudSrc).not.toContain("buildDayPlan");
    expect(hudSrc).not.toContain("explainDayPlan");
    expect(hudSrc).not.toContain("planTiming");
  });
});

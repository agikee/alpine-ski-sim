import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Sprint 1 Public Launch Foundation', () => {
  it('lazy-loads and caches every registered resort sector', async () => {
    vi.resetModules();
    const { KNOWN_SECTOR_IDS, hasLoadedBakedSectorSpec, loadBakedSectorSpec } =
      await import('../src/sim/resorts/sectorLoader.ts');
    const { loadResortSectorTerrain } = await import('../src/sim/ResortSectorTerrain.ts');
    const { RESORT_LIST } = await import('../src/sim/resorts/resortRegistry.ts');
    expect(KNOWN_SECTOR_IDS).toEqual(RESORT_LIST.map(resort => resort.id));
    expect(KNOWN_SECTOR_IDS.filter(hasLoadedBakedSectorSpec)).toEqual(['heavenly-tahoe']);
    for (const id of KNOWN_SECTOR_IDS) {
      const spec = await loadBakedSectorSpec(id);
      expect(spec.resortId).toBe(id);
      expect(spec.trails.length).toBeGreaterThan(0);
      expect(await loadBakedSectorSpec(id)).toBe(spec);

      const terrain = await loadResortSectorTerrain(id);
      expect(terrain.spec.resortId).toBe(id);
      expect(terrain.trailSummaries.length).toBeGreaterThan(0);
    }
  });

  it('ships branded index.html metadata, favicon, OG preview image, and boot splash', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('<title>Snow on the Slopes');
    expect(html).toContain('property="og:site_name" content="Snow on the Slopes"');
    expect(html).not.toContain('Stigmergy');
    expect(html).toContain('name="description"');
    expect(html).toContain('property="og:image"');
    expect(html).toContain('name="twitter:card"');
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('id="boot-splash"');

    expect(fs.existsSync(path.join(ROOT, 'public/favicon.svg'))).toBe(true);
    const ogStat = fs.statSync(path.join(ROOT, 'public/og-preview.png'));
    expect(ogStat.size).toBeGreaterThan(10_000);
  });

  it('includes WebGL resilience, responsive breakpoints, touch controls, and legal disclaimers', () => {
    const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');
    expect(mainTs).toContain('webglcontextlost');
    expect(mainTs).toContain('webglcontextrestored');
    expect(mainTs).toContain('dismissBootSplash');

    const hudTs = fs.readFileSync(path.join(ROOT, 'src/ui/AlpineHud.ts'), 'utf8');
    expect(hudTs).toContain('OpenStreetMap');
    expect(hudTs).toContain('Open-Meteo');
    expect(hudTs).toContain('avalanche');
    expect(hudTs).toContain('aria-label="Mountain controls"');
    expect(hudTs).toContain('id="mobile-ride-controls"');

    const css = fs.readFileSync(path.join(ROOT, 'src/style.css'), 'utf8');
    expect(css).toContain('@media (max-width: 1180px)');
    expect(css).toContain('@media (max-width: 900px)');
    expect(css).toContain('@media (max-width: 640px)');
  });
});

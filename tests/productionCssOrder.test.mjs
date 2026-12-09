import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import viteConfig from '../vite.config.ts';

describe('production CSS cascade order', () => {
  it('keeps style.css imported strictly before mountain-atlas.css in src/main.ts', () => {
    const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const styleIdx = mainSource.indexOf("import './style.css'");
    const atlasIdx = mainSource.indexOf("import './ui/mountain-atlas.css'");
    expect(styleIdx).toBeGreaterThan(-1);
    expect(atlasIdx).toBeGreaterThan(styleIdx);
  });

  it('never routes CSS files into secondary manualChunks that could invert cascade order', () => {
    const manualChunks = viteConfig.build?.rollupOptions?.output?.manualChunks;
    expect(typeof manualChunks).toBe('function');
    const cssPaths = [
      '/repo/src/style.css',
      '/repo/src/ui/mountain-atlas.css',
      '/repo/src/ui/mountain-atlas.css?used',
      '/repo/src/landing/landing.css',
    ];
    for (const cssPath of cssPaths) {
      expect(manualChunks(cssPath)).toBeUndefined();
    }
    // JS modules inside src/ui/ still route to the alpine-hud chunk.
    expect(manualChunks('/repo/src/ui/AlpineHud.ts')).toBe('alpine-hud');
  });
});

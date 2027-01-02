import { afterEach, describe, expect, it, vi } from 'vitest';

describe('TrailReportForm inline validation & UndoToast contracts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('trailReportMarkup uses novalidate for inline non-blocking validation', async () => {
    const { trailReportMarkup } = await import('../src/ui/trailReportMarkup.ts');
    expect(trailReportMarkup).toContain('<form novalidate>');
    expect(trailReportMarkup).toContain('role="status"');
  });

  it('UndoToast source provides accessible polite status and keyboard Escape dismissal', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('src/ui/UndoToast.ts', 'utf8');
    expect(src).toContain("setAttribute('role', 'status')");
    expect(src).toContain("setAttribute('aria-live', 'polite')");
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('pointerenter');
  });
});

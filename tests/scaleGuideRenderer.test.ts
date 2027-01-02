import { describe, expect, it } from 'vitest';
import { renderScaleGuideHtml, renderVerificationSection } from '../src/ui/ScaleGuideRenderer.ts';
import type { LiveModelStatusPayload } from '../src/sim/liveCalibration.ts';

describe('ScaleGuideRenderer', () => {
  it('renders metric and imperial labels, ranges, and active mogul highlighting', () => {
    const metric = renderScaleGuideHtml({ units: 'metric', peakMogulCm: 30, activeResortId: 'heavenly-tahoe' });
    expect(metric.unitBadgeText).toBe('cm · °C · km/h');
    expect(metric.bodyHtml).toContain('25–39 cm');
    expect(metric.bodyHtml).toContain('id="guide-now-mogul"');
    expect(metric.bodyHtml).toContain('class="guide-row is-current"');
    expect(metric.bodyHtml).toContain('id="btn-guide-report-snow"');

    const imperial = renderScaleGuideHtml({ units: 'imperial', peakMogulCm: 30, activeResortId: 'heavenly-tahoe' });
    expect(imperial.unitBadgeText).toBe('in · °F · mph');
    expect(imperial.bodyHtml).toContain('10–15 in');
    expect(imperial.bodyHtml).toContain('47+ mph');
  });

  it('renders baseline, cloud-calibrated, and station-bias verification states', () => {
    const baseline = renderVerificationSection(null, 'heavenly-tahoe');
    expect(baseline).toContain('Baseline physics');
    expect(baseline).toContain('Model v1 · Learning');

    const cloudStatus = {
      activeCalibration: {
        version: 4,
        scales: { wetness: 1.08, powder: 0.94, ice: 1.02 },
        source: 'cloud-promoted',
        candidateId: 'cand-1',
        promotedAt: '2027-01-01T00:00:00Z',
      },
      learning: {
        fit: { hours: 24, requiredHours: 20, dates: 5, requiredDates: 4 },
        receivedReports: 12,
      },
      stationBiasCalibration: {
        summary: { acceptedCount: 18, overallHoldoutCorrectedMaeC: 1.45, overallHoldoutRawMaeC: 2.31 },
        resorts: {
          'heavenly-tahoe': { tempOffsetC: -0.9, holdoutGainC: 0.62 },
        },
      },
    } as unknown as LiveModelStatusPayload;

    const calibrated = renderVerificationSection(cloudStatus, 'heavenly-tahoe');
    expect(calibrated).toContain('Auto-calibrated v4');
    expect(calibrated).toContain('Wet ×1.08 · Pow ×0.94 · Ice ×1.02');
    expect(calibrated).toContain('-0.9°C');
    expect(calibrated).toContain('−0.62°C MAE');
  });
});

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getComparisonResorts } from '../src/sim/resorts/resortRegistry.ts';
import type { LiveResortWeatherPayload } from '../src/sim/liveResortFeed.ts';
import { renderRegionalFiveDayMatrix } from '../src/ui/AlpineTelemetryWidgets.ts';

describe('Async race guards & 5-state Compare/5-Day UI contracts', () => {
  it('renders loading skeleton, offline retry state, and populated 5-Day matrix cleanly', () => {
    const resorts = getComparisonResorts('lake_tahoe');

    const loadingHtml = renderRegionalFiveDayMatrix({
      regionName: 'Lake Tahoe',
      resorts,
      feedsByResort: {},
      activeResortId: 'heavenly-tahoe',
      units: 'metric',
      loading: true,
    });
    expect(loadingHtml).toContain('fiveday-skeleton');
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('Loading 5-day storm outlook for Lake Tahoe');

    const offlineHtml = renderRegionalFiveDayMatrix({
      regionName: 'Lake Tahoe',
      resorts,
      feedsByResort: {},
      activeResortId: 'heavenly-tahoe',
      units: 'metric',
      loading: false,
    });
    expect(offlineHtml).toContain('fiveday-empty');
    expect(offlineHtml).toContain('data-fiveday-retry="true"');
    expect(offlineHtml).toContain('Retry');

    const fakeFeed = {
      resortId: resorts[0].id,
      dailyOutlook: [
        { date: '2027-01-02', freshSnowCm: 14, baseTempMaxC: -3, baseTempMinC: -9, maxWindKmh: 28, rainMm: 0, windHoldRisk: 'low', outlookScore: 8.6 },
        { date: '2027-01-03', freshSnowCm: 4, baseTempMaxC: -2, baseTempMinC: -8, maxWindKmh: 20, rainMm: 0, windHoldRisk: 'low', outlookScore: 8.2 },
      ],
    } as unknown as LiveResortWeatherPayload;

    const populatedHtml = renderRegionalFiveDayMatrix({
      regionName: 'Lake Tahoe',
      resorts,
      feedsByResort: { [resorts[0].id]: fakeFeed },
      activeResortId: 'heavenly-tahoe',
      units: 'metric',
      loading: false,
    });
    expect(populatedHtml).toContain('fiveday-table');
    expect(populatedHtml).toContain('+14 cm');
    expect(populatedHtml).not.toContain('fiveday-skeleton');
  });

  it('guards Compare 5-Day, My Mountains, and same-resort day jumps with monotonic request sequences', () => {
    const mainSrc = fs.readFileSync('src/main.ts', 'utf8');
    expect(mainSrc).toContain('let fiveDayReqSeq = 0;');
    expect(mainSrc).toContain('let savedCompareReqSeq = 0;');
    expect(mainSrc).toContain('if (seq === fiveDayReqSeq) hud.setCompareFiveDayLoading(false);');
    expect(mainSrc).toContain('if (seq !== savedCompareReqSeq) return;');
    expect(mainSrc).toContain('if (reqSeq !== liveRequestSeq || sim.conditions.resort.id !== resortId || selectedForecastDay !== day) return;');

    const hudSrc = fs.readFileSync('src/ui/AlpineHud.ts', 'utf8');
    expect(hudSrc).toContain('retryAction?: RegionId | (() => void)');
    expect(hudSrc).toContain("() => this.refreshCompareSavedView()");
    expect(hudSrc).toContain("if (typeof retryAction === 'function') retryAction();");
  });
});

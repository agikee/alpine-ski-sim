import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getComparisonResorts } from '../src/sim/resorts/resortRegistry.ts';
import type { LiveResortWeatherPayload } from '../src/sim/liveResortFeed.ts';
import type { RegionalRecommendation } from '../src/sim/types.ts';
import {
  renderHeadToHeadHtml,
  renderMorningTripBrief,
  renderRegionalHoursTableHtml,
} from '../src/ui/CompareWidgets.ts';

function makeRec(): RegionalRecommendation {
  const [r1, r2] = getComparisonResorts('lake_tahoe');
  const rankingA = {
    rank: 1,
    resort: r1,
    score: 8.6,
    ratingLabel: 'PRIME',
    freshCm: 14,
    baseCm: 165,
    windKmh: 24,
    tempC: -4,
    bestWindow: '09:00–12:00',
    standoutTag: 'Fresh powder',
    windHoldActive: false,
    hourlyScores: [
      { hour: 8, score: 8.1 },
      { hour: 12, score: 8.9 },
      { hour: 16, score: 7.4 },
    ],
    simTelemetry: {
      avgSpeedKmh: 46,
      scrapedIcePct: 6,
      p90MogulReliefCm: 10,
      peakMogulReliefCm: 14,
      openLiftsCount: 4,
      totalLiftsCount: 4,
      liftWaitAvgSec: 120,
    },
  } as unknown as RegionalRecommendation['rankings'][number];

  const rankingB = {
    rank: 2,
    resort: r2,
    score: 7.3,
    ratingLabel: 'GOOD',
    freshCm: 2,
    baseCm: 130,
    windKmh: 64,
    tempC: -1,
    bestWindow: '10:00–13:00',
    standoutTag: 'Firm groomers',
    windHoldActive: true,
    hourlyScores: [
      { hour: 8, score: 6.9 },
      { hour: 12, score: 7.5 },
      { hour: 16, score: 6.8 },
    ],
    simTelemetry: {
      avgSpeedKmh: 40,
      scrapedIcePct: 18,
      p90MogulReliefCm: 18,
      peakMogulReliefCm: 24,
      openLiftsCount: 3,
      totalLiftsCount: 4,
      liftWaitAvgSec: 260,
    },
  } as unknown as RegionalRecommendation['rankings'][number];

  return {
    region: { id: 'lake_tahoe', name: 'Lake Tahoe' },
    winner: rankingA,
    winnerReason: 'Fresh snow and calmer wind.',
    rankings: [rankingA, rankingB],
    isWatchlist: false,
  } as unknown as RegionalRecommendation;
}

describe('CompareWidgets lazy chunk', () => {
  it('excludes CompareWidgets.ts from the alpine-hud manual chunk in vite.config.ts', () => {
    const viteCfg = fs.readFileSync('vite.config.ts', 'utf8');
    expect(viteCfg).toContain("!id.includes('CompareWidgets.ts')");
  });

  it('renders Morning Trip Brief with fresh snow, wind watch, and 5-day storm lookahead', () => {
    const rec = makeRec();
    const feeds = {
      [rec.rankings[0].resort.id]: {
        resortId: rec.rankings[0].resort.id,
        dailyOutlook: [
          { date: '2027-01-02', freshSnowCm: 14, baseTempMaxC: -3, baseTempMinC: -9, maxWindKmh: 28, rainMm: 0, windHoldRisk: 'low', outlookScore: 8.6 },
        ],
      } as unknown as LiveResortWeatherPayload,
    };

    const html = renderMorningTripBrief({
      rec,
      feedsByResort: feeds,
      units: 'metric',
      dayWord: 'today',
      isWatchlist: false,
    });
    expect(html).toContain('Fresh snow favors');
    expect(html).toContain('Wind watch:');
    expect(html).toContain('5-day storm:');
    expect(html).toContain('data-open-fiveday="true"');
  });

  it('renders Regional Hours table and marks the active resort row', () => {
    const rec = makeRec();
    const html = renderRegionalHoursTableHtml({
      rec,
      allHours: false,
      activeResortId: rec.rankings[1].resort.id,
    });
    expect(html).toContain('<thead>');
    expect(html).toContain('08:00');
    expect(html).toContain('12:00');
    expect(html).toContain('16:00');
    expect(html).toContain('class="is-current-resort"');
    expect(html).toContain('Viewing');
  });

  it('renders Head-to-Head delta chips and verdict summary', () => {
    const rec = makeRec();
    const out = renderHeadToHeadHtml({
      rA: rec.rankings[0],
      rB: rec.rankings[1],
      riderProfile: 'frontside_carver',
      units: 'metric',
    });
    expect(out.deltasHtml).toContain('Score');
    expect(out.deltasHtml).toContain('Glide');
    expect(out.deltasHtml).toContain('Ice');
    expect(out.deltasHtml).toContain('Bumps');
    expect(out.deltasHtml).toContain('shorter wait');
    expect(out.deltasHtml).toContain('4/4 vs 3/4 open');
    expect(out.verdictSummary.length).toBeGreaterThan(10);
  });
});

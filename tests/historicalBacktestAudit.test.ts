import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseOpenMeteoResortPayload, type LiveResortWeatherPayload, type SnotelReading } from '../src/sim/liveResortFeed.ts';
import {
  computeElevationSnowProfile,
  computeExperienceReport,
  computeFreshSnowDensityPct,
} from '../src/sim/MountainConditionsEngine.ts';
import { evaluateRegionalPhysicsRecommendation } from '../src/sim/ResortPhysicsBenchmark.ts';
import { getResortProfile } from '../src/sim/resorts/resortRegistry.ts';
import { getResortSectorTerrain } from '../src/sim/ResortSectorTerrain.ts';
import { SkierSimulation } from '../src/sim/SkierSimulation.ts';
import type { RegionId } from '../src/sim/types.ts';

interface HistoricalFixtureCase {
  caseId: string;
  title: string;
  date: string;
  regionId: RegionId;
  primaryResortId: string;
  resortIds: string[];
  archetype: string;
  groundTruthNotes: string;
  resortsData: Record<
    string,
    {
      archivePair: unknown[];
      snotel: (SnotelReading & {
        elevationM?: number;
        delta24hDepthCm?: number;
        delta24hSweMm?: number;
        newSnowDensityPct?: number;
        observedDailyTempC?: number;
      }) | null;
    }
  >;
}

const FIXTURE_PATH = path.resolve(import.meta.dirname, './fixtures/historicalSkiDays.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as {
  fetchedAt: string;
  cases: HistoricalFixtureCase[];
};

describe('Historical Real-World Hindcast Audit (Open-Meteo ERA5 + USDA SNOTEL)', () => {
  it('runs full physics hindcast across all 8 documented past ski days and prints reality comparison', () => {
    const lines: string[] = [];
    lines.push('\n================ HISTORICAL HINDCAST VS REAL-WORLD AUDIT ================');

    for (const c of fixture.cases) {
      const resort = getResortProfile(c.primaryResortId);
      const entry = c.resortsData[c.primaryResortId];
      const payload = parseOpenMeteoResortPayload(resort, entry.archivePair, entry.snotel);
      const sector = getResortSectorTerrain(resort.id);

      const sim = new SkierSimulation();
      sim.setResortWithSector(resort, sector);
      sim.setSkierCount(140);
      sim.setLiveFeed(payload);

      const hours = [8.5, 12.0, 15.0];
      const hourSummaries: string[] = [];
      for (const hr of hours) {
        const snap = sim.setTimeOfDay(hr, false);
        for (let step = 0; step < 90; step++) sim.step(1 / 30);
        const tele = sim.getTelemetry();
        const expCarver = computeExperienceReport(snap, tele, 'metric', 'frontside_carver');
        const expPow = computeExperienceReport(snap, tele, 'metric', 'powder_freeride');
        const elev = computeElevationSnowProfile(snap);
        const sBand = elev.bands[0];
        const mBand = elev.bands[1];
        const bBand = elev.bands[2];
        const gustKmh = snap.currentPoint.windGustKmh ?? snap.currentPoint.summitWindKmh * 1.3;
        const windHold = gustKmh >= 65 || snap.currentPoint.summitWindKmh >= 55 ? 'WIND-HOLD' : 'OPEN';
        const glidePct = Math.round((tele.avgSpeedRatio ?? 0.85) * 100);
        const skidPct = Math.round(Math.min(99, (tele.avgSlipIntensity ?? 0.1) * 45));
        const mogulCm = Math.round(tele.peakMogulReliefCm ?? 0);
        const icePct = Math.round(tele.scrapedIcePct ?? 0);
        hourSummaries.push(
          `  @${String(Math.floor(hr)).padStart(2, '0')}:${hr % 1 ? '30' : '00'} | ` +
            `Sum ${sBand.tempC}°C(${sBand.surfaceLabel}) Mid ${mBand.tempC}°C(${mBand.surfaceLabel}) Base ${bBand.tempC}°C(${bBand.surfaceLabel}) | ` +
            `0°C=${elev.freezingLevelM}m | Wind=${Math.round(snap.currentPoint.summitWindKmh)}/${Math.round(gustKmh)}kmh(${windHold}) | ` +
            `Carver=${expCarver.overallScore.toFixed(1)} Pow=${expPow.overallScore.toFixed(1)} | ` +
            `Sim: ${Math.round(tele.avgSpeedKmh)}km/h Glide=${glidePct}% Skid=${skidPct}% Ice=${icePct}% Moguls=${mogulCm}cm`
        );
      }

      const sn = entry.snotel;
      const snotelLine = sn
        ? `  SNOTEL (${sn.stationName} @ ${sn.elevationM}m): Depth=${sn.snowDepthCm}cm (Δ24h=+${sn.delta24hDepthCm ?? 0}cm), SWE=${sn.sweMm ?? '?'}mm (Δ24h=+${sn.delta24hSweMm ?? 0}mm), NewSnowDens=${sn.newSnowDensityPct ?? 'n/a'}%, Daily TOBS=${sn.observedDailyTempC ?? '?'}°C`
        : '  SNOTEL: n/a (International)';

      const eraLine =
        `  ERA5 Parsed Feed: BaseDepth=${payload.settledBaseCm}cm, Past24hSnow=${payload.past24hSnowCm}cm, ` +
        `09:00 Base=${payload.currentBaseTempC.toFixed(1)}°C Sum=${payload.currentSummitTempC.toFixed(1)}°C Wind=${Math.round(payload.currentWindKmh)}/${Math.round(payload.currentWindGustKmh)}km/h`;

      lines.push(`\n[${c.caseId}] ${c.title} (${resort.name})`);
      lines.push(`  REALITY: ${c.groundTruthNotes}`);
      lines.push(snotelLine);
      lines.push(eraLine);
      lines.push(...hourSummaries);

      // Regional comparison check for 4-resort Tahoe dates
      if (c.resortIds.length >= 4) {
        const feedsMap: Record<string, LiveResortWeatherPayload> = {};
        for (const rid of c.resortIds) {
          const rp = getResortProfile(rid);
          const rd = c.resortsData[rid];
          feedsMap[rid] = parseOpenMeteoResortPayload(rp, rd.archivePair, rd.snotel);
        }
        const recCarver = evaluateRegionalPhysicsRecommendation({
          regionId: c.regionId,
          scenarioId: 'bluebird_corn',
          season: 'mar',
          selectedHour: 11.0,
          equipmentMode: 'both',
          riderProfile: 'frontside_carver',
          liveFeeds: feedsMap,
        });
        const recPow = evaluateRegionalPhysicsRecommendation({
          regionId: c.regionId,
          scenarioId: 'bluebird_corn',
          season: 'mar',
          selectedHour: 11.0,
          equipmentMode: 'both',
          riderProfile: 'powder_freeride',
          liveFeeds: feedsMap,
        });
        const rankStr = (r: typeof recCarver) =>
          r.rankings.map((x) => `#${x.rank} ${x.resort.shortName}(${x.score.toFixed(1)}, w=${Math.round(x.windKmh)}kmh, 24h=${Math.round(x.freshCm)}cm)`).join(' > ');
        lines.push(`  TAHOE RANK (Carver @11h): ${rankStr(recCarver)}`);
        lines.push(`  TAHOE RANK (Powder @11h): ${rankStr(recPow)}`);
      }
    }

    lines.push('\n=========================================================================\n');
    console.log(lines.join('\n'));
    expect(fixture.cases.length).toBe(8);
  }, 60_000);

  it('enforces real-world physical & scoring invariants across documented historical ski days', () => {
    const evalCaseAt = (caseId: string, hour: number) => {
      const c = fixture.cases.find((x) => x.caseId === caseId)!;
      const resort = getResortProfile(c.primaryResortId);
      const entry = c.resortsData[c.primaryResortId];
      const payload = parseOpenMeteoResortPayload(resort, entry.archivePair, entry.snotel);
      const sector = getResortSectorTerrain(resort.id);
      const sim = new SkierSimulation();
      sim.setResortWithSector(resort, sector);
      sim.setSkierCount(140);
      sim.setLiveFeed(payload);
      const snap = sim.setTimeOfDay(hour, false);
      for (let step = 0; step < 90; step++) sim.step(1 / 30);
      const tele = sim.getTelemetry();
      return {
        snap,
        tele,
        elev: computeElevationSnowProfile(snap),
        carver: computeExperienceReport(snap, tele, 'metric', 'frontside_carver'),
        powder: computeExperienceReport(snap, tele, 'metric', 'powder_freeride'),
      };
    };

    // 1. Whistler warm Pacific split (2024-01-27 @ 12:00): NEVER Blue Ice above freezing; base is Wet Rain / Slush
    const whistlerNoon = evalCaseAt('whistler-jan2024-elev-split', 12.0);
    expect(whistlerNoon.elev.bands[2].surfaceLabel).toBe('Wet Rain / Slush');
    expect(whistlerNoon.elev.bands[1].tempC).toBeGreaterThan(1.0);
    expect(whistlerNoon.elev.bands[1].surfaceLabel).not.toBe('Blue Ice');

    // 2. Niseko Hokkaido cold Japow (2024-01-15 @ 15:00): NEVER Blue Ice at -12°C cold snowpack
    const nisekoPm = evalCaseAt('hokkaido-jan2024-japow', 15.0);
    expect(nisekoPm.elev.bands[1].tempC).toBeLessThan(-8);
    expect(nisekoPm.elev.bands[1].surfaceLabel).not.toBe('Blue Ice');
    // The archive describes fresh, dry snow. It has no measured queue at the 2026 Ace Gondola.
    expect(nisekoPm.snap.freshSnowDensityPct).toBeLessThanOrEqual(10.5);
    expect(nisekoPm.snap.isRainingAtBase).toBeFalsy();
    expect(nisekoPm.powder.factors.find(f => f.id === 'powder_base')?.detail).toContain('Light Dry Pow');
    const forecastOnly = computeExperienceReport(nisekoPm.snap, undefined, 'metric', 'powder_freeride');
    expect(['Great Riding', 'Prime Alpine']).toContain(forecastOnly.summaryLabel);

    // 3. Heavenly warm spring slush + 76 km/h wind hold (2024-04-12 @ 12:00): honest sub-6.0 score
    const springSlush = evalCaseAt('tahoe-apr2024-spring-corn', 12.0);
    expect(springSlush.elev.bands[2].surfaceLabel).toBe('Heavy Slush');
    expect(springSlush.carver.overallScore).toBeLessThan(6.2);
    expect(springSlush.powder.overallScore).toBeLessThan(5.0);

    // 4. Heavenly dry high-pressure inversion day (2024-01-29): Carver > Powder; noon +6.8°C is NOT Corduroy
    const dryAm = evalCaseAt('tahoe-jan2024-firm-groomer', 8.5);
    const dryNoon = evalCaseAt('tahoe-jan2024-firm-groomer', 12.0);
    expect(dryAm.carver.overallScore).toBeGreaterThan(dryAm.powder.overallScore + 1.0);
    expect(dryNoon.elev.bands[0].surfaceLabel).not.toBe('Corduroy');

    // 5. Palisades blizzard (2024-03-02): morning patrol + wind hold < 7.5; midday deep snow Powder > Carver; Northstar wins regional Tahoe blizzard!
    const blizAm = evalCaseAt('tahoe-mar2024-blizzard', 8.5);
    const blizNoon = evalCaseAt('tahoe-mar2024-blizzard', 12.0);
    expect(blizAm.snap.patrolDelayActive).toBe(true);
    expect(blizNoon.snap.patrolDelayActive).toBe(false);
    expect(blizAm.carver.overallScore).toBeLessThan(7.5);
    expect(blizNoon.powder.overallScore).toBeGreaterThan(blizNoon.carver.overallScore);

    const blizCase = fixture.cases.find((x) => x.caseId === 'tahoe-mar2024-blizzard')!;
    const blizFeeds: Record<string, LiveResortWeatherPayload> = {};
    for (const rid of blizCase.resortIds) {
      const rp = getResortProfile(rid);
      const rd = blizCase.resortsData[rid];
      blizFeeds[rid] = parseOpenMeteoResortPayload(rp, rd.archivePair, rd.snotel);
    }
    const tahoeBlizRec = evaluateRegionalPhysicsRecommendation({
      regionId: 'lake_tahoe',
      scenarioId: 'bluebird_corn',
      season: 'mar',
      selectedHour: 11.0,
      equipmentMode: 'both',
      riderProfile: 'powder_freeride',
      liveFeeds: blizFeeds,
    });
    expect(tahoeBlizRec.winner.resort.id).toBe('northstar-tahoe');

    // 6. Snow density physics: Hokkaido cold Japow vs warm maritime Sierra Cement
    const japowDens = computeFreshSnowDensityPct(-14, 15);
    const cementDens = computeFreshSnowDensityPct(-0.5, 45, 28);
    expect(japowDens).toBeLessThanOrEqual(8.5);
    expect(cementDens).toBeGreaterThanOrEqual(17.0);

    // 7. Mammoth hurricane crest wind (2024-03-02, 115 km/h gusts): hard wind-hold cap <= 4.5
    const mammothWind = evalCaseAt('mammoth-mar2024-ridge-wind', 8.5);
    expect(mammothWind.carver.overallScore).toBeLessThanOrEqual(4.5);
    expect(mammothWind.powder.overallScore).toBeLessThanOrEqual(4.5);
    // Glide percentage display never exceeds 99%
    expect(mammothWind.carver.factors[0].detail).not.toMatch(/1\d\d% Glide/);
  }, 60_000);
});

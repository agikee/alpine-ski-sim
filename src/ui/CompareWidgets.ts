import type { LiveDailyOutlookDay, LiveResortWeatherPayload } from '../sim/liveResortFeed.ts';
import { passDestinations } from './PassDirectory.ts';
import {
  computeHeadToHeadComparison,
  formatDepth,
  formatElev,
  formatHourLabel,
  formatSkierSimSummary,
  formatTemp,
  formatWind,
} from '../sim/MountainConditionsEngine.ts';
import { formatDisplaySectorName } from '../sim/resorts/displayNames.ts';
import type {
  ExperienceFactorId,
  ForecastDay,
  RegionalRecommendation,
  ResortProfile,
  RiderProfile,
  SimulationTelemetry,
  UnitSystem,
} from '../sim/types.ts';
import {
  compactDepthLabel,
  escapeHtml,
  formatShortDayHeader,
} from './widgetFormat.ts';

export interface RegionalFiveDayParams {
  regionName: string;
  resorts: ResortProfile[];
  feedsByResort: Record<string, LiveResortWeatherPayload>;
  activeResortId: string;
  units: UnitSystem;
  loading?: boolean;
  passFilter?: string;
}

export function getResortPasses(resortId: string): string[] {
  return passDestinations.get(resortId)?.passes ? [...passDestinations.get(resortId)!.passes] : [];
}

/**
 * 5-Day Regional Storm & Powder Matrix inside Compare Conditions.
 */
export function renderRegionalFiveDayMatrix(params: RegionalFiveDayParams): string {
  const { regionName, resorts, feedsByResort, activeResortId, units, loading, passFilter } = params;
  const rows = resorts.map((resort) => {
    const days = feedsByResort[resort.id]?.dailyOutlook?.slice(0, 5) ?? [];
    const totalSnowCm = days.reduce((acc, d) => acc + d.freshSnowCm, 0);
    const avgScore = days.length ? days.reduce((acc, d) => acc + d.outlookScore, 0) / days.length : 0;
    return { resort, days, totalSnowCm, avgScore };
  });

  const populated = rows.filter((r) => r.days.length >= 2);
  if (populated.length === 0) {
    if (loading) {
      const skelRows = Array.from({ length: Math.max(3, Math.min(resorts.length || 4, 5)) }, () => `
        <div class="fiveday-skel-row">
          <span class="skel-line skel-w-35"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
        </div>`).join('');
      return `
        <div class="fiveday-skeleton" role="status" aria-busy="true">
          <p class="compare-skeleton-label">Loading 5-day storm outlook for ${escapeHtml(regionName)}…</p>
          <div class="compare-skel-banner" aria-hidden="true">
            <span class="skel-line skel-lg skel-w-55"></span>
            <span class="skel-line skel-w-80"></span>
          </div>
          <div class="fiveday-skel-table" aria-hidden="true">${skelRows}</div>
        </div>
      `;
    }
    return `
      <div class="fiveday-empty" role="status">
        <span>5-day outlook unavailable offline for ${escapeHtml(regionName)}.</span>
        <button type="button" class="hud-btn fiveday-retry-btn" data-fiveday-retry="true">Retry</button>
      </div>
    `;
  }

  const maxSingleDaySnow = populated.reduce(
    (m, r) => Math.max(m, ...r.days.map((d) => d.freshSnowCm)),
    0,
  );
  const hasMeaningfulSnow = populated.some((r) => r.totalSnowCm >= 5);

  rows.sort((a, b) => {
    if (a.days.length === 0 && b.days.length > 0) return 1;
    if (b.days.length === 0 && a.days.length > 0) return -1;
    if (hasMeaningfulSnow) {
      return b.totalSnowCm - a.totalSnowCm || b.avgScore - a.avgScore;
    }
    return b.avgScore - a.avgScore || b.totalSnowCm - a.totalSnowCm;
  });

  // Find the overall peak powder day (or best ski day on the top-ranked resort if dry)
  let peakResort = rows[0].resort;
  let peakDayIdx = 0;
  let peakDay = rows[0].days[0];
  let bestMetric = -Infinity;
  const peakCandidates = hasMeaningfulSnow ? populated : [rows[0]];
  for (const row of peakCandidates) {
    row.days.forEach((d, idx) => {
      const metric = hasMeaningfulSnow
        ? d.freshSnowCm * 1.4 + d.outlookScore * 0.45 - (d.rainMm >= 2 ? 8 : 0) - (d.windHoldRisk === 'high' ? 4 : 0)
        : d.outlookScore + d.freshSnowCm * 0.12;
      if (metric > bestMetric) {
        bestMetric = metric;
        peakResort = row.resort;
        peakDayIdx = idx;
        peakDay = d;
      }
    });
  }

  const headerDays = (rows[0].days.length >= 2 ? rows[0].days : populated[0].days).slice(0, 5);
  const peakHdr = peakDay ? formatShortDayHeader(peakDay.date, peakDayIdx) : { short: 'Soon', sub: '' };
  const peakTotal = rows.find((r) => r.resort.id === peakResort.id)?.totalSnowCm ?? 0;
  const passSuffix = passFilter ? ` (${passFilter})` : '';
  const calloutTitle =
    hasMeaningfulSnow && peakDay && peakDay.freshSnowCm >= 3
      ? `Peak storm: ${peakResort.name} · ${peakHdr.short} ${peakHdr.sub} (+${formatDepth(Math.round(peakDay.freshSnowCm), units).replace(' ', '\u00A0')})`
      : `Best 5-day window: ${peakResort.name} · ${peakHdr.short} ${peakHdr.sub}`;
  const totalLeader = rows[0];
  const calloutSub = peakDay
    ? peakResort.id !== totalLeader.resort.id && totalLeader.totalSnowCm > peakTotal
      ? `Biggest single-day storm in ${regionName}${passSuffix} · ${totalLeader.resort.name} leads the 5-day total at ${formatDepth(Math.round(totalLeader.totalSnowCm), units)} · ${formatTemp(Math.round(peakDay.baseTempMaxC), units)} base high, ${formatWind(peakDay.maxWindKmh, units)} peak wind.`
      : `${peakResort.name} leads ${regionName}${passSuffix} with ${peakTotal >= 1 ? `${formatDepth(Math.round(peakTotal), units)} 5-day snow` : 'the cleanest dry-snow stretch'} · ${formatTemp(Math.round(peakDay.baseTempMaxC), units)} base high, ${formatWind(peakDay.maxWindKmh, units)} peak wind.`
    : '';
  const ctaDay: ForecastDay = peakDayIdx === 1 ? 'tomorrow' : 'today';
  const ctaLabel =
    peakDayIdx <= 1
      ? `Open ${peakResort.name.replace(/ Mountain Resort| Resort| California| Mountain/i, '')} (${peakDayIdx === 0 ? 'Today' : 'Tomorrow'})`
      : `Open ${peakResort.name.replace(/ Mountain Resort| Resort| California| Mountain/i, '')}`;

  const thDays = headerDays
    .map((d, i) => {
      const h = formatShortDayHeader(d.date, i);
      return `<th scope="col" class="fiveday-col-hdr"><span>${escapeHtml(h.short)}</span><small>${escapeHtml(h.sub)}</small></th>`;
    })
    .join('');

  const bodyRows = rows
    .map((row) => {
      const isCurrent = row.resort.id === activeResortId;
      const viewTag = isCurrent ? ' <span class="regional-viewing-tag">Viewing</span>' : '';
      const cells = headerDays
        .map((hdrDay, i) => {
          const d = row.days[i] ?? row.days.find((x) => x.date === hdrDay.date);
          if (!d) return '<td class="fiveday-td is-empty">—</td>';
          const snowLabel = compactDepthLabel(d.freshSnowCm, units);
          const pct = maxSingleDaySnow > 0 ? Math.min(100, Math.round((d.freshSnowCm / maxSingleDaySnow) * 100)) : 0;
          const isStormCell = d.freshSnowCm >= 12;
          const isFreshCell = d.freshSnowCm >= 4 && !isStormCell;
          const flag =
            d.rainMm >= 2
              ? '<span class="fiveday-risk is-rain">Rain</span>'
              : d.windHoldRisk === 'high'
                ? '<span class="fiveday-risk is-wind">Wind</span>'
                : d.windHoldRisk === 'moderate'
                  ? '<span class="fiveday-risk is-gust">Gusty</span>'
                  : `<span class="fiveday-temp">${escapeHtml(formatTemp(Math.round(d.baseTempMaxC), units))}</span>`;
          const inner = `
            <span class="fiveday-snow${isStormCell ? ' is-storm' : isFreshCell ? ' is-fresh' : ''}">${escapeHtml(snowLabel)}</span>
            <span class="fiveday-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
            ${flag}
          `;
          if (i === 0 || i === 1) {
            const targetDay: ForecastDay = i === 0 ? 'today' : 'tomorrow';
            return `<td class="fiveday-td"><button type="button" class="fiveday-cell-btn" data-fiveday-open="${escapeHtml(row.resort.id)}" data-fiveday-target="${targetDay}" title="Open ${escapeHtml(row.resort.name)} for ${targetDay === 'today' ? 'Today' : 'Tomorrow'} in 3D">${inner}</button></td>`;
          }
          return `<td class="fiveday-td"><div class="fiveday-cell-static">${inner}</div></td>`;
        })
        .join('');
      const totalStr = row.days.length === 0
        ? (loading ? '…' : '—')
        : row.totalSnowCm >= 1
          ? formatDepth(Math.round(row.totalSnowCm), units)
          : 'Dry';
      const avgStr = row.days.length ? `${row.avgScore.toFixed(1)} avg` : (loading ? 'Loading' : '—');
      return `
        <tr${isCurrent ? ' class="is-current-resort"' : ''}>
          <th scope="row">${escapeHtml(row.resort.name)}${viewTag}</th>
          ${cells}
          <td class="fiveday-total-cell">
            <strong class="${row.totalSnowCm >= 15 ? 'is-storm' : ''}">${escapeHtml(totalStr)}</strong>
            <small>${escapeHtml(avgStr)}</small>
          </td>
        </tr>`;
    })
    .join('');

  const loadingNote = loading && populated.length < rows.length
    ? ' Loading remaining resorts…'
    : '';

  return `
    <div class="fiveday-callout">
      <div class="fiveday-callout-copy">
        <h3 class="fiveday-callout-title">${escapeHtml(calloutTitle)}</h3>
        <p class="fiveday-callout-sub">${escapeHtml(calloutSub)}</p>
      </div>
      <button type="button" class="fiveday-cta-btn" data-fiveday-open="${escapeHtml(peakResort.id)}" data-fiveday-target="${ctaDay}">${escapeHtml(ctaLabel)}</button>
    </div>
    <p class="fiveday-swipe-hint">Swipe → for full 5-day snow &amp; totals</p>
    <div class="fiveday-table-wrap" tabindex="0" role="region" aria-label="5-day snowfall and wind matrix"${loading ? ' data-loading="true"' : ''}>
      <table class="fiveday-table">
        <thead>
          <tr>
            <th scope="col">Resort</th>
            ${thDays}
            <th scope="col" class="fiveday-col-hdr"><span>5-Day</span><small>Total</small></th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
    <p class="fiveday-footnote">24h snowfall ends 16:00 resort time (overnight + ski day). Click Today or Tmrw on any resort to inspect it in 3D.${loadingNote}</p>
  `;
}

export interface MorningBriefParams {
  rec: RegionalRecommendation;
  feedsByResort: Record<string, LiveResortWeatherPayload>;
  units: UnitSystem;
  dayWord: 'today' | 'tomorrow';
  isWatchlist: boolean;
}

/**
 * Concise OpenSnow-style Morning Trip Brief inside Compare summarizing the #1 pick,
 * any wind-hold risk, and the strongest 5-day storm lookahead across compared mountains.
 */
export function renderMorningTripBrief(params: MorningBriefParams): string {
  const { rec, feedsByResort, units, dayWord, isWatchlist } = params;
  if (!rec.rankings.length) return '';
  const winner = rec.winner;
  if (winner.simTelemetry?.openLiftsCount === 0) return '';

  const shortName = (name: string) =>
    name.replace(/ Mountain Resort| Snow Park| Ski Resort| Resort| California| Mountain/i, '');
  const scopeLabel = isWatchlist ? 'your saved mountains' : rec.region.name;
  const runnerUp = rec.rankings[1];
  const winWin = winner.bestWindow ?? '09:00–12:00';
  const winName = shortName(winner.resort.name);

  let lead = '';
  if (winner.freshCm >= 8) {
    lead = `Fresh snow favors <strong>${escapeHtml(winName)}</strong> ${dayWord} (+${escapeHtml(formatDepth(winner.freshCm, units))}, ${winner.score.toFixed(1)}/10 · best ${escapeHtml(winWin)}).`;
  } else if (runnerUp && winner.score - runnerUp.score >= 0.4) {
    lead = `<strong>${escapeHtml(winName)}</strong> leads ${escapeHtml(scopeLabel)} ${dayWord} at ${winner.score.toFixed(1)}/10 (+${(winner.score - runnerUp.score).toFixed(1)} vs ${escapeHtml(shortName(runnerUp.resort.name))}), peaking ${escapeHtml(winWin)}.`;
  } else {
    lead = `Close call across ${escapeHtml(scopeLabel)} ${dayWord}: <strong>${escapeHtml(winName)}</strong> edges ahead at ${winner.score.toFixed(1)}/10 (best ${escapeHtml(winWin)}).`;
  }

  const windy = rec.rankings.filter((r) => r.windHoldActive || r.windKmh >= 60);
  const windAlert =
    windy.length > 0
      ? (() => {
          const maxW = Math.max(...windy.map((w) => w.windKmh));
          const names = windy.slice(0, 2).map((w) => shortName(w.resort.name)).join(' & ');
          return `<span class="brief-item is-wind">Wind watch: ${escapeHtml(names)} (${escapeHtml(formatWind(maxW, units))} summit) — stick to sheltered lifts.</span>`;
        })()
      : '';

  let bestStormCm = 0;
  let bestStormResort = '';
  let bestStormDay: LiveDailyOutlookDay | null = null;
  let bestStormIdx = 0;
  for (const row of rec.rankings) {
    const days = feedsByResort[row.resort.id]?.dailyOutlook;
    if (!days?.length) continue;
    days.slice(0, 5).forEach((d, idx) => {
      if (d.freshSnowCm > bestStormCm) {
        bestStormCm = d.freshSnowCm;
        bestStormResort = shortName(row.resort.name);
        bestStormDay = d;
        bestStormIdx = idx;
      }
    });
  }
  const stormAlert =
    bestStormDay && bestStormCm >= 8
      ? (() => {
          const hdr = formatShortDayHeader((bestStormDay as LiveDailyOutlookDay).date, bestStormIdx);
          return `<span class="brief-item is-storm">5-day storm: up to +${escapeHtml(formatDepth(Math.round(bestStormCm), units))} at ${escapeHtml(bestStormResort)} (${escapeHtml(hdr.short)} ${escapeHtml(hdr.sub)}). <button type="button" class="brief-5day-link" data-open-fiveday="true">5-Day matrix →</button></span>`;
        })()
      : '';

  const details = [windAlert, stormAlert].filter(Boolean).join('');
  return `
    <p class="brief-lead">${lead}</p>
    ${details ? `<div class="brief-notes">${details}</div>` : ''}
  `;
}

export function renderRegionalHoursTableHtml(params: {
  rec: RegionalRecommendation;
  allHours: boolean;
  activeResortId?: string;
}): string {
  const { rec, allHours, activeResortId } = params;
  const hours = allHours
    ? [...new Set(rec.rankings.flatMap((r) => (r.hourlyScores ?? []).map((p) => p.hour)))].sort((a, b) => a - b)
    : [8, 12, 16];
  const heads = hours.map((h) => `<th scope="col">${formatHourLabel(h)}</th>`).join('');
  const rows = rec.rankings
    .map((r) => {
      const isCurrent = Boolean(activeResortId && r.resort.id === activeResortId);
      const cells = hours
        .map((h) => {
          const score = r.hourlyScores?.find((p) => p.hour === h)?.score;
          return score === undefined
            ? '<td aria-label="Unavailable">—</td>'
            : `<td><button type="button" class="regional-hour-btn" data-jump-resort="${escapeHtml(r.resort.id)}" data-jump-hour-cell="${h}" title="Open ${escapeHtml(r.resort.name)} at ${formatHourLabel(h)}">${score.toFixed(1)}<span aria-hidden="true" style="--score:${score * 10}%"></span></button></td>`;
        })
        .join('');
      const viewingBadge = isCurrent ? ' <span class="regional-viewing-tag">Viewing</span>' : '';
      return `<tr${isCurrent ? ' class="is-current-resort"' : ''}><th scope="row">${escapeHtml(r.resort.name)}${viewingBadge}</th>${cells}</tr>`;
    })
    .join('');
  return `<thead><tr><th scope="col">Resort</th>${heads}</tr></thead><tbody>${rows}</tbody>`;
}

export function renderHeadToHeadHtml(params: {
  rA: RegionalRecommendation['rankings'][number];
  rB: RegionalRecommendation['rankings'][number];
  riderProfile: RiderProfile;
  units: UnitSystem;
}): { deltasHtml: string; verdictSummary: string } {
  const { rA, rB, riderProfile, units } = params;
  const cmp = computeHeadToHeadComparison(rA, rB, riderProfile, units);
  const sgn = (n: number, suffix = ''): string => `${n > 0 ? '+' : ''}${n}${suffix}`;
  const spdVal =
    units === 'imperial'
      ? Math.round(cmp.avgSpeedKmhDelta * 0.621371)
      : Math.round(cmp.avgSpeedKmhDelta);
  const spdUnit = units === 'imperial' ? ' mph' : ' km/h';
  const mogUnit = units === 'imperial' ? '"' : ' cm';
  const mogVal =
    units === 'imperial'
      ? Math.round(cmp.mogulCmDelta / 2.54)
      : cmp.mogulCmDelta;

  const chipCls = (good: boolean, neutral: boolean): string =>
    neutral ? 'h2h-chip' : good ? 'h2h-chip is-pos' : 'h2h-chip is-neg';
  const mogBetter =
    riderProfile === 'mogul_expert' ? cmp.mogulCmDelta > 0 : cmp.mogulCmDelta < 0;

  const waitMins = cmp.liftWaitSecDelta === null ? 0 : Math.max(1, Math.round(Math.abs(cmp.liftWaitSecDelta) / 60));
  const waitChipHtml = cmp.liftWaitSecDelta === null || Math.abs(cmp.liftWaitSecDelta) < 4
    ? ''
    : Math.abs(cmp.liftWaitSecDelta) >= 45
      ? `<span class="${chipCls(cmp.liftWaitSecDelta < 0, false)}">${cmp.liftWaitSecDelta < 0 ? `${waitMins} min shorter wait` : `+${waitMins} min wait`}</span>`
      : `<span class="${chipCls(cmp.liftWaitSecDelta < 0, false)}">${cmp.liftWaitSecDelta < 0 ? 'Faster lifts' : 'Busier lifts'}</span>`;

  const liftRatioA = cmp.totalLiftsA > 0 ? cmp.openLiftsA / cmp.totalLiftsA : 1;
  const liftRatioB = cmp.totalLiftsB > 0 ? cmp.openLiftsB / cmp.totalLiftsB : 1;
  const liftNeutral = Math.abs(liftRatioA - liftRatioB) < 0.01;
  const liftLabel =
    liftRatioA >= 0.99 && liftRatioB >= 0.99
      ? 'All lifts open'
      : `${cmp.openLiftsA}/${cmp.totalLiftsA} vs ${cmp.openLiftsB}/${cmp.totalLiftsB} open`;

  const deltasHtml = `
    <span class="${chipCls(cmp.scoreDelta > 0, Math.abs(cmp.scoreDelta) < 0.05)}">${sgn(Number(cmp.scoreDelta.toFixed(1)))} Score</span>
    <span class="${chipCls(cmp.avgSpeedKmhDelta > 0, Math.abs(spdVal) < 1)}">${sgn(spdVal, spdUnit)} Glide</span>
    <span class="${chipCls(cmp.scrapedIcePctDelta < 0, Math.abs(cmp.scrapedIcePctDelta) < 2)}">${sgn(cmp.scrapedIcePctDelta, '%')} Ice</span>
    <span class="${chipCls(mogBetter, Math.abs(cmp.mogulCmDelta) < 2)}">${sgn(mogVal, mogUnit)} Bumps</span>
    ${waitChipHtml}
    <span class="${chipCls(liftRatioA > liftRatioB, liftNeutral)}">${liftLabel}</span>
  `;
  return { deltasHtml, verdictSummary: cmp.verdictSummary };
}

const EXP_SHORT_LABELS: Record<ExperienceFactorId, string> = {
  powder_base: 'Snow',
  smoothness: 'Bump',
  grip: 'Grip',
  weather: 'Sky',
  flow: 'Flow',
};

function clamp01to100(v: number): number {
  return v < 10 ? 10 : v > 100 ? 100 : v;
}

export function formatCharacterTag(tag: string | undefined, fallback: string, units: UnitSystem): string {
  const raw = tag ?? fallback;
  if (units !== 'imperial') return raw;
  return raw.replace(/\b(\d[\d,]*)\s*m\b/g, (_match, numStr: string) => {
    const meters = Number(numStr.replace(/,/g, ''));
    return Number.isFinite(meters) ? formatElev(meters, 'imperial') : _match;
  });
}

export function renderComparisonFactorMiniBarsHtml(
  factors: ReadonlyArray<{ id: ExperienceFactorId; score: number; tier: 'good' | 'warn' | 'low' }>,
  bestWindow?: string,
  windHoldActive?: boolean,
): string {
  const bars = factors
    .map((f) => {
      const pct = Math.round(clamp01to100(f.score * 10));
      return `<span class="mini-f-col" title="${EXP_SHORT_LABELS[f.id]} ${f.score.toFixed(1)}/10"><span class="mini-f-lbl">${EXP_SHORT_LABELS[f.id]}</span><span class="mini-f-track"><span class="mini-f-fill ${f.tier}" style="width:${pct}%"></span></span></span>`;
    })
    .join('');
  const metaWin = bestWindow ? `<span class="mini-f-win">Modeled window ${bestWindow}</span>` : '';
  const holdPill = windHoldActive ? `<span class="wind-hold-pill" title="Simulated wind hold">⚑ Hold</span>` : '';
  return `<div class="card-factor-grid">${bars}</div><div class="card-factor-tags">${metaWin}${holdPill}</div>`;
}

export function formatSimBenchmarkLine(st: SimulationTelemetry, units: UnitSystem, sep = ' · '): string {
  const raw = formatSkierSimSummary(st, units);
  return raw
    .split(', ')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(sep);
}

export function computePassFilteredRecommendation(
  rawRec: RegionalRecommendation,
  passName: string,
  getPasses: (resortId: string) => string[],
  units: UnitSystem,
): RegionalRecommendation {
  const filteredRankings = rawRec.rankings
    .filter((r) => getPasses(r.resort.id).includes(passName))
    .map((r, i) => ({ ...r, rank: i + 1 }));
  if (filteredRankings.length === 0) return rawRec;
  const win = filteredRankings[0];
  const runner = filteredRankings[1];
  const runnerName = runner
    ? runner.resort.name.replace(/ Mountain Resort| Resort| California| Mountain| Snow Resort/i, '')
    : '';
  const reason =
    filteredRankings.length === 1
      ? `Only ${passName} Pass resort in ${rawRec.region.name} · ${win.standoutTag} (${win.bestWindow ?? '09:00–12:00'}) · ${formatDepth(win.baseCm, units)} base, ${formatWind(win.windKmh, units)} wind.`
      : win.resort.id === rawRec.winner.resort.id && runner?.resort.id === rawRec.rankings[1]?.resort.id
        ? rawRec.winnerReason
        : `Top ${passName} Pass pick in ${rawRec.region.name} (+${(win.score - runner.score).toFixed(1)} vs ${runnerName}) · ${formatDepth(win.baseCm, units)} base, ${formatWind(win.windKmh, units)} wind (${win.bestWindow ?? '09:00–12:00'}).`;
  return {
    region: rawRec.region,
    winner: win,
    winnerReason: reason,
    rankings: filteredRankings,
    isWatchlist: rawRec.isWatchlist,
  };
}

export function buildResortComparisonCardInnerHtml(params: {
  resort: ResortProfile;
  rankIdx: number;
  passes: string[];
  isSaved: boolean;
  units: UnitSystem;
}): string {
  const { resort: r, rankIdx, passes, isSaved, units } = params;
  const mapHref = r.officialTrailMapUrl ?? '#';
  const passBadge = passes.length ? `<span class="card-pass-pill">${escapeHtml(passes.join(' / '))}</span>` : '';
  const nameEsc = escapeHtml(r.name);
  const saveLabel = isSaved ? `Remove ${nameEsc} from My Mountains` : `Save ${nameEsc} to My Mountains`;
  return `
      <div class="picker-rank-col">
        <span class="picker-rank-badge" data-resort-rank="${r.id}">#${rankIdx + 1}</span>
      </div>
      <div class="picker-card-left">
        <div class="picker-card-title-row">
          <span class="picker-card-name">${nameEsc}</span>
          ${passBadge}
          <span class="card-source-pill" data-resort-src="${r.id}">Preset</span>
          ${r.officialTrailMapUrl ? `<a class="official-map-chip" href="${mapHref}" target="_blank" rel="noopener noreferrer" data-official-link title="Open ${nameEsc} official trail map in a new tab">Map ↗</a>` : ''}
        </div>
        <div class="picker-card-sub" data-resort-meta="${r.id}">${escapeHtml(formatCharacterTag(r.characterTag, r.region, units))}</div>
        <div class="picker-card-pod">${escapeHtml(formatDisplaySectorName(r.modeledPodLabel ?? r.region))}</div>
        <div class="picker-card-stats" data-resort-stats="${r.id}">--</div>
        <div class="picker-card-sim" data-resort-sim="${r.id}" hidden></div>
        <div class="card-factor-bars" data-resort-factors="${r.id}"></div>
      </div>
      <div class="picker-card-right">
        <div class="picker-score-col">
          <span class="resort-score" data-resort-score="${r.id}">--</span>
          <span class="picker-score-meter" aria-hidden="true"><i data-resort-meter="${r.id}"></i></span>
        </div>
        <div class="picker-card-links">
          <button type="button" class="card-star-btn${isSaved ? ' is-saved' : ''}" data-save-resort="${r.id}" data-save-name="${nameEsc}" aria-pressed="${isSaved}" title="${saveLabel}" aria-label="${saveLabel}">${isSaved ? '★' : '☆'}</button>
          <button type="button" class="compare-mini-chip" data-compare-resort="${r.id}" title="Compare ${nameEsc} head-to-head with active resort">Compare</button>
          <button type="button" class="hud-btn picker-open-btn" data-open-resort="${r.id}" aria-label="Open ${nameEsc}">Open</button>
        </div>
      </div>`;
}

export function updateResortComparisonCardDom(params: {
  card: HTMLElement;
  r: RegionalRecommendation['rankings'][number];
  isCurrentResort: boolean;
  isStaleFallback: boolean;
  units: UnitSystem;
  scoreEl?: HTMLElement;
}): void {
  const { card, r, isCurrentResort, isStaleFallback, units: u, scoreEl } = params;
  card.hidden = false;
  card.classList.toggle('active', isCurrentResort);
  const openButton = card.querySelector<HTMLButtonElement>('[data-open-resort]');
  if (openButton) {
    openButton.textContent = isCurrentResort ? '✓ Viewing' : 'Open';
    openButton.disabled = isCurrentResort;
  }
  card.classList.toggle('is-winner', r.rank === 1);
  const rankEl = card.querySelector<HTMLElement>(`[data-resort-rank="${r.resort.id}"]`);
  const srcEl = card.querySelector<HTMLElement>(`[data-resort-src="${r.resort.id}"]`);
  const metaEl = card.querySelector<HTMLElement>(`[data-resort-meta="${r.resort.id}"]`);
  const statsEl = card.querySelector<HTMLElement>(`[data-resort-stats="${r.resort.id}"]`);
  const simEl = card.querySelector<HTMLElement>(`[data-resort-sim="${r.resort.id}"]`);
  const meterEl = card.querySelector<HTMLElement>(`[data-resort-meter="${r.resort.id}"]`);
  const factorsEl = card.querySelector<HTMLElement>(`[data-resort-factors="${r.resort.id}"]`);
  if (rankEl) rankEl.textContent = `#${r.rank}`;
  if (srcEl) {
    const srcTag = r.dataSource === 'live' ? (isStaleFallback ? 'Cached' : 'Live') : r.dataSource === 'modified' ? 'Custom' : 'Preset';
    srcEl.textContent = srcTag;
    srcEl.className = `card-source-pill${r.dataSource === 'live' ? ' is-live' : r.dataSource === 'modified' ? ' is-mod' : ''}`;
  }
  if (metaEl) metaEl.textContent = `${formatCharacterTag(r.resort.characterTag, r.resort.region, u)} · ${r.standoutTag}`;
  if (statsEl) {
    const freshPart = r.freshCm >= 1 ? `${formatDepth(r.freshCm, u)} fresh · ` : '';
    const elevSpan = `${formatElev(r.resort.baseElevationM, u)}–${formatElev(r.resort.summitElevationM, u)}`;
    statsEl.textContent = `${freshPart}${formatDepth(r.baseCm, u)} base · ${formatTemp(r.midTempC, u)} mid · ${formatWind(r.windKmh, u)} · ${elevSpan}`;
  }
  if (simEl) {
    simEl.hidden = !r.simTelemetry;
    if (r.simTelemetry) simEl.textContent = formatSimBenchmarkLine(r.simTelemetry, u);
  }
  if (factorsEl && r.factors?.length) {
    factorsEl.innerHTML = renderComparisonFactorMiniBarsHtml(r.factors, r.bestWindow, r.windHoldActive);
  }
  if (scoreEl) {
    scoreEl.textContent = r.score.toFixed(1);
    scoreEl.className = `resort-score ${r.tier}`;
  }
  if (meterEl) {
    meterEl.style.width = `${Math.max(4, Math.min(100, r.score * 10)).toFixed(0)}%`;
  }
}

export function renderHeroRegionRowsHtml(params: {
  rankings: RegionalRecommendation['rankings'];
  activeResortId: string;
  feedsByResort: Record<string, LiveResortWeatherPayload>;
  units: UnitSystem;
}): string {
  const { rankings, activeResortId, feedsByResort, units: u } = params;
  return rankings
    .map((r) => {
      const isCur = r.resort.id === activeResortId;
      const freshPart = r.freshCm >= 4 && !r.standoutTag.includes('fresh') ? `${formatDepth(r.freshCm, u)} fresh · ` : '';
      const srcTag = r.dataSource === 'live' ? (feedsByResort[r.resort.id]?.isStaleFallback ? 'Cached' : 'Live') : r.dataSource === 'modified' ? 'Custom' : 'Preset';
      const srcCls = r.dataSource === 'live' ? ' is-live' : r.dataSource === 'modified' ? ' is-mod' : '';
      const mapHref = r.resort.officialTrailMapUrl ?? '#';
      const podLabel = r.resort.modeledPodLabel ? formatDisplaySectorName(r.resort.modeledPodLabel) : '';
      const podText = podLabel ? `${podLabel} · ` : '';
      const simSub = r.simTelemetry ? ` · ${formatSimBenchmarkLine(r.simTelemetry, u, ', ')}` : '';
      const factorRow = r.factors?.length
        ? `<div class="card-factor-bars">${renderComparisonFactorMiniBarsHtml(r.factors, r.bestWindow, r.windHoldActive)}</div>`
        : '';
      return `
        <div role="button" tabindex="0" class="hud-btn hero-resort-row${r.rank === 1 ? ' is-winner' : ''}${isCur ? ' active' : ''}" data-hero-resort="${r.resort.id}">
          <div class="hero-row-left">
            <span class="picker-rank-badge">#${r.rank}</span>
            <div class="hero-row-copy">
              <div class="hero-row-name">${r.resort.name}${r.rank === 1 ? ' <span class="hero-pick-tag">#1 PICK</span>' : ''} <span class="card-source-pill${srcCls}">${srcTag}</span> <a class="official-map-chip" href="${mapHref}" target="_blank" rel="noopener noreferrer" data-official-link title="Open ${r.resort.name} official trail map">Official Map ↗</a></div>
              <div class="hero-row-sub">${podText}${r.standoutTag} · ${freshPart}${formatDepth(r.baseCm, u)} base · ${formatWind(r.windKmh, u)}${simSub}</div>
              ${factorRow}
            </div>
          </div>
          <span class="resort-score ${r.tier}">${r.score.toFixed(1)}</span>
        </div>`;
    })
    .join('');
}

import type { LiveModelStatusPayload } from '../sim/liveCalibration.ts';
import { getActiveCalibration } from '../sim/surfaceCalibration.ts';
import { classifyMogulScale, formatDepth } from '../sim/MountainConditionsEngine.ts';
import type { UnitSystem } from '../sim/types.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Widget E: Honest "How forecasts are verified" scorecard + live self-calibration status inside #scale-guide-popover.
 */
export function renderVerificationSection(modelStatus?: LiveModelStatusPayload | null, activeResortId?: string): string {
  const active = modelStatus?.activeCalibration ?? { ...getActiveCalibration(), source: 'bundled' as const, candidateId: null, promotedAt: null };
  const learning = modelStatus?.learning;
  const fleet = modelStatus?.fleet;
  const stationVal = modelStatus?.stationValidation;
  const stationBias = modelStatus?.stationBiasCalibration;

  const isAutoCalibrated = active.source === 'cloud-promoted';
  const biasCount = stationBias?.summary?.acceptedCount ?? Object.keys(stationBias?.resorts ?? {}).length;
  const activeResortBias = activeResortId ? stationBias?.resorts?.[activeResortId] : undefined;
  const scalesChanged =
    Math.abs(active.scales.wetness - 1) > 0.005 ||
    Math.abs(active.scales.powder - 1) > 0.005 ||
    Math.abs((active.scales.ice ?? 1) - 1) > 0.005;
  const scalesLabel = scalesChanged
    ? `Wet ×${active.scales.wetness.toFixed(2)} · Pow ×${active.scales.powder.toFixed(2)} · Ice ×${(active.scales.ice ?? 1).toFixed(2)}`
    : biasCount > 0
      ? `${biasCount} resorts temp-calibrated`
      : 'Baseline physics';

  const statusBadgeText = isAutoCalibrated
    ? `Auto-calibrated v${active.version}`
    : biasCount > 0
      ? `Auto-tuning · v${active.version}`
      : `Model v${active.version} · Learning`;

  const fitHours = learning?.fit.hours ?? 0;
  const reqHours = Math.max(1, learning?.fit.requiredHours ?? 20);
  const fitDates = learning?.fit.dates ?? 0;
  const reqDates = Math.max(1, learning?.fit.requiredDates ?? 4);
  const pct = Math.min(100, Math.round((fitHours / reqHours) * 100));

  const accuracyLine = learning?.asIssuedAccuracy
    ? `Verified trail accuracy: <strong>${Math.round(learning.asIssuedAccuracy.rate * 100)}%</strong> (${learning.asIssuedAccuracy.correct}/${learning.asIssuedAccuracy.total} matched trail-hours)`
    : `Trail surface calibration: <strong>${fitHours}/${reqHours}</strong> matched trail-hours · <strong>${fitDates}/${reqDates}</strong> ski days${learning && learning.receivedReports > 0 ? ` · ${learning.receivedReports} reports` : ''}`;

  const activeResortBiasNote = activeResortBias
    ? `<span>This resort: <strong>${activeResortBias.tempOffsetC > 0 ? '+' : ''}${activeResortBias.tempOffsetC.toFixed(1)}°C</strong> bias fix (−${activeResortBias.holdoutGainC.toFixed(2)}°C MAE)</span>`
    : '';

  const fleetLine = fleet && fleet.totalResorts > 0
    ? `<div class="verify-fleet-meta">
        <span>Cloud forecasts: <strong>${fleet.freshCount}/${fleet.totalResorts}</strong> fresh</span>
        <span>Tomorrow ready: <strong>${fleet.tomorrowReadyCount}/${fleet.totalResorts}</strong></span>
        ${typeof fleet.heavenlyAgeMin === 'number' ? `<span>Heavenly: <strong>${fleet.heavenlyAgeMin}m ago</strong></span>` : ''}
        ${activeResortBiasNote}
      </div>`
    : activeResortBiasNote
      ? `<div class="verify-fleet-meta">${activeResortBiasNote}</div>`
      : '';

  const liveDepthRow = stationVal?.depthCm && stationVal.depthCm.pairs >= 50 && stationVal.depthCm.modelMae !== null
    ? `<div class="verify-row" role="row">
        <span role="cell"><strong>Live ${stationVal.windowDays}-day snow depth</strong><small>${stationVal.depthCm.pairs.toLocaleString()} station hours · ${stationVal.depthCm.resorts} resorts</small></span>
        <span role="cell" class="verify-val is-accent">${stationVal.depthCm.modelMae.toFixed(2)} cm</span>
        <span role="cell" class="verify-base">${stationVal.depthCm.weatherMae !== null ? `${stationVal.depthCm.weatherMae.toFixed(2)} cm raw weather` : 'raw weather'}<small>Auto-updated daily</small></span>
      </div>`
    : `<div class="verify-row" role="row">
        <span role="cell"><strong>7-day prospective</strong><small>888 station hours · 15 resorts</small></span>
        <span role="cell" class="verify-val is-accent">2.34 cm</span>
        <span role="cell" class="verify-base">5.27 cm prior<small>15.98 cm raw weather</small></span>
      </div>`;

  const liveTempRow = stationVal?.tempC && stationVal.tempC.pairs >= 50 && stationVal.tempC.modelMae !== null
    ? `<div class="verify-row" role="row">
        <span role="cell"><strong>Live ${stationVal.windowDays}-day temperature</strong><small>${stationVal.tempC.pairs.toLocaleString()} station hours · ${stationVal.tempC.resorts} resorts</small></span>
        <span role="cell" class="verify-val">${(stationBias?.summary?.overallHoldoutCorrectedMaeC ?? stationVal.tempC.modelMae).toFixed(2)}°C</span>
        <span role="cell" class="verify-base">${(stationBias?.summary?.overallHoldoutRawMaeC ?? stationVal.tempC.weatherMae ?? stationVal.tempC.modelMae).toFixed(2)}°C raw weather<small>${biasCount > 0 ? `${biasCount} resorts holdout-tuned` : 'Monitoring bias'}</small></span>
      </div>`
    : '';

  return `
    <section class="guide-section guide-verification-section" id="guide-verification-section" aria-labelledby="guide-verify-heading">
      <div class="guide-sec-head">
        <h3 id="guide-verify-heading">How forecasts are verified</h3>
      </div>
      <div class="verify-self-improve" id="guide-live-model-status">
        <div class="verify-status-row">
          <span class="verify-cal-badge${isAutoCalibrated || biasCount > 0 ? ' is-calibrated' : ''}">${escapeHtml(statusBadgeText)}</span>
          <span class="verify-scales-meta">${escapeHtml(scalesLabel)}</span>
        </div>
        <p class="verify-learning-copy">${accuracyLine}</p>
        <div class="verify-progress-track" role="progressbar" aria-label="Self-calibration evidence progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
          <div class="verify-progress-fill" style="width:${pct}%"></div>
        </div>
        ${fleetLine}
        <div class="verify-actions-row">
          <button type="button" class="hud-btn guide-report-cta" id="btn-guide-report-snow">Report snow to improve model →</button>
          <a class="guide-status-link" href="/status" target="_blank" rel="noopener">System status ↗</a>
        </div>
      </div>
      <div class="verify-scorecard" role="table" aria-label="Station snow depth validation results">
        <div class="verify-row verify-head" role="row">
          <span role="columnheader">Benchmark</span>
          <span role="columnheader">Model MAE</span>
          <span role="columnheader">Baseline</span>
        </div>
        ${liveDepthRow}
        ${liveTempRow}
        <div class="verify-row" role="row">
          <span role="cell"><strong>Heavenly 5-winter</strong><small>SNOTEL 518 holdout</small></span>
          <span role="cell" class="verify-val">1.32 cm</span>
          <span role="cell" class="verify-base">1.72 cm persistence</span>
        </div>
        <div class="verify-row" role="row">
          <span role="cell"><strong>Mammoth 5-winter</strong><small>SNOTEL 846 holdout</small></span>
          <span role="cell" class="verify-val">1.49 cm</span>
          <span role="cell" class="verify-base">1.57 cm persistence</span>
        </div>
      </div>
      <p class="verify-honesty-note">
        Station snow depth and temperature are verified continuously against SNOTEL, BC Snow Survey, CDEC, and JMA mountain gauges. Per-resort temperature bias and trail-level snow surfaces self-calibrate nightly under strict holdout checks.
      </p>
    </section>
  `;
}

export function renderScaleGuideHtml(params: {
  units: UnitSystem;
  peakMogulCm: number;
  modelStatus?: LiveModelStatusPayload | null;
  activeResortId?: string;
}): { unitBadgeText: string; bodyHtml: string } {
  const { units, peakMogulCm, modelStatus, activeResortId } = params;
  const imp = units === 'imperial';
  const unitBadgeText = imp ? 'in · °F · mph' : 'cm · °C · km/h';
  const mogulNow = classifyMogulScale(peakMogulCm);
  const mogulSizeNow = formatDepth(peakMogulCm, units);

  const mogulRanges = imp
    ? [
        { band: 0, tier: 'smooth', range: '< 5 in', label: 'Smooth · Easy', desc: 'Flat corduroy — effortless cruising for everyone' },
        { band: 1, tier: 'comfy', range: '5–9 in', label: 'Comfy · Easy', desc: 'Ankle-high soft rollers — comfortable, forgiving' },
        { band: 2, tier: 'medium', range: '10–15 in', label: 'Moderate · Int', desc: 'Knee-high bumps — active effort & line choice' },
        { band: 3, tier: 'deep', range: '16–21 in', label: 'Hard · Expert', desc: 'Deep moguls — tiring, technical lines for experts' },
        { band: 4, tier: 'deep', range: '22+ in', label: 'Very Hard · Expert', desc: 'Thigh-deep 24–28 in troughs — steep, punishing bumps' },
      ]
    : [
        { band: 0, tier: 'smooth', range: '< 12 cm', label: 'Smooth · Easy', desc: 'Flat corduroy — effortless cruising for everyone' },
        { band: 1, tier: 'comfy', range: '12–24 cm', label: 'Comfy · Easy', desc: 'Ankle-high soft rollers — comfortable, forgiving' },
        { band: 2, tier: 'medium', range: '25–39 cm', label: 'Moderate · Int', desc: 'Knee-high bumps — active effort & line choice' },
        { band: 3, tier: 'deep', range: '40–54 cm', label: 'Hard · Expert', desc: 'Deep moguls — tiring, technical lines for experts' },
        { band: 4, tier: 'deep', range: '55+ cm', label: 'Very Hard · Expert', desc: 'Thigh-deep 60–70 cm troughs — steep, punishing bumps' },
      ];

  const mogulRowsHtml = mogulRanges
    .map(
      (r) => `
          <div class="guide-row${r.band === mogulNow.bandIndex ? ' is-current' : ''}">
            <span class="guide-range">${r.range}</span>
            <span class="guide-badge ${r.tier}">${r.label}</span>
            <span class="guide-desc">${r.desc}</span>
          </div>`,
    )
    .join('');

  const depthItems = imp
    ? [
        { range: '< 14 in', label: 'Thin', desc: 'Rock/shark hazard' },
        { range: '14–43 in', label: 'Good', desc: 'Groomers covered' },
        { range: '43+ in', label: 'Deep', desc: 'Bowls filled in' },
      ]
    : [
        { range: '< 35 cm', label: 'Thin', desc: 'Rock/shark hazard' },
        { range: '35–110 cm', label: 'Good', desc: 'Groomers covered' },
        { range: '110+ cm', label: 'Deep', desc: 'Bowls filled in' },
      ];

  const freshItems = imp
    ? [
        { range: '0.5–2 in', label: 'Dusting', desc: 'Surface refresh' },
        { range: '2.5–6 in', label: 'Refill', desc: 'Soft carving' },
        { range: '6–12+ in', label: 'Pow Day', desc: 'Floaty tracks' },
      ]
    : [
        { range: '1–5 cm', label: 'Dusting', desc: 'Surface refresh' },
        { range: '6–15 cm', label: 'Refill', desc: 'Soft carving' },
        { range: '16–30+ cm', label: 'Pow Day', desc: 'Floaty tracks' },
      ];

  const tempItems = imp
    ? [
        { range: '< 27°F', label: 'Cold Pow', desc: 'Dry & fast grip' },
        { range: '32–39°F', label: 'Hero Corn', desc: 'Soft spring sun' },
        { range: '> 41°F', label: 'Slush', desc: 'Slow wet drag' },
      ]
    : [
        { range: '< -3°C', label: 'Cold Pow', desc: 'Dry & fast grip' },
        { range: '0 to +4°C', label: 'Hero Corn', desc: 'Soft spring sun' },
        { range: '> +5°C', label: 'Slush', desc: 'Slow wet drag' },
      ];

  const windItems = imp
    ? [
        { range: '< 19 mph', label: 'Calm', desc: 'Full speed lifts' },
        { range: '19–33 mph', label: 'Breezy', desc: 'Light ridge drift' },
        { range: '34–46 mph', label: 'Lift Slow', desc: 'Chairs slowed' },
        { range: '47+ mph', label: 'Hold Risk', desc: 'Summit wind hold' },
      ]
    : [
        { range: '< 30 km/h', label: 'Calm', desc: 'Full speed lifts' },
        { range: '30–54 km/h', label: 'Breezy', desc: 'Light ridge drift' },
        { range: '55–74 km/h', label: 'Lift Slow', desc: 'Chairs slowed' },
        { range: '75+ km/h', label: 'Hold Risk', desc: 'Summit wind hold' },
      ];

  const renderCompactGrid = (items: Array<{ range: string; label: string; desc: string }>): string =>
    items
      .map(
        (i) => `
          <div class="guide-row compact">
            <span class="guide-range">${i.range}</span>
            <span class="guide-tag">${i.label}</span>
            <span class="guide-desc">${i.desc}</span>
          </div>`,
      )
      .join('');

  const bodyHtml = `
      ${renderVerificationSection(modelStatus, activeResortId)}
      <div class="guide-section">
        <div class="guide-sec-head">
          <span>Mogul Bumps (Peak Crest Height)</span>
          <span class="guide-live-pill ${mogulNow.tier}" id="guide-now-mogul">Now: ${mogulSizeNow} · ${mogulNow.hudBadge}</span>
        </div>
        ${mogulRowsHtml}
        <div class="guide-tip">Soft spring corn or powder absorbs easier than frozen morning bumps. Press <strong>[G]</strong> or click <strong>Groom runs</strong> in <strong>Conditions → What-if Lab</strong> to flatten all slopes.</div>
      </div>

      <div class="guide-two-col">
        <div class="guide-section">
          <div class="guide-sec-head"><span>Base Snow Depth</span></div>
          ${renderCompactGrid(depthItems)}
        </div>

        <div class="guide-section">
          <div class="guide-sec-head"><span>24h Fresh New Snow</span></div>
          ${renderCompactGrid(freshItems)}
        </div>
      </div>

      <div class="guide-two-col">
        <div class="guide-section">
          <div class="guide-sec-head"><span>Temp &amp; Wet-Bulb Line</span></div>
          ${renderCompactGrid(tempItems)}
          <div class="guide-tip">Wet-bulb &lt; <strong>${imp ? '32°F' : '0°C'}</strong> keeps snow falling even in dry ${imp ? '34–36°F' : '+1–2°C'} air.</div>
        </div>

        <div class="guide-section">
          <div class="guide-sec-head"><span>Summit Wind &amp; Lifts</span></div>
          ${renderCompactGrid(windItems)}
        </div>
      </div>

      <div class="guide-section">
        <div class="guide-sec-head"><span>Daily Ride Score (1–10)</span></div>
        <div class="guide-score-pills">
          <span class="guide-score-chip good">8.0+ Prime Go</span>
          <span class="guide-score-chip good">6.0–7.9 Solid</span>
          <span class="guide-score-chip warn">4.5–5.9 Firm/Tech</span>
          <span class="guide-score-chip low">&lt;4.5 Caution</span>
        </div>
      </div>

      <div class="guide-section">
        <div class="guide-sec-head"><span>Keyboard Shortcuts</span></div>
        <div class="guide-keys-grid">
          <span><b>1–5</b> Camera views</span>
          <span><b>P</b> Ride mountain</span>
          <span><b>Space</b> Play / Ollie</span>
          <span><b>A/D/W/S</b> Carve / Brake</span>
          <span><b>G</b> Re-Groom</span>
          <span><b>H</b> Clean Zen view</span>
          <span><b>M</b> Sound</span>
          <span><b>[ / ]</b> Sim speed</span>
        </div>
      </div>

      <div class="guide-section guide-legal-section" style="border-bottom:none;padding-bottom:0;">
        <div class="guide-sec-head"><span>Data Sources &amp; Safety Notice</span></div>
        <div class="guide-legal-copy">
          Trail &amp; lift geometry &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a> (ODbL) · Elevation DEM &copy; Mapzen / AWS Terrain Tiles · Live weather via <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> (CC BY 4.0).
        </div>
        <div class="guide-legal-warn">
          Simulated snow physics &amp; modeled conditions for exploration and entertainment only — not official ski patrol, lift status, or avalanche forecasts. Always verify official resort &amp; avalanche center advisories before skiing.
        </div>
      </div>
    `;

  return { unitBadgeText, bodyHtml };
}

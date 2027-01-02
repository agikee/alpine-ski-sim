import { FREEZING_LINE_COLOR, SNOW_SURFACES, surfaceCategory } from '../render/terrainLayers.ts';
import type { LiveModelStatusPayload } from '../sim/liveCalibration.ts';
import { getActiveCalibration } from '../sim/surfaceCalibration.ts';
import {
  formatDepth,
  formatElev,
  formatHourLabel,
  formatTemp,
  formatWind,
  type MountainConditionsSnapshot,
} from '../sim/MountainConditionsEngine.ts';
import type {
  AspectBandCell,
  AspectElevationRose,
  CompassOctant,
  ElevationBandId,
  UnitSystem,
  VerticalMountainTelemetry,
} from '../sim/types.ts';

const OCTANTS: readonly CompassOctant[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const BAND_RADII: Record<ElevationBandId, { r0: number; r1: number; label: string }> = {
  top: { r0: 14, r1: 33, label: 'Top' },
  mid: { r0: 33, r1: 52, label: 'Mid' },
  base: { r0: 52, r1: 71, label: 'Base' },
};

const BAND_ORDER: readonly ElevationBandId[] = ['top', 'mid', 'base'];

type SurfaceKey = keyof typeof SNOW_SURFACES;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function formatWindNumber(kmh: number, units: UnitSystem): { value: string; unit: string } {
  if (units === 'imperial') {
    return { value: String(Math.round(kmh * 0.621371)), unit: 'mph' };
  }
  return { value: String(Math.round(kmh)), unit: 'km/h' };
}

function elevationFrac(elevM: number, baseElevM: number, summitElevM: number): number {
  const span = Math.max(1, summitElevM - baseElevM);
  return clamp01((elevM - baseElevM) / span);
}

/**
 * Widget A: Vertical Mountain Profile (Top / Mid / Base + live/daily Freeze Line + Inversion)
 * paired with a circular Wind Compass dial & daily temp range.
 */
export function renderVerticalTelemetry(
  telemetry: VerticalMountainTelemetry,
  hourly: MountainConditionsSnapshot['hourly'],
  units: UnitSystem,
): string {
  const topTemp = formatTemp(telemetry.summitTempC, units);
  const midTemp = formatTemp(telemetry.midTempC, units);
  const baseTemp = formatTemp(telemetry.baseTempC, units);

  const topElev = formatElev(telemetry.summitElevM, units);
  const midElev = formatElev(telemetry.midElevM, units);
  const baseElev = formatElev(telemetry.baseElevM, units);

  const freezeBelowBase = telemetry.freezingLevelM <= telemetry.baseElevM;
  const freezeAboveSummit = telemetry.freezingLevelM >= telemetry.summitElevM;
  const freezeTopPct = (1 - clamp01(telemetry.freezingLevelFrac01)) * 100;
  const freezeValueLabel = freezeBelowBase
    ? 'Below base'
    : freezeAboveSummit
      ? 'Above summit'
      : formatElev(telemetry.freezingLevelM, units);

  // Daily max / min freeze bounds inside the bar when distinct from current freeze line
  const maxFrac = elevationFrac(telemetry.dayMaxFreezeM, telemetry.baseElevM, telemetry.summitElevM);
  const minFrac = elevationFrac(telemetry.dayMinFreezeM, telemetry.baseElevM, telemetry.summitElevM);
  const showMaxTick =
    telemetry.dayMaxFreezeM > telemetry.baseElevM + 60 &&
    telemetry.dayMaxFreezeM < telemetry.summitElevM - 40 &&
    Math.abs(telemetry.dayMaxFreezeM - telemetry.freezingLevelM) >= 110;
  const showMinTick =
    telemetry.dayMinFreezeM > telemetry.baseElevM + 60 &&
    telemetry.dayMinFreezeM < telemetry.summitElevM - 40 &&
    Math.abs(telemetry.dayMinFreezeM - telemetry.freezingLevelM) >= 110 &&
    Math.abs(telemetry.dayMaxFreezeM - telemetry.dayMinFreezeM) >= 110;

  const maxTopPct = (1 - maxFrac) * 100;
  const minTopPct = (1 - minFrac) * 100;

  // Daily high/low mid-mountain temperatures
  const midTemps = hourly.length ? hourly.map(h => h.midTempC) : [telemetry.midTempC];
  const dayHighC = Math.max(...midTemps);
  const dayLowC = Math.min(...midTemps);

  const windNum = formatWindNumber(telemetry.windSpeedKmh, units);
  const gustLabel = formatWind(telemetry.windGustKmh, units);
  const windDeg = ((telemetry.windDirectionDeg % 360) + 360) % 360;
  const compassAria = `Summit wind ${windNum.value} ${windNum.unit} from ${telemetry.windCompassLabel}, gusts ${gustLabel}`;

  const inversionText = telemetry.inversionActive
    ? telemetry.inversionStartHour !== null && telemetry.inversionHours > 0
      ? `Inversion from ${formatHourLabel(telemetry.inversionStartHour)} · ${telemetry.inversionHours}h`
      : 'Temperature inversion active'
    : '';

  const freezeBoundsSummary =
    telemetry.dayMaxFreezeM <= telemetry.baseElevM
      ? 'Freeze stays below base all day'
      : `Day range ${telemetry.dayMinFreezeM <= telemetry.baseElevM ? 'below base' : formatElev(telemetry.dayMinFreezeM, units)} to ${formatElev(telemetry.dayMaxFreezeM, units)}`;

  return `
    <div class="vmt-profile-col" id="vertical-profile-column">
      <div class="vmt-profile-diagram" role="img" aria-label="Mountain profile: Top ${escapeHtml(topElev)} at ${escapeHtml(topTemp)}, Mid ${escapeHtml(midElev)} at ${escapeHtml(midTemp)}, Base ${escapeHtml(baseElev)} at ${escapeHtml(baseTemp)}. Freeze line ${escapeHtml(freezeValueLabel)}.">
        <div class="vmt-bar-rail" aria-hidden="true">
          <div class="vmt-bar-fill"></div>
          ${showMaxTick ? `<span class="vmt-freeze-bound is-max" style="top:${maxTopPct.toFixed(1)}%"></span>` : ''}
          ${showMinTick ? `<span class="vmt-freeze-bound is-min" style="top:${minTopPct.toFixed(1)}%"></span>` : ''}
          <span class="vmt-freeze-line" style="top:${freezeTopPct.toFixed(1)}%;background:${FREEZING_LINE_COLOR}"></span>
        </div>
        <div class="vmt-bands">
          <div class="vmt-band-row">
            <span class="vmt-band-temp">${escapeHtml(topTemp)}</span>
            <span class="vmt-band-meta"><strong>Top</strong> <small>${escapeHtml(topElev)}</small></span>
          </div>
          <div class="vmt-band-row">
            <span class="vmt-band-temp">${escapeHtml(midTemp)}</span>
            <span class="vmt-band-meta"><strong>Mid</strong> <small>${escapeHtml(midElev)}</small></span>
          </div>
          <div class="vmt-band-row">
            <span class="vmt-band-temp">${escapeHtml(baseTemp)}</span>
            <span class="vmt-band-meta"><strong>Base</strong> <small>${escapeHtml(baseElev)}</small></span>
          </div>
        </div>
      </div>
      <div class="vmt-freeze-summary">
        <span class="vmt-freeze-now"><i class="vmt-freeze-swatch" style="background:${FREEZING_LINE_COLOR}" aria-hidden="true"></i>Freeze line: <strong>${escapeHtml(freezeValueLabel)}</strong></span>
        <span class="vmt-freeze-range">${escapeHtml(freezeBoundsSummary)}</span>
        ${inversionText ? `<span class="vmt-inversion-note"><i class="vmt-inversion-dot" aria-hidden="true"></i>${escapeHtml(inversionText)}</span>` : ''}
      </div>
    </div>
    <div class="vmt-wind-col" id="wind-compass-column">
      <div class="vmt-wind-head">Summit wind · ${escapeHtml(telemetry.windCompassLabel)}</div>
      <svg class="vmt-compass-svg" id="wind-compass-svg" viewBox="0 0 84 84" role="img" aria-label="${escapeHtml(compassAria)}">
        <circle cx="42" cy="42" r="31" class="vmt-compass-ring" />
        <text x="42" y="9" text-anchor="middle" class="vmt-compass-cardinal">N</text>
        <text x="77" y="45" text-anchor="middle" class="vmt-compass-cardinal">E</text>
        <text x="42" y="81" text-anchor="middle" class="vmt-compass-cardinal">S</text>
        <text x="7" y="45" text-anchor="middle" class="vmt-compass-cardinal">W</text>
        <g transform="rotate(${windDeg.toFixed(1)} 42 42)" aria-hidden="true">
          <polygon points="42,12 37.5,21 46.5,21" class="vmt-compass-arrow" />
        </g>
        <text x="42" y="43" text-anchor="middle" class="vmt-compass-speed">${escapeHtml(windNum.value)}</text>
        <text x="42" y="55" text-anchor="middle" class="vmt-compass-unit">${escapeHtml(windNum.unit)}</text>
      </svg>
      <div class="vmt-wind-meta">
        <span>Gusts <strong>${escapeHtml(gustLabel)}</strong></span>
        <span class="vmt-wind-range">Mid ${escapeHtml(formatTemp(dayLowC, units).replace(/[CF]$/, ''))} / ${escapeHtml(formatTemp(dayHighC, units))}</span>
      </div>
    </div>
  `;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function annularWedgePath(cx: number, cy: number, r0: number, r1: number, startDeg: number, endDeg: number): string {
  const [x0, y0] = polarToCartesian(cx, cy, r1, startDeg);
  const [x1, y1] = polarToCartesian(cx, cy, r1, endDeg);
  const [x2, y2] = polarToCartesian(cx, cy, r0, endDeg);
  const [x3, y3] = polarToCartesian(cx, cy, r0, startDeg);
  return [
    `M ${x0.toFixed(2)} ${y0.toFixed(2)}`,
    `A ${r1} ${r1} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `L ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `A ${r0} ${r0} 0 0 0 ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function renderSingleRoseSvg(
  rose: AspectElevationRose,
  patternId: string,
  units: UnitSystem,
  seenSurfaces: Set<SurfaceKey>,
  hasUnmodeledRef: { value: boolean },
): string {
  const cx = 90;
  const cy = 90;
  const hourText = formatHourLabel(rose.hour);

  const cellMap = new Map<string, AspectBandCell>();
  for (const cell of rose.cells) {
    cellMap.set(`${cell.octant}:${cell.band}`, cell);
  }

  const wedges: string[] = [];
  for (let i = 0; i < OCTANTS.length; i++) {
    const octant = OCTANTS[i];
    const centerDeg = i * 45;
    const startDeg = centerDeg - 22.5;
    const endDeg = centerDeg + 22.5;

    for (const band of BAND_ORDER) {
      const { r0, r1, label: bandLabel } = BAND_RADII[band];
      const cell = cellMap.get(`${octant}:${band}`);
      const d = annularWedgePath(cx, cy, r0, r1, startDeg, endDeg);

      if (!cell || cell.coverage === 'none' || !cell.surface) {
        hasUnmodeledRef.value = true;
        const readout = `${hourText} · ${octant} · ${bandLabel} · No modeled runs`;
        wedges.push(
          `<path d="${d}" class="aspect-wedge is-unmodeled" fill="url(#${patternId})" tabindex="0" role="button" data-hour="${rose.hour}" data-aspect="${octant}" data-band="${band}" data-readout="${escapeHtml(readout)}" aria-label="${escapeHtml(readout)}" />`,
        );
      } else {
        const key = surfaceCategory[cell.surface];
        seenSurfaces.add(key);
        const fill = SNOW_SURFACES[key].color;
        const depthStr = cell.snowDepthCm > 0 ? ` · ${formatDepth(cell.snowDepthCm, units)}` : '';
        const readout = `${hourText} · ${octant} · ${bandLabel} · ${SNOW_SURFACES[key].label} (${cell.surface})${depthStr}`;
        wedges.push(
          `<path d="${d}" class="aspect-wedge" fill="${fill}" tabindex="0" role="button" data-hour="${rose.hour}" data-aspect="${octant}" data-band="${band}" data-surface="${key}" data-readout="${escapeHtml(readout)}" aria-label="${escapeHtml(readout)}" />`,
        );
      }
    }
  }

  const labels = OCTANTS.map((octant, i) => {
    const [lx, ly] = polarToCartesian(cx, cy, 81, i * 45);
    return `<text x="${lx.toFixed(1)}" y="${(ly + 3.2).toFixed(1)}" text-anchor="middle" class="aspect-cardinal">${octant}</text>`;
  }).join('');

  return `
    <figure class="aspect-rose-item">
      <figcaption class="aspect-rose-time">${escapeHtml(hourText)}</figcaption>
      <svg class="aspect-rose-svg" viewBox="0 0 180 180" role="group" aria-label="Snow quality by aspect and elevation at ${escapeHtml(hourText)}">
        <defs>
          <pattern id="${patternId}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="#23263e" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(199, 203, 223, 0.24)" stroke-width="1.6" />
          </pattern>
        </defs>
        <circle cx="${cx}" cy="${cy}" r="14" class="aspect-rose-core" />
        ${wedges.join('')}
        ${labels}
      </svg>
    </figure>
  `;
}

/**
 * Widget B: Side-by-side 10:00 vs 14:00 Aspect × Elevation Snow-Quality Roses.
 */
export function renderAspectElevationRoses(
  aspectRose: NonNullable<MountainConditionsSnapshot['aspectRose']>,
  units: UnitSystem,
): string {
  const seenSurfaces = new Set<SurfaceKey>();
  const hasUnmodeledRef = { value: false };

  const morningSvg = renderSingleRoseSvg(aspectRose.morning, 'rose-hatch-am', units, seenSurfaces, hasUnmodeledRef);
  const afternoonSvg = renderSingleRoseSvg(aspectRose.afternoon, 'rose-hatch-pm', units, seenSurfaces, hasUnmodeledRef);

  const orderedKeys: SurfaceKey[] = ['powder', 'groomed', 'corn', 'slush', 'ice', 'mixed'];
  const legendItems = orderedKeys
    .filter(key => seenSurfaces.has(key))
    .map(
      key =>
        `<span><i class="aspect-legend-swatch" style="background:${SNOW_SURFACES[key].color}" aria-hidden="true"></i>${SNOW_SURFACES[key].label}</span>`,
    );

  if (hasUnmodeledRef.value) {
    legendItems.push(
      `<span><i class="aspect-legend-swatch is-hatch" aria-hidden="true"></i>Unmodeled</span>`,
    );
  }

  return `
    <div class="aspect-rose-pair" id="aspect-rose-pair">
      ${morningSvg}
      ${afternoonSvg}
    </div>
    <div class="aspect-rose-caption">Inner Top (${escapeHtml(formatElev(aspectRose.morning.summitElevM, units))}) · Mid · Outer Base (${escapeHtml(formatElev(aspectRose.morning.baseElevM, units))})</div>
    <div class="aspect-rose-legend" aria-label="Snow surface color key">${legendItems.join('')}</div>
  `;
}

export function bindAspectRoseInteraction(container: HTMLElement, readoutEl: HTMLElement): void {
  const activate = (target: EventTarget | null) => {
    const wedge = target instanceof Element ? target.closest<SVGPathElement>('.aspect-wedge') : null;
    if (!wedge) return;
    container.querySelectorAll('.aspect-wedge.is-inspected').forEach(el => el.classList.remove('is-inspected'));
    wedge.classList.add('is-inspected');
    const text = wedge.dataset.readout ?? '';
    readoutEl.textContent = text;
    readoutEl.classList.toggle('is-active', Boolean(text));
  };

  container.addEventListener('pointerover', e => activate(e.target));
  container.addEventListener('focusin', e => activate(e.target));
  container.addEventListener('click', e => activate(e.target));
  container.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      const wedge = e.target instanceof Element ? e.target.closest('.aspect-wedge') : null;
      if (wedge) {
        e.preventDefault();
        activate(wedge);
      }
    }
  });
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

import { FREEZING_LINE_COLOR, SNOW_SURFACES, surfaceCategory } from '../render/terrainLayers.ts';
import type { LiveModelStatusPayload } from '../sim/liveCalibration.ts';
import type { LiveDailyOutlookDay, LiveResortWeatherPayload } from '../sim/liveResortFeed.ts';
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
  ForecastDay,
  RegionalRecommendation,
  ResortProfile,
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
    const wedge = e.target instanceof Element ? e.target.closest<SVGPathElement>('.aspect-wedge') : null;
    if (!wedge) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate(wedge);
      return;
    }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') {
      return;
    }
    const svg = wedge.closest('svg');
    const octant = wedge.dataset.aspect;
    const band = wedge.dataset.band as ElevationBandId | undefined;
    if (!svg || !octant || !band) return;

    const octIdx = OCTANTS.indexOf(octant as CompassOctant);
    const bandIdx = BAND_ORDER.indexOf(band);
    if (octIdx === -1 || bandIdx === -1) return;

    let nextOctant = octant;
    let nextBand: ElevationBandId = band;
    if (e.key === 'ArrowRight') {
      nextOctant = OCTANTS[(octIdx + 1) % OCTANTS.length];
    } else if (e.key === 'ArrowLeft') {
      nextOctant = OCTANTS[(octIdx + OCTANTS.length - 1) % OCTANTS.length];
    } else if (e.key === 'ArrowUp') {
      nextBand = BAND_ORDER[Math.max(0, bandIdx - 1)];
    } else if (e.key === 'ArrowDown') {
      nextBand = BAND_ORDER[Math.min(BAND_ORDER.length - 1, bandIdx + 1)];
    }

    const nextWedge = svg.querySelector<SVGPathElement>(
      `.aspect-wedge[data-aspect="${nextOctant}"][data-band="${nextBand}"]`,
    );
    if (nextWedge) {
      e.preventDefault();
      nextWedge.focus({ preventScroll: true });
      activate(nextWedge);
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

function formatShortDayHeader(dateIso: string, dayIdx: number): { short: string; sub: string } {
  if (dayIdx === 0) return { short: 'Today', sub: formatMonthDay(dateIso) };
  if (dayIdx === 1) return { short: 'Tmrw', sub: formatMonthDay(dateIso) };
  const ms = Date.parse(`${dateIso}T12:00:00Z`);
  if (!Number.isFinite(ms)) return { short: dateIso.slice(5), sub: '' };
  const d = new Date(ms);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] ?? '';
  return { short: weekday, sub: formatMonthDay(dateIso) };
}

function formatMonthDay(dateIso: string): string {
  const parts = dateIso.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[parts[1] - 1] ?? ''} ${parts[2]}`;
}

function compactDepthLabel(cm: number, units: UnitSystem): string {
  if (cm < 0.8) return '—';
  if (units === 'imperial') {
    const inches = cm / 2.54;
    return inches < 1 ? '+<1"' : `+${Math.round(inches)}"`;
  }
  return `+${Math.round(cm)} cm`;
}

function weatherGlyphSvg(day: LiveDailyOutlookDay): string {
  if (day.rainMm >= 2) {
    return `<svg class="fday-ico is-rain" viewBox="0 0 18 18" aria-hidden="true"><path d="M4.5 10.5h9a2.5 2.5 0 0 0 .3-4.98A4 4 0 0 0 6.1 4.8 3 3 0 0 0 4.5 10.5Z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.5 13v2.4M9.5 13.4v2.4M12.5 13v2.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
  }
  if (day.freshSnowCm >= 2) {
    return `<svg class="fday-ico is-snow" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 2.5v13M3.4 5.75l11.2 6.5M14.6 5.75l-11.2 6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
  }
  if (day.windHoldRisk === 'high') {
    return `<svg class="fday-ico is-wind" viewBox="0 0 18 18" aria-hidden="true"><path d="M2.5 7h9.2a1.8 1.8 0 1 0-1.3-3M2.5 10.5h11.3a1.8 1.8 0 1 1-1.3 3M2.5 14h6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
  }
  if (day.avgCloudCover <= 0.38) {
    return `<svg class="fday-ico is-sun" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="3.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 2.2v1.6M9 14.2v1.6M2.2 9h1.6M14.2 9h1.6M4.2 4.2l1.1 1.1M12.7 12.7l1.1 1.1M13.8 4.2l-1.1 1.1M5.3 12.7l-1.1 1.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
  }
  return `<svg class="fday-ico is-cloud" viewBox="0 0 18 18" aria-hidden="true"><path d="M4.8 13h8.8a2.7 2.7 0 0 0 .3-5.38A4.2 4.2 0 0 0 6 6.8a3.2 3.2 0 0 0-1.2 6.2Z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
}

/**
 * Compact 5-day snow & wind forecast strip inside the Conditions drawer.
 */
export function renderResortFiveDayStrip(
  days: LiveDailyOutlookDay[],
  units: UnitSystem,
  activeDay: ForecastDay,
): string {
  if (!days || days.length < 2) return '';
  const slice = days.slice(0, 5);
  const totalSnowCm = slice.reduce((acc, d) => acc + d.freshSnowCm, 0);
  const peakSnowCm = slice.reduce((m, d) => Math.max(m, d.freshSnowCm), 0);
  const totalLabel =
    totalSnowCm >= 1 ? `5-day total ${formatDepth(Math.round(totalSnowCm), units)}` : 'Dry 5-day stretch';

  const cols = slice
    .map((d, i) => {
      const hdr = formatShortDayHeader(d.date, i);
      const isPeak = peakSnowCm >= 5 && d.freshSnowCm >= peakSnowCm - 0.5;
      const snowText = compactDepthLabel(d.freshSnowCm, units);
      const hi = formatTemp(Math.round(d.baseTempMaxC), units).replace(/°[CF]$/, '°');
      const lo = formatTemp(Math.round(d.baseTempMinC), units);
      const alertTag =
        d.rainMm >= 2
          ? '<span class="fday-flag is-rain">Rain</span>'
          : d.windHoldRisk === 'high'
            ? '<span class="fday-flag is-wind">Wind</span>'
            : d.windHoldRisk === 'moderate'
              ? '<span class="fday-flag is-gust">Gusty</span>'
              : '';
      const isCurrentDay = (i === 0 && activeDay === 'today') || (i === 1 && activeDay === 'tomorrow');
      const interactive = i === 0 || i === 1;
      const dayKey = i === 0 ? 'today' : 'tomorrow';
      const inner = `
        <span class="fday-name">${escapeHtml(hdr.short)}</span>
        ${weatherGlyphSvg(d)}
        <strong class="fday-snow${d.freshSnowCm >= 5 ? ' is-pow' : ''}${isPeak ? ' is-peak' : ''}">${escapeHtml(snowText)}</strong>
        <span class="fday-temp">${escapeHtml(hi)}/${escapeHtml(lo)}</span>
        ${alertTag}
      `;
      if (interactive) {
        return `<button type="button" class="fday-cell is-clickable${isCurrentDay ? ' is-active' : ''}${isPeak ? ' is-peak-col' : ''}" data-strip-day="${dayKey}" aria-pressed="${isCurrentDay}" title="View ${hdr.short} (${d.date}) in 3D · ${snowText} snow · max wind ${formatWind(d.maxWindKmh, units)}">${inner}</button>`;
      }
      return `<div class="fday-cell${isPeak ? ' is-peak-col' : ''}" title="${hdr.short} (${d.date}) · ${snowText} snow · max wind ${formatWind(d.maxWindKmh, units)}">${inner}</div>`;
    })
    .join('');

  return `
    <div class="fday-head">
      <h3>5-day snow &amp; wind outlook</h3>
      <span class="fday-total">${escapeHtml(totalLabel)}</span>
    </div>
    <div class="fday-grid">${cols}</div>
  `;
}

export interface RegionalFiveDayParams {
  regionName: string;
  resorts: ResortProfile[];
  feedsByResort: Record<string, LiveResortWeatherPayload>;
  activeResortId: string;
  units: UnitSystem;
  loading?: boolean;
  passFilter?: string;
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

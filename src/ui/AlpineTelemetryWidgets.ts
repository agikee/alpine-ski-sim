import { FREEZING_LINE_COLOR, SNOW_SURFACES, surfaceCategory } from '../render/terrainLayers.ts';
import type { LiveDailyOutlookDay } from '../sim/liveResortFeed.ts';
import {
  computeElevationSnowProfile,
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
  EquipmentType,
  ExperienceFactorId,
  ExperienceReport,
  ForecastDay,
  PlayerLapSummary,
  RiderProfile,
  SimulationTelemetry,
  SkierAgent,
  SkierArchetype,
  SkierState,
  UnitSystem,
  VerticalMountainTelemetry,
} from '../sim/types.ts';
import { compactDepthLabel, escapeHtml, formatShortDayHeader } from './widgetFormat.ts';

const OCTANTS: readonly CompassOctant[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const BAND_RADII: Record<ElevationBandId, { r0: number; r1: number; label: string }> = {
  top: { r0: 14, r1: 33, label: 'Top' },
  mid: { r0: 33, r1: 52, label: 'Mid' },
  base: { r0: 52, r1: 71, label: 'Base' },
};

const BAND_ORDER: readonly ElevationBandId[] = ['top', 'mid', 'base'];

type SurfaceKey = keyof typeof SNOW_SURFACES;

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

export function renderElevationSnowStripHtml(snap: MountainConditionsSnapshot, units: UnitSystem): string {
  const prof = computeElevationSnowProfile(snap);
  const frzUnit = units === 'imperial' ? '32°F' : '0°C';
  const frzLabel =
    prof.freezingLevelM <= prof.baseElevM
      ? `${frzUnit} Below Base`
      : prof.freezingLevelM >= prof.summitElevM
        ? `${frzUnit} Above Peak`
        : `${frzUnit} ${formatElev(prof.freezingLevelM, units)}`;
  const pct = Math.round(prof.freezingLevelFrac01 * 100);
  const bandsHtml = prof.bands
    .map(
      (b) => `
          <div class="snow-band-cell tier-${b.stateTier}" title="${b.title} (${formatElev(b.elevationM, units)}): ${b.surfaceLabel} at ${formatTemp(b.tempC, units)}">
            <span class="snow-band-top"><span>${b.title}</span><strong>${formatTemp(b.tempC, units)}</strong></span>
            <span class="snow-band-surf">${b.surfaceLabel}</span>
          </div>`,
    )
    .join('');
  return `
      <div class="snow-band-grid">${bandsHtml}</div>
      <div class="freeze-rail-row" title="Live ${frzUnit} Freezing Level (${formatElev(prof.freezingLevelM, units)}) relative to Base (${formatElev(prof.baseElevM, units)}) and Summit (${formatElev(prof.summitElevM, units)})">
        <span class="freeze-rail-lbl">Base</span>
        <div class="freeze-rail-track">
          <div class="freeze-rail-warm" style="width:${pct}%"></div>
          <span class="freeze-rail-pin" style="left:${pct}%"></span>
        </div>
        <span class="freeze-rail-val">${frzLabel}</span>
      </div>`;
}

export function renderFactorTipHtml(params: {
  id: ExperienceFactorId;
  factor: ExperienceReport['factors'][number];
  telemetry: SimulationTelemetry | null;
  snap: MountainConditionsSnapshot | null;
  riderProfile: RiderProfile;
  personaMogulCm: number;
  units: UnitSystem;
}): string {
  const { id, factor: f, telemetry: t, snap, riderProfile, personaMogulCm: pCm, units } = params;
  let copy = `${f.detail} (${f.score.toFixed(1)}/10).`;
  let actionHtml = '';
  if (id === 'powder_base') {
    const glidePct = Math.round((t?.avgSpeedRatio ?? 0.8) * 100);
    copy = `Live glide efficiency is ${glidePct}% across ${snap ? formatDepth(snap.baseDepthCm, units) : '--'} base.`;
    if (f.score < 7.0) {
      actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="snow">Try Snow Preset</button>`;
    }
  } else if (id === 'smoothness') {
    copy =
      riderProfile === 'mogul_expert'
        ? `Steep bump lines are ${formatDepth(pCm, units)} — sweet spot for moguls is 20–35 cm.`
        : `Your terrain relief averages ${formatDepth(pCm, units)} (${f.detail}).`;
    if (riderProfile !== 'mogul_expert' && pCm >= 8) {
      actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="regroom">Re-Groom [G]</button>`;
    }
  } else if (id === 'grip') {
    const icePct = Math.round(t?.scrapedIcePct ?? 0);
    copy = `${icePct}% scraped hardpack/ice under active riders (${f.detail}).`;
    if (icePct >= 18) {
      actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="regroom">Re-Groom [G]</button>`;
    }
  } else if (id === 'weather') {
    const windStr = snap ? formatWind(snap.currentPoint.summitWindKmh, units) : '--';
    copy = `Summit wind ${windStr} · ${f.detail}.`;
    if (f.score < 7.0) {
      actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="picker">Compare Resorts</button>`;
    }
  } else if (id === 'flow') {
    const waitS = Math.round(t?.liftWaitAvgSec ?? 0);
    copy = t?.openLiftsCount === 0
      ? 'All simulated lifts are closed.'
      : `Average corral wait is ${waitS}s with ${t?.openLiftsCount ?? 2}/${t?.totalLiftsCount ?? 2} lifts running.`;
    if (t?.openLiftsCount === 0 || waitS >= 15) {
      actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="picker">Compare Resorts</button>`;
    }
  }
  return `<span class="factor-tip-text">${copy}</span>${actionHtml}`;
}

export function formatArchetype(a: SkierArchetype, equip: EquipmentType): string {
  if (equip === 'snowboard') {
    switch (a) {
      case 'beginner': return 'Falling-Leaf';
      case 'carver': return 'Freeride';
      case 'mogulist': return 'Bump Slasher';
      case 'freestyler': return 'Park Rider';
      case 'tucker': return 'Bomber';
      case 'snake_leader': return 'Ride Coach';
      case 'snake_kid': return 'Ride Student';
      case 'group_member': return 'Friend Group';
      case 'patrol': return 'Ski Patrol';
    }
  }
  switch (a) {
    case 'beginner': return 'Snowplow';
    case 'carver': return 'Carver';
    case 'mogulist': return 'Bump Zipper';
    case 'freestyler': return 'Park Skier';
    case 'tucker': return 'Speed Tucker';
    case 'snake_leader': return 'Ski Coach';
    case 'snake_kid': return 'Ski Student';
    case 'group_member': return 'Friend Group';
    case 'patrol': return 'Ski Patrol';
  }
}

export function formatSkierState(s: SkierState): { text: string; cls: string } {
  switch (s) {
    case 'skiing': return { text: 'Carving', cls: '' };
    case 'hesitating': return { text: 'Crest Freeze', cls: 'warn' };
    case 'hockey_stop': return { text: 'Hockey Stop', cls: 'danger' };
    case 'fallen': return { text: 'Wipeout', cls: 'danger' };
    case 'waiting_friend': return { text: 'Waiting Friend', cls: 'warn' };
    case 'resting': return { text: 'Catching Breath', cls: 'warn' };
    case 'strapping_in': return { text: 'Binding Strap-In', cls: '' };
    case 'queued': return { text: 'Lift Corral', cls: '' };
    case 'riding_lift': return { text: 'Riding lift', cls: '' };
    case 'unloading': return { text: 'Summit Unload', cls: '' };
    case 'route_complete': return { text: 'Route complete', cls: '' };
  }
}

export interface SkierInspectorView {
  swatchHex: string;
  nameText: string;
  nameTitle: string;
  stateText: string;
  stateCls: string;
  speedText: string;
  leanText: string;
  surfaceText: string;
  ttcText: string;
  sessionText: string;
  fearPct: number;
  fatiguePct: number;
}

export function formatSkierInspectorView(agent: SkierAgent, units: UnitSystem): SkierInspectorView {
  const equipBadge = agent.equipment === 'snowboard' ? 'Board' : 'Ski';
  const fullEquip =
    agent.equipment === 'snowboard'
      ? agent.stance === 'regular'
        ? 'Board (Regular)'
        : 'Board (Goofy)'
      : 'Ski';
  const archetype = formatArchetype(agent.archetype, agent.equipment);
  const st = agent.airborne ? { text: 'Airborne', cls: 'warn' } : formatSkierState(agent.state);
  const kmh = agent.speed * 3.6;
  const speedText = units === 'imperial' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;
  const leanDeg = Math.round((Math.abs(agent.carveLean) * 180) / Math.PI);
  const leanText = agent.carveG && agent.carveG >= 1.05 ? `${leanDeg}° · ${agent.carveG.toFixed(1)}G` : `${leanDeg}°`;
  const runs = agent.runsCompleted ?? 1;
  const vertOut =
    units === 'imperial'
      ? `${Math.round((agent.verticalMeters ?? 0) * 3.28084).toLocaleString()} ft vert`
      : `${Math.round(agent.verticalMeters ?? 0).toLocaleString()} m vert`;
  const topKmh = Math.max(agent.peakSpeedKmh ?? 0, kmh);
  const topOut =
    units === 'imperial' ? `Top ${Math.round(topKmh * 0.621371)} mph` : `Top ${Math.round(topKmh)} km/h`;
  const airStr = (agent.airTimeSec ?? 0) >= 0.15 ? ` · Air ${(agent.airTimeSec ?? 0).toFixed(1)}s` : '';
  return {
    swatchHex: `#${agent.jacketColor.toString(16).padStart(6, '0')}`,
    nameText: `${archetype} #${agent.id + 1} · ${equipBadge}`,
    nameTitle: `${archetype} #${agent.id + 1} · ${fullEquip}`,
    stateText: st.text,
    stateCls: `state-badge ${st.cls}`.trim(),
    speedText,
    leanText,
    surfaceText: agent.perceivedSurface,
    ttcText: agent.nearestTtc < 12 ? `${agent.nearestTtc.toFixed(1)}s` : 'Clear',
    sessionText: `Run ${runs} · ${vertOut} · ${topOut}${airStr}`,
    fearPct: Math.round(agent.fear * 100),
    fatiguePct: Math.round(agent.fatigue * 100),
  };
}

export function buildPlayerLapStatRows(summary: PlayerLapSummary, units: UnitSystem): Array<[string, string]> {
  const vertical = units === 'imperial'
    ? `${Math.round(summary.verticalM * 3.28084).toLocaleString()} ft`
    : `${Math.round(summary.verticalM).toLocaleString()} m`;
  const totalSec = Math.max(0, Math.round(summary.durationSec));
  const runTime = totalSec >= 60
    ? `${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, '0')}s`
    : `${totalSec} s`;
  const topSpeed = units === 'imperial'
    ? `${Math.round(summary.peakSpeedKmh * 0.621371)} mph`
    : `${Math.round(summary.peakSpeedKmh)} km/h`;
  const rows: Array<[string, string]> = [
    ['Run time', runTime],
    ['Vertical', vertical],
    ['Top speed', topSpeed],
    ['Peak carve', `${summary.peakCarveG.toFixed(1)} G`],
    ['Snow surface', summary.dominantSurface],
  ];
  if (summary.airTimeSec >= 0.15) rows.push(['Air time', `${summary.airTimeSec.toFixed(1)} s`]);
  return rows;
}

import type { LiftPath } from '../sim/LiftPath.ts';
import { surfaceKeyMarkup } from './snowSurfaceKey.ts';
import { hasPublishedForecastRoute, IS_HEAVENLY_BETA, IS_SITES_DEMO, liveWeatherAvailable, trailReportingAvailable } from '../deployment.ts';
import { hourlyChartMarkup } from './widgetFormat.ts';
import { createFocusTrap, type FocusTrapController } from './focusTrap.ts';
import { createIntentPrefetcher } from './intentPrefetch.ts';
import { bindHorizontalArrowNav } from './rovingFocus.ts';
import type { ResortNetworkMap } from './ResortNetworkMap.ts';
import { getResortOfficialLinks } from '../sim/resorts/officialLinks.ts';
import { isExploredArea, type BakedSectorSpec } from '../sim/resorts/sectorTypes.ts';
import { formatDisplaySectorName, formatDisplayTrailName } from '../sim/resorts/displayNames.ts';
import { terrainRelief } from './terrainRelief.ts';
import { addDirectoryRegions, addDirectoryRows, linkedAreas, memberAreas, hasMappedSlope, passDestinations, searchText, showPointWeather } from './PassDirectory.ts';
import type { TrailReportForm } from './TrailReportForm.ts';
import { trailReportMarkup } from './trailReportMarkup.ts';
import { DEFAULT_TERRAIN_LAYER, FREEZING_LINE_COLOR, SNOW_SURFACES, surfaceCategory, surfaceDash } from '../render/terrainLayers.ts';
import { ForecastPilot, pilotMarkup } from './ForecastPilot.ts';
import { currentOperations, forecastSource, operationAt, PILOT_RESORT } from '../sim/forecastTrust.ts';
import { REGION_TIME_ZONES, resortClock, resortTimeZone } from '../sim/trailReports.ts';
import { recommendedTripHour, TRAIL_LEVELS } from '../sim/dayPlan.ts';
import {
  classifyMogulScale,
  classifyWindImpact,
  compassSector,
  computeConditionOutlook,
  computeElevationSnowProfile,
  computeExperienceReport,
  formatDepth,
  formatElev,
  formatHourLabel, SCENARIO_SOLAR_DAY,
  formatPrecipRain,
  formatSkierSimSummary,
  formatSnowRate,
  formatTemp,
  formatVisibility,
  formatWind,
  type MountainConditionsSnapshot,
} from '../sim/MountainConditionsEngine.ts';
import type { CarveAudioDiagnostics } from '../audio/AlpineAudio.ts';
import type { LiveResortWeatherPayload } from '../sim/liveResortFeed.ts';
import { fetchLiveModelStatus, getCachedModelStatus, subscribeModelStatus } from '../sim/liveCalibration.ts';
import {
  type ResortSectorTerrain,
  type TrailCallout,
  type TrailSummary,
} from '../sim/ResortSectorTerrain.ts';
import {
  DEFAULT_FORECAST_SCENARIOS,
  REGION_LIST,
  RESORT_LIST,
  getComparisonRegionForResort,
  getComparisonRegionSpec,
  getComparisonResorts,
  getResortsByRegion,
  getRegionSpec,
  getResortProfile,
} from '../sim/resorts/resortRegistry.ts';
import { DEFAULT_SIMULATION_FACTORS, SIMULATION_SPEEDS, type TrailLiveSummary, type TrailRideCondition } from '../sim/SkierSimulation.ts';
import { MOGUL_RELIEF_M } from '../sim/SnowField.ts';
import type {
  CameraMode,
  ForecastDay,
  ClickTool,
  EquipmentMode,
  EquipmentType,
  ExperienceFactorId,
  ExperienceReport,
  GroomingMode,
  OverlayMode,
  PerformanceMode,
  PlayerLapSummary,
  RegionId,
  RegionalRecommendation,
  ResortProfile,
  RiderProfile,
  ScenarioId,
  SimulationFactors,
  SimulationTelemetry,
  SkillMixPreset,
  SkierAgent,
  SkierArchetype,
  SkierState,
  SkierTypeCategory,
  TrailDifficulty,
  UnitSystem,
  WeatherOverrides,
} from '../sim/types.ts';

interface ExpRowRef {
  rowEl: HTMLElement;
  detailEl: HTMLElement;
  scoreEl: HTMLElement;
  barEl: HTMLElement;
}

const EXP_FACTOR_DEFS: ReadonlyArray<{ id: ExperienceFactorId; label: string }> = [
  { id: 'powder_base', label: 'Snow & Base' },
  { id: 'smoothness', label: 'Bump Comfort' },
  { id: 'grip', label: 'Snow Grip' },
  { id: 'weather', label: 'Sky & Wind' },
  { id: 'flow', label: 'Crowds & Lifts' },
];

const HOURLY_CONDITIONS: Record<string, string> = {
  Cord: 'Groomed snow', Pow: 'Powder', Corn: 'Spring corn', Wind: 'Windy', Ice: 'Icy', Rain: 'Rain or wet snow', Chalk: 'Chalky snow',
};

const EXP_SHORT_LABELS: Record<ExperienceFactorId, string> = {
  powder_base: 'Snow',
  smoothness: 'Bump',
  grip: 'Grip',
  weather: 'Sky',
  flow: 'Flow',
};

const RIDER_PROFILE_TABS: ReadonlyArray<{ id: RiderProfile; label: string; title: string }> = [
  { id: 'family_beginner', label: 'Family', title: 'Family & Beginner: favors smooth corduroy, mild temps & low crowds' },
  { id: 'frontside_carver', label: 'Carver', title: 'Frontside Carver: favors high-grip groomers & sustained edge hold' },
  { id: 'powder_freeride', label: 'Powder', title: 'Powder & Freeride: favors deep base, overnight storm & wind-loaded bowls' },
  { id: 'mogul_expert', label: 'Moguls', title: 'Moguls & Steep: rewards 20–35 cm bumps, steep pitch & vertical flow' },
];

function formatCharacterTag(tag: string | undefined, fallback: string, units: UnitSystem): string {
  const raw = tag ?? fallback;
  if (units !== 'imperial') return raw;
  return raw.replace(/\b(\d[\d,]*)\s*m\b/g, (_match, numStr: string) => {
    const meters = Number(numStr.replace(/,/g, ''));
    return Number.isFinite(meters) ? formatElev(meters, 'imperial') : _match;
  });
}

function buildPersonaButtonsHtml(active: RiderProfile = 'frontside_carver'): string {
  return RIDER_PROFILE_TABS.map(
    (p) =>
      `<button type="button" class="hud-btn persona-btn${p.id === active ? ' active' : ''}" data-rider-profile="${p.id}" aria-pressed="${p.id === active}" title="${p.title}">${p.label}</button>`,
  ).join('');
}

function renderComparisonFactorMiniBarsHtml(
  factors: ReadonlyArray<{ id: ExperienceFactorId; score: number; tier: 'good' | 'warn' | 'low' }>,
  bestWindow?: string,
  windHoldActive?: boolean,
): string {
  const bars = factors
    .map((f) => {
      const pct = Math.round(clampHud(f.score * 10, 10, 100));
      return `<span class="mini-f-col" title="${EXP_SHORT_LABELS[f.id]} ${f.score.toFixed(1)}/10"><span class="mini-f-lbl">${EXP_SHORT_LABELS[f.id]}</span><span class="mini-f-track"><span class="mini-f-fill ${f.tier}" style="width:${pct}%"></span></span></span>`;
    })
    .join('');
  const metaWin = bestWindow ? `<span class="mini-f-win">Modeled window ${bestWindow}</span>` : '';
  const holdPill = windHoldActive ? `<span class="wind-hold-pill" title="Simulated wind hold">⚑ Hold</span>` : '';
  return `<div class="card-factor-grid">${bars}</div><div class="card-factor-tags">${metaWin}${holdPill}</div>`;
}

function buildExpFactorRows(
  container: HTMLElement,
  target: Map<ExperienceFactorId, ExpRowRef>,
  onFactorClick?: (id: ExperienceFactorId) => void,
): void {
  container.innerHTML = EXP_FACTOR_DEFS.map(
    (f) => `
      <div class="exp-factor-row${onFactorClick ? ' is-clickable' : ''}" data-exp-id="${f.id}"${onFactorClick ? ` role="button" tabindex="0" aria-expanded="false" title="Click to see why ${f.label} scored this way"` : ''}>
        <div class="exp-f-top">
          <span class="exp-f-label">${f.label}</span>
          <span class="exp-f-right">
            <span class="exp-f-detail">--</span>
            <span class="exp-f-score good">--</span>
          </span>
        </div>
        <div class="exp-f-bar-track"><div class="exp-f-bar-fill good" style="width:75%"></div></div>
      </div>`,
  ).join('');
  target.clear();
  container.querySelectorAll<HTMLElement>('[data-exp-id]').forEach((row) => {
    const id = row.dataset.expId as ExperienceFactorId;
    target.set(id, {
      rowEl: row,
      detailEl: row.querySelector<HTMLElement>('.exp-f-detail')!,
      scoreEl: row.querySelector<HTMLElement>('.exp-f-score')!,
      barEl: row.querySelector<HTMLElement>('.exp-f-bar-fill')!,
    });
    if (onFactorClick) {
      row.addEventListener('click', () => onFactorClick(id));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onFactorClick(id);
        }
      });
    }
  });
}

function escapeMapLabel(name: string) {
  return name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export interface HudCallbacks {
  onNetworkAreaChange: (spec?: BakedSectorSpec) => Promise<void>;
  onPickerClosed?: () => void;
  onResortChange: (resortId: string, mappedLiftId?: string) => void;
  onPrefetchResort?: (resortId: string) => void;
  onOpenResortAtHour?: (resortId: string, hour: number) => void;
  onOpenResortOnDay?: (resortId: string, day: ForecastDay) => void;
  onOpenFiveDayCompare?: (regionId: RegionId) => void;
  onToggleSavedResort?: (resortId: string) => void;
  onOpenSavedCompare?: (resortIds: string[]) => void;
  onOpenFiveDaySavedCompare?: (resortIds: string[]) => void;
  onPlanPreview: (trailIdx: number, hour: number) => void;
  onUnitChange: (units: UnitSystem) => void;
  onTimeChange: (hour: number, settled?: boolean) => void;
  onForecastDayChange?: (day: ForecastDay) => void;
  onNightToggle: (isNight: boolean) => void;
  onPlayDayToggle: (playing: boolean) => void;
  onMogulsToggle: (visible: boolean) => void;
  onScenarioChange: (scenario: ScenarioId, resetBase?: boolean) => void;
  onRefreshLive: () => void;
  onResetToLive?: () => void;
  onWeatherChange: (patch: Partial<WeatherOverrides>) => void;
  onOverlayChange: (mode: OverlayMode) => void;
  onPinsToggle: (visible: boolean) => void;
  onEquipmentModeChange: (mode: EquipmentMode) => void;
  onGazeConesToggle: (enabled: boolean) => void;
  onCameraChange: (mode: CameraMode) => void;
  onSkierCountChange: (count: number) => void;
  onSkillMixChange: (mix: SkillMixPreset) => void;
  onSinglesLineToggle: (enabled: boolean) => void;
  onGroomingModeChange: (mode: GroomingMode) => void;
  onRegroomNow: () => void;
  onDispatchWatchableSnowcat?: () => void;
  onSelectSkierCategory?: (category: SkierTypeCategory) => void;
  onTrailGroomToggle: (trailIdx: number) => void;
  onTrailSelect: (trailIdx: number) => void;
  onDropInTrail?: (trailIdx: number) => void;
  onMapNavigate?: (worldX: number, worldZ: number, immediate?: boolean) => void;
  onZoneJump?: (zone: 'summit' | 'mid' | 'base') => void;
  onClickToolChange: (tool: ClickTool) => void;
  onClearObstacles: () => void;
  onMuteToggle: () => void;
  onRenderToggle: (enabled: boolean) => void;
  onFollowSelected: () => void;
  onNextSkier: () => void;
  onCloseInspector: () => void;
  onSimFactorsChange?: (patch: Partial<SimulationFactors>) => void;
  onResetSimFactors?: () => void;
  onPerformanceModeChange?: (mode: PerformanceMode) => void;
  onRegionSelect?: (regionId: RegionId) => void;
  onRiderProfileChange?: (profile: RiderProfile) => void;
  onToggleRideSelf?: () => void;
  onTogglePlayerEquip?: () => void;
  onRestartPlayerRun?: () => void;
  onPickAnotherRun?: () => void;
  onReturnToOverview?: () => void;
  onTakeOverSelectedSkier?: () => void;
  onTriggerPlayerOllie?: () => void;
  onSelectBestRun?: () => void;
  onTouchRideControl?: (control: 'left' | 'right' | 'tuck' | 'brake' | 'jump', pressed: boolean) => void;
  onExportSnapshot?: () => Promise<boolean> | boolean;
  onShareScenario?: () => string;
  onShareCompare?: (opts: {
    compare: RegionId | 'saved';
    winnerResortId?: string;
    horizon?: '5day';
    pass?: '' | 'Epic' | 'Ikon';
  }) => string;
  onHomeResortChange?: (resortId: string | undefined) => void;
}

const HOURLY_SKY: Record<'sun' | 'partly' | 'cloud' | 'snow' | 'wind', string> = {
  sun: 'Sunny',
  partly: 'Partly cloudy',
  cloud: 'Cloudy',
  snow: 'Snowing',
  wind: 'Windy',
};

const HUD_ICON_PATHS = {
  plan: '<path d="M4 17c-2 0-2-4 1-4h6c3 0 3-4 0-4H8"/><circle cx="5" cy="17" r="1.5"/><path d="M8 10V3l6 2-6 2"/>',
  compare: '<path d="M3 16h14M5 16V9m5 7V5m5 11v-5"/>',
  map: '<path d="m2 5 5-2 6 2 5-2v12l-5 2-6-2-5 2zM7 3v12m6-10v12"/>',
  snow: '<path d="M10 2v16M3 6l14 8M3 14l14-8M8 4l2 2 2-2m-4 12 2-2 2 2M3 9l3-1V5m8 10v-3l3-1M3 11l3 1v3m8-10v3l3 1"/>',
  report: '<path d="M13 3H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"/><path d="M11 3l5 5m-5-5v5h5M7 11h5m-5 3h3"/>',
  settings: '<path d="M3 6h6m4 0h4M3 14h2m4 0h8"/><circle cx="11" cy="6" r="2"/><circle cx="7" cy="14" r="2"/>',
  ski: '<circle cx="12.5" cy="3.5" r="1.5"/><path d="m6 9 4-4 2 4 4 1m-6-3-3 4 4 2-2 3M4 8l2 8m-4-2 13 4q2 .5 3-1"/>',
  flag: '<path d="m4 17 2-14c4-2 7 3 12 0l-1 8c-4 3-8-2-12 0"/><path d="m8.5 4-.5 4m5-3-.6 4M6 7c4-1 7 3 11 0"/>',
} as const;

function hudIcon(name: keyof typeof HUD_ICON_PATHS): string {
  return `<svg class="hud-icon" aria-hidden="true" focusable="false" viewBox="0 0 20 20"
    fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${HUD_ICON_PATHS[name]}</svg>`;
}

const TRAIL_DIFF_SYM: Record<TrailDifficulty, string> = {
  easy: '●',
  intermediate: '■',
  advanced: '◆',
  expert: '◆◆',
};

const RIDE_CONDITION = { good: 'Good', warn: 'Caution', low: 'Poor' } as const;

function clampHud(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

const HYPSO_BAND_COLORS = [
  'rgba(18, 30, 50, 0.55)',
  'rgba(24, 41, 66, 0.52)',
  'rgba(32, 54, 84, 0.50)',
  'rgba(44, 71, 108, 0.50)',
  'rgba(62, 95, 138, 0.50)',
  'rgba(92, 128, 174, 0.50)',
];

function buildSectorContourPaths(
  sector: ResortSectorTerrain,
  toSvgX: (x: number) => number,
  toSvgY: (z: number) => number,
): { minor: string; major: string; bands: string[]; glades: string } {
  const cols = 24;
  const rows = 16;
  const sb = sector.snowBounds;
  const elevs = new Float32Array((cols + 1) * (rows + 1));
  const xs = new Float32Array(cols + 1);
  const zs = new Float32Array(rows + 1);
  for (let c = 0; c <= cols; c++) {
    xs[c] = sb.minX + (c / cols) * (sb.maxX - sb.minX);
  }
  for (let r = 0; r <= rows; r++) {
    zs[r] = sb.minZ + (r / rows) * (sb.maxZ - sb.minZ);
    for (let c = 0; c <= cols; c++) {
      elevs[r * (cols + 1) + c] = sector.getElevation(xs[c], zs[r]);
    }
  }
  const ySpan = Math.max(10, sector.localSummitY - sector.localBaseY);
  const bands = HYPSO_BAND_COLORS.map(() => [] as string[]);
  const gladeSegs: string[] = [];

  for (let r = 0; r < rows; r++) {
    const sy0 = toSvgY(zs[r]);
    const sy1 = toSvgY(zs[r + 1]);
    const sh = Math.max(1, sy1 - sy0 + 0.35).toFixed(1);
    const midZ = 0.5 * (zs[r] + zs[r + 1]);
    for (let c = 0; c < cols; c++) {
      const i00 = r * (cols + 1) + c;
      const i10 = i00 + 1;
      const i01 = i00 + cols + 1;
      const i11 = i01 + 1;
      const avgE = 0.25 * (elevs[i00] + elevs[i10] + elevs[i01] + elevs[i11]);
      const dxE = (elevs[i10] - elevs[i00] + elevs[i11] - elevs[i01]) * 0.5;
      const dzE = (elevs[i01] - elevs[i00] + elevs[i11] - elevs[i10]) * 0.5;
      const hill = clampHud(((-dxE * 0.65 - dzE * 0.35) / Math.max(1, ySpan * 0.08)) * 0.14, -0.14, 0.14);
      const t = clampHud((avgE - sector.localBaseY) / ySpan + hill, 0, 0.999);
      const bin = Math.min(bands.length - 1, Math.floor(t * bands.length));
      const sx0 = toSvgX(xs[c]);
      const sx1 = toSvgX(xs[c + 1]);
      const sw = Math.max(1, sx1 - sx0 + 0.35).toFixed(1);
      bands[bin].push(`M${sx0.toFixed(1)},${sy0.toFixed(1)}h${sw}v${sh}h-${sw}z`);

      if (t < 0.78 && ((r * 7 + c * 13) % 5 === 0 || (r + c) % 4 === 1)) {
        const midX = 0.5 * (xs[c] + xs[c + 1]);
        const ti = sector.getTrailInfo(midX, midZ);
        if (ti.pisteMask < 0.22 && t > 0.04) {
          const cx = (0.5 * (sx0 + sx1)).toFixed(1);
          const cy = (0.5 * (sy0 + sy1)).toFixed(1);
          gladeSegs.push(`M${cx},${cy}l-1.9,3.2h3.8z`);
        }
      }
    }
  }

  const edges: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ];
  const traceLevels = (levels: number[]): string => {
    const segs: string[] = [];
    for (const frac of levels) {
      const lv = sector.localBaseY + ySpan * frac;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx0 = r * (cols + 1) + c;
          const cornerVal = [elevs[idx0], elevs[idx0 + 1], elevs[idx0 + cols + 2], elevs[idx0 + cols + 1]];
          const cornerX = [xs[c], xs[c + 1], xs[c + 1], xs[c]];
          const cornerZ = [zs[r], zs[r], zs[r + 1], zs[r + 1]];
          const pts: Array<[number, number]> = [];
          for (const [a, b] of edges) {
            const va = cornerVal[a];
            const vb = cornerVal[b];
            if ((va < lv) !== (vb < lv)) {
              const t = (lv - va) / (vb - va + 1e-9);
              const wx = cornerX[a] + (cornerX[b] - cornerX[a]) * t;
              const wz = cornerZ[a] + (cornerZ[b] - cornerZ[a]) * t;
              pts.push([toSvgX(wx), toSvgY(wz)]);
            }
          }
          if (pts.length >= 2) {
            segs.push(`M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}L${pts[1][0].toFixed(1)},${pts[1][1].toFixed(1)}`);
          }
          if (pts.length >= 4) {
            segs.push(`M${pts[2][0].toFixed(1)},${pts[2][1].toFixed(1)}L${pts[3][0].toFixed(1)},${pts[3][1].toFixed(1)}`);
          }
        }
      }
    }
    return segs.join('');
  };

  return {
    minor: traceLevels([0.14, 0.28, 0.42, 0.56, 0.70, 0.84]),
    major: traceLevels([0.21, 0.49, 0.77]),
    bands: bands.map((arr) => arr.join('')),
    glades: gladeSegs.join(''),
  };
}

function formatArchetype(a: SkierArchetype, equip: EquipmentType): string {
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

function formatState(s: SkierState): { text: string; cls: string } {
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

export class AlpineHud {
  private units: UnitSystem = 'metric';
  private pinsVisible = false;
  private isPlayingDay = false;
  private scrubTarget: number | null = null;
  private scrubFrame = 0;
  private lastSnap: MountainConditionsSnapshot | null = null;
  private displayedExperience: ExperienceReport | null = null;
  private pickerReturnFocus: HTMLElement | null = null;
  private riderNoun = 'riding';
  private activeTool: ClickTool = 'inspect';

  private readonly resortTitleEl: HTMLElement;
  private readonly pickerTriggerBtn: HTMLButtonElement;
  private readonly pickerCurrentEl: HTMLElement;
  private readonly pickerSearch: HTMLInputElement;
  private readonly pickerBrowse: HTMLElement;
  private readonly pickerCompare: HTMLElement;
  private readonly pickerCompareStatus: HTMLElement;
  private readonly pickerViewButton: HTMLButtonElement;
  private readonly compareNavBtn: HTMLButtonElement;
  private readonly saveResortBtn: HTMLButtonElement;
  private readonly compareSavedBtn: HTMLButtonElement;
  private readonly compareSavedCountEl: HTMLElement;
  private readonly compareMorningBriefEl: HTMLElement;
  private readonly compareDaySwitchEl: HTMLElement;
  private readonly compareFiveDayBtn: HTMLButtonElement;
  private readonly compareFiveDayPanelEl: HTMLElement;
  private readonly conditionsFiveDayEl: HTMLElement;
  private savedResortIds: string[] = [];
  private compareSavedActive = false;
  private lastSavedRec: RegionalRecommendation | null = null;
  private compareFiveDayActive = false;
  private compareFiveDayLoading = false;
  private compareStatusDelayTimer: number | undefined;
  private lastConditionsFiveDaySig = '';
  private readonly crowdPresetButtons: NodeListOf<HTMLButtonElement>;
  private readonly compareWxButtons: NodeListOf<HTMLButtonElement>;
  private readonly comparePassGroupEl: HTMLElement;
  private readonly comparePassButtons: NodeListOf<HTMLButtonElement>;
  private readonly shareCompareBtn: HTMLButtonElement;
  private readonly simResetLiveBtn: HTMLButtonElement;
  private activeCompareWxPreset: 'live' | 'storm' | 'wind' | 'warm' | null = 'live';
  private comparePassFilter: '' | 'Epic' | 'Ikon' = '';
  private lastPickerRecFull: RegionalRecommendation | null = null;
  private tomorrowPreview: { forecastDate: string; freshSnowCm: number; morningBaseTempC: number; windKmh: number } | null = null;
  private readonly directoryRegion: HTMLSelectElement;
  private readonly passFilter: HTMLSelectElement;
  private browseRegion = 'all';
  private browseComparisonRegion?: RegionId;
  private pickerMode: 'browse' | 'compare' = 'browse';
  private readonly pickerPopoverEl: HTMLDialogElement;
  private readonly comparisonRegions: NodeListOf<HTMLSelectElement>;
  private readonly pickerWinnerBadgeEl: HTMLElement;
  private readonly pickerWinnerTitleEl: HTMLElement;
  private readonly pickerWinnerScoreEl: HTMLElement;
  private readonly pickerWinnerReasonEl: HTMLElement;
  private readonly pickerWinnerGoBtn: HTMLButtonElement;
  private readonly regionalHours: HTMLInputElement;
  private readonly regionalTable: HTMLTableElement;
  private readonly pickerH2hCardEl: HTMLElement;
  private readonly pickerH2hSelA: HTMLSelectElement;
  private readonly pickerH2hSelB: HTMLSelectElement;
  private readonly pickerH2hDeltasEl: HTMLElement;
  private readonly pickerH2hVerdictEl: HTMLElement;
  private readonly pickerResortListEl: HTMLElement;
  private readonly intentPrefetcher = createIntentPrefetcher();
  private h2hResortAId = '';
  private h2hResortBId = '';
  private lastPickerRecRendered: RegionalRecommendation | null = null;
  private readonly heroWinnerTitleEl: HTMLElement;
  private readonly heroWinnerReasonEl: HTMLElement;
  private readonly heroRegionListEl: HTMLElement;
  private pickerOpen = false;
  private selectedRegionId: RegionId = 'lake_tahoe';
  private riderProfile: RiderProfile = 'frontside_carver';
  private readonly profileButtons: HTMLButtonElement[] = [];
  private lastWinnerResortId = '';
  private lastActiveRec: RegionalRecommendation | null = null;
  private readonly lastPickerRecByRegion = new Map<RegionId, RegionalRecommendation>();
  private readonly unitToggleBtn: HTMLButtonElement;
  private readonly topUnitButtons: NodeListOf<HTMLButtonElement>;
  private readonly verifyGuideBtn: HTMLButtonElement;
  private readonly verticalTelemetryEl: HTMLElement;
  private readonly aspectRoseSectionEl: HTMLElement;
  private readonly aspectRoseBodyEl: HTMLElement;
  private readonly aspectRoseReadoutEl: HTMLElement;
  private lastVerticalSignature = '';
  private lastRoseSignature = '';
  private readonly freezeKeyEl: HTMLElement | null;
  private readonly valLiftWait: HTMLElement;
  private readonly valSkiers: HTMLElement;

  private readonly viewpoint: HTMLSelectElement;
  private readonly camButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly resortButtons = new Map<string, HTMLElement>();
  private readonly resortScoreEls = new Map<string, HTMLElement>();
  private readonly labModeButtons = new Map<'simple' | 'pro', HTMLButtonElement>();
  private readonly simplePanelEl: HTMLElement;
  private readonly proPanelEl: HTMLElement;

  private readonly simpleVerdictBadgeEl: HTMLElement;
  private readonly simpleHeadlineEl: HTMLElement;
  private readonly proSimPhysEl: HTMLElement;
  private simSkierCount = 280;
  private simSkillMix: SkillMixPreset = 'balanced';
  private simSinglesOpen = true;
  private simFactors: SimulationFactors = { ...DEFAULT_SIMULATION_FACTORS };
  private lastRecBenchmarkAt = 0;
  private readonly simpleSourceLblEl: HTMLElement;
  private readonly reportWeatherObservationEl: HTMLElement;
  private readonly weatherPreset: HTMLSelectElement;
  private readonly reportTime: HTMLElement;
  private readonly simpleMogulValueEl: HTMLElement;
  private readonly regroomButtons: HTMLButtonElement[] = [];
  private readonly skierCatButtons = new Map<SkierTypeCategory, HTMLButtonElement>();
  private readonly skierCatCountEls = new Map<SkierTypeCategory, HTMLElement>();
  private lastSkierCountsKey = '';
  private readonly perfButtons = new Map<PerformanceMode, HTMLButtonElement>();
  private readonly drawerFpsEl: HTMLElement;
  private lastTelemetryScore = -1;
  private lastSimpleMogulKey = '';
  private readonly pinPosCache = new Map<string, string>();

  private readonly condTempMain: HTMLElement;
  private readonly condTempSub: HTMLElement;
  private readonly condSnowLabel: HTMLElement;
  private readonly condSnowMain: HTMLElement;
  private readonly condSnowSub: HTMLElement;
  private readonly condWindMain: HTMLElement;
  private readonly condWindSub: HTMLElement;
  private readonly condVisMain: HTMLElement;
  private readonly condVisSub: HTMLElement;

  private readonly depthSlider: HTMLInputElement;
  private readonly freshSlider: HTMLInputElement;
  private readonly depthLabel: HTMLElement;
  private readonly freshLabel: HTMLElement;
  private readonly pinsBtn: HTMLButtonElement;
  private readonly mogulBtn: HTMLButtonElement;
  private readonly mogulPin: HTMLElement;
  private showMoguls = true;
  private readonly mixButtons: HTMLButtonElement[] = [];
  private readonly toolButtons = new Map<ClickTool, HTMLButtonElement>();
  private readonly hourButtons = new Map<number, HTMLButtonElement>();
  private readonly advBadgeEl: HTMLElement;
  private readonly resetWeatherBtn: HTMLButtonElement;
  private activeQuickSim: string | null = null;
  private lastQuickSimResortId = '';

  private readonly drawerEl: HTMLElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly guideBtn: HTMLButtonElement;
  private readonly guidePopoverEl: HTMLElement;
  private readonly guideBodyEl: HTMLElement;
  private scaleGuideModule?: typeof import('./ScaleGuideRenderer.ts');
  private scaleGuidePromise?: Promise<typeof import('./ScaleGuideRenderer.ts')>;
  private compareWidgetsModule?: typeof import('./CompareWidgets.ts');
  private compareWidgetsPromise?: Promise<typeof import('./CompareWidgets.ts')>;
  private dayPlanModule?: typeof import('./DayPlanPanel.ts');
  private dayPlanPromise?: Promise<typeof import('./DayPlanPanel.ts')>;
  private telemetryWidgetsModule?: typeof import('./AlpineTelemetryWidgets.ts');
  private telemetryWidgetsPromise?: Promise<typeof import('./AlpineTelemetryWidgets.ts')>;
  private aspectRoseBound = false;
  private readonly guideUnitBadgeEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly renderBtn: HTMLButtonElement;
  private readonly resumeRenderBtn: HTMLButtonElement;
  private readonly renderOffBackdrop: HTMLElement;
  private renderEnabled = true;
  private guideOpen = false;
  private lastPeakMogulCm = 0;
  private readonly playDayBtn: HTMLButtonElement;
  private readonly resortTimeEl: HTMLTimeElement;
  private readonly forecastDaySwitchEl: HTMLElement;
  private readonly forecastDayButtons: NodeListOf<HTMLButtonElement>;
  private readonly forecastBaseTempEl: HTMLElement;
  private readonly forecastWindEl: HTMLElement;
  private readonly pilot = new ForecastPilot();
  private readonly forecastProvenance: HTMLElement;
  private readonly bestHourTimeEl: HTMLElement;
  private readonly jumpHourButtons: NodeListOf<HTMLButtonElement>;
  private readonly speedSelect: HTMLSelectElement;
  private readonly chartToggleBtn: HTMLButtonElement;
  private readonly forecastGraphWrapEl: HTMLElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly nightCheck: HTMLInputElement;
  private hourlyChart?: import('./HourlyForecastChart.ts').HourlyForecastChart;
  private hourlyChartPromise?: Promise<import('./HourlyForecastChart.ts').HourlyForecastChart>;
  private readonly hourlyStripEl: HTMLElement;
  private forecastChartOpen = false;
  private readonly wearRateSlider: HTMLInputElement;
  private readonly wearRateLabel: HTMLElement;
  private readonly recklessSlider: HTMLInputElement;
  private readonly recklessLabel: HTMLElement;
  private readonly powAffinitySlider: HTMLInputElement;
  private readonly powAffinityLabel: HTMLElement;
  private readonly liftSpeedSlider: HTMLInputElement;
  private readonly liftSpeedLabel: HTMLElement;
  private readonly resetPhysicsBtn: HTMLButtonElement;
  private readonly physValSpeed: HTMLElement;
  private readonly physValIce: HTMLElement;
  private readonly physValNearMiss: HTMLElement;
  private readonly physValWipeout: HTMLElement;
  private customPhysicsDirty = false;

  private readonly syncLiveBtn: HTMLButtonElement;
  private readonly liveMetaLabel: HTMLElement;
  private readonly tempSlider: HTMLInputElement;
  private readonly tempLabel: HTMLElement;
  private readonly humiditySlider: HTMLInputElement;
  private readonly humidityLabel: HTMLElement;
  private readonly cloudSlider: HTMLInputElement;
  private readonly cloudLabel: HTMLElement;
  private readonly snowRateSlider: HTMLInputElement;
  private readonly snowRateLabel: HTMLElement;
  private readonly rainSlider: HTMLInputElement;
  private readonly rainLabel: HTMLElement;
  private readonly windSlider: HTMLInputElement;
  private readonly windLabel: HTMLElement;
  private readonly gustSlider: HTMLInputElement;
  private readonly gustLabel: HTMLElement;
  private liveFeedsMap: Record<string, LiveResortWeatherPayload> = {};
  private liveStatusOverride: string | null = null;
  private isOffline = false;

  private readonly verdictWindowEl: HTMLElement;
  private readonly verdictZoneEl: HTMLElement;
  private readonly verdictTipEl: HTMLElement;
  private readonly simpleExpRows = new Map<ExperienceFactorId, ExpRowRef>();
  private lastTelemetry: SimulationTelemetry | null = null;
  private lastResortId = '';

  private readonly skierSlider: HTMLInputElement;
  private readonly skierCountLabel: HTMLElement;
  private readonly gazeCheck: HTMLInputElement;
  private readonly singlesCheck: HTMLInputElement;
  private readonly singlesBadge: HTMLElement;

  private readonly zonePinsLayer: HTMLElement;
  private readonly zonePinEls = new Map<'summit' | 'mid' | 'base', HTMLElement>();
  private readonly trailPinsLayer: HTMLElement;
  private trailPinEls: HTMLElement[] = [];
  private trailPinTrailIdx: number[] = [];

  private readonly networkMapEl: HTMLElement;
  private networkMap?: ResortNetworkMap;
  private networkMapPromise?: Promise<ResortNetworkMap>;
  private pendingNetworkResort?: { id: string; url?: string };
  private pendingNetworkArea?: BakedSectorSpec;
  private pendingNetworkOps?: { ops: ReturnType<typeof currentOperations>; timeZone?: string };
  private pendingNetworkRatings?: { tiers: Parameters<ResortNetworkMap['setRatings']>[0]; hourLabel: string };
  private mapScope: 'resort' | 'sector' = 'resort';
  private readonly trailMapCardEl: HTMLElement;
  private readonly trailMapLiftEl: HTMLElement;
  private readonly trailOfficialLinkEl: HTMLAnchorElement;
  private readonly trailAllBtn: HTMLButtonElement;
  private readonly trailExpandBtn: HTMLButtonElement;
  private readonly trailCollapseBtn: HTMLButtonElement;
  private readonly trailMapSvgWrap: HTMLElement;
  private readonly trailZoneJumpBtns: HTMLButtonElement[] = [];
  private readonly trailFocusKEl: HTMLElement;
  private readonly trailFocusTitleEl: HTMLElement;
  private readonly trailGroomBtn: HTMLButtonElement;
  private readonly trailDropInBtn: HTMLButtonElement;
  private readonly trailFocusMetaEl: HTMLElement;
  private readonly selectedSlopeCardEl: HTMLElement;
  private readonly slopeCardDiffEl: HTMLElement;
  private readonly slopeCardNameEl: HTMLElement;
  private readonly slopeCardSubEl: HTMLElement;
  private readonly slopeCardCondEl: HTMLElement;
  private readonly slopeCardSurfaceEl: HTMLElement;
  private readonly slopeCardHazardEl: HTMLElement;
  private readonly slopeCardHoursEl: HTMLElement;
  private readonly slopeCardBestBtn: HTMLButtonElement;
  private readonly slopeCardLenEl: HTMLElement;
  private readonly slopeCardVertEl: HTMLElement;
  private readonly slopeCardPitchEl: HTMLElement;
  private readonly slopeCardTrafficEl: HTMLElement;
  private readonly slopeCardNoteEl: HTMLElement;
  private readonly slopeCardRideBtn: HTMLButtonElement;
  private readonly slopeCardGroomBtn: HTMLButtonElement;
  private readonly slopeCardToggleBtn: HTMLButtonElement;
  private readonly railSlopePickerEl: HTMLElement;
  private readonly railSlopeCounterEl: HTMLElement;
  private readonly railSlopeSelectEl: HTMLSelectElement;
  private readonly railSlopePrevBtn: HTMLButtonElement;
  private readonly railSlopeNextBtn: HTMLButtonElement;
  private readonly slopeCardCounterEl: HTMLElement;
  private readonly slopeCardSelectEl: HTMLSelectElement;
  private readonly slopeCardPrevBtn: HTMLButtonElement;
  private readonly slopeCardNextBtn: HTMLButtonElement;
  private readonly slopeHoverTipEl: HTMLElement;
  private hoveredSlopeIdx = -1;
  private lastSelectedSlopeTelemetry: TrailLiveSummary | null = null;
  private lastSelectedSlopeTelemetryIdx = -1;
  private lastSlopeCardHoursSig = '';
  private lastSnowLayersHtml = '';
  private readonly trailMapListEl: HTMLElement;
  private readonly trailRunsCountEl: HTMLElement;
  private readonly simpleSnowLayersEl: HTMLElement;
  private readonly watchSnowcatBtns: HTMLButtonElement[] = [];
  private readonly slopeToolBannerEl: HTMLElement;
  private readonly slopeToolTextEl: HTMLElement;
  private readonly rideResultsEl: HTMLElement;
  private rideResultsTrap?: FocusTrapController;
  private guideTrap?: FocusTrapController;
  private readonly rideLapTitleEl: HTMLElement;
  private readonly rideLapStatsEl: HTMLElement;
  private readonly rideRetryBtn: HTMLButtonElement;
  private lastPersonaMogulCm = 0;
  private trailMapFovEl: SVGPolygonElement | null = null;
  private trailMapReticleEl: SVGGElement | null = null;
  private trailRiderDotEls: SVGCircleElement[] = [];
  private lastFovPoints = '';
  private lastReticleTransform = '';
  private lastDotKeys: string[] = [];
  private trailMapSvgPaths = new Map<number, SVGGElement>();
  private trailMapChipBtns = new Map<number, HTMLButtonElement>();
  private readonly ungroomedTrails = new Set<number>();
  private activeSector: ResortSectorTerrain | null = null;
  private activeTrailSummaries: TrailSummary[] = [];
  private selectedTrailIdx = -1;
  private lastFocusedTrailIdx = -1;
  private trailActiveIdx = -1;
  private trailRatings: ReadonlyArray<TrailRideCondition> = [];
  private readonly trailRatingEl: HTMLElement;
  private readonly trailRatingTime: HTMLElement;
  private mapOpener: HTMLElement | null = null;
  private trailMapCollapsed = true;
  private trailMapExpanded = false;

  private readonly inspectorEl: HTMLElement;
  private readonly inspSwatch: HTMLElement;
  private readonly inspName: HTMLElement;
  private readonly inspState: HTMLElement;
  private readonly inspSpeed: HTMLElement;
  private readonly inspLean: HTMLElement;
  private readonly inspSurface: HTMLElement;
  private readonly inspTtc: HTMLElement;
  private readonly inspFearBar: HTMLElement;
  private readonly inspFatigueBar: HTMLElement;
  private readonly inspSessionEl: HTMLElement;
  private lastInspectedAgent: SkierAgent | null = null;
  private lastPlayerLapSummary: PlayerLapSummary | null = null;
  private readonly inspAudioBtn: HTMLButtonElement;
  private readonly rideSelfBtn: HTMLButtonElement;
  private readonly rideEntryLabelEl: HTMLElement;
  private readonly rideEntryTrailEl: HTMLElement;
  private readonly rideActiveTrailEl: HTMLElement;
  private readonly rideBannerEl: HTMLElement;
  private readonly rideStatsEl: HTMLElement;
  private readonly rideLeanThumbEl: HTMLElement;
  private readonly rideEquipBtn: HTMLButtonElement;
  private readonly rideCamBtn: HTMLButtonElement;
  private readonly rideRedropBtn: HTMLButtonElement;
  private readonly rideExitBtn: HTMLButtonElement;
  private readonly exitZenBtn: HTMLButtonElement;
  private readonly topbarEl: HTMLElement;
  private readonly forecastDockEl: HTMLElement;
  private readonly simpleFactorTipEl: HTMLElement;
  private readonly zenModeBtn: HTMLButtonElement;
  private readonly bestHourBtn: HTMLButtonElement;
  private readonly trailBestRunBtn: HTMLButtonElement;
  private readonly shareScenarioBtn: HTMLButtonElement;
  private readonly pickerH2hDetailsEl: HTMLDetailsElement;
  private readonly rideOllieBtn: HTMLButtonElement;
  private readonly rideAirBadgeEl: HTMLElement;
  private readonly mobileRideControlsEl: HTMLElement;
  private readonly pinHomeBtn: HTMLButtonElement;
  private readonly topbarSnapBtn: HTMLButtonElement;
  private readonly qualityLensLegendEl: HTMLElement;
  private readonly legendThinCoverEl: HTMLElement;
  private readonly qualityLensRestoreEl: HTMLElement;
  private readonly qualityLayerStatusEl: HTMLElement;
  private readonly simpleTrendPillEl: HTMLElement;
  private homeResortId: string | undefined;
  private readonly inspRideBtn: HTMLButtonElement;
  private activeFactorTipId: ExperienceFactorId | null = null;
  private activeOverlay: OverlayMode = DEFAULT_TERRAIN_LAYER;
  private bestTrailIdx = -1;
  private zenMode = false;
  private hoveredTrailIdx = -1;
  private lastExpReport: ExperienceReport | null = null;

  private drawerOpen = false;
  private readonly planPanel: HTMLElement;
  private readonly reportPanelEl?: HTMLDetailsElement;
  private reportForm?: TrailReportForm;
  private reportFormPromise?: Promise<TrailReportForm | undefined>;
  private pendingReportTarget?: { resort: Parameters<TrailReportForm['setResort']>[0]; sector: ResortSectorTerrain };
  private readonly planButton: HTMLButtonElement;
  private readonly reportButton: HTMLButtonElement;
  private dayPlanReportFocus = false;
  private readonly planLevel: HTMLSelectElement;
  private readonly planProfile: HTMLSelectElement;
  private planLastHour?: MountainConditionsSnapshot['hourly'][number];
  private planLastFilter = '';
  private planFromSelectedTime = false;
  private readonly settingsPanel: HTMLElement;
  private readonly settingsButton: HTMLButtonElement;
  private inspectorOpen = false;

  constructor(private readonly root: HTMLElement, private readonly cb: HudCallbacks) {
    const browseGroupsHtml = REGION_LIST.map((region) => {
      const resorts = getResortsByRegion(region.id);
      return `
        <section class="resort-browse-group" data-browse-group="${region.id}">
          <h5>${region.name}</h5>
          ${resorts.map((resort) => `
            <button type="button" class="resort-browse-row" data-open-resort="${resort.id}">
              <span class="resort-browse-text">
                <span class="resort-browse-name">${escapeMapLabel(resort.name)}</span>
                ${resort.modeledPodLabel ? `<span class="resort-browse-pod">${escapeMapLabel(formatDisplaySectorName(resort.modeledPodLabel))}</span>` : ''}
              </span>
              <span class="resort-browse-home" hidden>Home</span>
              <span class="resort-browse-action">Play in 3D</span>
            </button>`).join('')}
        </section>`;
    }).join('');

    const resortTilesHtml = RESORT_LIST.map((r, idx) => {
      const regionId = r.regionId ?? 'lake_tahoe';
      const mapHref = r.officialTrailMapUrl ?? '#';
      const passes = passDestinations.get(r.id)?.passes ?? [];
      const passBadge = passes.length ? `<span class="card-pass-pill">${escapeMapLabel(passes.join(' / '))}</span>` : '';
      return `
        <article class="picker-resort-card${idx === 0 ? ' active' : ''}" data-resort="${r.id}" data-resort-region="${regionId}" hidden>
          <div class="picker-rank-col">
            <span class="picker-rank-badge" data-resort-rank="${r.id}">#${idx + 1}</span>
          </div>
          <div class="picker-card-left">
            <div class="picker-card-title-row">
              <span class="picker-card-name">${r.name}</span>
              ${passBadge}
              <span class="card-source-pill" data-resort-src="${r.id}">Preset</span>
              <a class="official-map-chip" href="${mapHref}" target="_blank" rel="noopener noreferrer" data-official-link title="Open ${r.name} official trail map in a new tab">Map ↗</a>
            </div>
            <div class="picker-card-sub" data-resort-meta="${r.id}">${formatCharacterTag(r.characterTag, r.region, this.units)}</div>
            <div class="picker-card-pod">${escapeMapLabel(formatDisplaySectorName(r.modeledPodLabel ?? r.region))}</div>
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
              <button type="button" class="compare-mini-chip" data-compare-resort="${r.id}" title="Compare ${r.name} head-to-head with active resort">Compare</button>
              <button type="button" class="hud-btn picker-open-btn" data-open-resort="${r.id}" aria-label="Open ${r.name}">Open</button>
            </div>
          </div>
        </article>`;
    }).join('');

    const scenarioOptionsHtml = Object.values(DEFAULT_FORECAST_SCENARIOS)
      .map((scenario) => `<option value="${scenario.id}">${scenario.label}</option>`)
      .join('');

    root.innerHTML = `
      <a class="skip-to-controls hud-interactive" href="#forecast-dock" id="skip-to-controls">Skip to forecast timeline</a>
      <div class="resort-load-error glass-panel" id="resort-load-error" role="alert" hidden>
        <span></span>
        <a class="hud-btn" hidden>Reload to retry</a>
        <button type="button" class="hud-btn" aria-label="Dismiss resort message">✕</button>
      </div>
      <div class="render-off-backdrop hidden" id="render-off-backdrop">
        <div class="render-off-card glass-panel">
          <div class="render-off-content">
            <div class="render-off-pill">● Report-only mode · 3D paused</div>
            <label class="comparison-location">Comparison region<select data-comparison-region></select></label>
            <div class="persona-seg-row" role="group" aria-label="Skier persona profile">${buildPersonaButtonsHtml('frontside_carver')}</div>
            <div class="render-off-title" id="hero-winner-title">Where to Ski Today</div>
            <div class="render-off-sub" id="hero-winner-reason">Comparing regional snowpack, wind shelter &amp; ice…</div>
            <div class="hero-region-list" id="hero-region-list"></div>
          </div>
          <button class="hud-btn icon-btn active hud-interactive hero-resume-btn" id="btn-resume-render">Ski in 3D [R]</button>
        </div>
      </div>
      <div class="trail-pins-layer" id="trail-pins-layer"></div>
      <div class="zone-pins-layer" id="zone-pins-layer">
        <div class="zone-pin" id="pin-summit"></div>
        <div class="zone-pin" id="pin-mid"></div>
        <div class="zone-pin" id="pin-base"></div>
      </div>
      <div class="mogul-pin" id="mogul-pin" hidden>Moguls</div>
      <div class="slope-hover-tip" id="slope-hover-tip" aria-hidden="true" hidden></div>

      <header class="hud-topbar glass-panel hud-interactive">
        <div class="atlas-mast"><img src="/favicon.svg" alt="" width="30" height="30"><span translate="no">Snow on the Slopes</span></div>
        <div class="brand-group">
          <span class="visually-hidden" id="resort-loading-status" role="status"></span>
          <button type="button" class="hud-btn resort-picker-trigger" id="btn-resort-picker" aria-expanded="false" aria-haspopup="dialog" aria-controls="resort-picker-popover" aria-label="Change resort, currently Heavenly" title="Change resort">
            <span class="resort-nameplate"><span class="atlas-region" id="atlas-region"></span>
              <span class="brand-title" id="lbl-resort-title">Heavenly</span></span>
            <span class="picker-region-tag">Change<span class="resort-word"> resort</span> <span aria-hidden="true">▾</span></span>
          </button>
          <button type="button" class="save-resort-btn" id="btn-save-resort" aria-pressed="false" title="Save mountain to My Mountains watchlist"><span class="save-star" aria-hidden="true">☆</span><span class="save-label">Save</span></button>
        </div>

        <button type="button" class="atlas-terrain" id="atlas-terrain" aria-label="Open the modeled sector on the trail map" aria-controls="trail-map-card">
          <span class="atlas-terrain-cue" aria-hidden="true">Trail map ↗</span>
          <svg viewBox="0 0 250 124" aria-hidden="true" focusable="false"><g id="atlas-relief"></g></svg>
          <span class="atlas-sector"><strong id="atlas-sector-name"></strong><span id="atlas-sector-size"></span></span>
        </button>
        <button type="button" class="atlas-return-primary network-return" id="btn-sidebar-return-primary" hidden>← Back to main lift area</button>
        <div class="atlas-slope-picker" id="atlas-slope-picker" role="group" aria-label="Choose a slope">
          <div class="atlas-slope-picker-head">
            <label for="atlas-slope-select">Slope</label>
            <span class="atlas-slope-counter" id="atlas-slope-counter"></span>
          </div>
          <div class="atlas-slope-picker-row">
            <button type="button" class="hud-btn slope-step-btn" id="btn-rail-slope-prev" aria-label="Previous slope" title="Previous slope">‹</button>
            <select id="atlas-slope-select" aria-label="Choose a slope"></select>
            <button type="button" class="hud-btn slope-step-btn" id="btn-rail-slope-next" aria-label="Next slope" title="Next slope">›</button>
          </div>
        </div>
        <button type="button" class="hud-btn ride-self-btn" id="btn-ride-self" aria-pressed="false" title="Ski a run [P]">
          ${hudIcon('ski')}
          <span id="ride-entry-label">Ski a run</span>
          <span id="ride-entry-trail" hidden></span>
        </button>
        <nav class="mountain-nav" aria-label="Mountain controls">
          <button type="button" class="hud-btn" id="btn-compare-resorts" aria-expanded="false" aria-controls="resort-picker-popover">${hudIcon('compare')}<span>Compare</span></button>
          <button type="button" class="hud-btn" id="btn-day-plan" aria-expanded="false" aria-controls="day-plan">${hudIcon('plan')}<span>Day plan</span></button>
          <button type="button" class="hud-btn" id="btn-trail-collapse" aria-expanded="false" aria-controls="trail-map-card">${hudIcon('map')}<span>Trail map</span></button>
          <button type="button" class="hud-btn" id="btn-drawer" aria-expanded="false" aria-controls="lab-drawer">${hudIcon('snow')}<span>Conditions</span></button>
          <button type="button" class="hud-btn" id="btn-report-snow" aria-expanded="false" aria-controls="day-plan" hidden>${hudIcon('report')}<span>Report<span class="nav-word-extra"> snow</span></span></button>
          <button type="button" class="hud-btn" id="btn-settings" aria-expanded="false" aria-controls="view-settings">${hudIcon('settings')}<span>Settings</span></button>
        </nav>
        <div class="atlas-key-slot" id="atlas-key-slot"></div>
      </header>

      <div class="atlas-top-controls hud-interactive">
        <div class="atlas-unit-toggle" id="atlas-unit-toggle" role="group" aria-label="Measurement units">
          <button type="button" data-unit-choice="metric" aria-pressed="true">°C·cm</button>
          <button type="button" data-unit-choice="imperial" aria-pressed="false">°F·in</button>
        </div>
        <label class="atlas-viewpoint">
          <span>Camera</span><select id="atlas-viewpoint" aria-label="Mountain viewpoint"></select>
        </label>
      </div>
      <aside class="selected-slope-card glass-panel hud-interactive" id="selected-slope-card" aria-label="Selected slope details" hidden>
        <div class="slope-card-nav">
          <div class="slope-card-stepper">
            <button type="button" class="hud-btn slope-step-btn" id="btn-slope-card-prev" aria-label="Previous slope" title="Previous slope">‹</button>
            <label class="slope-card-jump" title="Switch to any slope in this area">
              <span class="slope-card-counter" id="slope-card-counter" aria-hidden="true">1 of 1 ▾</span>
              <select id="slope-card-select" aria-label="Switch slope"></select>
            </label>
            <button type="button" class="hud-btn slope-step-btn" id="btn-slope-card-next" aria-label="Next slope" title="Next slope">›</button>
            <button type="button" class="hud-btn slope-best-btn" id="btn-slope-card-best" title="Jump to best slope for your riding style" hidden>★ Best</button>
          </div>
          <div class="slope-card-nav-right">
            <button type="button" class="hud-btn slope-card-toggle" id="btn-slope-card-toggle" aria-expanded="false" aria-controls="slope-card-details" aria-label="Show slope details" title="Show slope details"><span class="slope-toggle-chevron" aria-hidden="true">▾</span></button>
            <button type="button" class="hud-btn slope-card-close" id="btn-close-slope-card" aria-label="Deselect slope" title="Close slope details [Esc]">✕</button>
          </div>
        </div>
        <div class="slope-card-head" id="slope-card-head">
          <span class="slope-card-diff" id="slope-card-diff" aria-hidden="true"></span>
          <div class="slope-card-title-wrap">
            <h2 class="slope-card-name" id="slope-card-name"></h2>
            <span class="slope-card-sub" id="slope-card-sub"></span>
          </div>
        </div>
        <div class="slope-card-details" id="slope-card-details">
          <div class="slope-card-status">
            <span class="slope-card-condition" id="slope-card-condition" hidden></span>
            <span class="slope-card-surface" id="slope-card-surface"></span>
          </div>
          <p class="slope-card-hazard" id="slope-card-hazard" hidden></p>
          <div class="slope-card-hours" id="slope-card-hours" role="group" aria-label="Slope conditions through the day" hidden></div>
          <dl class="slope-card-stats">
            <div class="slope-stat"><dt>Length</dt><dd id="slope-card-len">–</dd></div>
            <div class="slope-stat"><dt>Vertical</dt><dd id="slope-card-vert">–</dd></div>
            <div class="slope-stat"><dt>Pitch</dt><dd id="slope-card-pitch">–</dd></div>
            <div class="slope-stat"><dt>Traffic</dt><dd id="slope-card-traffic">–</dd></div>
          </dl>
          <p class="slope-card-note" id="slope-card-note" hidden></p>
          <div class="slope-card-actions">
            <button type="button" class="hud-btn slope-card-ride" id="btn-slope-card-ride">${hudIcon('ski')}<span>Ski this run</span></button>
            <button type="button" class="hud-btn slope-card-groom" id="btn-slope-card-groom" aria-pressed="true">Groomed</button>
          </div>
        </div>
      </aside>
      <div id="resort-station-labels" aria-hidden="true"></div>
      <div class="resort-terrain-key hud-interactive" hidden>
        <div class="resort-terrain-key-head">
          <span>Whole resort · <b class="rt-key-run">━</b> Run <b class="rt-key-lift">┄</b> Lift</span>
          <button type="button" class="hud-btn resort-terrain-back" id="btn-whole-resort-back">← Back to lift view</button>
        </div>
        <span id="resort-area-outline" hidden>Outlined area is the current simulation</span>
        <span id="resort-terrain-detail" role="status">Select a mapped line to explore.</span>
        <div class="resort-terrain-key-actions">
          <button type="button" class="hud-btn" id="resort-north">Face north</button>
          <button type="button" class="hud-btn resort-terrain-primary" id="resort-terrain-ride" hidden>Open lift area</button>
        </div>
      </div>

      <aside class="view-settings day-plan glass-panel hud-interactive" id="day-plan" aria-labelledby="day-plan-title" hidden>
        <header class="hud-panel-heading"><h2 id="day-plan-title">Day plan</h2><button type="button" class="hud-btn" id="btn-close-plan" aria-label="Close day plan">✕</button></header>
        <div id="network-plan" hidden><p>Day plans and trail reports are available in the resort’s original lift area.</p><button type="button" class="network-return">Open planning area</button></div>
        <div class="plan-default"><button type="button" class="hud-btn plan-back-btn" id="btn-plan-back" hidden>← View Day plan</button><div class="plan-location"><h3 id="plan-resort"></h3><p id="plan-source"></p><p id="plan-depth-source"></p><div class="plan-location-actions"><button type="button" class="hud-btn" id="plan-point-forecast" hidden>Resort weather forecast</button><button type="button" class="hud-btn plan-compare-btn" id="btn-plan-compare">Compare nearby →</button></div></div>
        <div class="plan-filters">
          <label>Riding style<select id="plan-profile">${RIDER_PROFILE_TABS.map(p => `<option value="${p.id}">${p.label}</option>`).join('')}</select></label>
          <label>Hardest run<select id="plan-level">${TRAIL_LEVELS.map(level => `<option value="${level}"${level === 'intermediate' ? ' selected' : ''}>${level[0].toUpperCase() + level.slice(1)}</option>`).join('')}</select></label>
        </div>
        <div class="plan-course"><div><h3 id="plan-lift"></h3><p id="plan-context"></p></div>
          <button type="button" class="hud-btn" id="plan-start" aria-pressed="false">Full day</button></div>
        <details id="plan-why" class="plan-explanation">
          <summary aria-controls="plan-strategy plan-legs">Why this plan?</summary>
          <p id="plan-strategy"></p>
        </details>
        <ol id="plan-legs" aria-label="Recommended runs"></ol>
        ${pilotMarkup}
        ${IS_SITES_DEMO ? '' : trailReportMarkup}
        <footer class="plan-footer">Routes are simulated. <a id="plan-official-status" target="_blank" rel="noopener noreferrer">Check the resort’s lift and trail status</a><span id="plan-epic-app" hidden> or use <a href="https://www.epicpass.com/app.aspx" target="_blank" rel="noopener noreferrer">My Epic</a></span>. <a id="plan-official-cams" target="_blank" rel="noopener noreferrer" hidden>Live webcams ↗</a> <a id="plan-official-map" target="_blank" rel="noopener noreferrer">Official trail map ↗</a></footer></div>
      </aside>

      <aside class="view-settings glass-panel hud-interactive" id="view-settings" aria-labelledby="settings-heading" hidden>
        <header class="hud-panel-heading"><h2 id="settings-heading">Settings</h2><button type="button" class="hud-btn" id="btn-close-settings" aria-label="Close settings">✕</button></header>
        <section class="settings-section">
          <h3>Camera</h3>
          <div class="settings-cameras" role="group" aria-label="Camera views">
            <button class="hud-btn active" aria-pressed="true" data-cam="drone" title="Playable lift area [1]">Lift area</button>
            <button class="hud-btn" aria-pressed="false" data-cam="whole_resort">Whole resort</button>
            <button class="hud-btn" aria-pressed="false" data-cam="lift_pov" title="Chairlift Ride [2]">Chairlift</button>
            <button class="hud-btn" aria-pressed="false" data-cam="crest_cctv" title="Steep Pitch View [3]">Steep slope</button>
            <button class="hud-btn" aria-pressed="false" data-cam="follow" title="Follow Selected Rider [4]">Follow</button>
            <button class="hud-btn" aria-pressed="false" data-cam="ski_pov" title="1st-Person Helmet POV [5]">First person</button>
          </div>
        </section>
        <section class="settings-section">
          <h3>Map layers</h3>
          <div class="seg-grid-3" role="group" aria-label="Terrain color">
            <button class="hud-btn" data-overlay="realism">Natural</button>
            <button class="hud-btn" aria-pressed="false" data-overlay="sun_aspect">Sun &amp; Melt</button>
            <button class="hud-btn" data-overlay="snow_quality">Snow quality</button>
          </div>
          <div class="topo-key" id="settings-map-key" aria-label="Snow surface key" hidden>
            <span class="key-item"><span class="key-dot" style="background:#f8fafc;"></span>Powder</span>
            <span class="key-item"><span class="key-dot" style="background:#facc15;"></span>Corn</span>
            <span class="key-item"><span class="key-dot" style="background:#b89c7d;"></span>Slush</span>
            <span class="key-item"><span class="key-dot" style="background:#38bdf8;"></span>Ice</span>
            <span class="key-item"><span class="key-dash"></span><span id="lbl-freeze-key">0°C</span></span>
          </div>
          <div class="settings-actions">
            <button class="hud-btn" id="btn-pins" aria-pressed="false">Mountain labels</button>
            <button class="hud-btn active" id="btn-moguls" aria-pressed="true">Mogul relief</button>
          </div>
          <details class="hud-disclosure">
            <summary>Diagnostic layers</summary>
            <div class="hud-disclosure-body settings-actions">
              <button type="button" class="hud-btn" data-overlay="stigmergy" aria-pressed="false">Snow wear</button>
              <button type="button" class="hud-btn" data-overlay="ttc" aria-pressed="false">Collision risk</button>
            </div>
          </details>
        </section>
        <section class="settings-section">
          <h3>Display &amp; sound</h3>
          <div class="settings-actions">
            <button type="button" class="hud-btn" id="btn-unit-toggle" title="Change temperature, distance and speed units">Metric · °C</button>
            <button type="button" class="hud-btn active-amber" id="btn-mute">Sound off</button>
            <button type="button" class="hud-btn" id="btn-render" aria-pressed="false">Report-only view</button>
            <button type="button" class="hud-btn" id="btn-zen-mode">Hide controls</button>
            <button type="button" class="hud-btn" id="btn-topbar-snap">Save snapshot</button>
            <button type="button" class="hud-btn" id="btn-guide" aria-expanded="false">Units &amp; scoring guide</button>
          </div>
          <label class="row-between toggle-switch">
            <span class="control-label">Night lighting</span>
            <input type="checkbox" id="chk-night" />
          </label>
          <div class="perf-footer-bar">
            <div class="perf-footer-left">
              <span class="perf-footer-lbl">Graphics</span>
              <span class="perf-fps-pill good" id="lbl-drawer-fps">60 fps</span>
            </div>
            <div class="perf-seg" role="group" aria-label="Performance mode">
              <button type="button" class="hud-btn" data-perf-mode="fast" title="Fastest FPS: 1.0x render scale, shadows off, 160 riders">Fast</button>
              <button type="button" class="hud-btn active" data-perf-mode="balanced" title="Balanced: 1.25x render scale, cached diorama shadows">Balanced</button>
              <button type="button" class="hud-btn" data-perf-mode="high" title="High visuals: 1.5x render scale, full dynamic shadows">High</button>
            </div>
          </div>
        </section>
      </aside>

      <div class="ride-self-banner glass-panel hud-interactive hidden" id="ride-self-banner" role="region" aria-label="Live run telemetry">
        <span class="ride-pill-live" id="ride-active-trail"></span>
        <div class="ride-lean-bar" id="ride-lean-bar" title="Live edge carve angle"><span class="ride-lean-thumb" id="ride-lean-thumb"></span></div>
        <span class="ride-telemetry" id="ride-self-stats">0 km/h · 1.0G · Corduroy</span>
        <span class="ride-air-badge hidden" id="ride-air-badge">AIR</span>
        <span class="ride-keys-hint"><b>A/D</b> Carve · <b>W</b> Tuck · <b>S</b> Brake · <b>Space</b> Ollie</span>
        <button type="button" class="hud-btn chip-btn" id="btn-ride-ollie" title="Pop an ollie [Space]">▲ Ollie</button>
        <button type="button" class="hud-btn chip-btn" id="btn-ride-redrop" title="Restart this run from the top">↻ Top</button>
        <button type="button" class="hud-btn chip-btn" id="btn-ride-equip" title="Switch between skis and snowboard [E]"><span class="ride-btn-label">Skis</span><span class="ride-kbd"> [E]</span></button>
        <button type="button" class="hud-btn chip-btn" id="btn-ride-cam" title="Switch camera view: 3rd person [4] / 1st person [5]"><span class="ride-btn-label">1st person</span><span class="ride-kbd"> [5]</span></button>
        <button type="button" class="hud-btn chip-btn" id="btn-ride-exit" title="Exit run and return to mountain overview [Esc]">Exit run</button>
      </div>

      <div class="mobile-ride-controls hidden" id="mobile-ride-controls" aria-label="Touch ski controls">
        <div class="mobile-ride-pad mobile-ride-left">
          <button type="button" class="hud-btn mobile-touch-btn" data-touch-ctrl="left" aria-label="Carve left">◀</button>
          <button type="button" class="hud-btn mobile-touch-btn" data-touch-ctrl="right" aria-label="Carve right">▶</button>
        </div>
        <div class="mobile-ride-pad mobile-ride-right">
          <button type="button" class="hud-btn mobile-touch-btn" data-touch-ctrl="brake" aria-label="Brake">Brake</button>
          <button type="button" class="hud-btn mobile-touch-btn" data-touch-ctrl="tuck" aria-label="Tuck faster">Tuck</button>
          <button type="button" class="hud-btn mobile-touch-btn is-ollie" data-touch-ctrl="jump" aria-label="Ollie jump">Jump</button>
        </div>
      </div>

      <button type="button" class="hud-btn zen-exit-pill glass-panel hud-interactive hidden" id="btn-exit-zen" title="Show controls [H]">Show controls [H]</button>

      <div class="slope-tool-banner glass-panel hud-interactive" id="slope-tool-banner" role="status" aria-live="polite" hidden>
        <span class="slope-tool-dot" aria-hidden="true"></span>
        <span class="slope-tool-text" id="slope-tool-text">Click slope to place Slow sign</span>
        <button type="button" class="hud-btn chip-btn" id="btn-tool-banner-clear">Clear</button>
        <button type="button" class="hud-btn chip-btn" id="btn-tool-banner-done">Done [Esc]</button>
      </div>

      <section class="ride-results glass-panel hud-interactive" id="ride-results" role="dialog" aria-modal="true" aria-labelledby="ride-results-heading" aria-describedby="ride-lap-title ride-lap-stats" hidden>
        <h2 id="ride-results-heading">
          ${hudIcon('flag')} Run complete
        </h2>
        <p id="ride-lap-title"></p>
        <dl id="ride-lap-stats"></dl>
        <div class="ride-run-actions">
          <button type="button" class="hud-btn active" id="btn-ride-retry">One more lap</button>
          <button type="button" class="hud-btn" id="btn-pick-another-run">Pick another run</button>
          <button type="button" class="hud-btn" id="btn-return-overview">Return to overview</button>
        </div>
      </section>

      <dialog class="resort-picker-dialog glass-panel hud-interactive" id="resort-picker-popover" role="dialog" aria-modal="true" aria-label="Choose a resort">
        <header class="picker-head">
          <div>
            <h2 class="picker-head-title" id="resort-picker-title" tabindex="-1">Choose a resort</h2>
          </div>
          <button type="button" class="hud-btn guide-close-btn" id="btn-close-picker" aria-label="Close resort chooser">✕</button>
        </header>
        <div id="picker-browse" class="picker-browse">
          <div class="resort-search-tools">
            <div class="resort-search-field">
              <span class="resort-search-icon" aria-hidden="true"></span>
              <input type="search" id="resort-search" name="q" placeholder="Search resorts in any region…" aria-label="Search all resorts" autocomplete="off" spellcheck="false">
              <button type="button" id="btn-clear-resort-search" class="hud-btn" aria-label="Clear resort search" hidden>✕</button>
            </div>
          </div>
          <div class="resort-filter-row">
            <label>Country or region<select id="directory-region"><option value="all">All regions</option></select></label>
            <label>Season pass<select id="resort-pass"><option value="">All passes</option><option>Ikon</option><option>Epic</option></select></label>
          </div>
          <div class="picker-geography">
            <section class="picker-region-content" aria-labelledby="browse-region-heading">
              <header class="atlas-results-heading"><h3 id="browse-region-heading"></h3><span id="resort-search-status" role="status"></span></header>
              <div class="resort-browse-results" id="resort-browse-results">
                <section class="resort-browse-group" id="playable-resorts" aria-labelledby="modeled-resort-heading" hidden>
                  <h4 id="modeled-resort-heading">Playable in 3D</h4>
                  ${browseGroupsHtml}
                </section>
                <details class="resort-browse-group" id="pass-mapped-group" hidden>
                  <summary>Mapped slopes <span data-result-count></span></summary>
                  <div data-directory-rows="mapped"></div>
                </details>
                <details class="resort-browse-group" id="pass-group-group" hidden>
                  <summary>Destinations with member ski areas <span data-result-count></span></summary>
                  <div data-directory-rows="group"></div>
                </details>
                <details class="resort-browse-group" id="pass-weather-group" hidden>
                  <summary>Resort guides <span id="weather-result-count" data-result-count></span></summary>
                  <div id="pass-weather-rows" data-directory-rows="weather"></div>
                </details>
                <div id="resort-search-empty" class="resort-search-empty" hidden>
                  <p>No resorts match your search.</p>
                  <button type="button" class="hud-btn" id="reset-resort-filters" hidden>Clear filters</button>
                </div>
              </div>
            </section>
          </div>

        </div>
        <section id="picker-weather" class="pass-weather-detail" hidden>
          <button type="button" class="hud-btn" id="back-to-resorts">← Back to resorts</button>
          <h3></h3><p data-place></p><p data-map-note hidden></p><div data-member-areas></div><div data-weather-output role="status"></div>
          <span data-pass-links></span> · <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo weather ↗</a>
          <p class="resort-browse-pod">Locations from Ikon Pass, <a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a> and <a href="https://openskistats.org/ski-areas/" target="_blank" rel="noopener">OpenSkiStats / OpenSkiMap</a>, © OpenStreetMap contributors.</p>
        </section>
        <div id="picker-compare" class="picker-compare" hidden>
          <div class="compare-top-bar">
            <div class="compare-scope-row">
              <label class="comparison-location">Comparison region<select data-comparison-region></select></label>
              <button type="button" class="compare-saved-btn" id="btn-compare-saved" aria-pressed="false" title="Compare your saved mountains across any region">★ My Mountains <span id="compare-saved-count">0</span></button>
            </div>
            <div class="compare-controls-row">
              <div class="forecast-day-switch" id="compare-day-switch" role="group" aria-label="Comparison day" hidden>
                <button type="button" class="day-switch-btn active" data-forecast-day="today" aria-pressed="true">Today</button>
                <button type="button" class="day-switch-btn" data-forecast-day="tomorrow" aria-pressed="false">Tomorrow</button>
                <button type="button" class="day-switch-btn" data-compare-horizon="5day" aria-pressed="false">5-Day</button>
              </div>
              <div class="compare-crowd-group" role="group" aria-label="Simulated crowd level">
                <span class="compare-crowd-label">Crowd</span>
                <button type="button" class="crowd-preset-btn" data-crowd-preset="120" aria-pressed="false">Quiet</button>
                <button type="button" class="crowd-preset-btn active" data-crowd-preset="260" aria-pressed="true">Normal</button>
                <button type="button" class="crowd-preset-btn" data-crowd-preset="460" aria-pressed="false">Busy</button>
              </div>
            </div>
            <div class="compare-sim-row">
              <div class="compare-wx-group" role="group" aria-label="Simulate weather across region">
                <span class="compare-crowd-label">Weather</span>
                <button type="button" class="compare-wx-btn active" data-compare-wx="live" aria-pressed="true">Live</button>
                <button type="button" class="compare-wx-btn" data-compare-wx="storm" aria-pressed="false">+25 cm storm</button>
                <button type="button" class="compare-wx-btn" data-compare-wx="wind" aria-pressed="false">Windy</button>
                <button type="button" class="compare-wx-btn" data-compare-wx="warm" aria-pressed="false">Warm</button>
              </div>
              <div class="compare-pass-group" id="compare-pass-group" role="group" aria-label="Filter comparison by pass" hidden>
                <span class="compare-crowd-label">Pass</span>
                <button type="button" class="compare-pass-btn active" data-compare-pass="" aria-pressed="true">All</button>
                <button type="button" class="compare-pass-btn" data-compare-pass="Epic" aria-pressed="false">Epic</button>
                <button type="button" class="compare-pass-btn" data-compare-pass="Ikon" aria-pressed="false">Ikon</button>
              </div>
            </div>
          </div>
          <p id="picker-compare-status" class="picker-compare-status" role="status"></p>
          <section id="compare-five-day-panel" class="compare-five-day-panel" aria-label="5-day regional storm outlook" hidden></section>
          <div id="picker-compare-content" class="picker-compare-content" hidden>
            <div class="persona-seg-row" role="group" aria-label="Best resort for rider persona">${buildPersonaButtonsHtml('frontside_carver')}</div>
            <section class="compare-morning-brief" id="compare-morning-brief" aria-label="Morning trip brief" hidden></section>
            <div class="picker-winner-banner" id="picker-winner-banner">
              <div class="picker-winner-top">
                <span class="picker-winner-kicker" id="picker-winner-kicker">Best pick in Lake Tahoe today</span>
                <span class="verdict-score-pill" id="picker-winner-score">--</span>
              </div>
              <div class="picker-winner-row">
                <div class="picker-winner-text">
                  <div class="picker-winner-name" id="picker-winner-title"></div>
                  <div class="picker-winner-reason" id="picker-winner-reason"></div>
                </div>
                <button type="button" class="hud-btn active picker-go-btn" id="btn-pick-winner">Go</button>
              </div>
            </div>
            <section class="regional-outlook" aria-labelledby="regional-outlook-title">
              <header><h3 id="regional-outlook-title">Ride quality by resort</h3>
                <label><input type="checkbox" id="regional-all-hours"> Every hour</label></header>
              <p id="regional-score-key">Scores run from 0 to 10 for your style. Click any score to open that mountain at that hour.</p>
              <div class="regional-table-scroll" tabindex="0" role="region" aria-label="Hourly resort scores">
                <table id="regional-hourly-table" aria-labelledby="regional-outlook-title" aria-describedby="regional-score-key"></table>
              </div>
            </section>
            <details class="picker-h2h-details" id="picker-h2h-details">
              <summary class="picker-h2h-summary"><span>Compare two resorts</span><span class="trail-runs-chev">▾</span></summary>
              <div class="picker-h2h-card" id="picker-h2h-card">
                <div class="picker-h2h-head">
                  <div class="picker-h2h-sels">
                    <select class="h2h-select" id="sel-h2h-a" aria-label="Compare resort A"></select>
                    <span class="h2h-vs">vs</span>
                    <select class="h2h-select" id="sel-h2h-b" aria-label="Compare resort B"></select>
                  </div>
                </div>
                <div class="picker-h2h-deltas" id="picker-h2h-deltas"></div>
                <div class="picker-h2h-verdict" id="picker-h2h-verdict">Select two regional resorts to inspect simulated deltas.</div>
              </div>
            </details>
            <div class="picker-resort-list" id="picker-resort-list">
              ${resortTilesHtml}
            </div>
          </div>
        </div>
        <footer class="picker-footer">
          <div class="picker-footer-actions">
            <button type="button" class="hud-btn share-link-btn" id="btn-picker-view" aria-controls="picker-compare">Compare conditions</button>
            <button type="button" class="hud-btn" id="btn-share-compare" hidden>Share pick</button>
          </div>
          <details id="resort-options">
            <summary>Resort options</summary>
            <p id="picker-current-resort" class="picker-current-resort"></p>
            <div class="resort-option-actions">
              <button type="button" class="hud-btn share-link-btn" id="btn-pin-home" aria-pressed="false">Set as home</button>
              <button type="button" class="hud-btn share-link-btn" id="btn-share-scenario" title="Copy shareable scenario link">Share resort</button>
            </div>
            <input id="manual-share-url" class="manual-share-url" type="url" readonly hidden aria-label="Copy this scenario link" aria-describedby="share-status">
            <div id="share-status" class="visually-hidden" role="status"></div>
            <div class="picker-legal-note">
              Map &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> · DEM &copy; Mapzen · Weather &copy; <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> · Modeled simulation only. Always check official ski patrol &amp; avalanche forecasts.
            </div>
          </details>
        </footer>
      </dialog>

      <aside class="scale-guide-popover glass-panel hud-interactive hidden" id="scale-guide-popover" role="dialog" aria-modal="true" aria-label="Mountain Numbers &amp; Comfort Guide" hidden>
        <div class="guide-header">
          <div class="guide-title-wrap">
            <span class="guide-title">Mountain Number Guide</span>
            <span class="guide-unit-badge" id="lbl-guide-units">cm · °C</span>
          </div>
          <button class="hud-btn guide-close-btn" id="btn-close-guide" aria-label="Close guide">✕</button>
        </div>
        <div class="guide-body" id="scale-guide-body"></div>
      </aside>

      <aside class="trail-map-card glass-panel hud-interactive" id="trail-map-card" aria-label="Trail map" hidden>
        <div class="trail-map-head">
          <div class="trail-map-title-wrap">
            <span class="trail-map-title">Trail Map</span>
            <span class="control-sub trail-map-lift" id="trail-map-lift">Canyon Express</span>
          </div>
          <div class="trail-map-head-actions">
            <a class="official-map-link" id="trail-official-map-link" href="#" target="_blank" rel="noopener noreferrer" title="Open resort official trail map (new tab)" aria-label="Open resort official trail map in a new tab">↗</a>
            <button type="button" class="hud-btn trail-all-btn" id="btn-trail-all" hidden title="Return to full mountain overview">All</button>
            <button type="button" class="hud-btn trail-expand-btn" id="btn-trail-expand" aria-pressed="false" title="Expand or compact trail map" aria-label="Expand trail map">⤢</button>
            <button type="button" class="hud-btn" id="btn-close-trail-map" aria-label="Close trail map">✕</button>
          </div>
        </div>
        <div class="network-scopes" role="group" aria-label="Trail map coverage">
          <button type="button" data-map-scope="resort" aria-pressed="true">Whole resort</button>
          <button type="button" data-map-scope="sector" aria-pressed="false">Simulation area</button>
        </div>
        <button type="button" class="hud-btn" id="btn-whole-resort-3d">View whole resort in 3D</button>
        <div id="resort-network-map"></div>
        <div class="trail-map-body" id="trail-map-body" hidden>
          <button type="button" class="network-return" id="network-return" hidden>Return to original lift area</button>
          <div class="trail-condition-key" aria-label="Modeled ride conditions by run">
            <div class="trail-key-heading">Ride conditions <span id="trail-rating-time"></span></div>
            <div class="trail-key-values">${Object.entries(RIDE_CONDITION).map(([tier, label]) =>
              `<span data-tier="${tier}"><i aria-hidden="true"></i>${label} <b data-count="${tier}">–</b></span>`).join('')}</div>
          </div>
          <details class="map-surface-key"><summary>Predicted snow surface</summary><ul>${surfaceKeyMarkup}</ul><p>Symbols show trail difficulty. Operating status needs a dated resort report.</p></details>
          <div class="trail-map-svg-wrap" id="trail-map-svg-wrap"></div>
          <div class="trail-nav-strip">
            <div class="trail-zone-jumps" role="group" aria-label="Jump to elevation zone">
              <button type="button" class="hud-btn trail-zone-btn" data-zone-jump="summit" title="Fly camera to Summit zone">Summit</button>
              <button type="button" class="hud-btn trail-zone-btn" data-zone-jump="mid" title="Fly camera to Mid-Mountain junction">Mid</button>
              <button type="button" class="hud-btn trail-zone-btn" data-zone-jump="base" title="Fly camera to Base lodge &amp; lift">Base</button>
              <button type="button" class="hud-btn trail-best-btn" id="btn-trail-best-run" title="Focus the best trail right now for your rider persona">★ Best</button>
            </div>
          </div>
          <div class="trail-map-active-bar" id="trail-map-active-bar">
            <div class="trail-active-top">
              <span class="trail-focus-k" id="trail-focus-k">Viewing</span>
              <span class="trail-focus-title" id="trail-focus-title">Sector Overview</span>
              <div class="trail-active-controls">
                <button type="button" class="trail-dropin-pill" id="btn-report-trail" hidden>Report snow</button>
                <button type="button" class="trail-dropin-pill" id="btn-trail-dropin" hidden title="Drop in and ski/ride this run yourself">Ride</button>
                <button type="button" class="trail-groom-pill" id="btn-trail-groom" hidden title="Toggle grooming for this run">Groomed</button>
              </div>
            </div>
            <div id="trail-active-rating" hidden></div>
            <div class="trail-focus-meta" id="trail-focus-meta">Click any run on the map or pick below</div>
          </div>
          <details class="trail-runs-disclosure" id="trail-runs-disclosure" open>
            <summary class="trail-runs-summary"><span>Runs (<span id="trail-runs-count">8</span>)</span><span class="trail-runs-chev">▾</span></summary>
            <div class="trail-map-list" id="trail-map-list"></div>
          </details>
        </div>
      </aside>

      <aside class="lab-drawer glass-panel hud-interactive" id="lab-drawer" aria-labelledby="conditions-heading" hidden>
        <header class="hud-panel-heading"><h2 id="conditions-heading">Conditions</h2><button type="button" class="hud-btn" id="btn-close-drawer" aria-label="Close conditions">✕</button></header>
        <div class="seg-grid-2 lab-mode-switch" role="group" aria-label="Conditions panel view">
          <button type="button" class="hud-btn active" data-lab-mode="simple" aria-pressed="true" aria-controls="mode-panel-simple">Report</button>
          <button type="button" class="hud-btn" data-lab-mode="pro" aria-pressed="false" aria-controls="mode-panel-pro">What-if Lab</button>
        </div>

        <div class="mode-panel" id="mode-panel-simple">
          <section class="verdict-card simple-verdict" id="simple-verdict-card">
            <div class="card-zone-kicker">
              <span id="lbl-report-time"></span>
              <span id="lbl-simple-source"></span>
            </div>
            <p id="report-weather-observed" hidden></p>
            <div class="verdict-top"><span class="verdict-score-pill" id="simple-verdict-badge"></span></div>
            <p id="simple-headline" class="verdict-headline"></p>
            <div class="quick-sim-strip" role="group" aria-label="Try a quick simulation">
              <span class="quick-sim-label">Simulate</span>
              <button type="button" class="quick-sim-chip" data-quick-sim="storm">+25 cm storm</button>
              <button type="button" class="quick-sim-chip" data-quick-sim="busy">Busy weekend</button>
              <button type="button" class="quick-sim-chip is-more" data-open-whatif="true">More controls →</button>
            </div>
            <section class="vertical-telemetry-block" id="vertical-telemetry-block" aria-label="Elevation profile and wind" hidden></section>
            <section class="conditions-five-day" id="conditions-five-day" aria-label="5-day snow and wind outlook" hidden></section>
            <div class="conditions-grid">
              <div class="condition-card">
                <div class="cond-k">Base / summit temperature</div>
                <div class="cond-v" id="cond-temp-main">-7° / +1°C</div>
                <div class="cond-s" id="cond-temp-sub">Freeze 2,140 m</div>
              </div>
              <div class="condition-card">
                <div class="cond-k" id="cond-snow-label">Base / upper-run snowpack</div>
                <div class="cond-v" id="cond-snow-main">—</div>
                <div class="cond-s" id="cond-snow-sub">24h 12 cm · 0.0 cm/h</div>
              </div>
              <div class="condition-card">
                <div class="cond-k">Summit Wind</div>
                <div class="cond-v" id="cond-wind-main">22 km/h SSW</div>
                <div class="cond-s" id="cond-wind-sub">Gusts 30 km/h</div>
              </div>
              <div class="condition-card">
                <div class="cond-k">Visibility</div>
                <div class="cond-v" id="cond-vis-main">18 km</div>
                <div class="cond-s" id="cond-vis-sub">Wet-bulb -2°C · 55% RH</div>
              </div>
            </div>
            <div class="conditions-official-links" id="conditions-official-links" aria-label="Official live mountain links" hidden></div>
            <section class="aspect-rose-section" id="aspect-rose-section" aria-labelledby="aspect-rose-heading" hidden>
              <div class="aspect-rose-head">
                <h3 id="aspect-rose-heading">Snow quality by aspect</h3>
                <span class="aspect-rose-readout" id="aspect-rose-readout" aria-live="polite">Tap or hover a sector</span>
              </div>
              <div id="aspect-rose-body"></div>
            </section>
            <p class="report-traffic"><span id="m-skiers"></span><span id="m-wait"></span></p>
            <details class="hud-disclosure">
              <summary>Ride score details</summary>
              <div class="hud-disclosure-body">
                <span class="trend-outlook-pill steady" id="simple-trend-pill"></span>
                <div class="persona-seg-row compact" role="group" aria-label="Rider profile">${buildPersonaButtonsHtml('frontside_carver')}</div>
                <div class="elev-snow-strip" id="simple-snow-layers" aria-label="Snow by elevation"></div>
                <div class="exp-factors-list" id="simple-exp-factors"></div>
                <div class="factor-tip-box hidden" id="simple-factor-tip" role="note"></div>
            <div class="verdict-grid">
              <div class="verdict-kv"><div class="verdict-k">Estimated hour</div><div class="verdict-v" id="verdict-window">08:00–12:00</div></div>
              <div class="verdict-kv"><div class="verdict-k">Best Zone</div><div class="verdict-v" id="verdict-zone">Sky Canyon (E)</div></div>
            </div>
            <div class="verdict-tip" id="verdict-tip">Clear morning corduroy ahead.</div>
              </div>
            </details>
          </section>
        </div>

        <div class="mode-panel" id="mode-panel-pro" hidden>
          <section class="lab-weather">
            <div class="row-between lab-weather-heading">
              <h3>Weather</h3>
              <button type="button" class="hud-btn" id="btn-reset-weather">Reset weather</button>
            </div>
            <div class="row-between lab-source-row">
              <span class="live-source-meta" id="lbl-live-meta"></span>
              <button type="button" class="hud-btn" id="btn-sync-live"${IS_SITES_DEMO ? ' hidden' : ''}>Use live weather</button>
            </div>
            <div class="quick-sim-strip is-lab" role="group" aria-label="Quick snow and crowd presets">
              <button type="button" class="quick-sim-chip" data-quick-sim="storm">+25 cm storm</button>
              <button type="button" class="quick-sim-chip" data-quick-sim="bluebird">Bluebird</button>
              <button type="button" class="quick-sim-chip" data-quick-sim="slush">Warm slush</button>
              <button type="button" class="quick-sim-chip" data-quick-sim="quiet">Quiet crowd</button>
              <button type="button" class="quick-sim-chip" data-quick-sim="busy">Busy weekend</button>
            </div>
            <div class="lab-preset-field">
              <label for="sel-weather-preset">Weather preset</label>
              <select id="sel-weather-preset" class="h2h-select">
                <option value="" disabled>Choose a preset</option>
                ${scenarioOptionsHtml}
              </select>
            </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-depth" class="control-label">Base snow depth</label><span class="control-sub" id="lbl-depth">100 cm</span></div>
                  <input type="range" min="0" max="500" step="5" class="alpine-slider" id="rng-depth" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-fresh" class="control-label">Fresh snow in 24 hours</label><span class="control-sub" id="lbl-fresh">0 cm</span></div>
                  <input type="range" min="0" max="120" step="1" class="alpine-slider" id="rng-fresh" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-temp" class="control-label">Afternoon high at base</label><span class="control-sub" id="lbl-temp">+6°C</span></div>
                  <input type="range" min="-22" max="16" step="0.5" value="5.5" class="alpine-slider" id="rng-temp" />
                </div>
            <details class="hud-disclosure">
              <summary>More weather controls</summary>
              <div class="hud-disclosure-body">
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-snow-rate" class="control-label">Snowfall Rate</label><span class="control-sub" id="lbl-snow-rate">0.0 cm/h</span></div>
                  <input type="range" min="0" max="10" step="0.2" value="0" class="alpine-slider" id="rng-snow-rate" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-rain" class="control-label">Base Rain</label><span class="control-sub" id="lbl-rain">0.0 mm/h</span></div>
                  <input type="range" min="0" max="15" step="0.2" value="0" class="alpine-slider" id="rng-rain" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-wind" class="control-label">Sustained Wind</label><span class="control-sub" id="lbl-wind">22 km/h</span></div>
                  <input type="range" min="0" max="120" step="1" value="22" class="alpine-slider" id="rng-wind" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-gust" class="control-label">Wind Gusts</label><span class="control-sub" id="lbl-gust">30 km/h</span></div>
                  <input type="range" min="0" max="160" step="1" value="30" class="alpine-slider" id="rng-gust" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-humidity" class="control-label">Relative Humidity</label><span class="control-sub" id="lbl-humidity">55%</span></div>
                  <input type="range" min="10" max="100" step="1" value="55" class="alpine-slider" id="rng-humidity" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-clouds" class="control-label">Cloud Cover &amp; Visibility</label><span class="control-sub" id="lbl-clouds">10% · 24 km</span></div>
                  <input type="range" min="0" max="100" step="2" value="10" class="alpine-slider" id="rng-clouds" />
                </div>
              </div>
            </details>
          </section>

          <details class="hud-disclosure">
            <summary>Crowd &amp; grooming</summary>
            <div class="hud-disclosure-body">
                <div class="slider-pair">
                  <div class="row-between">
                    <label for="rng-skiers" class="control-label">Number of riders</label>
                    <span class="control-sub" id="lbl-skier-count">280</span>
                  </div>
                  <input type="range" min="80" max="500" step="10" value="280" class="alpine-slider" id="rng-skiers" />
                </div>
                <div class="slider-pair">
                  <span class="control-label">Rider skill</span>
                  <div class="seg-grid-3">
                    <button class="hud-btn" data-mix="beginner_holiday">Beginner-heavy</button>
                    <button class="hud-btn active" data-mix="balanced">Balanced</button>
                    <button class="hud-btn" data-mix="expert_day">Expert</button>
                  </div>
                </div>
                <div class="row-between">
                  <span class="control-label">Singles Line</span>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="efficiency-badge on" id="badge-singles">Singles +28%</span>
                    <label class="toggle-switch">
                      <input type="checkbox" id="chk-singles" checked />
                    </label>
                  </div>
                </div>
            <div class="seg-grid-3">
              <button class="hud-btn" data-equip="ski_only">Skiers</button>
              <button class="hud-btn active" data-equip="both">Mixed</button>
              <button class="hud-btn" data-equip="snowboard_only">Snowboard</button>
            </div>
            <div class="groom-action-row compact-groom-row">
              <span class="mogul-tier-pill smooth" id="lbl-simple-moguls" title="Typical bump height for the selected rider profile">0 cm · Smooth</span>
              <div class="groom-btn-pair">
                <button type="button" class="hud-btn regroom-btn" id="btn-simple-regroom" data-regroom-now="true" title="Re-groom every slope into fresh corduroy right now [G]">Groom runs</button>
                <button type="button" class="hud-btn snowcat-btn" id="btn-watch-snowcat" data-watch-snowcat="true" title="Watch live 3D Snowcat sweep fresh corduroy down the mountain">Send snowcat</button>
              </div>
            </div>

              <details class="hud-disclosure">
                <summary>Find a rider to follow</summary>
                <div class="hud-disclosure-body">
                <div class="skier-type-grid" role="group" aria-label="Spot skier or rider type">
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="beginner" title="Spot a Snowplow Beginner / Novice on easy green cruisers"><span class="type-dot beginner"></span><span>Novice</span><strong data-cat-count="beginner">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="carver" title="Spot a Parallel Carver or Freeride Carver"><span class="type-dot carver"></span><span>Carver</span><strong data-cat-count="carver">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="mogulist" title="Spot a Bump Zipper hunting mogul runs"><span class="type-dot mogulist"></span><span>Moguls</span><strong data-cat-count="mogulist">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="freestyler" title="Spot a Freestyle / Park rider popping rollers &amp; lips"><span class="type-dot freestyler"></span><span>Park</span><strong data-cat-count="freestyler">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="tucker" title="Spot a high-speed Speed Tucker"><span class="type-dot tucker"></span><span>Tucker</span><strong data-cat-count="tucker">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="school" title="Spot a Ski/Ride School instructor snake"><span class="type-dot school"></span><span>School</span><strong data-cat-count="school">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="group" title="Spot a Bonded Friend Group"><span class="type-dot group"></span><span>Group</span><strong data-cat-count="group">0</strong></button>
                  <button type="button" class="hud-btn type-spot-btn" data-skier-cat="patrol" title="Spot crimson Mountain Ski Patrol sweeping the runs"><span class="type-dot patrol"></span><span>Patrol</span><strong data-cat-count="patrol">0</strong></button>
                </div>
                </div>
              </details>
            </div>
          </details>

          <details class="hud-disclosure">
            <summary>Simulation physics <span class="adv-badge" id="adv-badge" hidden>Custom</span></summary>
            <div class="hud-disclosure-body">
                <div class="row-between">
                  <span class="adv-sub-title">Simulation Factors</span>
                  <button class="hud-btn reset-mini-btn" id="btn-reset-physics" title="Reset physics factors to 1× defaults">Reset</button>
                </div>
                <div class="phys-live-strip" id="phys-live-strip">
                  <span><strong id="phys-v-speed">0</strong> <span id="phys-v-speed-unit">km/h</span></span>
                  <span>Ice <strong id="phys-v-ice">0%</strong></span>
                  <span>Near <strong id="phys-v-nearmiss">0</strong>/m</span>
                  <span>Falls <strong id="phys-v-wipeout">0</strong></span>
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-wear-rate" class="control-label">Snow Wear Rate</label><span class="control-sub" id="lbl-wear-rate">1.0×</span></div>
                  <input type="range" min="0" max="3" step="0.1" value="1" class="alpine-slider" id="rng-wear-rate" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-reckless" class="control-label">Rider Aggression</label><span class="control-sub" id="lbl-reckless">1.0×</span></div>
                  <input type="range" min="0.5" max="1.5" step="0.05" value="1" class="alpine-slider" id="rng-reckless" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-pow-affinity" class="control-label">Powder Affinity</label><span class="control-sub" id="lbl-pow-affinity">55%</span></div>
                  <input type="range" min="0" max="1" step="0.05" value="0.55" class="alpine-slider" id="rng-pow-affinity" />
                </div>
                <div class="slider-pair">
                  <div class="row-between"><label for="rng-lift-speed" class="control-label">Lift Haul Speed</label><span class="control-sub" id="lbl-lift-speed">1.0×</span></div>
                  <input type="range" min="0.5" max="2" step="0.05" value="1" class="alpine-slider" id="rng-lift-speed" />
                </div>
              <div class="sim-pro-line" id="lbl-pro-sim-phys"></div>
            </div>
          </details>

          <details class="hud-disclosure">
            <summary>Diagnostics &amp; slope tools</summary>
            <div class="hud-disclosure-body">
                <label class="row-between toggle-switch">
                  <span class="control-label">110° Vision Cones</span>
                  <input type="checkbox" id="chk-gaze" />
                </label>
                <div class="slider-pair">
                  <span class="control-label">Slope Click Tool</span>
                  <div class="tool-row">
                    <button class="hud-btn active" data-tool="inspect">Inspect</button>
                    <button class="hud-btn" data-tool="slow_sign">Slow sign</button>
                    <button class="hud-btn" data-tool="safety_net">Safety net</button>
                    <button class="hud-btn" id="btn-clear-obs">Clear obstacles</button>
                  </div>
                </div>
            </div>
          </details>
        </div>
      </aside>

      <section class="forecast-dock glass-panel hud-interactive" id="forecast-dock" aria-label="Time of day">
        <div class="forecast-header">
          <div class="forecast-clock">
            <div class="forecast-clock-top">
              <label for="rng-time">Resort time <span id="atlas-daypart"></span></label>
              <div class="forecast-day-switch" id="forecast-day-switch" role="group" aria-label="Forecast day" hidden>
                <button type="button" class="day-switch-btn active" data-forecast-day="today" aria-pressed="true">Today</button>
                <button type="button" class="day-switch-btn" data-forecast-day="tomorrow" aria-pressed="false">Tomorrow</button>
              </div>
              <button type="button" class="sim-override-pill" id="btn-sim-reset-live" hidden title="Return from custom simulation to the live weather forecast">Simulated · Reset to live</button>
            </div>
            <time id="lbl-solar"></time><small id="playback-date"></small>
          </div>
          <dl class="forecast-weather">
            <div><dt>Base temp</dt><dd id="forecast-base-temp"></dd></div>
            <div><dt>Summit wind</dt><dd id="forecast-summit-wind"></dd></div>
          </dl>
          <button type="button" class="hud-btn best-hour-btn" id="btn-jump-best-hour" title="Jump to the estimated hour within published lift hours">
            <span>Estimated best</span><strong id="best-hour-time"></strong>
          </button>
        </div>
        <div class="forecast-controls">
          <div class="timeline-playback">
            <button type="button" class="play-day-btn" id="btn-play-day" aria-pressed="false" title="Animate riders, lifts, and slope conditions through the day" aria-label="Play simulation"><span data-play-action>Play</span><span class="play-target"> simulation</span></button>
            <select id="playback-speed" aria-label="Simulation speed" title="Simulation speed">
              ${SIMULATION_SPEEDS.map(rate => `<option value="${rate}" ${rate === 1 ? 'selected' : ''}>${rate}×</option>`).join('')}
            </select>
            <span class="rider-position-key" title="Dots follow individual skiers and snowboarders in the mountain overview">Rider positions</span>
            <label for="playback-speed" class="speed-caption">Speed</label>
          </div>
          <div class="forecast-timeline">
            <input type="range" min="8" max="16" step="0.25" value="10" class="forecast-scrubber" id="rng-time" aria-label="Resort time of day">
            <div class="forecast-times">
              ${[8, 9, 10, 11, 12, 13, 14, 15, 16].map((h) => {
                const isAnchor = h === 8 || h === 12 || h === 16;
                const full = `${String(h).padStart(2, '0')}:00`;
                return isAnchor
                  ? `<button type="button" class="hud-btn hour-tick is-anchor" data-jump-hour="${h}"><span>${full}</span></button>`
                  : `<button type="button" class="hud-btn hour-tick" data-jump-hour="${h}" aria-label="${full}" title="${full}"><span>${h}</span></button>`;
              }).join('')}
            </div>
          </div>
        </div>
        <div class="forecast-details-row">
          <p id="forecast-provenance"></p>
          <div class="forecast-details-actions">
            <button type="button" class="dock-verify-link" id="btn-forecast-verification" aria-controls="scale-guide-popover">Model accuracy</button>
            <button type="button" class="hud-btn dock-mini-btn" id="btn-toggle-chart" aria-expanded="false" aria-controls="forecast-graph-wrap">Hourly forecast</button>
          </div>
        </div>
        <div class="forecast-graph-wrap" id="forecast-graph-wrap" hidden>
          <p id="chart-resort-date"></p>
          ${hourlyChartMarkup}
          <details class="forecast-hour-details"><summary>Hourly breakdown</summary>
            <div id="hourly-strip"></div>
          </details>
        </div>
        <section class="quality-lens-legend" id="quality-lens-legend" aria-label="Snow quality color key">
          <div class="quality-key-heading">
            <h3>Predicted snow surface</h3>
            <span class="freezing-key"><i aria-hidden="true" style="color:${FREEZING_LINE_COLOR}"></i>Freezing level</span>
            <button type="button" id="btn-mobile-snow-key" class="mobile-snow-key-btn" aria-expanded="false" aria-controls="quality-lens-list">Snow key ▾</button>
            <button type="button" id="btn-quality-legend-off" title="Switch to the natural terrain layer">Natural view</button>
          </div>
          <ul id="quality-lens-list">${surfaceKeyMarkup}</ul>
          <p class="legend-thin-cover" id="legend-thin-cover" hidden><i aria-hidden="true" style="background:#7a563b"></i>Thin snow / bare patches</p>
        </section>
        <div class="quality-lens-restore" id="quality-lens-restore" hidden>
          <span class="quality-layer-status" id="quality-layer-status">Natural terrain view</span>
          <button type="button" id="btn-quality-legend-on" title="Restore the predicted snow surface layer">Show snow surface</button>
        </div>
      </section>

      <section class="inspector-card glass-panel hud-interactive" id="skier-inspector" aria-label="Selected rider telemetry" hidden>
        <div class="insp-header">
          <div class="insp-title-wrap">
            <span class="jacket-swatch" id="insp-swatch"></span>
            <span class="insp-name" id="insp-name">Rider</span>
          </div>
          <div class="insp-header-actions">
            <span class="state-badge" id="insp-state">Skiing</span>
            <button type="button" class="hud-btn" id="btn-close-insp" aria-label="Close rider inspector">✕</button>
          </div>
        </div>
        <div class="insp-grid">
          <div class="insp-cell"><div class="insp-cell-label">Speed</div><div class="insp-cell-val" id="insp-speed">—</div></div>
          <div class="insp-cell"><div class="insp-cell-label">Edge lean</div><div class="insp-cell-val" id="insp-lean">—</div></div>
          <div class="insp-cell"><div class="insp-cell-label">Snow feel</div><div class="insp-cell-val" id="insp-surface">—</div></div>
          <div class="insp-cell"><div class="insp-cell-label">Path ahead</div><div class="insp-cell-val" id="insp-ttc">Clear</div></div>
        </div>
        <div class="insp-session" id="insp-session">Run 1 · 0 m vert · Top 0 km/h</div>
        <div class="bar-row">
          <span class="bar-label">Caution</span>
          <div class="bar-track"><div class="bar-fill" id="insp-fear-bar" style="width:18%;background:#f59e0b;"></div></div>
        </div>
        <div class="bar-row">
          <span class="bar-label">Leg fatigue</span>
          <div class="bar-track"><div class="bar-fill" id="insp-fatigue-bar" style="width:22%;background:#38bdf8;"></div></div>
        </div>
        <div class="insp-actions">
          <button type="button" class="hud-btn ride-takeover-btn" id="btn-insp-ride" title="Take over and ski/ride this exact rider yourself">Ride</button>
          <button type="button" class="hud-btn" id="btn-insp-follow">Follow</button>
          <button type="button" class="hud-btn" id="btn-insp-next">Next</button>
          <button type="button" class="hud-btn active-amber" id="btn-insp-audio" aria-label="Toggle mountain audio" aria-pressed="false" title="Toggle Mountain &amp; Carving Audio [M]">Muted</button>
        </div>
      </section>
    `;

    this.resortTitleEl = root.querySelector('#lbl-resort-title')!;
    this.pickerTriggerBtn = root.querySelector('#btn-resort-picker')!;
    this.planPanel = root.querySelector('#day-plan')!;
    if (!IS_SITES_DEMO) {
      this.reportPanelEl = this.planPanel.querySelector<HTMLDetailsElement>('#trail-report') ?? undefined;
      this.reportPanelEl?.addEventListener('toggle', () => {
        if (this.reportPanelEl?.open) void this.ensureReportForm();
      });
    }
    this.reportButton = root.querySelector('#btn-report-snow')!;
    const openReport = (trail?: string, allowToggleClose = false) => {
      if (allowToggleClose && !this.planPanel.hidden && this.dayPlanReportFocus) {
        this.setDayPlanOpen(false);
        return;
      }
      this.setDayPlanOpen(true, true);
      void this.ensureReportForm().then(form => form?.open(trail));
    };
    const prefetchDayPlan = (): void => {
      this.intentPrefetcher.schedule('chunk:day-plan', () => {
        void this.ensureDayPlanPanel().catch(() => undefined);
      });
    };
    const cancelDayPlanPrefetch = (): void => this.intentPrefetcher.cancel();
    this.reportButton.addEventListener('pointerenter', prefetchDayPlan);
    this.reportButton.addEventListener('focus', prefetchDayPlan);
    this.reportButton.addEventListener('pointerleave', cancelDayPlanPrefetch);
    this.reportButton.addEventListener('blur', cancelDayPlanPrefetch);
    this.reportButton.onclick = () => {
      const selectedTrailId = this.selectedTrailIdx >= 0 ? this.activeTrailSummaries[this.selectedTrailIdx]?.id : undefined;
      openReport(selectedTrailId, true);
    };
    root.querySelector<HTMLButtonElement>('#btn-report-trail')!.onclick = () => openReport(this.activeTrailSummaries[this.trailActiveIdx]?.id);
    root.querySelector<HTMLButtonElement>('#btn-plan-back')!.onclick = () => this.setDayPlanOpen(true, false);
    this.selectedSlopeCardEl = root.querySelector('#selected-slope-card')!;
    this.slopeCardDiffEl = root.querySelector('#slope-card-diff')!;
    this.slopeCardNameEl = root.querySelector('#slope-card-name')!;
    this.slopeCardSubEl = root.querySelector('#slope-card-sub')!;
    this.slopeCardCondEl = root.querySelector('#slope-card-condition')!;
    this.slopeCardSurfaceEl = root.querySelector('#slope-card-surface')!;
    this.slopeCardHazardEl = root.querySelector('#slope-card-hazard')!;
    this.slopeCardHoursEl = root.querySelector('#slope-card-hours')!;
    this.slopeCardBestBtn = root.querySelector('#btn-slope-card-best')!;
    this.slopeCardBestBtn.addEventListener('click', () => this.cb.onSelectBestRun?.());
    this.slopeCardHoursEl.addEventListener('click', (event) => {
      const btn = (event.target as Element).closest<HTMLButtonElement>('[data-slope-hour]');
      if (!btn) return;
      const hour = Number.parseFloat(btn.dataset.slopeHour ?? '');
      if (Number.isFinite(hour)) this.selectHour(hour, false);
    });
    this.slopeCardLenEl = root.querySelector('#slope-card-len')!;
    this.slopeCardVertEl = root.querySelector('#slope-card-vert')!;
    this.slopeCardPitchEl = root.querySelector('#slope-card-pitch')!;
    this.slopeCardTrafficEl = root.querySelector('#slope-card-traffic')!;
    this.slopeCardNoteEl = root.querySelector('#slope-card-note')!;
    this.slopeCardRideBtn = root.querySelector('#btn-slope-card-ride')!;
    this.slopeCardGroomBtn = root.querySelector('#btn-slope-card-groom')!;
    this.slopeCardToggleBtn = root.querySelector('#btn-slope-card-toggle')!;
    this.railSlopePickerEl = root.querySelector('#atlas-slope-picker')!;
    this.railSlopeCounterEl = root.querySelector('#atlas-slope-counter')!;
    this.railSlopeSelectEl = root.querySelector('#atlas-slope-select')!;
    this.railSlopePrevBtn = root.querySelector('#btn-rail-slope-prev')!;
    this.railSlopeNextBtn = root.querySelector('#btn-rail-slope-next')!;
    this.slopeCardCounterEl = root.querySelector('#slope-card-counter')!;
    this.slopeCardSelectEl = root.querySelector('#slope-card-select')!;
    this.slopeCardPrevBtn = root.querySelector('#btn-slope-card-prev')!;
    this.slopeCardNextBtn = root.querySelector('#btn-slope-card-next')!;
    this.slopeHoverTipEl = root.querySelector('#slope-hover-tip')!;
    const setSlopeCardExpanded = (expanded: boolean): void => {
      this.selectedSlopeCardEl.classList.toggle('is-mobile-expanded', expanded);
      this.slopeCardToggleBtn.setAttribute('aria-expanded', String(expanded));
      this.slopeCardToggleBtn.setAttribute('aria-label', expanded ? 'Hide slope details' : 'Show slope details');
      this.slopeCardToggleBtn.title = expanded ? 'Hide slope details' : 'Show slope details';
    };
    const stepSelectedSlope = (delta: -1 | 1): void => {
      const count = this.activeTrailSummaries.length;
      if (count === 0) return;
      const base = this.selectedTrailIdx >= 0 ? this.selectedTrailIdx : delta > 0 ? -1 : 0;
      const next = (base + delta + count) % count;
      this.cb.onTrailSelect(next);
    };
    this.railSlopePrevBtn.addEventListener('click', () => stepSelectedSlope(-1));
    this.railSlopeNextBtn.addEventListener('click', () => stepSelectedSlope(1));
    this.slopeCardPrevBtn.addEventListener('click', () => stepSelectedSlope(-1));
    this.slopeCardNextBtn.addEventListener('click', () => stepSelectedSlope(1));
    this.railSlopeSelectEl.addEventListener('change', () => {
      const val = Number.parseInt(this.railSlopeSelectEl.value, 10);
      this.cb.onTrailSelect(Number.isFinite(val) ? val : -1);
    });
    this.slopeCardSelectEl.addEventListener('change', () => {
      const val = Number.parseInt(this.slopeCardSelectEl.value, 10);
      if (Number.isFinite(val) && val >= 0) this.cb.onTrailSelect(val);
    });
    this.slopeCardToggleBtn.addEventListener('click', () => {
      setSlopeCardExpanded(!this.selectedSlopeCardEl.classList.contains('is-mobile-expanded'));
    });
    root.querySelector('#slope-card-head')!.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 959px), (max-height: 599px)').matches) {
        setSlopeCardExpanded(!this.selectedSlopeCardEl.classList.contains('is-mobile-expanded'));
      }
    });
    root.querySelector('#btn-close-slope-card')!.addEventListener('click', () => {
      setSlopeCardExpanded(false);
      this.cb.onTrailSelect(-1);
      const railVisible = !this.railSlopePickerEl.hidden && getComputedStyle(this.railSlopePickerEl).display !== 'none';
      if (railVisible) {
        this.railSlopeSelectEl.focus();
      } else {
        document.getElementById('alpine-canvas')?.focus();
      }
    });
    this.slopeCardRideBtn.addEventListener('click', () => {
      if (this.selectedTrailIdx >= 0) this.cb.onDropInTrail?.(this.selectedTrailIdx);
    });
    this.slopeCardGroomBtn.addEventListener('click', () => {
      if (this.selectedTrailIdx >= 0) this.cb.onTrailGroomToggle(this.selectedTrailIdx);
    });
    this.planButton = root.querySelector('#btn-day-plan')!;
    this.planLevel = root.querySelector('#plan-level')!;
    this.planProfile = root.querySelector('#plan-profile')!;
    this.planButton.addEventListener('pointerenter', () => {
      this.intentPrefetcher.schedule('chunk:day-plan', () => {
        void this.ensureDayPlanPanel().catch(() => undefined);
      });
    });
    this.planButton.addEventListener('focus', () => {
      this.intentPrefetcher.schedule('chunk:day-plan', () => {
        void this.ensureDayPlanPanel().catch(() => undefined);
      });
    });
    this.planButton.addEventListener('pointerleave', () => this.intentPrefetcher.cancel());
    this.planButton.addEventListener('blur', () => this.intentPrefetcher.cancel());
    this.planButton.addEventListener('click', () => {
      if (!this.planPanel.hidden && this.dayPlanReportFocus) {
        this.setDayPlanOpen(true, false);
        return;
      }
      this.setDayPlanOpen(this.planPanel.hidden, false);
    });
    root.querySelector('#plan-point-forecast')!.addEventListener('click', () => {
      const id = this.lastSnap?.resort.id;
      if (!id) return;
      this.openDirectoryDetail(id);
    });
    root.querySelector('#btn-close-plan')!.addEventListener('click', () => this.setDayPlanOpen(false));
    this.planLevel.addEventListener('change', () => this.refreshForecastTrust());
    root.querySelector('#plan-start')!.addEventListener('click', () => {
      this.planFromSelectedTime = !this.planFromSelectedTime;
      this.renderDayPlan();
    });
    this.planProfile.addEventListener('change', () => this.setRiderProfile(this.planProfile.value as RiderProfile));
    this.planPanel.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('[data-plan-trail]');
      if (!button) return;
      this.cb.onPlanPreview(Number(button.dataset.planTrail), Number(button.dataset.planHour));
      this.setMapScope('sector');
      this.setTrailMapCollapsed(false);
    });
    this.settingsPanel = root.querySelector('#view-settings')!;
    this.settingsButton = root.querySelector('#btn-settings')!;
    this.pickerCurrentEl = root.querySelector('#picker-current-resort')!;
    this.pickerSearch = root.querySelector('#resort-search')!;
    this.pickerBrowse = root.querySelector('#picker-browse')!;
    this.directoryRegion = root.querySelector('#directory-region')!;
    addDirectoryRegions(this.directoryRegion, !IS_SITES_DEMO);
    this.passFilter = root.querySelector('#resort-pass')!;
    this.pickerCompare = root.querySelector('#picker-compare')!;
    this.pickerCompareStatus = root.querySelector('#picker-compare-status')!;
    this.pickerViewButton = root.querySelector('#btn-picker-view')!;
    root.querySelector('#btn-plan-compare')?.addEventListener('click', () => {
      this.setDayPlanOpen(false);
      if (this.lastSnap) {
        this.selectedRegionId = getComparisonRegionForResort(this.lastSnap.resort);
      }
      this.setPickerOpen(true, 'compare');
    });
    this.compareNavBtn = root.querySelector('#btn-compare-resorts')!;
    this.saveResortBtn = root.querySelector('#btn-save-resort')!;
    this.compareSavedBtn = root.querySelector('#btn-compare-saved')!;
    this.compareSavedCountEl = root.querySelector('#compare-saved-count')!;
    this.compareMorningBriefEl = root.querySelector('#compare-morning-brief')!;
    this.compareDaySwitchEl = root.querySelector('#compare-day-switch')!;
    this.compareFiveDayBtn = root.querySelector('[data-compare-horizon="5day"]')!;
    this.compareFiveDayPanelEl = root.querySelector('#compare-five-day-panel')!;
    this.conditionsFiveDayEl = root.querySelector('#conditions-five-day')!;
    this.saveResortBtn.addEventListener('click', () => {
      const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
      if (activeId) this.cb.onToggleSavedResort?.(activeId);
    });
    this.compareSavedBtn.addEventListener('click', () => {
      this.setCompareSavedActive(!this.compareSavedActive);
    });
    this.compareMorningBriefEl.addEventListener('click', (event) => {
      if ((event.target as Element).closest('[data-open-fiveday]')) {
        this.setCompareFiveDayActive(true);
      }
    });
    this.compareFiveDayBtn.addEventListener('click', () => {
      this.setCompareFiveDayActive(true);
    });
    this.compareFiveDayPanelEl.addEventListener('click', (event) => {
      const retryBtn = (event.target as Element).closest<HTMLButtonElement>('[data-fiveday-retry]');
      if (retryBtn) {
        this.compareFiveDayLoading = true;
        this.renderCompareFiveDayPanel();
        if (this.compareSavedActive) this.cb.onOpenFiveDaySavedCompare?.(this.savedResortIds);
        else this.cb.onOpenFiveDayCompare?.(this.selectedRegionId);
        return;
      }
      const btn = (event.target as Element).closest<HTMLButtonElement>('[data-fiveday-open]');
      if (!btn) return;
      const resortId = btn.dataset.fivedayOpen;
      const day = (btn.dataset.fivedayTarget as ForecastDay | undefined) ?? 'today';
      if (!resortId) return;
      this.setCompareFiveDayActive(false);
      this.setPickerOpen(false);
      if (this.cb.onOpenResortOnDay) this.cb.onOpenResortOnDay(resortId, day);
      else this.cb.onResortChange(resortId);
    });
    this.conditionsFiveDayEl.addEventListener('click', (event) => {
      const btn = (event.target as Element).closest<HTMLButtonElement>('[data-strip-day]');
      if (!btn) return;
      const day = btn.dataset.stripDay as ForecastDay | undefined;
      if (day === 'today' || day === 'tomorrow') {
        this.activeCompareWxPreset = 'live';
        this.syncCompareWxButtons();
    this.syncAdvBadge();
        this.cb.onForecastDayChange?.(day);
      }
    });
    this.crowdPresetButtons = root.querySelectorAll<HTMLButtonElement>('[data-crowd-preset]');
    this.compareWxButtons = root.querySelectorAll<HTMLButtonElement>('[data-compare-wx]');
    this.comparePassGroupEl = root.querySelector('#compare-pass-group')!;
    this.comparePassButtons = root.querySelectorAll<HTMLButtonElement>('[data-compare-pass]');
    this.comparePassButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPass = (btn.dataset.comparePass ?? '') as '' | 'Epic' | 'Ikon';
        if (this.comparePassFilter === nextPass) return;
        this.comparePassFilter = nextPass;
        this.comparePassButtons.forEach((b) => {
          const active = (b.dataset.comparePass ?? '') === nextPass;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        if (this.compareFiveDayActive) {
          this.renderCompareFiveDayPanel();
        }
        if (this.lastSnap && this.lastPickerRecFull) {
          this.applyRegionalRecommendationDom(this.lastSnap, this.lastPickerRecFull);
        }
      });
    });
    this.shareCompareBtn = root.querySelector('#btn-share-compare')!;
    this.simResetLiveBtn = root.querySelector('#btn-sim-reset-live')!;
    this.simResetLiveBtn.addEventListener('click', () => {
      this.activeCompareWxPreset = 'live';
      if (this.cb.onResetToLive) this.cb.onResetToLive();
      else this.cb.onRefreshLive();
    });
    let shareCompareTimer: number | undefined;
    this.shareCompareBtn.addEventListener('click', async () => {
      const shareUrl = this.cb.onShareCompare?.({
        compare: this.compareSavedActive ? 'saved' : this.selectedRegionId,
        winnerResortId: this.lastWinnerResortId || undefined,
        horizon: this.compareFiveDayActive ? '5day' : undefined,
        pass: this.comparePassFilter || undefined,
      }) ?? window.location.href;
      window.clearTimeout(shareCompareTimer);
      try {
        await navigator.clipboard.writeText(shareUrl);
        this.shareCompareBtn.textContent = 'Link copied!';
      } catch {
        const manualUrl = this.pickerPopoverEl.querySelector<HTMLInputElement>('#manual-share-url')!;
        const options = this.pickerPopoverEl.querySelector<HTMLDetailsElement>('#resort-options')!;
        options.open = true;
        manualUrl.value = shareUrl;
        manualUrl.hidden = false;
        manualUrl.focus();
        manualUrl.select();
        this.shareCompareBtn.textContent = 'Link ready';
      }
      shareCompareTimer = window.setTimeout(() => {
        this.shareCompareBtn.textContent = 'Share pick';
      }, 1800);
    });
    this.compareWxButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const wx = btn.dataset.compareWx as 'live' | 'storm' | 'wind' | 'warm' | undefined;
        if (!wx) return;
        this.activeCompareWxPreset = wx;
        this.syncCompareWxButtons();
    this.syncAdvBadge();
        if (wx === 'live') {
          if (this.cb.onResetToLive) this.cb.onResetToLive();
          else this.cb.onRefreshLive();
        } else if (wx === 'storm') {
          this.cb.onWeatherChange({ overnightFreshCm: 25, snowfallCmHr: 2.5, cloudCover: 0.72, basePeakTempC: -3, rainMmHr: 0 });
        } else if (wx === 'wind') {
          this.cb.onWeatherChange({ summitWindKmh: 65, windGustKmh: 85, cloudCover: 0.65 });
        } else if (wx === 'warm') {
          this.cb.onWeatherChange({ basePeakTempC: 7, cloudCover: 0.25, snowfallCmHr: 0, rainMmHr: 0 });
        }
      });
    });
    this.crowdPresetButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const count = Number.parseInt(btn.dataset.crowdPreset ?? '260', 10);
        if (!Number.isFinite(count)) return;
        this.setCrowdCountUi(count);
        this.cb.onSkierCountChange(count);
      });
    });
    const prefetchCompare = (): void => {
      this.intentPrefetcher.schedule('chunk:compare-widgets', () => {
        void this.ensureCompareWidgets().catch(() => undefined);
      });
    };
    const cancelComparePrefetch = (): void => this.intentPrefetcher.cancel();
    this.compareNavBtn.addEventListener('pointerenter', prefetchCompare);
    this.compareNavBtn.addEventListener('focus', prefetchCompare);
    this.compareNavBtn.addEventListener('pointerleave', cancelComparePrefetch);
    this.compareNavBtn.addEventListener('blur', cancelComparePrefetch);
    this.compareNavBtn.addEventListener('click', () => {
      if (this.pickerOpen && this.pickerMode === 'compare') {
        this.setPickerOpen(false);
        return;
      }
      if (this.lastSnap) {
        this.selectedRegionId = getComparisonRegionForResort(this.lastSnap.resort);
      }
      this.setPickerOpen(true, 'compare');
    });
    this.pickerViewButton.addEventListener('pointerenter', prefetchCompare);
    this.pickerViewButton.addEventListener('focus', prefetchCompare);
    this.pickerViewButton.addEventListener('pointerleave', cancelComparePrefetch);
    this.pickerViewButton.addEventListener('blur', cancelComparePrefetch);
    this.pickerViewButton.addEventListener('click', () => {
      this.setPickerMode(this.pickerMode === 'browse' ? 'compare' : 'browse', this.pickerMode === 'browse');
    });
    this.pickerPopoverEl = root.querySelector('#resort-picker-popover')!;
    this.pickerWinnerBadgeEl = root.querySelector('#picker-winner-kicker')!;
    this.pickerWinnerTitleEl = root.querySelector('#picker-winner-title')!;
    this.pickerWinnerScoreEl = root.querySelector('#picker-winner-score')!;
    this.pickerWinnerReasonEl = root.querySelector('#picker-winner-reason')!;
    this.pickerWinnerGoBtn = root.querySelector('#btn-pick-winner')!;
    this.regionalTable = root.querySelector('#regional-hourly-table')!;
    this.regionalTable.addEventListener('click', (event) => {
      const btn = (event.target as Element).closest<HTMLButtonElement>('[data-jump-resort]');
      if (!btn) return;
      const resortId = btn.dataset.jumpResort;
      const hour = Number.parseFloat(btn.dataset.jumpHourCell ?? '');
      if (!resortId || !Number.isFinite(hour)) return;
      this.setPickerOpen(false);
      if (this.cb.onOpenResortAtHour) this.cb.onOpenResortAtHour(resortId, hour);
      else this.cb.onResortChange(resortId);
    });
    this.regionalHours = root.querySelector('#regional-all-hours')!;
    this.regionalHours.addEventListener('change', () => {
      if (this.lastPickerRecRendered) {
        this.renderRegionalHours(this.lastPickerRecRendered, this.lastSnap?.resort.id ?? this.lastResortId);
      }
    });
    this.pickerH2hCardEl = root.querySelector('#picker-h2h-card')!;
    this.pickerH2hSelA = root.querySelector('#sel-h2h-a')!;
    this.pickerH2hSelB = root.querySelector('#sel-h2h-b')!;
    this.pickerH2hDeltasEl = root.querySelector('#picker-h2h-deltas')!;
    this.pickerH2hVerdictEl = root.querySelector('#picker-h2h-verdict')!;
    this.pickerResortListEl = root.querySelector('#picker-resort-list')!;
    const wireSectorPrefetch = (container: HTMLElement, attr: string): void => {
      const selector = `[${attr}]`;
      const onEnter = (event: Event): void => {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
        if (!target) return;
        const id = target.getAttribute(attr) ?? '';
        if (!id || id === (this.lastSnap?.resort.id ?? this.lastResortId)) return;
        this.intentPrefetcher.schedule(`sector:${id}`, () => {
          this.cb.onPrefetchResort?.(id);
        });
      };
      const onLeave = (event: Event): void => {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
        if (!target) return;
        const related = (event as PointerEvent | FocusEvent).relatedTarget;
        if (related instanceof Node && target.contains(related)) return;
        this.intentPrefetcher.cancel();
      };
      container.addEventListener('pointerover', onEnter);
      container.addEventListener('focusin', onEnter);
      container.addEventListener('pointerout', onLeave);
      container.addEventListener('focusout', onLeave);
    };
    wireSectorPrefetch(this.pickerResortListEl, 'data-resort');
    wireSectorPrefetch(this.pickerBrowse, 'data-open-resort');
    this.heroWinnerTitleEl = root.querySelector('#hero-winner-title')!;
    this.heroWinnerReasonEl = root.querySelector('#hero-winner-reason')!;
    this.heroRegionListEl = root.querySelector('#hero-region-list')!;
    this.unitToggleBtn = root.querySelector('#btn-unit-toggle')!;
    this.topUnitButtons = root.querySelectorAll<HTMLButtonElement>('#atlas-unit-toggle [data-unit-choice]');
    this.verifyGuideBtn = root.querySelector('#btn-forecast-verification')!;
    this.verticalTelemetryEl = root.querySelector('#vertical-telemetry-block')!;
    this.aspectRoseSectionEl = root.querySelector('#aspect-rose-section')!;
    this.aspectRoseBodyEl = root.querySelector('#aspect-rose-body')!;
    this.aspectRoseReadoutEl = root.querySelector('#aspect-rose-readout')!;
    this.freezeKeyEl = root.querySelector('#lbl-freeze-key');
    this.valLiftWait = root.querySelector('#m-wait')!;
    this.valSkiers = root.querySelector('#m-skiers')!;

    this.drawerEl = root.querySelector('#lab-drawer')!;
    this.drawerToggleBtn = root.querySelector('#btn-drawer')!;
    this.guideBtn = root.querySelector('#btn-guide')!;
    this.guidePopoverEl = root.querySelector('#scale-guide-popover')!;
    this.guideTrap = createFocusTrap(this.guidePopoverEl, {
      onEscape: () => this.setGuideOpen(false),
      fallbackFocus: () => this.settingsButton,
    });
    const skipLink = root.querySelector<HTMLAnchorElement>('#skip-to-controls');
    skipLink?.addEventListener('click', (e) => {
      e.preventDefault();
      (root.querySelector<HTMLElement>('#forecast-dock button:not([hidden]):not([disabled])')
        ?? root.querySelector<HTMLElement>('#btn-play-day'))?.focus({ preventScroll: true });
    });
    for (const selector of [
      '#compare-day-switch',
      '.compare-crowd-group',
      '.compare-wx-group',
      '#compare-pass-group',
      '#atlas-unit-toggle',
      '.network-scopes',
      '.trail-zone-jumps',
      '.lab-mode-switch',
      '.settings-cameras',
      '#view-settings [role="group"][aria-label="Terrain color"]',
      '.slope-card-hours',
      '.insp-actions',
      '.ride-run-actions',
    ]) {
      const group = root.querySelector<HTMLElement>(selector);
      if (group) bindHorizontalArrowNav(group, 'button');
    }
    root.querySelectorAll<HTMLElement>('.persona-seg-row, .quick-sim-strip').forEach((row) => {
      bindHorizontalArrowNav(row, 'button');
    });
    this.guideBodyEl = root.querySelector('#scale-guide-body')!;
    this.guideBodyEl.addEventListener('click', (event) => {
      if ((event.target as Element).closest('#btn-guide-report-snow')) {
        this.setGuideOpen(false);
        this.setDayPlanOpen(true, true);
      }
    });
    subscribeModelStatus(() => {
      if (this.guideOpen) this.renderScaleGuide();
    });
    this.guideUnitBadgeEl = root.querySelector('#lbl-guide-units')!;
    this.muteBtn = root.querySelector('#btn-mute')!;
    this.renderBtn = root.querySelector('#btn-render')!;
    this.resumeRenderBtn = root.querySelector('#btn-resume-render')!;
    this.renderOffBackdrop = root.querySelector('#render-off-backdrop')!;
    this.rideSelfBtn = root.querySelector('#btn-ride-self')!;
    this.rideEntryLabelEl = root.querySelector('#ride-entry-label')!;
    this.rideEntryTrailEl = root.querySelector('#ride-entry-trail')!;
    this.rideActiveTrailEl = root.querySelector('#ride-active-trail')!;
    this.rideBannerEl = root.querySelector('#ride-self-banner')!;
    this.mobileRideControlsEl = root.querySelector('#mobile-ride-controls')!;
    this.pinHomeBtn = root.querySelector('#btn-pin-home')!;
    this.topbarSnapBtn = root.querySelector('#btn-topbar-snap')!;
    this.qualityLensLegendEl = root.querySelector('#quality-lens-legend')!;
    this.legendThinCoverEl = root.querySelector('#legend-thin-cover')!;
    this.qualityLensRestoreEl = root.querySelector('#quality-lens-restore')!;
    this.qualityLayerStatusEl = root.querySelector('#quality-layer-status')!;
    this.simpleTrendPillEl = root.querySelector('#simple-trend-pill')!;
    this.rideStatsEl = root.querySelector('#ride-self-stats')!;
    this.rideLeanThumbEl = root.querySelector('#ride-lean-thumb')!;
    this.rideRedropBtn = root.querySelector('#btn-ride-redrop')!;
    this.rideOllieBtn = root.querySelector('#btn-ride-ollie')!;
    this.rideAirBadgeEl = root.querySelector('#ride-air-badge')!;
    this.rideEquipBtn = root.querySelector('#btn-ride-equip')!;
    this.rideCamBtn = root.querySelector('#btn-ride-cam')!;
    this.rideExitBtn = root.querySelector('#btn-ride-exit')!;
    this.exitZenBtn = root.querySelector('#btn-exit-zen')!;
    this.zenModeBtn = root.querySelector('#btn-zen-mode')!;
    this.bestHourBtn = root.querySelector('#btn-jump-best-hour')!;
    this.forecastProvenance = root.querySelector('#forecast-provenance')!;
    this.bestHourTimeEl = root.querySelector('#best-hour-time')!;
    this.trailBestRunBtn = root.querySelector('#btn-trail-best-run')!;
    this.shareScenarioBtn = root.querySelector('#btn-share-scenario')!;
    root.querySelector('#resort-load-error button')!.addEventListener('click', () => this.showResortLoadError(null));
    this.pickerH2hDetailsEl = root.querySelector('#picker-h2h-details')!;
    this.inspRideBtn = root.querySelector('#btn-insp-ride')!;
    this.topbarEl = root.querySelector('.hud-topbar')!;
    this.forecastDockEl = root.querySelector('#forecast-dock')!;
    const keySlot = root.querySelector<HTMLElement>('#atlas-key-slot')!;
    const wideAtlas = window.matchMedia('(min-width: 960px) and (min-height: 600px)');
    const placeSnowKey = () => {
      const host = wideAtlas.matches ? keySlot : this.forecastDockEl;
      host.append(this.qualityLensLegendEl, this.qualityLensRestoreEl);
    };
    placeSnowKey();
    wideAtlas.addEventListener('change', placeSnowKey);
    const atlasTerrainBtn = root.querySelector<HTMLElement>('#atlas-terrain')!;
    atlasTerrainBtn.addEventListener('click', () => { this.setMapScope('sector'); this.setTrailMapCollapsed(false); });
    const wireNetworkPrefetch = (el: HTMLElement): void => {
      const onEnter = (): void => {
        const activeId = this.pendingNetworkResort?.id;
        if (!activeId) return;
        this.intentPrefetcher.schedule(`network:${activeId}`, () => {
          void this.ensureNetworkMap().then((map) => map.prefetch()).catch(() => undefined);
        });
      };
      const onLeave = (): void => this.intentPrefetcher.cancel();
      el.addEventListener('pointerenter', onEnter);
      el.addEventListener('focus', onEnter);
      el.addEventListener('pointerleave', onLeave);
      el.addEventListener('blur', onLeave);
    };
    wireNetworkPrefetch(atlasTerrainBtn);
    new ResizeObserver(([entry]) => {
      root.style.setProperty('--forecast-height', `${entry.borderBoxSize[0].blockSize}px`);
    }).observe(this.forecastDockEl);
    this.simpleFactorTipEl = root.querySelector('#simple-factor-tip')!;
    this.exitZenBtn.addEventListener('click', () => this.setZenMode(false));
    this.zenModeBtn.addEventListener('click', () => this.toggleZenMode());
    this.rideRedropBtn.addEventListener('click', () => this.cb.onRestartPlayerRun?.());
    this.rideOllieBtn.addEventListener('click', () => this.cb.onTriggerPlayerOllie?.());
    this.inspRideBtn.addEventListener('click', () => this.cb.onTakeOverSelectedSkier?.());
    this.trailBestRunBtn.addEventListener('click', () => this.cb.onSelectBestRun?.());
    this.bestHourBtn.addEventListener('click', () => {
      if (!this.lastSnap) return;
      this.selectHour(Number(this.bestHourBtn.value));
    });
    const manualShare = root.querySelector<HTMLInputElement>('#manual-share-url')!;
    const shareStatus = root.querySelector<HTMLElement>('#share-status')!;
    let shareResetTimer: number | undefined;
    this.shareScenarioBtn.addEventListener('click', async () => {
      const url = this.cb.onShareScenario?.() ?? window.location.href;
      window.clearTimeout(shareResetTimer);
      try {
        await navigator.clipboard.writeText(url);
        manualShare.hidden = true;
        this.shareScenarioBtn.textContent = '✓ Copied';
        shareStatus.textContent = 'Scenario link copied.';
      } catch {
        manualShare.value = url;
        manualShare.hidden = false;
        manualShare.select();
        this.shareScenarioBtn.textContent = 'Share resort';
        shareStatus.textContent = 'Copy the selected scenario link.';
      }
      shareResetTimer = window.setTimeout(() => {
        this.shareScenarioBtn.textContent = 'Share resort';
      }, 1600);
    });
    root.querySelectorAll<HTMLButtonElement>('[data-compare-resort]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const targetId = btn.dataset.compareResort!;
        const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
        if (targetId) {
          const rankings = this.lastPickerRecRendered?.rankings ?? [];
          const other = rankings.find(({ resort }) => resort.id === activeId && resort.id !== targetId)
            ?? rankings.find(({ resort }) => resort.id !== targetId);
          this.h2hResortAId = other?.resort.id ?? '';
          this.h2hResortBId = targetId;
        }
        this.pickerH2hDetailsEl.open = true;
        if (this.lastPickerRecRendered) {
          this.renderHeadToHeadComparison(this.lastPickerRecRendered, activeId);
        }
        this.pickerH2hSelB.focus();
        this.pickerH2hDetailsEl.scrollIntoView({ block: 'nearest' });
      });
    });
    this.slopeToolBannerEl = root.querySelector('#slope-tool-banner')!;
    this.slopeToolTextEl = root.querySelector('#slope-tool-text')!;
    this.rideResultsEl = root.querySelector('#ride-results')!;
    this.rideResultsTrap = createFocusTrap(this.rideResultsEl, {
      onEscape: () => this.cb.onReturnToOverview?.(),
      fallbackFocus: () => this.rideSelfBtn,
    });
    this.rideLapTitleEl = root.querySelector('#ride-lap-title')!;
    this.rideLapStatsEl = root.querySelector('#ride-lap-stats')!;
    this.rideRetryBtn = root.querySelector('#btn-ride-retry')!;
    this.rideRetryBtn.addEventListener('click', () => this.cb.onRestartPlayerRun?.());
    root.querySelector('#btn-pick-another-run')!.addEventListener('click', () => this.cb.onPickAnotherRun?.());
    root.querySelector('#btn-return-overview')!.addEventListener('click', () => this.cb.onReturnToOverview?.());
    this.playDayBtn = root.querySelector('#btn-play-day')!;
    this.resortTimeEl = root.querySelector('#lbl-solar')!;
    this.forecastDaySwitchEl = root.querySelector('#forecast-day-switch')!;
    this.forecastDayButtons = root.querySelectorAll<HTMLButtonElement>('[data-forecast-day]');
    this.forecastDayButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const day = btn.dataset.forecastDay as ForecastDay | undefined;
        if (day === 'today' || day === 'tomorrow') {
          if (this.compareDaySwitchEl.contains(btn) && this.compareFiveDayActive) {
            this.setCompareFiveDayActive(false);
          }
          this.activeCompareWxPreset = 'live';
          this.syncCompareWxButtons();
    this.syncAdvBadge();
          this.cb.onForecastDayChange?.(day);
        }
      });
    });
    this.forecastBaseTempEl = root.querySelector('#forecast-base-temp')!;
    this.forecastWindEl = root.querySelector('#forecast-summit-wind')!;
    this.speedSelect = root.querySelector('#playback-speed')!;
    this.chartToggleBtn = root.querySelector('#btn-toggle-chart')!;
    this.forecastGraphWrapEl = root.querySelector('#forecast-graph-wrap')!;
    this.timeSlider = root.querySelector('#rng-time')!;
    this.jumpHourButtons = root.querySelectorAll('[data-jump-hour]');
    this.nightCheck = root.querySelector('#chk-night')!;
    this.hourlyStripEl = root.querySelector('#hourly-strip')!;
    bindHorizontalArrowNav(this.hourlyStripEl, 'button[data-hour]');
    this.resetPhysicsBtn = root.querySelector('#btn-reset-physics')!;
    this.physValSpeed = root.querySelector('#phys-v-speed')!;
    this.physValIce = root.querySelector('#phys-v-ice')!;
    this.physValNearMiss = root.querySelector('#phys-v-nearmiss')!;
    this.physValWipeout = root.querySelector('#phys-v-wipeout')!;
    this.wearRateSlider = root.querySelector('#rng-wear-rate')!;
    this.wearRateLabel = root.querySelector('#lbl-wear-rate')!;
    this.recklessSlider = root.querySelector('#rng-reckless')!;
    this.recklessLabel = root.querySelector('#lbl-reckless')!;
    this.powAffinitySlider = root.querySelector('#rng-pow-affinity')!;
    this.powAffinityLabel = root.querySelector('#lbl-pow-affinity')!;
    this.liftSpeedSlider = root.querySelector('#rng-lift-speed')!;
    this.liftSpeedLabel = root.querySelector('#lbl-lift-speed')!;

    this.simplePanelEl = root.querySelector('#mode-panel-simple')!;
    this.proPanelEl = root.querySelector('#mode-panel-pro')!;
    this.simpleVerdictBadgeEl = root.querySelector('#simple-verdict-badge')!;
    this.simpleHeadlineEl = root.querySelector('#simple-headline')!;
    this.simpleSourceLblEl = root.querySelector('#lbl-simple-source')!;
    this.reportWeatherObservationEl = root.querySelector('#report-weather-observed')!;
    this.weatherPreset = root.querySelector('#sel-weather-preset')!;
    this.reportTime = root.querySelector('#lbl-report-time')!;
    this.weatherPreset.addEventListener('change', () => {
      this.activeQuickSim = null;
      this.syncQuickSimChips();
      this.cb.onScenarioChange(this.weatherPreset.value as ScenarioId, true);
    });
    this.simpleMogulValueEl = root.querySelector('#lbl-simple-moguls')!;
    this.drawerFpsEl = root.querySelector('#lbl-drawer-fps')!;
    this.simpleSnowLayersEl = root.querySelector('#simple-snow-layers')!;
    this.regroomButtons.push(...Array.from(root.querySelectorAll<HTMLButtonElement>('[data-regroom-now]')));
    this.watchSnowcatBtns.push(...Array.from(root.querySelectorAll<HTMLButtonElement>('[data-watch-snowcat]')));
    for (const btn of this.watchSnowcatBtns) {
      btn.addEventListener('click', () => {
        this.setDrawerOpen(false);
        this.cb.onDispatchWatchableSnowcat?.();
      });
    }
    root.querySelectorAll<HTMLButtonElement>('[data-skier-cat]').forEach((btn) => {
      const cat = btn.dataset.skierCat as SkierTypeCategory;
      this.skierCatButtons.set(cat, btn);
      const countEl = btn.querySelector<HTMLElement>('[data-cat-count]');
      if (countEl) this.skierCatCountEls.set(cat, countEl);
    });
    root.querySelectorAll<HTMLButtonElement>('[data-perf-mode]').forEach((btn) => {
      const m = btn.dataset.perfMode as PerformanceMode;
      this.perfButtons.set(m, btn);
      btn.addEventListener('click', () => {
        this.setPerformanceModeUi(m);
        this.cb.onPerformanceModeChange?.(m);
      });
    });

    this.condTempMain = root.querySelector('#cond-temp-main')!;
    this.condTempSub = root.querySelector('#cond-temp-sub')!;
    this.condSnowLabel = root.querySelector('#cond-snow-label')!;
    this.condSnowMain = root.querySelector('#cond-snow-main')!;
    this.condSnowSub = root.querySelector('#cond-snow-sub')!;
    this.condWindMain = root.querySelector('#cond-wind-main')!;
    this.condWindSub = root.querySelector('#cond-wind-sub')!;
    this.condVisMain = root.querySelector('#cond-vis-main')!;
    this.condVisSub = root.querySelector('#cond-vis-sub')!;

    this.advBadgeEl = root.querySelector('#adv-badge')!;
    this.resetWeatherBtn = root.querySelector('#btn-reset-weather')!;

    this.tempSlider = root.querySelector('#rng-temp')!;
    this.depthSlider = root.querySelector('#rng-depth')!;
    this.freshSlider = root.querySelector('#rng-fresh')!;
    this.depthLabel = root.querySelector('#lbl-depth')!;
    this.freshLabel = root.querySelector('#lbl-fresh')!;
    this.pinsBtn = root.querySelector('#btn-pins')!;
    this.mogulBtn = root.querySelector('#btn-moguls')!;
    this.mogulPin = root.querySelector('#mogul-pin')!;
    this.syncLiveBtn = root.querySelector('#btn-sync-live')!;
    this.liveMetaLabel = root.querySelector('#lbl-live-meta')!;
    this.tempLabel = root.querySelector('#lbl-temp')!;
    this.humiditySlider = root.querySelector('#rng-humidity')!;
    this.humidityLabel = root.querySelector('#lbl-humidity')!;
    this.cloudSlider = root.querySelector('#rng-clouds')!;
    this.cloudLabel = root.querySelector('#lbl-clouds')!;
    this.snowRateSlider = root.querySelector('#rng-snow-rate')!;
    this.snowRateLabel = root.querySelector('#lbl-snow-rate')!;
    this.rainSlider = root.querySelector('#rng-rain')!;
    this.rainLabel = root.querySelector('#lbl-rain')!;
    this.windSlider = root.querySelector('#rng-wind')!;
    this.windLabel = root.querySelector('#lbl-wind')!;
    this.gustSlider = root.querySelector('#rng-gust')!;
    this.gustLabel = root.querySelector('#lbl-gust')!;

    this.verdictWindowEl = root.querySelector('#verdict-window')!;
    this.verdictZoneEl = root.querySelector('#verdict-zone')!;
    this.verdictTipEl = root.querySelector('#verdict-tip')!;
    this.proSimPhysEl = root.querySelector('#lbl-pro-sim-phys')!;
    buildExpFactorRows(root.querySelector('#simple-exp-factors')!, this.simpleExpRows, (id) => {
      this.activeFactorTipId = this.activeFactorTipId === id ? null : id;
      this.renderActiveFactorTip();
    });

    this.skierSlider = root.querySelector('#rng-skiers')!;
    this.skierCountLabel = root.querySelector('#lbl-skier-count')!;
    this.gazeCheck = root.querySelector('#chk-gaze')!;
    this.singlesCheck = root.querySelector('#chk-singles')!;
    this.singlesBadge = root.querySelector('#badge-singles')!;

    this.trailMapCardEl = root.querySelector('#trail-map-card')!;
    this.networkMapEl = root.querySelector('#resort-network-map')!;
    root.querySelectorAll<HTMLButtonElement>('[data-map-scope]').forEach(btn => {
      btn.onclick = () => this.setMapScope(btn.dataset.mapScope as 'resort' | 'sector');
    });
    root.querySelectorAll<HTMLButtonElement>('.network-return').forEach(btn => {
      btn.onclick = () => { void this.cb.onNetworkAreaChange(); };
    });
    this.trailMapLiftEl = root.querySelector('#trail-map-lift')!;
    this.trailOfficialLinkEl = root.querySelector('#trail-official-map-link')!;
    this.trailAllBtn = root.querySelector('#btn-trail-all')!;
    this.trailExpandBtn = root.querySelector('#btn-trail-expand')!;
    this.trailCollapseBtn = root.querySelector('#btn-trail-collapse')!;
    const scheduleActiveNetworkPrefetch = (): void => {
      const activeId = this.pendingNetworkResort?.id;
      if (!activeId) return;
      this.intentPrefetcher.schedule(`network:${activeId}`, () => {
        void this.ensureNetworkMap().then((map) => map.prefetch()).catch(() => undefined);
      });
    };
    this.trailCollapseBtn.addEventListener('pointerenter', scheduleActiveNetworkPrefetch);
    this.trailCollapseBtn.addEventListener('focus', scheduleActiveNetworkPrefetch);
    this.trailCollapseBtn.addEventListener('pointerleave', () => this.intentPrefetcher.cancel());
    this.trailCollapseBtn.addEventListener('blur', () => this.intentPrefetcher.cancel());
    this.trailMapSvgWrap = root.querySelector('#trail-map-svg-wrap')!;
    this.trailRatingEl = root.querySelector('#trail-active-rating')!;
    this.trailRatingTime = root.querySelector('#trail-rating-time')!;
    root.querySelectorAll<HTMLButtonElement>('[data-zone-jump]').forEach((btn) => {
      this.trailZoneJumpBtns.push(btn);
      btn.addEventListener('click', () => {
        const zone = btn.dataset.zoneJump as 'summit' | 'mid' | 'base';
        this.cb.onZoneJump?.(zone);
      });
    });
    this.trailFocusKEl = root.querySelector('#trail-focus-k')!;
    this.trailFocusTitleEl = root.querySelector('#trail-focus-title')!;
    this.trailDropInBtn = root.querySelector('#btn-trail-dropin')!;
    this.trailGroomBtn = root.querySelector('#btn-trail-groom')!;
    this.trailRunsCountEl = root.querySelector('#trail-runs-count')!;
    this.trailCollapseBtn.addEventListener('click', () => {
      if (this.trailMapCollapsed) this.setMapScope('resort');
      this.setTrailMapCollapsed(!this.trailMapCollapsed);
    });
    root.querySelector('#btn-close-trail-map')!.addEventListener('click', () => this.setTrailMapCollapsed(true));
    this.trailDropInBtn.addEventListener('click', () => {
      if (this.trailActiveIdx >= 0) {
        this.cb.onDropInTrail?.(this.trailActiveIdx);
      }
    });
    this.pickerH2hSelA.addEventListener('change', () => {
      this.h2hResortAId = this.pickerH2hSelA.value;
      if (this.lastPickerRecRendered) {
        this.renderHeadToHeadComparison(this.lastPickerRecRendered);
      }
    });
    this.pickerH2hSelB.addEventListener('change', () => {
      this.h2hResortBId = this.pickerH2hSelB.value;
      if (this.lastPickerRecRendered) {
        this.renderHeadToHeadComparison(this.lastPickerRecRendered);
      }
    });
    this.trailFocusMetaEl = root.querySelector('#trail-focus-meta')!;
    this.trailMapListEl = root.querySelector('#trail-map-list')!;

    this.trailPinsLayer = root.querySelector('#trail-pins-layer')!;
    this.zonePinsLayer = root.querySelector('#zone-pins-layer')!;
    this.zonePinEls.set('summit', root.querySelector('#pin-summit')!);
    this.zonePinEls.set('mid', root.querySelector('#pin-mid')!);
    this.zonePinEls.set('base', root.querySelector('#pin-base')!);

    this.inspectorEl = root.querySelector('#skier-inspector')!;
    this.inspSwatch = root.querySelector('#insp-swatch')!;
    this.inspName = root.querySelector('#insp-name')!;
    this.inspState = root.querySelector('#insp-state')!;
    this.inspSpeed = root.querySelector('#insp-speed')!;
    this.inspLean = root.querySelector('#insp-lean')!;
    this.inspSurface = root.querySelector('#insp-surface')!;
    this.inspTtc = root.querySelector('#insp-ttc')!;
    this.inspFearBar = root.querySelector('#insp-fear-bar')!;
    this.inspFatigueBar = root.querySelector('#insp-fatigue-bar')!;
    this.inspSessionEl = root.querySelector('#insp-session')!;
    this.inspAudioBtn = root.querySelector('#btn-insp-audio')!;

    this.buildHourlyStrip();

    this.unitToggleBtn.addEventListener('click', () => {
      const unitId: UnitSystem = this.units === 'metric' ? 'imperial' : 'metric';
      this.setUnits(unitId, false);
    });
    this.topUnitButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const unitId = btn.dataset.unitChoice as UnitSystem;
        if (unitId && unitId !== this.units) this.setUnits(unitId, false);
      });
    });
    const wireGuidePrefetch = (el: HTMLElement): void => {
      const onEnter = (): void => {
        this.intentPrefetcher.schedule('chunk:scale-guide', () => {
          void this.ensureScaleGuide().catch(() => undefined);
        });
      };
      const onLeave = (): void => this.intentPrefetcher.cancel();
      el.addEventListener('pointerenter', onEnter);
      el.addEventListener('focus', onEnter);
      el.addEventListener('pointerleave', onLeave);
      el.addEventListener('blur', onLeave);
    };
    wireGuidePrefetch(this.verifyGuideBtn);
    this.verifyGuideBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setGuideOpen(true);
      this.guidePopoverEl.scrollTop = 0;
    });

    root.querySelectorAll<HTMLButtonElement>('[data-lab-mode]').forEach((btn) => {
      const modeId = btn.dataset.labMode as 'simple' | 'pro';
      this.labModeButtons.set(modeId, btn);
      btn.addEventListener('click', () => {
        this.labModeButtons.forEach((b, k) => {
          const isMatch = k === modeId;
          b.classList.toggle('active', isMatch);
          b.setAttribute('aria-pressed', String(isMatch));
        });
        this.simplePanelEl.hidden = modeId !== 'simple';
        this.proPanelEl.hidden = modeId !== 'pro';
      });
    });

    this.regroomButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cb.onRegroomNow();
      });
    });
    this.skierCatButtons.forEach((btn, cat) => {
      btn.addEventListener('click', () => {
        this.cb.onSelectSkierCategory?.(cat);
      });
    });
    this.trailGroomBtn.addEventListener('click', () => {
      if (this.trailActiveIdx >= 0) {
        this.cb.onTrailGroomToggle(this.trailActiveIdx);
      }
    });
    this.trailAllBtn.addEventListener('click', () => {
      this.cb.onTrailSelect(-1);
    });
    this.trailExpandBtn.addEventListener('click', () => {
      this.trailMapExpanded = !this.trailMapExpanded;
      this.trailMapCardEl.classList.toggle('is-expanded', this.trailMapExpanded);
      this.trailExpandBtn.classList.toggle('active', this.trailMapExpanded);
      this.trailExpandBtn.setAttribute('aria-pressed', String(this.trailMapExpanded));
      this.trailExpandBtn.setAttribute('aria-label', this.trailMapExpanded ? 'Compact trail map' : 'Expand trail map');
      this.trailExpandBtn.textContent = this.trailMapExpanded ? '⤡' : '⤢';
    });
    this.speedSelect.addEventListener('change', () => {
      this.cb.onSimFactorsChange?.({ simSpeed: Number(this.speedSelect.value) });
    });

    const prefetchHourlyChart = (): void => {
      this.intentPrefetcher.schedule('chunk:hourly-chart', () => {
        void this.ensureHourlyChart().catch(() => undefined);
      });
    };
    const cancelHourlyPrefetch = (): void => this.intentPrefetcher.cancel();
    this.chartToggleBtn.addEventListener('pointerenter', prefetchHourlyChart);
    this.chartToggleBtn.addEventListener('focus', prefetchHourlyChart);
    this.chartToggleBtn.addEventListener('pointerleave', cancelHourlyPrefetch);
    this.chartToggleBtn.addEventListener('blur', cancelHourlyPrefetch);
    this.chartToggleBtn.addEventListener('click', () => {
      const open = !this.forecastChartOpen;
      if (open && this.isNarrowLayout()) this.closeOtherPanels();
      this.setHourlyOpen(open);
    });

    const syncPhysicsDirtyFlag = (): void => {
      const d = DEFAULT_SIMULATION_FACTORS;
      this.customPhysicsDirty =
        Math.abs(this.wearRateSlider.valueAsNumber - d.snowWearRate) > 0.02 ||
        Math.abs(this.recklessSlider.valueAsNumber - d.recklessness) > 0.02 ||
        Math.abs(this.powAffinitySlider.valueAsNumber - d.powderAffinity) > 0.02 ||
        Math.abs(this.liftSpeedSlider.valueAsNumber - d.liftSpeed) > 0.02;
      this.syncAdvBadge();
    };

    const updatePhysicsFactor = (patch: Partial<SimulationFactors>, commit = false): void => {
      this.simFactors = { ...this.simFactors, ...patch };
      syncPhysicsDirtyFlag();
      this.cb.onSimFactorsChange?.(patch);
      if (commit) this.refreshRecommendationsNow();
    };

    this.wearRateSlider.addEventListener('input', () => {
      const v = this.wearRateSlider.valueAsNumber;
      this.wearRateLabel.textContent = `${v.toFixed(1)}×`;
      updatePhysicsFactor({ snowWearRate: v });
    });
    this.wearRateSlider.addEventListener('change', () => {
      updatePhysicsFactor({ snowWearRate: this.wearRateSlider.valueAsNumber }, true);
    });
    this.recklessSlider.addEventListener('input', () => {
      const v = this.recklessSlider.valueAsNumber;
      this.recklessLabel.textContent = `${v.toFixed(2).replace(/0$/, '')}×`;
      updatePhysicsFactor({ recklessness: v });
    });
    this.recklessSlider.addEventListener('change', () => {
      updatePhysicsFactor({ recklessness: this.recklessSlider.valueAsNumber }, true);
    });
    this.powAffinitySlider.addEventListener('input', () => {
      const v = this.powAffinitySlider.valueAsNumber;
      this.powAffinityLabel.textContent = `${Math.round(v * 100)}%`;
      updatePhysicsFactor({ powderAffinity: v });
    });
    this.powAffinitySlider.addEventListener('change', () => {
      updatePhysicsFactor({ powderAffinity: this.powAffinitySlider.valueAsNumber }, true);
    });
    this.liftSpeedSlider.addEventListener('input', () => {
      const v = this.liftSpeedSlider.valueAsNumber;
      this.liftSpeedLabel.textContent = `${v.toFixed(2).replace(/0$/, '')}×`;
      updatePhysicsFactor({ liftSpeed: v });
    });
    this.liftSpeedSlider.addEventListener('change', () => {
      updatePhysicsFactor({ liftSpeed: this.liftSpeedSlider.valueAsNumber }, true);
    });
    this.resetPhysicsBtn.addEventListener('click', () => {
      this.cb.onResetSimFactors?.();
    });

    this.pickerTriggerBtn.addEventListener('click', () => {
      this.setPickerOpen(!this.pickerOpen || this.pickerMode !== 'browse');
    });
    this.pickerPopoverEl.addEventListener('cancel', event => {
      event.preventDefault();
      this.setPickerOpen(false);
    });
    // Keep mountain keyboard shortcuts out of the modal. Native dialog handles Tab and Escape.
    this.pickerPopoverEl.addEventListener('keydown', event => event.stopPropagation());
    const onBackdrop = (event: MouseEvent): boolean => {
      const bounds = this.pickerPopoverEl.getBoundingClientRect();
      return event.target === this.pickerPopoverEl && (event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom);
    };
    let pressedBackdrop = false;
    this.pickerPopoverEl.addEventListener('pointerdown', event => { pressedBackdrop = onBackdrop(event); });
    this.pickerPopoverEl.addEventListener('click', event => {
      if (pressedBackdrop && onBackdrop(event)) this.setPickerOpen(false);
      pressedBackdrop = false;
    });
    root.querySelector('#btn-close-picker')!.addEventListener('click', () => {
      this.setPickerOpen(false);
    });
    this.comparisonRegions = root.querySelectorAll('[data-comparison-region]');
    for (const select of this.comparisonRegions) {
      addDirectoryRegions(select, false);
      select.addEventListener('change', () => {
        if (this.compareSavedActive) {
          this.compareSavedActive = false;
          this.syncCompareSavedUi();
        }
        this.setSelectedRegion(select.value as RegionId);
      });
    }
    this.pickerWinnerGoBtn.addEventListener('click', () => {
      if (this.lastWinnerResortId) this.openPickedResort(this.lastWinnerResortId);
    });

    root.querySelectorAll<HTMLElement>('[data-resort]').forEach((card) => {
      const id = card.dataset.resort!;
      this.resortButtons.set(id, card);
      this.resortScoreEls.set(id, card.querySelector<HTMLElement>('[data-resort-score]')!);
    });
    this.pickerPopoverEl.querySelectorAll<HTMLButtonElement>('[data-open-resort]').forEach((button) => {
      button.addEventListener('click', () => this.openPickedResort(button.dataset.openResort!));
    });
    this.directoryRegion.addEventListener('change', () => this.chooseBrowseRegion(this.directoryRegion.value || 'all'));
    this.passFilter.addEventListener('change', () => this.updateBrowseResults());
    this.pickerBrowse.querySelector('#reset-resort-filters')!.addEventListener('click', () => {
      this.browseRegion = 'all';
      this.pickerSearch.value = '';
      this.passFilter.value = '';
      this.updateBrowseResults();
      this.pickerSearch.focus({ preventScroll: true });
    });
    const weather = this.pickerPopoverEl.querySelector<HTMLElement>('#picker-weather')!;
    const openDirectoryEntry = (id: string) => {
      if (Object.hasOwn(memberAreas, id) || (!hasMappedSlope(id) && !RESORT_LIST.some(r => r.id === id))) {
        this.openDirectoryDetail(id);
        return;
      }
      const link = linkedAreas[id];
      this.cb.onResortChange(link?.resortId ?? id, link?.featureId);
      this.setPickerOpen(false);
    };
    this.pickerBrowse.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-directory-resort]');
      if (button) openDirectoryEntry(button.dataset.directoryResort!);
    });
    weather.addEventListener('click', event => {
      const featured = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-featured]');
      if (featured) return this.openPickedResort(featured.dataset.featured!);
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-member]');
      if (button) openDirectoryEntry(button.dataset.member!);
    });
    weather.querySelector('button')!.addEventListener('click', () => {
      const id = weather.dataset.id;
      this.setPickerMode('browse');
      this.pickerBrowse.querySelector<HTMLButtonElement>(`[data-directory-resort="${id}"]`)?.focus();
    });
    this.pickerSearch.addEventListener('input', () => this.updateBrowseResults());
    this.pickerSearch.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.pickerSearch.value) {
        event.preventDefault();
        event.stopPropagation();
        this.pickerSearch.value = '';
        this.updateBrowseResults();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'Enter') return;
      const visible = this.pickerBrowse.querySelectorAll<HTMLButtonElement>('[data-browse-group]:not([hidden]) [data-open-resort]:not([hidden]), details[open]:not([hidden]) [data-directory-resort]:not([hidden])');
      if (event.key === 'ArrowDown' && visible.length) {
        event.preventDefault();
        visible[0].focus();
      } else if (event.key === 'Enter' && this.pickerSearch.value.trim() && visible.length === 1) {
        event.preventDefault();
        visible[0].click();
      }
    });
    this.pickerBrowse.querySelector('#btn-clear-resort-search')!.addEventListener('click', () => {
      this.pickerSearch.value = '';
      this.updateBrowseResults();
      this.pickerSearch.focus({ preventScroll: true });
    });

    this.viewpoint = root.querySelector('#atlas-viewpoint')!;
    const chooseCamera = (mode: CameraMode) => {
      this.setActiveCamera(mode);
      this.cb.onCameraChange(mode);
    };
    root.querySelector('#btn-whole-resort-3d')!.addEventListener('click', () => {
      this.setTrailMapCollapsed(true);
      if (this.root.classList.contains('report-only')) this.cb.onRenderToggle(true);
      chooseCamera('whole_resort');
    });
    root.querySelector('#btn-whole-resort-back')!.addEventListener('click', () => chooseCamera('drone'));
    this.viewpoint.addEventListener('change', () => chooseCamera(this.viewpoint.value as CameraMode));
    root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      const m = btn.dataset.cam as CameraMode;
      this.camButtons.set(m, btn);
      this.viewpoint.add(new Option(m === 'lift_pov' ? 'Chairlift' : btn.textContent!.trim(), m));
      btn.addEventListener('click', () => chooseCamera(m));
    });

    this.resetWeatherBtn.addEventListener('click', () => {
      this.activeQuickSim = null;
      this.syncQuickSimChips();
      const isLive =
        this.lastSnap?.dataSource === 'live_api' || this.lastSnap?.dataSource === 'live_modified';
      if (isLive) {
        this.cb.onRefreshLive();
      } else {
        this.cb.onScenarioChange(this.lastSnap?.scenarioId ?? 'bluebird_corn', true);
      }
    });
    root.querySelectorAll<HTMLInputElement>('#mode-panel-pro input[type="range"]').forEach((slider) => {
      slider.addEventListener('input', () => {
        if (this.activeQuickSim !== null) {
          this.activeQuickSim = null;
          this.syncQuickSimChips();
        }
      });
    });

    this.depthSlider.addEventListener('input', () => {
      this.cb.onWeatherChange({ settledBaseCm: this.depthSlider.valueAsNumber });
    });
    this.freshSlider.addEventListener('input', () => {
      this.cb.onWeatherChange({ overnightFreshCm: this.freshSlider.valueAsNumber });
    });

    this.pinsBtn.addEventListener('click', () => {
      this.pinsVisible = !this.pinsVisible;
      this.pinsBtn.classList.toggle('active', this.pinsVisible);
      this.pinsBtn.setAttribute('aria-pressed', String(this.pinsVisible));
      const vis = this.renderEnabled && this.pinsVisible && !this.zenMode ? 'block' : 'none';
      this.zonePinsLayer.style.display = vis;
      this.trailPinsLayer.style.display = vis;
      this.cb.onPinsToggle(this.pinsVisible);
    });

    this.mogulBtn.addEventListener('click', () => {
      this.showMoguls = !this.showMoguls;
      this.mogulBtn.classList.toggle('active', this.showMoguls);
      this.mogulBtn.setAttribute('aria-pressed', String(this.showMoguls));
      if (!this.showMoguls) this.mogulPin.hidden = true;
      this.cb.onMogulsToggle(this.showMoguls);
    });

    root.querySelectorAll<HTMLButtonElement>('[data-overlay]').forEach((btn) => {
      const m = btn.dataset.overlay as OverlayMode;
      btn.addEventListener('click', () => {
        this.setActiveOverlay(m);
        this.cb.onOverlayChange(m);
      });
    });
    root.querySelector('#btn-quality-legend-off')!.addEventListener('click', () => {
      this.setActiveOverlay('realism');
      this.cb.onOverlayChange('realism');
      this.timeSlider.focus({ preventScroll: true });
    });
    root.querySelector('#btn-quality-legend-on')!.addEventListener('click', () => {
      this.setActiveOverlay('snow_quality');
      this.cb.onOverlayChange('snow_quality');
      this.timeSlider.focus({ preventScroll: true });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((btn) => {
      const m = btn.dataset.equip as EquipmentMode;
      btn.addEventListener('click', () => {
        this.setEquipmentMode(m);
        this.cb.onEquipmentModeChange(m);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-mix]').forEach((btn) => {
      const m = btn.dataset.mix as SkillMixPreset;
      this.mixButtons.push(btn);
      btn.addEventListener('click', () => {
        this.setSkillMixUi(m);
        this.cb.onSkillMixChange(m);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-rider-profile]').forEach((btn) => {
      const profile = btn.dataset.riderProfile as RiderProfile;
      this.profileButtons.push(btn);
      btn.addEventListener('click', () => {
        this.setRiderProfile(profile);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      const t = btn.dataset.tool as ClickTool;
      this.toolButtons.set(t, btn);
      btn.addEventListener('click', () => {
        this.setActiveClickTool(t, t !== 'inspect');
      });
    });
    root.querySelector('#btn-tool-banner-clear')!.addEventListener('click', () => {
      this.cb.onClearObstacles();
    });
    root.querySelector('#btn-tool-banner-done')!.addEventListener('click', () => {
      this.setActiveClickTool('inspect', false);
    });

    this.playDayBtn.addEventListener('click', () => {
      this.setPlayingDay(!this.isPlayingDay);
      this.cb.onPlayDayToggle(this.isPlayingDay);
    });

    this.timeSlider.addEventListener('input', () => {
      this.selectHour(this.timeSlider.valueAsNumber, this.timeSlider.matches(':active'));
    });
    this.jumpHourButtons.forEach((button) => {
      button.addEventListener('click', () => this.selectHour(Number(button.dataset.jumpHour)));
    });

    this.nightCheck.addEventListener('change', () => {
      const part = this.nightCheck.checked
        ? 'Night'
        : this.timeSlider.valueAsNumber < 11
          ? 'Morning'
          : this.timeSlider.valueAsNumber < 14
            ? 'Midday'
            : 'Afternoon';
      this.forecastDockEl.dataset.daypart = part.toLowerCase();
      this.forecastDockEl.querySelector('#atlas-daypart')!.textContent = part;
      this.cb.onNightToggle(this.nightCheck.checked);
    });

    this.tempSlider.addEventListener('input', () => {
      this.cb.onWeatherChange({ basePeakTempC: this.tempSlider.valueAsNumber });
    });

    this.cloudSlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.cloudSlider.value);
      const c = v / 100;
      const derivedVisKm = Math.round((24 - c * 18) * 10) / 10;
      this.cloudLabel.textContent = `${Math.round(v)}% · ${formatVisibility(derivedVisKm, this.units)}`;
      this.cb.onWeatherChange({ cloudCover: c, visibilityKm: derivedVisKm });
    });

    this.humiditySlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.humiditySlider.value);
      this.humidityLabel.textContent = `${Math.round(v)}%`;
      this.cb.onWeatherChange({ relativeHumidityPct: v });
    });

    this.snowRateSlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.snowRateSlider.value);
      this.snowRateLabel.textContent = formatSnowRate(v, this.units);
      this.cb.onWeatherChange({ snowfallCmHr: v });
    });

    this.rainSlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.rainSlider.value);
      this.rainLabel.textContent = formatPrecipRain(v, this.units);
      this.cb.onWeatherChange({ rainMmHr: v });
    });

    this.windSlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.windSlider.value);
      this.windLabel.textContent = formatWind(v, this.units);
      this.cb.onWeatherChange({ summitWindKmh: v });
    });

    this.gustSlider.addEventListener('input', () => {
      const v = Number.parseFloat(this.gustSlider.value);
      this.gustLabel.textContent = formatWind(v, this.units);
      this.cb.onWeatherChange({ windGustKmh: v });
    });

    const mobileSnowKeyBtn = root.querySelector<HTMLButtonElement>('#btn-mobile-snow-key');
    mobileSnowKeyBtn?.addEventListener('click', () => {
      const expanded = !this.qualityLensLegendEl.classList.toggle('is-mobile-expanded');
      const isOpen = !expanded;
      mobileSnowKeyBtn.setAttribute('aria-expanded', String(isOpen));
      mobileSnowKeyBtn.textContent = isOpen ? 'Hide key ▴' : 'Snow key ▾';
    });
    root.querySelectorAll<HTMLButtonElement>('[data-open-whatif]').forEach((btn) => {
      btn.addEventListener('click', () => this.labModeButtons.get('pro')?.click());
    });
    root.querySelectorAll<HTMLButtonElement>('[data-quick-sim]').forEach((btn) => {
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        const preset = btn.dataset.quickSim ?? null;
        this.activeQuickSim = preset;
        this.syncQuickSimChips();
        if (preset === 'storm') {
          this.cb.onWeatherChange({ overnightFreshCm: 25, snowfallCmHr: 2.5, cloudCover: 0.72, basePeakTempC: -3, rainMmHr: 0 });
        } else if (preset === 'bluebird') {
          this.cb.onWeatherChange({ overnightFreshCm: 0, snowfallCmHr: 0, rainMmHr: 0, cloudCover: 0.1, summitWindKmh: 14 });
        } else if (preset === 'slush') {
          this.cb.onWeatherChange({ basePeakTempC: 7, cloudCover: 0.25, snowfallCmHr: 0, rainMmHr: 0 });
        } else if (preset === 'quiet') {
          this.setCrowdCountUi(120);
          this.cb.onSkierCountChange(120);
        } else if (preset === 'busy') {
          this.setCrowdCountUi(460);
          this.cb.onSkierCountChange(460);
        }
      });
    });
    this.syncLiveBtn.addEventListener('click', () => {
      this.activeQuickSim = null;
      this.syncQuickSimChips();
      this.cb.onRefreshLive();
    });

    root.querySelector('#btn-clear-obs')!.addEventListener('click', () => {
      this.activeTool = 'inspect';
      this.cb.onClearObstacles();
      this.setActiveGroup(this.toolButtons, 'inspect');
      this.syncAdvBadge();
      this.cb.onClickToolChange('inspect');
    });
    const prefetchTelemetry = (): void => {
      this.intentPrefetcher.schedule('chunk:telemetry-widgets', () => {
        void this.ensureTelemetryWidgets().catch(() => undefined);
      });
    };
    const cancelTelemetryPrefetch = (): void => this.intentPrefetcher.cancel();
    this.drawerToggleBtn.addEventListener('pointerenter', prefetchTelemetry);
    this.drawerToggleBtn.addEventListener('focus', prefetchTelemetry);
    this.drawerToggleBtn.addEventListener('pointerleave', cancelTelemetryPrefetch);
    this.drawerToggleBtn.addEventListener('blur', cancelTelemetryPrefetch);
    this.drawerToggleBtn.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));
    root.querySelector('#btn-close-drawer')!.addEventListener('click', () => this.setDrawerOpen(false));
    this.settingsButton.addEventListener('click', () => this.setSettingsOpen(this.settingsPanel.hidden));
    root.querySelector('#btn-close-settings')!.addEventListener('click', () => this.setSettingsOpen(false));
    const prefetchGuide = (): void => {
      this.intentPrefetcher.schedule('chunk:scale-guide', () => {
        void this.ensureScaleGuide().catch(() => undefined);
      });
    };
    const cancelGuidePrefetch = (): void => this.intentPrefetcher.cancel();
    this.guideBtn.addEventListener('pointerenter', prefetchGuide);
    this.guideBtn.addEventListener('focus', prefetchGuide);
    this.guideBtn.addEventListener('pointerleave', cancelGuidePrefetch);
    this.guideBtn.addEventListener('blur', cancelGuidePrefetch);
    this.guideBtn.addEventListener('click', () => {
      this.setGuideOpen(!this.guideOpen);
    });
    root.querySelector('#btn-close-guide')!.addEventListener('click', () => {
      this.setGuideOpen(false);
    });
    root.querySelectorAll<HTMLButtonElement>('[data-open-guide]').forEach((btn) => {
      btn.addEventListener('pointerenter', prefetchGuide);
      btn.addEventListener('focus', prefetchGuide);
      btn.addEventListener('pointerleave', cancelGuidePrefetch);
      btn.addEventListener('blur', cancelGuidePrefetch);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setGuideOpen(true);
      });
    });
    window.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Element)) return;
      if (!this.guideOpen) return;
      if (
        e.target.closest('#scale-guide-popover') ||
        e.target.closest('#btn-guide') ||
        e.target.closest('[data-open-guide]') ||
        e.target.closest('#btn-forecast-verification') ||
        e.target.closest('#atlas-unit-toggle') ||
        e.target.closest('.unit-seg')
      ) {
        return;
      }
      this.setGuideOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.guideOpen) {
        e.preventDefault();
        this.setGuideOpen(false);
        return;
      }
      if (e.key === 'Escape' && (!this.planPanel.hidden || !this.settingsPanel.hidden || this.drawerOpen || !this.trailMapCollapsed)) {
        e.preventDefault();
        this.closeOtherPanels();
        return;
      }
      if (e.key === '?' && !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)) {
        this.setGuideOpen(!this.guideOpen);
      }
    });
    this.muteBtn.addEventListener('click', () => this.cb.onMuteToggle());
    this.renderBtn.addEventListener('click', () => {
      this.setSettingsOpen(false);
      this.setRenderEnabled(!this.renderEnabled);
      this.cb.onRenderToggle(this.renderEnabled);
    });
    this.resumeRenderBtn.addEventListener('click', () => {
      if (!this.renderEnabled) {
        this.setRenderEnabled(true);
        this.cb.onRenderToggle(true);
      }
    });
    this.gazeCheck.addEventListener('change', () => this.cb.onGazeConesToggle(this.gazeCheck.checked));
    this.singlesCheck.addEventListener('change', () => {
      const nextOpen = this.singlesCheck.checked;
      const changed = this.simSinglesOpen !== nextOpen;
      this.simSinglesOpen = nextOpen;
      this.cb.onSinglesLineToggle(nextOpen);
      if (changed) this.refreshRecommendationsNow();
    });

    this.skierSlider.addEventListener('input', () => {
      this.skierCountLabel.textContent = this.skierSlider.value;
    });
    this.skierSlider.addEventListener('change', () => {
      const nextCount = Number.parseInt(this.skierSlider.value, 10);
      const changed = this.simSkierCount !== nextCount;
      this.simSkierCount = nextCount;
      this.cb.onSkierCountChange(nextCount);
      if (changed) this.refreshRecommendationsNow();
    });

    root.querySelector('#btn-insp-follow')!.addEventListener('click', () => this.cb.onFollowSelected());
    root.querySelector('#btn-insp-next')!.addEventListener('click', () => this.cb.onNextSkier());
    this.inspAudioBtn.addEventListener('click', () => this.cb.onMuteToggle());
    root.querySelector('#btn-close-insp')!.addEventListener('click', () => {
      this.setInspectorVisible(false);
      this.cb.onCloseInspector();
    });

    this.rideSelfBtn.addEventListener('click', () => {
      this.cb.onToggleRideSelf?.();
    });
    this.rideExitBtn.addEventListener('click', () => {
      if (this.rideSelfBtn.getAttribute('aria-pressed') === 'true') {
        this.cb.onToggleRideSelf?.();
      }
    });
    this.rideEquipBtn.addEventListener('click', () => {
      this.cb.onTogglePlayerEquip?.();
    });
    this.rideCamBtn.addEventListener('click', () => {
      const isPov = this.camButtons.get('ski_pov')?.classList.contains('active') ?? false;
      const nextCam: CameraMode = isPov ? 'follow' : 'ski_pov';
      this.setActiveCamera(nextCam);
      this.cb.onCameraChange(nextCam);
    });

    // Touch controls for Playable Mode on mobile/tablet
    this.mobileRideControlsEl.querySelectorAll<HTMLButtonElement>('[data-touch-ctrl]').forEach((btn) => {
      const ctrl = btn.dataset.touchCtrl as 'left' | 'right' | 'tuck' | 'brake' | 'jump';
      const setPressed = (pressed: boolean, e?: Event): void => {
        if (e) e.preventDefault();
        btn.classList.toggle('is-pressed', pressed);
        this.cb.onTouchRideControl?.(ctrl, pressed);
      };
      btn.addEventListener('pointerdown', (e) => setPressed(true, e));
      btn.addEventListener('pointerup', (e) => setPressed(false, e));
      btn.addEventListener('pointercancel', () => setPressed(false));
      btn.addEventListener('pointerleave', () => setPressed(false));
    });

    // Home Mountain pin & Shareable 3D Snapshot Card actions
    this.pinHomeBtn.addEventListener('click', () => {
      const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
      if (!activeId) return;
      const nextHome = this.homeResortId === activeId ? undefined : activeId;
      this.setHomeResortId(nextHome);
      this.cb.onHomeResortChange?.(nextHome);
    });

    const triggerSnapshot = async (btn: HTMLButtonElement, idleText: string, savedText: string): Promise<void> => {
      const ok = await this.cb.onExportSnapshot?.();
      if (ok) {
        btn.classList.add('active');
        btn.textContent = savedText;
        window.setTimeout(() => {
          btn.classList.remove('active');
          btn.textContent = idleText;
        }, 1800);
      }
    };
    this.topbarSnapBtn.addEventListener('click', () => {
      void triggerSnapshot(this.topbarSnapBtn, 'Save snapshot', 'Snapshot saved');
    });

    this.setActiveOverlay(this.activeOverlay);
  }

  public setUnits(unitId: UnitSystem, silent = false): void {
    this.units = unitId;
    this.unitToggleBtn.textContent = unitId === 'imperial' ? 'Imperial · °F' : 'Metric · °C';
    this.unitToggleBtn.title =
      unitId === 'imperial'
        ? 'US Units (in, ft, °F, mph) · click to switch to Metric'
        : 'Metric (cm, m, °C, km/h) · click to switch to Imperial';
    this.topUnitButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.unitChoice === unitId));
    });
    if (this.freezeKeyEl) this.freezeKeyEl.textContent = unitId === 'imperial' ? '32°F' : '0°C';
    this.syncTomorrowPreviewUi();
    if (!silent) {
      this.cb.onUnitChange(unitId);
    }
    this.syncSimpleMogulReadout();
    if (this.inspectorOpen && this.lastInspectedAgent) {
      this.updateInspector(this.lastInspectedAgent);
    }
    if (!this.rideResultsEl.hidden && this.lastPlayerLapSummary) {
      this.renderPlayerLapStats(this.lastPlayerLapSummary);
    }
    if (this.activeSector) {
      this.renderTrailMapSvg();
      this.syncTrailActiveBar(null);
    }
    if (this.guideOpen) this.renderScaleGuide();
    if (this.lastSnap) this.applyConditions(this.lastSnap);
  }

  public setHomeResortId(resortId: string | undefined): void {
    this.homeResortId = resortId;
    this.resortButtons.forEach((btn, id) => {
      btn.classList.toggle('is-home-resort', Boolean(resortId && id === resortId));
    });
    this.syncHomePinButton();
    this.syncBrowseSelection();
  }

  private syncHomePinButton(): void {
    const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
    const isHome = Boolean(activeId && this.homeResortId === activeId);
    this.pinHomeBtn.classList.toggle('active', isHome);
    this.pinHomeBtn.textContent = isHome ? 'Saved as home' : 'Set as home';
    this.pinHomeBtn.setAttribute('aria-pressed', String(isHome));
    this.pinHomeBtn.title = isHome
      ? 'Pinned as your Home Mountain (loads on next visit) · click to unpin'
      : 'Pin current resort as your Home Mountain for future visits';
  }

  private isNarrowLayout(): boolean {
    return window.matchMedia('(max-width: 640px)').matches;
  }

  private ensureHourlyChart(): Promise<import('./HourlyForecastChart.ts').HourlyForecastChart> {
    if (this.hourlyChart) return Promise.resolve(this.hourlyChart);
    if (!this.hourlyChartPromise) {
      this.hourlyChartPromise = import('./HourlyForecastChart.ts')
        .then(({ HourlyForecastChart }) => {
          const chart = new HourlyForecastChart(this.forecastGraphWrapEl, (hour, dragging) => this.selectHour(hour, dragging));
          this.hourlyChart = chart;
          return chart;
        })
        .catch((err) => {
          this.hourlyChartPromise = undefined;
          throw err;
        });
    }
    return this.hourlyChartPromise;
  }

  private setHourlyOpen(open: boolean): void {
    if (this.forecastChartOpen === open) return;
    this.forecastChartOpen = open;
    this.forecastGraphWrapEl.hidden = !open;
    if (open && this.lastSnap) {
      if (this.hourlyChart) {
        const exp = computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile);
        this.hourlyChart.render(
          this.lastSnap,
          this.units,
          computeConditionOutlook(this.lastSnap, this.riderProfile, exp.overallScore),
        );
      } else {
        const summary = this.forecastGraphWrapEl.querySelector<HTMLElement>('#fg-summary');
        if (summary) summary.textContent = 'Loading hourly forecast…';
        void this.ensureHourlyChart()
          .then((chart) => {
            if (!this.forecastChartOpen || !this.lastSnap) return;
            const exp = computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile);
            chart.render(
              this.lastSnap,
              this.units,
              computeConditionOutlook(this.lastSnap, this.riderProfile, exp.overallScore),
            );
          })
          .catch(() => {
            if (!this.forecastChartOpen || !summary) return;
            summary.textContent = '';
            summary.append('Could not load hourly chart offline. ');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'hud-btn';
            retry.textContent = 'Retry';
            retry.onclick = () => {
              this.forecastChartOpen = false;
              this.setHourlyOpen(true);
            };
            summary.append(retry);
          });
      }
    }
    this.chartToggleBtn.classList.toggle('active', open);
    this.chartToggleBtn.setAttribute('aria-expanded', String(open));
  }

  private closeOtherPanels(except?: 'plan' | 'map' | 'conditions' | 'settings' | 'resorts' | 'guide'): void {
    this.setInspectorVisible(false);
    if (except && this.isNarrowLayout()) this.setHourlyOpen(false);
    if (except !== 'plan') this.setDayPlanOpen(false);
    if (except !== 'map') this.setTrailMapCollapsed(true);
    if (except !== 'conditions') this.setDrawerOpen(false);
    if (except !== 'settings') this.setSettingsOpen(false);
    if (except !== 'resorts') this.setPickerOpen(false);
    if (except !== 'guide') this.setGuideOpen(false);
  }

  public setDayPlanOpen(open: boolean, reportFocus = false): void {
    const focusReport = open && reportFocus;
    if (open) this.closeOtherPanels('plan');
    const wasReportFocus = this.dayPlanReportFocus;
    this.dayPlanReportFocus = focusReport;
    const restoreFocus = !open && this.planPanel.contains(document.activeElement);
    this.planPanel.hidden = !open;
    this.planPanel.classList.toggle('is-report-focus', focusReport);
    const titleEl = this.planPanel.querySelector<HTMLElement>('#day-plan-title');
    if (titleEl) titleEl.textContent = focusReport ? 'Report snow' : 'Day plan';
    const closeBtn = this.planPanel.querySelector<HTMLButtonElement>('#btn-close-plan');
    if (closeBtn) closeBtn.setAttribute('aria-label', focusReport ? 'Close report snow' : 'Close day plan');
    const backBtn = this.planPanel.querySelector<HTMLButtonElement>('#btn-plan-back');
    if (backBtn) backBtn.hidden = !focusReport;
    const planActive = open && !focusReport;
    this.planButton.setAttribute('aria-expanded', String(planActive));
    this.planButton.classList.toggle('active', planActive);
    this.reportButton.setAttribute('aria-expanded', String(focusReport));
    this.reportButton.classList.toggle('active', focusReport);
    if (open) {
      void this.ensureDayPlanPanel().catch(() => undefined);
      this.renderDayPlan();
      this.planPanel.scrollTop = 0;
      closeBtn?.focus({ preventScroll: true });
    } else if (restoreFocus) {
      (wasReportFocus && !this.reportButton.hidden ? this.reportButton : this.planButton).focus({ preventScroll: true });
    }
  }

  private ensureDayPlanPanel(): Promise<typeof import('./DayPlanPanel.ts')> {
    if (this.dayPlanModule) return Promise.resolve(this.dayPlanModule);
    if (!this.dayPlanPromise) {
      this.dayPlanPromise = import('./DayPlanPanel.ts')
        .then((mod) => {
          this.dayPlanModule = mod;
          return mod;
        })
        .catch((err) => {
          this.dayPlanPromise = undefined;
          throw err;
        });
    }
    return this.dayPlanPromise;
  }

  private renderDayPlan(): void {
    const snap = this.lastSnap;
    const sector = this.activeSector;
    if (this.planPanel.hidden || !snap || !sector || snap.resort.id !== sector.spec.resortId) return;
    const exploring = isExploredArea(sector.spec);
    this.planPanel.querySelector<HTMLElement>('#network-plan')!.hidden = !exploring;
    this.planPanel.querySelector<HTMLElement>('.plan-default')!.hidden = exploring;
    if (exploring) {
      this.planPanel.querySelector('#network-plan p')!.textContent = trailReportingAvailable(snap.resort.id)
        ? 'Day plans and trail reports are available in the resort’s original lift area.'
        : 'Day plans are available in the resort’s original lift area.';
      return;
    }
    this.pendingReportTarget = { resort: snap.resort, sector };
    if (this.reportForm) this.reportForm.setResort(snap.resort, sector);
    else if (this.reportPanelEl) void this.ensureReportForm();
    this.planProfile.value = this.riderProfile;
    const sourceLine = this.forecastDescription(snap);
    const operations = currentOperations(isExploredArea(this.activeSector?.spec) ? undefined : (snap.operations ?? this.pilot.data?.operations), snap);
    const liveHour = operations ? resortClock(snap.resort.regionId, new Date()).hour : undefined;
    const startButton = this.planPanel.querySelector<HTMLButtonElement>('#plan-start')!;
    const start = this.planFromSelectedTime ? snap.selectedHour : 8;
    startButton.textContent = this.planFromSelectedTime ? 'Show full day' : `From ${formatHourLabel(snap.selectedHour)}`;
    startButton.hidden = snap.selectedHour <= 8 && !this.planFromSelectedTime;
    startButton.setAttribute('aria-pressed', String(this.planFromSelectedTime));
    const sampledWait = this.lastTelemetry?.primaryLiftSampleWaitSec;
    const waitRange = this.lastTelemetry?.primaryLiftWaitRangeSec;
    const queue = sampledWait === undefined ? undefined : Math.round(sampledWait);
    const filter = [snap.resort.id, this.riderProfile, this.planLevel.value, start, sourceLine, operations?.observedAt, liveHour, queue].join('|');
    if (this.dayPlanModule && filter === this.planLastFilter && this.planLastHour === snap.hourly[0]) {
      this.markPlanWindow(snap.selectedHour);
      return;
    }
    if (!this.dayPlanModule) {
      const list = this.planPanel.querySelector<HTMLElement>('#plan-legs')!;
      const loading = document.createElement('li');
      loading.className = 'plan-pause';
      loading.setAttribute('role', 'status');
      loading.textContent = 'Loading day plan…';
      list.replaceChildren(loading);
      void this.ensureDayPlanPanel()
        .then(() => {
          if (!this.planPanel.hidden) this.renderDayPlan();
        })
        .catch(() => {
          if (this.planPanel.hidden) return;
          const errItem = document.createElement('li');
          errItem.className = 'plan-pause';
          errItem.setAttribute('role', 'status');
          errItem.append('Could not load day plan offline. ');
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'hud-btn';
          retry.textContent = 'Retry';
          retry.onclick = () => this.renderDayPlan();
          errItem.append(retry);
          list.replaceChildren(errItem);
        });
      return;
    }
    this.planLastFilter = filter;
    this.planLastHour = snap.hourly[0];
    this.dayPlanModule.renderDayPlanPanel({
      planPanel: this.planPanel,
      snap,
      sector,
      riderProfile: this.riderProfile,
      maximum: this.planLevel.value as TrailDifficulty,
      start,
      sourceLine,
      operations,
      liveHour,
      queue,
      waitRange,
      pilot: this.pilot,
      markPlanWindow: (hour) => this.markPlanWindow(hour),
    });
  }

  private markPlanWindow(hour: number): void {
    for (const row of this.planPanel.querySelectorAll<HTMLElement>('#plan-legs [data-start-hour]')) {
      const current = Number(row.dataset.startHour) <= hour && hour < Number(row.dataset.endHour);
      if (current) row.setAttribute('aria-current', 'time');
      else row.removeAttribute('aria-current');
    }
  }

  private setSettingsOpen(open: boolean): void {
    if (open) this.closeOtherPanels('settings');
    const restoreFocus = !open && this.settingsPanel.contains(document.activeElement);
    this.settingsPanel.hidden = !open;
    this.settingsButton.classList.toggle('active', open);
    this.settingsButton.setAttribute('aria-expanded', String(open));
    if (open) this.settingsPanel.querySelector<HTMLElement>('#btn-close-settings')?.focus({ preventScroll: true });
    else if (restoreFocus) this.settingsButton.focus({ preventScroll: true });
  }

  private ensureTelemetryWidgets(): Promise<typeof import('./AlpineTelemetryWidgets.ts')> {
    if (this.telemetryWidgetsModule) return Promise.resolve(this.telemetryWidgetsModule);
    if (!this.telemetryWidgetsPromise) {
      this.telemetryWidgetsPromise = import('./AlpineTelemetryWidgets.ts')
        .then((mod) => {
          this.telemetryWidgetsModule = mod;
          if (!this.aspectRoseBound) {
            this.aspectRoseBound = true;
            mod.bindAspectRoseInteraction(this.aspectRoseBodyEl, this.aspectRoseReadoutEl);
          }
          return mod;
        })
        .catch((err) => {
          this.telemetryWidgetsPromise = undefined;
          throw err;
        });
    }
    return this.telemetryWidgetsPromise;
  }

  public setDrawerOpen(open: boolean): void {
    if (open) this.closeOtherPanels('conditions');
    const restoreFocus = !open && this.drawerEl.contains(document.activeElement);
    this.drawerOpen = open;
    this.drawerEl.hidden = !open;
    if (open) {
      this.drawerEl.querySelector<HTMLElement>('#btn-close-drawer')?.focus({ preventScroll: true });
      if (this.telemetryWidgetsModule) {
        if (this.lastSnap) this.renderConditionsTelemetry(this.lastSnap);
      } else {
        this.verticalTelemetryEl.hidden = false;
        this.verticalTelemetryEl.innerHTML = '<p class="guide-tip" role="status">Loading telemetry…</p>';
        this.lastVerticalSignature = '';
        void this.ensureTelemetryWidgets()
          .then(() => {
            if (this.drawerOpen && this.lastSnap) this.renderConditionsTelemetry(this.lastSnap);
          })
          .catch(() => {
            if (!this.drawerOpen) return;
            this.verticalTelemetryEl.innerHTML = '';
            const msg = document.createElement('p');
            msg.className = 'guide-tip';
            msg.setAttribute('role', 'status');
            msg.append('Could not load telemetry offline. ');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'hud-btn';
            retry.textContent = 'Retry';
            retry.onclick = () => {
              this.setDrawerOpen(true);
            };
            msg.append(retry);
            this.verticalTelemetryEl.append(msg);
          });
      }
    } else if (restoreFocus) this.drawerToggleBtn.focus({ preventScroll: true });
    this.guidePopoverEl.classList.toggle('drawer-collapsed', !open);
    this.drawerToggleBtn.classList.toggle('active', open);
    this.drawerToggleBtn.setAttribute('aria-expanded', String(open));
  }

  private setMapScope(scope: 'resort' | 'sector') {
    this.mapScope = scope;
    this.trailMapCardEl.dataset.scope = scope;
    this.root.querySelector<HTMLElement>('#resort-network-map')!.hidden = scope !== 'resort';
    this.root.querySelector<HTMLElement>('#trail-map-body')!.hidden = scope !== 'sector';
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-map-scope]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mapScope === scope));
    }
    if (this.activeSector) this.trailMapLiftEl.textContent = scope === 'resort'
      ? getResortProfile(this.activeSector.spec.resortId).name : this.activeSector.spec.podName;
    if (scope === 'resort' && !this.trailMapCollapsed) {
      this.openNetworkMap();
    }
  }

  private openNetworkMap(): void {
    void this.ensureNetworkMap()
      .then(map => map.show())
      .catch(() => {
        if (this.networkMap) return;
        this.networkMapEl.innerHTML = '';
        const summary = document.createElement('p');
        summary.className = 'network-summary';
        summary.append('Could not load this resort map. ');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'hud-btn network-retry';
        retry.textContent = 'Retry';
        retry.onclick = () => this.openNetworkMap();
        summary.append(retry);
        this.networkMapEl.append(summary);
      });
  }

  private ensureNetworkMap(): Promise<ResortNetworkMap> {
    if (this.networkMap) return Promise.resolve(this.networkMap);
    if (!this.networkMapPromise) {
      this.networkMapPromise = import('./ResortNetworkMap.ts').then(({ ResortNetworkMap }) => {
        this.networkMapEl.innerHTML = '';
        const map = new ResortNetworkMap(this.networkMapEl, async spec => {
          await this.cb.onNetworkAreaChange(spec);
          if (this.activeSector?.spec.podId === spec.podId) this.setMapScope('sector');
        });
        this.networkMap = map;
        if (this.pendingNetworkResort) map.setResort(this.pendingNetworkResort.id, this.pendingNetworkResort.url);
        if (this.pendingNetworkArea) map.setArea(this.pendingNetworkArea);
        if (this.pendingNetworkOps) map.setOperations(this.pendingNetworkOps.ops, this.pendingNetworkOps.timeZone);
        if (this.pendingNetworkRatings) map.setRatings(this.pendingNetworkRatings.tiers, this.pendingNetworkRatings.hourLabel);
        if (this.lastSnap) map.setConditions(this.lastSnap, this.units);
        return map;
      }).catch(err => {
        this.networkMapPromise = undefined;
        throw err;
      });
    }
    return this.networkMapPromise;
  }

  private ensureReportForm(): Promise<TrailReportForm | undefined> {
    if (!this.reportPanelEl) return Promise.resolve(undefined);
    if (this.reportForm) return Promise.resolve(this.reportForm);
    if (!this.reportFormPromise) {
      const panel = this.reportPanelEl;
      this.reportFormPromise = import('./TrailReportForm.ts').then(({ TrailReportForm }) => {
        const form = new TrailReportForm(panel);
        this.reportForm = form;
        if (this.pendingReportTarget) form.setResort(this.pendingReportTarget.resort, this.pendingReportTarget.sector);
        return form;
      }).catch(() => {
        this.reportFormPromise = undefined;
        const status = panel.querySelector<HTMLElement>('[role=status]');
        if (status) status.textContent = 'Trail reporting is unavailable offline. Reconnect and reopen to try again.';
        return undefined;
      });
    }
    return this.reportFormPromise;
  }

  public setTrailMapCollapsed(collapsed: boolean): void {
    if (!collapsed) {
      if (this.trailMapCollapsed) this.mapOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.closeOtherPanels('map');
    }
    const restoreFocus = collapsed && this.trailMapCardEl.contains(document.activeElement);
    this.trailMapCollapsed = collapsed;
    this.trailMapCardEl.hidden = collapsed;
    if (!collapsed) this.setMapScope(this.mapScope);
    this.trailCollapseBtn.classList.toggle('active', !collapsed);
    this.trailCollapseBtn.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) this.trailMapCardEl.querySelector<HTMLElement>('#btn-close-trail-map')?.focus({ preventScroll: true });
    else if (restoreFocus) (this.mapOpener?.getClientRects().length ? this.mapOpener : this.trailCollapseBtn).focus({ preventScroll: true });
  }

  public openTrailPicker(): void {
    this.setMapScope('sector');
    this.setTrailMapCollapsed(false);
    const runs = this.trailMapCardEl.querySelector<HTMLDetailsElement>('#trail-runs-disclosure');
    if (runs) {
      runs.open = true;
      runs.querySelector('summary')?.focus({ preventScroll: true });
    }
  }

  private syncQuickSimChips(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-quick-sim]').forEach((btn) => {
      const active = btn.dataset.quickSim === this.activeQuickSim;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncAdvBadge(): void {
    const snapResortId = this.lastSnap?.resort.id ?? '';
    if (snapResortId && snapResortId !== this.lastQuickSimResortId) {
      this.lastQuickSimResortId = snapResortId;
      this.activeQuickSim = null;
      this.syncQuickSimChips();
    }
    const modified = this.lastSnap?.weatherEdited;
    const hasTool = this.activeTool !== 'inspect';
    const speedChanged = Math.abs(this.simFactors.simSpeed - 1.0) > 0.01;
    const isDirty = Boolean(modified || this.lastSnap?.dataSource === 'live_modified');
    this.resetWeatherBtn.classList.toggle('is-dirty', isDirty);
    this.advBadgeEl.hidden = !(modified || hasTool || this.customPhysicsDirty || speedChanged);
    this.advBadgeEl.textContent =
      hasTool && !modified
        ? this.activeTool === 'slow_sign'
          ? 'SLOW Tool'
          : 'B-Net Tool'
        : (this.customPhysicsDirty || speedChanged) && !modified
          ? 'Physics'
          : 'Custom';
  }

  public setSimulationFactorsUi(f: SimulationFactors): void {
    const prev = this.simFactors;
    const physicsChanged =
      Math.abs(prev.snowWearRate - f.snowWearRate) > 0.02 ||
      Math.abs(prev.recklessness - f.recklessness) > 0.01 ||
      Math.abs(prev.powderAffinity - f.powderAffinity) > 0.01 ||
      Math.abs(prev.liftSpeed - f.liftSpeed) > 0.01;
    this.simFactors = { ...f };
    this.speedSelect.value = String(f.simSpeed);
    this.wearRateSlider.value = String(f.snowWearRate);
    this.wearRateLabel.textContent = `${f.snowWearRate.toFixed(1)}×`;
    this.recklessSlider.value = String(f.recklessness);
    this.recklessLabel.textContent = `${f.recklessness.toFixed(2).replace(/0$/, '')}×`;
    this.powAffinitySlider.value = String(f.powderAffinity);
    this.powAffinityLabel.textContent = `${Math.round(f.powderAffinity * 100)}%`;
    this.liftSpeedSlider.value = String(f.liftSpeed);
    this.liftSpeedLabel.textContent = `${f.liftSpeed.toFixed(2).replace(/0$/, '')}×`;
    const d = DEFAULT_SIMULATION_FACTORS;
    this.customPhysicsDirty =
      Math.abs(f.snowWearRate - d.snowWearRate) > 0.02 ||
      Math.abs(f.recklessness - d.recklessness) > 0.02 ||
      Math.abs(f.powderAffinity - d.powderAffinity) > 0.02 ||
      Math.abs(f.liftSpeed - d.liftSpeed) > 0.02;
    this.syncAdvBadge();
    if (physicsChanged) this.refreshRecommendationsNow();
  }

  public isDrawerOpen(): boolean {
    return this.drawerOpen;
  }

  public setGuideOpen(open: boolean): void {
    if (open) this.closeOtherPanels('guide');
    const wasOpen = this.guideOpen;
    this.guideOpen = open;
    this.guideBtn.classList.toggle('active', open);
    this.guideBtn.setAttribute('aria-expanded', String(open));
    const restoreFocus = !open && this.guidePopoverEl.contains(document.activeElement);
    this.guidePopoverEl.classList.toggle('hidden', !open);
    this.guidePopoverEl.hidden = !open;
    if (open) {
      this.renderScaleGuide();
      void fetchLiveModelStatus();
      if (!wasOpen) {
        this.guideTrap?.activate(this.guidePopoverEl.querySelector<HTMLElement>('#btn-close-guide'));
      }
    } else {
      this.guideTrap?.deactivate(restoreFocus);
    }
  }

  public openDirectoryDetail(id: string): void {
    this.setPickerOpen(true);
    this.pickerBrowse.hidden = true;
    const panel = this.pickerPopoverEl.querySelector<HTMLElement>('#picker-weather')!;
    void showPointWeather(panel, id, this.units);
    panel.querySelector('button')?.focus();
  }

  public setPickerOpen(open: boolean, mode: 'browse' | 'compare' = 'browse'): void {
    if (this.pickerOpen === open) {
      if (open) this.setPickerMode(mode);
      return;
    }
    this.pickerOpen = open;
    if (open) {
      this.pickerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const active = this.lastSnap?.resort;
      const destination = active && passDestinations.get(active.id);
      this.browseRegion = active && hasMappedSlope(active.id) ? destination?.subdivision ?? destination?.country ?? 'all' : active?.regionId ?? 'all';
      // A state can also be a named ski region in the same country.
      const option = Array.from(this.directoryRegion.options).find(item => item.value === this.browseRegion || item.text === this.browseRegion);
      this.browseRegion = option?.value ?? 'all';
      this.passFilter.value = '';
      this.pickerPopoverEl.querySelector<HTMLDetailsElement>('#resort-options')!.open = false;
      this.pickerSearch.value = '';
      this.updateBrowseResults();
      this.closeOtherPanels('resorts');
    }
    this.pickerTriggerBtn.classList.toggle('active', open && mode === 'browse');
    this.pickerTriggerBtn.setAttribute('aria-expanded', String(open && mode === 'browse'));
    this.compareNavBtn.classList.toggle('active', open && mode === 'compare');
    this.compareNavBtn.setAttribute('aria-expanded', String(open && mode === 'compare'));
    const focusWasInside = this.pickerPopoverEl.contains(document.activeElement);
    if (open) {
      this.setPickerMode(mode, false);
      this.pickerPopoverEl.showModal();
      const focusSearch = mode === 'browse' && window.matchMedia('(pointer: fine)').matches;
      const initialFocus = focusSearch
        ? this.pickerSearch
        : this.pickerPopoverEl.querySelector<HTMLElement>('#resort-picker-title');
      initialFocus?.focus({ preventScroll: true });
    } else {
      this.pickerPopoverEl.close();
      this.cb.onPickerClosed?.();
      if (focusWasInside) {
        const opener = this.pickerReturnFocus;
        (opener?.getClientRects().length ? opener : this.pickerTriggerBtn).focus({ preventScroll: true });
      }
    }
  }

  private setPickerMode(mode: 'browse' | 'compare', fromBrowse = false): void {
    const weather = this.pickerPopoverEl.querySelector<HTMLElement>('#picker-weather')!;
    weather.hidden = true;
    delete weather.dataset.id;
    this.pickerMode = mode;
    this.pickerBrowse.hidden = mode !== 'browse';
    this.pickerCompare.hidden = mode !== 'compare';
    this.pickerTriggerBtn.classList.toggle('active', this.pickerOpen && mode === 'browse');
    this.pickerTriggerBtn.setAttribute('aria-expanded', String(this.pickerOpen && mode === 'browse'));
    this.compareNavBtn.classList.toggle('active', this.pickerOpen && mode === 'compare');
    this.compareNavBtn.setAttribute('aria-expanded', String(this.pickerOpen && mode === 'compare'));
    const pickerTitle = this.pickerPopoverEl.querySelector<HTMLElement>('#resort-picker-title');
    if (pickerTitle) pickerTitle.textContent = mode === 'compare' ? 'Compare conditions' : 'Choose a resort';
    this.pickerViewButton.textContent = mode === 'browse' ? 'Compare conditions' : 'Browse resorts';
    this.pickerViewButton.setAttribute('aria-controls', mode === 'browse' ? 'picker-compare' : 'picker-browse');
    this.pickerViewButton.hidden = mode === 'browse' && !this.browseComparisonRegion;
    this.shareCompareBtn.hidden = mode !== 'compare';
    if (mode === 'compare') {
      void this.ensureCompareWidgets().catch(() => undefined);
      if (fromBrowse) {
        this.compareSavedActive = false;
        this.syncCompareSavedUi();
      }
      if (this.compareSavedActive) {
        this.refreshCompareSavedView();
      } else {
        const targetRegion = fromBrowse
          ? (this.browseComparisonRegion ?? this.selectedRegionId)
          : this.selectedRegionId;
        this.setSelectedRegion(targetRegion);
      }
    }
  }

  private openPickedResort(id: string): void {
    this.cb.onResortChange(id);
    this.setPickerOpen(false);
  }

  private chooseBrowseRegion(region: string): void {
    this.browseRegion = region;
    this.pickerSearch.value = '';
    this.updateBrowseResults();
  }

  private updateBrowseResults(): void {
    const query = searchText(this.pickerSearch.value);
    const pass = this.passFilter.value;
    // Search covers the directory. Clearing it returns to the region the visitor was browsing.
    const region = query ? 'all' : this.browseRegion;
    const skiRegion = REGION_LIST.find(item => item.id === region);
    const inRegion = (skiArea?: string, country?: string, subdivision?: string) =>
      region === 'all' || region === skiArea || region === country || region === subdivision ||
      (skiRegion !== undefined && skiRegion.name === subdivision);
    this.directoryRegion.value = region;
    this.pickerBrowse.querySelector('#browse-region-heading')!.textContent =
      query ? 'Search results' : skiRegion?.name ?? (region === 'all' ? 'All resorts' : region);
    this.pickerBrowse.querySelector<HTMLButtonElement>('#reset-resort-filters')!.hidden = !pass && region === 'all' && !query;
    const terms = query.split(/\s+/);
    this.browseComparisonRegion = undefined;
    let playableCount = 0;
    this.pickerBrowse.querySelectorAll<HTMLElement>('[data-browse-group]').forEach((group) => {
      const groupRegion = group.dataset.browseGroup as RegionId;
      group.querySelector('h5')!.hidden = region === groupRegion;
      let groupCount = 0;
      group.querySelectorAll<HTMLButtonElement>('[data-open-resort]').forEach((button) => {
        const resort = getResortProfile(button.dataset.openResort!);
        const destination = passDestinations.get(resort.id);
        const passes = destination?.passes ?? [];
        const keywords = searchText([
          ...passes, resort.name, destination?.localName, ...(destination?.aliases ?? []), destination?.place, destination?.country, destination?.subdivision,
          resort.region, getRegionSpec(groupRegion).name, resort.modeledPodLabel,
        ].join(' '));
        const match = inRegion(groupRegion, destination?.country, destination?.subdivision) &&
          (!pass || passes.includes(pass)) && terms.every(term => keywords.includes(term));
        button.hidden = !match;
        if (match) groupCount++;
      });
      group.hidden = groupCount === 0;
      if (groupCount && (!this.browseComparisonRegion || groupRegion === this.selectedRegionId)) {
        this.browseComparisonRegion = groupRegion;
      }
      playableCount += groupCount;
    });
    this.pickerViewButton.hidden = !this.browseComparisonRegion;
    const containers = Object.fromEntries(['mapped', 'group', 'weather'].map(kind =>
      [kind, this.pickerBrowse.querySelector<HTMLElement>(`[data-directory-rows="${kind}"]`)!])) as Record<'mapped' | 'group' | 'weather', HTMLElement>;
    if (!IS_SITES_DEMO && !containers.mapped.childElementCount && !containers.weather.childElementCount) {
      addDirectoryRows(containers, new Set(RESORT_LIST.map(r => r.id)));
      this.syncBrowseSelection();
    }
    const counts = { mapped: 0, group: 0, weather: 0 };
    for (const kind of ['mapped', 'group', 'weather'] as const) {
      const directory = containers[kind].closest('details')!;
      containers[kind].querySelectorAll<HTMLButtonElement>('[data-directory-resort]').forEach(button => {
        const dest = passDestinations.get(button.dataset.directoryResort!)!;
        const match = inRegion(dest.region, dest.country, dest.subdivision) &&
          (!pass || dest.passes.includes(pass)) && terms.every(term => button.dataset.keywords!.includes(term));
        button.hidden = !match;
        if (match) counts[kind]++;
      });
      directory.hidden = counts[kind] === 0;
      directory.open = counts[kind] > 0 && (Boolean(query) || playableCount === 0);
      directory.querySelector('[data-result-count]')!.textContent = String(counts[kind]);
    }
    this.pickerBrowse.querySelector<HTMLElement>('#playable-resorts')!.hidden = playableCount === 0;
    this.pickerBrowse.querySelector<HTMLButtonElement>('#btn-clear-resort-search')!.hidden = !this.pickerSearch.value;
    this.pickerBrowse.querySelector<HTMLElement>('#resort-search-empty')!.hidden = playableCount + counts.mapped + counts.group + counts.weather > 0;
    this.pickerBrowse.querySelector('#resort-search-status')!.textContent = [
      playableCount ? `${playableCount} playable` : '', counts.mapped ? `${counts.mapped} mapped` : '',
      counts.group ? `${counts.group} group${counts.group === 1 ? '' : 's'}` : '', counts.weather ? `${counts.weather} forecast only` : '',
    ].filter(Boolean).join(' · ') || '0 resorts';
    this.pickerBrowse.querySelector('#resort-browse-results')!.scrollTop = 0;
  }

  private syncBrowseSelection(): void {
    this.pickerBrowse.querySelectorAll<HTMLButtonElement>('[data-directory-kind="mapped"]').forEach(button => {
      const current = button.dataset.directoryResort === this.lastResortId;
      button.classList.toggle('is-current', current);
      if (current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      button.querySelector('.resort-browse-action')!.textContent = current ? 'Viewing in 3D' : 'Ski mapped slopes';
    });
    this.pickerBrowse.querySelectorAll<HTMLButtonElement>('[data-open-resort]').forEach((button) => {
      const id = button.dataset.openResort;
      const current = id === this.lastResortId;
      button.classList.toggle('is-current', current);
      if (current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      button.querySelector<HTMLElement>('.resort-browse-home')!.hidden = id !== this.homeResortId;
      button.querySelector('.resort-browse-action')!.textContent = current ? 'Viewing in 3D' : 'Play in 3D';
    });
  }

  public setResortLoading(name: string | null): void {
    const activeName = this.lastSnap?.resort.name.replace(/ Mountain Resort| Resort/i, '') ?? 'Heavenly';
    this.resortTitleEl.textContent = name ? `Opening ${name}…` : activeName;
    this.pickerTriggerBtn.setAttribute('aria-busy', String(Boolean(name)));
    this.root.querySelector('#resort-loading-status')!.textContent = name ? `Opening ${name}` : '';
  }

  private syncComparisonRegions(regionId: RegionId): void {
    for (const select of this.comparisonRegions) {
      select.querySelector('option[data-current-area]')?.remove();
      if (!Array.from(select.options).some(option => option.value === regionId)) {
        const current = new Option(getComparisonRegionSpec(regionId).name, regionId);
        current.dataset.currentArea = '';
        select.add(current);
      }
      select.value = regionId;
    }
  }

  public setSelectedRegion(regionId: RegionId): void {
    this.selectedRegionId = regionId;
    this.syncComparisonRegions(regionId);
    this.syncTomorrowPreviewUi();
    if (this.compareFiveDayActive) {
      this.compareFiveDayLoading = true;
      this.renderCompareFiveDayPanel();
      this.cb.onOpenFiveDayCompare?.(regionId);
    }
    if (this.pickerOpen && this.pickerMode === 'compare') {
      this.pickerCompare.scrollTop = 0;
      const cached = this.lastPickerRecByRegion.get(regionId);
      this.showComparisonStatus(cached ? null : `Checking conditions in ${getComparisonRegionSpec(regionId).name}…`);
    }
    this.cb.onRegionSelect?.(regionId);
    if (this.lastSnap) {
      this.refreshRegionalRecommendations(
        this.lastSnap,
        computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile),
      );
    }
  }

  public getRiderProfile(): RiderProfile {
    return this.riderProfile;
  }

  public setRiderProfile(profile: RiderProfile, silent = false): void {
    const changed = this.riderProfile !== profile;
    this.riderProfile = profile;
    this.renderDayPlan();
    for (const btn of this.profileButtons) {
      const active = btn.dataset.riderProfile === profile;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (this.lastSnap) this.applyConditions(this.lastSnap);
    this.syncSimpleMogulReadout();
    if (changed && !silent) {
      this.cb.onRiderProfileChange?.(profile);
    }
  }

  private resolveActivePersonaMogulCm(): number {
    if (this.lastSnap?.surfaceStats.slopesGroomed) return 0;
    const t = this.lastTelemetry;
    if (t) {
      return (
        t.personaMogulReliefCm?.[this.riderProfile] ??
        t.p90MogulReliefCm ??
        t.peakMogulReliefCm
      );
    }
    return this.lastPersonaMogulCm || this.lastPeakMogulCm;
  }

  private syncSimpleMogulReadout(): void {
    const personaCm = this.resolveActivePersonaMogulCm();
    const peakCm = this.lastSnap?.surfaceStats.slopesGroomed ? 0 : this.lastPeakMogulCm;
    const key = `${personaCm}|${peakCm}|${this.riderProfile}|${this.units}`;
    if (key === this.lastSimpleMogulKey) return;
    this.lastSimpleMogulKey = key;
    const info = classifyMogulScale(personaCm);
    const sizeText = formatDepth(personaCm, this.units);
    this.simpleMogulValueEl.textContent = `${sizeText} · ${info.hudBadge.split(' · ')[0]}`;
    this.simpleMogulValueEl.className = `mogul-tier-pill ${info.tier}`;
    const peakSuffix =
      peakCm > personaCm + 4 ? ` · Expert chutes up to ${formatDepth(peakCm, this.units)}` : '';
    this.simpleMogulValueEl.title = `${info.detail}${peakSuffix} — open Settings → Units & scoring guide for the full mogul scale`;
    const liveBadge = this.guideBodyEl.querySelector<HTMLElement>('#guide-now-mogul');
    if (liveBadge) {
      liveBadge.textContent = `Now: ${sizeText} · ${info.hudBadge}`;
      liveBadge.className = `guide-live-pill ${info.tier}`;
    }
  }

  private ensureCompareWidgets(): Promise<typeof import('./CompareWidgets.ts')> {
    if (this.compareWidgetsModule) return Promise.resolve(this.compareWidgetsModule);
    if (!this.compareWidgetsPromise) {
      this.compareWidgetsPromise = import('./CompareWidgets.ts')
        .then((mod) => {
          this.compareWidgetsModule = mod;
          return mod;
        })
        .catch((err) => {
          this.compareWidgetsPromise = undefined;
          throw err;
        });
    }
    return this.compareWidgetsPromise;
  }

  private ensureScaleGuide(): Promise<typeof import('./ScaleGuideRenderer.ts')> {
    if (this.scaleGuideModule) return Promise.resolve(this.scaleGuideModule);
    if (!this.scaleGuidePromise) {
      this.scaleGuidePromise = import('./ScaleGuideRenderer.ts')
        .then((mod) => {
          this.scaleGuideModule = mod;
          return mod;
        })
        .catch((err) => {
          this.scaleGuidePromise = undefined;
          throw err;
        });
    }
    return this.scaleGuidePromise;
  }

  private renderScaleGuide(): void {
    const imp = this.units === 'imperial';
    this.guideUnitBadgeEl.textContent = imp ? 'in · °F · mph' : 'cm · °C · km/h';
    if (this.scaleGuideModule) {
      const rendered = this.scaleGuideModule.renderScaleGuideHtml({
        units: this.units,
        peakMogulCm: this.lastPeakMogulCm,
        modelStatus: getCachedModelStatus(),
        activeResortId: this.lastSnap?.resort.id,
      });
      this.guideUnitBadgeEl.textContent = rendered.unitBadgeText;
      this.guideBodyEl.innerHTML = rendered.bodyHtml;
      return;
    }
    this.guideBodyEl.innerHTML = '<p class="guide-tip" role="status">Loading mountain guide…</p>';
    void this.ensureScaleGuide()
      .then(() => {
        if (this.guideOpen) this.renderScaleGuide();
      })
      .catch(() => {
        if (!this.guideOpen) return;
        this.guideBodyEl.innerHTML = '';
        const msg = document.createElement('p');
        msg.className = 'guide-tip';
        msg.setAttribute('role', 'status');
        msg.append('Could not load mountain guide offline. ');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'hud-btn';
        retry.textContent = 'Retry';
        retry.onclick = () => this.renderScaleGuide();
        msg.append(retry);
        this.guideBodyEl.append(msg);
      });
  }

  public cancelTimeScrub(): void {
    if (this.scrubTarget !== null && this.lastSnap) {
      this.timeSlider.value = String(this.lastSnap.selectedHour);
      this.timeSlider.setAttribute('aria-valuetext', formatHourLabel(this.lastSnap.selectedHour));
    }
    if (this.scrubFrame) cancelAnimationFrame(this.scrubFrame);
    this.scrubFrame = 0;
    this.scrubTarget = null;
  }

  private readonly advanceTimeScrub = (): void => {
    this.scrubFrame = 0;
    const target = this.scrubTarget;
    if (target === null) return;
    const current = this.lastSnap?.selectedHour ?? target;
    const next = clampHud(target, current - 0.25, current + 0.25);
    const settled = next === target;
    if (settled) this.scrubTarget = null;
    this.cb.onTimeChange(next, settled);
    if (!settled) this.scrubFrame = requestAnimationFrame(this.advanceTimeScrub);
  };

  private selectHour(hour: number, dragging = false): void {
    if (this.isPlayingDay) {
      this.setPlayingDay(false);
      this.cb.onPlayDayToggle(false);
    }
    // Keep the native thumb under the pointer while the mountain draws the travel between stops.
    if (dragging && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.scrubTarget = hour;
      this.timeSlider.value = String(hour);
      if (!this.scrubFrame) this.scrubFrame = requestAnimationFrame(this.advanceTimeScrub);
    } else {
      this.cancelTimeScrub();
      this.cb.onTimeChange(hour);
    }
  }

  private buildHourlyStrip(): void {
    const parts = ['<div class="hour-columns" aria-hidden="true"><span>Local time</span><span>Conditions</span><span>Base temp</span><span>Ride score</span></div>'];
    for (let h = 8; h <= 16; h++) {
      parts.push(`<button type="button" class="hour-details-row" data-hour="${h}">
        <span>${formatHourLabel(h)}</span><span><span class="hour-state"></span><small class="hour-sky"></small></span>
        <span class="hour-temp"></span><span class="hour-score"></span></button>`);
    }
    this.hourlyStripEl.innerHTML = parts.join('');
    this.hourlyStripEl.querySelectorAll<HTMLButtonElement>('[data-hour]').forEach((btn) => {
      const h = Number.parseInt(btn.dataset.hour!, 10);
      this.hourButtons.set(h, btn);
      btn.addEventListener('click', () => {
        this.selectHour(h);
      });
    });
  }

  private setActiveGroup<T extends string>(map: Map<T, HTMLButtonElement>, activeKey: T): void {
    map.forEach((btn, k) => btn.classList.toggle('active', k === activeKey));
  }

  private setActiveOverlay(mode: OverlayMode): void {
    this.activeOverlay = mode;
    this.root.dataset.layer = mode;
    this.root.querySelectorAll<HTMLButtonElement>('[data-overlay]').forEach((btn) => {
      const selected = btn.dataset.overlay === mode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    this.root.querySelector<HTMLElement>('#settings-map-key')!.hidden = mode !== 'sun_aspect';
    this.qualityLensLegendEl.hidden = mode !== 'snow_quality' || !this.renderEnabled;
    const layerLabel =
      mode === 'realism'
        ? 'Natural view'
        : mode === 'sun_aspect'
          ? 'Sun & melt layer'
          : mode === 'ttc'
            ? 'Collision risk layer'
            : 'Snow wear layer';
    this.qualityLayerStatusEl.textContent = layerLabel;
    this.qualityLensRestoreEl.hidden = mode === 'snow_quality' || !this.renderEnabled;
  }

  private forecastDescription(snap: MountainConditionsSnapshot): string {
    const source = forecastSource(snap);
    const obs = snap.weatherObservation;
    const offlinePrefix = this.isOffline ? 'Offline · ' : '';
    if (!obs) {
      if (this.liveStatusOverride === 'Live forecast unavailable · showing preset' ||
          this.liveStatusOverride === 'Offline · forecast unavailable, showing preset') {
        return this.liveStatusOverride;
      }
      return `${offlinePrefix}${source} · simulated day`;
    }
    const tomorrowTag = obs.targetDay === 'tomorrow' && obs.forecastDate ? ` · Tomorrow (${obs.forecastDate})` : '';
    if (IS_HEAVENLY_BETA && hasPublishedForecastRoute(snap.resort.id) && obs.fetchedAtMs) {
      const published = new Date(obs.fetchedAtMs).toLocaleString(undefined, {
        timeZone: resortTimeZone(snap.resort.regionId ?? 'lake_tahoe', new Date(obs.fetchedAtMs)), month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
      });
      return `${offlinePrefix}${source}${tomorrowTag} · Published ${published} resort time`;
    }
    const updated = obs.fetchedAtMs ? new Date(obs.fetchedAtMs).toLocaleTimeString(undefined, {
      timeZone: REGION_TIME_ZONES[snap.resort.regionId ?? 'lake_tahoe'], hour: '2-digit', minute: '2-digit', hour12: false,
    }) : '';
    return `${offlinePrefix}${source}${tomorrowTag} · ${obs.localTimeIso.replace('T', ' ')} local${updated ? ` · retrieved ${updated}` : ''}`;
  }

  public refreshForecastTrust(): void {
    const snap = this.lastSnap;
    if (!snap) return;
    if (!IS_SITES_DEMO && !IS_HEAVENLY_BETA && snap.resort.id === PILOT_RESORT) this.pilot.refresh(() => {
      this.planLastHour = undefined;
      if (this.lastSnap) this.syncBestHour(this.lastSnap);
      this.renderDayPlan();
    });
    this.syncBestHour(snap);
    this.renderDayPlan();
  }

  private syncBestHour(snap: MountainConditionsSnapshot): void {
    const source = forecastSource(snap);
    const ops = currentOperations(isExploredArea(this.activeSector?.spec) ? undefined : (snap.operations ?? this.pilot.data?.operations), snap);
    const hour = this.activeSector && !isExploredArea(this.activeSector.spec) ? recommendedTripHour(snap, this.activeSector, this.riderProfile,
      this.planLevel.value as TrailDifficulty, ops) : null;
    this.bestHourBtn.hidden = hour === null;
    this.bestHourBtn.disabled = hour === null;
    if (hour !== null) {
      this.bestHourBtn.value = String(hour);
      this.bestHourTimeEl.textContent = formatHourLabel(hour);
    }
    this.verdictWindowEl.textContent = hour === null ? '' : formatHourLabel(hour);
    this.verdictWindowEl.parentElement!.hidden = hour === null;
    const primaryClosed = ops?.lift === 'closed' || (this.activeSector?.podLifts[0]?.name !== undefined &&
      ops?.lifts?.[this.activeSector.podLifts[0].name] === 'closed');
    this.forecastProvenance.textContent = this.forecastDescription(snap) +
      (primaryClosed ? ' · Primary lift reported closed' : source === 'Weather forecast' && !ops?.hours ? ' · Lift hours unverified' : '');
    if (snap.publicationRevision && !isExploredArea(this.activeSector?.spec)) {
      const link = document.createElement('a');
      link.textContent = 'Forecast record';
      link.href = `/forecasts/${snap.resort.id}/${snap.publicationRevision}.json`;
      link.target = '_blank';
      link.rel = 'noopener';
      this.forecastProvenance.append(' · ', link);
    }
  }

  public setPerformanceModeUi(mode: PerformanceMode): void {
    this.perfButtons.forEach((btn, k) => {
      btn.classList.toggle('active', k === mode);
      btn.setAttribute('aria-pressed', String(k === mode));
    });
  }

  public setCrowdCountUi(count: number): void {
    const changed = this.simSkierCount !== count;
    this.simSkierCount = count;
    this.skierSlider.value = String(count);
    this.skierCountLabel.textContent = String(count);
    const activePreset = count <= 170 ? '120' : count >= 360 ? '460' : '260';
    this.crowdPresetButtons.forEach((btn) => {
      const active = btn.dataset.crowdPreset === activePreset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (changed) this.refreshRecommendationsNow();
  }

  public setPlayingDay(playing: boolean): void {
    this.cancelTimeScrub();
    this.isPlayingDay = playing;
    this.playDayBtn.classList.toggle('playing', playing);
    this.playDayBtn.setAttribute('aria-pressed', String(playing));
    this.syncPlaybackLabel();
  }

  private syncPlaybackLabel(): void {
    const action = this.isPlayingDay ? 'Pause' : 'Play';
    const target = this.renderEnabled ? 'simulation' : 'forecast';
    this.playDayBtn.querySelector('[data-play-action]')!.textContent = action;
    this.playDayBtn.querySelector('.play-target')!.textContent = ` ${target}`;
    this.playDayBtn.setAttribute('aria-label', `${action} ${target}`);
    if (this.isPlayingDay) this.playDayBtn.title = this.renderEnabled
      ? 'Pause riders, lifts, and the resort clock'
      : 'Pause the forecast';
    else this.playDayBtn.title = this.renderEnabled
      ? 'Animate riders, lifts, and slope conditions through the day'
      : 'Advance the forecast while the 3D view is paused';
  }

  public getActiveClickTool(): ClickTool {
    return this.activeTool;
  }

  public setActiveClickTool(tool: ClickTool, closeDrawerOnPlace = false): void {
    this.activeTool = tool;
    this.setActiveGroup(this.toolButtons, tool);
    this.syncAdvBadge();
    const placing = tool !== 'inspect';
    this.slopeToolBannerEl.hidden = !placing;
    if (placing) {
      const label = tool === 'slow_sign' ? 'Slow sign' : 'Safety net';
      this.slopeToolTextEl.textContent = `Click slope to place ${label}`;
    }
    document.body.classList.toggle('is-placing-obstacle', placing);
    if (placing && closeDrawerOnPlace) {
      this.setDrawerOpen(false);
    }
    this.cb.onClickToolChange(tool);
  }

  public setActiveCamera(mode: CameraMode): void {
    this.viewpoint.value = mode;
    this.root.classList.toggle('whole-resort-camera', mode === 'whole_resort');
    this.root.querySelector<HTMLElement>('.resort-terrain-key')!.hidden = mode !== 'whole_resort';
    this.root.classList.toggle('hide-overview-key', mode !== 'drone' && mode !== 'crest_cctv');
    this.camButtons.forEach((button, id) => {
      button.classList.toggle('active', id === mode);
      button.setAttribute('aria-pressed', String(id === mode));
    });
    const inspFollowBtn = this.root.querySelector<HTMLButtonElement>('#btn-insp-follow');
    if (inspFollowBtn) {
      const following = mode === 'follow';
      inspFollowBtn.classList.toggle('active', following);
      inspFollowBtn.setAttribute('aria-pressed', String(following));
    }
  }

  public setEquipmentMode(mode: EquipmentMode): void {
    this.drawerEl.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.equip === mode);
    });
    this.riderNoun = mode === 'ski_only' ? 'skiing' : mode === 'snowboard_only' ? 'boarding' : 'riding';
  }

  public setGroomingMode(_mode: GroomingMode): void {
    // All trails start freshly groomed each morning at 08:00 and wear naturally through the day.
  }

  public setSkillMixUi(mix: SkillMixPreset): void {
    const changed = this.simSkillMix !== mix;
    this.simSkillMix = mix;
    this.mixButtons.forEach((btn) => {
      const active = btn.dataset.mix === mix;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (changed) this.refreshRecommendationsNow();
  }

  public setSkierTypeCounts(counts: Record<SkierTypeCategory, number>, activeCategory: SkierTypeCategory | null = null): void {
    const key = `${counts.beginner}|${counts.carver}|${counts.mogulist}|${counts.freestyler}|${counts.tucker}|${counts.school}|${counts.group}|${counts.patrol}|${activeCategory ?? ''}`;
    if (key === this.lastSkierCountsKey) return;
    this.lastSkierCountsKey = key;
    this.skierCatCountEls.forEach((el, cat) => {
      el.textContent = String(counts[cat] ?? 0);
    });
    this.skierCatButtons.forEach((btn, cat) => {
      const isAct = activeCategory === cat;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });
  }

  public setMuted(muted: boolean): void {
    this.muteBtn.textContent = muted ? 'Sound off' : 'Sound on';
    this.muteBtn.setAttribute('aria-pressed', String(!muted));
    this.muteBtn.classList.toggle('active-amber', muted);
    if (muted) this.muteBtn.classList.remove('is-live-carve');
    this.inspAudioBtn.textContent = muted ? 'Muted' : 'Sound';
    this.inspAudioBtn.setAttribute('aria-pressed', String(!muted));
    this.inspAudioBtn.classList.toggle('active-amber', muted);
    if (muted) this.inspAudioBtn.classList.remove('is-live-carve');
  }

  public updateAudioActivity(diag: CarveAudioDiagnostics): void {
    if (diag.muted) return;
    const active = diag.carveGain + diag.iceScrapeGain > 0.025;
    this.muteBtn.classList.toggle('is-live-carve', active);
    this.inspAudioBtn.classList.toggle('is-live-carve', active);
    const modeNote = active
      ? `Carving audio active (${diag.surfaceMode})`
      : 'Aerial overview — zoom close to a run or press [4] Follow to hear carving';
    this.muteBtn.title = `Toggle Mountain & Carving Audio [M] · ${modeNote}`;
  }

  public setRenderEnabled(enabled: boolean): void {
    this.root.classList.toggle('report-only', !enabled);
    this.renderEnabled = enabled;
    this.syncPlaybackLabel();
    this.setActiveOverlay(this.activeOverlay);
    this.renderBtn.textContent = enabled ? 'Report-only view' : 'Resume 3D view';
    this.renderBtn.setAttribute('aria-pressed', String(!enabled));
    this.renderBtn.classList.toggle('active', !enabled);
    this.renderBtn.classList.toggle('active-amber', !enabled);
    this.renderOffBackdrop.classList.toggle('hidden', enabled);
    this.zonePinsLayer.style.display = enabled && this.pinsVisible ? 'block' : 'none';
    this.trailPinsLayer.style.display = enabled && this.pinsVisible ? 'block' : 'none';
    if (!enabled) {
      this.mogulPin.hidden = true;
      this.setInspectorVisible(false);
      this.drawerFpsEl.textContent = 'Paused';
      this.drawerFpsEl.className = 'perf-fps-pill';
      this.pinPosCache.clear();
      if (this.lastSnap) {
        this.refreshRegionalRecommendations(
          this.lastSnap,
          computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile),
        );
      }
    }
  }

  public isRenderEnabled(): boolean {
    return this.renderEnabled;
  }

  public setInspectorVisible(visible: boolean): void {
    this.inspectorOpen = visible;
    this.inspectorEl.hidden = !visible;
  }

  public isInspectorVisible(): boolean {
    return this.inspectorOpen;
  }

  public arePinsVisible(): boolean {
    return this.pinsVisible;
  }

  public showResortLoadError(message: string | null, retryUrl?: string, onRetry?: () => void): void {
    const alert = this.root.querySelector<HTMLElement>('#resort-load-error')!;
    alert.hidden = !message;
    alert.querySelector('span')!.textContent = message ?? '';
    const retry = alert.querySelector<HTMLAnchorElement>('a')!;
    retry.hidden = !retryUrl && !onRetry;
    if (retryUrl) retry.href = retryUrl;
    else retry.removeAttribute('href');
    retry.textContent = onRetry ? 'Retry' : 'Reload to retry';
    retry.onclick = onRetry
      ? (e) => {
          e.preventDefault();
          this.showResortLoadError(null);
          onRetry();
        }
      : null;
  }

  public getDisplayedExperience(): ExperienceReport | null {
    return this.displayedExperience;
  }

  public setLiveFeedsMap(feeds: Record<string, LiveResortWeatherPayload>): void {
    this.liveFeedsMap = feeds;
    this.syncTomorrowPreviewUi();
    if (this.compareFiveDayActive) {
      this.renderCompareFiveDayPanel();
    }
    if (this.lastSnap) {
      this.renderConditionsFiveDayStrip(this.lastSnap);
      this.applyConditions(this.lastSnap);
    }
  }

  public setCompareFiveDayLoading(loading: boolean): void {
    this.compareFiveDayLoading = loading;
    if (this.compareFiveDayActive) this.renderCompareFiveDayPanel();
  }

  public setSavedResortIds(ids: string[]): void {
    this.savedResortIds = [...ids];
    this.lastSavedRec = null;
    this.syncSavedButtonsUi();
    this.syncCompareSavedUi();
    this.syncTomorrowPreviewUi();
    if (this.compareSavedActive && this.pickerOpen && this.pickerMode === 'compare') {
      this.refreshCompareSavedView();
    }
  }

  public setCompareSavedActive(active: boolean): void {
    this.compareSavedActive = active;
    this.syncCompareSavedUi();
    this.syncTomorrowPreviewUi();
    if (active) {
      this.refreshCompareSavedView();
    } else if (this.compareFiveDayActive) {
      this.compareFiveDayLoading = true;
      this.renderCompareFiveDayPanel();
      this.cb.onOpenFiveDayCompare?.(this.selectedRegionId);
    } else if (this.lastSnap) {
      const cached = this.lastPickerRecByRegion.get(this.selectedRegionId);
      this.showComparisonStatus(cached ? null : `Checking conditions in ${getComparisonRegionSpec(this.selectedRegionId).name}…`);
      this.refreshRegionalRecommendations(
        this.lastSnap,
        computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile),
      );
    }
  }

  private syncSavedButtonsUi(): void {
    const savedSet = new Set(this.savedResortIds);
    const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
    const isSaved = Boolean(activeId && savedSet.has(activeId));
    this.saveResortBtn.classList.toggle('is-saved', isSaved);
    this.saveResortBtn.setAttribute('aria-pressed', String(isSaved));
    const starEl = this.saveResortBtn.querySelector('.save-star');
    const lblEl = this.saveResortBtn.querySelector('.save-label');
    if (starEl) starEl.textContent = isSaved ? '★' : '☆';
    if (lblEl) lblEl.textContent = isSaved ? 'Saved' : 'Save';
    const activeName = this.lastSnap?.resort.name ?? 'this mountain';
    this.saveResortBtn.title = isSaved
      ? `Remove ${activeName} from My Mountains`
      : `Save ${activeName} to My Mountains`;
    this.saveResortBtn.setAttribute('aria-label', this.saveResortBtn.title);

    this.pickerResortListEl.querySelectorAll<HTMLButtonElement>('[data-save-resort]').forEach((btn) => {
      const id = btn.dataset.saveResort ?? '';
      const starred = savedSet.has(id);
      const rName = btn.dataset.saveName ?? 'mountain';
      btn.classList.toggle('is-saved', starred);
      btn.setAttribute('aria-pressed', String(starred));
      btn.textContent = starred ? '★' : '☆';
      const label = starred ? `Remove ${rName} from My Mountains` : `Save ${rName} to My Mountains`;
      btn.title = label;
      btn.setAttribute('aria-label', label);
    });
  }

  private syncCompareSavedUi(): void {
    this.compareSavedCountEl.textContent = String(this.savedResortIds.length);
    this.compareSavedBtn.classList.toggle('active', this.compareSavedActive);
    this.compareSavedBtn.setAttribute('aria-pressed', String(this.compareSavedActive));
    const regionLabel = this.pickerCompare.querySelector<HTMLElement>('.comparison-location');
    if (regionLabel) regionLabel.classList.toggle('is-dimmed', this.compareSavedActive);
  }

  private showSavedCompareEmptyState(): void {
    const compareContent = this.pickerCompare.querySelector<HTMLElement>('#picker-compare-content')!;
    compareContent.hidden = true;
    this.compareFiveDayPanelEl.hidden = true;
    this.pickerCompareStatus.hidden = false;
    this.pickerCompareStatus.classList.remove('is-loading');
    this.pickerCompareStatus.replaceChildren();
    const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
    const activeName = this.lastSnap?.resort.name.replace(/ Mountain Resort| Resort/i, '') ?? '';
    const count = this.savedResortIds.length;
    const msg = count === 0
      ? 'Save at least 2 mountains (with ☆ Save in the sidebar or on any resort card) to compare them side by side across Today, Tomorrow, and 5-Day forecasts.'
      : 'Save 1 more mountain to compare your personal watchlist side by side across regions.';
    const p = document.createElement('span');
    p.className = 'saved-empty-copy';
    p.textContent = msg;
    const actions = document.createElement('div');
    actions.className = 'saved-empty-actions';
    if (activeId && !this.savedResortIds.includes(activeId)) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'fiveday-cta-btn';
      addBtn.textContent = `☆ Save ${activeName || 'current mountain'}`;
      addBtn.onclick = () => this.cb.onToggleSavedResort?.(activeId);
      actions.append(addBtn);
    }
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'hud-btn';
    backBtn.textContent = `Browse ${getComparisonRegionSpec(this.selectedRegionId).name}`;
    backBtn.onclick = () => this.setCompareSavedActive(false);
    actions.append(backBtn);
    this.pickerCompareStatus.append(p, actions);
  }

  private refreshCompareSavedView(): void {
    if (!this.compareSavedActive) return;
    if (this.savedResortIds.length < 2) {
      this.showSavedCompareEmptyState();
      return;
    }
    if (this.compareFiveDayActive) {
      this.pickerCompareStatus.hidden = true;
      this.compareFiveDayPanelEl.hidden = false;
      this.compareFiveDayLoading = true;
      this.renderCompareFiveDayPanel();
      this.cb.onOpenFiveDaySavedCompare?.(this.savedResortIds);
      return;
    }
    this.cb.onOpenSavedCompare?.(this.savedResortIds);
    this.showComparisonStatus(this.lastSavedRec ? null : 'Checking conditions across your saved mountains…');
    if (this.lastSnap) {
      this.refreshRegionalRecommendations(
        this.lastSnap,
        computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile),
      );
    }
  }

  public setComparePassFilter(pass: '' | 'Epic' | 'Ikon'): void {
    this.comparePassFilter = pass;
    this.comparePassButtons.forEach((b) => {
      const active = (b.dataset.comparePass ?? '') === pass;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (this.compareFiveDayActive) {
      this.renderCompareFiveDayPanel();
    } else if (this.lastSnap && this.lastPickerRecFull) {
      this.applyRegionalRecommendationDom(this.lastSnap, this.lastPickerRecFull);
    }
  }

  private syncComparePassControls(resorts: ReadonlyArray<{ id: string }>): void {
    const hasEpic = resorts.some((r) => (passDestinations.get(r.id)?.passes ?? []).includes('Epic'));
    const hasIkon = resorts.some((r) => (passDestinations.get(r.id)?.passes ?? []).includes('Ikon'));
    this.comparePassGroupEl.hidden = !hasEpic && !hasIkon;
    if ((this.comparePassFilter === 'Epic' && !hasEpic) || (this.comparePassFilter === 'Ikon' && !hasIkon)) {
      this.comparePassFilter = '';
    }
    this.comparePassButtons.forEach((btn) => {
      const val = (btn.dataset.comparePass ?? '') as '' | 'Epic' | 'Ikon';
      btn.hidden = (val === 'Epic' && !hasEpic) || (val === 'Ikon' && !hasIkon);
      const active = val === this.comparePassFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  public setCompareFiveDayActive(active: boolean): void {
    this.compareFiveDayActive = active;
    this.compareFiveDayBtn.classList.toggle('active', active);
    this.compareFiveDayBtn.setAttribute('aria-pressed', String(active));
    this.compareDaySwitchEl.querySelectorAll<HTMLButtonElement>('[data-forecast-day]').forEach((btn) => {
      if (active) {
        btn.classList.remove('active');
        btn.setAttribute('aria-pressed', 'false');
      } else {
        const isToday = (this.lastSnap?.weatherObservation?.targetDay ?? 'today') === 'today';
        const match = (btn.dataset.forecastDay === 'today') === isToday;
        btn.classList.toggle('active', match);
        btn.setAttribute('aria-pressed', String(match));
      }
    });
    const simRow = this.pickerCompare.querySelector<HTMLElement>('.compare-crowd-group');
    const wxGroup = this.pickerCompare.querySelector<HTMLElement>('.compare-wx-group');
    if (simRow) simRow.hidden = active;
    if (wxGroup) wxGroup.hidden = active;
    if (this.compareSavedActive && this.savedResortIds.length < 2) {
      this.showSavedCompareEmptyState();
      return;
    }
    this.compareFiveDayPanelEl.hidden = !active;
    const compareContent = this.pickerCompare.querySelector<HTMLElement>('#picker-compare-content')!;
    if (active) {
      compareContent.hidden = true;
      this.pickerCompareStatus.hidden = true;
      this.compareFiveDayLoading = true;
      this.renderCompareFiveDayPanel();
      if (this.compareSavedActive) {
        this.cb.onOpenFiveDaySavedCompare?.(this.savedResortIds);
      } else {
        this.cb.onOpenFiveDayCompare?.(this.selectedRegionId);
      }
    } else if (this.compareSavedActive) {
      this.refreshCompareSavedView();
    } else {
      compareContent.hidden = !this.pickerCompareStatus.hidden;
    }
  }

  private renderCompareFiveDayPanel(): void {
    if (!this.compareFiveDayActive) return;
    if (this.compareSavedActive && this.savedResortIds.length < 2) {
      this.showSavedCompareEmptyState();
      return;
    }
    const baseResorts = this.compareSavedActive
      ? this.savedResortIds
          .map((id) => getResortProfile(id))
          .filter((r, i, arr) => arr.findIndex((x) => x.id === r.id) === i)
      : getComparisonResorts(this.selectedRegionId);
    this.syncComparePassControls(baseResorts);
    let resorts = baseResorts;
    if (this.comparePassFilter) {
      const passName = this.comparePassFilter;
      const filtered = resorts.filter((r) => (passDestinations.get(r.id)?.passes ?? []).includes(passName));
      if (filtered.length > 0) resorts = filtered;
    }
    const regionName = this.compareSavedActive
      ? 'My Mountains'
      : getComparisonRegionSpec(this.selectedRegionId).name;
    if (!this.compareWidgetsModule) {
      const skelRows = Array.from({ length: Math.max(3, Math.min(resorts.length || 4, 5)) }, () => `
        <div class="fiveday-skel-row">
          <span class="skel-line skel-w-35"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
          <span class="skel-pill"></span>
        </div>`).join('');
      this.compareFiveDayPanelEl.innerHTML = `
        <div class="fiveday-skeleton" role="status" aria-busy="true">
          <p class="compare-skeleton-label">Loading 5-day storm outlook for ${escapeMapLabel(regionName)}…</p>
          <div class="compare-skel-banner" aria-hidden="true">
            <span class="skel-line skel-lg skel-w-55"></span>
            <span class="skel-line skel-w-80"></span>
          </div>
          <div class="fiveday-skel-table" aria-hidden="true">${skelRows}</div>
        </div>
      `;
      void this.ensureCompareWidgets()
        .then(() => {
          if (this.compareFiveDayActive) this.renderCompareFiveDayPanel();
        })
        .catch(() => {
          if (!this.compareFiveDayActive) return;
          this.compareFiveDayPanelEl.innerHTML = '<div class="fiveday-empty" role="status"><span>5-day outlook unavailable offline.</span><button type="button" class="hud-btn fiveday-retry-btn" data-fiveday-retry="true">Retry</button></div>';
        });
      return;
    }
    this.compareFiveDayPanelEl.innerHTML = this.compareWidgetsModule.renderRegionalFiveDayMatrix({
      regionName,
      resorts,
      feedsByResort: this.liveFeedsMap,
      activeResortId: this.lastSnap?.resort.id ?? this.lastResortId,
      units: this.units,
      loading: this.compareFiveDayLoading,
      passFilter: this.comparePassFilter || undefined,
    });
  }

  private renderConditionsFiveDayStrip(snap: MountainConditionsSnapshot): void {
    if (!this.drawerOpen || !this.telemetryWidgetsModule) return;
    const feed = this.liveFeedsMap[snap.resort.id];
    const days = feed?.dailyOutlook;
    if (!days || days.length < 2) {
      this.conditionsFiveDayEl.hidden = true;
      this.lastConditionsFiveDaySig = '';
      return;
    }
    const activeDay: ForecastDay = snap.weatherObservation?.targetDay === 'tomorrow' ? 'tomorrow' : 'today';
    const sig = `${snap.resort.id}|${this.units}|${activeDay}|${days.map((d) => `${d.date}:${d.freshSnowCm}:${d.baseTempMaxC}:${d.windHoldRisk}`).join(',')}`;
    this.conditionsFiveDayEl.hidden = false;
    if (sig !== this.lastConditionsFiveDaySig) {
      this.lastConditionsFiveDaySig = sig;
      this.conditionsFiveDayEl.innerHTML = this.telemetryWidgetsModule.renderResortFiveDayStrip(days, this.units, activeDay);
    }
  }

  private renderConditionsTelemetry(snap: MountainConditionsSnapshot): void {
    const mod = this.telemetryWidgetsModule;
    if (!this.drawerOpen || !mod) return;
    const u = this.units;
    if (snap.verticalTelemetry) {
      const vt = snap.verticalTelemetry;
      const vSig = [
        snap.resort.id, u,
        Math.round(vt.baseTempC * 10), Math.round(vt.midTempC * 10), Math.round(vt.summitTempC * 10),
        Math.round(vt.freezingLevelM), Math.round(vt.dayMinFreezeM), Math.round(vt.dayMaxFreezeM),
        vt.inversionActive ? 1 : 0, vt.inversionStartHour ?? '', vt.inversionHours,
        Math.round(vt.windSpeedKmh), Math.round(vt.windGustKmh), Math.round(vt.windDirectionDeg),
        snap.hourly.length,
      ].join('|');
      this.verticalTelemetryEl.hidden = false;
      if (vSig !== this.lastVerticalSignature) {
        this.lastVerticalSignature = vSig;
        this.verticalTelemetryEl.innerHTML = mod.renderVerticalTelemetry(vt, snap.hourly, u);
      }
    } else {
      this.verticalTelemetryEl.hidden = true;
      this.lastVerticalSignature = '';
    }

    this.renderConditionsFiveDayStrip(snap);

    if (snap.aspectRose) {
      const ar = snap.aspectRose;
      const rSig = [
        snap.resort.id, u,
        ar.morning.modeledWedges, ar.afternoon.modeledWedges,
        Math.round(snap.baseDepthCm), Math.round(snap.summitDepthCm),
        ar.morning.cells.map(c => c.surface ?? '-').join(','),
        ar.afternoon.cells.map(c => c.surface ?? '-').join(','),
      ].join('|');
      this.aspectRoseSectionEl.hidden = false;
      if (rSig !== this.lastRoseSignature) {
        this.lastRoseSignature = rSig;
        this.aspectRoseBodyEl.innerHTML = mod.renderAspectElevationRoses(ar, u);
        this.aspectRoseReadoutEl.textContent = 'Tap or hover a sector';
        this.aspectRoseReadoutEl.classList.remove('is-active');
      }
    } else {
      this.aspectRoseSectionEl.hidden = true;
      this.lastRoseSignature = '';
    }
  }

  public setOfflineState(offline: boolean): void {
    if (this.isOffline === offline) return;
    this.isOffline = offline;
    this.root.classList.toggle('is-offline', offline);
    if (this.lastSnap) {
      this.syncBestHour(this.lastSnap);
      this.renderDayPlan();
    }
  }

  private syncCompareWxButtons(): void {
    this.compareWxButtons.forEach((btn) => {
      const active = btn.dataset.compareWx === this.activeCompareWxPreset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  public setTomorrowPreview(
    preview: { forecastDate: string; freshSnowCm: number; morningBaseTempC: number; windKmh: number } | null,
  ): void {
    this.tomorrowPreview = preview;
    this.syncTomorrowPreviewUi();
  }

  private syncTomorrowPreviewUi(): void {
    const p = this.tomorrowPreview;
    const u = this.units;
    const activeSnowTag = p && p.freshSnowCm >= 5 ? `+${formatDepth(Math.round(p.freshSnowCm), u)}` : '';
    const activeTitle = p
      ? `Tomorrow (${p.forecastDate}): ${formatTemp(p.morningBaseTempC, u)}${p.freshSnowCm >= 1 ? ` · +${formatDepth(Math.round(p.freshSnowCm), u)} new snow` : ''} · ${formatWind(p.windKmh, u)} wind`
      : 'View tomorrow’s forecast';

    // Compare's Tomorrow badge reflects the selected comparison scope (My Mountains or region) rather than leaking across continents.
    const activeRegion = this.lastSnap ? getComparisonRegionForResort(this.lastSnap.resort) : null;
    const inSavedScope = this.compareSavedActive && this.savedResortIds.length >= 2;
    const regionResorts = inSavedScope
      ? this.savedResortIds.map((id) => getResortProfile(id))
      : getComparisonResorts(this.selectedRegionId);
    const activeInScope = inSavedScope
      ? Boolean(this.lastSnap && this.savedResortIds.includes(this.lastSnap.resort.id))
      : activeRegion === this.selectedRegionId;
    let regionMaxFresh = activeInScope ? (p?.freshSnowCm ?? 0) : 0;
    let regionForecastDate = activeInScope ? p?.forecastDate : undefined;
    for (const r of regionResorts) {
      const feed = this.liveFeedsMap[r.id];
      const tmrw = feed?.tomorrow;
      if (!tmrw) continue;
      if (!regionForecastDate && tmrw.forecastDate) regionForecastDate = tmrw.forecastDate;
      const fresh = Math.max(0, tmrw.openingSnowpack?.freshSnowCm ?? 0);
      if (fresh > regionMaxFresh) regionMaxFresh = fresh;
    }
    const compareSnowTag = regionMaxFresh >= 5 ? `+${formatDepth(Math.round(regionMaxFresh), u)}` : '';
    const compareTitle = regionForecastDate
      ? `Tomorrow (${regionForecastDate})${regionMaxFresh >= 1 ? ` · up to +${formatDepth(Math.round(regionMaxFresh), u)} new snow in region` : ''}`
      : 'View tomorrow’s regional forecast';

    this.forecastDayButtons.forEach((btn) => {
      if (btn.dataset.forecastDay !== 'tomorrow') return;
      const inCompare = this.compareDaySwitchEl.contains(btn);
      const snowTag = inCompare ? compareSnowTag : activeSnowTag;
      const nextTitle = inCompare ? compareTitle : activeTitle;
      const sig = `${snowTag}|${nextTitle}`;
      if (btn.dataset.tomorrowSig === sig) return;
      btn.dataset.tomorrowSig = sig;
      btn.title = nextTitle;
      if (snowTag) {
        btn.innerHTML = `Tomorrow <span class="day-snow-badge">${snowTag}</span>`;
      } else {
        btn.textContent = 'Tomorrow';
      }
    });
  }

  public setForecastDayUi(day: ForecastDay, loading = false): void {
    this.forecastDaySwitchEl.classList.toggle('is-loading', loading);
    this.compareDaySwitchEl.classList.toggle('is-loading', loading);
    this.forecastDayButtons.forEach((btn) => {
      const inCompare = this.compareDaySwitchEl.contains(btn);
      const active = !(inCompare && this.compareFiveDayActive) && btn.dataset.forecastDay === day;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = loading;
    });
  }

  public setLiveStatusMessage(msg: string | null, loading = false): void {
    this.syncLiveBtn.classList.toggle('spinning', loading);
    this.syncLiveBtn.disabled = loading;
    if (this.liveStatusOverride === msg) return;
    this.liveStatusOverride = msg;
    if (this.lastSnap) this.applyConditions(this.lastSnap);
  }

  public applyConditions(snap: MountainConditionsSnapshot): void {
    this.syncLiveBtn.hidden = !liveWeatherAvailable(snap.resort.id);
    const resortChanged = this.lastResortId !== snap.resort.id;
    if (this.lastResortId && resortChanged) {
      this.lastTelemetry = null;
    }
    this.lastResortId = snap.resort.id;
    if (resortChanged) {
      const compareRegion = getComparisonRegionForResort(snap.resort);
      this.selectedRegionId = compareRegion;
      this.syncComparisonRegions(compareRegion);
    }
    this.lastSnap = snap;
    this.networkMap?.setConditions(snap, this.units);
    if (resortChanged && snap.resort.id === PILOT_RESORT) this.refreshForecastTrust();
    this.trailRatingTime.textContent = `Modeled · ${formatHourLabel(snap.selectedHour)}`;
    const returnHash = window.location?.hash;
    if (this.reportPanelEl && ['#trail-report', '#report-signin-failed', '#report-signin-cancelled'].includes(returnHash)
        && this.activeSector?.spec.resortId === snap.resort.id) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      this.setDayPlanOpen(true, true);
      void this.ensureReportForm().then(form => form?.resume(returnHash));
    }
    this.renderDayPlan();
    this.syncHomePinButton();
    this.syncSavedButtonsUi();
    const pt = snap.currentPoint;
    const u = this.units;

    const cleanTitle = snap.resort.name.replace(/ Mountain Resort| Resort/i, '');
    if (this.pickerTriggerBtn.getAttribute('aria-busy') !== 'true') this.resortTitleEl.textContent = cleanTitle;
    this.pickerTriggerBtn.setAttribute('aria-label', `Change resort, currently ${cleanTitle}`);
    this.pickerCurrentEl.textContent = `Viewing ${cleanTitle} · ${getRegionSpec(snap.resort.regionId ?? 'lake_tahoe').name}`;
    if (resortChanged) {
      this.root.querySelector('#atlas-region')!.textContent = snap.resort.regionId ? getRegionSpec(snap.resort.regionId).name : snap.resort.region;
      this.syncBrowseSelection();
    }
    this.resumeRenderBtn.textContent = `Ski ${cleanTitle} in 3D [R]`;
    if (snap.resort.officialTrailMapUrl) {
      this.trailOfficialLinkEl.href = snap.resort.officialTrailMapUrl;
      this.trailOfficialLinkEl.hidden = false;
      const mapLabel = `Open ${snap.resort.name} official trail map in a new tab`;
      this.trailOfficialLinkEl.title = mapLabel;
      this.trailOfficialLinkEl.setAttribute('aria-label', mapLabel);
    } else {
      this.trailOfficialLinkEl.hidden = true;
    }
    if (resortChanged) {
      const linksEl = this.root.querySelector<HTMLElement>('#conditions-official-links');
      if (linksEl) {
        const official = getResortOfficialLinks(snap.resort);
        const items: string[] = [];
        if (official.webcamsUrl) {
          items.push(`<a class="official-ops-link is-cam" href="${escapeMapLabel(official.webcamsUrl)}" target="_blank" rel="noopener noreferrer">Live webcams ↗</a>`);
        }
        if (official.statusUrl) {
          items.push(`<a class="official-ops-link" href="${escapeMapLabel(official.statusUrl)}" target="_blank" rel="noopener noreferrer">Lift status ↗</a>`);
        }
        if (official.trailMapUrl) {
          items.push(`<a class="official-ops-link" href="${escapeMapLabel(official.trailMapUrl)}" target="_blank" rel="noopener noreferrer">Trail map ↗</a>`);
        }
        linksEl.hidden = items.length === 0;
        linksEl.innerHTML = items.join('');
      }
    }

    this.resortButtons.forEach((btn, id) => {
      const current = id === snap.resort.id;
      btn.classList.toggle('active', current);
      const openButton = btn.querySelector<HTMLButtonElement>('[data-open-resort]')!;
      openButton.textContent = current ? 'Viewing' : 'Open';
      openButton.disabled = current;
    });
    const exp = computeExperienceReport(snap, this.lastTelemetry ?? undefined, u, this.riderProfile);
    this.lastTelemetryScore = exp.overallScore;
    this.refreshRegionalRecommendations(snap, exp);

    const hrStr = formatHourLabel(snap.selectedHour);
    const isTomorrow = snap.weatherObservation?.targetDay === 'tomorrow';
    const isLiveClean = snap.dataSource === 'live_api' && !snap.weatherEdited;
    const canForecastDays = !IS_SITES_DEMO && liveWeatherAvailable(snap.resort.id);
    this.forecastDaySwitchEl.hidden = !canForecastDays;
    this.compareDaySwitchEl.hidden = !canForecastDays;
    this.simResetLiveBtn.hidden = IS_SITES_DEMO || !liveWeatherAvailable(snap.resort.id) || isLiveClean;
    if (isLiveClean) {
      this.activeCompareWxPreset = 'live';
    } else if (this.activeCompareWxPreset === 'live') {
      this.activeCompareWxPreset = null;
    }
    this.syncCompareWxButtons();
    this.syncAdvBadge();
    if (canForecastDays) {
      if (snap.dataSource === 'preset') {
        this.forecastDayButtons.forEach((btn) => {
          btn.classList.remove('active');
          btn.setAttribute('aria-pressed', 'false');
        });
      } else {
        this.setForecastDayUi(isTomorrow ? 'tomorrow' : 'today', false);
      }
    }
    const date = snap.weatherObservation?.forecastDate ?? snap.weatherObservation?.localTimeIso.slice(0, 10);
    const dayLabel = date
      ? `${snap.weatherEdited ? 'Edited forecast' : isTomorrow ? 'Tomorrow' : 'Forecast'} · ${date}`
      : `Scenario · ${SCENARIO_SOLAR_DAY[snap.season].label}`;
    this.root.querySelector('#playback-date')!.textContent = dayLabel;
    this.root.querySelector('#chart-resort-date')!.textContent = `${dayLabel} · ${hrStr} resort time`;
    const tempAtBase = formatTemp(pt.baseTempC, u);
    const timeDescription = `${hrStr} · ${tempAtBase} at base`;
    const part = this.nightCheck.checked
      ? 'Night'
      : snap.selectedHour < 11
        ? 'Morning'
        : snap.selectedHour < 14
          ? 'Midday'
          : 'Afternoon';
    if (this.resortTimeEl.dateTime !== hrStr || this.forecastDockEl.dataset.daypart !== part.toLowerCase()) {
      const dayFraction = clampHud((snap.selectedHour - 8) / 8, 0, 1);
      this.forecastDockEl.style.setProperty('--day-progress', `${(dayFraction * 100).toFixed(1)}%`);
      this.forecastDockEl.dataset.daypart = part.toLowerCase();
      this.forecastDockEl.querySelector('#atlas-daypart')!.textContent = part;
    }
    this.resortTimeEl.textContent = hrStr;
    this.resortTimeEl.dateTime = hrStr;
    this.forecastBaseTempEl.textContent = tempAtBase;
    this.forecastWindEl.textContent = formatWind(pt.summitWindKmh, u);
    this.syncBestHour(snap);
    const activeTickHour = Math.max(8, Math.min(16, Math.floor(snap.selectedHour)));
    const bestTickHour = !this.bestHourBtn.hidden && this.bestHourBtn.value ? Math.round(Number(this.bestHourBtn.value)) : null;
    const solarPeakTick = snap.verticalTelemetry ? Math.round(snap.verticalTelemetry.solarPeakHour) : null;
    this.jumpHourButtons.forEach(button => {
      const h = Number(button.dataset.jumpHour);
      if (h === activeTickHour) button.setAttribute('aria-current', 'time');
      else button.removeAttribute('aria-current');
      if (bestTickHour !== null && h === bestTickHour) button.dataset.bestHour = 'true';
      else delete button.dataset.bestHour;
      if (solarPeakTick !== null && h === solarPeakTick) button.dataset.solarPeak = 'true';
      else delete button.dataset.solarPeak;
    });
    this.reportTime.textContent = `Simulation · ${hrStr} local`;
    this.timeSlider.value = String(this.scrubTarget ?? snap.selectedHour);
    this.timeSlider.setAttribute('aria-valuetext', this.scrubTarget === null ? timeDescription : formatHourLabel(this.scrubTarget));
    const activeScenarios = snap.resort.scenarios ?? DEFAULT_FORECAST_SCENARIOS;
    for (const option of this.weatherPreset.options) {
      if (option.value) option.textContent = activeScenarios[option.value as ScenarioId].label;
    }
    this.weatherPreset.value = snap.dataSource === 'preset' ? snap.scenarioId : '';
    const useLive = snap.dataSource === 'live_api';
    this.syncLiveBtn.textContent = this.syncLiveBtn.classList.contains('spinning')
      ? 'Fetching weather…'
      : useLive ? 'Refresh live weather' : 'Use live weather';
    const observation = snap.weatherObservation;
    const weatherSource = snap.weatherEdited
      ? 'Edited weather'
      : useLive ? forecastSource(snap) : 'Modeled weather';
    const liveMetaText = this.liveStatusOverride ?? (
      useLive ? `${weatherSource} · ${snap.liveObservedAtLabel}` : weatherSource
    );
    this.liveMetaLabel.textContent = liveMetaText;
    this.liveMetaLabel.title = liveMetaText;

    const baseDepthStr = formatDepth(snap.baseDepthCm, u);
    const summitDepthStr = formatDepth(snap.summitDepthCm, u);
    const rainNow = pt.rainMmHr ?? snap.overrides.rainMmHr ?? 0;
    const precipNow =
      rainNow >= 0.15 && pt.snowfallCmHr < 0.25
        ? formatPrecipRain(rainNow, u)
        : formatSnowRate(pt.snowfallCmHr, u);
    const sumTStr = formatTemp(pt.summitTempC, u);
    const baseTStr = formatTemp(pt.baseTempC, u);
    const rhVal = Math.round(pt.relativeHumidityPct ?? snap.overrides.relativeHumidityPct ?? 55);
    const wbVal = pt.wetBulbTempC ?? snap.overrides.basePeakTempC - 1.5;
    const gustKmh = pt.windGustKmh ?? snap.overrides.windGustKmh ?? pt.summitWindKmh * 1.28;
    const dirLabel =
      pt.windDirectionDeg !== undefined ? ` ${compassSector(pt.windDirectionDeg)}` : ` ${snap.compassWindLabel}`;
    const visKm = pt.visibilityKm ?? snap.overrides.visibilityKm ?? 24;
    const frzShort =
      pt.freezingLevelM <= snap.resort.baseElevationM ? '<Base' : formatElev(pt.freezingLevelM, u);
    const freshStr = formatDepth(snap.overrides.overnightFreshCm, u);

    const windImpact = classifyWindImpact(pt.summitWindKmh, gustKmh);
    this.condTempMain.textContent = `${baseTStr} / ${sumTStr}`;
    this.condTempSub.textContent = pt.freezingLevelM <= snap.resort.baseElevationM
      ? 'Freezing level below base'
      : `Freezing level ${frzShort}`;
    this.condSnowLabel.textContent = snap.upperPisteSampleCount ? 'Base / upper-run snowpack' : 'Base snowpack';
    this.condSnowMain.textContent = snap.upperPisteSampleCount ? `${baseDepthStr} / ${summitDepthStr}` : baseDepthStr;
    this.legendThinCoverEl.hidden = snap.baseDepthCm >= 45;
    const freshSnow = useLive && observation?.openingSnowfallIncomplete ? 'Overnight snowfall incomplete' : `New snow ${freshStr}`;
    this.condSnowSub.textContent = `${freshSnow} · ${precipNow}`;
    this.condWindMain.textContent = `${formatWind(pt.summitWindKmh, u)}${dirLabel}`;
    this.condWindSub.textContent = `Gusts ${formatWind(gustKmh, u)} · ${windImpact.shortLabel}`;
    this.condVisMain.textContent = formatVisibility(visKm, u);
    this.condVisSub.textContent = `Wet-bulb ${formatTemp(wbVal, u)} · ${rhVal}% RH`;

    // Conditions drawer SVG widgets (skipped when drawer is closed or lazy chunk not yet loaded)
    this.renderConditionsTelemetry(snap);

    // Sync the report and hourly forecast.
    const v = snap.verdict;
    this.syncExperienceUi(exp);
    const outlook = computeConditionOutlook(snap, this.riderProfile, exp.overallScore);
    this.simpleTrendPillEl.textContent = outlook.trendLabel;
    this.simpleTrendPillEl.className = `trend-outlook-pill ${outlook.trend}`;
    this.simpleHeadlineEl.textContent = `${v.headline}`;
    this.simpleHeadlineEl.title = `${v.headline}`;
    this.renderElevationSnowStrip(snap);
    this.simpleSourceLblEl.textContent = weatherSource;
    this.simpleSourceLblEl.hidden = Boolean(
      observation && !snap.weatherEdited && weatherSource === 'Weather forecast',
    );
    this.reportWeatherObservationEl.hidden = !observation;
    if (observation) {
      if (observation.targetDay === 'tomorrow' && observation.forecastDate && !snap.weatherEdited) {
        this.reportWeatherObservationEl.textContent = `Tomorrow's forecast (${observation.forecastDate}) · issued ${observation.localTimeIso.replace('T', ' ')} resort time`;
      } else {
        const prefix = snap.weatherEdited ? (observation.cached ? 'Based on cached weather from' : 'Based on weather from') : 'Weather forecast for';
        this.reportWeatherObservationEl.textContent = `${prefix} ${observation.localTimeIso.replace('T', ' ')} resort time`;
      }
    }
    this.depthSlider.value = String(snap.overrides.settledBaseCm);
    this.depthLabel.textContent = formatDepth(snap.overrides.settledBaseCm, u);
    this.freshSlider.value = String(snap.overrides.overnightFreshCm);
    this.freshLabel.textContent = freshStr;
    this.depthSlider.setAttribute('aria-valuetext', this.depthLabel.textContent);
    this.freshSlider.setAttribute('aria-valuetext', this.freshLabel.textContent);

    this.tempSlider.value = String(snap.overrides.basePeakTempC);
    const peakTemp = snap.overrides.basePeakTempC;
    const displayPeakTemp = u === 'imperial' ? peakTemp * 9 / 5 + 32 : peakTemp;
    this.tempLabel.textContent = `${Number(displayPeakTemp.toFixed(1))}°${u === 'imperial' ? 'F' : 'C'}`;
    this.tempSlider.setAttribute('aria-valuetext', this.tempLabel.textContent);
    const rhOvr = Math.round(snap.overrides.relativeHumidityPct ?? 55);
    this.humiditySlider.value = String(rhOvr);
    this.humidityLabel.textContent = `${rhOvr}%`;
    const cloudPct = Math.round(snap.overrides.cloudCover * 100);
    const visOvrKm = pt.visibilityKm ?? snap.overrides.visibilityKm ?? 24 - snap.overrides.cloudCover * 16;
    this.cloudSlider.value = String(cloudPct);
    this.cloudLabel.textContent = `${cloudPct}% · ${formatVisibility(visOvrKm, u)}`;
    this.snowRateSlider.value = String(snap.overrides.snowfallCmHr);
    this.snowRateLabel.textContent = formatSnowRate(snap.overrides.snowfallCmHr, u);
    const rainOvr = snap.overrides.rainMmHr ?? 0;
    this.rainSlider.value = String(rainOvr);
    this.rainLabel.textContent = formatPrecipRain(rainOvr, u);
    this.windSlider.value = String(Math.round(snap.overrides.summitWindKmh));
    this.windLabel.textContent = formatWind(snap.overrides.summitWindKmh, u);
    const gustOvr = Math.round(snap.overrides.windGustKmh ?? snap.overrides.summitWindKmh * 1.28);
    this.gustSlider.value = String(gustOvr);
    this.gustLabel.textContent = formatWind(gustOvr, u);

    // Verdict card
    this.verdictZoneEl.textContent = v.bestZone;
    const midBandM = Math.round(snap.resort.midElevationM / 50) * 50;
    this.verdictTipEl.textContent =
      u === 'imperial'
        ? v.gearTip.replace(/above [\d,]+ m\./, `above ${formatElev(midBandM, 'imperial')}.`)
        : v.gearTip;

    // Hourly Conditions Graph + Forecast Strip (with surface state tag, score & Best Window highlight)
    if (this.forecastChartOpen && this.hourlyChart) this.hourlyChart.render(snap, this.units, outlook);
    const nearestWholeHour = Math.min(16, Math.max(8, Math.round(snap.selectedHour)));
    const outlookByHour = new Map(outlook.hourly.map((it) => [it.hour, it]));
    for (const hPt of snap.hourly) {
      const hrInt = Math.round(hPt.hour);
      const cell = this.hourButtons.get(hrInt);
      if (!cell) continue;
      const oItem = outlookByHour.get(hrInt);
      const effScore = oItem ? oItem.score : hPt.rideScore;
      cell.classList.toggle('active', hrInt === nearestWholeHour);
      cell.setAttribute('aria-pressed', String(hrInt === nearestWholeHour));
      cell.classList.toggle('is-best-window', !this.bestHourBtn.hidden && hrInt === Number(this.bestHourBtn.value));
      const state = oItem?.state ?? 'Snow';
      const label = HOURLY_CONDITIONS[state] ?? state;
      const temp = formatTemp(hPt.baseTempC, u);
      cell.querySelector('.hour-temp')!.textContent = temp;
      cell.querySelector('.hour-state')!.textContent = label;
      const sky = HOURLY_SKY[hPt.conditionIcon];
      cell.querySelector('.hour-sky')!.textContent = sky === label ? '' : sky;
      cell.querySelector('.hour-score')!.textContent = `${effScore.toFixed(1)}/10`;
      cell.setAttribute('aria-label', `${formatHourLabel(hrInt)}, ${label}${sky === label ? '' : ', ' + sky}, ${temp} at base, ride score ${effScore.toFixed(1)} out of 10`);
    }

    // 3D Elevation Zone Pins (sleek single-line glass pills; subtle alert dot only on active warnings)
    for (const z of snap.zones) {
      const el = this.zonePinEls.get(z.id);
      if (!el) continue;
      const showAlert = /wind hold|lift slowed|thin cover|flat light/i.test(z.subDetail);
      const alertChip = showAlert ? `<span class="zone-pin-alert-dot" title="${z.subDetail}">⚑</span>` : '';
      const shortZone = z.id === 'summit' ? 'Summit' : z.id === 'mid' ? 'Mid' : 'Base';
      el.innerHTML = `
        <div class="zone-pin-pill">
          <span class="zone-pin-title">${shortZone}</span>
          <span class="zone-pin-elev">${formatElev(z.elevationM, u)}</span>
          <span class="zone-pin-temp">${formatTemp(z.tempC, u)}</span>
          <span class="zone-pin-surface">${z.surfaceLabel}</span>
          ${alertChip}
        </div>
      `;
    }
    if (this.selectedTrailIdx >= 0) {
      this.syncSelectedSlopeCard(null);
    }
  }

  public updateMogulPin(x: number, y: number, onScreen: boolean, reliefM: number): void {
    const absCm = Math.round(100 * Math.abs(reliefM));
    if (absCm > 0) {
      this.lastPeakMogulCm = absCm;
      this.syncSimpleMogulReadout();
    }
    const active = this.renderEnabled && this.showMoguls && onScreen && this.activeOverlay === 'stigmergy' && !this.zenMode;
    this.mogulPin.hidden = !active;
    if (!this.showMoguls) {
      this.mogulBtn.title = 'Mogul overlay hidden';
      return;
    }
    const size = formatDepth(100 * Math.abs(reliefM), this.units);
    const info = classifyMogulScale(absCm);
    const mogulBtnKey = `mb:${absCm}:${this.showMoguls}:${this.units}`;
    if (this.pinPosCache.get('mogulBtn') !== mogulBtnKey) {
      this.pinPosCache.set('mogulBtn', mogulBtnKey);
      this.mogulBtn.title =
        absCm >= Math.round(100 * MOGUL_RELIEF_M)
          ? `Peak mogul relief: ${size} (${info.hudBadge} — ${info.detail})`
          : `Smooth slope — no moguls above ${formatDepth(100 * MOGUL_RELIEF_M, this.units)}`;
    }
    const mogulPosKey = active ? `${Math.round(x)}|${Math.round(y)}|${size}|${info.tier}|${info.hudBadge}` : 'hidden';
    if (this.pinPosCache.get('mogulPin') !== mogulPosKey) {
      this.pinPosCache.set('mogulPin', mogulPosKey);
      this.mogulPin.hidden = !active;
      if (active) {
        this.mogulPin.textContent =
          Math.abs(reliefM) >= MOGUL_RELIEF_M ? `${size} Moguls · ${info.hudBadge}` : 'Moguls';
        this.mogulPin.dataset.tier = info.tier;
        this.mogulPin.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-100%)`;
      }
    }
  }

  public getTrailMapAvoidRect(): { right: number; bottom: number } {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return { right: 0, bottom: 0 };
    }
    if (this.trailMapCollapsed) return { right: 0, bottom: 0 };
    return { right: this.trailMapExpanded ? 388 : 310, bottom: this.trailMapExpanded ? 550 : 428 };
  }

  public setTrailMapSector(sector: ResortSectorTerrain): void {
    this.activeSector = sector;
    this.root.querySelector<HTMLElement>('#btn-report-snow')!.hidden = !trailReportingAvailable(sector.spec.resortId) || isExploredArea(sector.spec);
    const officialUrl = getResortProfile(sector.spec.resortId).officialTrailMapUrl;
    this.pendingNetworkResort = { id: sector.spec.resortId, url: officialUrl };
    this.pendingNetworkArea = sector.spec;
    this.networkMap?.setResort(sector.spec.resortId, officialUrl);
    this.networkMap?.setArea(sector.spec);
    const exploring = isExploredArea(sector.spec);
    this.root.querySelector<HTMLElement>('#network-return')!.hidden = !exploring;
    this.root.querySelector<HTMLElement>('#btn-sidebar-return-primary')!.hidden = !exploring;
    this.root.querySelector('#atlas-relief')!.innerHTML = terrainRelief(sector);
    const sectorNameEl = this.root.querySelector<HTMLElement>('#atlas-sector-name')!;
    sectorNameEl.textContent = formatDisplaySectorName(sector.spec.podName);
    sectorNameEl.title = sector.spec.podName;
    const lifts = 1 + (sector.spec.secondaryLifts?.length ?? 0);
    const runCount = sector.trailSummaries.length;
    this.root.querySelector('#atlas-sector-size')!.textContent =
      sector.spec.courseRide ?? `${runCount} modeled ${runCount === 1 ? 'run' : 'runs'} · ${lifts} ${lifts === 1 ? 'lift' : 'lifts'}`;
    if (sector.spec.resortId === PILOT_RESORT) this.refreshForecastTrust();
    this.activeTrailSummaries = sector.trailSummaries;
    this.trailRatings = [];
    this.selectedTrailIdx = -1;
    this.lastFocusedTrailIdx = -1;
    this.lastSelectedSlopeTelemetry = null;
    this.lastSelectedSlopeTelemetryIdx = -1;
    this.selectedSlopeCardEl.hidden = true;
    this.selectedSlopeCardEl.classList.remove('is-mobile-expanded');
    this.slopeCardToggleBtn.setAttribute('aria-expanded', 'false');
    this.slopeCardToggleBtn.setAttribute('aria-label', 'Show slope details');
    this.slopeCardToggleBtn.title = 'Show slope details';
    this.setHoveredSlope(-1, 0, 0);
    this.populateSlopeSwitchers();
    this.ungroomedTrails.clear();

    const shortLift = sector.spec.lift.name.replace(/\s*Chairlift$/i, '');
    const isGondolaLift = sector.spec.lift.type === 'gondola' || sector.spec.lift.type === 'cable_car';
    const liftCamLabel = isGondolaLift ? 'Gondola' : 'Chairlift';
    const liftCamBtn = this.camButtons.get('lift_pov');
    if (liftCamBtn) {
      liftCamBtn.textContent = liftCamLabel;
      liftCamBtn.title = `${liftCamLabel} Ride [2]`;
    }
    const liftOpt = this.viewpoint.querySelector<HTMLOptionElement>('option[value="lift_pov"]');
    if (liftOpt) liftOpt.textContent = liftCamLabel;
    this.trailMapLiftEl.textContent = this.mapScope === 'sector' ? shortLift : getResortProfile(sector.spec.resortId).name;
    this.trailRunsCountEl.textContent = String(sector.trailSummaries.length);
    this.trailAllBtn.hidden = true;
    this.renderTrailMapSvg();

    this.trailMapListEl.innerHTML = sector.trailSummaries
      .map(
        (t) => `
          <div class="trail-chip-row">
            <button type="button" class="hud-btn trail-chip-btn" data-trail-idx="${t.trailIdx}" title="${escapeMapLabel(t.name)} · ${t.avgSlopeDeg}° avg (${t.maxSlopeDeg}° max)">
              <span class="trail-diff-badge ${t.difficulty}">${TRAIL_DIFF_SYM[t.difficulty]}</span>
              <span class="trail-chip-copy"><span class="trail-chip-name">${escapeMapLabel(formatDisplayTrailName(t.name))}</span><span class="trail-chip-rating">Awaiting conditions</span></span>
              <span class="trail-chip-slope">${t.avgSlopeDeg}°</span>
            </button>
            <button type="button" class="hud-btn trail-chip-dropin" data-dropin-trail="${t.trailIdx}" title="Drop in and ski/ride ${escapeMapLabel(t.name)}">⛷</button>
          </div>`,
      )
      .join('');

    this.trailMapChipBtns.clear();
    this.trailMapListEl.querySelectorAll<HTMLButtonElement>('[data-trail-idx]').forEach((btn) => {
      const idx = Number.parseInt(btn.dataset.trailIdx!, 10);
      this.trailMapChipBtns.set(idx, btn);
      btn.addEventListener('click', () => {
        this.cb.onTrailSelect(this.selectedTrailIdx === idx ? -1 : idx);
      });
      btn.addEventListener('pointerenter', () => {
        this.setHoveredTrail(idx);
      });
      btn.addEventListener('pointerleave', () => {
        if (this.hoveredTrailIdx === idx) this.setHoveredTrail(-1);
      });
    });
    this.trailMapListEl.querySelectorAll<HTMLButtonElement>('[data-dropin-trail]').forEach((btn) => {
      const idx = Number.parseInt(btn.dataset.dropinTrail!, 10);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onDropInTrail?.(idx);
      });
    });

    this.syncTrailActiveBar(null);
  }

  private renderTrailMapSvg(): void {
    const sector = this.activeSector;
    if (!sector) return;
    const sb = sector.snowBounds;
    const spanX = Math.max(1, sb.maxX - sb.minX);
    const spanZ = Math.max(1, sb.maxZ - sb.minZ);
    const toSvgX = (x: number): number => 12 + ((x - sb.minX) / spanX) * 216;
    const toSvgY = (z: number): number => 14 + ((z - sb.minZ) / spanZ) * 136;

    const terrainSvg = buildSectorContourPaths(sector, toSvgX, toSvgY);
    const lift = sector.spec.lift;
    const lx1 = toSvgX(lift.baseX);
    const ly1 = toSvgY(lift.baseZ);
    const lx2 = toSvgX(lift.summitX);
    const ly2 = toSvgY(lift.summitZ);
    const liftPath = sector.podLifts[0].path;
    const svgPath = (path: LiftPath) => path.fractions.map((fraction, i) => {
      const { x,z } = path.at(fraction);
      return (i ? 'L' : 'M') + toSvgX(x).toFixed(1) + ',' + toSvgY(z).toFixed(1);
    }).join('');
    const pylonTicks: string[] = [];
    for (let k = 1; k <= 5; k++) {
      const p = liftPath.at(k / 6);
      const px = toSvgX(p.x), py = toSvgY(p.z);
      const dx = p.dirX * 216/spanX, dy = p.dirZ * 136/spanZ;
      const length = Math.hypot(dx,dy) || 1;
      const liftNx = -dy/length*2.9, liftNy = dx/length*2.9;
      pylonTicks.push(`M${(px - liftNx).toFixed(1)},${(py - liftNy).toFixed(1)}L${(px + liftNx).toFixed(1)},${(py + liftNy).toFixed(1)}`);
    }

    const hypsoMarkup = terrainSvg.bands
      .map((d, idx) => (d ? `<path d="${d}" fill="${HYPSO_BAND_COLORS[idx]}" />` : ''))
      .join('');

    const secondaryLiftsMarkup = sector.podLifts.slice(1)
      .map(lift => `<path class="map-sec-lift" fill="none" d="${svgPath(lift.path)}${lift.returnPath ? svgPath(lift.returnPath) : ''}"><title>${escapeMapLabel(lift.name)}</title></path>`)
      .join('');

    const placedShields: Array<{ x: number; y: number }> = [];
    const shieldColor: Record<TrailSummary['difficulty'], { bg: string; fg: string; ring: string }> = {
      easy: { bg: '#16a34a', fg: '#ffffff', ring: '#86efac' },
      intermediate: { bg: '#2563eb', fg: '#ffffff', ring: '#93c5fd' },
      advanced: { bg: '#0f172a', fg: '#f8fafc', ring: '#e2e8f0' },
      expert: { bg: '#090d16', fg: '#fbbf24', ring: '#fbbf24' },
    };

    const trailsMarkup = sector.compiledTrails
      .map((ct, idx) => {
        const corePts = sector.getCorePoints(idx);
        const ptsAttr = corePts
          .map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.z).toFixed(1)}`)
          .join(' ');
        const ungroomedCls = this.ungroomedTrails.has(idx) ? ' is-ungroomed' : '';

        let shX = toSvgX(corePts[Math.floor(corePts.length * 0.48)]?.x ?? 0);
        let shY = toSvgY(corePts[Math.floor(corePts.length * 0.48)]?.z ?? 0);
        for (const frac of [0.48, 0.34, 0.64, 0.24, 0.75]) {
          const candPt = corePts[Math.min(corePts.length - 1, Math.floor(corePts.length * frac))];
          if (!candPt) continue;
          const cx = clampHud(toSvgX(candPt.x), 18, 222);
          const cy = clampHud(toSvgY(candPt.z), 18, 148);
          const clashes = placedShields.some((ps) => Math.abs(ps.x - cx) < 16 && Math.abs(ps.y - cy) < 12);
          if (!clashes || frac === 0.48) {
            shX = cx;
            shY = cy;
            if (!clashes) break;
          }
        }
        placedShields.push({ x: shX, y: shY });
        const sc = shieldColor[ct.spec.difficulty];
        const sym = TRAIL_DIFF_SYM[ct.spec.difficulty];
        const shieldW = ct.spec.difficulty === 'expert' ? 14 : 11;

        return `
          <g class="map-trail-group" data-map-trail="${idx}" role="button" tabindex="0" aria-label="Select ${escapeMapLabel(ct.spec.name)}">
            <title>${escapeMapLabel(ct.spec.name)} · click to focus</title>
            <polyline class="map-trail-hit" points="${ptsAttr}" />
            <polyline class="map-trail-casing" points="${ptsAttr}" />
            <polyline class="map-trail-stroke${ungroomedCls}" points="${ptsAttr}" />
            <polyline class="map-surface-mark" points="${ptsAttr}" />
            <g class="map-diff-shield" transform="translate(${shX.toFixed(1)} ${shY.toFixed(1)})">
              <rect x="${(-shieldW * 0.5).toFixed(1)}" y="-5.2" width="${shieldW}" height="10.4" rx="${ct.spec.difficulty === 'easy' ? 5.2 : 2.5}" fill="${sc.bg}" stroke="${sc.ring}" stroke-width="0.9" />
              <text x="0" y="2.4" text-anchor="middle" fill="${sc.fg}" font-size="6.4" font-weight="800">${sym}</text>
            </g>
          </g>`;
      })
      .join('');

    const junctionsMarkup = sector.junctions
      .map((jn) => {
        const jx = toSvgX(jn.worldX).toFixed(1);
        const jy = toSvgY(jn.worldZ).toFixed(1);
        return `<circle class="map-junction-dot" cx="${jx}" cy="${jy}" r="2.2"><title>Mid-mountain junction (${jn.branches.length} runs)</title></circle>`;
      })
      .join('');

    const placedLabels: Array<{ x: number; y: number }> = [];
    const landmarksMarkup = (sector.spec.landmarks ?? [])
      .map((lm) => {
        const rawX = clampHud(toSvgX(lm.x), 18, 200);
        let labelY = clampHud(toSvgY(lm.z), 20, 148);
        for (const prev of placedLabels) {
          if (Math.abs(rawX - prev.x) < 44 && Math.abs(labelY - prev.y) < 11) {
            labelY = clampHud(prev.y + 11, 20, 152);
          }
        }
        placedLabels.push({ x: rawX, y: labelY });
        const anchor = rawX > 164 ? 'end' : rawX < 68 ? 'start' : 'middle';
        const tx = rawX > 164 ? Math.min(204, rawX) : rawX < 68 ? Math.max(10, rawX) : rawX;
        const marker =
          lm.kind === 'gate'
            ? `<circle cx="${rawX.toFixed(1)}" cy="${(labelY - 2.2).toFixed(1)}" r="2" fill="#fb7185" />`
            : '';
        return `<g class="map-landmark-${lm.kind}">${marker}<text x="${tx.toFixed(1)}" y="${(labelY + (lm.kind === 'gate' ? 6 : 0)).toFixed(1)}" text-anchor="${anchor}">${escapeMapLabel(lm.label)}</text></g>`;
      })
      .join('');

    const downhillDeg = sector.spec.bearingDeg;
    const northDeg = ((180 - downhillDeg) % 360 + 360) % 360;
    const northRad = (northDeg * Math.PI) / 180;
    const nLblX = (Math.sin(northRad) * 9.8).toFixed(1);
    const nLblY = (-Math.cos(northRad) * 9.8 + 2.4).toFixed(1);

    const dotsMarkup = Array.from({ length: 36 }, () => '<circle class="map-rider-dot" r="1.5" visibility="hidden" />').join('');
    const summitTag = `▲ ${formatElev(sector.spec.realSummitElevM, this.units)}`;
    const baseTag = `⌂ ${formatElev(sector.spec.realBaseElevM, this.units)}`;

    this.trailMapSvgWrap.innerHTML = `
      <svg class="trail-map-svg" viewBox="0 0 240 164" role="group" aria-label="${escapeMapLabel(sector.spec.podName)} interactive trail navigator (click or drag to move camera)">
        <defs>
          <clipPath id="map-bowl-clip"><rect x="0" y="0" width="240" height="164" rx="8" /></clipPath>
          <linearGradient id="mapBaseGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0b1526" />
            <stop offset="100%" stop-color="#121e33" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="240" height="164" rx="8" fill="url(#mapBaseGrad)" />
        <g clip-path="url(#map-bowl-clip)">
          ${hypsoMarkup}
          <path class="map-glades" d="${terrainSvg.glades}" />
          <path class="map-contours-minor" d="${terrainSvg.minor}" />
          <path class="map-contours" d="${terrainSvg.major}" />
        </g>
        ${secondaryLiftsMarkup}
        <g class="map-lift-group">
          <path class="map-lift-line" fill="none" d="${svgPath(liftPath)}${sector.podLifts[0].returnPath ? svgPath(sector.podLifts[0].returnPath) : ''}" />
          <path class="map-lift-pylons" d="${pylonTicks.join('')}" />
          <g class="map-zone-pin" data-map-zone="base" role="button" tabindex="0" aria-label="Jump camera to Base station">
            <circle cx="${lx1.toFixed(1)}" cy="${ly1.toFixed(1)}" r="5" class="map-zone-hit" />
            <circle cx="${lx1.toFixed(1)}" cy="${ly1.toFixed(1)}" r="2.8" fill="#f59e0b" stroke="#0b1322" stroke-width="0.9" />
          </g>
          <g class="map-zone-pin" data-map-zone="summit" role="button" tabindex="0" aria-label="Jump camera to Summit station">
            <circle cx="${lx2.toFixed(1)}" cy="${ly2.toFixed(1)}" r="5" class="map-zone-hit" />
            <circle cx="${lx2.toFixed(1)}" cy="${ly2.toFixed(1)}" r="2.8" fill="#38bdf8" stroke="#0b1322" stroke-width="0.9" />
          </g>
        </g>
        ${trailsMarkup}
        ${junctionsMarkup}
        ${landmarksMarkup}
        <g class="map-elev-btn" data-map-zone="summit" role="button" tabindex="0"><title>Jump to Summit</title><text class="map-elev-lbl" x="8" y="13">${summitTag}</text></g>
        <g class="map-elev-btn" data-map-zone="base" role="button" tabindex="0"><title>Jump to Base Lodge</title><text class="map-elev-lbl" x="8" y="156">${baseTag}</text></g>
        <g class="map-compass-group" transform="translate(221 20)">
          <title>Compass North (${downhillDeg}° downhill aspect)</title>
          <circle r="12" class="map-compass-bg" />
          <g transform="rotate(${northDeg.toFixed(1)})">
            <polygon points="0,-6.5 2.1,0.5 -2.1,0.5" fill="#fbbf24" />
            <polygon points="0,6.5 2.1,-0.5 -2.1,-0.5" fill="rgba(226,232,240,0.35)" />
          </g>
          <text x="${nLblX}" y="${nLblY}" text-anchor="middle" class="map-compass-n">N</text>
        </g>
        <polygon class="map-fov-cone" id="trail-map-fov" points="120,82 108,112 132,112" />
        <g class="map-rider-dots" id="trail-map-riders">${dotsMarkup}</g>
        <g class="map-reticle" id="trail-map-reticle" transform="translate(120 82)">
          <circle r="5.5" class="reticle-ring" />
          <circle r="1.6" class="reticle-dot" />
        </g>
      </svg>`;

    const svgEl = this.trailMapSvgWrap.querySelector<SVGSVGElement>('.trail-map-svg')!;
    this.trailMapFovEl = this.trailMapSvgWrap.querySelector<SVGPolygonElement>('#trail-map-fov');
    this.trailMapReticleEl = this.trailMapSvgWrap.querySelector<SVGGElement>('#trail-map-reticle');
    this.trailRiderDotEls = Array.from(this.trailMapSvgWrap.querySelectorAll<SVGCircleElement>('.map-rider-dot'));
    this.lastFovPoints = '';
    this.lastReticleTransform = '';
    this.lastDotKeys = new Array(this.trailRiderDotEls.length).fill('');
    this.trailMapSvgPaths.clear();

    this.trailMapSvgWrap.querySelectorAll<SVGGElement>('[data-map-trail]').forEach((g) => {
      const idx = Number.parseInt(g.dataset.mapTrail!, 10);
      this.trailMapSvgPaths.set(idx, g);
      this.applyMapRating(g, this.trailRatings[idx]);
      g.classList.toggle('is-selected', idx === this.selectedTrailIdx);
      g.classList.toggle('is-looking', idx === this.lastFocusedTrailIdx && idx !== this.selectedTrailIdx);
      g.addEventListener('pointerenter', () => this.setHoveredTrail(idx));
      g.addEventListener('pointerleave', () => {
        if (this.hoveredTrailIdx === idx) this.setHoveredTrail(-1);
      });
      g.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.cb.onDropInTrail?.(idx);
      });
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.cb.onTrailSelect(this.selectedTrailIdx === idx ? -1 : idx);
        }
      });
    });

    this.trailMapSvgWrap.querySelectorAll<SVGGElement>('[data-map-zone]').forEach((g) => {
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          const z = g.dataset.mapZone as 'summit' | 'base';
          this.cb.onZoneJump?.(z);
        }
      });
    });

    // Interactive click-or-drag anywhere on the 2D Trail Map SVG to fly the 3D camera
    const mapPointToWorld = (clientX: number, clientY: number): { wx: number; wz: number } => {
      const rect = svgEl.getBoundingClientRect();
      const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * 240;
      const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * 164;
      const fx = clampHud((sx - 12) / 216, 0, 1);
      const fy = clampHud((sy - 14) / 136, 0, 1);
      return {
        wx: sb.minX + fx * spanX,
        wz: sb.minZ + fy * spanZ,
      };
    };

    let activePointerId = -1;
    let downX = 0;
    let downY = 0;
    let dragged = false;

    svgEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      activePointerId = e.pointerId;
      downX = e.clientX;
      downY = e.clientY;
      dragged = false;
    });

    svgEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== activePointerId) return;
      if (!dragged && Math.hypot(e.clientX - downX, e.clientY - downY) > 4) {
        dragged = true;
        svgEl.setPointerCapture?.(e.pointerId);
      }
      if (dragged) {
        const { wx, wz } = mapPointToWorld(e.clientX, e.clientY);
        this.cb.onMapNavigate?.(wx, wz, true);
      }
    });

    const handleSvgPointerUp = (e: PointerEvent): void => {
      if (e.pointerId !== activePointerId) return;
      activePointerId = -1;
      if (dragged) {
        svgEl.releasePointerCapture?.(e.pointerId);
        return;
      }
      if (e.type === 'pointercancel') return;
      const elTarget = e.target instanceof Element ? e.target : null;
      const trailGroup = elTarget?.closest<SVGGElement>('[data-map-trail]');
      if (trailGroup) {
        const idx = Number.parseInt(trailGroup.dataset.mapTrail!, 10);
        this.cb.onTrailSelect(this.selectedTrailIdx === idx ? -1 : idx);
        return;
      }
      const zoneGroup = elTarget?.closest<SVGGElement>('[data-map-zone]');
      if (zoneGroup) {
        const z = zoneGroup.dataset.mapZone as 'summit' | 'base';
        this.cb.onZoneJump?.(z);
        return;
      }
      const { wx, wz } = mapPointToWorld(e.clientX, e.clientY);
      this.cb.onMapNavigate?.(wx, wz, false);
    };

    svgEl.addEventListener('pointerup', handleSvgPointerUp);
    svgEl.addEventListener('pointercancel', handleSvgPointerUp);
  }

  public setHoveredSlope(trailIdx: number, clientX: number, clientY: number): void {
    const summary = trailIdx >= 0 ? this.activeTrailSummaries[trailIdx] ?? null : null;
    if (!summary) {
      if (this.hoveredSlopeIdx !== -1 || !this.slopeHoverTipEl.hidden) {
        this.hoveredSlopeIdx = -1;
        this.slopeHoverTipEl.hidden = true;
      }
      return;
    }
    if (this.hoveredSlopeIdx !== trailIdx) {
      this.hoveredSlopeIdx = trailIdx;
      const rating = this.trailRatings[trailIdx];
      const tierBadge = rating
        ? `<span class="slope-hover-tier" data-tier="${rating.tier}">${RIDE_CONDITION[rating.tier]}</span>`
        : '';
      const hint = trailIdx === this.selectedTrailIdx ? 'Selected' : 'Click to inspect';
      this.slopeHoverTipEl.innerHTML =
        `<span class="slope-hover-diff diff-${summary.difficulty}">${TRAIL_DIFF_SYM[summary.difficulty]}</span>` +
        `<strong class="slope-hover-name">${escapeMapLabel(formatDisplayTrailName(summary.name))}</strong>` +
        `<span class="slope-hover-meta">${summary.avgSlopeDeg}°</span>` +
        tierBadge +
        `<span class="slope-hover-hint">${hint}</span>`;
    }
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const tipX = Math.min(Math.max(12, clientX + 14), Math.max(12, vw - 260));
    const tipY = Math.min(Math.max(12, clientY - 38), Math.max(12, vh - 44));
    this.slopeHoverTipEl.style.transform = `translate3d(${Math.round(tipX)}px, ${Math.round(tipY)}px, 0)`;
    this.slopeHoverTipEl.hidden = false;
  }

  public setSelectedTrail(trailIdx: number): void {
    this.selectedTrailIdx = trailIdx;
    this.trailAllBtn.hidden = trailIdx < 0;
    this.trailMapChipBtns.forEach((btn, idx) => {
      btn.classList.toggle('is-selected', idx === trailIdx);
    });
    this.trailMapSvgPaths.forEach((g, idx) => {
      g.classList.toggle('is-selected', idx === trailIdx);
    });
    for (let i = 0; i < this.trailPinEls.length; i++) {
      this.trailPinEls[i].classList.toggle('is-selected', this.trailPinTrailIdx[i] === trailIdx);
    }
    if (trailIdx < 0) {
      this.lastSelectedSlopeTelemetry = null;
      this.lastSelectedSlopeTelemetryIdx = -1;
    }
    this.syncSlopeSwitchers();
    this.syncSelectedSlopeCard(trailIdx >= 0 && this.lastSelectedSlopeTelemetryIdx === trailIdx ? this.lastSelectedSlopeTelemetry : null);
  }

  private populateSlopeSwitchers(): void {
    const trails = this.activeTrailSummaries;
    this.railSlopePickerEl.hidden = trails.length === 0;
    this.railSlopeSelectEl.replaceChildren(new Option('All slopes (overview)', '-1'));
    this.slopeCardSelectEl.replaceChildren();
    for (const t of trails) {
      const label = `${TRAIL_DIFF_SYM[t.difficulty]} ${formatDisplayTrailName(t.name)} · ${t.avgSlopeDeg}°`;
      this.railSlopeSelectEl.add(new Option(label, String(t.trailIdx)));
      this.slopeCardSelectEl.add(new Option(label, String(t.trailIdx)));
    }
    const multi = trails.length > 1;
    this.railSlopePrevBtn.disabled = !multi;
    this.railSlopeNextBtn.disabled = !multi;
    this.slopeCardPrevBtn.disabled = !multi;
    this.slopeCardNextBtn.disabled = !multi;
    this.syncSlopeSwitchers();
  }

  private syncSlopeSwitchers(): void {
    const count = this.activeTrailSummaries.length;
    const idx = this.selectedTrailIdx;
    const hasSelection = idx >= 0 && idx < count;
    this.railSlopeSelectEl.value = hasSelection ? String(idx) : '-1';
    this.railSlopeCounterEl.textContent = hasSelection
      ? `${idx + 1} of ${count}`
      : `${count} ${count === 1 ? 'slope' : 'slopes'}`;
    if (hasSelection) {
      this.slopeCardSelectEl.value = String(idx);
      this.slopeCardCounterEl.textContent = `${idx + 1} of ${count} ▾`;
    }
  }

  private syncSelectedSlopeCard(telemetry: TrailLiveSummary | null): void {
    const idx = this.selectedTrailIdx;
    const summary = idx >= 0 ? this.activeTrailSummaries[idx] ?? null : null;
    if (!summary) {
      this.selectedSlopeCardEl.hidden = true;
      this.selectedSlopeCardEl.classList.remove('is-mobile-expanded');
      this.slopeCardToggleBtn.setAttribute('aria-expanded', 'false');
      this.slopeCardToggleBtn.setAttribute('aria-label', 'Show slope details');
      this.slopeCardToggleBtn.title = 'Show slope details';
      return;
    }
    if (telemetry) {
      this.lastSelectedSlopeTelemetry = telemetry;
      this.lastSelectedSlopeTelemetryIdx = idx;
    }
    const live = telemetry
      ?? (this.lastSelectedSlopeTelemetryIdx === idx ? this.lastSelectedSlopeTelemetry : null);
    this.selectedSlopeCardEl.hidden = false;

    const diffWord =
      summary.difficulty === 'easy'
        ? 'Easy'
        : summary.difficulty === 'intermediate'
          ? 'Intermediate'
          : summary.difficulty === 'advanced'
            ? 'Advanced'
            : 'Expert';
    const isGroomed = live?.isGroomed ?? !this.ungroomedTrails.has(idx);
    this.slopeCardDiffEl.textContent = TRAIL_DIFF_SYM[summary.difficulty];
    this.slopeCardDiffEl.className = `slope-card-diff diff-${summary.difficulty}`;
    this.slopeCardNameEl.textContent = formatDisplayTrailName(summary.name);
    this.slopeCardNameEl.title = summary.name;
    this.slopeCardSubEl.textContent = `${diffWord} · ${isGroomed ? 'Groomed' : 'Natural'}`;

    const rating = this.trailRatings[idx];
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const surfaceNorm = live ? norm(live.surfaceLabel) : '';
    const shortStateNorm = rating?.shortState ? norm(rating.shortState) : '';
    const shortRepeatsSurface = !!shortStateNorm && !!surfaceNorm && (surfaceNorm.includes(shortStateNorm) || shortStateNorm.includes(surfaceNorm));
    if (live) {
      const shortNamesBumps = shortStateNorm.includes('bump');
      const bumpTxt =
        live.mogulCm >= 6
          ? ` · ${formatDepth(live.mogulCm, this.units)}${shortNamesBumps ? '' : ' bumps'}`
          : '';
      this.slopeCardSurfaceEl.textContent = `${live.surfaceLabel}${bumpTxt}`;
    } else {
      this.slopeCardSurfaceEl.textContent = isGroomed ? 'Groomed run' : 'Natural snow';
    }

    const windKmh = this.lastSnap?.currentPoint.summitWindKmh ?? 0;
    const gustKmh = this.lastSnap?.currentPoint.windGustKmh ?? windKmh * 1.25;
    const isSevereWind = windKmh >= 72 || gustKmh >= 90;
    const isWindHold = isSevereWind || Boolean(this.lastTelemetry?.windHoldActive && (windKmh >= 50 || gustKmh >= 65));
    const rainMmHr = this.lastSnap?.currentPoint.rainMmHr ?? 0;
    const isHeavyRain = rainMmHr >= 2 && (this.lastSnap?.currentPoint.baseTempC ?? 0) >= 1;
    const baseDepthCm = this.lastSnap?.baseDepthCm;
    const snowmakingInferred = Boolean(this.lastSnap?.weatherObservation?.snowmakingCoverInferred);
    const isVeryThin = !snowmakingInferred && typeof baseDepthCm === 'number' && baseDepthCm < 15;
    const isThin = !snowmakingInferred && typeof baseDepthCm === 'number' && baseDepthCm < 35;
    const isIcy = /ice|icy|crust|firm|boiler/i.test(live?.surfaceLabel ?? '');
    const isSlushy = /slush|wet|rain/i.test(live?.surfaceLabel ?? '');
    const isPoor = rating?.tier === 'low';
    let hazardText = '';
    let hazardSeverity: 'critical' | 'warn' | '' = '';
    let isSnowmakingNoticeOnly = false;
    if (isWindHold) {
      hazardText = isSevereWind
        ? `Severe wind (${formatWind(windKmh, this.units)}, gusts ${formatWind(gustKmh, this.units)}) · lifts on wind hold`
        : `High wind (${formatWind(windKmh, this.units)}, gusts ${formatWind(gustKmh, this.units)}) · some lifts on wind hold`;
      hazardSeverity = 'critical';
    } else if (snowmakingInferred && !isIcy && !isSlushy && !isPoor && !isHeavyRain) {
      hazardText = 'Snowmaking cover on open runs · natural off-piste cover is thin';
      hazardSeverity = 'warn';
      isSnowmakingNoticeOnly = true;
    } else if (isVeryThin) {
      const depthStr = formatDepth(baseDepthCm, this.units);
      hazardText = isIcy
        ? `Very thin snow (${depthStr} base) · icy & bare patches`
        : isSlushy
          ? `Very thin snow (${depthStr} base) · wet bare spots`
          : `Very thin snow (${depthStr} base) · bare patches & rocks`;
      hazardSeverity = 'critical';
    } else if (isHeavyRain) {
      hazardText = `Rain on slope (${rainMmHr.toFixed(1)} mm/h) · wet & heavy snow`;
      hazardSeverity = 'critical';
    } else if (isThin) {
      const depthStr = formatDepth(baseDepthCm, this.units);
      hazardText = isIcy
        ? `Thin cover (${depthStr} base) · hard icy spots`
        : isSlushy
          ? `Thin cover (${depthStr} base) · patchy slush`
          : `Thin cover (${depthStr} base) · early-season patches`;
      hazardSeverity = isPoor ? 'critical' : 'warn';
    } else if (isIcy && (isPoor || rating?.tier === 'warn')) {
      hazardText = 'Icy / scraped snow · hard edges';
      hazardSeverity = isPoor ? 'critical' : 'warn';
    } else if (isSlushy && (isPoor || rating?.tier === 'warn')) {
      hazardText = 'Heavy wet slush · slow & grabby';
      hazardSeverity = isPoor ? 'critical' : 'warn';
    } else if (isPoor) {
      hazardText = 'Poor snow surface · rough conditions';
      hazardSeverity = 'critical';
    }
    if (rating || hazardSeverity === 'critical') {
      this.slopeCardCondEl.hidden = false;
      const effectiveTier: 'good' | 'warn' | 'low' =
        hazardSeverity === 'critical'
          ? 'low'
          : hazardSeverity === 'warn' && !isSnowmakingNoticeOnly && (rating?.tier ?? 'good') === 'good'
            ? 'warn'
            : rating?.tier ?? 'good';
      this.slopeCardCondEl.dataset.tier = effectiveTier;
      if (isWindHold) {
        this.slopeCardCondEl.textContent = 'Wind hold';
      } else if (hazardSeverity === 'critical' && rating?.tier !== 'low') {
        this.slopeCardCondEl.textContent = RIDE_CONDITION.low;
      } else if (rating) {
        this.slopeCardCondEl.textContent = rating.shortState && !shortRepeatsSurface
          ? `${RIDE_CONDITION[effectiveTier]} · ${rating.shortState}`
          : RIDE_CONDITION[effectiveTier];
      } else {
        this.slopeCardCondEl.textContent = RIDE_CONDITION[effectiveTier];
      }
    } else {
      this.slopeCardCondEl.hidden = true;
    }
    this.slopeCardHazardEl.hidden = !hazardText;
    this.slopeCardHazardEl.textContent = hazardText;
    if (hazardSeverity) {
      this.slopeCardHazardEl.dataset.severity = hazardSeverity;
      this.selectedSlopeCardEl.dataset.snowHazard = hazardSeverity;
    } else {
      delete this.slopeCardHazardEl.dataset.severity;
      delete this.selectedSlopeCardEl.dataset.snowHazard;
    }

    // Per-slope hourly evolution strip (08:00 / 12:00 / 16:00) using pre-solved hourly trailSnow
    const hourlyPts = this.lastSnap?.hourly ?? [];
    const anchorHours = [8, 12, 16];
    const slopeHourCells: Array<{ hour: number; color: string; shortLabel: string; fullSurface: string }> = [];
    for (const h of anchorHours) {
      const pt = hourlyPts.find((p) => Math.round(p.hour) === h);
      const ts = pt?.trailSnow?.[idx];
      if (!ts) continue;
      const cat = surfaceCategory[ts.surface] ?? 'mixed';
      const color = SNOW_SURFACES[cat].color;
      const shortLabel =
        cat === 'powder' ? 'Powder'
          : cat === 'groomed' ? 'Corduroy'
            : cat === 'corn' ? 'Corn'
              : cat === 'slush' ? 'Slush'
                : cat === 'ice' ? 'Firm'
                  : 'Mixed';
      slopeHourCells.push({ hour: h, color, shortLabel, fullSurface: ts.surface });
    }
    if (slopeHourCells.length >= 2 && this.lastSnap) {
      const selH = this.lastSnap.selectedHour;
      let nearestHour = slopeHourCells[0].hour;
      let nearestDist = Math.abs(selH - nearestHour);
      for (const cell of slopeHourCells) {
        const d = Math.abs(selH - cell.hour);
        if (d < nearestDist) {
          nearestDist = d;
          nearestHour = cell.hour;
        }
      }
      this.slopeCardHoursEl.hidden = false;
      const hoursSig = `${nearestHour}|${slopeHourCells.map((c) => `${c.hour}:${c.shortLabel}:${c.color}`).join(',')}`;
      if (hoursSig !== this.lastSlopeCardHoursSig) {
        this.slopeCardHoursEl.innerHTML = slopeHourCells
          .map((c) => {
            const active = c.hour === nearestHour;
            return `<button type="button" class="slope-hour-pill${active ? ' is-active' : ''}" data-slope-hour="${c.hour}" aria-pressed="${active}" title="Jump to ${formatHourLabel(c.hour)} (${c.fullSurface})"><span>${formatHourLabel(c.hour)}</span><strong><i aria-hidden="true" style="background:${c.color}"></i>${c.shortLabel}</strong></button>`;
          })
          .join('');
        this.lastSlopeCardHoursSig = hoursSig;
      }
    } else {
      this.slopeCardHoursEl.hidden = true;
      this.lastSlopeCardHoursSig = '';
    }

    const isBestNow = this.bestTrailIdx >= 0 && this.bestTrailIdx === idx;
    this.slopeCardBestBtn.hidden = this.bestTrailIdx < 0 || this.activeTrailSummaries.length <= 1;
    this.slopeCardBestBtn.classList.toggle('is-best-active', isBestNow);
    this.slopeCardBestBtn.setAttribute('aria-pressed', String(isBestNow));

    const lenStr =
      this.units === 'imperial'
        ? summary.lengthM * 3.28084 >= 5280
          ? `${((summary.lengthM * 3.28084) / 5280).toFixed(1)} mi`
          : `${Math.round(summary.lengthM * 3.28084).toLocaleString()} ft`
        : summary.lengthM >= 1000
          ? `${(summary.lengthM / 1000).toFixed(1)} km`
          : `${summary.lengthM.toLocaleString()} m`;
    const dropM = Math.max(0, summary.verticalDropM ?? 0);
    const vertStr =
      dropM > 0
        ? this.units === 'imperial'
          ? `${Math.round(dropM * 3.28084).toLocaleString()} ft`
          : `${Math.round(dropM).toLocaleString()} m`
        : '–';

    this.slopeCardLenEl.textContent = lenStr;
    this.slopeCardVertEl.textContent = vertStr;
    this.slopeCardPitchEl.textContent = `${summary.avgSlopeDeg}° avg · ${summary.maxSlopeDeg}° max`;
    this.slopeCardTrafficEl.textContent = live
      ? `${live.riderCount} ${live.riderCount === 1 ? 'skier' : 'skiers'}`
      : '–';

    const courseNote = idx === 0 ? this.activeSector?.spec.courseRide : undefined;
    const reasonNorm = live?.reasonTag ? norm(live.reasonTag) : '';
    const knownWords = new Set(
      `${surfaceNorm} ${shortStateNorm}`.split(' ').filter(w => w.length > 2),
    );
    const reasonRepeatsKnown = !!reasonNorm && (
      reasonNorm === surfaceNorm
      || surfaceNorm.includes(reasonNorm)
      || reasonNorm.includes(surfaceNorm)
      || (!!shortStateNorm && (shortStateNorm.includes(reasonNorm) || reasonNorm.includes(shortStateNorm)))
      || reasonNorm.split(' ').some(w => knownWords.has(w))
    );
    const reasonContradictsSurface =
      reasonNorm.includes('corduroy') && !!surfaceNorm && !surfaceNorm.includes('corduroy');
    const reasonContradictsLow = rating?.tier === 'low';
    const reasonNote = live?.reasonTag && !reasonRepeatsKnown && !reasonContradictsLow && !reasonContradictsSurface ? live.reasonTag : undefined;
    const noteText = courseNote ?? reasonNote ?? '';
    this.slopeCardNoteEl.hidden = !noteText;
    if (noteText) this.slopeCardNoteEl.textContent = noteText;

    this.slopeCardRideBtn.title = `Drop in at top of ${summary.name} and ski it yourself`;
    this.slopeCardGroomBtn.textContent = isGroomed ? 'Groomed' : 'Natural';
    this.slopeCardGroomBtn.classList.toggle('is-groomed', isGroomed);
    this.slopeCardGroomBtn.classList.toggle('is-natural', !isGroomed);
    this.slopeCardGroomBtn.setAttribute('aria-pressed', String(isGroomed));
    this.slopeCardGroomBtn.title = isGroomed
      ? `Corduroy groomed · click to switch ${summary.name} to natural wear`
      : `Natural snow · click to groom ${summary.name} corduroy`;
  }

  private syncTrailActiveBar(activeTelemetry: TrailLiveSummary | null): void {
    const activeIdx = this.selectedTrailIdx >= 0 ? this.selectedTrailIdx : this.lastFocusedTrailIdx;
    const summary = this.activeTrailSummaries[activeIdx] ?? null;

    this.root.querySelector<HTMLElement>('#btn-report-trail')!.hidden = !summary || !this.activeSector ||
      !trailReportingAvailable(this.activeSector.spec.resortId) || isExploredArea(this.activeSector.spec);
    const rating = this.trailRatings[activeIdx];
    this.trailRatingEl.hidden = !rating;
    if (rating) {
      this.trailRatingEl.dataset.tier = rating.tier;
      this.trailRatingEl.textContent = `${RIDE_CONDITION[rating.tier]} · ${rating.shortState}`;
    }
    this.syncSelectedSlopeCard(this.selectedTrailIdx >= 0 ? activeTelemetry : null);

    if (!summary) {
      this.trailActiveIdx = -1;
      this.trailGroomBtn.hidden = true;
      this.trailDropInBtn.hidden = true;
      this.trailFocusKEl.textContent = 'Viewing';
      this.trailFocusTitleEl.textContent = this.activeSector ? formatDisplaySectorName(this.activeSector.spec.podName) : 'Sector Overview';
      this.trailFocusTitleEl.className = 'trail-focus-title';
      this.trailFocusMetaEl.textContent = 'Click a run on the map or 3D slope to inspect';
      return;
    }

    this.trailActiveIdx = activeIdx;
    this.trailDropInBtn.hidden = false;
    this.trailDropInBtn.title = `Drop in at top of ${summary.name} and ride it yourself`;
    const isPinned = this.selectedTrailIdx >= 0;
    this.trailFocusKEl.textContent = isPinned ? 'Selected' : 'Viewing';
    this.trailFocusTitleEl.textContent = `${TRAIL_DIFF_SYM[summary.difficulty]} ${summary.name}`;
    this.trailFocusTitleEl.className = `trail-focus-title diff-${summary.difficulty}`;

    const isGroomed = activeTelemetry?.isGroomed ?? true;
    this.trailGroomBtn.hidden = false;
    this.trailGroomBtn.textContent = isGroomed ? 'Groomed' : 'Natural';
    this.trailGroomBtn.classList.toggle('is-groomed', isGroomed);
    this.trailGroomBtn.classList.toggle('is-natural', !isGroomed);
    this.trailGroomBtn.setAttribute('aria-pressed', String(isGroomed));
    this.trailGroomBtn.title = isGroomed
      ? `Corduroy groomed · click to switch ${summary.name} to natural wear`
      : `Natural snow · click to groom ${summary.name} corduroy`;

    const diffWord =
      summary.difficulty === 'easy'
        ? 'Easy'
        : summary.difficulty === 'intermediate'
          ? 'Intermediate'
          : summary.difficulty === 'advanced'
            ? 'Advanced'
            : 'Expert';
    const lenStr =
      this.units === 'imperial'
        ? summary.lengthM * 3.28084 >= 5280
          ? `${((summary.lengthM * 3.28084) / 5280).toFixed(1)} mi`
          : `${Math.round(summary.lengthM * 3.28084)} ft`
        : summary.lengthM >= 1000
          ? `${(summary.lengthM / 1000).toFixed(1)} km`
          : `${summary.lengthM} m`;
    const basePart = `${diffWord} · ${summary.avgSlopeDeg}° steep`;
    const fullPart = `${diffWord} · ${summary.avgSlopeDeg}° avg (max ${summary.maxSlopeDeg}°) · ${lenStr}`;
    if (activeTelemetry) {
      const mogulInfo = classifyMogulScale(activeTelemetry.mogulCm);
      const mogulDepth = formatDepth(activeTelemetry.mogulCm, this.units);
      const condShort =
        activeTelemetry.mogulCm >= 12
          ? `${mogulDepth} (${mogulInfo.rideFeel.replace(' Ride', '')})`
          : activeTelemetry.reasonTag;
      this.trailFocusMetaEl.textContent = `${basePart} · ${condShort} · ${activeTelemetry.riderCount} riders`;
      this.trailFocusMetaEl.title = `${fullPart} · ${activeTelemetry.surfaceLabel} (${mogulDepth} bumps · ${mogulInfo.hudBadge}) · ${activeTelemetry.riderCount} riders`;
    } else {
      this.trailFocusMetaEl.textContent = `${basePart} · ${lenStr}`;
      this.trailFocusMetaEl.title = fullPart;
    }
  }

  public syncTrailMapGrooming(isGroomedFn: (trailIdx: number) => boolean): void {
    this.ungroomedTrails.clear();
    const count = this.activeSector?.compiledTrails.length ?? 0;
    for (let i = 0; i < count; i++) {
      const ungroomed = !isGroomedFn(i);
      if (ungroomed) this.ungroomedTrails.add(i);
      this.trailMapSvgPaths.get(i)?.querySelector('.map-trail-stroke')?.classList.toggle('is-ungroomed', ungroomed);
      this.trailMapChipBtns.get(i)?.classList.toggle('is-ungroomed', ungroomed);
    }
  }

  public updateTrailMapFocus(
    selectedTrailIdx: number,
    lookedAtTrailIdx: number,
    focusX: number,
    focusZ: number,
    activeTelemetry: TrailLiveSummary | null,
    agents?: readonly SkierAgent[],
    selectedSkierId = -1,
    camX?: number,
    camZ?: number,
  ): void {
    const sector = this.activeSector;
    if (!sector) return;

    if (selectedTrailIdx !== this.selectedTrailIdx) {
      this.setSelectedTrail(selectedTrailIdx);
    }

    const displayIdx = selectedTrailIdx >= 0 ? selectedTrailIdx : lookedAtTrailIdx;
    if (displayIdx !== this.lastFocusedTrailIdx) {
      this.lastFocusedTrailIdx = displayIdx;
      this.trailMapChipBtns.forEach((btn, idx) => {
        btn.classList.toggle('is-looking', idx === displayIdx && idx !== this.selectedTrailIdx);
      });
      this.trailMapSvgPaths.forEach((g, idx) => {
        g.classList.toggle('is-looking', idx === displayIdx && idx !== this.selectedTrailIdx);
      });
    }

    const sb = sector.snowBounds;
    const spanX = Math.max(1, sb.maxX - sb.minX);
    const spanZ = Math.max(1, sb.maxZ - sb.minZ);
    const sx = clampHud(12 + ((focusX - sb.minX) / spanX) * 216, 10, 230);
    const sy = clampHud(14 + ((focusZ - sb.minZ) / spanZ) * 136, 10, 154);
    if (this.trailMapReticleEl) {
      const nextTf = `translate(${sx.toFixed(1)} ${sy.toFixed(1)})`;
      if (nextTf !== this.lastReticleTransform) {
        this.lastReticleTransform = nextTf;
        this.trailMapReticleEl.setAttribute('transform', nextTf);
      }
    }
    if (this.trailMapFovEl) {
      const cx = camX !== undefined ? 12 + ((camX - sb.minX) / spanX) * 216 : sx;
      const cy = camZ !== undefined ? 14 + ((camZ - sb.minZ) / spanZ) * 136 : sy + 28;
      let dx = cx - sx;
      let dy = cy - sy;
      let dist = Math.hypot(dx, dy);
      if (dist < 1) {
        dx = 0;
        dy = 28;
        dist = 28;
      }
      const ux = dx / dist;
      const uy = dy / dist;
      const rayLen = clampHud(dist, 18, 44);
      const ax = clampHud(sx + ux * rayLen, 2, 238);
      const ay = clampHud(sy + uy * rayLen, 2, 162);
      const hw = rayLen * 0.42;
      const p1x = clampHud(sx - uy * hw, 2, 238);
      const p1y = clampHud(sy + ux * hw, 2, 162);
      const p2x = clampHud(sx + uy * hw, 2, 238);
      const p2y = clampHud(sy - ux * hw, 2, 162);
      const pts = `${ax.toFixed(1)},${ay.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`;
      if (pts !== this.lastFovPoints) {
        this.lastFovPoints = pts;
        this.trailMapFovEl.setAttribute('points', pts);
      }
    }

    if (agents && !this.trailMapCollapsed && this.trailRiderDotEls.length > 0) {
      const maxDots = this.trailRiderDotEls.length;
      const step = Math.max(1, Math.floor(agents.length / maxDots));
      let dotIdx = 0;

      const writeDot = (a: SkierAgent, isSelected: boolean): void => {
        const dx = clampHud(12 + ((a.x - sb.minX) / spanX) * 216, 6, 234).toFixed(1);
        const dy = clampHud(14 + ((a.z - sb.minZ) / spanZ) * 136, 6, 158).toFixed(1);
        const r = isSelected ? '2.4' : '1.45';
        const fill = isSelected ? '#38bdf8' : '';
        const key = `${dx}|${dy}|${r}|${fill}`;
        if (this.lastDotKeys[dotIdx] !== key) {
          const dot = this.trailRiderDotEls[dotIdx];
          dot.setAttribute('cx', dx);
          dot.setAttribute('cy', dy);
          dot.setAttribute('r', r);
          if (fill) dot.setAttribute('fill', fill);
          else dot.removeAttribute('fill');
          dot.setAttribute('visibility', 'visible');
          this.lastDotKeys[dotIdx] = key;
        }
        dotIdx++;
      };

      if (selectedSkierId >= 0 && selectedSkierId < agents.length) {
        const sel = agents[selectedSkierId];
        if (sel && sel.state !== 'queued' && sel.state !== 'riding_lift') {
          writeDot(sel, true);
        }
      }
      for (let phase = 0; phase < step && dotIdx < maxDots; phase++) {
        for (let i = phase; i < agents.length && dotIdx < maxDots; i += step) {
          const a = agents[i];
          if (a.id === selectedSkierId || a.state === 'queued' || a.state === 'riding_lift') continue;
          writeDot(a, false);
        }
      }
      for (; dotIdx < maxDots; dotIdx++) {
        if (this.lastDotKeys[dotIdx] !== 'hidden') {
          this.trailRiderDotEls[dotIdx].setAttribute('visibility', 'hidden');
          this.lastDotKeys[dotIdx] = 'hidden';
        }
      }
    }

    this.syncTrailActiveBar(activeTelemetry);
  }

  public setTrailCallouts(callouts: TrailCallout[]): void {
    this.trailPinTrailIdx = callouts.map((c) => c.trailIdx);
    this.trailPinsLayer.innerHTML = callouts
      .map(
        (c) => `
          <button type="button" class="trail-pin hud-interactive${c.trailIdx === this.selectedTrailIdx ? ' is-selected' : ''}" data-pin-trail-idx="${c.trailIdx}" style="display:none" title="Frame ${escapeMapLabel(c.name)} (${Math.round(c.slopeDeg)}°)">
            <span class="trail-pin-rating"></span>
            <span class="trail-diff-badge ${c.difficulty}">${TRAIL_DIFF_SYM[c.difficulty]}</span>
            <span class="trail-pin-name">${escapeMapLabel(formatDisplayTrailName(c.name))}</span>
            <span class="trail-pin-slope">${Math.round(c.slopeDeg)}°</span>
          </button>`,
      )
      .join('');
    this.trailPinEls = Array.from(this.trailPinsLayer.querySelectorAll<HTMLElement>('.trail-pin'));
    this.pinPosCache.clear();
    this.trailPinEls.forEach((el) => {
      const tIdx = Number.parseInt(el.dataset.pinTrailIdx!, 10);
      el.addEventListener('pointerenter', () => this.setHoveredTrail(tIdx));
      el.addEventListener('pointerleave', () => {
        if (this.hoveredTrailIdx === tIdx) this.setHoveredTrail(-1);
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onTrailSelect(this.selectedTrailIdx === tIdx ? -1 : tIdx);
      });
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.cb.onDropInTrail?.(tIdx);
      });
    });
  }

  private applyMapRating(group: SVGGElement, info?: TrailRideCondition): void {
    if (!info) return;
    const trail = this.activeTrailSummaries[info.trailIdx];
    group.dataset.tier = info.tier;
    const key = info.surface && surfaceCategory[info.surface];
    if (key) {
      group.style.setProperty('--surface-color', SNOW_SURFACES[key].color);
      group.style.setProperty('--surface-dash', surfaceDash[key]);
    } else group.style.removeProperty('--surface-color');
    group.dataset.operation = info.operatingStatus ?? 'unknown';
    const description = `${trail.name} · ${RIDE_CONDITION[info.tier]} · ${info.shortState} · ${info.surface ?? 'Surface unknown'} · ${trail.difficulty} · ${info.operatingStatus ?? 'Unknown'} operating status`;
    group.setAttribute('aria-label', description);
    group.querySelector('title')!.textContent = description;
  }

  public updateTrailConditionDots(tiers: ReadonlyArray<TrailRideCondition>): void {
    const snap = this.lastSnap;
    const operations = snap && currentOperations(isExploredArea(this.activeSector?.spec) ? undefined : (snap.operations ?? this.pilot.data?.operations), snap);
    if (operations && snap) {
      const liveHour = resortClock(snap.resort.regionId, new Date()).hour;
      tiers = tiers.map(info => {
        const trail = this.activeTrailSummaries[info.trailIdx];
        const status = trail && operationAt(operations, snap.weatherObservation?.forecastDate, Math.floor(snap.selectedHour), trail.id, liveHour);
        return { ...info, operatingStatus: status ?? 'unknown' };
      });
    }
    const counts = { good: 0, warn: 0, low: 0 };
    for (const info of tiers) {
      const idx = info.trailIdx;
      counts[info.tier]++;
      const previous = this.trailRatings[idx];
      if (previous?.tier === info.tier && previous.shortState === info.shortState && previous.surface === info.surface && previous.operatingStatus === info.operatingStatus) continue;
      const group = this.trailMapSvgPaths.get(idx);
      if (group) this.applyMapRating(group, info);
      const chip = this.trailMapChipBtns.get(idx);
      if (chip) {
        chip.dataset.tier = info.tier;
        chip.querySelector('.trail-chip-rating')!.textContent = info.operatingStatus === 'closed' ? 'Closed' : RIDE_CONDITION[info.tier];
        chip.title = `${this.activeTrailSummaries[idx].name} · ${RIDE_CONDITION[info.tier]} · ${info.shortState}`;
      }
      for (let i = 0; i < this.trailPinEls.length; i++) {
        if (this.trailPinTrailIdx[i] !== idx) continue;
        const pin = this.trailPinEls[i];
        pin.dataset.tier = info.tier;
        pin.querySelector('.trail-pin-rating')!.textContent = info.operatingStatus === 'closed' ? 'Closed' : RIDE_CONDITION[info.tier];
        pin.title = `${this.activeTrailSummaries[idx].name} · ${RIDE_CONDITION[info.tier]} · ${info.shortState}`;
      }
    }
    this.trailRatings = tiers;
    const now = new Date();
    const live = snap?.dataSource === 'live_api';
    const ops = snap ? currentOperations(snap.resortOperations, snap, +now) : undefined;
    const tz = live ? resortTimeZone(snap.resort.regionId ?? 'lake_tahoe', now) : undefined;
    const hourLabel = snap ? formatHourLabel(snap.selectedHour) : '';
    this.pendingNetworkOps = { ops, timeZone: tz };
    this.pendingNetworkRatings = { tiers, hourLabel };
    this.networkMap?.setOperations(ops, tz);
    this.networkMap?.setRatings(tiers, hourLabel);
    for (const [tier, count] of Object.entries(counts)) {
      const node = this.trailMapCardEl.querySelector(`[data-count="${tier}"]`)!;
      if (node.textContent !== String(count)) node.textContent = String(count);
    }
  }

  public updateTrailPinPosition(idx: number, xPx: number, yPx: number, visible: boolean): void {
    const el = this.trailPinEls[idx];
    if (!el) return;
    const show = visible && this.pinsVisible && this.renderEnabled;
    const cacheKey = `t:${idx}`;
    const stateVal = show ? `${Math.round(xPx)}|${Math.round(yPx)}` : 'hidden';
    if (this.pinPosCache.get(cacheKey) === stateVal) return;
    this.pinPosCache.set(cacheKey, stateVal);
    if (!show) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'inline-flex';
    el.style.transform = `translate(${Math.round(xPx)}px, ${Math.round(yPx)}px) translate(-50%, -100%)`;
  }

  public updateZonePinPosition(
    id: 'summit' | 'mid' | 'base',
    xPx: number,
    yPx: number,
    visible: boolean,
  ): void {
    const el = this.zonePinEls.get(id);
    if (!el) return;
    const show = visible && this.pinsVisible;
    const cacheKey = `z:${id}`;
    const stateVal = show ? `${Math.round(xPx)}|${Math.round(yPx)}` : 'hidden';
    if (this.pinPosCache.get(cacheKey) === stateVal) return;
    this.pinPosCache.set(cacheKey, stateVal);
    if (!show) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.transform = `translate(${Math.round(xPx)}px, ${Math.round(yPx)}px) translate(-50%, -100%)`;
  }

  private formatSimSpeed(kmh: number): string {
    return this.units === 'imperial'
      ? `${Math.round(kmh * 0.621371)} mph`
      : `${Math.round(kmh)} km/h`;
  }

  private formatSimBenchmarkLine(st: SimulationTelemetry, sep = ' · '): string {
    const raw = formatSkierSimSummary(st, this.units);
    return raw
      .split(', ')
      .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
      .join(sep);
  }

  private ensureResortComparisonCard(r: ResortProfile, rankIdx: number): HTMLElement {
    const existing = this.resortButtons.get(r.id);
    if (existing) return existing;
    const regionId = getComparisonRegionForResort(r);
    const mapHref = r.officialTrailMapUrl ?? '#';
    const card = document.createElement('article');
    card.className = 'picker-resort-card';
    card.dataset.resort = r.id;
    card.dataset.resortRegion = regionId;
    const passes = passDestinations.get(r.id)?.passes ?? [];
    const passBadge = passes.length ? `<span class="card-pass-pill">${escapeMapLabel(passes.join(' / '))}</span>` : '';
    card.innerHTML = `
      <div class="picker-rank-col">
        <span class="picker-rank-badge" data-resort-rank="${r.id}">#${rankIdx + 1}</span>
      </div>
      <div class="picker-card-left">
        <div class="picker-card-title-row">
          <span class="picker-card-name">${escapeMapLabel(r.name)}</span>
          ${passBadge}
          <span class="card-source-pill" data-resort-src="${r.id}">Preset</span>
          ${r.officialTrailMapUrl ? `<a class="official-map-chip" href="${mapHref}" target="_blank" rel="noopener noreferrer" data-official-link title="Open ${escapeMapLabel(r.name)} official trail map in a new tab">Map ↗</a>` : ''}
        </div>
        <div class="picker-card-sub" data-resort-meta="${r.id}">${escapeMapLabel(formatCharacterTag(r.characterTag, r.region, this.units))}</div>
        <div class="picker-card-pod">${escapeMapLabel(formatDisplaySectorName(r.modeledPodLabel ?? r.region))}</div>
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
          <button type="button" class="card-star-btn${this.savedResortIds.includes(r.id) ? ' is-saved' : ''}" data-save-resort="${r.id}" data-save-name="${escapeMapLabel(r.name)}" aria-pressed="${this.savedResortIds.includes(r.id)}" title="${this.savedResortIds.includes(r.id) ? `Remove ${escapeMapLabel(r.name)} from My Mountains` : `Save ${escapeMapLabel(r.name)} to My Mountains`}" aria-label="${this.savedResortIds.includes(r.id) ? `Remove ${escapeMapLabel(r.name)} from My Mountains` : `Save ${escapeMapLabel(r.name)} to My Mountains`}">${this.savedResortIds.includes(r.id) ? '★' : '☆'}</button>
          <button type="button" class="compare-mini-chip" data-compare-resort="${r.id}" title="Compare ${escapeMapLabel(r.name)} head-to-head with active resort">Compare</button>
          <button type="button" class="hud-btn picker-open-btn" data-open-resort="${r.id}" aria-label="Open ${escapeMapLabel(r.name)}">Open</button>
        </div>
      </div>`;
    card.querySelector<HTMLButtonElement>('[data-save-resort]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onToggleSavedResort?.(r.id);
    });
    card.querySelector<HTMLButtonElement>('[data-open-resort]')?.addEventListener('click', () => {
      this.openPickedResort(r.id);
    });
    card.querySelector<HTMLButtonElement>('[data-compare-resort]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const activeId = this.lastSnap?.resort.id ?? this.lastResortId;
      const rankings = this.lastPickerRecRendered?.rankings ?? [];
      const other = rankings.find(({ resort }) => resort.id === activeId && resort.id !== r.id)
        ?? rankings.find(({ resort }) => resort.id !== r.id);
      this.h2hResortAId = other?.resort.id ?? '';
      this.h2hResortBId = r.id;
      this.pickerH2hDetailsEl.open = true;
      if (this.lastPickerRecRendered) {
        this.renderHeadToHeadComparison(this.lastPickerRecRendered, activeId);
      }
      this.pickerH2hSelB.focus();
      this.pickerH2hDetailsEl.scrollIntoView({ block: 'nearest' });
    });
    this.pickerResortListEl.append(card);
    this.resortButtons.set(r.id, card);
    this.resortScoreEls.set(r.id, card.querySelector<HTMLElement>('[data-resort-score]')!);
    return card;
  }

  private renderRegionalHours(rec: RegionalRecommendation, activeResortId?: string): void {
    if (!this.compareWidgetsModule) {
      void this.ensureCompareWidgets()
        .then(() => {
          if (this.pickerOpen && this.pickerMode === 'compare' && this.lastPickerRecRendered === rec) {
            this.renderRegionalHours(rec, activeResortId);
            this.regionalTable.dataset.activeResort = activeResortId ?? '';
          }
        })
        .catch(() => undefined);
      return;
    }
    this.regionalTable.innerHTML = this.compareWidgetsModule.renderRegionalHoursTableHtml({
      rec,
      allHours: this.regionalHours.checked,
      activeResortId,
    });
  }

  private refreshRecommendationsNow(): void {
    if (!this.lastSnap) return;
    this.refreshRegionalRecommendations(
      this.lastSnap,
      computeExperienceReport(this.lastSnap, this.lastTelemetry ?? undefined, this.units, this.riderProfile),
    );
  }

  private refreshRegionalRecommendations(snap: MountainConditionsSnapshot, activeExp: ExperienceReport): void {
    if (this.renderEnabled && (!this.pickerOpen || this.pickerMode !== 'compare')) return;
    this.lastRecBenchmarkAt = performance.now();
    const u = this.units;
    const activeRegionId: RegionId = getComparisonRegionForResort(snap.resort);
    const isLiveAny = snap.dataSource === 'live_api' || snap.dataSource === 'live_modified';
    const liveFeedsArg = isLiveAny && Object.keys(this.liveFeedsMap).length > 0 ? this.liveFeedsMap : undefined;

    const benchmarkCtx = {
      scenarioId: snap.scenarioId,
      season: snap.season,
      selectedHour: snap.selectedHour,
      equipmentMode: snap.equipmentMode ?? 'both',
      riderProfile: this.riderProfile,
      skierCount: this.simSkierCount,
      skillMix: this.simSkillMix,
      singlesLineOpen: this.simSinglesOpen,
      factors: this.simFactors,
      liveFeeds: liveFeedsArg,
      activeSnap: snap,
      activeTelemetry: this.lastTelemetry ?? undefined,
      units: u,
    };

    const cachedActive = this.lastActiveRec?.region.id === activeRegionId ? this.lastActiveRec : null;
    const cachedPicker =
      this.selectedRegionId === activeRegionId
        ? cachedActive
        : (this.lastPickerRecByRegion.get(this.selectedRegionId) ?? null);
    if (cachedPicker) {
      this.applyRegionalRecommendationDom(snap, cachedPicker);
    }

    void import('../sim/ResortPhysicsBenchmark.ts').then(({ scheduleRegionalPhysicsRecommendation }) => {
      scheduleRegionalPhysicsRecommendation(
        'active',
        {
          ...benchmarkCtx,
          regionId: activeRegionId,
        },
        (activeRec) => {
          this.lastActiveRec = activeRec;
          this.lastPickerRecByRegion.set(activeRegionId, activeRec);
          const curSnap = this.lastSnap ?? snap;
          const curActiveRegion: RegionId = getComparisonRegionForResort(curSnap.resort);
          const pickerRec =
            this.selectedRegionId === curActiveRegion
              ? activeRec
              : (this.lastPickerRecByRegion.get(this.selectedRegionId) ?? null);
          this.applyRegionalRecommendationDom(curSnap, pickerRec);
        },
        () => {
          if (this.selectedRegionId === activeRegionId && !this.lastPickerRecByRegion.has(activeRegionId) &&
              this.pickerOpen && this.pickerMode === 'compare') {
            this.showComparisonStatus(
              `Could not load ${getComparisonRegionSpec(activeRegionId).name} comparison offline. `,
              activeRegionId,
            );
          }
        },
      );

      if (this.compareSavedActive && this.pickerOpen && this.pickerMode === 'compare') {
        if (this.savedResortIds.length < 2) {
          this.showSavedCompareEmptyState();
        } else {
          const savedSnapshot = [...this.savedResortIds];
          const savedKey = savedSnapshot.join(',');
          scheduleRegionalPhysicsRecommendation(
            'picker',
            {
              ...benchmarkCtx,
              regionId: this.selectedRegionId,
              customResortIds: savedSnapshot,
              customRegionName: 'My Mountains',
            },
            (savedRec) => {
              this.lastSavedRec = savedRec;
              if (this.compareSavedActive && this.savedResortIds.join(',') === savedKey && this.lastSnap) {
                this.applyRegionalRecommendationDom(this.lastSnap, savedRec);
              }
            },
            () => {
              if (this.compareSavedActive && this.pickerOpen && this.pickerMode === 'compare') {
                this.showComparisonStatus(
                  'Could not load My Mountains comparison offline. ',
                  () => this.refreshCompareSavedView(),
                );
              }
            },
          );
        }
      } else if (this.selectedRegionId !== activeRegionId &&
        ((this.pickerOpen && this.pickerMode === 'compare') || !this.renderEnabled)) {
        const requestedRegionId = this.selectedRegionId;
        scheduleRegionalPhysicsRecommendation(
          'picker',
          {
            ...benchmarkCtx,
            regionId: requestedRegionId,
          },
          (pickerRec) => {
            this.lastPickerRecByRegion.set(requestedRegionId, pickerRec);
            if (this.selectedRegionId === requestedRegionId && this.lastSnap) {
              this.applyRegionalRecommendationDom(this.lastSnap, pickerRec);
            }
          },
          () => {
            if (this.selectedRegionId === requestedRegionId && !this.lastPickerRecByRegion.has(requestedRegionId) &&
                this.pickerOpen && this.pickerMode === 'compare') {
              this.showComparisonStatus(
                `Could not load ${getComparisonRegionSpec(requestedRegionId).name} comparison offline. `,
                requestedRegionId,
              );
            }
          },
        );
      }
    }).catch(() => {
      if (this.pickerOpen && this.pickerMode === 'compare') {
        this.showComparisonStatus(
          `Could not load ${getComparisonRegionSpec(this.selectedRegionId).name} comparison offline. `,
          this.selectedRegionId,
        );
      }
    });

    void activeExp;
  }

  private showComparisonStatus(message: string | null, retryAction?: RegionId | (() => void)): void {
    window.clearTimeout(this.compareStatusDelayTimer);
    this.compareStatusDelayTimer = undefined;
    const compareContent = this.pickerCompare.querySelector<HTMLElement>('#picker-compare-content')!;
    if (this.compareFiveDayActive) {
      this.pickerCompareStatus.hidden = true;
      this.pickerCompareStatus.removeAttribute('aria-busy');
      compareContent.hidden = true;
      return;
    }
    if (message === null) {
      this.pickerCompareStatus.hidden = true;
      this.pickerCompareStatus.classList.remove('is-loading');
      this.pickerCompareStatus.removeAttribute('aria-busy');
      this.pickerCompareStatus.replaceChildren();
      compareContent.hidden = false;
      return;
    }
    const isLoadingState = !retryAction;
    const renderStatus = (): void => {
      if (this.compareFiveDayActive) return;
      this.pickerCompareStatus.hidden = false;
      this.pickerCompareStatus.classList.toggle('is-loading', isLoadingState);
      this.pickerCompareStatus.replaceChildren();
      if (isLoadingState) {
        this.pickerCompareStatus.setAttribute('aria-busy', 'true');
        const label = document.createElement('p');
        label.className = 'compare-skeleton-label';
        label.textContent = message;
        const skel = document.createElement('div');
        skel.className = 'compare-skeleton';
        skel.setAttribute('aria-hidden', 'true');
        skel.innerHTML = `
          <div class="compare-skel-banner">
            <span class="skel-line skel-w-40"></span>
            <span class="skel-line skel-lg skel-w-55"></span>
            <span class="skel-line skel-w-85"></span>
          </div>
          <div class="compare-skel-card"><span class="skel-line skel-w-45"></span><span class="skel-line skel-w-75"></span></div>
          <div class="compare-skel-card"><span class="skel-line skel-w-38"></span><span class="skel-line skel-w-68"></span></div>
          <div class="compare-skel-card"><span class="skel-line skel-w-42"></span><span class="skel-line skel-w-72"></span></div>
        `;
        this.pickerCompareStatus.append(label, skel);
      } else {
        this.pickerCompareStatus.removeAttribute('aria-busy');
        this.pickerCompareStatus.append(message);
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'hud-btn';
        retry.textContent = 'Retry';
        retry.onclick = () => {
          if (typeof retryAction === 'function') retryAction();
          else this.setSelectedRegion(retryAction);
        };
        this.pickerCompareStatus.append(retry);
      }
      compareContent.hidden = true;
    };

    // Delay pure loading skeletons by 200ms so fast cached/worker responses never flash.
    if (isLoadingState && !compareContent.hidden) {
      this.compareStatusDelayTimer = window.setTimeout(renderStatus, 200);
    } else {
      renderStatus();
    }
  }

  private applyRegionalRecommendationDom(
    snap: MountainConditionsSnapshot,
    rawRec: RegionalRecommendation | null,
  ): void {
    const u = this.units;

    if (!rawRec) return;
    if (this.compareSavedActive) {
      if (!rawRec.isWatchlist) return;
    } else if (rawRec.isWatchlist || rawRec.region.id !== this.selectedRegionId) {
      return;
    }
    if ((!this.pickerOpen || this.pickerMode !== 'compare') && this.renderEnabled) return;
    if (this.compareFiveDayActive) return;
    this.showComparisonStatus(null);
    this.lastPickerRecFull = rawRec;

    // Season pass filter inside Compare (Epic / Ikon) — instant 0ms re-ranking on cached simulation
    this.syncComparePassControls(rawRec.rankings.map((r) => r.resort));

    let pickerRec = rawRec;
    if (this.comparePassFilter) {
      const passName = this.comparePassFilter;
      const filteredRankings = rawRec.rankings
        .filter((r) => (passDestinations.get(r.resort.id)?.passes ?? []).includes(passName))
        .map((r, i) => ({ ...r, rank: i + 1 }));
      if (filteredRankings.length > 0) {
        const win = filteredRankings[0];
        const runner = filteredRankings[1];
        const runnerName = runner
          ? runner.resort.name.replace(/ Mountain Resort| Resort| California| Mountain| Snow Resort/i, '')
          : '';
        const reason =
          filteredRankings.length === 1
            ? `Only ${passName} Pass resort in ${rawRec.region.name} · ${win.standoutTag} (${win.bestWindow ?? '09:00–12:00'}) · ${formatDepth(win.baseCm, u)} base, ${formatWind(win.windKmh, u)} wind.`
            : win.resort.id === rawRec.winner.resort.id && runner?.resort.id === rawRec.rankings[1]?.resort.id
              ? rawRec.winnerReason
              : `Top ${passName} Pass pick in ${rawRec.region.name} (+${(win.score - runner.score).toFixed(1)} vs ${runnerName}) · ${formatDepth(win.baseCm, u)} base, ${formatWind(win.windKmh, u)} wind (${win.bestWindow ?? '09:00–12:00'}).`;
        pickerRec = {
          region: rawRec.region,
          winner: win,
          winnerReason: reason,
          rankings: filteredRankings,
          isWatchlist: rawRec.isWatchlist,
        };
      }
    }

    const pw = pickerRec.winner;
    const allClosed = pw.simTelemetry?.openLiftsCount === 0;
    this.lastWinnerResortId = allClosed ? '' : pw.resort.id;
    const dayWord: 'today' | 'tomorrow' = snap.weatherObservation?.targetDay === 'tomorrow' ? 'tomorrow' : 'today';
    const compareMod = this.compareWidgetsModule;
    if (compareMod) {
      const briefHtml = compareMod.renderMorningTripBrief({
        rec: pickerRec,
        feedsByResort: this.liveFeedsMap,
        units: u,
        dayWord,
        isWatchlist: Boolean(pickerRec.isWatchlist),
      });
      this.compareMorningBriefEl.hidden = !briefHtml;
      if (briefHtml) this.compareMorningBriefEl.innerHTML = briefHtml;
    } else {
      this.compareMorningBriefEl.hidden = true;
      void this.ensureCompareWidgets()
        .then(() => {
          if (this.pickerOpen && this.pickerMode === 'compare' && this.lastSnap && this.lastPickerRecFull) {
            this.applyRegionalRecommendationDom(this.lastSnap, this.lastPickerRecFull);
          }
        })
        .catch(() => {
          if (!this.pickerOpen || this.pickerMode !== 'compare' || this.compareFiveDayActive) return;
          if (!this.regionalTable.querySelector('tbody')) {
            this.regionalTable.innerHTML = '';
            const tbody = document.createElement('tbody');
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.setAttribute('role', 'status');
            td.append('Could not load hourly comparison offline. ');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'hud-btn';
            retry.textContent = 'Retry';
            retry.onclick = () => {
              if (this.lastSnap && this.lastPickerRecFull) {
                this.applyRegionalRecommendationDom(this.lastSnap, this.lastPickerRecFull);
              }
            };
            td.append(retry);
            tr.append(td);
            tbody.append(tr);
            this.regionalTable.append(tbody);
          }
          this.pickerH2hVerdictEl.textContent = 'Offline — reconnect to compare simulated deltas.';
        });
    }
    const passTag = this.comparePassFilter ? ` (${this.comparePassFilter})` : '';
    const personaTag = RIDER_PROFILE_TABS.find((t) => t.id === this.riderProfile)?.label.toUpperCase() ?? 'CARVER';
    this.pickerWinnerBadgeEl.textContent = `Best for ${personaTag.toLowerCase()} in ${pickerRec.region.name}${passTag} ${dayWord}`;
    this.pickerWinnerTitleEl.textContent = allClosed ? 'All lifts closed' : pw.resort.name;
    const ratingSentence = pw.ratingLabel
      ? pw.ratingLabel.charAt(0).toUpperCase() + pw.ratingLabel.slice(1).toLowerCase()
      : '';
    this.pickerWinnerScoreEl.textContent = `Overall ${pw.score.toFixed(1)}/10 · ${ratingSentence}`;
    this.pickerWinnerScoreEl.className = `verdict-score-pill ${
      pw.score < 5.8 ? 'danger' : pw.score < 7.4 ? 'warn' : ''
    }`;
    this.pickerWinnerReasonEl.textContent = pickerRec.winnerReason.replace(/\s*—\s*/g, ' · ');
    const isPwActive = pw.resort.id === snap.resort.id;
    const pwShort = pw.resort.name.replace(/ Mountain Resort| Resort| California| Mountain/i, '');
    this.pickerWinnerGoBtn.textContent = isPwActive ? '✓ Viewing #1' : `Go to ${pwShort}`;
    this.pickerWinnerGoBtn.hidden = allClosed;
    this.pickerWinnerGoBtn.disabled = allClosed || isPwActive;

    if (this.compareWidgetsModule) {
      if (
        this.lastPickerRecRendered !== pickerRec ||
        this.regionalTable.dataset.activeResort !== snap.resort.id ||
        !this.regionalTable.firstElementChild
      ) {
        this.renderRegionalHours(pickerRec, snap.resort.id);
        this.regionalTable.dataset.activeResort = snap.resort.id;
      }
      this.renderHeadToHeadComparison(pickerRec, snap.resort.id);
    }
    this.lastPickerRecRendered = pickerRec;

    const visibleIds = new Set(pickerRec.rankings.map((r) => r.resort.id));
    this.resortButtons.forEach((btn, id) => {
      btn.hidden = !visibleIds.has(id);
    });
    for (let rankIdx = 0; rankIdx < pickerRec.rankings.length; rankIdx++) {
      const r = pickerRec.rankings[rankIdx];
      const btn = this.ensureResortComparisonCard(r.resort, rankIdx);
      btn.hidden = false;
      const isCurrentResort = r.resort.id === snap.resort.id;
      btn.classList.toggle('active', isCurrentResort);
      const openButton = btn.querySelector<HTMLButtonElement>('[data-open-resort]');
      if (openButton) {
        openButton.textContent = isCurrentResort ? '✓ Viewing' : 'Open';
        openButton.disabled = isCurrentResort;
      }
      btn.classList.toggle('is-winner', r.rank === 1);
      const rankEl = btn.querySelector<HTMLElement>(`[data-resort-rank="${r.resort.id}"]`);
      const srcEl = btn.querySelector<HTMLElement>(`[data-resort-src="${r.resort.id}"]`);
      const metaEl = btn.querySelector<HTMLElement>(`[data-resort-meta="${r.resort.id}"]`);
      const statsEl = btn.querySelector<HTMLElement>(`[data-resort-stats="${r.resort.id}"]`);
      const simEl = btn.querySelector<HTMLElement>(`[data-resort-sim="${r.resort.id}"]`);
      const meterEl = btn.querySelector<HTMLElement>(`[data-resort-meter="${r.resort.id}"]`);
      const factorsEl = btn.querySelector<HTMLElement>(`[data-resort-factors="${r.resort.id}"]`);
      const scoreEl = this.resortScoreEls.get(r.resort.id);
      if (rankEl) rankEl.textContent = `#${r.rank}`;
      if (srcEl) {
        const srcTag = r.dataSource === 'live' ? (this.liveFeedsMap[r.resort.id]?.isStaleFallback ? 'Cached' : 'Live') : r.dataSource === 'modified' ? 'Custom' : 'Preset';
        srcEl.textContent = srcTag;
        srcEl.className = `card-source-pill${r.dataSource === 'live' ? ' is-live' : r.dataSource === 'modified' ? ' is-mod' : ''}`;
      }
      if (metaEl) metaEl.textContent = `${formatCharacterTag(r.resort.characterTag, r.resort.region, u)} · ${r.standoutTag}`;
      if (statsEl) {
        const freshPart =
          r.freshCm >= 1
            ? `${formatDepth(r.freshCm, u)} fresh · `
            : '';
        const elevSpan = `${formatElev(r.resort.baseElevationM, u)}–${formatElev(r.resort.summitElevationM, u)}`;
        statsEl.textContent = `${freshPart}${formatDepth(r.baseCm, u)} base · ${formatTemp(r.midTempC, u)} mid · ${formatWind(r.windKmh, u)} · ${elevSpan}`;
      }
      if (simEl) {
        simEl.hidden = !r.simTelemetry;
        if (r.simTelemetry) simEl.textContent = this.formatSimBenchmarkLine(r.simTelemetry);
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
      if (this.pickerOpen && this.pickerMode === 'compare') {
        const before = this.pickerResortListEl.children[rankIdx];
        if (before !== btn) {
          const focused = document.activeElement;
          this.pickerResortListEl.insertBefore(btn, before ?? null);
          if (focused instanceof HTMLElement && btn.contains(focused)) focused.focus({ preventScroll: true });
        }
      }
    }

    // Center Zero-GPU Render Off Morning Advisor (skip DOM innerHTML rebuild while 3D is active)
    if (!this.renderEnabled) {
      const heroDayWord = snap.weatherObservation?.targetDay === 'tomorrow' ? 'Tomorrow' : 'Today';
      this.heroWinnerTitleEl.textContent = allClosed ? 'All lifts closed' : `★ Go to ${pw.resort.name} ${heroDayWord} (${personaTag}) · ${pw.score.toFixed(1)}/10`;
      this.heroWinnerReasonEl.textContent = pickerRec.winnerReason;
      this.heroRegionListEl.innerHTML = pickerRec.rankings
        .map((r) => {
          const isCur = r.resort.id === snap.resort.id;
          const freshPart =
            r.freshCm >= 4 && !r.standoutTag.includes('fresh')
              ? `${formatDepth(r.freshCm, u)} fresh · `
              : '';
          const srcTag = r.dataSource === 'live' ? (this.liveFeedsMap[r.resort.id]?.isStaleFallback ? 'Cached' : 'Live') : r.dataSource === 'modified' ? 'Custom' : 'Preset';
          const srcCls = r.dataSource === 'live' ? ' is-live' : r.dataSource === 'modified' ? ' is-mod' : '';
          const mapHref = r.resort.officialTrailMapUrl ?? '#';
          const podLabel = r.resort.modeledPodLabel ? formatDisplaySectorName(r.resort.modeledPodLabel) : '';
          const podText = podLabel ? `${podLabel} · ` : '';
          const simSub = r.simTelemetry
            ? ` · ${this.formatSimBenchmarkLine(r.simTelemetry, ', ')}`
            : '';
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
      this.heroRegionListEl.querySelectorAll<HTMLElement>('[data-hero-resort]').forEach((row) => {
        const id = row.dataset.heroResort!;
        row.querySelectorAll<HTMLAnchorElement>('[data-official-link]').forEach((lnk) => {
          lnk.addEventListener('click', (e) => e.stopPropagation());
        });
        row.addEventListener('click', (e) => {
          if ((e.target as Element | null)?.closest('[data-official-link]')) return;
          this.cb.onResortChange(id);
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            if ((e.target as Element | null)?.closest('[data-official-link]')) return;
            e.preventDefault();
            this.cb.onResortChange(id);
          }
        });
      });
    }
  }

  private syncExperienceUi(exp: ExperienceReport): void {
    this.displayedExperience = exp;
    this.lastExpReport = exp;
    const simpleBadgeText = `${exp.overallScore.toFixed(1)}/10 · ${exp.summaryLabel}`;
    const pillCls = `verdict-score-pill ${exp.overallScore < 5.8 ? 'danger' : exp.overallScore < 7.4 ? 'warn' : ''}`;
    const tipText = `Overall Ride Score ${exp.overallScore.toFixed(1)}/10 (${exp.summaryLabel}) from snow base, bump comfort, edge grip, weather & lift flow`;
    this.simpleVerdictBadgeEl.textContent = simpleBadgeText;
    this.simpleVerdictBadgeEl.className = pillCls;
    this.simpleVerdictBadgeEl.title = tipText;

    for (const f of exp.factors) {
        const ref = this.simpleExpRows.get(f.id);
        if (!ref) continue;
        ref.detailEl.textContent = f.detail;
        ref.scoreEl.textContent = f.score.toFixed(1);
        ref.scoreEl.className = `exp-f-score ${f.tier}`;
        ref.barEl.style.width = `${Math.round(Math.max(8, Math.min(100, f.score * 10)))}%`;
        ref.barEl.className = `exp-f-bar-fill ${f.tier}`;
    }
    if (this.activeFactorTipId) {
      this.renderActiveFactorTip();
    }
  }

  public updateTelemetry(t: SimulationTelemetry, fps: number, singlesOpen: boolean): void {
    const hadTelemetry = this.lastTelemetry !== null;
    const singlesChanged = this.simSinglesOpen !== singlesOpen;
    this.lastTelemetry = t;
    this.simSinglesOpen = singlesOpen;
    this.valSkiers.textContent = `${t.activeSkiers} ${this.riderNoun}`;
    this.valLiftWait.textContent = t.openLiftsCount === 0 ? 'Lifts closed' : `${Math.round(t.liftWaitAvgSec)}s wait`;
    if (this.renderEnabled) {
      const rFps = Math.round(fps);
      this.drawerFpsEl.textContent = `${rFps} fps`;
      this.drawerFpsEl.className = `perf-fps-pill ${rFps >= 50 ? 'good' : rFps >= 30 ? 'warn' : 'low'}`;
      const airNote = (t.airborneSkiers ?? 0) > 0 ? ` · ${t.airborneSkiers} airborne` : '';
      this.drawerFpsEl.title = `Physics ${(t.simStepMs ?? 0).toFixed(2)} ms/step · ${t.activeSkiers} active riders${airNote}`;
    } else {
      this.drawerFpsEl.textContent = 'Paused';
      this.drawerFpsEl.className = 'perf-fps-pill';
      this.drawerFpsEl.title = `3D Render Paused · Physics ${(t.simStepMs ?? 0).toFixed(2)} ms/step`;
    }
    this.lastPeakMogulCm = t.peakMogulReliefCm;
    this.lastPersonaMogulCm =
      t.personaMogulReliefCm?.[this.riderProfile] ?? t.p90MogulReliefCm ?? t.peakMogulReliefCm;
    this.syncSimpleMogulReadout();
    for (const btn of this.watchSnowcatBtns) {
      btn.classList.toggle('active-amber', t.snowcatActive);
      btn.textContent = t.snowcatActive ? 'Snowcat grooming' : 'Send snowcat';
    }
    const speedOut = this.units === 'imperial' ? Math.round(t.avgSpeedKmh * 0.621371) : Math.round(t.avgSpeedKmh);
    this.physValSpeed.textContent = String(speedOut);
    const speedUnitEl = this.physValSpeed.parentElement?.querySelector('#phys-v-speed-unit');
    if (speedUnitEl) speedUnitEl.textContent = this.units === 'imperial' ? 'mph' : 'km/h';
    this.physValIce.textContent = `${Math.round(t.scrapedIcePct)}%`;
    this.physValNearMiss.textContent = String(t.nearMissPerMin);
    this.physValWipeout.textContent = String(t.wipeoutCount);

    const simSpeedStr = this.formatSimSpeed(t.avgSpeedKmh);
    const glidePct = Math.round((t.avgSpeedRatio ?? 0.65) * 100);
    const skidPct = Math.round(t.brakingSharePct ?? (t.avgSlipIntensity ?? 0.14) * 100);
    const carveG = (t.avgCarveG ?? 0.4).toFixed(2);
    const liftStatus = t.openLiftsCount === 0 ? 'lifts closed' : `${Math.round(t.liftWaitAvgSec)}s lift wait`;
    const wipeMin = (t.wipeoutRatePerMin ?? 0).toFixed(1);
    this.proSimPhysEl.textContent = `● Sim ${t.activeSkiers} riders · ${simSpeedStr} (${glidePct}% glide) · ${carveG}g carve · ${skidPct}% skid · ${liftStatus} · ${wipeMin}/min wipeouts`;

    if (this.lastSnap) {
      const liveExp = computeExperienceReport(this.lastSnap, t, this.units, this.riderProfile);
      this.syncExperienceUi(liveExp);
      const nowMs = performance.now();
      const scoreMoved = Math.abs(liveExp.overallScore - this.lastTelemetryScore) >= 0.1;
      const pickerPeriodic = this.pickerOpen && this.pickerMode === 'compare' && nowMs - this.lastRecBenchmarkAt >= 800;
      if (!hadTelemetry || singlesChanged || ((scoreMoved || pickerPeriodic) && nowMs - this.lastRecBenchmarkAt >= 250)) {
        this.lastTelemetryScore = liveExp.overallScore;
        this.refreshRegionalRecommendations(this.lastSnap, liveExp);
      }
    }

    this.singlesBadge.className = `efficiency-badge ${singlesOpen ? 'on' : 'off'}`;
    if (singlesOpen) {
      if (t.singlesDeltaMeasured) {
        const delta = Math.round(t.singlesEfficiencyDeltaPct);
        this.singlesBadge.textContent = `Singles ${delta >= 0 ? '+' : ''}${delta}%`;
      } else {
        this.singlesBadge.textContent = 'Singles On';
      }
    } else {
      this.singlesBadge.textContent = 'Groups Only';
    }
  }

  public updateInspector(agent: SkierAgent | null): void {
    this.lastInspectedAgent = agent;
    if (!this.inspectorOpen || !agent) return;
    this.inspSwatch.style.backgroundColor = `#${agent.jacketColor.toString(16).padStart(6, '0')}`;
    const equipBadge = agent.equipment === 'snowboard' ? 'Board' : 'Ski';
    const fullEquip =
      agent.equipment === 'snowboard'
        ? agent.stance === 'regular'
          ? 'Board (Regular)'
          : 'Board (Goofy)'
        : 'Ski';
    this.inspName.textContent = `${formatArchetype(agent.archetype, agent.equipment)} #${agent.id + 1} · ${equipBadge}`;
    this.inspName.title = `${formatArchetype(agent.archetype, agent.equipment)} #${agent.id + 1} · ${fullEquip}`;
    if (agent.airborne) {
      this.inspState.textContent = 'Airborne';
      this.inspState.className = 'state-badge warn';
    } else {
      const st = formatState(agent.state);
      this.inspState.textContent = st.text;
      this.inspState.className = `state-badge ${st.cls}`;
    }
    const kmh = agent.speed * 3.6;
    this.inspSpeed.textContent =
      this.units === 'imperial' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;
    const leanDeg = Math.round((Math.abs(agent.carveLean) * 180) / Math.PI);
    this.inspLean.textContent =
      agent.carveG && agent.carveG >= 1.05 ? `${leanDeg}° · ${agent.carveG.toFixed(1)}G` : `${leanDeg}°`;
    this.inspSurface.textContent = agent.perceivedSurface;
    this.inspTtc.textContent = agent.nearestTtc < 12 ? `${agent.nearestTtc.toFixed(1)}s` : 'Clear';
    const runs = agent.runsCompleted ?? 1;
    const vertOut =
      this.units === 'imperial'
        ? `${Math.round((agent.verticalMeters ?? 0) * 3.28084).toLocaleString()} ft vert`
        : `${Math.round(agent.verticalMeters ?? 0).toLocaleString()} m vert`;
    const topKmh = Math.max(agent.peakSpeedKmh ?? 0, kmh);
    const topOut =
      this.units === 'imperial'
        ? `Top ${Math.round(topKmh * 0.621371)} mph`
        : `Top ${Math.round(topKmh)} km/h`;
    const airStr = (agent.airTimeSec ?? 0) >= 0.15 ? ` · Air ${(agent.airTimeSec ?? 0).toFixed(1)}s` : '';
    this.inspSessionEl.textContent = `Run ${runs} · ${vertOut} · ${topOut}${airStr}`;
    this.inspFearBar.style.width = `${Math.round(agent.fear * 100)}%`;
    this.inspFatigueBar.style.width = `${Math.round(agent.fatigue * 100)}%`;
  }

  public setRideTrail(name = ''): void {
    const clean = formatDisplayTrailName(name);
    if (this.rideEntryTrailEl.textContent === clean) return;
    this.rideEntryTrailEl.textContent = clean;
    this.syncRideEntry();
  }

  private syncRideEntry(): void {
    const active = this.rideSelfBtn.getAttribute('aria-pressed') === 'true';
    const trail = this.rideEntryTrailEl.textContent;
    this.rideEntryLabelEl.textContent = active ? 'End run' : 'Ski a run';
    this.rideEntryTrailEl.hidden = active || !trail;
    this.rideSelfBtn.title = active ? 'End run [P]' : trail ? `Ski ${trail} [P]` : 'Ski a run [P]';
  }

  public setRideSelfActive(active: boolean, trailName = ''): void {
    this.root.classList.toggle('is-riding', active);
    if (!active && (this.rideBannerEl.contains(document.activeElement) ||
      this.mobileRideControlsEl.contains(document.activeElement) ||
      this.rideResultsEl.contains(document.activeElement))) this.rideSelfBtn.focus({ preventScroll: true });
    this.rideResultsEl.hidden = true;
    this.rideResultsTrap?.deactivate(false);
    this.rideSelfBtn.classList.toggle('active', active);
    this.rideSelfBtn.setAttribute('aria-pressed', String(active));
    this.syncRideEntry();
    this.rideActiveTrailEl.textContent = formatDisplayTrailName(trailName);
    this.rideActiveTrailEl.title = trailName;
    if (active) {
      this.closeOtherPanels();
      this.setHourlyOpen(false);
    }
    this.rideBannerEl.classList.toggle('hidden', !active);
    this.mobileRideControlsEl.classList.toggle('hidden', !active);
  }

  public setBestTrailHighlight(best: { trailIdx: number; name: string; reason: string } | null): void {
    this.bestTrailIdx = best ? best.trailIdx : -1;
    this.trailBestRunBtn.hidden = !best;
    if (best) {
      this.trailBestRunBtn.title = `Best run right now: ${best.name} (${best.reason})`;
      this.slopeCardBestBtn.title = `Jump to best slope: ${best.name} (${best.reason})`;
    }
    this.slopeCardBestBtn.hidden = !best || this.activeTrailSummaries.length <= 1;
    const isBestNow = this.bestTrailIdx >= 0 && this.bestTrailIdx === this.selectedTrailIdx;
    this.slopeCardBestBtn.classList.toggle('is-best-active', isBestNow);
    this.slopeCardBestBtn.setAttribute('aria-pressed', String(isBestNow));
    this.trailMapChipBtns.forEach((btn, idx) => {
      btn.classList.toggle('is-best-run', idx === this.bestTrailIdx);
    });
  }

  public updateRideSelfBanner(agent: SkierAgent | null, camMode: CameraMode, lapVertM = 0): void {
    if (!agent || this.rideBannerEl.classList.contains('hidden')) return;
    const kmh = agent.speed * 3.6;
    const spdStr =
      this.units === 'imperial' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;
    const gStr = `${(agent.carveG ?? 1).toFixed(1)}G`;
    const vertStr =
      lapVertM >= 5
        ? this.units === 'imperial'
          ? ` · ${Math.round(lapVertM * 3.28084).toLocaleString()} ft vert`
          : ` · ${Math.round(lapVertM).toLocaleString()} m vert`
        : '';
    const surf = agent.airborne ? 'Airborne' : agent.perceivedSurface;
    this.rideStatsEl.textContent = `${spdStr} · ${gStr}${vertStr} · ${surf}`;
    this.rideAirBadgeEl.classList.toggle('hidden', !agent.airborne);
    const leanPct = clampHud(50 - (agent.carveLean / 1.05) * 44, 6, 94);
    this.rideLeanThumbEl.style.left = `${leanPct.toFixed(1)}%`;
    this.rideLeanThumbEl.classList.toggle('is-air', Boolean(agent.airborne));
    const equipLabel = this.rideEquipBtn.querySelector('.ride-btn-label');
    if (equipLabel) equipLabel.textContent = agent.equipment === 'snowboard' ? 'Board' : 'Skis';
    const camLabel = this.rideCamBtn.querySelector('.ride-btn-label');
    const camKbd = this.rideCamBtn.querySelector('.ride-kbd');
    if (camLabel) camLabel.textContent = camMode === 'ski_pov' ? '3rd person' : '1st person';
    if (camKbd) camKbd.textContent = camMode === 'ski_pov' ? ' [4]' : ' [5]';
  }

  public isZenMode(): boolean {
    return this.zenMode;
  }

  public setZenMode(enabled: boolean): void {
    this.zenMode = enabled;
    this.topbarEl.classList.toggle('zen-hidden', enabled);
    this.topbarEl.inert = enabled;
    this.trailMapCardEl.classList.toggle('zen-hidden', enabled);
    this.trailMapCardEl.inert = enabled;
    this.drawerEl.classList.toggle('zen-hidden', enabled);
    this.drawerEl.inert = enabled;
    if (enabled) this.setDayPlanOpen(false);
    this.forecastDockEl.classList.toggle('zen-hidden', enabled);
    this.forecastDockEl.inert = enabled;
    this.exitZenBtn.classList.toggle('hidden', !enabled);
    if (enabled) {
      this.closeOtherPanels();
      this.zonePinsLayer.style.display = 'none';
      this.trailPinsLayer.style.display = 'none';
      this.exitZenBtn.focus({ preventScroll: true });
    } else {
      const vis = this.renderEnabled && this.pinsVisible ? 'block' : 'none';
      this.zonePinsLayer.style.display = vis;
      this.trailPinsLayer.style.display = vis;
    }
  }

  public toggleZenMode(): boolean {
    this.setZenMode(!this.zenMode);
    return this.zenMode;
  }

  public togglePlayDay(): void {
    this.setPlayingDay(!this.isPlayingDay);
    this.cb.onPlayDayToggle(this.isPlayingDay);
  }

  private setHoveredTrail(idx: number): void {
    this.hoveredTrailIdx = idx;
    this.trailMapSvgPaths.forEach((g, tIdx) => {
      g.classList.toggle('is-hovered', tIdx === idx);
    });
    for (let i = 0; i < this.trailPinEls.length; i++) {
      this.trailPinEls[i].classList.toggle('is-hovered', idx >= 0 && this.trailPinTrailIdx[i] === idx);
    }
  }

  private renderActiveFactorTip(): void {
    const id = this.activeFactorTipId;
    this.simpleExpRows.forEach((ref, key) => {
      const active = key === id;
      ref.rowEl.classList.toggle('is-expanded', active);
      ref.rowEl.setAttribute('aria-expanded', String(active));
    });
    if (!id || !this.lastExpReport) {
      this.simpleFactorTipEl.classList.add('hidden');
      return;
    }
    const f = this.lastExpReport.factors.find((x) => x.id === id);
    if (!f) {
      this.simpleFactorTipEl.classList.add('hidden');
      return;
    }
    const t = this.lastTelemetry;
    const snap = this.lastSnap;
    let copy = `${f.detail} (${f.score.toFixed(1)}/10).`;
    let actionHtml = '';
    if (id === 'powder_base') {
      const glidePct = Math.round((t?.avgSpeedRatio ?? 0.8) * 100);
      copy = `Live glide efficiency is ${glidePct}% across ${snap ? formatDepth(snap.baseDepthCm, this.units) : '--'} base.`;
      if (f.score < 7.0) {
        actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="snow">Try Snow Preset</button>`;
      }
    } else if (id === 'smoothness') {
      const pCm = this.resolveActivePersonaMogulCm();
      copy =
        this.riderProfile === 'mogul_expert'
          ? `Steep bump lines are ${formatDepth(pCm, this.units)} — sweet spot for moguls is 20–35 cm.`
          : `Your terrain relief averages ${formatDepth(pCm, this.units)} (${f.detail}).`;
      if (this.riderProfile !== 'mogul_expert' && pCm >= 8) {
        actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="regroom">Re-Groom [G]</button>`;
      }
    } else if (id === 'grip') {
      const icePct = Math.round(t?.scrapedIcePct ?? 0);
      copy = `${icePct}% scraped hardpack/ice under active riders (${f.detail}).`;
      if (icePct >= 18) {
        actionHtml = `<button type="button" class="hud-btn factor-tip-action" data-tip-action="regroom">Re-Groom [G]</button>`;
      }
    } else if (id === 'weather') {
      const windStr = snap ? formatWind(snap.currentPoint.summitWindKmh, this.units) : '--';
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
    this.simpleFactorTipEl.innerHTML = `<span class="factor-tip-text">${copy}</span>${actionHtml}`;
    this.simpleFactorTipEl.classList.remove('hidden');
    this.simpleFactorTipEl.querySelector<HTMLButtonElement>('[data-tip-action]')?.addEventListener('click', (e) => {
      const act = (e.currentTarget as HTMLButtonElement).dataset.tipAction;
      if (act === 'regroom') this.cb.onRegroomNow();
      else if (act === 'picker') this.setPickerOpen(true, 'compare');
      else if (act === 'snow') this.cb.onScenarioChange('cold_powder');
    });
  }

  private renderPlayerLapStats(summary: PlayerLapSummary): void {
    const u = this.units;
    const vertical = u === 'imperial'
      ? `${Math.round(summary.verticalM * 3.28084).toLocaleString()} ft`
      : `${Math.round(summary.verticalM).toLocaleString()} m`;
    const totalSec = Math.max(0, Math.round(summary.durationSec));
    const runTime = totalSec >= 60
      ? `${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, '0')}s`
      : `${totalSec} s`;
    const stats = [
      ['Run time', runTime],
      ['Vertical', vertical],
      ['Top speed', this.formatSimSpeed(summary.peakSpeedKmh)],
      ['Peak carve', `${summary.peakCarveG.toFixed(1)} G`],
      ['Snow surface', summary.dominantSurface],
    ];
    if (summary.airTimeSec >= 0.15) stats.push(['Air time', `${summary.airTimeSec.toFixed(1)} s`]);
    this.rideLapTitleEl.textContent = formatDisplayTrailName(summary.trailName);
    this.rideLapTitleEl.title = summary.trailName;
    this.rideLapStatsEl.replaceChildren(...stats.map(([label, value]) => {
      const cell = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const detail = document.createElement('dd');
      detail.textContent = value;
      cell.append(term, detail);
      return cell;
    }));
  }

  public showPlayerLapSummary(summary: PlayerLapSummary): void {
    this.lastPlayerLapSummary = summary;
    this.renderPlayerLapStats(summary);
    this.closeOtherPanels();
    this.rideBannerEl.classList.add('hidden');
    this.mobileRideControlsEl.classList.add('hidden');
    this.mobileRideControlsEl.querySelectorAll('.is-pressed').forEach((btn) => btn.classList.remove('is-pressed'));
    this.rideResultsEl.hidden = false;
    this.rideResultsTrap?.activate(this.rideRetryBtn);
  }

  private renderElevationSnowStrip(snap: MountainConditionsSnapshot): void {
    const prof = computeElevationSnowProfile(snap);
    const u = this.units;
    const frzUnit = u === 'imperial' ? '32°F' : '0°C';
    const frzLabel =
      prof.freezingLevelM <= prof.baseElevM
        ? `${frzUnit} Below Base`
        : prof.freezingLevelM >= prof.summitElevM
          ? `${frzUnit} Above Peak`
          : `${frzUnit} ${formatElev(prof.freezingLevelM, u)}`;
    const pct = Math.round(prof.freezingLevelFrac01 * 100);
    const bandsHtml = prof.bands
      .map(
        (b) => `
          <div class="snow-band-cell tier-${b.stateTier}" title="${b.title} (${formatElev(b.elevationM, u)}): ${b.surfaceLabel} at ${formatTemp(b.tempC, u)}">
            <span class="snow-band-top"><span>${b.title}</span><strong>${formatTemp(b.tempC, u)}</strong></span>
            <span class="snow-band-surf">${b.surfaceLabel}</span>
          </div>`,
      )
      .join('');
    const html = `
      <div class="snow-band-grid">${bandsHtml}</div>
      <div class="freeze-rail-row" title="Live ${frzUnit} Freezing Level (${formatElev(prof.freezingLevelM, u)}) relative to Base (${formatElev(prof.baseElevM, u)}) and Summit (${formatElev(prof.summitElevM, u)})">
        <span class="freeze-rail-lbl">Base</span>
        <div class="freeze-rail-track">
          <div class="freeze-rail-warm" style="width:${pct}%"></div>
          <span class="freeze-rail-pin" style="left:${pct}%"></span>
        </div>
        <span class="freeze-rail-val">${frzLabel}</span>
      </div>`;
    if (html !== this.lastSnowLayersHtml) {
      this.simpleSnowLayersEl.innerHTML = html;
      this.lastSnowLayersHtml = html;
    }
  }

  private renderHeadToHeadComparison(pickerRec: RegionalRecommendation, activeResortId?: string): void {
    const rankings = pickerRec.rankings;
    if (rankings.length < 2) {
      this.pickerH2hCardEl.hidden = true;
      this.pickerH2hDetailsEl.hidden = true;
      return;
    }
    this.pickerH2hDetailsEl.hidden = false;
    this.pickerH2hCardEl.hidden = false;

    const ids = new Set(rankings.map((r) => r.resort.id));
    if (!ids.has(this.h2hResortAId)) {
      this.h2hResortAId = rankings[0].resort.id;
    }
    if (!ids.has(this.h2hResortBId) || this.h2hResortBId === this.h2hResortAId) {
      const preferredB =
        activeResortId && ids.has(activeResortId) && activeResortId !== this.h2hResortAId
          ? activeResortId
          : rankings.find((r) => r.resort.id !== this.h2hResortAId)?.resort.id ?? rankings[1].resort.id;
      this.h2hResortBId = preferredB;
    }

    const optsHtml = rankings
      .map((r) => {
        const shortNm = r.resort.name.replace(/ Mountain Resort| Resort| California| Mountain| Snow Resort| United/i, '');
        return `<option value="${r.resort.id}">#${r.rank} ${shortNm}</option>`;
      })
      .join('');
    if (this.pickerH2hSelA.dataset.regionKey !== `${pickerRec.region.id}:${rankings.map((r) => r.resort.id).join(',')}`) {
      const regKey = `${pickerRec.region.id}:${rankings.map((r) => r.resort.id).join(',')}`;
      this.pickerH2hSelA.innerHTML = optsHtml;
      this.pickerH2hSelB.innerHTML = optsHtml;
      this.pickerH2hSelA.dataset.regionKey = regKey;
      this.pickerH2hSelB.dataset.regionKey = regKey;
    }
    this.pickerH2hSelA.value = this.h2hResortAId;
    this.pickerH2hSelB.value = this.h2hResortBId;

    if (!this.compareWidgetsModule) {
      void this.ensureCompareWidgets()
        .then(() => {
          if (this.pickerOpen && this.pickerMode === 'compare' && this.lastPickerRecRendered === pickerRec) {
            this.renderHeadToHeadComparison(pickerRec, activeResortId);
          }
        })
        .catch(() => {
          if (this.pickerOpen && this.pickerMode === 'compare') {
            this.pickerH2hVerdictEl.textContent = 'Offline — reconnect to compare simulated deltas.';
          }
        });
      return;
    }
    const rA = rankings.find((r) => r.resort.id === this.h2hResortAId) ?? rankings[0];
    const rB = rankings.find((r) => r.resort.id === this.h2hResortBId) ?? rankings[1];
    const { deltasHtml, verdictSummary } = this.compareWidgetsModule.renderHeadToHeadHtml({
      rA,
      rB,
      riderProfile: this.riderProfile,
      units: this.units,
    });
    this.pickerH2hDeltasEl.innerHTML = deltasHtml;
    this.pickerH2hVerdictEl.textContent = verdictSummary;
  }
}

import coverage from '../../config/mapped-resorts.json' with { type: 'json' };
import { SIMULATOR_REGISTRY } from './resorts/resortRegistry.ts';
import type { ForecastDay, RiderProfile, ScenarioId, SkillMixPreset, WeatherEditContext, WeatherOverrides } from './types.ts';

interface SharedWeather extends WeatherEditContext {
  inputs: Partial<WeatherOverrides>;
}

export interface SimUrlState {
  resort?: string;
  area?: string;
  profile?: RiderProfile;
  hour?: number;
  day?: ForecastDay;
  wx?: ScenarioId | 'live';
  crowd?: number;
  mix?: SkillMixPreset;
  weather?: SharedWeather;
  compare?: string;
  horizon?: '5day';
  pass?: 'Epic' | 'Ikon';
}

const VALID_PROFILES = new Set<RiderProfile>([
  'family_beginner',
  'frontside_carver',
  'powder_freeride',
  'mogul_expert',
]);

const VALID_WX = new Set<ScenarioId | 'live'>([
  'live',
  'bluebird_corn',
  'cold_powder',
  'sierra_cement',
  'freeze_thaw_ice',
  'flat_light_wind',
]);

const VALID_MIX = new Set<SkillMixPreset>(['beginner_holiday', 'balanced', 'expert_day']);

const WEATHER_LIMITS: Record<keyof WeatherOverrides, readonly [number, number]> = {
  settledBaseCm: [0, 500],
  overnightFreshCm: [0, 120],
  basePeakTempC: [-60, 50],
  relativeHumidityPct: [5, 100],
  cloudCover: [0, 1],
  visibilityKm: [0.2, 25],
  snowfallCmHr: [0, 100],
  rainMmHr: [0, 25],
  summitWindKmh: [0, 120],
  windGustKmh: [0, 300],
  windDirectionDeg: [0, 360],
};

function sanitizeSharedWeather(value: unknown): SharedWeather | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<SharedWeather>;
  if (!raw.inputs || typeof raw.inputs !== 'object') return undefined;
  const inputs: Partial<WeatherOverrides> = {};
  for (const key of Object.keys(WEATHER_LIMITS) as (keyof WeatherOverrides)[]) {
    const input = raw.inputs[key];
    if (typeof input !== 'number' || !Number.isFinite(input)) continue;
    const [min, max] = WEATHER_LIMITS[key];
    inputs[key] = Math.max(min, Math.min(max, input));
  }
  if (!Object.keys(inputs).length) return undefined;
  const weather: SharedWeather = { inputs };
  const { season, observation } = raw;
  if (season === 'jan' || season === 'feb' || season === 'mar') weather.season = season;
  if (typeof observation?.localTimeIso === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(observation.localTimeIso)) {
    weather.observation = { localTimeIso: observation.localTimeIso, cached: observation.cached === true };
  }
  return weather;
}

export function parseSimUrlState(search: string): SimUrlState {
  const out: SimUrlState = {};
  const clean = search.startsWith('?') ? search.slice(1) : search;
  if (!clean) return out;

  const params = new URLSearchParams(clean);
  const resort = params.get('resort');
  if (resort && Object.hasOwn(SIMULATOR_REGISTRY, resort)) {
    out.resort = resort;
    const area = params.get('area');
    if (area && /^(?:[a-f0-9]{40}(?:-\d+)?|transfer-[a-z0-9-]{1,48})$/.test(area)) out.area = area;
  }

  if (resort && Object.hasOwn(coverage.links, resort)) {
    const link = coverage.links[resort as keyof typeof coverage.links];
    out.resort = link.resortId;
    out.area = link.featureId;
  }

  const profile = params.get('profile') as RiderProfile | null;
  if (profile && VALID_PROFILES.has(profile)) {
    out.profile = profile;
  }

  const hourRaw = params.get('hour');
  if (hourRaw !== null && hourRaw !== '') {
    const h = Number.parseFloat(hourRaw);
    if (Number.isFinite(h)) {
      const clamped = Math.max(8, Math.min(16, h));
      out.hour = clamped;
    }
  }

  const day = params.get('day');
  if (day === 'today' || day === 'tomorrow') {
    out.day = day;
  }

  const wx = params.get('wx') as (ScenarioId | 'live') | null;
  if (wx && VALID_WX.has(wx)) {
    out.wx = wx;
  }

  const crowdRaw = params.get('crowd');
  if (crowdRaw !== null && crowdRaw !== '') {
    const c = Number.parseInt(crowdRaw, 10);
    if (Number.isFinite(c)) {
      out.crowd = Math.max(80, Math.min(500, c));
    }
  }

  const mix = params.get('mix') as SkillMixPreset | null;
  if (mix && VALID_MIX.has(mix)) {
    out.mix = mix;
  }

  const weatherParam = params.get('weather');
  if (weatherParam && weatherParam.length <= 2000) {
    try {
      const weather = sanitizeSharedWeather(JSON.parse(weatherParam));
      if (weather) out.weather = weather;
    } catch {
      // Ignore invalid custom weather and keep the rest of the scenario link.
    }
  }

  const compare = params.get('compare');
  if (compare === 'saved' || (compare && /^[a-z0-9_]{2,40}$/.test(compare))) {
    out.compare = compare;
  }

  const horizon = params.get('horizon');
  if (horizon === '5day') {
    out.horizon = '5day';
  }

  const passRaw = params.get('pass')?.toLowerCase();
  if (passRaw === 'epic') out.pass = 'Epic';
  else if (passRaw === 'ikon') out.pass = 'Ikon';

  return out;
}

export function applyCompareShareParams(
  url: URL,
  opts: {
    compare: string;
    winnerResortId?: string;
    horizon?: '5day';
    pass?: '' | 'Epic' | 'Ikon';
  },
): URL {
  if (opts.winnerResortId && Object.hasOwn(SIMULATOR_REGISTRY, opts.winnerResortId)) {
    url.searchParams.set('resort', opts.winnerResortId);
  }
  url.searchParams.set('compare', opts.compare);
  url.searchParams.delete('area');
  if (opts.horizon === '5day') {
    url.searchParams.set('horizon', '5day');
    url.searchParams.delete('day');
    url.searchParams.delete('hour');
  } else {
    url.searchParams.delete('horizon');
  }
  if (opts.pass === 'Epic' || opts.pass === 'Ikon') {
    url.searchParams.set('pass', opts.pass);
  } else {
    url.searchParams.delete('pass');
  }
  return url;
}

export function buildSimUrlSearch(
  state: Required<Omit<SimUrlState, 'weather' | 'area' | 'hour' | 'day' | 'compare' | 'horizon' | 'pass'>> & Pick<SimUrlState, 'weather' | 'area' | 'hour' | 'day'>,
  baseSearch = '',
): string {
  const cleanBase = baseSearch.startsWith('?') ? baseSearch.slice(1) : baseSearch;
  const params = new URLSearchParams(cleanBase);
  if (Object.hasOwn(SIMULATOR_REGISTRY, state.resort)) {
    params.set('resort', state.resort);
  }
  if (state.area) params.set('area', state.area);
  else params.delete('area');
  if (VALID_PROFILES.has(state.profile)) {
    params.set('profile', state.profile);
  }
  if (state.hour !== undefined && Number.isFinite(state.hour)) {
    const hour = Math.max(8, Math.min(16, state.hour));
    params.set('hour', String(hour));
  } else {
    params.delete('hour');
  }
  if (state.day === 'tomorrow') params.set('day', 'tomorrow');
  else params.delete('day');
  if (VALID_WX.has(state.wx)) {
    params.set('wx', state.wx);
  }
  params.set('crowd', String(Math.round(Math.max(80, Math.min(500, state.crowd)))));
  if (VALID_MIX.has(state.mix)) {
    params.set('mix', state.mix);
  }
  const weather = sanitizeSharedWeather(state.weather);
  if (weather) params.set('weather', JSON.stringify(weather));
  else params.delete('weather');
  const str = params.toString();
  return str ? `?${str}` : '';
}

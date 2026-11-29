import { SIMULATOR_REGISTRY } from './resorts/resortRegistry.ts';
import type { PerformanceMode, RiderProfile, UnitSystem } from './types.ts';

export const USER_PREFS_STORAGE_KEY = 'alpineski_user_prefs_v1';

export interface UserPreferences {
  homeResortId?: string;
  units?: UnitSystem;
  riderProfile?: RiderProfile;
  performanceMode?: PerformanceMode;
}

const VALID_RESORT_IDS = new Set(Object.keys(SIMULATOR_REGISTRY));
const VALID_UNITS = new Set<UnitSystem>(['metric', 'imperial']);
const VALID_PROFILES = new Set<RiderProfile>([
  'family_beginner',
  'frontside_carver',
  'powder_freeride',
  'mogul_expert',
]);
const VALID_PERF_MODES = new Set<PerformanceMode>(['fast', 'balanced', 'high']);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted/private-browsing storage errors
  }
  return null;
}

function sanitizePrefs(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: UserPreferences = {};

  if (typeof obj.homeResortId === 'string' && VALID_RESORT_IDS.has(obj.homeResortId)) {
    out.homeResortId = obj.homeResortId;
  }
  if (typeof obj.units === 'string' && VALID_UNITS.has(obj.units as UnitSystem)) {
    out.units = obj.units as UnitSystem;
  }
  if (typeof obj.riderProfile === 'string' && VALID_PROFILES.has(obj.riderProfile as RiderProfile)) {
    out.riderProfile = obj.riderProfile as RiderProfile;
  }
  if (typeof obj.performanceMode === 'string' && VALID_PERF_MODES.has(obj.performanceMode as PerformanceMode)) {
    out.performanceMode = obj.performanceMode as PerformanceMode;
  }
  return out;
}

export function loadUserPreferences(storage: StorageLike | null = getDefaultStorage()): UserPreferences {
  if (!storage) return {};
  try {
    const raw = storage.getItem(USER_PREFS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveUserPreferencesPatch(
  patch: Partial<UserPreferences>,
  storage: StorageLike | null = getDefaultStorage(),
): UserPreferences {
  const current = loadUserPreferences(storage);
  const merged: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  const clean = sanitizePrefs(merged);
  if (storage) {
    try {
      storage.setItem(USER_PREFS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore quota / private browsing errors
    }
  }
  return clean;
}

export function clearUserPreferences(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(USER_PREFS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

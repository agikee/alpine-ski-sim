import { SIMULATOR_REGISTRY } from './resorts/resortRegistry.ts';
import type { PerformanceMode, RiderProfile, UnitSystem } from './types.ts';

export const USER_PREFS_STORAGE_KEY = 'alpineski_user_prefs_v1';
export const MAX_SAVED_RESORTS = 12;

export interface UserPreferences {
  homeResortId?: string;
  savedResortIds?: string[];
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
  if (Array.isArray(obj.savedResortIds)) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const entry of obj.savedResortIds) {
      if (typeof entry === 'string' && VALID_RESORT_IDS.has(entry) && !seen.has(entry)) {
        seen.add(entry);
        deduped.push(entry);
        if (deduped.length >= MAX_SAVED_RESORTS) break;
      }
    }
    if (deduped.length > 0) {
      out.savedResortIds = deduped;
    }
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

export function getSavedResortIds(storage: StorageLike | null = getDefaultStorage()): string[] {
  return loadUserPreferences(storage).savedResortIds ?? [];
}

export function isResortSaved(
  resortId: string,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  return getSavedResortIds(storage).includes(resortId);
}

export function toggleSavedResort(
  resortId: string,
  storage: StorageLike | null = getDefaultStorage(),
): { saved: boolean; savedResortIds: string[] } {
  if (!VALID_RESORT_IDS.has(resortId)) {
    const current = getSavedResortIds(storage);
    return { saved: false, savedResortIds: current };
  }
  const current = getSavedResortIds(storage);
  const exists = current.includes(resortId);
  const next = exists
    ? current.filter((id) => id !== resortId)
    : [resortId, ...current].slice(0, MAX_SAVED_RESORTS);
  const updated = saveUserPreferencesPatch(
    { savedResortIds: next.length > 0 ? next : undefined },
    storage,
  );
  const finalList = updated.savedResortIds ?? [];
  return { saved: finalList.includes(resortId), savedResortIds: finalList };
}

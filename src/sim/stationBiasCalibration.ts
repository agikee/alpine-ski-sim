/**
 * Runtime store for holdout-validated per-resort mountain temperature bias offsets
 * learned nightly from live SNOTEL / CDEC / BC Snow Survey / JMA gauge residuals.
 *
 * Strictly bounded to [-2.5°C, +2.5°C] so noisy anomalies can never corrupt a resort.
 */

export const MAX_STATION_TEMP_BIAS_C = 2.5;
export const MIN_STATION_TEMP_BIAS_C = 0.25;

export interface ResortStationBiasEntry {
  tempOffsetC: number;
  rawHoldoutMaeC: number;
  correctedHoldoutMaeC: number;
  holdoutGainC: number;
  fitPairs: number;
  holdoutPairs: number;
  updatedAt?: string;
}

export interface StationBiasCalibrationState {
  version: number;
  generatedAt: string;
  resorts: Record<string, ResortStationBiasEntry>;
}

const activeBiases = new Map<string, ResortStationBiasEntry>();
let activeStationBiasVersion = 0;
let activeStationBiasGeneratedAt = '';

export function isValidStationBiasEntry(value: unknown): value is ResortStationBiasEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ResortStationBiasEntry>;
  return (
    typeof v.tempOffsetC === 'number' &&
    Number.isFinite(v.tempOffsetC) &&
    Math.abs(v.tempOffsetC) <= MAX_STATION_TEMP_BIAS_C &&
    typeof v.rawHoldoutMaeC === 'number' &&
    Number.isFinite(v.rawHoldoutMaeC) &&
    typeof v.correctedHoldoutMaeC === 'number' &&
    Number.isFinite(v.correctedHoldoutMaeC) &&
    typeof v.holdoutGainC === 'number' &&
    Number.isFinite(v.holdoutGainC) &&
    v.holdoutGainC >= 0
  );
}

export function applyRuntimeStationBiases(state: unknown): boolean {
  if (!state || typeof state !== 'object') return false;
  const s = state as Partial<StationBiasCalibrationState>;
  if (!Number.isInteger(s.version) || (s.version as number) <= activeStationBiasVersion) return false;
  if (!s.resorts || typeof s.resorts !== 'object') return false;

  const validated = new Map<string, ResortStationBiasEntry>();
  for (const [resortId, entry] of Object.entries(s.resorts)) {
    if (!/^[a-z0-9-]{2,80}$/.test(resortId)) continue;
    if (!isValidStationBiasEntry(entry)) continue;
    if (Math.abs(entry.tempOffsetC) < MIN_STATION_TEMP_BIAS_C) continue;
    validated.set(resortId, {
      tempOffsetC: Math.round(entry.tempOffsetC * 10) / 10,
      rawHoldoutMaeC: entry.rawHoldoutMaeC,
      correctedHoldoutMaeC: entry.correctedHoldoutMaeC,
      holdoutGainC: entry.holdoutGainC,
      fitPairs: Number.isFinite(entry.fitPairs) ? entry.fitPairs : 0,
      holdoutPairs: Number.isFinite(entry.holdoutPairs) ? entry.holdoutPairs : 0,
      ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}),
    });
  }

  activeBiases.clear();
  for (const [k, v] of validated) activeBiases.set(k, v);
  activeStationBiasVersion = s.version as number;
  activeStationBiasGeneratedAt = typeof s.generatedAt === 'string' ? s.generatedAt : '';
  return true;
}

export function getResortTempBiasOffset(resortId: string): number {
  return activeBiases.get(resortId)?.tempOffsetC ?? 0;
}

export function getResortStationBias(resortId: string): ResortStationBiasEntry | null {
  return activeBiases.get(resortId) ?? null;
}

export function getActiveStationBiasState(): StationBiasCalibrationState {
  const resorts: Record<string, ResortStationBiasEntry> = {};
  for (const [id, entry] of activeBiases) resorts[id] = { ...entry };
  return {
    version: activeStationBiasVersion,
    generatedAt: activeStationBiasGeneratedAt,
    resorts,
  };
}

export function resetRuntimeStationBiasesForTest(): void {
  activeBiases.clear();
  activeStationBiasVersion = 0;
  activeStationBiasGeneratedAt = '';
}

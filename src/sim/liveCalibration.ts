import { IS_SITES_DEMO } from '../deployment.ts';
import { applyRuntimeCalibration, getActiveCalibration, type SurfaceCalibrationModel } from './surfaceCalibration.ts';
import { applyRuntimeStationBiases, type StationBiasCalibrationState } from './stationBiasCalibration.ts';

export interface LiveStationMetricSummary {
  pairs: number;
  resorts: number;
  days: number;
  modelMae: number | null;
  modelBias: number | null;
  weatherMae: number | null;
}

export interface LiveStationValidationSummary {
  windowDays: number;
  startDate: string;
  endDate: string;
  depthCm: LiveStationMetricSummary | null;
  tempC: LiveStationMetricSummary | null;
}

export interface LiveStationBiasPayload extends StationBiasCalibrationState {
  windowStart?: string;
  windowEnd?: string;
  summary?: {
    evaluatedResorts: number;
    acceptedCount: number;
    totalHoldoutPairs: number;
    overallHoldoutRawMaeC: number | null;
    overallHoldoutCorrectedMaeC: number | null;
  };
}

export interface LiveModelFleetSummary {
  totalResorts: number;
  freshCount: number;
  staleCount: number;
  missingCount: number;
  tomorrowReadyCount: number;
  oldestAgeMin: number;
  heavenlyAgeMin: number | null;
  heavenlyHasTomorrow: boolean;
}

export interface LiveModelLearningSplit {
  hours: number;
  requiredHours: number;
  dates: number;
  requiredDates: number;
  ready: boolean;
}

export interface LiveModelStatusPayload {
  generatedAt: string;
  engineVersion: string;
  bundledVersion: number;
  activeCalibration: SurfaceCalibrationModel & {
    source: 'bundled' | 'cloud-promoted';
    candidateId: string | null;
    promotedAt: string | null;
  };
  promotionsCount: number;
  learning: {
    status: string;
    lastAssessedAt: string | null;
    throughSkiDate: string | null;
    receivedReports: number;
    archivedTrailHours: number;
    usableTrailHours: number;
    disagreements: number;
    asIssuedAccuracy: { correct: number; total: number; rate: number } | null;
    fit: LiveModelLearningSplit;
    laterDates: LiveModelLearningSplit;
    reason: string;
  };
  fleet: LiveModelFleetSummary | null;
  stationValidation?: LiveStationValidationSummary | null;
  stationBiasCalibration?: LiveStationBiasPayload | null;
}

const STORAGE_KEY = 'alpine_model_status_v1';
const CACHE_TTL_MS = 15 * 60_000;

let cachedStatus: LiveModelStatusPayload | null = null;
let cachedAtMs = 0;
let inFlight: Promise<LiveModelStatusPayload | null> | null = null;
const listeners = new Set<(status: LiveModelStatusPayload, calibrationUpgraded: boolean) => void>();

function readStoredStatus(): LiveModelStatusPayload | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAtMs?: number; payload?: LiveModelStatusPayload };
    if (!parsed?.payload || typeof parsed.savedAtMs !== 'number') return null;
    if (Date.now() - parsed.savedAtMs > CACHE_TTL_MS) return null;
    return parsed.payload;
  } catch {
    return null;
  }
}

function writeStoredStatus(payload: LiveModelStatusPayload): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ savedAtMs: Date.now(), payload }));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

export function getCachedModelStatus(): LiveModelStatusPayload | null {
  if (!cachedStatus) {
    const stored = readStoredStatus();
    if (stored) {
      cachedStatus = stored;
      cachedAtMs = Date.now();
      applyRuntimeCalibration(stored.activeCalibration);
      if (stored.stationBiasCalibration) applyRuntimeStationBiases(stored.stationBiasCalibration);
    }
  }
  return cachedStatus;
}

export function subscribeModelStatus(
  listener: (status: LiveModelStatusPayload, calibrationUpgraded: boolean) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function fetchLiveModelStatus(force = false): Promise<LiveModelStatusPayload | null> {
  if (IS_SITES_DEMO) return null;
  if (!force && cachedStatus && Date.now() - cachedAtMs < CACHE_TTL_MS) {
    return cachedStatus;
  }
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const res = await fetch('/api/model-status', {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) return cachedStatus;
      const data = (await res.json()) as LiveModelStatusPayload;
      if (!data || typeof data !== 'object' || !data.activeCalibration || !data.learning) {
        return cachedStatus;
      }
      const prevVersion = getActiveCalibration().version;
      const surfaceUpgraded = applyRuntimeCalibration(data.activeCalibration);
      const biasUpgraded = data.stationBiasCalibration
        ? applyRuntimeStationBiases(data.stationBiasCalibration)
        : false;
      cachedStatus = data;
      cachedAtMs = Date.now();
      writeStoredStatus(data);
      const didUpgrade = (surfaceUpgraded && getActiveCalibration().version > prevVersion) || biasUpgraded;
      for (const fn of listeners) {
        try {
          fn(data, didUpgrade);
        } catch (err) {
          console.error('Model status subscriber failed', err);
        }
      }
      return data;
    } catch {
      return cachedStatus;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

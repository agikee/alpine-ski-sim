import {
  computeActiveWeatherDeltas,
  computeRegionalRecommendation,
  type MountainConditionsSnapshot,
} from './MountainConditionsEngine.ts';
import type { LiveResortWeatherPayload } from './liveResortFeed.ts';
import { getResortSectorTerrain } from './ResortSectorTerrain.ts';
import { loadBakedSectorSpec } from './resorts/sectorLoader.ts';
import { DEFAULT_SIMULATION_FACTORS, SkierSimulation } from './SkierSimulation.ts';
import { getComparisonResorts, getResortProfile } from './resorts/resortRegistry.ts';
import type {
  EquipmentMode,
  RegionId,
  RegionalRecommendation,
  ResortProfile,
  RiderProfile,
  ScenarioId,
  SeasonId,
  SimulationFactors,
  SimulationTelemetry,
  SkillMixPreset,
  UnitSystem,
} from './types.ts';

export interface BenchmarkComparisonContext {
  regionId: RegionId;
  customResortIds?: string[];
  customRegionName?: string;
  scenarioId: ScenarioId;
  season: SeasonId;
  selectedHour: number;
  equipmentMode: EquipmentMode;
  riderProfile?: RiderProfile;
  skierCount?: number;
  skillMix?: SkillMixPreset;
  singlesLineOpen?: boolean;
  factors?: SimulationFactors;
  liveFeeds?: Record<string, LiveResortWeatherPayload>;
  activeSnap?: MountainConditionsSnapshot;
  activeTelemetry?: SimulationTelemetry;
  units?: UnitSystem;
}

function resolveBenchmarkResorts(
  opts: Pick<BenchmarkComparisonContext, 'regionId' | 'customResortIds'>,
): ResortProfile[] {
  if (opts.customResortIds && opts.customResortIds.length > 0) {
    return Array.from(new Set(opts.customResortIds))
      .map((id) => getResortProfile(id))
      .filter((r, i, arr) => arr.findIndex((x) => x.id === r.id) === i);
  }
  return getComparisonResorts(opts.regionId);
}

let benchmarkSim: SkierSimulation | null = null;
const BENCHMARK_RESULT_CACHE = new Map<
  string,
  { snap: MountainConditionsSnapshot; telemetry: SimulationTelemetry }
>();

/**
 * Evaluates every resort in the selected region using the real headless SkierSimulation physics,
 * 256x256 SnowField wear, chairlift queue timing, and current crowd/What-If parameters.
 */
export function evaluateRegionalPhysicsRecommendation(
  opts: BenchmarkComparisonContext,
): RegionalRecommendation {
  if (!benchmarkSim) {
    benchmarkSim = new SkierSimulation();
  }

  const resorts = resolveBenchmarkResorts(opts);
  const skierCount = opts.skierCount ?? opts.activeTelemetry?.totalSkiers ?? 280;
  const skillMix: SkillMixPreset = opts.skillMix ?? 'balanced';
  const singlesOpen = opts.singlesLineOpen ?? true;
  const factors: SimulationFactors = opts.factors ?? DEFAULT_SIMULATION_FACTORS;
  const qHour = Math.round(opts.selectedHour * 2) / 2;
  const qCrowd = Math.round(skierCount / 20) * 20;
  const overrideDeltas = opts.activeSnap ? computeActiveWeatherDeltas(opts.activeSnap, opts.liveFeeds) : {};
  const deltaKey = Object.keys(overrideDeltas)
    .sort()
    .map((k) => `${k}:${Number((overrideDeltas as Record<string, number>)[k]).toFixed(1)}`)
    .join(',');
  const factorKey = `${factors.snowWearRate.toFixed(1)}|${factors.recklessness.toFixed(2)}|${factors.powderAffinity.toFixed(2)}|${factors.liftSpeed.toFixed(2)}`;

  const snapshotsByResort: Record<string, MountainConditionsSnapshot> = {};
  const telemetryByResort: Record<string, SimulationTelemetry> = {};

  for (const resort of resorts) {
    if (opts.activeSnap && opts.activeSnap.resort.id === resort.id && opts.activeTelemetry) {
      snapshotsByResort[resort.id] = opts.activeSnap;
      telemetryByResort[resort.id] = opts.activeTelemetry;
      continue;
    }

    const livePayload = opts.liveFeeds?.[resort.id];
    const cacheKey = `${resort.id}|${opts.scenarioId}|${opts.season}|${qHour}|${opts.equipmentMode}|${qCrowd}|${skillMix}|${singlesOpen ? 1 : 0}|${factorKey}|${livePayload ? `${livePayload.fetchedAtMs}:${livePayload.targetDay ?? 'today'}:${livePayload.forecastDate ?? ''}` : 'preset'}|${deltaKey}`;
    let res = BENCHMARK_RESULT_CACHE.get(cacheKey);
    if (!res) {
      const sector = getResortSectorTerrain(resort.id);
      res = benchmarkSim.runPhysicsBenchmark({
        resort,
        sector,
        scenarioId: opts.scenarioId,
        season: opts.season,
        selectedHour: qHour,
        equipmentMode: opts.equipmentMode,
        skierCount: qCrowd,
        skillMix,
        singlesLineOpen: singlesOpen,
        factors,
        livePayload,
        overrideDeltas,
      });
      if (BENCHMARK_RESULT_CACHE.size > 160) {
        BENCHMARK_RESULT_CACHE.clear();
      }
      BENCHMARK_RESULT_CACHE.set(cacheKey, res);
    }

    snapshotsByResort[resort.id] = res.snap;
    telemetryByResort[resort.id] = res.telemetry;
  }

  return computeRegionalRecommendation({
    regionId: opts.regionId,
    customResortIds: opts.customResortIds,
    customRegionName: opts.customRegionName,
    scenarioId: opts.scenarioId,
    season: opts.season,
    equipmentMode: opts.equipmentMode,
    riderProfile: opts.riderProfile,
    liveFeeds: opts.liveFeeds,
    snapshotsByResort,
    telemetryByResort,
    activeSnap: opts.activeSnap,
    activeTelemetry: opts.activeTelemetry,
    units: opts.units ?? 'metric',
  });
}

// Both the worker and the main-thread fallback must use the actual sector of
// every ranked resort. A failed import leaves the last successful comparison visible.
export async function loadRegionalPhysicsRecommendation(ctx: BenchmarkComparisonContext): Promise<RegionalRecommendation> {
  await Promise.all(resolveBenchmarkResorts(ctx).map(resort => loadBakedSectorSpec(resort.id)));
  return evaluateRegionalPhysicsRecommendation(ctx);
}

interface PendingBenchmarkJob {
  reqId: number;
  key: string;
  ctx: BenchmarkComparisonContext;
  onResult: (rec: RegionalRecommendation) => void;
  onError?: (err: unknown) => void;
}

/**
 * Coalesces rapid benchmark requests per key and cancels delivery of stale results
 * whenever a newer request has superseded an in-flight computation.
 */
export class BenchmarkRequestCoordinator {
  private seq = 0;
  private readonly latestReqIdByKey = new Map<string, number>();
  private readonly pendingByKey = new Map<string, PendingBenchmarkJob>();
  private inFlight = false;

  constructor(private readonly runner: (ctx: BenchmarkComparisonContext) => Promise<RegionalRecommendation>) {}

  public schedule(
    key: string,
    ctx: BenchmarkComparisonContext,
    onResult: (rec: RegionalRecommendation) => void,
    onError?: (err: unknown) => void,
  ): number {
    const reqId = ++this.seq;
    this.latestReqIdByKey.set(key, reqId);
    const job: PendingBenchmarkJob = { reqId, key, ctx, onResult, onError };
    if (this.inFlight) {
      this.pendingByKey.set(key, job);
      return reqId;
    }
    this.dispatch(job);
    return reqId;
  }

  public getLatestReqId(key: string): number {
    return this.latestReqIdByKey.get(key) ?? 0;
  }

  private dispatch(job: PendingBenchmarkJob): void {
    this.inFlight = true;
    void this.runner(job.ctx)
      .then((rec) => {
        if (job.reqId === this.latestReqIdByKey.get(job.key)) {
          job.onResult(rec);
        }
      })
      .catch((err) => {
        if (job.reqId === this.latestReqIdByKey.get(job.key)) {
          job.onError?.(err);
        }
      })
      .finally(() => {
        this.inFlight = false;
        const nextEntry = this.pendingByKey.entries().next();
        if (!nextEntry.done) {
          const [nextKey, nextJob] = nextEntry.value;
          this.pendingByKey.delete(nextKey);
          this.dispatch(nextJob);
        }
      });
  }
}

let workerCoordinator: BenchmarkRequestCoordinator | null = null;
const fallbackCoordinator = new BenchmarkRequestCoordinator(loadRegionalPhysicsRecommendation);
let workerFailed = false;
let workerMsgSeq = 0;

function getOrCreateWorkerCoordinator(): BenchmarkRequestCoordinator | null {
  if (workerCoordinator) return workerCoordinator;
  if (workerFailed || typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(new URL('./resortBenchmark.worker.ts', import.meta.url), {
      type: 'module',
    });
    const resolvers = new Map<
      number,
      { resolve: (r: RegionalRecommendation) => void; reject: (err: unknown) => void; fallback: () => void }
    >();
    worker.onmessage = (
      e: MessageEvent<{ reqId: number; key: string; rec?: RegionalRecommendation; error?: string }>,
    ) => {
      const entry = resolvers.get(e.data.reqId);
      if (!entry) return;
      resolvers.delete(e.data.reqId);
      if (e.data.rec) entry.resolve(e.data.rec);
      else entry.reject(new Error(e.data.error ?? 'Worker benchmark failed'));
    };
    worker.onerror = () => {
      workerFailed = true;
      worker.terminate();
      resolvers.forEach((entry) => entry.fallback());
      resolvers.clear();
    };

    workerCoordinator = new BenchmarkRequestCoordinator((ctx) => {
      return new Promise<RegionalRecommendation>((resolve, reject) => {
        if (workerFailed) {
          loadRegionalPhysicsRecommendation(ctx).then(resolve, reject);
          return;
        }
        const reqId = ++workerMsgSeq;
        resolvers.set(reqId, {
          resolve,
          reject,
          fallback: () => {
            loadRegionalPhysicsRecommendation(ctx).then(resolve, reject);
          },
        });
        try {
          worker.postMessage({ reqId, key: 'bench', ctx });
        } catch {
          resolvers.delete(reqId);
          workerFailed = true;
          loadRegionalPhysicsRecommendation(ctx).then(resolve, reject);
        }
      });
    });
    return workerCoordinator;
  } catch {
    workerFailed = true;
    return null;
  }
}

export function scheduleRegionalPhysicsRecommendation(
  key: 'active' | 'picker',
  opts: BenchmarkComparisonContext,
  onResult: (rec: RegionalRecommendation) => void,
  onError?: (err: unknown) => void,
): void {
  const coordinator = getOrCreateWorkerCoordinator() ?? fallbackCoordinator;
  coordinator.schedule(key, opts, onResult, onError);
}

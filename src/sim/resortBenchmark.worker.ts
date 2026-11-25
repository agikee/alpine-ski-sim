import { BAKED_RESORT_SECTORS } from './resorts/bakedSectors.ts';
import { registerBakedSectorSpecs } from './resorts/sectorLoader.ts';
import {
  evaluateRegionalPhysicsRecommendation,
  type BenchmarkComparisonContext,
} from './ResortPhysicsBenchmark.ts';
import type { RegionalRecommendation } from './types.ts';

registerBakedSectorSpecs(BAKED_RESORT_SECTORS);

export interface BenchmarkWorkerRequest {
  reqId: number;
  key: string;
  ctx: BenchmarkComparisonContext;
}

export interface BenchmarkWorkerResponse {
  reqId: number;
  key: string;
  rec?: RegionalRecommendation;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((e: MessageEvent<BenchmarkWorkerRequest>) => void) | null;
  postMessage: (msg: BenchmarkWorkerResponse) => void;
};

workerScope.onmessage = (e: MessageEvent<BenchmarkWorkerRequest>): void => {
  const { reqId, key, ctx } = e.data;
  try {
    const rec = evaluateRegionalPhysicsRecommendation(ctx);
    workerScope.postMessage({ reqId, key, rec });
  } catch (err) {
    workerScope.postMessage({
      reqId,
      key,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

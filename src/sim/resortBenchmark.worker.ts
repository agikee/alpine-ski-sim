import {
  loadRegionalPhysicsRecommendation,
  type BenchmarkComparisonContext,
} from './ResortPhysicsBenchmark.ts';
import type { RegionalRecommendation } from './types.ts';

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

workerScope.onmessage = async (e: MessageEvent<BenchmarkWorkerRequest>) => {
  const { reqId, key, ctx } = e.data;
  try {
    const rec = await loadRegionalPhysicsRecommendation(ctx);
    workerScope.postMessage({ reqId, key, rec });
  } catch (err) {
    workerScope.postMessage({
      reqId,
      key,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

export interface IntentPrefetcher {
  schedule: (key: string, task: () => void, delayMs?: number) => void;
  cancel: () => void;
  hasPrefetched: (key: string) => boolean;
}

export function shouldSkipPrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (navigator.onLine === false) return true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return conn?.saveData === true;
}

export function createIntentPrefetcher(options?: {
  defaultDelayMs?: number;
  shouldSkip?: () => boolean;
}): IntentPrefetcher {
  const defaultDelayMs = options?.defaultDelayMs ?? 80;
  const shouldSkip = options?.shouldSkip ?? shouldSkipPrefetch;
  const prefetchedKeys = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = (key: string, task: () => void, delayMs = defaultDelayMs): void => {
    if (!key || prefetchedKeys.has(key) || shouldSkip()) return;
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      if (prefetchedKeys.has(key) || shouldSkip()) return;
      prefetchedKeys.add(key);
      task();
    }, delayMs);
  };

  return {
    schedule,
    cancel,
    hasPrefetched: (key: string) => prefetchedKeys.has(key),
  };
}

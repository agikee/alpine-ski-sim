import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIntentPrefetcher } from '../src/ui/intentPrefetch.ts';

describe('intentPrefetch', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('delays prefetch until intent settles and deduplicates repeat keys', () => {
    vi.useFakeTimers();
    const prefetcher = createIntentPrefetcher({ defaultDelayMs: 80, shouldSkip: () => false });
    const run = vi.fn();

    prefetcher.schedule('sector:vail-co', run);
    vi.advanceTimersByTime(79);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(prefetcher.hasPrefetched('sector:vail-co')).toBe(true);

    prefetcher.schedule('sector:vail-co', run);
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('cancels pending prefetch if pointer leaves before delay elapses', () => {
    vi.useFakeTimers();
    const prefetcher = createIntentPrefetcher({ defaultDelayMs: 80, shouldSkip: () => false });
    const run = vi.fn();

    prefetcher.schedule('network:heavenly-tahoe', run);
    vi.advanceTimersByTime(40);
    prefetcher.cancel();
    vi.advanceTimersByTime(100);

    expect(run).not.toHaveBeenCalled();
    expect(prefetcher.hasPrefetched('network:heavenly-tahoe')).toBe(false);
  });

  it('replaces an earlier pending prefetch when hovering a new item', () => {
    vi.useFakeTimers();
    const prefetcher = createIntentPrefetcher({ defaultDelayMs: 80, shouldSkip: () => false });
    const first = vi.fn();
    const second = vi.fn();

    prefetcher.schedule('sector:first', first);
    vi.advanceTimersByTime(50);
    prefetcher.schedule('sector:second', second);
    vi.advanceTimersByTime(80);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('skips prefetching when offline or Save-Data is active', () => {
    vi.useFakeTimers();
    let skip = true;
    const prefetcher = createIntentPrefetcher({ defaultDelayMs: 80, shouldSkip: () => skip });
    const run = vi.fn();

    prefetcher.schedule('sector:offline', run);
    vi.advanceTimersByTime(200);
    expect(run).not.toHaveBeenCalled();

    skip = false;
    prefetcher.schedule('sector:offline', run);
    vi.advanceTimersByTime(80);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

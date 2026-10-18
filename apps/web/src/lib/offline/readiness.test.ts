import { describe, expect, it, vi } from 'vitest';
import { whenQuiet } from '$lib/perf/idle';
import { READINESS_FRESH_MS, familyIsFresh } from './readiness.svelte';

/** Perf PR 4 (perf-plan §2.6.10): the readiness save waits and skips what is fresh. */
describe('offline readiness gating', () => {
  it('skips a family the read cache wrote within the window, in this launch or an earlier one', () => {
    const now = 1_000_000_000;
    expect(familyIsFresh(now - 60_000, now)).toBe(true);
    expect(familyIsFresh(now - READINESS_FRESH_MS, now)).toBe(false);
    expect(familyIsFresh(undefined, now)).toBe(false);
  });

  it('starts only once the first screen stopped fetching', async () => {
    let fetching = 3;
    const sleep = vi.fn(async () => {
      fetching--;
    });
    await whenQuiet({ isFetching: () => fetching }, 15_000, sleep);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(fetching).toBe(0);
  });

  it('gives up waiting after the cap (a poll that never stops)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const sleep = vi.fn(async (ms: number) => {
        vi.setSystemTime(Date.now() + ms);
      });
      await whenQuiet({ isFetching: () => 1 }, 1_000, sleep);
      expect(sleep).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

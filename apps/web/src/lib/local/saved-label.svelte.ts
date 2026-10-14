import { onReadFreshness, readFreshness, savedLabel, type SavedLabel } from '@ocopus/client-core';
import { readCache } from './store';

export interface SavedFamily {
  readonly key: readonly unknown[];
  /** Open orders, tables, KDS boards, stock: quiet after 60 s instead of 10 min. */
  readonly volatile: boolean;
  /** The last refetch failed (data still shown). */
  readonly failed: boolean;
}

/**
 * The "Offline · saved 10:42" label for a class-A screen (read-layer-brief
 * §5.5, D-R9): it lives in the screen's connection indicator, escalates to
 * a quiet inline note after 30 min (volatile) / 6 h (stable), and never
 * flashes during the 2.5 s boot grace.
 */
export function useSavedLabel(
  families: () => readonly SavedFamily[],
  live: () => boolean,
  timeZone: () => string,
): { readonly current: SavedLabel | null } {
  const bootAt = Date.now();
  let tick = $state(0);
  $effect(() => {
    const stop = onReadFreshness(() => (tick += 1));
    const timer = setInterval(() => (tick += 1), 15_000);
    return () => {
      stop();
      clearInterval(timer);
    };
  });
  const current = $derived.by(() => {
    void tick;
    const now = Date.now();
    return savedLabel({
      live: live(),
      families: families().map((f) => ({
        volatile: f.volatile,
        failed: f.failed,
        freshness: readFreshness(f.key),
      })),
      bootAt,
      now,
      skewMs: readCache ? readCache.now() - now : 0,
      timeZone: timeZone(),
    });
  });
  return {
    get current() {
      return current;
    },
  };
}

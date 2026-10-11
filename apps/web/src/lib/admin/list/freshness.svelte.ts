import { ADMIN_LIST_STALE_MS, ADMIN_LIVE_POLL_MS } from '@ocopus/client-core';
import { onMount } from 'svelte';

/**
 * Freshness for admin lists (admin-tables brief): a short stale time, a
 * refetch on window focus and on every return to the page (the cached rows
 * show at once, the latest replace them), and for live-ish lists a poll
 * that runs only while the tab is visible.
 */
export const listFreshness = {
  staleTime: ADMIN_LIST_STALE_MS,
  refetchOnWindowFocus: true,
  refetchOnMount: 'always',
} as const;

/** Document visibility as a rune; call during component init. */
export function pageVisibility(): { readonly visible: boolean } {
  let visible = $state(true);
  onMount(() => {
    const sync = () => (visible = document.visibilityState === 'visible');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  });
  return {
    get visible() {
      return visible;
    },
  };
}

/** A list's filters as an export query: everything but the sort, as strings. */
export function exportFilters(params: Record<string, string | number>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === 'sortBy' || k === 'sortOrder' || k === 'page' || k === 'asOf') continue;
    out[k] = String(v);
  }
  return out;
}

/** Poll options for a live-ish list, paused while the tab is hidden. */
export function livePoll(visible: boolean, every = ADMIN_LIVE_POLL_MS) {
  return {
    refetchInterval: visible ? every : (false as const),
    refetchIntervalInBackground: false,
  };
}

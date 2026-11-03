import {
  ADMIN_LIST_STALE_MS,
  ADMIN_LIVE_POLL_MS,
  formatRelative,
  resultCount,
} from '@ocopus/client-core';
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

/**
 * "Updated 2 minutes ago" for a query's `dataUpdatedAt` (ms), ticking every
 * 15 s; empty before the first read. Call during component init. It goes
 * on a header's meta line or a list's count line, beside a Refresh button.
 */
export function updatedWords(updatedAt: () => number): { readonly words: string } {
  let now = $state(Date.now());
  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(tick);
  });
  return {
    get words() {
      const at = updatedAt();
      return at ? `Updated ${formatRelative(at, Math.max(now, at))}` : '';
    },
  };
}

/**
 * A list's meta line for its page header (archetypes.md §1: "9 outlets ·
 * Updated 10:42"): the count (with "match" while filtered), any extra fact,
 * and when the rows were read. `null` before the first read.
 */
export function listMeta(options: {
  total: number | null | undefined;
  noun: readonly [string, string];
  filtered: boolean;
  updated: string;
  extra?: string | null;
}): string | null {
  const { total, noun, filtered, updated, extra } = options;
  if (total === null || total === undefined) return updated || null;
  return [`${resultCount(total, noun)}${filtered ? ' match' : ''}`, extra, updated]
    .filter(Boolean)
    .join(' · ');
}

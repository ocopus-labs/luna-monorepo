import { QueryClient, type QueryClientConfig } from '@tanstack/query-core';
import { ApiError } from '@ocopus/contract';
import { trackFetchStarts } from './live';

/**
 * The query layer (PRD 00 §6). There is no shared GET cache: every query has
 * its own key and the HTTP client sends `cache: 'no-store'`. Invalidation is
 * by key (see `keys.ts`), never by URL.
 *
 * Perf PR 4 (perf-plan §2.1.1): data stays fresh for 30 s, so revisiting a
 * screen or remounting the shell doesn't refetch everything it shows. Live
 * keys (orders and the kitchen board, which the realtime room refreshes) are
 * stale at once and also refetch when the window regains focus; nothing
 * else refetches on focus unless its query asks to. A query can still set
 * its own `staleTime`. A write still refreshes what it changed by
 * invalidating its keys, whatever their `staleTime`.
 */

/** How long a non-live query's data counts as fresh (perf-plan §2.1.1). */
export const DEFAULT_STALE_MS = 30_000;

/**
 * Keys the realtime room keeps current: every business orders view
 * (`['biz', id, 'orders', …]`, the kitchen board included) and the public
 * boards (`['display', slug]`). A key ending in `'past'` is a closed range
 * (yesterday's summary) and isn't live.
 */
export function isLiveQueryKey(key: readonly unknown[]): boolean {
  if (key[key.length - 1] === 'past') return false;
  if (key[0] === 'display') return true;
  return key[0] === 'biz' && key[2] === 'orders';
}

export const MAX_QUERY_RETRIES = 3;

/**
 * Automatic retry only for reads that failed for a transient reason
 * (network, timeout, 408, 5xx) — never for a 4xx (`FND-FR-37`). Mutations are
 * never retried here: a write is retried only with an idempotency key, by the
 * attempt store (§8).
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (!(error instanceof ApiError)) return false;
  return error.status === 0 || error.status === 408 || error.status >= 500;
}

/** Exponential backoff: 1 s, 2 s, 4 s … capped at 30 s. */
export function retryDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 30_000);
}

export function createQueryClient(config: QueryClientConfig = {}): QueryClient {
  const client = new QueryClient({
    ...config,
    defaultOptions: {
      ...config.defaultOptions,
      queries: {
        staleTime: (query) => (isLiveQueryKey(query.queryKey) ? 0 : DEFAULT_STALE_MS),
        gcTime: 5 * 60_000,
        retry: shouldRetryQuery,
        retryDelay,
        refetchOnWindowFocus: (query) => isLiveQueryKey(query.queryKey),
        ...config.defaultOptions?.queries,
      },
      mutations: {
        retry: false,
        ...config.defaultOptions?.mutations,
      },
    },
  });
  // `invalidateLive` tells a fetch that predates an event from one that doesn't.
  trackFetchStarts(client);
  return client;
}

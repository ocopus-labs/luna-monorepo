import { QueryClient, type QueryClientConfig } from '@tanstack/query-core';
import { ApiError } from '@ocopus/contract';

/**
 * The query layer (PRD 00 §6). There is no shared GET cache: every query has
 * its own key, data is stale immediately (`staleTime: 0`), and the HTTP client
 * sends `cache: 'no-store'`. A query that wants caching opts in with its own
 * `staleTime`. Invalidation is by key (see `keys.ts`), never by URL.
 */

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
  return new QueryClient({
    ...config,
    defaultOptions: {
      ...config.defaultOptions,
      queries: {
        staleTime: 0,
        gcTime: 5 * 60_000,
        retry: shouldRetryQuery,
        retryDelay,
        refetchOnWindowFocus: true,
        ...config.defaultOptions?.queries,
      },
      mutations: {
        retry: false,
        ...config.defaultOptions?.mutations,
      },
    },
  });
}

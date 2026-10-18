import type { InvalidateQueryFilters, Query, QueryClient } from '@tanstack/query-core';

/**
 * Refreshing a screen after a realtime event without asking twice
 * (perf-plan §2.3): an event says "something changed at about `since`".
 *
 * - A query whose current fetch started after `since` already reads the
 *   change: it is left alone (no duplicate request, nothing cancelled).
 * - A query fetching from before `since` can't have it: it finishes, then
 *   fetches once more (only if it succeeded; a failure stays on screen).
 * - Everything else is invalidated as usual (refetched when on screen,
 *   marked stale otherwise), with `cancelRefetch: false`.
 *
 * When each fetch started is read from the query cache's own `fetch`
 * notifications, recorded per client from the first call on; a query with
 * no recorded start counts as older than any change.
 */

const starts = new WeakMap<QueryClient, Map<string, number>>();

function fetchStarts(client: QueryClient): Map<string, number> {
  const known = starts.get(client);
  if (known) return known;
  const map = new Map<string, number>();
  starts.set(client, map);
  client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'fetch') {
      map.set(event.query.queryHash, Date.now());
    } else if (event.type === 'removed') {
      map.delete(event.query.queryHash);
    }
  });
  return map;
}

/** Record fetch starts from now on (`createQueryClient` does it at boot). */
export function trackFetchStarts(client: QueryClient): void {
  fetchStarts(client);
}

export async function invalidateLive(
  client: QueryClient,
  filters: InvalidateQueryFilters,
  since: number = Date.now(),
): Promise<void> {
  const m = fetchStarts(client);
  const matches = client.getQueryCache().findAll(filters);
  const older = (q: Query) => (m.get(q.queryHash) ?? 0) < since;
  const behind = matches.filter((q) => older(q) && q.state.fetchStatus === 'fetching');
  const due = new Set(matches.filter((q) => older(q) && q.state.fetchStatus !== 'fetching'));
  // Fetches from before the change: let them land, then ask again once. A
  // fetch that failed isn't repeated: the screen shows its error and Retry
  // (and asking again would put a query with no data back to loading).
  for (const q of behind) {
    void q.promise?.then(
      () => {
        if ((m.get(q.queryHash) ?? 0) >= since) return;
        return client.invalidateQueries(
          { queryKey: q.queryKey, exact: true },
          { cancelRefetch: false },
        );
      },
      () => undefined,
    );
  }
  if (due.size === 0) return;
  await client.invalidateQueries(
    {
      ...filters,
      predicate: (q) => due.has(q) && (filters.predicate ? filters.predicate(q) : true),
    },
    { cancelRefetch: false },
  );
}

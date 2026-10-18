import type { AnalyticsRangeQuery } from 'src/lib/reporting';

/**
 * How long one computed home is served (perf PR 2), per business, manager
 * or not, and query. Order, table and stock events retire it at once (the
 * analytics version, plus this instance's own generation synchronously), so
 * the bound only covers what no event announces (a drawer opened, an
 * expense filed, a clock-in): those lines may lag by up to this long, like
 * the dashboard's socket refresh. `HOME_CACHE_TTL_MS=0` turns it off.
 */
export const HOME_CACHE_TTL_MS = (() => {
  const raw = Number(process.env.HOME_CACHE_TTL_MS);
  return process.env.HOME_CACHE_TTL_MS !== undefined &&
    Number.isFinite(raw) &&
    raw >= 0
    ? raw
    : 10_000;
})();

/** Query params in a stable order (the cache key). */
export function stableRangeQuery(q: AnalyticsRangeQuery): string {
  return (['from', 'to', 'startDate', 'endDate', 'period'] as const)
    .map((k) => `${k}=${q?.[k] ?? ''}`)
    .join('&');
}

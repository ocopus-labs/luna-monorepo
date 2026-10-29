const MAX_PAGE_LIMIT = 100;
const DEFAULT_PAGE_LIMIT = 20;

/**
 * Clamp pagination parameters to safe defaults.
 * Prevents DoS via large limit values.
 */
export function clampPagination(
  limit?: string | number,
  offset?: string | number,
): { limit: number; offset: number } {
  const parsedLimit =
    typeof limit === 'string'
      ? parseInt(limit, 10)
      : (limit ?? DEFAULT_PAGE_LIMIT);
  const parsedOffset =
    typeof offset === 'string' ? parseInt(offset, 10) : (offset ?? 0);

  return {
    limit: Math.min(
      Math.max(1, isNaN(parsedLimit) ? DEFAULT_PAGE_LIMIT : parsedLimit),
      MAX_PAGE_LIMIT,
    ),
    offset: Math.max(0, isNaN(parsedOffset) ? 0 : parsedOffset),
  };
}

/** What a service read lists when its caller sends no `limit`. */
export const SERVICE_DEFAULT_PAGE_LIMIT = 50;

/**
 * CH-FX3: a service read's page, by the same rules as the HTTP query
 * (`clampPagination`): `limit` 1–100 (0 or less reads as 1, never as "the
 * default"), `offset` ≥ 0. With no `limit` it lists
 * `SERVICE_DEFAULT_PAGE_LIMIT` rows (the routes clamp first, default 20).
 */
export function clampServicePage(
  limit?: number,
  offset?: number,
): { limit: number; offset: number } {
  return clampPagination(limit ?? SERVICE_DEFAULT_PAGE_LIMIT, offset);
}

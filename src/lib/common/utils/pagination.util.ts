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

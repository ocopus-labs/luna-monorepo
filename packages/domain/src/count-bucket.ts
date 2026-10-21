/**
 * Count buckets for product events (PostHog plan §1.5), in their own module
 * so a screen that only buckets a count doesn't pull the whole event
 * catalog into its first render.
 */

/** Count buckets: a batch size is reported as one of these, never exactly. */
export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-100', 'over_100'] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

/** The bucket a count falls in (a negative or non-finite count is `0`). */
export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n === 1) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return 'over_100';
}

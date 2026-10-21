/**
 * The `product-analytics` queue's jobs (PostHog plan PR 6). Shared by the
 * outbox poller (which enqueues them) and the processor.
 */

/** Outbox row type written by a staff erasure. */
export const ANALYTICS_PERSON_DELETE = 'analytics.person_delete';

/** Retries before the job fails for good (then the audit row is written). */
export const PRODUCT_ANALYTICS_ATTEMPTS = 5;
/** First retry delay; doubles on each attempt (30 s, 1 m, 2 m, 4 m). */
export const PRODUCT_ANALYTICS_BACKOFF_MS = 30_000;

export interface PersonDeleteJobData {
  type: typeof ANALYTICS_PERSON_DELETE;
  /** The pseudonymous id the staff app identified them with: the user id. */
  distinctId: string;
  occurredAt?: string;
  /** 429 deferrals so far (they don't spend an attempt, but are capped). */
  rateLimited?: number;
}

/**
 * BullMQ job id: one job per person, so the poller's at-least-once
 * re-enqueue (a lease that ran out before the row was marked) is a no-op.
 * BullMQ refuses `:` in custom ids; a user id never contains one.
 */
export function analyticsJobId(type: string, distinctId: string): string {
  return `${type}-${distinctId}`.replace(/:/g, '_');
}

import { ApiError, toPresentedError } from '@ocopus/client-core';

/**
 * How an orders write failed, for the copy the PRD asks for (ORD-FR-03,
 * -28, -48, -57; §7). Every case refetches the affected order; only the
 * sentence differs.
 */
export type WriteFailure =
  | { kind: 'changed'; message: string }
  | { kind: 'decided'; message: string }
  | { kind: 'refund-required'; message: string }
  /** BE-44: a reject's gateway refund hasn't been confirmed; try again later. */
  | { kind: 'refund-pending'; message: string }
  /** BE-44: the gateway refused the refund; nothing was refunded. */
  | { kind: 'refund-failed'; message: string }
  | { kind: 'manager'; message: string }
  | { kind: 'rate-limited'; message: string; retryAfter: number }
  | { kind: 'read-only'; message: string }
  | { kind: 'other'; message: string };

/** 409 codes that mean "the order moved under you": refetch, nothing else to say. */
const CONFLICT_CODES: ReadonlySet<string> = new Set(['ORDER_CHANGED']);

export function classifyWrite(failure: unknown): WriteFailure {
  const presented = toPresentedError(failure);
  if (failure instanceof ApiError) {
    const code = failure.code;
    if (code === 'ORDER_ALREADY_DECIDED') {
      const rejecting =
        (failure.details as { rejecting?: unknown } | undefined)?.rejecting === true;
      return {
        kind: 'decided',
        message: rejecting
          ? 'Someone else is rejecting this order and refunding it.'
          : 'Already handled by someone else.',
      };
    }
    if (code === 'REFUND_REQUIRED') return { kind: 'refund-required', message: presented.message };
    if (code === 'GATEWAY_REFUND_PENDING' || code === 'REFUND_IN_PROGRESS') {
      return { kind: 'refund-pending', message: presented.message };
    }
    if (code === 'GATEWAY_REFUND_FAILED')
      return { kind: 'refund-failed', message: presented.message };
    if (code === 'PAID_ORDER_EDIT_REQUIRES_MANAGER' || code === 'ORDER_APPROVAL_REQUIRES_MANAGER') {
      return {
        kind: 'manager',
        message:
          code === 'PAID_ORDER_EDIT_REQUIRES_MANAGER'
            ? 'A manager must change a paid order.'
            : 'A manager must accept or reject this order.',
      };
    }
    if (failure.status === 429) {
      return {
        kind: 'rate-limited',
        message: presented.message,
        retryAfter: failure.retryAfterSeconds ?? 2,
      };
    }
    if (code === 'FEATURE_GRACE_READONLY') return { kind: 'read-only', message: presented.message };
    // Only the real race reads as "changed": the order service's
    // optimistic-lock 409, or a 409 with no code. Every other coded 409
    // (ORDER_NOT_CANCELLABLE, ORDER_RECALL_NOT_ALLOWED, …) says what the
    // server said (qr-ordering-simple-brief §5).
    if (failure.status === 409 && (!code || CONFLICT_CODES.has(code))) {
      return { kind: 'changed', message: 'Someone else just changed this order. It’s updated now.' };
    }
  }
  return { kind: 'other', message: presented.message };
}

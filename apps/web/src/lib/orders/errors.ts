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
          ? 'Another manager is rejecting this order and refunding it.'
          : 'Already handled by another manager.',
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
    if (failure.status === 409) {
      return { kind: 'changed', message: 'Changed by someone else — updated.' };
    }
  }
  return { kind: 'other', message: presented.message };
}

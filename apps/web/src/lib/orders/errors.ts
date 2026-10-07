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
  | { kind: 'manager'; message: string }
  | { kind: 'rate-limited'; message: string; retryAfter: number }
  | { kind: 'read-only'; message: string }
  | { kind: 'other'; message: string };

export function classifyWrite(failure: unknown): WriteFailure {
  const presented = toPresentedError(failure);
  if (failure instanceof ApiError) {
    const code = failure.code;
    if (code === 'ORDER_ALREADY_DECIDED') {
      return { kind: 'decided', message: 'Already handled by another manager.' };
    }
    if (code === 'REFUND_REQUIRED') return { kind: 'refund-required', message: presented.message };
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
      return { kind: 'rate-limited', message: presented.message, retryAfter: failure.retryAfterSeconds ?? 2 };
    }
    if (code === 'FEATURE_GRACE_READONLY') return { kind: 'read-only', message: presented.message };
    if (failure.status === 409) {
      return { kind: 'changed', message: 'Changed by someone else — updated.' };
    }
  }
  return { kind: 'other', message: presented.message };
}

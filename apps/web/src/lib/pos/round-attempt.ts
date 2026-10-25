import { ApiError, outcomeUnknown } from '@ocopus/client-core';

/**
 * What a failed round (`POST …/orders/:id/items`) means for its idempotency
 * key. The key is what stops a retry after a lost response from adding the
 * round twice, so it is released only when the server has said, after
 * looking the key up, that nothing was added under it.
 *
 * The server checks the key before anything else in the service (a match is
 * replayed, other lines under it are 409 `IDEMPOTENCY_KEY_REUSED`), then
 * prices the lines and edits the order. The guards and the rate limit
 * answer before that lookup: a 401, a 403 or a 429 says nothing about an
 * earlier try of the same round. (One 403 comes after it, a paid order that
 * needs a manager; keeping the key there too is the safe side.) A malformed body can't be the reason (the
 * same builder made the first try), and every other refusal (the order no
 * longer takes items, a line is off the menu or out of stock, the invoice
 * is issued) comes after the lookup.
 */
export type RoundFailureKind =
  /** No answer: the round may or may not be on the order. Retry the same key. */
  | 'unknown'
  /** The key already holds this round (other lines were sent under it): it went in. */
  | 'went-through'
  /** Refused before the key was looked up while an earlier try is unresolved: keep the key. */
  | 'retry-later'
  /** Refused for this request, and nothing was added under the key: release it. */
  | 'refused';

const BEFORE_KEY_LOOKUP: ReadonlySet<number> = new Set([401, 403, 429]);

/**
 * @param retrying the request resent the key of an earlier try whose outcome
 *   was unknown (the round's attempt was unresolved when it was sent).
 */
export function roundFailureKind(failure: unknown, retrying: boolean): RoundFailureKind {
  if (outcomeUnknown(failure)) return 'unknown';
  const code = failure instanceof ApiError ? (failure.code ?? null) : null;
  if (code === 'IDEMPOTENCY_KEY_REUSED') return 'went-through';
  if (!retrying) return 'refused';
  const status = failure instanceof ApiError ? failure.status : 0;
  return BEFORE_KEY_LOOKUP.has(status) ? 'retry-later' : 'refused';
}

// ── Which key a send uses ───────────────────────────────────────────────

/** The part of the till's cart a send decision reads. */
interface AttemptCart {
  readonly attempt: {
    readonly key: string;
    readonly hash: string;
    readonly unresolved: boolean;
    readonly orderId?: string;
    readonly orderNumber?: string;
  } | null;
}

export type CreatePlan =
  /** The cart already created this order: read it back, never POST again. */
  | { readonly kind: 'resume'; readonly orderId: string; readonly orderNumber: string | null }
  /** POST the order under `key`; `retrying` = an earlier try's outcome is unknown. */
  | { readonly kind: 'create'; readonly key: string; readonly retrying: boolean };

/**
 * Charge / Send for a new order (POS-FR-32). A placed cart resumes its
 * order whatever the menu says now; an unresolved attempt resends its key;
 * a resolved attempt for the same cart and menu (an older stored cart with
 * no order id) reuses its key, which the server replays; else a new key.
 */
export function createPlan(cart: AttemptCart, hash: string, mint: () => string): CreatePlan {
  const a = cart.attempt;
  if (a && !a.unresolved && a.orderId) {
    return { kind: 'resume', orderId: a.orderId, orderNumber: a.orderNumber ?? null };
  }
  if (a && (a.unresolved || a.hash === hash)) {
    return { kind: 'create', key: a.key, retrying: a.unresolved };
  }
  return { kind: 'create', key: mint(), retrying: false };
}

/**
 * A round's key: the unresolved attempt's (a retry after a lost response or
 * a reload, replayed by the server), else a new one. A resolved round never
 * lingers (the ticket is cleared once the round is on the bill).
 */
export function roundKey(
  cart: AttemptCart,
  mint: () => string,
): { readonly key: string; readonly retrying: boolean } {
  const a = cart.attempt;
  return a?.unresolved ? { key: a.key, retrying: true } : { key: mint(), retrying: false };
}

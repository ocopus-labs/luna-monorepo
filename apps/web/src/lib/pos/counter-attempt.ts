import { ApiError, drawerClosedRefusal, outcomeUnknown } from '@ocopus/client-core';

/**
 * ORD-3b: what a failed instant sale means for its idempotency key. The key
 * is the only thing that stops a retry from charging the customer twice, so
 * it is released only when the server has said, after looking the key up,
 * that nothing was recorded under it.
 *
 * `POST …/orders` checks the key first (a match is replayed, a different
 * body under it is 409 `IDEMPOTENCY_KEY_REUSED`), then prices and settles.
 * Errors raised before that lookup (a 401, a 403, the per-actor 429, the
 * body validation) say nothing about an earlier try of the same sale.
 */
export type CounterFailureKind =
  /** No answer: the sale may or may not have been recorded. Retry the same request. */
  | 'unknown'
  /** The key already holds a sale (a different body was sent under it): it went through. */
  | 'went-through'
  /** Refused before the key was looked up while an earlier try is unresolved: keep the key. */
  | 'retry-later'
  /** Refused for this request, and nothing is recorded under the key: release it. */
  | 'refused';

/** Refusals raised after the server's replay lookup: nothing was recorded under the key. */
const AFTER_KEY_LOOKUP: ReadonlySet<string> = new Set([
  'INSTANT_SALE_TOTAL_MISMATCH',
  'INSTANT_SALE_NOT_AVAILABLE',
  'CASH_DRAWER_CLOSED',
  'ITEM_OUT_OF_STOCK',
  'ORDER_ITEM_INVALID',
  'MANAGER_APPROVAL_EXPIRED',
]);

/**
 * @param retrying the request reused the key of an earlier try whose outcome
 *   was unknown (the cart's attempt was unresolved when it was sent).
 */
export function counterFailureKind(failure: unknown, retrying: boolean): CounterFailureKind {
  if (outcomeUnknown(failure)) return 'unknown';
  const code = failure instanceof ApiError ? (failure.code ?? null) : null;
  if (code === 'IDEMPOTENCY_KEY_REUSED') return 'went-through';
  if (!retrying) return 'refused';
  return code && AFTER_KEY_LOOKUP.has(code) ? 'refused' : 'retry-later';
}

/** The key is kept for every kind but `refused`. */
export function keepsKey(kind: CounterFailureKind): boolean {
  return kind !== 'refused';
}

/**
 * The exact request sent under a key, resent byte for byte while its outcome
 * is unknown (the tenders, late cash and prices of the first try, never
 * rebuilt from the screen). Memory only: after a reload the cart's attempt
 * still carries the key, and a rebuilt body that differs comes back
 * `went-through` rather than as a second sale.
 */
export interface PendingCounterSale<Body> {
  readonly key: string;
  readonly body: Body;
}

/** The body to send: the pending one when this is a retry of it, else `build(key)`. */
export function counterRequest<Body>(
  pending: PendingCounterSale<Body> | null,
  key: string,
  build: (key: string) => Body,
): PendingCounterSale<Body> {
  if (pending && pending.key === key) return pending;
  return { key, body: build(key) };
}

/** The cart's attempt: its idempotency key and the cart it was made for. */
export interface CounterAttempt {
  readonly key: string;
  readonly hash: string;
  readonly unresolved: boolean;
}

/**
 * CQ-3 (QA RE-5): the attempt a `refused` sale leaves on the cart. Nothing
 * is held under the key (the refusal came after the server's replay lookup),
 * so a refusal normally lets the next try mint a new key. A refusal for a
 * closed cash drawer keeps it, settled (`unresolved: false`): the cashier
 * opens the drawer in place and the same sale goes again under the same key
 * (rebuilt from the same tenders, so the same body). A change to the cart
 * changes its hash, and the next try then gets a new key anyway.
 */
export function attemptAfterRefusal(
  attempt: CounterAttempt | null | undefined,
  failure: unknown,
): CounterAttempt | null {
  if (!attempt || !drawerClosedRefusal(failure)) return null;
  return { ...attempt, unresolved: false };
}

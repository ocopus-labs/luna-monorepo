import { newAttemptKey } from '../pos/api';

/**
 * Refund attempts (PRD 04 ORD-FR-36, edge case 14). One client idempotency
 * key per refund attempt, kept per payment until the server gives a
 * definitive answer, so:
 * - every retry of the same attempt resends the same key (one refund row);
 * - closing and reopening the dialog after an unknown outcome resumes the
 *   attempt instead of minting a second refund;
 * - a new key is minted only after a definitive response (success, a 4xx
 *   refusal, or a pending-at-gateway state the server has recorded).
 *
 * In memory only: a key never outlives the tab, and no amount or reason is
 * stored anywhere but here (no PII).
 */

export interface RefundAttempt {
  readonly paymentId: string;
  readonly key: string;
  /** The body this key was minted for; a retry must send exactly this. */
  readonly amountMinor: bigint;
  readonly method: string;
  readonly reason: string;
  /** Lines returned to stock, part of the body the key was minted for. */
  readonly restock?: readonly { orderLineId: string; qty: number }[];
  /** The last request ended without a definitive response. */
  readonly unknown: boolean;
}

export interface RefundAttemptStore {
  /** The attempt in progress for a payment, if any. */
  get(paymentId: string): RefundAttempt | null;
  /**
   * The key to send for this refund. Reuses the open attempt when its body
   * matches (a retry); otherwise mints a new key, but only when no attempt is
   * stuck on an unknown outcome — that one must be resolved first.
   */
  begin(input: {
    paymentId: string;
    amountMinor: bigint;
    method: string;
    reason: string;
    restock?: readonly { orderLineId: string; qty: number }[];
  }): RefundAttempt;
  /** The request ended without a definitive response (timeout, network, 5xx). */
  markUnknown(paymentId: string): void;
  /** A definitive response: forget the attempt, so the next refund gets a new key. */
  settle(paymentId: string): void;
  clear(): void;
}

export class RefundAttemptLockedError extends Error {
  constructor(readonly attempt: RefundAttempt) {
    super('An earlier refund on this payment is still being checked.');
    this.name = 'RefundAttemptLockedError';
  }
}

const restockKey = (r: readonly { orderLineId: string; qty: number }[] | undefined) =>
  (r ?? [])
    .map((l) => `${l.orderLineId}:${l.qty}`)
    .sort()
    .join(',');

export function createRefundAttemptStore(mint: () => string = newAttemptKey): RefundAttemptStore {
  const attempts = new Map<string, RefundAttempt>();
  return {
    get: (paymentId) => attempts.get(paymentId) ?? null,
    begin(input) {
      const open = attempts.get(input.paymentId);
      if (open) {
        const same =
          open.amountMinor === input.amountMinor &&
          open.method === input.method &&
          open.reason === input.reason &&
          restockKey(open.restock) === restockKey(input.restock);
        if (same) return open;
        if (open.unknown) throw new RefundAttemptLockedError(open);
      }
      const attempt: RefundAttempt = { ...input, key: mint(), unknown: false };
      attempts.set(input.paymentId, attempt);
      return attempt;
    },
    markUnknown(paymentId) {
      const open = attempts.get(paymentId);
      if (open) attempts.set(paymentId, { ...open, unknown: true });
    },
    settle(paymentId) {
      attempts.delete(paymentId);
    },
    clear() {
      attempts.clear();
    },
  };
}

/** One store per tab, shared by every refund dialog. */
export const refundAttempts: RefundAttemptStore = createRefundAttemptStore();

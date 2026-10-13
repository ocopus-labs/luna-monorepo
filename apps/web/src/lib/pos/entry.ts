import type { PosCart } from '@ocopus/client-core';

/**
 * What the till does with a cart left on this device when it is opened for a
 * specific table (`?table=`) or a later round (`?addTo=`): the Captain floor
 * (NAT-04), the order page and the tables screen all open it that way. The
 * cart is kept per user and business, so a waiter who went back from the
 * till without sending still has those lines. They must never move silently
 * onto another table's bill or another order's round. Pure, so it is
 * unit-tested.
 */
export interface TillEntry {
  readonly tableId: string | null;
  readonly roundOrderId: string | null;
}

export type EntryPlan =
  /** Nothing asked for, or the cart is already for this table / round: leave it. */
  | { readonly kind: 'keep' }
  /** No unsent lines: clear any stale table or round, then apply the entry. */
  | { readonly kind: 'apply' }
  /** Unsent lines for something else: ask before discarding them. */
  | { readonly kind: 'confirm'; readonly lines: number }
  /** An order is still being placed (unknown outcome): it must be resolved first. */
  | { readonly kind: 'blocked' };

export function planTillEntry(cart: PosCart, entry: TillEntry): EntryPlan {
  if (!entry.tableId && !entry.roundOrderId) return { kind: 'keep' };
  const sameRound = !!entry.roundOrderId && cart.appendTo?.orderId === entry.roundOrderId;
  const sameTable =
    !entry.roundOrderId && !!entry.tableId && !cart.appendTo && cart.tableId === entry.tableId;
  if (sameRound || sameTable) return { kind: 'keep' };
  if (cart.attempt?.unresolved) return { kind: 'blocked' };
  const lines = cart.lines.reduce((n, l) => n + l.quantity, 0);
  return lines > 0 ? { kind: 'confirm', lines } : { kind: 'apply' };
}

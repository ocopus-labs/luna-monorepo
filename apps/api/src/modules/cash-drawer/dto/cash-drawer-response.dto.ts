/**
 * Response shapes for the cash drawer (BE-FIN-01, -22), for the OpenAPI
 * document. Every amount is a number in major units of `currency`, rounded to
 * the paisa from minor-unit arithmetic on the server; clients never sum.
 */

export class DrawerUserDto {
  id: string;
  name: string | null;
}

/** The reconciliation ledger of a session, computed on the server. */
export class DrawerTotalsDto {
  openingAmount: number;
  /** Cash sales (full and split) recorded into the drawer. */
  salesCount: number;
  salesTotal: number;
  /** Cash refunds handed back from the drawer. */
  refundsCount: number;
  refundsTotal: number;
  /** Cash paid out of the drawer (not offered in the web app yet). */
  payoutsCount: number;
  payoutsTotal: number;
  /**
   * RX-31: cash customers paid against their account into this drawer. In
   * the cash in and the expected amount, never in `salesTotal` (the sale was
   * counted when the bill was put on account, with no cash).
   */
  receiptsCount: number;
  receiptsTotal: number;
  /** Signed corrections recorded against the drawer. */
  adjustmentsCount: number;
  adjustmentsTotal: number;
  cashInCount: number;
  cashInTotal: number;
  cashOutCount: number;
  cashOutTotal: number;
  /** opening + cash in − cash out. */
  expectedAmount: number;
  /**
   * OFF-06: offline cash that arrived after this session closed (already in
   * the sales and expected amount): "₹X offline cash arrived after close".
   */
  lateCashCount: number;
  lateCashTotal: number;
  /**
   * QA P0-5: cash tips left in the drawer with a cash payment. In the cash in
   * and the expected amount (the notes are there), never in `salesTotal`.
   */
  tipsCount: number;
  tipsTotal: number;
}

export class DrawerMovementDto {
  id: string;
  kind: 'sale' | 'split_sale' | 'refund' | 'payout' | 'adjustment' | 'receipt';
  direction: 'in' | 'out';
  /** Signed: positive into the drawer, negative out of it. */
  amount: number;
  orderId: string | null;
  orderNumber: string | null;
  paymentId: string | null;
  performedBy: DrawerUserDto | null;
  performedAt: string;
  /** OFF-06: offline cash that synced after the session closed. */
  late?: boolean;
  /** QA P0-5: the cash tip inside `amount`, when the guest left one. */
  tip?: number;
}

export class DrawerSessionDto {
  id: string;
  status: 'open' | 'closed';
  currency: string;
  /**
   * True for a blind count (STAFF, or any role without money access): the
   * expected amount, the difference, the totals and the movements are left
   * out (null / empty), so the till never sees what it should hold.
   */
  blind: boolean;
  openingAmount: number;
  /** Stored at close; for an open session, the live expected amount. Null when `blind`. */
  expectedAmount: number | null;
  actualAmount: number | null;
  /** actual − expected: negative is short, positive is over. Null when `blind`. */
  difference: number | null;
  denominations: Record<string, number> | null;
  notes: string | null;
  openedAt: Date;
  closedAt: Date | null;
  openedBy: DrawerUserDto | null;
  closedBy: DrawerUserDto | null;
  /**
   * QA P2-7: whose shift the difference belongs to: always the person who
   * opened the drawer, even when a manager closed it for them.
   */
  varianceOwner: DrawerUserDto | null;
  /** The reconciliation ledger; null when `blind`. */
  totals: DrawerTotalsDto | null;
}

export class DrawerSessionDetailDto extends DrawerSessionDto {
  /** Every cash movement, newest first. Empty when `blind`. */
  movements: DrawerMovementDto[];
}

export class DrawerLastCloseDto {
  id: string;
  closedAt: Date | null;
  closedBy: DrawerUserDto | null;
  /** Null for a blind viewer. */
  difference: number | null;
}

export class CurrentDrawerResponseDto {
  /** The caller counts blind (no expected amount, difference or totals). */
  blind: boolean;
  session: DrawerSessionDetailDto | null;
  /** The most recent closed session, shown on the "Drawer closed" state. */
  lastClosed: DrawerLastCloseDto | null;
  currency: string;
  /** A close at or above this difference needs a note (D6). */
  varianceNoteThreshold: number;
  /** When these figures were computed (ISO). */
  asOf: string;
  /**
   * OFF-06 (brief §8.3): shared tills that may hold offline sales not synced
   * yet (they reported unsent commands, or haven't been seen for a while
   * since this session opened). Names and counts only, no money.
   */
  devices: DrawerDeviceWarningDto[];
}

export class DrawerDeviceWarningDto {
  id: string;
  name: string;
  /** The till's device code (`A`), when it has one. */
  code: string | null;
  /** Unsent commands at its last heartbeat (null: never reported). */
  outboxPending: number | null;
  /** ISO, null when never seen. */
  lastSeenAt: string | null;
  /** `unsynced`: reported unsent commands; `silent`: not seen recently. */
  reason: 'unsynced' | 'silent';
}

export class DrawerSessionResponseDto {
  message?: string;
  session: DrawerSessionDetailDto;
}

export class DrawerHistoryResponseDto {
  sessions: DrawerSessionDto[];
  total: number;
}

/**
 * CQ-3: what the till needs before Charge (`GET …/cash-drawer/status`). No
 * money, so every member reads it.
 */
export class DrawerStatusDto {
  /** A drawer session is open now. */
  open: boolean;
  /**
   * Cash taken online needs an open drawer (the business's
   * `cashDrawerRequired`, required unless the owner opted out). With
   * `required` and not `open`, cash is refused (409 `CASH_DRAWER_CLOSED`).
   */
  required: boolean;
}

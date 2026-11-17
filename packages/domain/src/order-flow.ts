import type {
  OrderFlowProfile,
  OrderItemStatus,
  OrderPaymentStatus,
  OrderPriority,
  OrderStatus,
} from './orders';
import { orderFlowOf } from './orders';

/**
 * Order and item state machines (PRD 04 §5.1, ORD-FR-01). These mirror the
 * API (`apps/api/src/modules/order/config/order.config.ts`:
 * `ORDER_STATUS_TRANSITIONS`, which `updateOrderStatus` checks in
 * `order/status/status-guards.ts`, and `ITEM_STATUS_TRANSITIONS`);
 * `order-flow.test.ts` reads those files and
 * fails when the two drift. The web app offers only the
 * moves these tables allow, so a transition 400 is a bug, not a UX state.
 */

/**
 * Order status → statuses `PATCH …/status` accepts from it. The server also
 * makes moves no client can ask for, never offered as a verb: deriving from
 * item states (`deriveOrderStatus`), accepting an order of only ready-to-
 * serve lines (`pending_approval` → `ready`), and kitchen lines joining a
 * `ready`/`serving` order through add-items or a merge (→ `active` or
 * `preparing`; ready-to-serve lines alone: `serving` → `ready`).
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  // Approval goes through `/accept` and `/reject` (MANAGER+, BE-29), not
  // `PATCH …/status`; the table still records the server's move.
  pending_approval: ['active', 'cancelled'],
  // `serving` from any kitchen state is "kitchen done" (the KDS Complete):
  // the food is out, every live line is served, the bill stays open.
  active: ['preparing', 'serving', 'completed', 'cancelled'],
  preparing: ['ready', 'serving', 'completed', 'cancelled'],
  ready: ['serving', 'completed', 'cancelled'],
  serving: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  refunded: [],
};

/**
 * ORD-1: the `direct` flow (counter sales, appointment checkouts): no
 * kitchen, so an order goes active → completed with nothing in between. The
 * kitchen states are never written for such an order; one that somehow sits
 * in one can still be closed or cancelled, never moved further into it.
 */
export const DIRECT_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending_approval: ['active', 'cancelled'],
  active: ['completed', 'cancelled'],
  preparing: ['completed', 'cancelled'],
  ready: ['completed', 'cancelled'],
  serving: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  refunded: [],
};

export const ORDER_TRANSITIONS_BY_FLOW: Readonly<
  Record<OrderFlowProfile, Readonly<Record<OrderStatus, readonly OrderStatus[]>>>
> = {
  kitchen: ORDER_TRANSITIONS,
  direct: DIRECT_ORDER_TRANSITIONS,
};

/** The status table for an order of this type (`kitchen` for a missing or unknown type). */
export function orderTransitionsFor(
  orderType: string | null | undefined,
): Readonly<Record<OrderStatus, readonly OrderStatus[]>> {
  return ORDER_TRANSITIONS_BY_FLOW[orderFlowOf(orderType)];
}

/** Item status → statuses `PATCH …/items/:id/status` accepts from it. */
export const ITEM_TRANSITIONS: Readonly<Record<OrderItemStatus, readonly OrderItemStatus[]>> = {
  pending: ['preparing', 'ready', 'served'],
  preparing: ['pending', 'ready', 'served'],
  ready: ['preparing', 'served'],
  served: [],
  cancelled: [],
};

/** Item moves are allowed only while the order is in the kitchen. */
export const ITEM_EDITABLE_ORDER_STATUSES: readonly OrderStatus[] = ['active', 'preparing', 'ready'];

/** Orders still on the floor (Open orders, the KDS). */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = ['active', 'preparing', 'ready', 'serving'];

// ── Kitchen done vs closed (QA P0-1) ──
//
// Two different moments: the kitchen is done (`serving`: the food is out,
// the KDS Complete) and the order is closed (`completed`). An order closes
// only when it is settled (nothing left to pay) or a manager closes it
// unpaid on purpose; a kitchen-done order with money due stays open, on the
// till and on its table, until it is paid. Paying a kitchen-done order in
// full closes it. A dine-in order at a table paid before the kitchen was
// done stays `serving` (the party is eating) until staff close it or end
// the session. A table frees when the last order holding it closes.

/** Statuses after which an order is over (it no longer holds a table). */
export const CLOSED_ORDER_STATUSES: readonly OrderStatus[] = ['completed', 'cancelled', 'refunded'];

/**
 * Orders that hold their table: everything not closed, including a QR order
 * still waiting for staff (the party is at the table).
 */
export const TABLE_HOLDING_ORDER_STATUSES: readonly OrderStatus[] = [
  'pending_approval',
  'active',
  'preparing',
  'ready',
  'serving',
];

/** Accepted orders that are still open (the till, the table's running bill). */
export const ACCEPTED_OPEN_ORDER_STATUSES: readonly OrderStatus[] = OPEN_ORDER_STATUSES;

export function isClosedOrderStatus(status: string): boolean {
  return (CLOSED_ORDER_STATUSES as readonly string[]).includes(status);
}

/** Money still due on an order, as the server stores it (`balanceDue`), with a paisa of slack. */
export function hasBalanceDue(balanceDue: number | string | null | undefined): boolean {
  const n = Number(balanceDue ?? 0);
  return Number.isFinite(n) && n > 0.004;
}

/**
 * What a close (`completed`) request does to an order, the server's rule
 * (`updateOrderStatus`), shared by the offline reducer:
 * - `close`: settled, or a manager closing unpaid on purpose;
 * - `kitchen_done`: money is due and nobody asked to close unpaid, so the
 *   request means "the food is out" (an older KDS sends `completed`) and the
 *   order moves to `serving` instead;
 * - `unpaid`: money is due and the kitchen is already done: refused
 *   (`ORDER_UNPAID`) until it is paid or a manager closes it.
 */
export type CloseOutcome = 'close' | 'kitchen_done' | 'unpaid';

export function closeOutcome(order: {
  readonly status: string;
  readonly balanceDue: number | string | null | undefined;
  readonly closeUnpaid?: boolean;
  /** ORD-1: a `direct`-flow type has no kitchen to be done: money due is `unpaid`. */
  readonly orderType?: string | null;
}): CloseOutcome {
  if (!hasBalanceDue(order.balanceDue) || order.closeUnpaid === true) return 'close';
  if (orderFlowOf(order.orderType) === 'direct') return 'unpaid';
  return order.status === 'serving' ? 'unpaid' : 'kitchen_done';
}

/**
 * What decides whether a settled, kitchen-done order closes by itself
 * (QA-1 follow-up). A dine-in order at a table that was paid before the
 * kitchen was done (prepaid at the table or the counter) is a party that has
 * just been served and is still eating: kitchen done makes it `serving`, and
 * it keeps its table until staff close it or end the session (or a new
 * party is seated). Paid at or after kitchen done is the party settling up
 * at the end: it closes. Takeaway, delivery and online orders always close.
 */
export interface SettleCloseFacts {
  readonly orderType?: string | null;
  readonly tableId?: string | null;
  /** When the kitchen was done (the server's `timestamps.servingAt`). */
  readonly kitchenDoneAt?: string | Date | null;
  /** When it became fully paid (the server's `COALESCE(supplied_at, invoiced_at)`). */
  readonly settledAt?: string | Date | null;
  /** Known order of events, when the caller knows it (a payment landing now: true). */
  readonly paidAfterKitchenDone?: boolean;
  /** The party left: its table session ended, or a new party sits there. */
  readonly partyLeft?: boolean;
  /**
   * QA-5: a delivery order whose rider has it (assigned, picked up, on the
   * way) or whose failed delivery still waits for staff's decision. A
   * settled order stays open until the delivery ends (`deliveryHoldsOrder`).
   */
  readonly deliveryUnderWay?: boolean;
  /** CQ-23: the order's lines, to tell whether the kitchen is done ({@link kitchenDoneWith}). */
  readonly items?: readonly ReadinessItem[] | null;
  /**
   * CQ-23 (PD-14): the business runs a kitchen screen (the KDS is on and on
   * its plan). Without one nothing marks lines ready, so a paid order that
   * closes by itself ({@link closesItselfWhenPaid}) closes at once. Absent =
   * there is one (wait for the kitchen: never closed early).
   */
  readonly kitchenDisplay?: boolean;
}

/**
 * CQ-23 (PD-14): the orders that close by themselves once paid and the
 * kitchen is done with them: takeaway (pickup included), online, and dine-in
 * without a table (a café's "Eat here"). Not a table's order (staff clear
 * the table: "Paid · Clear table") and not a delivery (it closes when it is
 * delivered, QA-5). `direct` types (counter, service) close on payment
 * anyway ({@link closesOnSettle}).
 */
export function closesItselfWhenPaid(order: {
  readonly orderType?: string | null;
  readonly tableId?: string | null;
}): boolean {
  if (order.orderType === 'takeaway' || order.orderType === 'online') return true;
  return order.orderType === 'dine_in' && !order.tableId;
}

/**
 * CQ-23 (PD-14): the kitchen is done with an order: it is `ready` or
 * `serving`, or every live line is ready or served (a ready-to-serve line is
 * ready from the start, so an order of only those is done at once).
 */
export function kitchenDoneWith(order: {
  readonly status: string;
  readonly items?: readonly ReadinessItem[] | null;
}): boolean {
  if (order.status === 'ready' || order.status === 'serving') return true;
  return !!order.items && deriveReadiness(order.items).allReady;
}

const timeOf = (v: string | Date | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isFinite(t) ? t : null;
};

/**
 * A settled kitchen-done order that stays open: prepaid dine-in, party still
 * seated; or a delivery still under way (QA-5: delivered closes it).
 */
export function staysOpenWhenSettled(order: SettleCloseFacts): boolean {
  if (order.deliveryUnderWay === true) return true;
  if (order.orderType !== 'dine_in' || !order.tableId) return false;
  if (order.partyLeft === true) return false;
  if (order.paidAfterKitchenDone !== undefined) return !order.paidAfterKitchenDone;
  const done = timeOf(order.kitchenDoneAt);
  const settled = timeOf(order.settledAt);
  // Unknown order of events: keep the table; staff close it (never a table
  // freed under a party still eating).
  if (done === null || settled === null) return true;
  return settled <= done;
}

/**
 * A kitchen-done order that is settled closes by itself (paid in full),
 * except a prepaid dine-in order whose party is still at the table
 * ({@link staysOpenWhenSettled}).
 *
 * CQ-23 (PD-14): a paid takeaway, online or tableless dine-in order also
 * closes as soon as the kitchen is done with it (every line ready or served,
 * {@link kitchenDoneWith}), or at once when the business runs no kitchen
 * screen. Both conditions, paid AND kitchen done, as #234's rule: the
 * kitchen being done never closes an unpaid bill.
 */
export function closesOnSettle(
  order: {
    readonly status: string;
    readonly balanceDue: number | string | null | undefined;
  } & SettleCloseFacts,
): boolean {
  const open = OPEN_ORDER_STATUSES.includes(order.status as OrderStatus);
  if (!open || hasBalanceDue(order.balanceDue)) return false;
  // ORD-1: a `direct` order has no kitchen to wait for: paid in full, it
  // closes from any open status.
  if (orderFlowOf(order.orderType) === 'direct') return true;
  if (order.status === 'serving') return !staysOpenWhenSettled(order);
  if (!closesItselfWhenPaid(order)) return false;
  return order.kitchenDisplay === false || kitchenDoneWith(order);
}

/** `orderType` picks the flow (ORD-1); absent = the kitchen flow, as before. */
export function canMoveOrder(from: string, to: string, orderType?: string | null): boolean {
  return (orderTransitionsFor(orderType)[from as OrderStatus] ?? []).includes(to as OrderStatus);
}

export function canMoveItem(
  from: string,
  to: string,
  orderStatus?: string,
  readyToServe?: boolean,
): boolean {
  if (orderStatus !== undefined && !ITEM_EDITABLE_ORDER_STATUSES.includes(orderStatus as OrderStatus)) {
    return false;
  }
  // A ready-to-serve line never goes through the kitchen: its only move is
  // to the guest (`served`), the same rule `updateItemStatus` enforces.
  if (readyToServe && to !== 'served') return false;
  return (ITEM_TRANSITIONS[from as OrderItemStatus] ?? []).includes(to as OrderItemStatus);
}

// ── Ready to serve (no kitchen) ──
//
// Bottled water, a cola, a packaged snack: handed over as they are sold. The
// setting lives on the category (`requiresKitchen`, default true) with a
// tri-state override on the item (`requiresKitchen`: true / false / absent =
// inherit). Order create, add-items and QR place resolve it once and stamp
// `readyToServe: true` on the line, so a later menu edit never changes an
// open order. Such a line starts `ready` (a QR line when staff accept it),
// is left off the KOT, the KDS and every station screen, and never holds the
// order: `deriveOrderStatus` waits only on kitchen lines.

/** A menu item's or category's own kitchen setting, as stored on the menu. */
export interface KitchenSetting {
  readonly requiresKitchen?: boolean | null;
}

/**
 * Whether a menu item skips the kitchen: the item's own setting when it has
 * one (`true` = needs prep, `false` = ready to serve), else its category's,
 * else needs prep. Unknown category → needs prep.
 */
export function resolveReadyToServe(
  item: KitchenSetting | null | undefined,
  category: KitchenSetting | null | undefined,
): boolean {
  const own = item?.requiresKitchen;
  if (typeof own === 'boolean') return !own;
  const inherited = category?.requiresKitchen;
  if (typeof inherited === 'boolean') return !inherited;
  return false;
}

/** The item's tri-state override as the editor shows it. */
export type KitchenOverride = 'inherit' | 'ready' | 'prep';

export function kitchenOverrideOf(requiresKitchen: boolean | null | undefined): KitchenOverride {
  if (requiresKitchen === true) return 'prep';
  if (requiresKitchen === false) return 'ready';
  return 'inherit';
}

/** The `requiresKitchen` value an override writes (`null` clears it: inherit). */
export function requiresKitchenOf(override: KitchenOverride): boolean | null {
  if (override === 'prep') return true;
  if (override === 'ready') return false;
  return null;
}

export interface KitchenLine {
  readonly status: string;
  readonly readyToServe?: boolean | null;
}

/** A line the kitchen makes: not ready to serve and not cancelled (KOT, KDS, stations). */
export function isKitchenLine(line: KitchenLine): boolean {
  return line.readyToServe !== true && line.status !== 'cancelled';
}

/** A line as KOT rounds read it: when it went on a ticket, and in which round. */
export interface KotRoundLine {
  readonly kotPrintedAt?: unknown;
  readonly kotRound?: unknown;
}

/**
 * CQ-2: the KOT round a line first went to the kitchen in; 0 = on no ticket
 * yet. Each first print of new kitchen lines is the next round (a second
 * round's KOT carries only its own lines). A line printed before rounds were
 * stamped counts as round 1.
 */
export function lineKotRound(line: KotRoundLine): number {
  if (!line.kotPrintedAt) return 0;
  const r = line.kotRound;
  return typeof r === 'number' && Number.isInteger(r) && r >= 1 ? r : 1;
}

/** CQ-2: the order's latest KOT round (0 = nothing printed yet); the next print of new lines is this + 1. */
export function latestKotRound(lines: Iterable<KotRoundLine>): number {
  let round = 0;
  for (const line of lines) round = Math.max(round, lineKotRound(line));
  return round;
}

/**
 * Add-items (a new round) is open on every accepted open order, while the
 * kitchen is still cooking too (QA P1-10): the new lines go to the kitchen
 * as a new KOT on the same bill, so rounds don't fragment into separate
 * orders. A kitchen line added to a `ready`/`serving` order sends it back
 * to the kitchen (`preparing`, or `active` when nothing was started).
 */
export const ADD_ITEMS_ORDER_STATUSES: readonly OrderStatus[] = ['active', 'preparing', 'ready', 'serving'];

/**
 * Whether an order's tax invoice is issued (GST: an issued invoice never
 * changes). Numbered invoices always count. `invoicedAt` alone counts only
 * when money was actually taken: an order whose total fell to zero (the only
 * line voided, a 100 % comp) is stamped `invoicedAt` with nothing paid, and it
 * must stay editable (void the wrong dish, add the right one). One rule for
 * the server guard (`ORDER_INVOICE_ISSUED`), the till and the order page.
 */
export function invoiceIssued(order: {
  readonly invoiceNumber?: string | null;
  readonly invoicedAt?: string | Date | null;
  readonly total?: number | string | null;
  readonly paymentStatus?: string | null;
}): boolean {
  if (order.invoiceNumber) return true;
  if (!order.invoicedAt) return false;
  return Number(order.total ?? 0) > 0.004 && (order.paymentStatus ?? 'pending') !== 'pending';
}

export function canAddItems(order: {
  readonly status: string;
  readonly items?: readonly KitchenLine[];
  /**
   * The tax invoice is issued (paid in full): it never changes, so more food
   * goes on a new order (the server's `ORDER_INVOICE_ISSUED`).
   */
  readonly invoiced?: boolean;
}): boolean {
  if (order.invoiced === true) return false;
  return ADD_ITEMS_ORDER_STATUSES.includes(order.status as OrderStatus);
}

/** The kitchen's next forward step for an item (KDS tap, ORD-FR-51); served is a separate action. */
export function nextItemStep(status: string): 'preparing' | 'ready' | null {
  if (status === 'pending') return 'preparing';
  if (status === 'preparing') return 'ready';
  return null;
}

/** The correction step back ("Back" on the KDS). */
export function previousItemStep(status: string): 'pending' | 'preparing' | null {
  if (status === 'preparing') return 'pending';
  if (status === 'ready') return 'preparing';
  return null;
}

export interface ReadinessItem {
  readonly status: string;
  readonly quantity?: number;
  /** Stamped at create: skips the kitchen and never holds the order. */
  readonly readyToServe?: boolean | null;
}

export interface Readiness {
  /** Non-cancelled lines. */
  readonly total: number;
  readonly pending: number;
  readonly preparing: number;
  readonly ready: number;
  readonly served: number;
  /** Every non-cancelled line is ready or served (and there is at least one). */
  readonly allReady: boolean;
  readonly allServed: boolean;
  /** The kitchen has started a line it makes (ready-to-serve lines don't count). */
  readonly anyStarted: boolean;
  /** Live lines the kitchen makes (not ready to serve). */
  readonly kitchen: number;
}

/**
 * Kitchen progress of an order, ignoring cancelled lines exactly as the
 * server's `deriveOrderStatus` does (ORD-FR-53). An order with no live lines
 * is never "ready".
 */
export function deriveReadiness(items: readonly ReadinessItem[]): Readiness {
  const live = items.filter((i) => i.status !== 'cancelled');
  const count = (s: string) => live.filter((i) => i.status === s).length;
  const pending = count('pending');
  const preparing = count('preparing');
  const ready = count('ready');
  const served = count('served');
  const total = live.length;
  const kitchenLines = live.filter((i) => i.readyToServe !== true);
  return {
    total,
    pending,
    preparing,
    ready,
    served,
    allReady: total > 0 && ready + served === total,
    allServed: total > 0 && served === total,
    // A ready-to-serve line is `ready` from the start; it says nothing about
    // whether the kitchen began, so a mixed order waits on its prep lines.
    anyStarted: kitchenLines.some((i) => i.status !== 'pending'),
    kitchen: kitchenLines.length,
  };
}

/**
 * The one action at the foot of a KDS ticket (orders-kds-brief §9; CQ-27,
 * CE-9): Start (lines still waiting), Ready (some cooking: every line not
 * yet ready goes ready in one bulk move, the same per-line transition a
 * tap makes; "Station ready" on a station's board, "All ready" on the whole
 * board), then Complete (the whole board only: kitchen done, `serving`,
 * never closed: QA P0-1, #234). Null: nothing to do, or no right to act.
 */
export type KdsTicketAction = 'start' | 'ready' | 'complete';

export function kdsTicketAction(
  readiness: Readiness,
  opts: {
    /** May bump lines. */
    readonly act: boolean;
    /** Showing one station's board (its lines only). */
    readonly station: boolean;
    /** May mark the order kitchen done, and the order may move to `serving`. */
    readonly canComplete: boolean;
  },
): KdsTicketAction | null {
  if (!opts.act || readiness.total === 0) return null;
  if (readiness.pending > 0) return 'start';
  if (!readiness.allReady) return 'ready';
  if (!opts.station && opts.canComplete) return 'complete';
  return null;
}

/** The lines a ticket's Start / Ready action moves: those not yet there. */
export function kdsBulkLineIds(
  lines: readonly { readonly id: string; readonly status: string }[],
  to: 'preparing' | 'ready',
): string[] {
  const from: readonly string[] = to === 'preparing' ? ['pending'] : ['pending', 'preparing'];
  return lines.filter((l) => from.includes(l.status)).map((l) => l.id);
}

/**
 * The order status the server derives after an item move, or null for no
 * change. The API's `deriveOrderStatus` calls this function, so the two can't
 * drift. An order of only ready-to-serve lines is `ready` at once; a mixed one
 * moves to `preparing` only when the kitchen starts one of its own lines.
 */
export function deriveOrderStatus(
  items: readonly ReadinessItem[],
  current: string,
  /** ORD-1: a `direct`-flow type never derives a kitchen state (absent = kitchen flow). */
  orderType?: string | null,
): OrderStatus | null {
  if (orderFlowOf(orderType) === 'direct') return null;
  const r = deriveReadiness(items);
  if (r.total === 0) return null;
  if (r.allServed && current !== 'serving') return 'serving';
  if (r.allReady && !r.allServed && current !== 'ready') return 'ready';
  if (r.anyStarted && current === 'active') return 'preparing';
  return null;
}

export type OrderVerb = 'start' | 'serve' | 'complete';

export interface OrderVerbInput {
  readonly status: string;
  readonly orderType?: string | null;
  readonly items: readonly ReadinessItem[];
  /**
   * The business runs a kitchen display (the KDS is on and on its plan).
   * Without one nothing marks items ready, so every open order offers
   * Complete straight away. Defaults to true.
   */
  readonly kitchenDisplay?: boolean;
}

/**
 * The one forward action a list row or the order header offers (brief §1.2):
 * - `active` with nothing started → Start (→ preparing);
 * - kitchen done on a dine-in order → Serve (→ serving), otherwise Complete;
 * - `ready` / `serving` → Complete (dine-in `ready` → Serve first).
 * `preparing` has no forward verb: the kitchen moves it by finishing items.
 * With no kitchen display, or on a `direct`-flow type (ORD-1), every open
 * order offers Complete instead.
 * Every verb is a legal transition from the current status.
 */
export function nextOrderVerb(order: OrderVerbInput): { verb: OrderVerb; to: OrderStatus } | null {
  const r = deriveReadiness(order.items);
  const dineIn = order.orderType === 'dine_in';
  const pick = (verb: OrderVerb, to: OrderStatus) =>
    canMoveOrder(order.status, to, order.orderType) ? { verb, to } : null;
  // ORD-1: a `direct` order (counter, appointment checkout) has no kitchen
  // steps: every open one offers Complete.
  if (order.kitchenDisplay === false || orderFlowOf(order.orderType) === 'direct') {
    return OPEN_ORDER_STATUSES.includes(order.status as OrderStatus)
      ? pick('complete', 'completed')
      : null;
  }
  switch (order.status) {
    case 'active':
      if (r.allReady) return pick('complete', 'completed');
      return r.anyStarted ? null : pick('start', 'preparing');
    case 'ready':
      return dineIn && !r.allServed ? pick('serve', 'serving') : pick('complete', 'completed');
    case 'serving':
      return pick('complete', 'completed');
    default:
      return null;
  }
}

/** KDS sort weight (ORD-FR-55): higher first, then oldest. */
export const PRIORITY_WEIGHTS: Readonly<Record<OrderPriority, number>> = {
  urgent: 3,
  high: 2,
  normal: 1,
  low: 0,
};

export function priorityWeight(priority: string | null | undefined): number {
  return PRIORITY_WEIGHTS[(priority ?? 'normal') as OrderPriority] ?? 1;
}

/** Elapsed-time bands, in minutes. */
export const KDS_THRESHOLDS = { warnMinutes: 10, criticalMinutes: 15 } as const;
/** Approval waiting-time bands, in minutes (aggregator norms, research §3). */
export const APPROVAL_THRESHOLDS = { warnMinutes: 2, criticalMinutes: 5 } as const;
/** Approval reminder while any order waits (decision 2026-10-07). */
export const APPROVAL_REMINDER_MS = 60_000;
/** KDS "Complete" waits this long with Undo before it is sent (decision 2026-10-07). */
export const KDS_COMPLETE_UNDO_MS = 3_000;
/** "Recently done" window on the KDS. */
export const KDS_RECENT_MINUTES = 30;

/** Fallback polls while the socket isn't live (ORD-FR-18, -19, FND-FR-60). */
export const POLL_INTERVALS = {
  lists: 15_000,
  kds: 10_000,
  detail: 20_000,
  hall: 10_000,
  approvalCount: 30_000,
} as const;

export type AgeBand = 'normal' | 'warning' | 'critical';

export function ageBand(
  elapsedMs: number,
  thresholds: { readonly warnMinutes: number; readonly criticalMinutes: number } = KDS_THRESHOLDS,
): AgeBand {
  const min = elapsedMs / 60_000;
  if (min >= thresholds.criticalMinutes) return 'critical';
  if (min >= thresholds.warnMinutes) return 'warning';
  return 'normal';
}

/** Minutes an order is past its own target time, or null when on time / no target (ORD-FR-55). */
export function lateByMinutes(target: string | null | undefined, now: number): number | null {
  if (!target) return null;
  const t = Date.parse(target);
  if (!Number.isFinite(t) || now <= t) return null;
  return Math.max(1, Math.floor((now - t) / 60_000));
}

/** A payment row as far as the self-report rule needs it. */
export interface SelfReportCandidate {
  readonly status: string;
  readonly idempotencyKey?: string | null;
}

/** An open customer self-report (ORD-FR-26): `pending` and keyed `self-report:<orderId>`. */
export function isOpenSelfReport(payment: SelfReportCandidate, orderId: string): boolean {
  return payment.status === 'pending' && payment.idempotencyKey === `self-report:${orderId}`;
}

/** Order payment statuses meaning the bill is settled (paid edits need a manager, ORD-FR-39). */
export const SETTLED_ORDER_PAYMENT_STATUSES: readonly OrderPaymentStatus[] = [
  'paid',
  'partially_refunded',
  'refunded',
];

// ── Status presentation (ORD-FR-04): one label, tone and icon per value ──

export type StatusTone = 'neutral' | 'primary' | 'success' | 'warning' | 'destructive' | 'info';

export interface StatusMeta {
  readonly label: string;
  readonly tone: StatusTone;
}

export const ORDER_STATUS_META: Readonly<Record<OrderStatus, StatusMeta>> = {
  pending_approval: { label: 'Needs approval', tone: 'warning' },
  active: { label: 'Sent', tone: 'neutral' },
  preparing: { label: 'Preparing', tone: 'info' },
  ready: { label: 'Ready', tone: 'success' },
  serving: { label: 'Served', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'destructive' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};

export const ITEM_STATUS_META: Readonly<Record<OrderItemStatus, StatusMeta>> = {
  pending: { label: 'Queued', tone: 'neutral' },
  preparing: { label: 'Preparing', tone: 'info' },
  ready: { label: 'Ready', tone: 'success' },
  served: { label: 'Served', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'destructive' },
};

export const ORDER_PAYMENT_STATUS_META: Readonly<Record<OrderPaymentStatus, StatusMeta>> = {
  pending: { label: 'Unpaid', tone: 'warning' },
  partial: { label: 'Part paid', tone: 'warning' },
  paid: { label: 'Paid', tone: 'success' },
  partially_refunded: { label: 'Part refunded', tone: 'info' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};

export const PAYMENT_STATUS_META: Readonly<Record<string, StatusMeta>> = {
  pending: { label: 'Awaiting confirmation', tone: 'warning' },
  completed: { label: 'Paid', tone: 'success' },
  failed: { label: 'Failed', tone: 'destructive' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  partially_refunded: { label: 'Part refunded', tone: 'info' },
  cancelled: { label: 'Rejected', tone: 'neutral' },
};

export const REFUND_STATUS_META: Readonly<Record<string, StatusMeta>> = {
  pending: { label: 'Pending at the gateway', tone: 'warning' },
  completed: { label: 'Refunded', tone: 'neutral' },
  failed: { label: 'Failed, nothing refunded', tone: 'destructive' },
};

export const ORDER_SOURCE_LABELS: Readonly<Record<string, string>> = {
  pos: 'POS',
  customer_qr: 'QR',
  online: 'Online',
  appointment: 'Appointment',
  aggregator: 'Online app',
};

export const ORDER_ITEM_CANCEL_REASON_LABELS: Readonly<Record<string, string>> = {
  customer_changed_mind: 'Customer changed their mind',
  out_of_stock: 'Out of stock',
  wrong_item: 'Wrong item',
  kitchen_error: 'Kitchen error',
  other: 'Other',
};

/** Label for any status value; never renders raw snake_case (ORD-FR-04). */
export function statusLabel(meta: Readonly<Record<string, StatusMeta>>, value: string | null | undefined): string {
  if (!value) return '—';
  return meta[value]?.label ?? value.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function statusTone(meta: Readonly<Record<string, StatusMeta>>, value: string | null | undefined): StatusTone {
  return (value && meta[value]?.tone) || 'neutral';
}

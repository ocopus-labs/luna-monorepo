import { KITCHEN_BUSINESS_TYPES, isValidBusinessType } from './business-types';
import { USER_ROLES, getRoleRank } from './roles';

/**
 * Order vocabularies. Every `Order` column below is a `String` in Prisma; the
 * allowed values live here and the API's DTOs validate against these lists.
 * (The UPPERCASE Prisma enums `OrderType`/`OrderStatus` are dead: no column
 * uses them.)
 */

/**
 * `Order.orderType`. QR orders are `dine_in` with `orderSource: 'customer_qr'`.
 * ORD-1: `counter` is an instant sale at the counter (no kitchen, no table);
 * `service` is an appointment's checkout (salon, clinic). Appointment
 * checkouts filed before ORD-1 stay `dine_in` with an `appointmentId`: read
 * them through {@link reportedOrderType}.
 */
export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'online', 'counter', 'service'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

// ── Fulfilment profile per order type (ORD-1) ──
//
// What an order of a type does after it is placed, read through these
// helpers instead of `orderType === 'dine_in'`-style checks:
// - `kitchen`: `kitchen` = each line goes to the KOT, the KDS and the
//   stations by its menu setting (`requiresKitchen`); `none` = no line does:
//   every line is stamped ready to serve at create and add-items.
// - `flow`: `kitchen` = active → preparing → ready → serving → completed
//   (`ORDER_TRANSITIONS`); `direct` = active → completed, nothing in between
//   (`DIRECT_ORDER_TRANSITIONS`), and a settled order closes on its payment.
// - `serviceCharge`: the business's service charge applies (QA P0-4).
//   `service` keeps it because appointment checkouts carried it as
//   `dine_in` before ORD-1 (salon money unchanged).
// Table seating and delivery stay keyed on their own type (`dine_in` +
// `tableId`, `delivery`): those are the table and delivery packs' rules,
// not fulfilment.

export type OrderKitchenProfile = 'kitchen' | 'none';
export type OrderFlowProfile = 'kitchen' | 'direct';

export interface FulfilmentProfile {
  readonly kitchen: OrderKitchenProfile;
  readonly flow: OrderFlowProfile;
  readonly serviceCharge: boolean;
}

export const ORDER_TYPE_FULFILMENT: Readonly<Record<OrderType, FulfilmentProfile>> = {
  dine_in: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: true },
  takeaway: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
  delivery: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
  online: { kitchen: 'kitchen', flow: 'kitchen', serviceCharge: false },
  counter: { kitchen: 'none', flow: 'direct', serviceCharge: false },
  service: { kitchen: 'none', flow: 'direct', serviceCharge: true },
};

/** A missing or unknown type behaves as a restaurant order always did. */
const DEFAULT_FULFILMENT: FulfilmentProfile = {
  kitchen: 'kitchen',
  flow: 'kitchen',
  serviceCharge: false,
};

export function fulfilmentOf(orderType: string | null | undefined): FulfilmentProfile {
  if (!orderType) return DEFAULT_FULFILMENT;
  return (ORDER_TYPE_FULFILMENT as Readonly<Record<string, FulfilmentProfile>>)[orderType] ?? DEFAULT_FULFILMENT;
}

/** The types on the `direct` flow (active → completed), for queries over stored rows. */
export const DIRECT_FLOW_ORDER_TYPES: readonly OrderType[] = ORDER_TYPES.filter(
  (t) => ORDER_TYPE_FULFILMENT[t].flow === 'direct',
);

/** Whether an order of this type sends lines to the kitchen (KOT, KDS, stations). */
export function orderUsesKitchen(orderType: string | null | undefined): boolean {
  return fulfilmentOf(orderType).kitchen === 'kitchen';
}

export function orderFlowOf(orderType: string | null | undefined): OrderFlowProfile {
  return fulfilmentOf(orderType).flow;
}

// ── Instant sale (ORD-3) ──
//
// A `direct`-flow order created with `settle: { payments }` on `POST …/orders`
// is created, paid, invoiced and closed in one transaction: an instant sale.
// The server prices the bill and the payments must cover its total exactly
// (cash change comes out of `cashReceived`, never the amount). `service`
// orders are appointment checkouts only, so in practice this is `counter`.

/** Tenders (payments) one instant sale may carry. */
export const INSTANT_SALE_MAX_TENDERS = 8;

/** Whether an order of this type may be settled as it is created (the `direct` flow). */
export function settlesAtCreate(orderType: string | null | undefined): boolean {
  return orderFlowOf(orderType) === 'direct';
}

/**
 * How a business may use the `counter` type (ORD-3 gating):
 * - `instant`: only as an instant sale (created with its payment). Food
 *   businesses (`KITCHEN_BUSINESS_TYPES`: restaurant, cafe, bar, food truck)
 *   keep counter sales for the packaged drink or the takeaway counter, but a
 *   counter order skips the kitchen (no KOT, no void-after-KOT approval), so
 *   it may never sit open there: it is paid and invoiced the moment it exists.
 * - `open`: also open and paid later, as any order (retail, salon, gym,
 *   clinic, other): nothing there goes to a kitchen anyway.
 * An unknown or missing type is treated as a food business (the safe reading).
 */
export type CounterSaleRule = 'instant' | 'open';

export function counterSaleRule(businessType: string | null | undefined): CounterSaleRule {
  const t = (businessType ?? '').toLowerCase();
  if (!isValidBusinessType(t)) return 'instant';
  return KITCHEN_BUSINESS_TYPES.has(t) ? 'instant' : 'open';
}

/**
 * The type an order counts as in reports: an appointment's checkout filed
 * before ORD-1 (`dine_in` with an appointment) is a `service` order. Stored
 * rows are never rewritten.
 */
export function reportedOrderType(order: {
  readonly orderType?: string | null;
  readonly appointmentId?: string | null;
  readonly orderSource?: string | null;
}): string | null {
  if (order.appointmentId || order.orderSource === 'appointment') return 'service';
  return order.orderType ?? null;
}

/** English words for each type (reports, receipts; the web app translates). */
export const ORDER_TYPE_LABELS: Readonly<Record<OrderType, string>> = {
  dine_in: 'Dine-in',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
  online: 'Online',
  counter: 'Counter',
  service: 'Service',
};

/** A type in English words; an unknown value is shown as it is. */
export function orderTypeDisplay(orderType: string | null | undefined): string {
  if (!orderType) return '';
  return (ORDER_TYPE_LABELS as Readonly<Record<string, string>>)[orderType] ?? orderType;
}

/**
 * `Order.orderSource`: who created the order. `aggregator` is an order a
 * delivery app (Swiggy, Zomato) took, keyed in at the till with the app's
 * order id (`aggregators.ts`).
 */
export const ORDER_SOURCES = ['pos', 'customer_qr', 'online', 'appointment', 'aggregator'] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

/**
 * The sources a staff request may name on `POST …/orders` (and the quote):
 * a till order, or an app order keyed in at the till. QR, online and
 * appointment orders are stamped by their own services, never by a body.
 */
export const STAFF_ORDER_SOURCES = ['pos', 'aggregator'] as const satisfies readonly OrderSource[];
export type StaffOrderSource = (typeof STAFF_ORDER_SOURCES)[number];

/**
 * `Order.status`. `pending_approval` is written only by the customer QR and
 * online flows (staff approve or reject it); it is not settable through
 * `PATCH …/status`.
 */
export const ORDER_STATUSES = [
  'active',
  'pending_approval',
  'preparing',
  'ready',
  'serving',
  'completed',
  'cancelled',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Statuses `UpdateOrderStatusDto` accepts. */
export const SETTABLE_ORDER_STATUSES = [
  'active',
  'preparing',
  'ready',
  'serving',
  'completed',
  'cancelled',
  'refunded',
] as const;
export type SettableOrderStatus = (typeof SETTABLE_ORDER_STATUSES)[number];

/** `OrderItem.status`. */
export const ORDER_ITEM_STATUSES = [
  'pending',
  'preparing',
  'ready',
  'served',
  'cancelled',
] as const;
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

/** Item statuses the set/bulk-set endpoints accept (cancel goes through `/cancel`). */
export const SETTABLE_ORDER_ITEM_STATUSES = [
  'pending',
  'preparing',
  'ready',
  'served',
] as const;
export type SettableOrderItemStatus = (typeof SETTABLE_ORDER_ITEM_STATUSES)[number];

export const ORDER_ITEM_CANCEL_REASONS = [
  'customer_changed_mind',
  'out_of_stock',
  'wrong_item',
  'kitchen_error',
  'other',
] as const;
export type OrderItemCancelReason = (typeof ORDER_ITEM_CANCEL_REASONS)[number];

/**
 * QA P1-6: what staff chose when a dine-in order lands on a table reserved
 * for a booking that is due (`TABLE_RESERVED_NOW`): seat that booking with
 * the order, or seat a walk-in and leave the booking waiting.
 */
export const TABLE_SEAT_CHOICES = ['seat_booking', 'walk_in'] as const;
export type TableSeatChoice = (typeof TABLE_SEAT_CHOICES)[number];

export const ORDER_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type OrderPriority = (typeof ORDER_PRIORITIES)[number];

/**
 * The largest discount a STAFF member may give without a manager (online: a
 * manager role or a single-use approval token; offline: the grant's caps).
 */
export const STAFF_MAX_DISCOUNT_PERCENT = 20;

/** Order-level discounts. Coupons use a different vocabulary (`COUPON_DISCOUNT_TYPES`). */
export const ORDER_DISCOUNT_TYPES = ['percentage', 'fixed'] as const;
export type OrderDiscountType = (typeof ORDER_DISCOUNT_TYPES)[number];

/** `Order.paymentStatus`, derived from the payments on the order. */
export const ORDER_PAYMENT_STATUSES = [
  'pending',
  'partial',
  'paid',
  'partially_refunded',
  'refunded',
] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

/** Orders that count towards revenue (a fully `refunded` order nets to zero). */
export const REVENUE_PAYMENT_STATUSES = ['paid', 'partially_refunded'] as const;

/** Orders that were invoiced (GST): refunded ones get credit notes. */
export const INVOICED_PAYMENT_STATUSES = [
  'paid',
  'partially_refunded',
  'refunded',
] as const;

/**
 * Who may accept or reject a `pending_approval` order (BE-29, BE-QR-04).
 * A table-QR dine-in order is decided by the people on the floor: STAFF and
 * above. Online (pickup / delivery) orders stay MANAGER and above. ACCOUNTANT
 * (read-only on operations) never decides, and an unknown or missing role is
 * refused (fail closed).
 */
export function canDecidePendingOrder(
  role: string | null | undefined,
  order: { readonly orderSource?: string | null; readonly orderType?: string | null },
): boolean {
  if (!role || role === USER_ROLES.ACCOUNTANT) return false;
  const floor =
    order.orderSource === 'customer_qr' && order.orderType === 'dine_in'
      ? USER_ROLES.STAFF
      : USER_ROLES.MANAGER;
  return getRoleRank(role) >= getRoleRank(floor);
}

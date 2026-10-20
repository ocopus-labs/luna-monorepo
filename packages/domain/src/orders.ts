import { USER_ROLES, getRoleRank } from './roles';

/**
 * Order vocabularies. Every `Order` column below is a `String` in Prisma; the
 * allowed values live here and the API's DTOs validate against these lists.
 * (The UPPERCASE Prisma enums `OrderType`/`OrderStatus` are dead: no column
 * uses them.)
 */

/** `Order.orderType`. QR orders are `dine_in` with `orderSource: 'customer_qr'`. */
export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'online'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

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

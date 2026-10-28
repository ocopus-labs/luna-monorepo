/**
 * `OrderService` constants and Prisma shapes (CH-5: moved out of
 * `order.service.ts`, unchanged). `order.service.ts` re-exports the ones it
 * always exported, so importers don't change.
 */
import type { Prisma } from '@prisma/client';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { ItemStatus } from '../interfaces/order-service.interface';

/**
 * Columns a list or KDS read leaves out (perf PR 2): the audit trail (it
 * grows with every change, ~1.8 KB an order, and only the order detail shows
 * it) and guest feedback. Neither is in the list contract (`OrderDto`).
 */
export const ORDER_LIST_OMIT = {
  auditTrail: true,
  feedback: true,
} as const satisfies Prisma.OrderOmit;

/**
 * The restaurant columns `createOrder` reads, once, before pricing: currency,
 * pricing and inventory settings, features, timezone, and the tax
 * registration inputs (address, type).
 */
export const ORDER_OUTLET_SELECT = {
  currency: true,
  settings: true,
  enabledFeatures: true,
  timezone: true,
  address: true,
  type: true,
} as const satisfies Prisma.BusinessSelect;

/**
 * QA POS-8: the roles the till offers as a salesperson. Not the accountant,
 * nor a franchise owner (on every company outlet's team); an owner only
 * outside a chain (`getSalespeople`).
 */
export const SELLING_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
]);

/** `auditTrail.performedBy` values that are not user ids (BE-ORD-04). */
export const NON_USER_ACTORS: Record<string, string> = {
  customer: 'Customer',
  system: 'System',
  staff: 'Staff member',
  razorpay: 'Razorpay',
  stripe: 'Stripe',
  dodo: 'Dodo',
};

export const ITEM_STATUSES = [
  'pending',
  'preparing',
  'ready',
  'served',
  'cancelled',
] as const;

/**
 * Allowed item status moves (ORD-08). The kitchen may step between pending /
 * preparing / ready to correct a mistake; `served` and `cancelled` are
 * terminal. Cancelling goes through cancelItem, which re-prices the order, so
 * nothing can be un-cancelled (and served free) through the status endpoint.
 */
export const ITEM_STATUS_TRANSITIONS: Record<string, ItemStatus[]> = {
  pending: ['preparing', 'ready', 'served'],
  preparing: ['pending', 'ready', 'served'],
  ready: ['preparing', 'served'],
  served: [],
  cancelled: [],
};

/**
 * The order status machine `updateOrderStatus` checks (CH-5b: moved here
 * from the method). A `direct`-flow type (counter, service) uses the domain's
 * `DIRECT_ORDER_TRANSITIONS` instead (ORD-1). `packages/domain` tests diff
 * this table against `ORDER_TRANSITIONS`.
 */
export const ORDER_STATUS_TRANSITIONS: Record<string, string[]> = {
  pending_approval: ['active', 'cancelled'],
  // `serving` from a kitchen state is "kitchen done" (the KDS Complete,
  // QA P0-1): every live line is served, the bill stays open.
  active: ['preparing', 'serving', 'completed', 'cancelled'],
  // Without a kitchen display nothing marks items ready, so a started
  // order must still be closable once it is paid.
  preparing: ['ready', 'serving', 'completed', 'cancelled'],
  ready: ['serving', 'completed', 'cancelled'],
  serving: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  refunded: [],
};

/** BE-ORD-08: a completed order can be recalled for this long. */
export const RECALL_WINDOW_MINUTES = 10;

/** Order payment statuses meaning the bill is settled. */
export const SETTLED_ORDER_PAYMENT_STATUSES = [
  'paid',
  'partially_refunded',
  'refunded',
];

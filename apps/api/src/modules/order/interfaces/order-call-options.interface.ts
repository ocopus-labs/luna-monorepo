/**
 * Argument objects for `OrderService`'s private helpers (CH-5): the fields
 * each one took positionally, by name. No field is new.
 */
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import type { InventoryFlags } from 'src/modules/inventory';
import type { MenuResponse } from 'src/modules/menu';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from './order.interface';
import type { OfflineKotPrint, OrderActor } from './order-service.interface';

/** `checkManagerApproval`: a manager approval token, checked for a discount. */
export interface ManagerApprovalCheck {
  businessId: BusinessId;
  token: string;
  discount: { type: 'percentage' | 'fixed'; value: number };
  /** What the discount is taken off (the server's price). */
  subtotal: number;
  actor?: OrderActor;
  orderId?: OrderId;
}

/** The order row `writeRepricedOrder` writes to. */
export interface RepricedOrderRef {
  id: string;
  businessId: BusinessId;
  orderNumber: string;
  // RX-20: present on the order rows every caller passes.
  salesStaffId?: string | null;
  items?: unknown;
  currency?: string;
  createdAt?: Date;
}

/** What `writeRepricedOrder` writes (plus the re-derived payment state). */
export interface RepricedOrderData {
  pricing: OrderPricing;
  auditTrail: OrderAuditEntry[];
  items?: OrderItem[];
  discountsApplied?: OrderDiscount[];
  status?: string;
  timestamps?: OrderTimestamps;
}

/** `writeRepricedOrder`: one re-priced write under the caller's lock. */
export interface RepricedOrderWrite extends RepricedOrderData {
  /** The caller already settled coupon and points for this re-price. */
  promotionsSettled?: boolean;
}

/** `recordKotPrint`: a KOT print or reprint to audit. */
export interface KotPrintRequest {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  /** The caller asked for a reprint (`reprintKot`). */
  reprint: boolean;
  offline?: OfflineContext;
  kot?: OfflineKotPrint;
}

/** The order whose stock a reconcile follows (`withStock`). */
export interface StockScope {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId | null;
}

/** `reconcileStock`: `reconcileOrderConsumption` inside the order's tx. */
export interface StockReconcileRequest extends StockScope {
  /** Lines taken off the order, whose stock comes back (or is wasted). */
  removed?: readonly OrderItem[];
  /** The business's inventory switches, when already read. */
  knownFlags?: InventoryFlags;
  /** CAT-6: the lines' pricing menu items, already read in this request. */
  knownMenuItems?: MenuResponse['items'];
}

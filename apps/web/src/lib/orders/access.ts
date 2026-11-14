import type { BusinessContext } from '@ocopus/client-core';
import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** What the caller may do in Orders (PRD 04 §2), from `$lib/access/orders-access`, as plain flags. */
export interface OrdersAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly role: string;
  readonly revenue: boolean;
  readonly changeStatus: boolean;
  /**
   * QA P0-1: close a bill with money still due (MANAGER+; the server checks
   * `closeUnpaid` on `PATCH …/status`). STAFF are offered Take payment.
   */
  readonly closeUnpaid: boolean;
  readonly approve: boolean;
  readonly editItems: boolean;
  readonly itemStatus: boolean;
  readonly cancelItem: boolean;
  readonly discount: boolean;
  readonly managerApproval: boolean;
  /** CQ-11: STAFF may ask a manager's phone for a void or cancel (BE-NAT-01). */
  readonly remoteApproval: boolean;
  readonly staffDiscountCap: boolean;
  readonly transfer: boolean;
  readonly split: boolean;
  readonly merge: boolean;
  readonly remove: boolean;
  readonly pay: boolean;
  readonly upiQr: boolean;
  readonly selfReport: boolean;
  readonly refund: boolean;
  /** "Return to stock" on a refund: inventory on and MANAGER+ (BE-INV-19). */
  readonly restock: boolean;
  readonly voidPayment: boolean;
  /**
   * ORD-4/5: return lines of a paid bill, or exchange them for credit
   * (MANAGER+; RX-19: STAFF too when the business set a staff return limit).
   */
  readonly returns: boolean;
  /** RX-19: the most this caller may give back on one bill (earlier returns on it included); null = no cap. */
  readonly returnLimit: number | null;
  /** Orders › Returns: the list and a return's detail (MANAGER+). */
  readonly returnsRead: boolean;
  /** The caller can ring up a sale on the till ("Start exchange sale"). */
  readonly tillSale: boolean;
  /** RX-49: the order's alteration tickets (`alterations` on). */
  readonly alterationsRead: boolean;
  /** RX-49: take a garment on this order in for alteration (STAFF+). */
  readonly alterationsCreate: boolean;
  /**
   * RX-70: Orders › Estimates (`estimates` on). STAFF reach the routes; the
   * list's `can` says whether this business lets them write (server).
   */
  readonly estimatesRead: boolean;
  readonly estimatesCreate: boolean;
  readonly estimatesUpdate: boolean;
  readonly estimatesStatus: boolean;
  readonly estimatesShare: boolean;
  readonly estimatesPdf: boolean;
  /** MANAGER+. */
  readonly estimatesConvert: boolean;
  readonly estimatesDelete: boolean;
  readonly estimatesSettings: boolean;
  /** The estimate editor may search the business's customers. */
  readonly estimatesCustomers: boolean;
  readonly einvoiceRead: boolean;
  readonly einvoiceWrite: boolean;
  /** RX-25: record an e-way bill number keyed on the portal: MANAGER+, `einvoice` on. */
  readonly ewayBillWrite: boolean;
  /** RX-25: read the order's e-way bill (GST page roles). */
  readonly ewayBillRead: boolean;
  /** RX-25: the e-way bill screen (MANAGER+, `einvoice` on). */
  readonly ewayBillFiles: boolean;
  /** RX-24: may open Finance › GST › E-invoice (bulk files). */
  readonly einvoiceFiles: boolean;
  readonly reprintKot: boolean;
  readonly sendReceipt: boolean;
  readonly export: boolean;
  readonly tables: boolean;
  /** Orders › Offline review (OFF-04, BE-OFF-09): MANAGER+, feature `pos`. */
  readonly offlineReview: boolean;
  readonly offlineReviewResolve: boolean;
  /** ORD-FR-72: clear a stuck gateway guard (MANAGER+). */
  readonly clearGuard: boolean;
  /** ORD-FR-23: read the server's pending gateway attempt (BE-POS-06). */
  readonly gatewayAttempt: boolean;
  /** The way to the kitchen display from Orders (null = show nothing). */
  readonly kitchen: { readonly state: 'on' | 'off' | 'off-can-enable' | 'plan' } | null;
  /**
   * The business runs a kitchen display (on, and on its plan), whatever the
   * caller's role. Without one, open orders offer Complete straight away.
   */
  readonly kitchenDisplay: boolean;
}

export interface KdsAccess {
  readonly view: boolean;
  readonly reason: CapabilityReason | null;
  /** Item moves (Start, Done, Back, Served). False → view-only KDS (ORD-FR-56). */
  readonly act: boolean;
  readonly complete: boolean;
  readonly reprintKot: boolean;
  readonly canEnableFeature: boolean;
}

export interface OrdersPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly slug: string;
  readonly userId: string;
  readonly staffName: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  readonly currency: string;
  readonly timezone: string;
  /** The business type (RX-20: the shop till's salesperson filter). */
  readonly businessType: string;
  /**
   * UI-4d: the business takes QR or online orders, so orders can wait for a
   * staff accept (the Approval tab and tile mean something).
   */
  readonly guestOrdering: boolean;
  readonly access: OrdersAccess;
}

const GUEST_ORDER_FEATURES = new Set(['qr-ordering', 'online-ordering']);

export function ordersPage(data: {
  outcome: string;
  context?: BusinessContext;
  orders?: OrdersAccess | null;
  user: { id: string; name: string };
}): OrdersPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.orders) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    slug: b.slug,
    userId: data.user.id,
    staffName: data.user.name,
    tenant: tenantBase(b.type, b.slug),
    currency: b.currency,
    timezone: b.timezone,
    businessType: b.type,
    guestOrdering: b.enabledFeatures.some((f) => GUEST_ORDER_FEATURES.has(f)),
    access: data.orders,
  };
}

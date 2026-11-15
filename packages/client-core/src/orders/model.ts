import {
  DEFAULT_BUSINESS_PALETTE,
  expectedTenderOf,
  isAggregatorChannel,
  isOpenSelfReport,
  lineKotRound,
  lineVeg,
  menuNameTranslations,
  orderCallNumber,
  type AggregatorChannel,
  type MenuNameTranslations,
  type OrderTaxRegime,
  type PayAtDoorMethod,
} from '@ocopus/domain/browser';
import { minorFromApi, orderOptionNames, parsePricing, type PosPricing } from '../pos/model';
import { dailyOf } from '../pos/till';

/**
 * Orders view models (PRD 04 §6). The order, payments and refunds routes
 * return untyped JSON in the contract, so every field is read defensively
 * here and every money value becomes integer minor units (`bigint`).
 * Nothing in this file adds money up: totals are the server's.
 */

export interface OrderLine {
  readonly id: string;
  readonly name: string;
  /**
   * i18n PR 4: the menu's Hindi / Marathi names, kept on the line when it
   * was sold. The KDS shows the kitchen's language (`localizedMenuName`);
   * receipts and money screens keep `name`.
   */
  readonly translations?: MenuNameTranslations;
  /** CQ-20: the dish's mark as sold (`true` veg, `false` non-veg); null = not marked. */
  readonly veg: boolean | null;
  readonly quantity: number;
  readonly status: string;
  /** Picks as the kitchen reads them ("Large", "No onion"). */
  readonly options: readonly string[];
  readonly notes: string | null;
  readonly totalMinor: bigint;
  readonly unitMinor: bigint;
  /** The menu item the line was sold as (null for an open item). */
  readonly menuItemId: string | null;
  readonly categoryId: string | null;
  readonly cancellationReason: string | null;
  /**
   * Ready to serve (bottled water): skips the kitchen, starts `ready`, and
   * only the waiter moves it (to served). Stamped by the server when the
   * line was added.
   */
  readonly readyToServe: boolean;
  /** CQ-2: the KOT round the line went to the kitchen in; 0 = on no ticket yet. */
  readonly kotRound: number;
}

/**
 * CQ-2: the latest KOT round among an order's live lines (0 = nothing
 * printed). The KDS shows "Round 2" on a ticket from it.
 */
export function orderKotRound(lines: readonly OrderLine[]): number {
  let round = 0;
  for (const l of lines) if (l.status !== 'cancelled') round = Math.max(round, l.kotRound);
  return round;
}

export interface OrderAuditEntry {
  readonly action: string;
  /** Resolved name (BE-ORD-04) or null; never render the raw id. */
  readonly actorName: string | null;
  /** Who acted, without the id: a customer, the system, or a staff member. */
  readonly actorKind: 'customer' | 'system' | 'staff';
  readonly at: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface StationMeta {
  readonly stationName: string;
  readonly stationColor: string | null;
  readonly stationItemCount: number;
  readonly otherPendingItems: number;
}

export interface OrderView {
  readonly id: string;
  readonly orderNumber: string;
  /** BE-ORD-11: the day's call number; null on older orders. */
  readonly dailyNumber: number | null;
  readonly status: string;
  readonly paymentStatus: string;
  readonly orderType: string;
  readonly orderSource: string;
  readonly priority: string;
  readonly tableId: string | null;
  readonly tableNumber: string | null;
  readonly staffName: string | null;
  /** RX-20: the sale's salesperson (a team member's user id); null when none. */
  readonly salesStaffId: string | null;
  /** RX-49: the bill's customer (an id only), for an alteration's ready message. */
  readonly customerId?: string | null;
  /** The name on the order (QR / online / attached customer); masking is a view rule. */
  readonly customerName: string | null;
  readonly currency: string;
  readonly pricing: PosPricing;
  readonly balanceDueMinor: bigint;
  readonly lines: readonly OrderLine[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly targetAt: string | null;
  readonly completedAt: string | null;
  /** QA P0-1: when the kitchen was done (the food went out), closed or not. */
  readonly servedAt: string | null;
  readonly cancelledAt: string | null;
  /** When it became fully paid (the invoice date); see domain `invoiceIssued`. */
  readonly invoicedAt: string | null;
  readonly invoiceNumber: string | null;
  readonly audit: readonly OrderAuditEntry[];
  readonly station: StationMeta | null;
  readonly einvoice: {
    readonly status: string | null;
    readonly irn: string | null;
    readonly ewayBill: string | null;
  };
  readonly notes: string | null;
  /** BE-OO-28 staff hints on a QR order (`tableNotSeated`, `newDevice`, …); [] elsewhere. */
  readonly riskFlags: readonly string[]; /** AG-05: the app of an app (Swiggy/Zomato) order; null on every other order. */
  readonly channel: AggregatorChannel | null;
  /** The app's own order id (no `#`); null unless `channel` is set. */
  readonly externalOrderId: string | null;
  /** `ecom_9_5`: the operator pays the GST (s.9(5)); no tax invoice number. */
  readonly taxRegime: OrderTaxRegime;
  /**
   * CQ-15: how the guest said they'd pay at the counter or door (online
   * checkout `cash` / `upi` / `card`): "UPI expected", and the payment opens
   * on that tender. Null for an order paid online or with no choice.
   */
  readonly expectedTender: PayAtDoorMethod | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const s = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const sn = (v: unknown): string | null => {
  const t = s(v).trim();
  return t === '' ? null : t;
};
const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function parseLine(li: unknown, index: number, currency: string): OrderLine | null {
  if (!isRecord(li)) return null;
  const m = isRecord(li.modifiers) ? li.modifiers : {};
  const quantity = Math.max(1, n(li.quantity, 1));
  const totalMinor = minorFromApi(li.totalPrice ?? li.total, currency);
  return {
    id: s(li.id) || `line-${index}`,
    name: s(li.name) || 'Item',
    ...(() => {
      const translations = menuNameTranslations(li.translations);
      return translations ? { translations } : {};
    })(),
    veg: lineVeg(li),
    quantity,
    status: s(li.status) || 'pending',
    options: orderOptionNames(m),
    notes: sn(m.specialInstructions) ?? sn(li.notes) ?? sn(li.specialInstructions),
    totalMinor,
    unitMinor: minorFromApi(li.unitPrice ?? li.basePrice, currency),
    menuItemId: sn(li.menuItemId),
    categoryId: sn(li.categoryId),
    cancellationReason: sn(li.cancellationReason),
    readyToServe: li.readyToServe === true,
    kotRound: lineKotRound(li),
  };
}

function parseAudit(raw: unknown): OrderAuditEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((e): OrderAuditEntry[] => {
      if (!isRecord(e)) return [];
      const name =
        sn(e.performedByName) ??
        (isRecord(e.performedBy) ? sn(e.performedBy.name) : null) ??
        sn(e.actorName);
      return [
        {
          action: s(e.action),
          actorName: name,
          actorKind:
            e.performedBy === 'customer'
              ? 'customer'
              : e.performedBy === 'system'
                ? 'system'
                : 'staff',
          at: s(e.performedAt ?? e.at),
          details: isRecord(e.details) ? e.details : {},
        },
      ];
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** One order from `GET …/orders/:id`, the lists, the socket events or a write response. */
export function parseOrder(raw: unknown): OrderView {
  const r = isRecord(raw) && isRecord(raw.order) ? raw.order : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Order: missing id');
  const currency = s(r.currency) || 'INR';
  const items = Array.isArray(r.items) ? r.items : Array.isArray(r.orderItems) ? r.orderItems : [];
  const customer = isRecord(r.customerInfo)
    ? r.customerInfo
    : isRecord(r.customer)
      ? r.customer
      : {};
  const table = isRecord(r.table) ? r.table : {};
  const staff = isRecord(r.staff) ? r.staff : {};
  const ts = isRecord(r.timestamps) ? r.timestamps : {};
  const meta = isRecord(r._stationMeta) ? r._stationMeta : null;
  return {
    id: r.id,
    orderNumber: s(r.orderNumber),
    dailyNumber: dailyOf(r.dailyNumber),
    status: s(r.status) || 'active',
    paymentStatus: s(r.paymentStatus) || 'pending',
    orderType: s(r.orderType),
    orderSource: s(r.orderSource) || 'pos',
    priority: s(r.priority) || 'normal',
    tableId: sn(r.tableId) ?? sn(table.id),
    tableNumber: sn(r.tableNumber) ?? sn(table.tableNumber) ?? sn(table.displayName),
    staffName: sn(r.staffName) ?? sn(staff.name),
    salesStaffId: sn(r.salesStaffId),
    customerId: sn(r.customerId),
    customerName: sn(customer.name),
    currency,
    pricing: parsePricing(r.pricing, currency),
    balanceDueMinor: minorFromApi(r.balanceDue, currency),
    lines: items
      .map((li, i) => parseLine(li, i, currency))
      .filter((l): l is OrderLine => l !== null),
    createdAt: s(r.createdAt) || s(ts.placedAt),
    updatedAt: s(r.updatedAt),
    targetAt: sn(r.estimatedCompletionTime),
    completedAt: sn(r.actualCompletionTime) ?? sn(ts.completedAt),
    servedAt: sn(ts.servingAt),
    cancelledAt: sn(ts.cancelledAt),
    invoiceNumber: sn(r.invoiceNumber),
    invoicedAt: sn(r.invoicedAt),
    audit: parseAudit(r.auditTrail),
    station: meta
      ? {
          stationName: s(meta.stationName),
          stationColor: sn(meta.stationColor),
          stationItemCount: n(meta.stationItemCount),
          otherPendingItems: n(meta.otherPendingItems),
        }
      : null,
    einvoice: { status: sn(r.einvoiceStatus), irn: sn(r.irn), ewayBill: sn(r.ewayBillNumber) },
    notes: sn(r.notes) ?? sn(r.specialInstructions) ?? sn(r.deliveryNotes),
    riskFlags: Array.isArray(r.riskFlags)
      ? r.riskFlags.filter((f): f is string => typeof f === 'string')
      : [],
    channel: isAggregatorChannel(r.channel) ? r.channel : null,
    externalOrderId: isAggregatorChannel(r.channel) ? sn(r.externalOrderId) : null,
    taxRegime: r.taxRegime === 'ecom_9_5' ? 'ecom_9_5' : 'regular',
    expectedTender: expectedTenderOf(customer.paymentMethod),
  };
}

/** `{ orders }`, `{ data }` or a bare array → orders; unparseable rows are dropped. */
export function parseOrderList(raw: unknown): OrderView[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.orders)
      ? raw.orders
      : isRecord(raw) && Array.isArray(raw.data)
        ? raw.data
        : [];
  return list.flatMap((o) => {
    try {
      return [parseOrder(o)];
    } catch {
      return [];
    }
  });
}

export interface OrderPage {
  readonly orders: readonly OrderView[];
  readonly total: number;
}

/** `GET …/orders` → `{ orders, total }` (or `pagination.total`). */
export function parseOrderPage(raw: unknown): OrderPage {
  const orders = parseOrderList(raw);
  const r = isRecord(raw) ? raw : {};
  const pg = isRecord(r.pagination) ? r.pagination : {};
  const total =
    typeof r.total === 'number' ? r.total : typeof pg.total === 'number' ? pg.total : orders.length;
  return { orders, total };
}

export interface OrderStats {
  readonly totalOrders: number | null;
  readonly activeOrders: number | null;
  readonly completedOrders: number | null;
  readonly cancelledOrders: number | null;
  /** Absent for roles that may not see revenue (Q33). */
  readonly revenueMinor: bigint | null;
}

/** `GET …/orders/stats` → `{ stats }`. Revenue is null when the server omits it. */
export function parseOrderStats(raw: unknown, currency: string): OrderStats {
  const r = isRecord(raw) && isRecord(raw.stats) ? raw.stats : isRecord(raw) ? raw : {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const rev = r.netRevenue ?? r.totalRevenue;
  return {
    totalOrders: num(r.totalOrders),
    activeOrders: num(r.activeOrders),
    completedOrders: num(r.completedOrders),
    cancelledOrders: num(r.cancelledOrders),
    revenueMinor: rev === undefined || rev === null ? null : minorFromApi(rev, currency),
  };
}

export interface OrderSummary {
  readonly count: number;
  /** Completed orders whose money counts (paid, part refunded, refunded). */
  readonly revenueOrders: number;
  readonly grossMinor: bigint | null;
  readonly refundsMinor: bigint | null;
  readonly netMinor: bigint | null;
}

/** BE-ORD-01 aggregate for a filter. Shape-tolerant until the contract is regenerated. */
export function parseOrderSummary(raw: unknown, currency: string): OrderSummary {
  const r = isRecord(raw) && isRecord(raw.summary) ? raw.summary : isRecord(raw) ? raw : {};
  const m = (v: unknown) => (v === undefined || v === null ? null : minorFromApi(v, currency));
  return {
    count: n(r.count ?? r.totalOrders),
    revenueOrders: n(r.revenueOrders),
    grossMinor: m(r.gross ?? r.grossRevenue),
    refundsMinor: m(r.refunds ?? r.refundTotal),
    netMinor: m(r.net ?? r.netRevenue),
  };
}

/** UI-4d `GET …/orders/activity`: how busy the outlet was (counts only). */
export interface OrderActivity {
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
  /** Every day of the window, oldest first; cancelled orders not in `orders`. */
  readonly days: ReadonlyArray<{ date: string; orders: number; cancelled: number }>;
  /**
   * All 24 hours of the business's clock, summed over the window; null when
   * the plan doesn't include full analytics (the peak-hours gate).
   */
  readonly hours: ReadonlyArray<{ hour: number; orders: number }> | null;
}

const textOr = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);
const recordsOf = (v: unknown): Record<string, unknown>[] | null =>
  Array.isArray(v) ? v.filter(isRecord) : null;

export function parseOrderActivity(raw: unknown): OrderActivity {
  const r = isRecord(raw) ? raw : {};
  const hours = recordsOf(r.hours);
  return {
    from: textOr(r.from, ''),
    to: textOr(r.to, ''),
    timeZone: textOr(r.timeZone, 'UTC'),
    days: (recordsOf(r.days) ?? []).map((d) => ({
      date: textOr(d.date, ''),
      orders: n(d.orders),
      cancelled: n(d.cancelled),
    })),
    hours: hours?.map((h) => ({ hour: n(h.hour), orders: n(h.orders) })) ?? null,
  };
}

/** `GET …/orders/counts`: the Orders badges (perf PR 2). */
export interface OrderCounts {
  readonly pendingApproval: number;
  readonly open: number;
  /** Null when the caller's role can't open Orders › Offline review. */
  readonly offlineReview: number | null;
}

export function parseOrderCounts(raw: unknown): OrderCounts {
  const r = isRecord(raw) ? raw : {};
  return {
    pendingApproval: n(r.pendingApproval),
    open: n(r.open),
    offlineReview:
      typeof r.offlineReview === 'number' && Number.isFinite(r.offlineReview)
        ? r.offlineReview
        : null,
  };
}

export interface RefundView {
  readonly id: string;
  readonly amountMinor: bigint;
  readonly method: string;
  readonly status: string;
  readonly reason: string | null;
  readonly gateway: string | null;
  readonly failureReason: string | null;
  readonly at: string;
  readonly actorName: string | null;
  /** GST credit-note number (`INV2627/C000012`); null when none was issued. */
  readonly creditNoteNumber: string | null;
  /** The tax invoice that credit note is against. */
  readonly invoiceNumber: string | null;
}

export interface PaymentView {
  readonly id: string;
  readonly paymentNumber: string;
  readonly method: string;
  readonly gateway: string | null;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly status: string;
  readonly reference: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly idempotencyKey: string | null;
  /** `settlementInfo.refundRequired`: an excess the business owes back (ORD-FR-35). */
  readonly refundDueMinor: bigint | null;
  readonly actorName: string | null;
}

export function parsePayment(raw: unknown, fallbackCurrency = 'INR'): PaymentView | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const currency = s(raw.currency) || fallbackCurrency;
  const details = isRecord(raw.paymentDetails) ? raw.paymentDetails : {};
  const settlement = isRecord(raw.settlementInfo) ? raw.settlementInfo : {};
  const due = settlement.refundRequired;
  const processor = isRecord(raw.processor) ? raw.processor : {};
  return {
    id: raw.id,
    paymentNumber: s(raw.paymentNumber),
    method: s(raw.method),
    gateway: sn(raw.gatewayType) ?? sn(raw.gateway),
    amountMinor: minorFromApi(raw.amount, currency),
    currency,
    status: s(raw.status),
    reference:
      sn(raw.transactionReference) ??
      sn(details.transactionReference) ??
      sn(raw.gatewayPaymentId) ??
      null,
    createdAt: s(raw.createdAt),
    updatedAt: s(raw.updatedAt),
    idempotencyKey: sn(raw.idempotencyKey),
    refundDueMinor:
      due === undefined || due === null || due === false
        ? null
        : minorFromApi(isRecord(due) ? due.amount : due, currency),
    actorName: sn(raw.processedByName) ?? sn(processor.name),
  };
}

export interface OrderPayments {
  readonly payments: readonly PaymentView[];
  readonly totalPaidMinor: bigint;
}

/** `GET …/payments/order/:orderId` → `{ payments, totalPaid }`. */
export function parseOrderPayments(raw: unknown, currency: string): OrderPayments {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.payments) ? r.payments : Array.isArray(raw) ? raw : [];
  return {
    payments: list
      .map((p) => parsePayment(p, currency))
      .filter((p): p is PaymentView => p !== null)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    totalPaidMinor: minorFromApi(r.totalPaid, currency),
  };
}

export function parseRefunds(raw: unknown, currency: string): RefundView[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.refunds) ? r.refunds : Array.isArray(raw) ? raw : [];
  return list.flatMap((x): RefundView[] => {
    if (!isRecord(x) || typeof x.id !== 'string') return [];
    const by = isRecord(x.refundedByUser) ? x.refundedByUser : {};
    return [
      {
        id: x.id,
        amountMinor: minorFromApi(x.amount, currency),
        method: s(x.method),
        status: s(x.status) || 'completed',
        reason: sn(x.reason),
        gateway: sn(x.gateway),
        failureReason: sn(x.failureReason),
        at: s(x.refundedAt ?? x.createdAt),
        actorName: sn(x.refundedByName) ?? sn(by.name),
        creditNoteNumber: sn(x.creditNoteNumber),
        invoiceNumber: sn(x.invoiceNumber),
      },
    ];
  });
}

export interface RefundState {
  /** Amount − completed − pending refunds; never below 0 (ORD-FR-31). */
  readonly remainingMinor: bigint;
  readonly refundedMinor: bigint;
  readonly pending: boolean;
  /** The payment can take another refund now. */
  readonly refundable: boolean;
}

/** Refund headroom for one payment (ORD-FR-31, -33). */
export function refundState(payment: PaymentView, refunds: readonly RefundView[]): RefundState {
  const live = refunds.filter((r) => r.status === 'completed' || r.status === 'pending');
  const used = live.reduce((sum, r) => sum + r.amountMinor, 0n);
  const remaining = payment.amountMinor - used;
  const pending = refunds.some((r) => r.status === 'pending');
  const settled = payment.status === 'completed' || payment.status === 'partially_refunded';
  return {
    remainingMinor: remaining > 0n ? remaining : 0n,
    refundedMinor: refunds
      .filter((r) => r.status === 'completed')
      .reduce((sum, r) => sum + r.amountMinor, 0n),
    pending,
    refundable: settled && !pending && remaining > 0n,
  };
}

/** The open customer self-report on an order, if any (ORD-FR-26). */
export function openSelfReport(
  payments: readonly PaymentView[],
  orderId: string,
): PaymentView | null {
  return payments.find((p) => isOpenSelfReport(p, orderId)) ?? null;
}

export interface KitchenStation {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
  readonly isActive: boolean;
  /** Menu categories this station cooks: its KOT lines and its printer (TAURI-05). */
  readonly categoryIds: readonly string[];
}

export function parseStations(raw: unknown): KitchenStation[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.stations)
    ? r.stations
    : Array.isArray(raw)
      ? raw
      : Array.isArray(r.data)
        ? r.data
        : [];
  return list.flatMap((x): KitchenStation[] =>
    isRecord(x) && typeof x.id === 'string'
      ? [
          {
            id: x.id,
            name: s(x.name) || 'Station',
            color: sn(x.color),
            isActive: x.isActive !== false,
            categoryIds: Array.isArray(x.categoryIds)
              ? x.categoryIds.filter((c): c is string => typeof c === 'string')
              : [],
          },
        ]
      : [],
  );
}

export interface DisplayQueueOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  /** The number called at the counter, as on the receipt (D7). */
  readonly callNumber: string;
  readonly status: string;
  readonly orderType: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  /** When it last became ready (`ready` / `serving`), else null (BE-PUB-02). */
  readonly readyAt: string | null;
  /** When it was collected (`completed`, last 30 min, members only: BE-ORD-07). */
  readonly completedAt: string | null;
}

export interface DisplayQueue {
  readonly businessName: string;
  readonly businessLogo: string | null;
  /** IANA zone for the clock (Asia/Kolkata when the business never set one). */
  readonly timezone: string;
  readonly palette: string;
  /** Minutes a ready order stays on the public board (BE-PUB-03). */
  readonly readyWindowMinutes: number;
  /** The server clock (ISO) when the queue was read; null on an old API. */
  readonly serverTime: string | null;
  readonly orders: readonly DisplayQueueOrder[];
}

/** `GET /display/:slug/queue` → numbers and statuses only (ORD-FR-63). */
export function parseDisplayQueue(raw: unknown): DisplayQueue {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.orders) ? r.orders : [];
  const window = r.readyWindowMinutes;
  return {
    businessName: s(r.businessName),
    businessLogo: sn(r.businessLogo),
    timezone: s(r.timezone) || 'Asia/Kolkata',
    palette: s(r.palette) || DEFAULT_BUSINESS_PALETTE,
    readyWindowMinutes:
      typeof window === 'number' && Number.isFinite(window) && window > 0 ? window : 5,
    serverTime: sn(r.serverTime),
    orders: list.flatMap((o) => {
      if (!isRecord(o) || typeof o.id !== 'string') return [];
      const orderNumber = s(o.orderNumber);
      const dailyNumber = dailyOf(o.dailyNumber);
      return [
        {
          id: o.id,
          orderNumber,
          dailyNumber,
          callNumber: s(o.callNumber) || orderCallNumber(orderNumber, dailyNumber),
          status: s(o.status),
          orderType: s(o.orderType),
          createdAt: sn(o.createdAt),
          updatedAt: sn(o.updatedAt),
          readyAt: sn(o.readyAt),
          completedAt: sn(o.completedAt),
        },
      ];
    }),
  };
}

/** "Priya Sharma" → "P•••• S.": a masked customer name for read-limited views. */
export function maskName(name: string | null): string | null {
  if (!name) return null;
  return name
    .trim()
    .split(/\s+/)
    .map((part, i) =>
      i === 0
        ? `${part[0] ?? ''}${'•'.repeat(Math.max(2, Math.min(5, part.length - 1)))}`
        : `${part[0] ?? ''}.`,
    )
    .join(' ');
}

/** Kitchen-relevant view of the active list: all-day counts per item name (brief §9.3). */
export function allDayCounts(orders: readonly OrderView[]): {
  readonly queued: readonly [string, number][];
  readonly cooking: readonly [string, number][];
} {
  const queued = new Map<string, number>();
  const cooking = new Map<string, number>();
  for (const o of orders) {
    for (const l of o.lines) {
      const key = l.options.length > 0 ? `${l.name} · ${l.options.join(', ')}` : l.name;
      const map = l.status === 'pending' ? queued : l.status === 'preparing' ? cooking : null;
      if (map) map.set(key, (map.get(key) ?? 0) + l.quantity);
    }
  }
  const sort = (m: Map<string, number>) =>
    [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { queued: sort(queued), cooking: sort(cooking) };
}

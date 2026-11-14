import { unwrap } from '@ocopus/contract';
import type {
  OrderItemCancelReason,
  SettableOrderItemStatus,
  SettableOrderStatus,
} from '@ocopus/domain/browser';
import { dateKey, zonedDayStart } from '../format/date';
import type { PolicyClient } from '../http/clients';
import { toApiAmount } from '../pos/cart';
import {
  parseDisplayQueue,
  parseOrder,
  parseOrderCounts,
  parseOrderList,
  parseOrderPage,
  parseOrderPayments,
  parseOrderStats,
  parseOrderSummary,
  parseOrderActivity,
  parseRefunds,
  parseStations,
  type DisplayQueue,
  type KitchenStation,
  type OrderCounts,
  type OrderPage,
  type OrderPayments,
  type OrderStats,
  type OrderSummary,
  type OrderActivity,
  type OrderView,
  type RefundView,
} from './model';

/**
 * Orders and kitchen calls (PRD 04 §6; prefix `/business/:businessId`).
 * Every read here is uncached (FND-FR-30): the staff client sends no-store,
 * and realtime refetches go through the same functions.
 */

/**
 * Orders API capabilities that land with `feat/orders-api`. Each one keeps
 * its surface honest on an API that doesn't serve it yet: no figure the
 * server didn't compute, no filter that is silently ignored.
 */
export const ORDERS_API = {
  /** BE-ORD-01: `GET …/orders/summary` aggregate for a filter (PR #54). */
  summary: true,
  /** BE-ORD-02: `completedFrom` / `completedTo` on `GET …/orders` (PR #54). */
  completedRange: true,
  /** BE-47: `paymentStatus` on `GET …/orders` (PR #54). */
  paymentStatusFilter: true,
  /** BE-ORD-04: `performedByName` on `auditTrail` entries (PR #54). */
  actorNames: true,
  /** BE-ORD-03: `order:updated` on payment, refund and self-report writes (PR #54). */
  paymentEvents: true,
  /** BE-POS-06: the server-side pending gateway attempt per order (this PR). */
  gatewayAttempt: true,
  /** BE-44: rejecting a prepaid order refunds it through its gateway (this PR). */
  rejectRefund: true,
  /** BE-ORD-06: `idempotencyKey` on refunds (in the contract). */
  refundKey: true,
} as const;

/** Query keys; all under `['biz', id, 'orders']` so one invalidation refreshes every order view. */
export const ordersKeys = {
  all: (businessId: string) => ['biz', businessId, 'orders'] as const,
  active: (businessId: string, stationId?: string | null) =>
    ['biz', businessId, 'orders', 'active', stationId ?? 'all'] as const,
  list: (businessId: string, filters: OrderListFilters) =>
    ['biz', businessId, 'orders', 'list', filters] as const,
  summary: (businessId: string, filters: OrderListFilters) =>
    ['biz', businessId, 'orders', 'summary', filters] as const,
  /** UI-4d `GET …/orders/activity`: orders per business day and hour (counts). */
  activity: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'orders', 'activity', from, to] as const,
  stats: (businessId: string, date: string | null) =>
    ['biz', businessId, 'orders', 'stats', date ?? 'today'] as const,
  approvals: (businessId: string, page: number, size: number) =>
    ['biz', businessId, 'orders', 'approvals', page, size] as const,
  approvalCount: (businessId: string) => ['biz', businessId, 'orders', 'approval-count'] as const,
  /** `GET …/orders/counts`: approvals, kitchen work, offline review (perf PR 2). */
  counts: (businessId: string) => ['biz', businessId, 'orders', 'counts'] as const,
  order: (businessId: string, orderId: string) =>
    ['biz', businessId, 'orders', 'one', orderId] as const,
  /**
   * CQ-16 (R-6): the order's receipt (`GET …/orders/:id/receipt`). Refreshed
   * with the order: a receipt read after the first share of a split bill
   * must not be what Print sends once the bill is fully paid.
   */
  receipt: (businessId: string, orderId: string) =>
    ['biz', businessId, 'orders', 'receipt', orderId] as const,
  payments: (businessId: string, orderId: string) =>
    ['biz', businessId, 'orders', 'payments', orderId] as const,
  refunds: (businessId: string, paymentId: string) =>
    ['biz', businessId, 'orders', 'refunds', paymentId] as const,
  einvoice: (businessId: string, orderId: string) =>
    ['biz', businessId, 'orders', 'einvoice', orderId] as const,
  stations: (businessId: string) => ['biz', businessId, 'kitchen-stations'] as const,
  recent: (businessId: string) => ['biz', businessId, 'orders', 'recent'] as const,
  display: (slug: string) => ['display', slug] as const,
};

export interface OrderListFilters {
  readonly status?: string | null;
  readonly orderType?: string | null;
  readonly paymentStatus?: string | null;
  /** Business-timezone date keys `YYYY-MM-DD`; `to` is inclusive in the UI and sent as the exclusive next day. */
  readonly from?: string | null;
  readonly to?: string | null;
  /** Filter by completion time instead of creation (BE-ORD-02). */
  readonly by?: 'created' | 'completed';
  /** RX-20: sold by this team member (user id): the sale's salesperson or a line's. */
  readonly salesStaffId?: string | null;
  readonly limit: number;
  readonly offset: number;
}

const path = (businessId: string) => ({ businessId });

/**
 * A query's `signal` (perf-plan §2.3): when TanStack cancels a fetch (the
 * screen went away, the business was released) the request is aborted too,
 * instead of completing unseen.
 */
export interface FetchInit {
  readonly signal?: AbortSignal;
}
const signalOf = (init: FetchInit) => (init.signal ? { signal: init.signal } : {});

/** `2026-10-07` → `2026-10-08`. */
export function nextDateKey(key: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Query for `GET …/orders` and `…/summary`: only the filters that are set,
 * with business-timezone day bounds sent as instants (ORD-FR-09, GAPS-46).
 * Created range: `fromDate <= createdAt <= toDate` (inclusive), so `toDate`
 * is the last millisecond of the end day. Completed range: `completedFrom`
 * inclusive, `completedTo` exclusive (BE-ORD-02).
 */
export function listQuery(f: OrderListFilters, timeZone: string): Record<string, string | number> {
  const q: Record<string, string | number> = { limit: f.limit, offset: f.offset };
  if (f.status) q.status = f.status;
  if (f.orderType) q.orderType = f.orderType;
  if (f.paymentStatus && ORDERS_API.paymentStatusFilter) q.paymentStatus = f.paymentStatus;
  if (f.salesStaffId) q.salesStaffId = f.salesStaffId;
  const completed = f.by === 'completed' && ORDERS_API.completedRange;
  if (f.from) q[completed ? 'completedFrom' : 'fromDate'] = zonedDayStart(f.from, timeZone);
  if (f.to) {
    const end = zonedDayStart(nextDateKey(f.to), timeZone);
    q[completed ? 'completedTo' : 'toDate'] = completed
      ? end
      : new Date(Date.parse(end) - 1).toISOString();
  }
  return q;
}

/**
 * Open orders. The KDS sends `excludePendingApproval` (BE-ORD-05, Q53) so
 * only accepted orders reach the kitchen; a station implies it.
 */
export async function fetchActiveOrders(
  client: PolicyClient,
  businessId: string,
  options: { stationId?: string | null; kitchen?: boolean; signal?: AbortSignal } = {},
): Promise<OrderView[]> {
  const raw = await fetchActiveOrdersRaw(client, businessId, options);
  return options.kitchen ? kdsOrdersSelect(raw) : parseOrderList(raw);
}

/**
 * `GET …/orders/active` as sent. The KDS board caches this raw DTO (class A,
 * persisted through `toPersistedOrder`) and parses in `select`: the parsed
 * `OrderView` copies the guest name into `customerName`, which no projection
 * of the wire shape would know to drop (read-layer-brief §4.3).
 */
export async function fetchActiveOrdersRaw(
  client: PolicyClient,
  businessId: string,
  options: { stationId?: string | null; kitchen?: boolean; signal?: AbortSignal } = {},
): Promise<unknown> {
  const query: { stationId?: string; excludePendingApproval?: boolean } = {};
  if (options.stationId) query.stationId = options.stationId;
  if (options.kitchen) query.excludePendingApproval = true;
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/active', {
      params: { path: path(businessId), query: query as never },
      ...signalOf(options),
    }),
  );
}

/** `select` for the KDS board: parsed, and never an unapproved order (Q53). */
export const kdsOrdersSelect = (raw: unknown): OrderView[] =>
  parseOrderList(raw).filter((o) => o.status !== 'pending_approval');

export async function fetchOrders(
  client: PolicyClient,
  businessId: string,
  filters: OrderListFilters,
  timeZone: string,
  init: FetchInit = {},
): Promise<OrderPage> {
  return parseOrderPage(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders', {
        params: {
          path: path(businessId),
          query: listQuery(filters, timeZone) as never,
        },
        ...signalOf(init),
      }),
    ),
  );
}

/**
 * The Orders badges in one call (perf PR 2): pending approvals, open kitchen
 * orders and (MANAGER+) the offline review count. Replaces
 * `GET …/orders?status=pending_approval&limit=1` as a badge counter.
 */
export async function fetchOrderCounts(
  client: PolicyClient,
  businessId: string,
  init: FetchInit = {},
): Promise<OrderCounts> {
  return parseOrderCounts(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/counts', {
        params: { path: path(businessId) },
        ...signalOf(init),
      }),
    ),
  );
}

/** BE-ORD-01: the server aggregate for the same filter (never a page sum, ORD-FR-10). */
export async function fetchOrderSummary(
  client: PolicyClient,
  businessId: string,
  filters: OrderListFilters,
  timeZone: string,
  currency: string,
  init: FetchInit = {},
): Promise<OrderSummary | null> {
  if (!ORDERS_API.summary) return null;
  const { limit: _l, offset: _o, ...q } = listQuery(filters, timeZone);
  void _l;
  void _o;
  return parseOrderSummary(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/summary', {
        params: { path: path(businessId), query: q as never },
        ...signalOf(init),
      }),
    ),
    currency,
  );
}

/**
 * UI-4d: orders placed per business day (`YYYY-MM-DD`, business timezone)
 * and per hour of the business's clock over `from`..`to` (inclusive, at most
 * a year). Counts only.
 */
export async function fetchOrderActivity(
  client: PolicyClient,
  businessId: string,
  range: { readonly from: string; readonly to: string },
  init: FetchInit = {},
): Promise<OrderActivity> {
  return parseOrderActivity(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/activity', {
        params: { path: path(businessId), query: { from: range.from, to: range.to } },
        ...signalOf(init),
      }),
    ),
  );
}

export async function fetchOrderStats(
  client: PolicyClient,
  businessId: string,
  date: string | null,
  currency: string,
): Promise<OrderStats> {
  return parseOrderStats(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/stats', {
        params: { path: path(businessId), query: (date ? { date } : {}) as never },
      }),
    ),
    currency,
  );
}

export async function fetchOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  init: FetchInit = {},
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/{orderId}', {
        params: { path: { businessId, orderId } },
        ...signalOf(init),
      }),
    ),
  );
}

export async function fetchOrderByNumber(
  client: PolicyClient,
  businessId: string,
  orderNumber: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/by-number/{orderNumber}', {
        params: { path: { businessId, orderNumber } },
      }),
    ),
  );
}

export async function fetchOrderPayments(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  currency: string,
): Promise<OrderPayments> {
  return parseOrderPayments(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/payments/order/{orderId}', {
        params: { path: { businessId, orderId } },
      }),
    ),
    currency,
  );
}

export async function fetchRefunds(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
  currency: string,
): Promise<RefundView[]> {
  return parseRefunds(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/payments/{paymentId}/refunds', {
        params: { path: { businessId, paymentId }, query: { limit: 50, offset: 0 } as never },
      }),
    ),
    currency,
  );
}

export async function fetchStations(
  client: PolicyClient,
  businessId: string,
): Promise<KitchenStation[]> {
  return parseStations(await fetchStationsRaw(client, businessId));
}

/** `GET …/kitchen-stations` as sent (class A). */
export async function fetchStationsRaw(client: PolicyClient, businessId: string): Promise<unknown> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/kitchen-stations', {
      params: { path: path(businessId) },
    }),
  );
}

/** `select` for {@link fetchStationsRaw}. */
export const stationsSelect = (raw: unknown): KitchenStation[] => parseStations(raw);

export async function fetchDisplayQueue(client: PolicyClient, slug: string): Promise<DisplayQueue> {
  return parseDisplayQueue(
    await unwrap(client.api.GET('/api/v1/display/{slug}/queue', { params: { path: { slug } } })),
  );
}

export interface EinvoiceState {
  readonly status: string | null;
  readonly irn: string | null;
  readonly generatedAt: string | null;
  readonly ewayBill: string | null;
  /** RX-24: the IRP acknowledgement, once the IRN is recorded. */
  readonly ackNo: string | null;
  readonly ackDate: string | null;
  /** RX-24: the e-invoice document's own status (`exported`, `generated`, …). */
  readonly documentStatus: string | null;
  /** RX-24: the portal's refusal, for a `failed` document. */
  readonly lastError: string | null;
}

export async function fetchEinvoice(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<EinvoiceState> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/einvoice/status/{orderId}', {
      params: { path: { businessId, orderId } },
    }),
  );
  const r = res.einvoice;
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  return {
    status: str(r.einvoiceStatus),
    irn: str(r.irn),
    generatedAt: str(r.irnGeneratedAt),
    ewayBill: str(r.ewayBillNumber),
    ackNo: str(r.document?.ackNo),
    ackDate: str(r.document?.ackDate),
    documentStatus: str(r.document?.status),
    lastError: str(r.document?.lastError),
  };
}

// ── Writes ─────────────────────────────────────────────────────────────

/**
 * Move an order. QA P0-1: `completed` closes it only when nothing is left to
 * pay; with money due the server treats it as "kitchen done" (`serving`) or,
 * already served, refuses it (409 `ORDER_UNPAID`) unless a MANAGER+ sends
 * `closeUnpaid` (403 `ORDER_CLOSE_UNPAID_REQUIRES_MANAGER` below that).
 */
export async function setOrderStatus(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  status: SettableOrderStatus,
  reason?: string,
  opts: { closeUnpaid?: boolean; managerApprovalToken?: string } = {},
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/status', {
        params: { path: { businessId, orderId } },
        body: {
          status,
          ...(reason ? { reason } : {}),
          ...(opts.closeUnpaid ? { closeUnpaid: true } : {}),
          // QA P1-7: a manager's approval to cancel a sent or paid order.
          ...(opts.managerApprovalToken ? { managerApprovalToken: opts.managerApprovalToken } : {}),
        },
      }),
    ),
  );
}

export async function setItemStatus(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemId: string,
  status: SettableOrderItemStatus,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/items/{itemId}/status', {
        params: { path: { businessId, orderId, itemId } },
        body: { status },
      }),
    ),
  );
}

export async function setItemsStatus(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemIds: readonly string[],
  status: SettableOrderItemStatus,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/items/bulk-status', {
        params: { path: { businessId, orderId } },
        body: { itemIds: [...itemIds], status },
      }),
    ),
  );
}

export async function cancelItem(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemId: string,
  reason: OrderItemCancelReason,
  note?: string,
  /** QA P1-7: a manager's approval to void a line the kitchen has. */
  managerApprovalToken?: string,
  /**
   * CQ-8: cancel only `quantity` of the line. `cancelledLineId` is minted
   * once per cancel (a retry sends the same, so it cancels once).
   */
  part?: { quantity: number; cancelledLineId: string },
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/items/{itemId}/cancel', {
        params: { path: { businessId, orderId, itemId } },
        body: {
          reason,
          ...(note ? { note } : {}),
          ...(managerApprovalToken ? { managerApprovalToken } : {}),
          ...(part ? { quantity: part.quantity, cancelledLineId: part.cancelledLineId } : {}),
        },
      }),
    ),
  );
}

export async function setItemQuantity(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemId: string,
  quantity: number,
  /** QA P1-7: a manager's approval to lower a line the kitchen has. */
  managerApprovalToken?: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/items/quantity', {
        params: { path: { businessId, orderId } },
        body: { itemId, quantity, ...(managerApprovalToken ? { managerApprovalToken } : {}) },
      }),
    ),
  );
}

export async function removeItem(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemId: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.DELETE('/api/v1/business/{businessId}/orders/{orderId}/items/{itemId}', {
        params: { path: { businessId, orderId, itemId } },
      }),
    ),
  );
}

/** "Ready in" choices on accept (QA P2-12), in minutes. */
export const ACCEPT_ETA_MINUTES = [10, 15, 20, 30, 45] as const;

/**
 * Accept a waiting order. `estimatedMinutes` (QA P2-12) sets "Ready by …"
 * on the guest's tracker.
 */
export async function acceptOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  estimatedMinutes?: number,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/accept', {
      params: { path: { businessId, orderId } },
      ...(estimatedMinutes ? { body: { estimatedMinutes } } : {}),
    }),
  );
}

export async function rejectOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  reason?: string,
): Promise<{ refunded: number }> {
  // BE-44: a prepaid order is refunded through its gateway before it is
  // cancelled; `refunds` lists those refunds.
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/reject', {
      params: { path: { businessId, orderId } },
      body: reason ? { reason } : {},
    }),
  );
  const refunds = (raw as { refunds?: unknown } | undefined)?.refunds;
  return { refunded: Array.isArray(refunds) ? refunds.length : 0 };
}

/**
 * BE-ORD-08: bring an order completed in the last 10 minutes back to
 * `ready`. `source: 'kds'` lets STAFF recall from the kitchen display.
 */
export async function recallOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  source: 'kds' | 'orders',
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/recall', {
      params: { path: { businessId, orderId } },
      body: { source },
    }),
  );
}

export async function transferOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  targetTableId: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/transfer', {
        params: { path: { businessId, orderId } },
        body: { targetTableId },
      }),
    ),
  );
}

export async function splitOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  itemIds: readonly string[],
  targetTableId: string,
): Promise<{ newOrderId: string | null }> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/split', {
      params: { path: { businessId, orderId } },
      body: { itemIds: [...itemIds], targetTableId },
    }),
  )) as Record<string, unknown> | null;
  const r = raw ?? {};
  const pick = (v: unknown) =>
    v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string'
      ? (v as { id: string }).id
      : null;
  return { newOrderId: pick(r.newOrder) ?? pick(r.splitOrder) ?? pick(r.order) };
}

export async function mergeOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  sourceOrderId: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/merge', {
        params: { path: { businessId, orderId } },
        body: { sourceOrderId },
      }),
    ),
  );
}

/** `POST …/orders/:id/discount` (ORD-FR-40, -71); a manager's approval token is sent once, then dropped. */
export async function applyOrderDiscount(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  discount: { type: 'percentage' | 'fixed'; value: string; reason?: string },
  managerApprovalToken?: string,
): Promise<OrderView> {
  return parseOrder(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/discount', {
        params: { path: { businessId, orderId } },
        body: {
          type: discount.type,
          value: Number(discount.value),
          ...(discount.reason ? { reason: discount.reason } : {}),
          ...(managerApprovalToken ? { managerApprovalToken } : {}),
        },
      }),
    ),
  );
}

export async function deleteOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/orders/{orderId}', {
      params: { path: { businessId, orderId } },
    }),
  );
}

export async function reprintKot(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<unknown> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/reprint-kot', {
      params: { path: { businessId, orderId } },
    }),
  );
}

export async function confirmSelfReport(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
  expectedUpdatedAt: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/self-reports/{paymentId}/confirm', {
      params: { path: { businessId, paymentId } },
      body: { expectedUpdatedAt },
    }),
  );
}

export async function rejectSelfReport(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
  expectedUpdatedAt: string,
  reason?: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/self-reports/{paymentId}/reject', {
      params: { path: { businessId, paymentId } },
      body: { expectedUpdatedAt, ...(reason ? { reason } : {}) },
    }),
  );
}

/**
 * `aggregator`: back to the app (Swiggy/Zomato), the only way an app
 * payment is refunded (AG-02); never offered for any other payment.
 */
export type RefundMethod =
  | 'original'
  | 'cash'
  | 'card'
  | 'upi'
  | 'other'
  | 'aggregator'
  // RX-48: back to the customer's store credit, or onto the gift voucher paid with.
  | 'store_credit'
  | 'gift_voucher';

export interface RefundInput {
  readonly paymentId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly method: RefundMethod;
  /** The payment's gateway when refunding back through it. */
  readonly gateway: string | null;
  readonly reason: string;
  readonly idempotencyKey: string;
  /** "Return to stock" (inventory BE-INV-19): order lines put back on the shelf. */
  readonly restock?: readonly { orderLineId: string; qty: number }[];
}

/** Body for `POST …/payments/:id/refund` (ORD-FR-32, -36). "Original" means the gateway itself. */
export function refundBody(input: RefundInput) {
  const refundMethod =
    input.method === 'original'
      ? ((input.gateway === 'stripe' ? 'stripe' : 'razorpay') as 'stripe' | 'razorpay')
      : input.method;
  return {
    amount: toApiAmount(input.amountMinor, input.currency),
    refundMethod,
    ...(input.reason.trim() ? { reason: input.reason.trim() } : {}),
    idempotencyKey: input.idempotencyKey,
    ...(input.restock?.length ? { restock: input.restock.map((r) => ({ ...r })) } : {}),
  };
}

export async function refundPayment(
  client: PolicyClient,
  businessId: string,
  input: RefundInput,
): Promise<unknown> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/{paymentId}/refund', {
      params: { path: { businessId, paymentId: input.paymentId } },
      body: refundBody(input),
    }),
  );
}

export async function voidPayment(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/payments/{paymentId}', {
      params: { path: { businessId, paymentId } },
    }),
  );
}

/**
 * `GET …/orders/export`: the sales register (invoices and credit notes) for
 * the filter's business-day range, through the client so the API base is
 * used (ORD-FR-12, BE-ANA-16). The range is two `YYYY-MM-DD` keys; with
 * none, today. The server names the file and refuses (413) above 50,000 rows.
 */
export async function exportOrders(
  client: PolicyClient,
  businessId: string,
  filters: Pick<OrderListFilters, 'from' | 'to'>,
  timeZone: string,
): Promise<Blob> {
  const today = dateKey(Date.now(), { timeZone });
  const from = filters.from ?? filters.to ?? today;
  const to = filters.to ?? filters.from ?? today;
  const result = await client.api.GET('/api/v1/business/{businessId}/orders/export', {
    params: { path: path(businessId), query: { from, to } },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

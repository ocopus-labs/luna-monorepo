import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import {
  foldMenuDelta,
  type ClientMetricName,
  type MenuResyncReason,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import {
  minorFromApi,
  parseApprovers,
  parsePosCustomer,
  parsePosMenu,
  parsePosOrder,
  parsePosPayment,
  parsePosTables,
  parseOpenOrders,
  type PosApprover,
  type PosCustomer,
  type PosMenu,
  type PosOrder,
  type PosOpenOrder,
  type PosPayment,
  type PosTable,
} from './model';
import { toApiAmount } from './cart';
import {
  parseKot,
  parseQuote,
  parseReceipt,
  type PosKot,
  type PosQuote,
  type PosReceipt,
} from './documents';
import { normaliseCouponCode } from './promotions';
import type { ManualTender } from './tender';

/**
 * POS calls (PRD 03 §6; prefix `/business/:businessId`). Paths and request
 * bodies come from the contract; responses go through `./model`, which turns
 * every money value into minor units.
 */

/**
 * POS API capabilities that land with the POS API batch (`feat/pos-api`) or
 * later. Each switch hides its surface on an API that doesn't serve it
 * (PRD 00 §4, capability `backed: false`): no control that 404s, no success
 * that wasn't recorded. Flip one when its endpoint is on `dev` and the
 * contract is regenerated.
 */
export const POS_API = {
  /** BE-01: `idempotencyKey` on `CreateOrderDto` (in the contract). */
  idempotentCreate: true,
  /** BE-POS-03: `POST …/manager-approvals` and `GET …/manager-pin/approvers` (in the contract). */
  managerApproval: true,
  /**
   * BE-POS-02: `createOrder` seats the dine-in table itself (PR #52). The
   * till must not call `POST …/tables/:id/session/start` afterwards; that now
   * 400s on a seated table. Off = the interim client call (POS-FR-29).
   */
  tableSessionOnCreate: true,
  /** BE-POS-07: `GET …/orders/:id/receipt`, one receipt per order listing every payment. */
  orderReceipt: true,
  /** BE-POS-04: `POST …/orders/:id/print-kot` (first print; later calls are reprints). */
  printKot: true,
  /** BE-POS-01: loyalty redemption bound to order creation (`loyaltyRedemption` on quote/create, customers phase B). */
  loyaltyRedemption: true,
  /** BE-POS-05: `couponCode` validated on the staff quote and create (customers phase B). */
  couponCode: true,
  /** BE-28: STAFF read of enabled gateways (Stripe, Razorpay) and their public keys. */
  gateways: false,
  /** BE-DR-01: remaining-stock count on menu items ("Last 3 left"). */
  remainingStock: false,
  /** ORD-3: `settle` on `POST …/orders` for counter sales (created, paid, invoiced, closed at once). */
  instantSale: true,
} as const;

export type PosApiFlags = { -readonly [K in keyof typeof POS_API]: boolean };

const biz = (businessId: string) => ({ params: { path: { businessId } } });

/** Query keys. Every POS key sits under `['biz', id, 'pos']`; the menu shares the catalog's key. */
export const posKeys = {
  all: (businessId: string) => ['biz', businessId, 'pos'] as const,
  /** Same key the catalog invalidates after every write (CAT-FR-38). */
  menu: (businessId: string) => ['biz', businessId, 'menu'] as const,
  favorites: (businessId: string) => ['biz', businessId, 'pos', 'favorites'] as const,
  settings: (businessId: string) => ['biz', businessId, 'pos', 'settings'] as const,
  quote: (businessId: string, hash: string) => ['biz', businessId, 'pos', 'quote', hash] as const,
  tables: (businessId: string) => ['biz', businessId, 'pos', 'tables'] as const,
  customer: (businessId: string, customerId: string) =>
    ['biz', businessId, 'pos', 'customer', customerId] as const,
  order: (businessId: string, orderId: string) =>
    ['biz', businessId, 'pos', 'order', orderId] as const,
  receipt: (businessId: string, orderId: string) =>
    ['biz', businessId, 'pos', 'receipt', orderId] as const,
  approvers: (businessId: string) => ['biz', businessId, 'pos', 'approvers'] as const,
  openOrders: (businessId: string) => ['biz', businessId, 'pos', 'open-orders'] as const,
  /** RX-20: who the till can name as the salesperson. */
  salespeople: (businessId: string) => ['biz', businessId, 'pos', 'salespeople'] as const,
};

/** A fresh key for one create or payment attempt (00 §8). */
export function newAttemptKey(): string {
  return `pos-${crypto.randomUUID()}`;
}

// ── Menu ────────────────────────────────────────────────────────────────

export async function fetchPosMenu(
  client: PolicyClient,
  businessId: string,
  currency: string,
): Promise<PosMenu> {
  return parsePosMenu(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/menu', biz(businessId))),
    currency,
  );
}

/** The menu as the wire sent it (JSON-safe): what a class-A query caches and persists (read-layer-brief §4.3). */
export type PosMenuRaw = Schema<'MenuResponseDto'>;

export async function fetchPosMenuRaw(
  client: PolicyClient,
  businessId: string,
): Promise<PosMenuRaw> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/menu', biz(businessId)));
}

/** RX-17: `GET …/menu/changes?since=` as the wire sent it. */
export type PosMenuChangesRaw = Schema<'MenuChangesResponseDto'>;

export async function fetchPosMenuChangesRaw(
  client: PolicyClient,
  businessId: string,
  since: number,
): Promise<PosMenuChangesRaw> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/changes', {
      params: { path: { businessId }, query: { since } },
    }),
  );
}

/**
 * RX-18 (CAT-10b): how one menu refresh went, for the read-layer telemetry
 * (`menu.sync_*` counters) and tests. `full`: no usable held copy, so the
 * full menu; `delta`: changes folded in; `unchanged`: nothing moved, the
 * held copy came back as is; `resync`: a held copy, but the full menu had
 * to be fetched (`reason`: the server said full, a gap, another projection,
 * an unknown shape, or `error` when the changes call failed).
 */
export type MenuSyncOutcome =
  { kind: 'full' | 'delta' | 'unchanged' } | { kind: 'resync'; reason: MenuResyncReason | 'error' };

const menuSyncListeners = new Set<(o: MenuSyncOutcome) => void>();

/** Hear every incremental menu refresh's outcome; returns the unsubscribe. */
export function onMenuSync(fn: (o: MenuSyncOutcome) => void): () => void {
  menuSyncListeners.add(fn);
  return () => menuSyncListeners.delete(fn);
}

/** The read-layer counter an outcome adds to (`menu.*` in `CLIENT_METRICS`). */
export function menuSyncMetric(o: MenuSyncOutcome): ClientMetricName {
  return o.kind === 'resync' ? `menu.resync_${o.reason}` : `menu.sync_${o.kind}`;
}

function reportMenuSync(o: MenuSyncOutcome): void {
  for (const l of menuSyncListeners) {
    try {
      l(o);
    } catch {
      // A listener never breaks the menu.
    }
  }
}

/**
 * RX-17 (CAT-10a) / RX-18 (CAT-10b): the raw menu, fetched incrementally.
 * With a held copy (the query cache, restored from the device store:
 * IndexedDB on the web, SQLite in the apps) it asks only for what changed
 * since that copy's revision and decides with `foldMenuDelta`, the same
 * decision the hub runtime makes:
 *
 * - **unchanged**: the held copy comes back as the same object, so TanStack
 *   keeps its data (no structural walk of a multi-MB menu) and the read
 *   cache skips re-writing it (`persistentQuery`);
 * - **applied**: the changes folded in (the same DTO a full fetch returns);
 * - **resync**: the full `GET …/menu` when the server says `full` (a gap it
 *   can't cover), the delta doesn't start at the held revision, the copy was
 *   served under another projection (an app update across a wire level, a
 *   role change: foundations Q10), the answer has an unknown shape, or the
 *   call fails (an older API without the route included).
 *
 * `select`, persistence and the pricing kit (`offlineReducerContext`) are
 * unchanged. Old clients never call the changes route and keep the full
 * menu as before.
 */
export async function fetchPosMenuRawSince(
  client: PolicyClient,
  businessId: string,
  held: PosMenuRaw | null | undefined,
): Promise<PosMenuRaw> {
  const since = held?.revision;
  if (
    !held ||
    typeof since !== 'number' ||
    !Number.isInteger(since) ||
    since < 0 ||
    !Array.isArray(held.items)
  ) {
    const raw = await fetchPosMenuRaw(client, businessId);
    reportMenuSync({ kind: 'full' });
    return raw;
  }
  let reason: MenuResyncReason | 'error';
  try {
    const fold = foldMenuDelta(held, await fetchPosMenuChangesRaw(client, businessId, since));
    if (fold.kind !== 'resync') {
      reportMenuSync({ kind: fold.kind === 'applied' ? 'delta' : 'unchanged' });
      return fold.menu;
    }
    reason = fold.reason;
  } catch {
    reason = 'error';
  }
  // The full menu (its own error is the one shown).
  const raw = await fetchPosMenuRaw(client, businessId);
  reportMenuSync({ kind: 'resync', reason });
  return raw;
}

const menuSelects = new Map<string, (raw: PosMenuRaw) => PosMenu>();
/**
 * `select` for a raw menu query: one function per currency, so TanStack
 * memoises the parse per data reference (parse once per fetch or restore).
 */
export function posMenuSelect(currency: string): (raw: PosMenuRaw) => PosMenu {
  let fn = menuSelects.get(currency);
  if (!fn) {
    fn = (raw) => parsePosMenu(raw, currency);
    menuSelects.set(currency, fn);
  }
  return fn;
}

export async function fetchFavorites(client: PolicyClient, businessId: string): Promise<string[]> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/favorites', biz(businessId)),
  );
  return raw.favorites;
}

export async function setFavorite(
  client: PolicyClient,
  businessId: string,
  menuItemId: string,
  on: boolean,
): Promise<string[]> {
  const raw = on
    ? await unwrap(
        client.api.POST('/api/v1/business/{businessId}/menu/favorites', {
          ...biz(businessId),
          body: { menuItemId },
        }),
      )
    : await unwrap(
        client.api.DELETE('/api/v1/business/{businessId}/menu/favorites/{menuItemId}', {
          params: { path: { businessId, menuItemId } },
        }),
      );
  const favorites = (raw as unknown as { favorites?: unknown } | null)?.favorites;
  return Array.isArray(favorites)
    ? favorites.filter((x): x is string => typeof x === 'string')
    : [];
}

// ── Settings the till reads ─────────────────────────────────────────────

export interface PosSettings {
  /** `settings.paymentMethods` (Q66), `null` when never saved. */
  readonly paymentMethods: readonly string[] | null;
}

/** `GET /business/:id` (any member) for the tender list; the context DTO doesn't carry it. */
export async function fetchPosSettings(
  client: PolicyClient,
  businessId: string,
): Promise<PosSettings> {
  const raw = (await unwrap(
    client.api.GET('/api/v1/business/{businessId}', { params: { path: { businessId } } }),
  )) as unknown as { business?: { settings?: { paymentMethods?: unknown } } };
  const pm = raw.business?.settings?.paymentMethods;
  return {
    paymentMethods: Array.isArray(pm) ? pm.filter((x): x is string => typeof x === 'string') : null,
  };
}

// ── Quote and create ────────────────────────────────────────────────────

export async function quoteOrder(
  client: PolicyClient,
  businessId: string,
  body: Schema<'QuoteOrderDto'>,
  signal?: AbortSignal,
): Promise<PosQuote> {
  return parseQuote(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/quote', {
        ...biz(businessId),
        body,
        ...(signal ? { signal } : {}),
      }),
    ),
  );
}

export interface CreatedOrder {
  readonly order: PosOrder;
  /** True when a retry with the same key returned the first order (BE-01). */
  readonly replay: boolean;
}

export async function createOrder(
  client: PolicyClient,
  businessId: string,
  body: Schema<'CreateOrderDto'>,
): Promise<CreatedOrder> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders', { ...biz(businessId), body }),
  );
  return { order: parsePosOrder(raw.order), replay: raw.idempotentReplay === true };
}

/** ORD-3: `POST …/orders` with `settle`: a counter sale and its tenders in one body. */
export type InstantSaleBody = Schema<'CreateOrderDto'> & { settle: Schema<'InstantSaleSettleDto'> };

/** ORD-3: what an instant sale recorded with its order. */
export interface InstantSaleResult extends CreatedOrder {
  /** Cash change due back (over the cash tenders). */
  readonly change: number;
  /** Cash tenders: false when the cash reached no drawer. */
  readonly drawerRecorded: boolean | null;
  /** The cashier-facing sentence when the cash reached no drawer. */
  readonly drawerWarning: string | null;
  /** A manager's late cash landed in this closed drawer session. */
  readonly lateCashSessionId: string | null;
}

/**
 * ORD-3: a counter sale in one call: the server prices the bill, records
 * the payments (cash into the open drawer), issues the invoice and closes
 * the order in one transaction. The payments must add up to the server's
 * total (409 `INSTANT_SALE_TOTAL_MISMATCH`, `details.expected`). Send the
 * same `idempotencyKey` on every retry: a replay returns the same order.
 */
export async function instantSale(
  client: PolicyClient,
  businessId: string,
  body: InstantSaleBody,
): Promise<InstantSaleResult> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders', { ...biz(businessId), body }),
  );
  const sale = raw.sale;
  const order = parsePosOrder(raw.order);
  return {
    // QA-F1 (RCP-3): the order row comes back without its payments; the
    // sale's own tender rows are them (so the till knows an on-account sale).
    order:
      order.payments.length === 0 && sale?.payments?.length
        ? {
            ...order,
            payments: sale.payments
              .map((p) => parsePosPayment(p, order.currency))
              .filter((p): p is PosPayment => p !== null),
          }
        : order,
    replay: raw.idempotentReplay === true,
    change: typeof sale?.change === 'number' ? sale.change : 0,
    drawerRecorded: typeof sale?.drawerRecorded === 'boolean' ? sale.drawerRecorded : null,
    drawerWarning: sale?.drawerWarning?.message ?? null,
    lateCashSessionId: sale?.lateCash?.sessionId ?? null,
  };
}

/** The bill's total the server expected, from a 409 `INSTANT_SALE_TOTAL_MISMATCH`; else null. */
export function instantSaleExpectedTotal(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== 'INSTANT_SALE_TOTAL_MISMATCH') return null;
  const expected = ((error.details ?? {}) as Record<string, unknown>).expected;
  return typeof expected === 'number' && Number.isFinite(expected) ? expected : null;
}

/** The booking a dine-in send ran into (QA P1-6, 409 `TABLE_RESERVED_NOW`). */
export interface ReservedTableBooking {
  readonly id: string;
  readonly customerName: string;
  /** `HH:mm`, the business's clock. */
  readonly time: string;
  readonly partySize: number;
}

/**
 * The table is reserved for a booking that is due: staff choose to seat the
 * booking or a walk-in, and the send is retried with `tableChoice`. Null for
 * any other failure.
 */
export function reservedTableBooking(
  error: unknown,
): { tableId: string; reservation: ReservedTableBooking } | null {
  if (!(error instanceof ApiError) || error.code !== 'TABLE_RESERVED_NOW') return null;
  const d = (error.details ?? {}) as Record<string, unknown>;
  const r = (d.reservation ?? {}) as Record<string, unknown>;
  if (typeof d.tableId !== 'string' || typeof r.id !== 'string') return null;
  return {
    tableId: d.tableId,
    reservation: {
      id: r.id,
      customerName: typeof r.customerName === 'string' ? r.customerName : '',
      time: typeof r.time === 'string' ? r.time : '',
      partySize: typeof r.partySize === 'number' ? r.partySize : 0,
    },
  };
}

/** RX-20: one team member the till can name as the salesperson. */
export interface PosSalesperson {
  readonly userId: string;
  readonly firstName: string;
  /** QA POS-8: the full name (the till's picker). */
  readonly name: string;
  /** QA POS-8: offered at the till (not the accountant or an HQ owner). */
  readonly sells: boolean;
  /** On the team today (the till offers only these; reports name former members too). */
  readonly active: boolean;
}

/** RX-20: `GET …/orders/salespeople`: the active team, first names only. */
export async function fetchSalespeople(
  client: PolicyClient,
  businessId: string,
): Promise<PosSalesperson[]> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/salespeople', biz(businessId)),
  );
  return (raw.salespeople ?? []).map((s) => ({
    userId: s.userId,
    firstName: s.firstName,
    name: s.name || s.firstName,
    sells: s.sells !== false,
    active: s.active !== false,
  }));
}

/** The order with its payments (`GET …/orders/:id` includes them). */
export async function fetchPosOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<PosOrder> {
  return parsePosOrder(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/{orderId}', {
        params: { path: { businessId, orderId } },
      }),
    ),
  );
}

/**
 * Is this a definitive answer to a keyed write, or might it have reached the
 * server? Network errors, timeouts and 5xx are unknown: the same key is
 * resent (POS-FR-32, -36). Any other 4xx is definitive.
 */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status === 408 || error.status >= 500;
}

/** The per-order receipt (BE-POS-07): every line, GST line and payment, as stored. */
export async function fetchOrderReceipt(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<PosReceipt> {
  return parseReceipt(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/orders/{orderId}/receipt', {
        params: { path: { businessId, orderId } },
      }),
    ),
  );
}

/**
 * Print the kitchen ticket (BE-POS-04): the first call is the KOT, later
 * calls come back as reprints (`isReprint`) and are audited as such. The
 * ticket printed is the server's, never the client cart.
 */
export async function printKot(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<PosKot> {
  return parseKot(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/print-kot', {
        params: { path: { businessId, orderId } },
      }),
    ),
  );
}

/**
 * CQ-26: put a customer of this business on an unpaid bill (an online order
 * paid at the till), so it earns points when settled. The same customer
 * again is a no-op. Online only (the till hides it offline). Errors:
 * ORDER_CUSTOMER_LOCKED, ORDER_CUSTOMER_ALREADY_SET, CUSTOMER_NOT_FOUND.
 * The answer carries no payments: refetch with `fetchPosOrder` to pay.
 */
export async function attachOrderCustomer(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  customerId: string,
): Promise<void> {
  await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/orders/{orderId}/customer', {
      params: { path: { businessId, orderId } },
      body: { customerId },
    }),
  );
}

/**
 * Pay part of an unpaid order with the customer's points, or take them off
 * (`points: 0`) (customers-brief §5.3). The server prices and caps it and
 * spends or gives back the points in the order's transaction. A stale
 * `expectedUpdatedAt` is 409 `ORDER_CHANGED`.
 */
export async function setOrderLoyaltyRedemption(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  points: number,
  expectedUpdatedAt?: string,
): Promise<PosOrder> {
  const raw = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/loyalty-redemption', {
      params: { path: { businessId, orderId } },
      body: {
        points: Math.max(0, Math.trunc(points)),
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      },
    }),
  );
  return parsePosOrder(raw.order);
}

/**
 * Apply a coupon to an unpaid order, or remove it (`code: null`)
 * (customers-brief §9). Refused with the specific `COUPON_*` reason for
 * staff, or `COUPON_DISCOUNT_LOCKED` while a manual discount is on it.
 */
export async function setOrderCoupon(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  code: string | null,
  expectedUpdatedAt?: string,
): Promise<PosOrder> {
  const raw = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/orders/{orderId}/coupon', {
      params: { path: { businessId, orderId } },
      body: {
        code: code === null ? null : normaliseCouponCode(code),
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      },
    }),
  );
  return parsePosOrder(raw.order);
}

/** Orders still open in the business, unpaid ones only (brief §11). */
export async function fetchOpenOrders(
  client: PolicyClient,
  businessId: string,
): Promise<PosOpenOrder[]> {
  return parseOpenOrders(await fetchOpenOrdersRaw(client, businessId));
}

/** `GET …/orders/active` as sent (class A: persisted through `toPersistedOrder`). */
export async function fetchOpenOrdersRaw(
  client: PolicyClient,
  businessId: string,
): Promise<unknown> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/active', {
      // The contract marks `stationId` required; it's an optional KDS filter.
      params: { path: { businessId }, query: {} as { stationId: string } },
    }),
  );
}

/** `select` for {@link fetchOpenOrdersRaw}. */
export const openOrdersSelect = (raw: unknown): PosOpenOrder[] => parseOpenOrders(raw);

/**
 * Add a round to an open order (`POST …/orders/:id/items`). The server
 * reprices the lines from the menu, exactly as on create; the order must
 * still be `active` (not yet preparing).
 *
 * `idempotencyKey` is minted once per round and resent unchanged on every
 * retry while the outcome is unknown: a retry after a lost response replays
 * the order instead of adding the round twice, and the same key with other
 * lines is a 409 `IDEMPOTENCY_KEY_REUSED` (the first try went through).
 */
export async function addItemsToOrder(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  items: Schema<'OrderItemDto'>[],
  idempotencyKey: string,
): Promise<PosOrder> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/items', {
      params: { path: { businessId, orderId } },
      body: { items, idempotencyKey },
    }),
  );
  return parsePosOrder(raw);
}

export type ReceiptChannel = 'email' | 'whatsapp';

/**
 * Send the receipt (POS-FR-51). The contract types the body as empty (the
 * DTO is shadowed in the OpenAPI export); the API validates
 * `{ channel, recipient }`.
 */
export async function sendReceipt(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  channel: ReceiptChannel,
  recipient: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/send-receipt', {
      params: { path: { businessId, orderId } },
      body: { channel, recipient } as unknown as Schema<'SendReceiptDto'>,
    }),
  );
}

/** One receipt sent from an order (POS-FR-51, ORD-FR-68). */
export interface ReceiptDeliveryView {
  readonly id: string;
  readonly channel: string;
  readonly status: string;
  /** Last few characters only: the list is for "did it go", not a contact book. */
  readonly recipientHint: string;
  readonly at: string;
}

const tailOf = (v: unknown) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  const at = s.indexOf('@');
  if (at > 0) return `${s[0]}•••${s.slice(at)}`;
  return `•••${s.slice(-4)}`;
};

/** `GET …/orders/:id/receipt-deliveries`, newest first; uncached. */
export async function fetchReceiptDeliveries(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<ReceiptDeliveryView[]> {
  const raw = (await unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/{orderId}/receipt-deliveries', {
      params: { path: { businessId, orderId } },
    }),
  )) as { deliveries?: unknown } | undefined;
  const list = Array.isArray(raw?.deliveries) ? raw.deliveries : [];
  return list.flatMap((d) => {
    if (typeof d !== 'object' || d === null) return [];
    const r = d as Record<string, unknown>;
    if (typeof r.id !== 'string') return [];
    return [
      {
        id: r.id,
        channel: typeof r.channel === 'string' ? r.channel : '',
        status: typeof r.status === 'string' ? r.status : '',
        recipientHint: tailOf(r.recipient),
        at: typeof r.createdAt === 'string' ? r.createdAt : '',
      },
    ];
  });
}

// ── Tables ──────────────────────────────────────────────────────────────

/** Every table, uncached on each open (POS-FR-28). */
export async function fetchPosTables(
  client: PolicyClient,
  businessId: string,
  currency = 'INR',
): Promise<PosTable[]> {
  return parsePosTables(await fetchPosTablesRaw(client, businessId), currency);
}

/** `GET …/tables` as sent (class A: persisted through `toPersistedTable`). */
export async function fetchPosTablesRaw(
  client: PolicyClient,
  businessId: string,
): Promise<unknown> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/tables', biz(businessId)));
}

const tableSelects = new Map<string, (raw: unknown) => PosTable[]>();
/** `select` for {@link fetchPosTablesRaw}, one function per currency. */
export function posTablesSelect(currency: string): (raw: unknown) => PosTable[] {
  let fn = tableSelects.get(currency);
  if (!fn) {
    fn = (raw) => parsePosTables(raw, currency);
    tableSelects.set(currency, fn);
  }
  return fn;
}

export async function startTableSession(
  client: PolicyClient,
  businessId: string,
  tableId: string,
  order: Pick<PosOrder, 'id' | 'orderNumber'>,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tables/{id}/session/start', {
      params: { path: { businessId, id: tableId } },
      body: { orderId: order.id, orderNumber: order.orderNumber },
    }),
  );
}

// ── Customers (STAFF+; PII stays in memory) ─────────────────────────────

/**
 * Exact phone lookup; `null` when nobody has that number. The server
 * normalises any common form to E.164 (BE-CUS-12), and the phone travels in
 * the body so it never lands in a URL or an access log (D9).
 *
 * CQ-22: an unknown number answers `200 { customer: null }`. A 404 is still
 * read as "nobody" for an API that predates it (a till ahead of its server).
 */
export async function findCustomerByPhone(
  client: PolicyClient,
  businessId: string,
  phone: string,
): Promise<PosCustomer | null> {
  let raw: unknown;
  try {
    raw = await unwrap(
      client.api.POST('/api/v1/business/{businessId}/customers/lookup', {
        ...biz(businessId),
        body: { phone },
      }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
  return isNobody(raw) ? null : parsePosCustomer(raw);
}

/** `{ customer: null }`: nobody here has that number. */
function isNobody(raw: unknown): boolean {
  return (raw as { customer?: unknown } | null)?.customer === null;
}

export async function fetchPosCustomer(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<PosCustomer> {
  return parsePosCustomer(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/customers/{customerId}', {
        params: { path: { businessId, customerId } },
      }),
    ),
  );
}

export async function createPosCustomer(
  client: PolicyClient,
  businessId: string,
  body: { name: string; phone: string },
): Promise<PosCustomer> {
  return parsePosCustomer(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/customers', { ...biz(businessId), body }),
    ),
  );
}

// ── Payments ────────────────────────────────────────────────────────────

export interface ManualPaymentInput {
  readonly orderId: string;
  readonly method: ManualTender;
  readonly amountMinor: bigint;
  readonly cashReceivedMinor?: bigint | null;
  readonly reference?: string | null;
  readonly tipMinor?: bigint | null;
  readonly idempotencyKey: string;
  /**
   * QA P0-3: MANAGER+ only. No drawer is open: record the cash as late cash
   * in the most recent drawer session instead of being refused.
   */
  readonly lateCash?: boolean;
  /** QA P2-1: this payment is one share of a split bill (the amount must be the server's share). */
  readonly split?: BillSplitRequest | null;
}

/** A split bill share to pay (QA P2-1): equal parts or the lines one guest pays for. */
export type BillSplitRequest =
  | { readonly mode: 'equal'; readonly parts: number }
  | {
      readonly mode: 'items';
      readonly lines: readonly { readonly lineId: string; readonly quantity: number }[];
    };

export interface RecordedPayment {
  readonly payment: PosPayment | null;
  readonly remainingMinor: bigint;
  readonly changeMinor: bigint | null;
  readonly orderPaymentStatus: string;
}

/** `CreatePaymentDto` for a manual tender. The method type has no gateway in it (POS-FR-41). */
export function paymentBody(
  input: ManualPaymentInput,
  currency: string,
): Schema<'CreatePaymentDto'> {
  const amt = (m: bigint) => toApiAmount(m, currency);
  return {
    orderId: input.orderId,
    method: input.method,
    amount: amt(input.amountMinor),
    idempotencyKey: input.idempotencyKey,
    ...(input.method === 'cash' && input.cashReceivedMinor != null
      ? { cashReceived: amt(input.cashReceivedMinor) }
      : {}),
    ...(input.reference?.trim() ? { transactionReference: input.reference.trim() } : {}),
    ...(input.tipMinor && input.tipMinor > 0n ? { tipAmount: amt(input.tipMinor) } : {}),
    ...(input.lateCash ? { lateCash: true } : {}),
    ...(input.split ? { split: billSplitBody(input.split) } : {}),
  };
}

function billSplitBody(split: BillSplitRequest): Schema<'BillSplitDto'> {
  return split.mode === 'equal'
    ? { mode: 'equal', parts: split.parts }
    : {
        mode: 'items',
        lines: split.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity })),
      };
}

/** Where a bill's split stands, and the next share (QA P2-1), in minor units. */
export interface BillSplitPreview {
  readonly mode: 'equal' | 'items' | null;
  readonly parts: number | null;
  /** Splits already paid. */
  readonly paid: number;
  /** A plain payment is on the bill: no split now. */
  readonly blocked: boolean;
  readonly lines: readonly {
    readonly lineId: string;
    readonly name: string;
    readonly quantity: number;
    readonly paidQuantity: number;
    readonly unitMinor: bigint;
  }[];
  readonly share: {
    readonly part: number;
    readonly parts: number | null;
    readonly subtotalMinor: bigint;
    readonly discountMinor: bigint;
    readonly serviceChargeMinor: bigint;
    readonly taxLines: readonly { readonly label: string; readonly amountMinor: bigint }[];
    readonly totalMinor: bigint;
    readonly final: boolean;
  } | null;
  /** Why the asked split can't be taken (an error code), else null. */
  readonly refusal: string | null;
}

export async function previewBillSplit(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  split: BillSplitRequest | null,
  currency: string,
): Promise<BillSplitPreview> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/split/preview', {
      ...biz(businessId),
      body: { orderId, ...(split ? { split: billSplitBody(split) } : {}) },
    }),
  );
  const m = (v: unknown) => minorFromApi(v, currency);
  const s = raw.share;
  return {
    mode: raw.state.mode,
    parts: raw.state.parts,
    paid: raw.state.paid,
    blocked: raw.state.blocked,
    lines: raw.state.lines.map((l) => ({
      lineId: l.lineId,
      name: l.name,
      quantity: l.quantity,
      paidQuantity: l.paidQuantity,
      unitMinor: m(l.unitAmount),
    })),
    share: s
      ? {
          part: s.part,
          parts: s.parts ?? null,
          subtotalMinor: m(s.subtotal),
          discountMinor: m(s.discount),
          serviceChargeMinor: m(s.serviceCharge),
          taxLines: s.taxLines.map((t) => ({ label: t.name, amountMinor: m(t.amount) })),
          totalMinor: m(s.total),
          final: s.final,
        }
      : null,
    refusal: raw.refusal,
  };
}

export async function recordPayment(
  client: PolicyClient,
  businessId: string,
  input: ManualPaymentInput,
  currency: string,
): Promise<RecordedPayment> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments', {
      ...biz(businessId),
      body: paymentBody(input, currency),
    }),
  );
  return {
    payment: parsePosPayment(raw.payment, currency),
    remainingMinor: minorFromApi(raw.remainingBalance, currency),
    changeMinor: raw.change === undefined ? null : minorFromApi(raw.change, currency),
    orderPaymentStatus: raw.orderPaymentStatus,
  };
}

export interface SplitRowInput {
  readonly method: ManualTender;
  readonly amountMinor: bigint;
  readonly cashReceivedMinor?: bigint | null;
  readonly reference?: string | null;
}

export function splitBody(
  orderId: string,
  rows: readonly SplitRowInput[],
  idempotencyKey: string,
  currency: string,
  opts: { readonly lateCash?: boolean } = {},
): Schema<'CreateSplitPaymentDto'> {
  const amt = (m: bigint) => toApiAmount(m, currency);
  return {
    orderId,
    idempotencyKey,
    ...(opts.lateCash ? { lateCash: true } : {}),
    payments: rows.map((r) => ({
      method: r.method,
      amount: amt(r.amountMinor),
      ...(r.method === 'cash' && r.cashReceivedMinor != null
        ? { cashReceived: amt(r.cashReceivedMinor) }
        : {}),
      ...(r.reference?.trim() ? { transactionReference: r.reference.trim() } : {}),
    })),
  };
}

/** One key for the whole split (POS-FR-36). The order is refetched afterwards for its balance. */
export async function recordSplitPayment(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  rows: readonly SplitRowInput[],
  idempotencyKey: string,
  currency: string,
  opts: { readonly lateCash?: boolean } = {},
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments/split', {
      ...biz(businessId),
      body: splitBody(orderId, rows, idempotencyKey, currency, opts),
    }),
  );
}

/**
 * QA P0-3: the till's cash was refused because no drawer is open (409
 * `CASH_DRAWER_CLOSED`). `canRecordLate` is the server's word that this
 * caller (MANAGER+) may resend it with `lateCash`. Null for any other error.
 */
export function drawerClosedRefusal(error: unknown): { canRecordLate: boolean } | null {
  const e = error as { code?: unknown; details?: unknown } | null;
  if (!e || e.code !== 'CASH_DRAWER_CLOSED') return null;
  const details = (e.details ?? {}) as { canRecordLate?: unknown };
  return { canRecordLate: details.canRecordLate === true };
}

/** A UPI QR for this amount (`POST …/qr/payment`); the string is rendered as the QR. */
export async function generateUpiQr(
  client: PolicyClient,
  businessId: string,
  amountMinor: bigint,
  currency: string,
  note: string,
): Promise<{ upiString: string }> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/qr/payment', {
      ...biz(businessId),
      body: { amount: toApiAmount(amountMinor, currency), transactionNote: note },
    }),
  )) as { upiString?: unknown };
  if (typeof raw.upiString !== 'string' || !raw.upiString)
    throw new Error('No UPI QR was returned');
  return { upiString: raw.upiString };
}

// ── Manager approval (BE-POS-03) ────────────────────────────────────────

export async function fetchApprovers(
  client: PolicyClient,
  businessId: string,
): Promise<PosApprover[]> {
  return parseApprovers(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/manager-pin/approvers', biz(businessId)),
    ),
  );
}

export interface Approval {
  readonly token: string;
  readonly expiresAt: string;
  readonly approverName: string;
}

/**
 * Exchange a manager's PIN for a single-use approval token (POS-FR-69, -70).
 * The PIN goes in this one request body and nowhere else; the token is held
 * in memory for the retry only.
 */
export async function requestApproval(
  client: PolicyClient,
  businessId: string,
  body: {
    approverMemberId: string;
    pin: string;
    /** QA P1-7: what is approved; `discount` when omitted. */
    action?: 'discount' | 'void_after_kot' | 'cancel_order';
    /** Required for `discount`. */
    discount?: { type: 'fixed' | 'percentage'; value: number };
    /** Required for an order action: the token is for that order only. */
    orderId?: string;
    /** Required for `void_after_kot`: the token voids that line only. */
    itemId?: string;
    /** CQ-8: a `void_after_kot` of this many units of the line (omit for all of it). */
    quantity?: number;
  },
): Promise<Approval> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/manager-approvals', {
      ...biz(businessId),
      body,
    }),
  );
  return {
    token: raw.approvalToken,
    expiresAt: raw.expiresAt,
    approverName: raw.approver.name || 'Manager',
  };
}

import { ApiError, toApiError, unwrap, type Schema } from '@ocopus/contract';
import { DEFAULT_TIMEOUT_MS, apiUrl, type PolicyClient } from '../http/clients';
import {
  parseAccountOrders,
  parseCustomerPlaces,
  parseAddresses,
  parseCustomerProfile,
  parseCustomerSessions,
  parseGuestPrivacy,
  parseLoyalty,
  parseLoyaltyView,
  parsePlaced,
  parseStoreQuote,
  parseStoreConfig,
  parseStoreHome,
  parseStoreItem,
  parseStoreMenu,
  parseTableInfo,
  parseTrackedOrder,
  parseTrackedReceipt,
  type AccountOrder,
  type CustomerAddress,
  type CustomerPlace,
  type CustomerProfile,
  type CustomerSession,
  type GuestPrivacy,
  type LoyaltyBalance,
  type LoyaltyView,
  type PlacedOrder,
  type StoreConfig,
  type StoreHome,
  type StoreItem,
  type StoreMenu,
  type StoreQuote,
  type TableInfo,
  type TrackedOrder,
  type TrackedReceipt,
} from './model';
import { parseGuestOutlets, type GuestOutlets } from './outlets';

/**
 * Storefront, QR and customer-account calls (PRD 06 §6). Every one goes
 * through the **customer** client (ONL-FR-16): its 401 reopens customer
 * sign-in in place, never the staff `/login`. Paths and request bodies come
 * from the contract; responses go through `./model`.
 */

const slugPath = (slug: string) => ({ path: { slug } });
const tokenPath = (trackingToken: string) => ({ path: { trackingToken } });

// ── Online storefront ──

export async function fetchStoreConfig(c: PolicyClient, slug: string): Promise<StoreConfig> {
  return parseStoreConfig(
    await unwrap(c.api.GET('/api/v1/order-online/{slug}/config', { params: slugPath(slug) })),
  );
}

export async function fetchStoreMenu(c: PolicyClient, slug: string): Promise<StoreMenu> {
  return parseStoreMenu(
    await unwrap(c.api.GET('/api/v1/order-online/{slug}/menu', { params: slugPath(slug) })),
  );
}

// ── Business pages (CX2): work with online ordering on or off ──

/** The business home (`/<slug>`, `/<slug>/home`). */
export async function fetchStoreHome(c: PolicyClient, slug: string): Promise<StoreHome> {
  return parseStoreHome(
    await unwrap(c.api.GET('/api/v1/public/business/{slug}/home', { params: slugPath(slug) })),
  );
}

/** MAP-4: the brand's other outlets ("Outlets near you"); empty unless this is a brand outlet. */
export async function fetchGuestOutlets(c: PolicyClient, slug: string): Promise<GuestOutlets> {
  return parseGuestOutlets(
    await unwrap(c.api.GET('/api/v1/public/business/{slug}/outlets', { params: slugPath(slug) })),
  );
}

/** The menu to browse (`/<slug>/menu`), ordering on or off. */
export async function fetchBrowseMenu(c: PolicyClient, slug: string): Promise<StoreMenu> {
  return parseStoreMenu(
    await unwrap(c.api.GET('/api/v1/public/business/{slug}/menu', { params: slugPath(slug) })),
  );
}

/** One dish (`/<slug>/i/<id>`). 404 `MENU_ITEM_NOT_FOUND` when it isn't on the menu. */
export async function fetchStoreItem(c: PolicyClient, slug: string, itemId: string): Promise<StoreItem> {
  const parsed = parseStoreItem(
    await unwrap(
      c.api.GET('/api/v1/public/business/{slug}/item/{itemId}', {
        params: { path: { slug, itemId } },
      }),
    ),
  );
  if (!parsed) throw new ApiError({ status: 404, code: 'MENU_ITEM_NOT_FOUND', message: 'This dish is not on the menu.' });
  return parsed;
}

export async function quoteOnline(
  c: PolicyClient,
  slug: string,
  body: Schema<'OnlineQuoteDto'>,
  signal?: AbortSignal,
): Promise<StoreQuote> {
  return parseStoreQuote(
    await unwrap(
      c.api.POST('/api/v1/order-online/{slug}/quote', { params: slugPath(slug), body, signal }),
    ),
  );
}

export async function checkoutOnline(
  c: PolicyClient,
  slug: string,
  body: Schema<'OnlineOrderCheckoutDto'>,
): Promise<PlacedOrder> {
  return parsePlaced(
    await unwrap(c.api.POST('/api/v1/order-online/{slug}/checkout', { params: slugPath(slug), body })),
  );
}

export async function createStripeIntent(
  c: PolicyClient,
  slug: string,
  orderId: string,
): Promise<{ clientSecret: string; amount: number; currency: string }> {
  const r = (await unwrap(
    c.api.POST('/api/v1/order-online/{slug}/create-payment-intent', {
      params: slugPath(slug),
      body: { orderId } as Schema<'OnlineStripeIntentDto'>,
    }),
  )) as unknown as { clientSecret?: string; amount?: number; currency?: string };
  return { clientSecret: r.clientSecret ?? '', amount: Number(r.amount ?? 0), currency: r.currency ?? 'INR' };
}

export async function createRazorpayOrder(
  c: PolicyClient,
  slug: string,
  order: { orderId: string; amount: number; currency: string },
): Promise<{ razorpayOrderId: string; amount: number; currency: string }> {
  const r = (await unwrap(
    c.api.POST('/api/v1/order-online/{slug}/create-razorpay-order', {
      params: slugPath(slug),
      body: order as never,
    }),
  )) as unknown as { orderId?: string; amount?: number; currency?: string };
  return { razorpayOrderId: r.orderId ?? '', amount: Number(r.amount ?? 0), currency: r.currency ?? 'INR' };
}

/**
 * CH-1b: the amount a guest's online payment is started for, which the API
 * checks against the order's balance due. A freshly placed order owes its
 * total; an idempotent replay (a retry of a checkout already placed) may
 * have been partly paid since (staff took some cash), so its balance is
 * read back from the tracker instead of trusting the placed total.
 */
export async function payableAfterPlace(
  c: PolicyClient,
  placed: Pick<PlacedOrder, 'trackingToken' | 'total' | 'replay'>,
): Promise<number> {
  if (!placed.replay) return placed.total;
  return (await fetchTrackedOrder(c, placed.trackingToken)).balanceDue;
}

export async function verifyRazorpay(
  c: PolicyClient,
  slug: string,
  body: {
    orderId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  },
): Promise<{ paymentStatus: string; refundRequired: boolean; balanceDue: number }> {
  const r = (await unwrap(
    c.api.POST('/api/v1/order-online/{slug}/verify-razorpay-payment', {
      params: slugPath(slug),
      body: body as never,
    }),
  )) as unknown as Record<string, unknown>;
  return {
    paymentStatus: String(r.paymentStatus ?? ''),
    refundRequired: r.refundRequired === true,
    balanceDue: Number(r.balanceDue ?? 0),
  };
}

// ── QR table ──

export async function fetchTableInfo(
  c: PolicyClient,
  slug: string,
  table?: { tableNumber: string; token?: string },
): Promise<TableInfo> {
  return parseTableInfo(
    await unwrap(
      c.api.GET('/api/v1/public/order/{slug}', {
        params: {
          ...slugPath(slug),
          query: table ? { table: table.tableNumber, ...(table.token && { t: table.token }) } : {},
        } as never,
      }),
    ),
  );
}

export async function fetchTableMenu(c: PolicyClient, slug: string): Promise<StoreMenu> {
  return parseStoreMenu(
    await unwrap(c.api.GET('/api/v1/public/order/{slug}/menu', { params: slugPath(slug) })),
  );
}

export async function quoteTable(
  c: PolicyClient,
  slug: string,
  body: Schema<'CustomerQuoteDto'>,
  signal?: AbortSignal,
): Promise<StoreQuote> {
  return parseStoreQuote(
    await unwrap(c.api.POST('/api/v1/public/order/{slug}/quote', { params: slugPath(slug), body, signal })),
  );
}

export async function placeTableOrder(
  c: PolicyClient,
  slug: string,
  body: Schema<'CustomerPlaceOrderDto'>,
): Promise<PlacedOrder> {
  return parsePlaced(
    await unwrap(c.api.POST('/api/v1/public/order/{slug}/place', { params: slugPath(slug), body })),
  );
}

/** A UPI QR for the placed order's balance (CUS-29: the amount comes from the token). */
export async function fetchUpiQr(
  c: PolicyClient,
  slug: string,
  trackingToken: string,
): Promise<{ dataUrl: string; upiUrl: string | null; amount: number }> {
  const r = (await unwrap(
    c.api.POST('/api/v1/public/order/{slug}/payment-qr', {
      params: slugPath(slug),
      body: { trackingToken } as Schema<'GenerateCustomerPaymentQrDto'>,
    }),
  )) as unknown as Record<string, unknown>;
  const upi = (r.upiUrl ?? r.upiString ?? r.upiLink ?? null) as string | null;
  return { dataUrl: String(r.dataUrl ?? r.qrCode ?? ''), upiUrl: upi, amount: Number(r.amount ?? 0) };
}

// ── Tracker ──

export async function fetchTrackedOrder(c: PolicyClient, token: string): Promise<TrackedOrder> {
  return parseTrackedOrder(
    await unwrap(c.api.GET('/api/v1/public/order/track/{trackingToken}', { params: tokenPath(token) })),
  );
}

/** The printable receipt / tax invoice behind a tracking token (CX4). */
export async function fetchTrackedReceipt(c: PolicyClient, token: string): Promise<TrackedReceipt> {
  return parseTrackedReceipt(
    await unwrap(c.api.GET('/api/v1/public/order/track/{trackingToken}/receipt', { params: tokenPath(token) })),
  );
}

export async function cancelTrackedOrder(c: PolicyClient, token: string): Promise<TrackedOrder> {
  return parseTrackedOrder(
    await unwrap(
      c.api.POST('/api/v1/public/order/track/{trackingToken}/cancel', { params: tokenPath(token) }),
    ),
  );
}

export async function reportPayment(
  c: PolicyClient,
  token: string,
  body: { amount: number; method: 'upi' | 'bank_transfer'; transactionReference?: string },
): Promise<void> {
  await unwrap(
    c.api.POST('/api/v1/public/order/track/{trackingToken}/payment', {
      params: tokenPath(token),
      body: body as Schema<'CustomerPaymentDto'>,
    }),
  );
}

export async function sendFeedback(
  c: PolicyClient,
  token: string,
  body: Schema<'OrderFeedbackDto'>,
): Promise<void> {
  await unwrap(
    c.api.POST('/api/v1/public/order/track/{trackingToken}/feedback', { params: tokenPath(token), body }),
  );
}

/** Dodo hosted checkout for the order's balance; `null` when Dodo is off. */
export async function startDodoCheckout(
  c: PolicyClient,
  token: string,
  returnUrl: string,
): Promise<string | null> {
  const r = (await unwrap(
    c.api.POST('/api/v1/public/order/pay/{trackingToken}/checkout', {
      params: tokenPath(token),
      body: { returnUrl },
    }),
  )) as unknown as { checkoutUrl?: string | null };
  return r.checkoutUrl ?? null;
}

// ── Account ──

export async function fetchCustomerProfile(c: PolicyClient): Promise<CustomerProfile> {
  return parseCustomerProfile(await unwrap(c.api.GET('/api/v1/customer-auth/me')));
}

/**
 * Accept the storefront notice and declare age (compliance PR-5). `adult:
 * false` refuses the account: the API erases it and answers 403
 * UNDER_MINIMUM_AGE, after which the client signs out.
 */
export async function acceptCustomerNotice(
  c: PolicyClient,
  body: { noticeVersion: string; adult: boolean },
): Promise<void> {
  await unwrap(c.api.POST('/api/v1/customer-auth/me/notice', { body }));
}

/** Where a printed short link (`/t/<code>`, PR D1) goes. */
export interface ShortLinkTarget {
  readonly slug: string;
  readonly tableNumber: string;
  /** The table's current QR token; null for a code that predates tokens. */
  readonly token: string | null;
}

/**
 * Resolve a printed short link (public, throttled). A code that isn't in use
 * is a 404 `QR_CODE_NOT_FOUND`, the same for every miss.
 */
export async function resolveShortLink(c: PolicyClient, code: string): Promise<ShortLinkTarget> {
  const raw = await unwrap(c.api.GET('/api/v1/public/qr/{code}', { params: { path: { code } } }));
  return { slug: raw.slug, tableNumber: raw.tableNumber, token: raw.token ?? null };
}

/**
 * The guest menu path for a resolved short link (`/order/<slug>/<table>?t=`),
 * the same URL a long printed code carries.
 */
export function shortLinkMenuPath(target: ShortLinkTarget): string {
  const base = `/order/${encodeURIComponent(target.slug)}/${encodeURIComponent(target.tableNumber)}`;
  return target.token ? `${base}?t=${encodeURIComponent(target.token)}` : base;
}

/** The guest notice Luna hosts for a restaurant (public). */
export async function fetchGuestPrivacy(c: PolicyClient, slug: string): Promise<GuestPrivacy> {
  return parseGuestPrivacy(
    await unwrap(c.api.GET('/api/v1/public/business/{slug}/privacy', { params: slugPath(slug) })),
  );
}

export async function fetchAddresses(c: PolicyClient): Promise<CustomerAddress[]> {
  return parseAddresses(await unwrap(c.api.GET('/api/v1/customer-auth/me/addresses')));
}

export interface AddressInput {
  label?: string;
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state?: string;
  pincode: string;
  lat?: number;
  lng?: number;
  isDefault?: boolean;
}

const addressBody = (a: AddressInput): Schema<'CreateAddressDto'> => ({
  ...(a.label && { label: a.label }),
  line1: a.line1,
  ...(a.line2 && { line2: a.line2 }),
  ...(a.landmark && { landmark: a.landmark }),
  city: a.city,
  ...(a.state && { state: a.state }),
  pincode: a.pincode,
  ...(a.lat !== undefined && { latitude: Math.round(a.lat * 1e6) / 1e6 }),
  ...(a.lng !== undefined && { longitude: Math.round(a.lng * 1e6) / 1e6 }),
  ...(a.isDefault !== undefined && { isDefault: a.isDefault }),
});

export async function createAddress(c: PolicyClient, a: AddressInput): Promise<void> {
  await unwrap(c.api.POST('/api/v1/customer-auth/me/addresses', { body: addressBody(a) }));
}

export async function updateAddress(c: PolicyClient, id: string, a: Partial<AddressInput>): Promise<void> {
  // A field given as '' is cleared (the editor emptied it); one left out stays.
  const cleared = Object.fromEntries(
    (['label', 'line2', 'landmark'] as const).filter((k) => a[k] === '').map((k) => [k, '']),
  );
  await unwrap(
    c.api.PATCH('/api/v1/customer-auth/me/addresses/{id}', {
      params: { path: { id } },
      body: { ...addressBody({ line1: '', city: '', pincode: '', ...a }), ...cleared } as Schema<'UpdateAddressDto'>,
    }),
  );
}

export async function deleteAddress(c: PolicyClient, id: string): Promise<void> {
  await unwrap(c.api.DELETE('/api/v1/customer-auth/me/addresses/{id}', { params: { path: { id } } }));
}

export async function setDefaultAddress(c: PolicyClient, id: string): Promise<void> {
  await unwrap(c.api.POST('/api/v1/customer-auth/me/addresses/{id}/default', { params: { path: { id } } }));
}

/** The account's order history filters (CX4, `status=`). */
export const ACCOUNT_ORDER_FILTERS = ['active', 'completed', 'cancelled'] as const;
export type AccountOrderFilter = (typeof ACCOUNT_ORDER_FILTERS)[number];

/** A filter from a URL (`?status=`), or null for the whole list. */
export function accountOrderFilter(v: string | null | undefined): AccountOrderFilter | null {
  return (ACCOUNT_ORDER_FILTERS as readonly string[]).includes(v ?? '') ? (v as AccountOrderFilter) : null;
}

/**
 * The account's orders, newest first: every business, or one (`slug`); `live`
 * keeps the ones still moving that this account placed (CX3); `status`
 * filters the history (CX4).
 */
export async function fetchAccountOrders(
  c: PolicyClient,
  opts: { slug?: string; cursor?: string; limit?: number; live?: boolean; status?: AccountOrderFilter | null },
): Promise<{ orders: AccountOrder[]; nextCursor: string | null }> {
  const { slug, live, status, ...rest } = opts;
  return parseAccountOrders(
    await unwrap(
      c.api.GET('/api/v1/customer-auth/me/orders', {
        params: {
          query: {
            ...rest,
            ...(slug && { business: slug }),
            ...(live && { live: '1' }),
            ...(status && { status }),
          } as never,
        },
      }),
    ),
  );
}

/** The businesses this account ordered from, newest first (CX3, the hub). */
export async function fetchCustomerPlaces(c: PolicyClient): Promise<CustomerPlace[]> {
  return parseCustomerPlaces(await unwrap(c.api.GET('/api/v1/customer-auth/me/places')));
}

export interface ReorderLine {
  readonly menuItemId: string;
  readonly name: string;
  readonly quantity: number;
  readonly basePrice: number;
  /** Today's price for one, options included (server; display only). */
  readonly unitPrice: number;
  /** One unit on the past order, options included (server; display only). */
  readonly previousUnitPrice: number | null;
  /** The server says today's price differs (same options). */
  readonly priceChanged: boolean;
  readonly modifiers?: Record<string, unknown>;
  /** The past options no longer resolve: the line comes back without them. */
  readonly optionsChanged?: boolean;
}

export interface ReorderUnavailable {
  readonly name: string;
  /** `removed`: no longer on the menu; `unavailable`: not on sale now. */
  readonly reason: 'removed' | 'unavailable';
}

export interface ReorderResult {
  readonly slug: string;
  readonly items: readonly ReorderLine[];
  readonly unavailable: readonly ReorderUnavailable[];
}

export function parseReorderResult(raw: unknown): ReorderResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown) => {
    const x = typeof v === 'string' ? Number(v) : v;
    return typeof x === 'number' && Number.isFinite(x) ? x : null;
  };
  return {
    slug: String(r.slug ?? ''),
    items: (Array.isArray(r.items) ? r.items : [])
      .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
      .map((i) => ({
        menuItemId: String(i.menuItemId ?? ''),
        name: String(i.name ?? ''),
        quantity: Math.max(1, Math.floor(n(i.quantity) ?? 1)),
        basePrice: n(i.basePrice) ?? 0,
        unitPrice: n(i.unitPrice) ?? n(i.basePrice) ?? 0,
        previousUnitPrice: n(i.previousUnitPrice),
        priceChanged: i.priceChanged === true,
        ...(i.modifiers && typeof i.modifiers === 'object'
          ? { modifiers: i.modifiers as Record<string, unknown> }
          : {}),
        ...(i.optionsChanged === true && { optionsChanged: true }),
      }))
      .filter((i) => i.menuItemId),
    unavailable: (Array.isArray(r.unavailable) ? r.unavailable : []).map((u) => {
      const x = (u && typeof u === 'object' ? u : { name: u }) as Record<string, unknown>;
      return {
        name: String(x.name ?? ''),
        reason: x.reason === 'unavailable' ? ('unavailable' as const) : ('removed' as const),
      };
    }),
  };
}

export async function reorder(c: PolicyClient, orderId: string): Promise<ReorderResult> {
  return parseReorderResult(
    await unwrap(
      c.api.POST('/api/v1/customer-auth/me/orders/{orderId}/reorder', { params: { path: { orderId } } }),
    ),
  );
}

/**
 * The signed-in guest's points (CX13). `business` (a slug) keeps one
 * business, for the points line on its guest pages.
 */
export async function fetchLoyalty(
  c: PolicyClient,
  opts: { business?: string } = {},
): Promise<LoyaltyBalance[]> {
  return parseLoyalty(
    await unwrap(
      c.api.GET('/api/v1/customer-auth/me/loyalty', {
        params: { query: (opts.business ? { business: opts.business } : {}) as never },
      }),
    ),
  );
}

/**
 * The rewards view (CX13 + QA-6): the guest's points per business, and the
 * businesses where their orders collect nothing yet (no verified phone).
 */
export async function fetchLoyaltyView(c: PolicyClient): Promise<LoyaltyView> {
  return parseLoyaltyView(
    await unwrap(c.api.GET('/api/v1/customer-auth/me/loyalty', { params: { query: {} as never } })),
  );
}

export async function fetchCustomerSessions(c: PolicyClient): Promise<CustomerSession[]> {
  return parseCustomerSessions(await unwrap(c.api.GET('/api/v1/customer-auth/me/sessions')));
}

export async function revokeCustomerSession(c: PolicyClient, id: string): Promise<void> {
  await unwrap(c.api.POST('/api/v1/customer-auth/me/sessions/{id}/revoke', { params: { path: { id } } }));
}

export async function exportCustomerData(c: PolicyClient): Promise<unknown> {
  return unwrap(c.api.POST('/api/v1/customer-auth/me/export'));
}

export async function requestCustomerDeletion(c: PolicyClient): Promise<void> {
  await unwrap(c.api.DELETE('/api/v1/customer-auth/me'));
}

export async function cancelCustomerDeletion(c: PolicyClient): Promise<void> {
  await unwrap(c.api.POST('/api/v1/customer-auth/me/cancel-deletion'));
}

// ── Customer identity (Better Auth at /api/customer-auth, outside the contract) ──

export const CUSTOMER_AUTH_BASE_PATH = '/api/customer-auth';

export interface CustomerSessionUser {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly image: string | null;
  /**
   * The account has a verified phone (never the number itself). CX4: with
   * sign-in at checkout off, only such an account's orders join it.
   */
  readonly phoneVerified: boolean;
}

async function customerAuthFetch(
  baseUrl: string,
  path: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const res = await fetchImpl(apiUrl(baseUrl, `${CUSTOMER_AUTH_BASE_PATH}${path}`), {
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    ...init,
  });
  return res;
}

/** The signed-in customer, or null. Never the staff session (ONL-FR-16). */
export async function getCustomerSession(
  baseUrl: string,
  fetchImpl?: typeof fetch,
): Promise<CustomerSessionUser | null> {
  const res = await customerAuthFetch(baseUrl, '/get-session', { method: 'GET' }, fetchImpl);
  if (!res.ok) {
    if (res.status === 401) return null;
    throw toApiError(res, await res.json().catch(() => undefined));
  }
  const body = (await res.json().catch(() => null)) as { user?: Record<string, unknown> } | null;
  const u = body?.user;
  if (!u) return null;
  return {
    id: String(u.id ?? ''),
    name: String(u.name ?? ''),
    email: typeof u.email === 'string' ? u.email : null,
    image: typeof u.image === 'string' ? u.image : null,
    phoneVerified: typeof u.phoneNumber === 'string' && !!u.phoneNumber && u.phoneNumberVerified !== false,
  };
}

/**
 * Start Google sign-in and return the URL to go to. `callbackURL` must already
 * be a same-origin path (pass it through `safeReturnTo`, ONL-FR-23).
 */
export async function startGoogleSignIn(
  baseUrl: string,
  callbackURL: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const res = await customerAuthFetch(
    baseUrl,
    '/sign-in/social',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'google', callbackURL }),
    },
    fetchImpl,
  );
  const body = (await res.json().catch(() => undefined)) as { url?: string } | undefined;
  if (!res.ok || !body?.url) {
    throw res.ok ? new ApiError({ status: 503, message: 'Sign-in is unavailable' }) : toApiError(res, body);
  }
  return body.url;
}

/**
 * CX7: send a 6-digit code to verify a phone on the signed-in account
 * ("pay on delivery needs a verified phone"). `phoneNumber` in E.164.
 * Refused with `CUSTOMER_PHONE_OTP_DISABLED` where SMS isn't set up.
 */
export async function sendCustomerPhoneCode(
  baseUrl: string,
  phoneNumber: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const res = await customerAuthFetch(
    baseUrl,
    '/phone-number/send-otp',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phoneNumber }) },
    fetchImpl,
  );
  if (!res.ok) throw toApiError(res, await res.json().catch(() => undefined));
}

/**
 * CX7: confirm the code; the phone becomes the signed-in account's verified
 * number (`updatePhoneNumber`), the session stays. A number already on
 * another account is refused (`PHONE_NUMBER_EXIST`).
 */
export async function verifyCustomerPhone(
  baseUrl: string,
  phoneNumber: string,
  code: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const res = await customerAuthFetch(
    baseUrl,
    '/phone-number/verify',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumber, code, updatePhoneNumber: true }),
    },
    fetchImpl,
  );
  if (!res.ok) throw toApiError(res, await res.json().catch(() => undefined));
}

export async function customerSignOut(baseUrl: string, fetchImpl?: typeof fetch): Promise<void> {
  await customerAuthFetch(
    baseUrl,
    '/sign-out',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    fetchImpl,
  );
}

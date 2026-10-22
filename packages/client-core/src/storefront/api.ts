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
  parsePlaced,
  parseStoreQuote,
  parseStoreConfig,
  parseStoreHome,
  parseStoreItem,
  parseStoreMenu,
  parseTableInfo,
  parseTrackedOrder,
  type AccountOrder,
  type CustomerAddress,
  type CustomerPlace,
  type CustomerProfile,
  type CustomerSession,
  type GuestPrivacy,
  type LoyaltyBalance,
  type PlacedOrder,
  type StoreConfig,
  type StoreHome,
  type StoreItem,
  type StoreMenu,
  type StoreQuote,
  type TableInfo,
  type TrackedOrder,
} from './model';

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

/**
 * The account's orders, newest first: every business, or one (`slug`); `live`
 * keeps the ones still moving that this account placed (CX3).
 */
export async function fetchAccountOrders(
  c: PolicyClient,
  opts: { slug?: string; cursor?: string; limit?: number; live?: boolean },
): Promise<{ orders: AccountOrder[]; nextCursor: string | null }> {
  const { slug, live, ...rest } = opts;
  return parseAccountOrders(
    await unwrap(
      c.api.GET('/api/v1/customer-auth/me/orders', {
        params: {
          query: { ...rest, ...(slug && { business: slug }), ...(live && { live: '1' }) } as never,
        },
      }),
    ),
  );
}

/** The businesses this account ordered from, newest first (CX3, the hub). */
export async function fetchCustomerPlaces(c: PolicyClient): Promise<CustomerPlace[]> {
  return parseCustomerPlaces(await unwrap(c.api.GET('/api/v1/customer-auth/me/places')));
}

export interface ReorderResult {
  slug: string;
  items: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    basePrice: number;
    modifiers?: Record<string, unknown>;
    optionsChanged?: boolean;
  }>;
  unavailable: string[];
}

export async function reorder(c: PolicyClient, orderId: string): Promise<ReorderResult> {
  const r = (await unwrap(
    c.api.POST('/api/v1/customer-auth/me/orders/{orderId}/reorder', { params: { path: { orderId } } }),
  )) as unknown as Record<string, unknown>;
  return {
    slug: String(r.slug ?? ''),
    items: (Array.isArray(r.items) ? r.items : []) as ReorderResult['items'],
    unavailable: (Array.isArray(r.unavailable) ? r.unavailable : []).map((u) =>
      String((u as { name?: string }).name ?? ''),
    ),
  };
}

export async function fetchLoyalty(c: PolicyClient): Promise<LoyaltyBalance[]> {
  return parseLoyalty(await unwrap(c.api.GET('/api/v1/customer-auth/me/loyalty')));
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

export async function customerSignOut(baseUrl: string, fetchImpl?: typeof fetch): Promise<void> {
  await customerAuthFetch(
    baseUrl,
    '/sign-out',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    fetchImpl,
  );
}

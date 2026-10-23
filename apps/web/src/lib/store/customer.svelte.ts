import {
  ApiError,
  acceptCustomerNotice,
  browserStorage,
  clearCustomerAttempts,
  createCustomerClient,
  customerSignOut,
  fetchCustomerProfile,
  forgetBookingDrafts,
  forgetDeliverySpots,
  forgetCarts,
  forgetFollowedOrders,
  formatMoney,
  getCustomerSession,
  safeReturnTo,
  startGoogleSignIn,
  storeDeviceId,
  type CustomerSessionUser,
  type PolicyClient,
} from '@ocopus/client-core';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { goToMaintenance } from '$lib/display/public-client';
import { guestApiBase } from '$lib/guest-host';

/**
 * The end customer on the storefront (PRD 06 §5.4). Customer Better Auth
 * only: nothing here touches the staff session (ONL-FR-16). A customer 401
 * opens sign-in in place, keeping the cart and the checkout attempt, never the
 * staff `/login`.
 */

class CustomerState {
  user = $state<CustomerSessionUser | null>(null);
  /** The session check has finished (the sign-in gate waits for it, ONL-FR-20). */
  resolved = $state(false);
  /** The in-place sign-in sheet is open. */
  signInOpen = $state(false);
  /** Why it opened ("Your session ended"), shown in the sheet. */
  signInReason = $state('');
  /**
   * Compliance PR-5: the signed-in account hasn't accepted the notice and
   * declared 18+ yet. Signed-in checkout and loyalty refuse until it has.
   */
  noticeRequired = $state(false);
  /** The notice + age sheet is open. */
  noticeOpen = $state(false);
}

export const customer = new CustomerState();

let client: PolicyClient | undefined;

/**
 * The browser's customer API client: 401 → sign-in in place (ONL-FR-16);
 * 503 MAINTENANCE → `/maintenance` with this page as the way back (§6.2,
 * G11), so the cart and any checkout attempt in storage survive the trip.
 */
export function storeClient(): PolicyClient {
  client ??= createCustomerClient({
    baseUrl: guestApiBase(),
    // A random per-browser id for QR limits and spam blocks (BE-OO-27).
    headers: { 'x-device-id': storeDeviceId(browserStorage()) },
    onUnauthorized: () => {
      if (customer.user) customer.signInReason = m.store_signin_session_ended();
      customer.user = null;
      customer.signInOpen = true;
    },
    onMaintenance: goToMaintenance,
  });
  return client;
}

/**
 * Set by the sign-in sheet just before the Google round trip: the person
 * ticked "I am 18 or older" against this notice version. Session storage, so
 * it lives only for this tab's sign-in.
 */
const PENDING_NOTICE_KEY = 'ocopus:customer-notice-pending';
const PENDING_NOTICE_TTL_MS = 10 * 60 * 1000;

export function holdNoticeAcceptance(): void {
  try {
    sessionStorage.setItem(
      PENDING_NOTICE_KEY,
      JSON.stringify({ v: END_CUSTOMER_NOTICE_VERSION, at: Date.now() }),
    );
  } catch {
    // Storage blocked: the notice sheet asks again after sign-in.
  }
}

function takePendingNotice(): string | null {
  try {
    const raw = sessionStorage.getItem(PENDING_NOTICE_KEY);
    sessionStorage.removeItem(PENDING_NOTICE_KEY);
    if (!raw) return null;
    const { v, at } = JSON.parse(raw) as { v?: unknown; at?: unknown };
    // Only for the sign-in that just happened: a stale tick (another person
    // later on a shared phone) doesn't count.
    if (typeof v !== 'string' || typeof at !== 'number') return null;
    return Date.now() - at < PENDING_NOTICE_TTL_MS ? v : null;
  } catch {
    return null;
  }
}

/** Accept the notice as an adult; the account features open. */
export async function acceptNotice(): Promise<void> {
  await acceptCustomerNotice(storeClient(), {
    noticeVersion: END_CUSTOMER_NOTICE_VERSION,
    adult: true,
  });
  customer.noticeRequired = false;
  customer.noticeOpen = false;
}

/**
 * Under 18 (DPDP s.9): the API erases the account and answers 403
 * UNDER_MINIMUM_AGE; then we sign out. Guest ordering stays open.
 */
export async function refuseUnderAge(): Promise<string> {
  let message = '';
  try {
    await acceptCustomerNotice(storeClient(), {
      noticeVersion: END_CUSTOMER_NOTICE_VERSION,
      adult: false,
    });
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== 'UNDER_MINIMUM_AGE') throw err;
    // The API says whether it was erased now or scheduled (a past adult declaration).
    message = err.message;
  }
  // The sheet stays open to say the account was deleted; it closes itself.
  customer.noticeRequired = false;
  await signOutCustomer().catch(() => undefined);
  return message;
}

export async function loadCustomer(): Promise<void> {
  try {
    customer.user = await getCustomerSession(guestApiBase());
  } catch {
    customer.user = null;
  } finally {
    customer.resolved = true;
  }
  const pending = takePendingNotice();
  if (!customer.user) return;
  try {
    const profile = await fetchCustomerProfile(storeClient());
    if (!profile.noticeRequired) return;
    // Ticked in the sign-in sheet against this very version: record it.
    if (pending === END_CUSTOMER_NOTICE_VERSION) {
      await acceptNotice();
      return;
    }
    customer.noticeRequired = true;
    customer.noticeOpen = true;
  } catch {
    // The server still enforces it; checkout reopens the sheet on a 403.
  }
}

/** Google sign-in, returning to this page (ONL-FR-23: same-origin only). */
export async function signInWithGoogle(returnPath: string, fallback: string): Promise<void> {
  const target = safeReturnTo(returnPath, fallback);
  const url = await startGoogleSignIn(guestApiBase(), `${window.location.origin}${target}`);
  window.location.assign(url);
}

/**
 * Sign out (ONL-FR-59): the session, pending attempts, the orders this
 * browser follows (their tracking tokens are credentials: on a shared phone
 * the next person must not open them, CX3), the saved and open carts (QA-8)
 * and the in-memory profile. The list of places stays.
 */
export async function signOutCustomer(): Promise<void> {
  // CX10: a shared phone must not keep showing this guest's order updates.
  // Before the session goes (the account's row needs it); never blocks it.
  await import('./guest-push.svelte')
    .then((push) => push.forgetGuestPushOnSignOut())
    .catch(() => undefined);
  try {
    await customerSignOut(guestApiBase());
  } finally {
    clearCustomerAttempts(browserStorage());
    forgetFollowedOrders(browserStorage());
    // QA-8 P3-4: a shared phone doesn't keep this guest's basket either:
    // saved carts and the ones open on this page.
    forgetCarts(browserStorage());
    // Dynamic: cart-state imports this module (no cycle at load time).
    await import('./cart-state.svelte')
      .then((c) => c.clearLiveCarts())
      .catch(() => undefined);
    // CX7: the "Deliver to" addresses are the person's; a shared phone forgets them.
    forgetDeliverySpots(browserStorage());
    // CX12: a booking draft kept across sign-in holds a name and a note.
    try {
      forgetBookingDrafts(sessionStorage);
    } catch {
      // No session storage here.
    }
    customer.user = null;
  }
}

/** Money in the business currency, `en-IN` grouping (₹1,23,456.00). */
export function money(amount: number, currency: string): string {
  return formatMoney(amount, currency);
}

/**
 * A menu price: whole rupees when there are no paise (₹320, not ₹320.00), as
 * Indian menus print them. Bills and totals keep `money` (GST has paise).
 */
export function menuMoney(amount: number, currency: string): string {
  if (!Number.isInteger(amount)) return money(amount, currency);
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return money(amount, currency);
  }
}

/**
 * Place with the same idempotency key again after a 429, once, after the
 * server's delay (PRD 06 §7: "place: same key after delay"; capped at 10 s).
 */
export async function afterRateLimit<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 429) throw err;
    const wait = Math.min(10, Math.max(1, err.retryAfterSeconds ?? 5)) + 1;
    await new Promise((r) => setTimeout(r, wait * 1000));
    return call();
  }
}

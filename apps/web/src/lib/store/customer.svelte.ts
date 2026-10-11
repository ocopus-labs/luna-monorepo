import {
  ApiError,
  browserStorage,
  clearCustomerAttempts,
  createCustomerClient,
  customerSignOut,
  formatMoney,
  getCustomerSession,
  safeReturnTo,
  startGoogleSignIn,
  storeDeviceId,
  type CustomerSessionUser,
  type PolicyClient,
} from '@ocopus/client-core';
import { goToMaintenance } from '$lib/display/public-client';
import { publicEnv } from '$lib/env';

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
    baseUrl: publicEnv().PUBLIC_API_BASE,
    // A random per-browser id for QR limits and spam blocks (BE-OO-27).
    headers: { 'x-device-id': storeDeviceId(browserStorage()) },
    onUnauthorized: () => {
      if (customer.user) customer.signInReason = 'Your session ended. Sign in again to carry on.';
      customer.user = null;
      customer.signInOpen = true;
    },
    onMaintenance: goToMaintenance,
  });
  return client;
}

export async function loadCustomer(): Promise<void> {
  try {
    customer.user = await getCustomerSession(publicEnv().PUBLIC_API_BASE);
  } catch {
    customer.user = null;
  } finally {
    customer.resolved = true;
  }
}

/** Google sign-in, returning to this page (ONL-FR-23: same-origin only). */
export async function signInWithGoogle(returnPath: string, fallback: string): Promise<void> {
  const target = safeReturnTo(returnPath, fallback);
  const url = await startGoogleSignIn(
    publicEnv().PUBLIC_API_BASE,
    `${window.location.origin}${target}`,
  );
  window.location.assign(url);
}

/** Sign out (ONL-FR-59): the session, pending attempts and the in-memory profile. Carts stay. */
export async function signOutCustomer(): Promise<void> {
  try {
    await customerSignOut(publicEnv().PUBLIC_API_BASE);
  } finally {
    clearCustomerAttempts(browserStorage());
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

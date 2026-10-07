import {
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

/** The browser's customer API client: 401 → sign-in in place (ONL-FR-16). */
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
  const url = await startGoogleSignIn(publicEnv().PUBLIC_API_BASE, `${window.location.origin}${target}`);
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

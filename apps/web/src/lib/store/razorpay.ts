import { ApiError } from '@ocopus/client-core';

/**
 * Razorpay Checkout on the storefront (ONL-FR-34). The script is loaded only
 * when the customer pays with Razorpay. The handler's response is handed back
 * so the page can store it (keyed by order) **before** verifying, and the
 * verify call retries on network/5xx/408/425/429 with the PRD's ladder.
 */

const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface RazorpayCtor {
  new (options: Record<string, unknown>): { open(): void; on(event: string, cb: () => void): void };
}

declare global {
  interface Window {
    Razorpay?: RazorpayCtor;
  }
}

let loading: Promise<RazorpayCtor> | undefined;

/** Load Checkout.js once, on demand (storefront orders and platform AutoPay). */
export function loadRazorpay(): Promise<RazorpayCtor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () =>
      window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Razorpay missing'));
    s.onerror = () => {
      loading = undefined;
      reject(new Error('Razorpay failed to load'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export type RazorpayOutcome =
  | { kind: 'paid'; response: RazorpayResponse }
  | { kind: 'dismissed' }
  | { kind: 'failed'; message: string };

export async function payWithRazorpay(opts: {
  keyId: string;
  razorpayOrderId: string;
  amountMinor: number;
  currency: string;
  businessName: string;
  orderLabel: string;
  prefill: { name?: string; contact?: string; email?: string };
}): Promise<RazorpayOutcome> {
  let Razorpay: RazorpayCtor;
  try {
    Razorpay = await loadRazorpay();
  } catch {
    return {
      kind: 'failed',
      message: 'The payment window didn’t load. Check your connection and try again.',
    };
  }
  const accent = getComputedStyle(document.documentElement)
    .getPropertyValue('--color-primary')
    .trim();
  return new Promise((resolve) => {
    let settled = false;
    const done = (o: RazorpayOutcome) => {
      if (settled) return;
      settled = true;
      resolve(o);
    };
    const rzp = new Razorpay({
      key: opts.keyId,
      order_id: opts.razorpayOrderId,
      amount: opts.amountMinor,
      currency: opts.currency,
      name: opts.businessName,
      description: opts.orderLabel,
      prefill: opts.prefill,
      ...(accent && { theme: { color: accent } }),
      handler: (response: RazorpayResponse) => done({ kind: 'paid', response }),
      modal: { ondismiss: () => done({ kind: 'dismissed' }) },
    });
    rzp.on('payment.failed', () =>
      done({ kind: 'failed', message: 'Your payment didn’t go through. Nothing was charged.' }),
    );
    rzp.open();
  });
}

const LADDER_S = [0, 1, 2, 4, 8, 15];

/** Verify with retries; throws the last error when the ladder runs out or on a definitive 4xx. */
export async function verifyWithRetry<T>(call: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (const wait of LADDER_S) {
    if (wait) await new Promise((r) => setTimeout(r, wait * 1000));
    try {
      return await call();
    } catch (err) {
      last = err;
      const retryable =
        !(err instanceof ApiError) ||
        err.status === 0 ||
        err.status >= 500 ||
        [408, 425, 429].includes(err.status);
      if (!retryable) throw err;
    }
  }
  throw last;
}

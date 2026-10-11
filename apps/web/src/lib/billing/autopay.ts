import type { RazorpayCheckoutSession, RazorpaySubscriptionResponse } from '@ocopus/client-core';
import { loadRazorpay } from '$lib/store/razorpay';

/**
 * Razorpay AutoPay for a business's plan (billing-razorpay WEB-RZP-01).
 * Checkout.js loads on demand and opens with the server's subscription id;
 * the handler's response goes to the confirm endpoint, which only verifies
 * it (the plan changes when Razorpay confirms). When the script can't load,
 * the hosted authorisation page (`shortUrl`) is the fallback.
 */

/** The one sentence for an AutoPay the bank or UPI app didn't approve. */
export const AUTOPAY_DECLINED =
  'The bank or UPI app didn’t approve the AutoPay. Nothing was charged.';

/**
 * Checkout.js wants a hex colour; our tokens are OKLCH. Paint the token
 * once on a 1px canvas and read it back as sRGB hex.
 */
function hexOf(cssColor: string): string | null {
  if (!cssColor) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = cssColor;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return null;
  }
}

export type AutopayOutcome =
  | { kind: 'approved'; response: RazorpaySubscriptionResponse }
  | { kind: 'dismissed' }
  | { kind: 'failed'; message: string; fallbackUrl: string | null };

export async function approveAutopay(opts: {
  session: RazorpayCheckoutSession;
  businessName: string;
  appName: string;
}): Promise<AutopayOutcome> {
  const { session } = opts;
  let Razorpay;
  try {
    Razorpay = await loadRazorpay();
  } catch {
    return {
      kind: 'failed',
      message:
        'The payment window didn’t load. Check your connection, or continue on Razorpay’s page.',
      fallbackUrl: session.shortUrl,
    };
  }
  const accent = hexOf(
    getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
  );
  return new Promise((resolve) => {
    let settled = false;
    const done = (o: AutopayOutcome) => {
      if (settled) return;
      settled = true;
      resolve(o);
    };
    const rzp = new Razorpay({
      key: session.keyId,
      subscription_id: session.subscriptionId,
      name: opts.appName,
      description: `${session.planName} plan for ${opts.businessName}`,
      prefill: { name: session.prefill.name, email: session.prefill.email },
      ...(accent && { theme: { color: accent } }),
      handler: (response: RazorpaySubscriptionResponse) => done({ kind: 'approved', response }),
      modal: { ondismiss: () => done({ kind: 'dismissed' }) },
    });
    rzp.on('payment.failed', () =>
      done({
        kind: 'failed',
        message: AUTOPAY_DECLINED,
        fallbackUrl: null,
      }),
    );
    rzp.open();
  });
}

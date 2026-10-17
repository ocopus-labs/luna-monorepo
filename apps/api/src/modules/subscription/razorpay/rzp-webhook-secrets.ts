import { billingConfig } from 'src/lib/billing';

/**
 * Signing secret the fake gateway uses when `RZP_BILLING_WEBHOOK_SECRET` is
 * unset. Only ever accepted with `BILLING_GATEWAY=fake`, which is refused in
 * production.
 */
export const FAKE_RZP_WEBHOOK_SECRET = 'fake-rzp-billing-webhook-secret';
/** Checkout signing secret for the fake gateway (never a real key). */
export const FAKE_RZP_KEY_SECRET = 'fake-rzp-billing-key-secret';

/** The secrets `POST /webhook/rzp-billing` accepts (current, then previous). */
export function rzpWebhookSecrets(): {
  current: string | null;
  previous: string | null;
} {
  const cfg = billingConfig();
  // The fake's well-known secret only outside production: a production box
  // running the fake (BILLING_ALLOW_FAKE) must set its own secret, or anyone
  // could forge "subscription activated" events with the constant above.
  const current =
    cfg.rzp.webhookSecret ??
    (cfg.gateway === 'fake' && process.env.NODE_ENV !== 'production'
      ? FAKE_RZP_WEBHOOK_SECRET
      : null);
  return { current, previous: cfg.rzp.webhookSecretPrevious };
}

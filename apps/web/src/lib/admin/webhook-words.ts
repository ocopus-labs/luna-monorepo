/**
 * Webhook events in words for the admin console (UI-4g): the providers'
 * raw names (`subscription.renewed`, `payment_link.paid`, `smoke.test`)
 * become sentences a person reads ("Subscription renewed"); the raw name
 * stays one tap away (the drawer's sub-line) for whoever debugs it.
 */

const PROVIDERS: Readonly<Record<string, string>> = {
  dodo: 'Dodo',
  razorpay: 'Razorpay',
  razorpay_billing: 'Razorpay billing',
  stripe: 'Stripe',
};

/** "razorpay_billing" → "Razorpay billing". */
export function providerLabel(provider: string): string {
  return PROVIDERS[provider] ?? sentence(provider.replace(/[_-]+/g, ' '));
}

const KNOWN: Readonly<Record<string, string>> = {
  'smoke.test': 'Test delivery',
};

/** "subscription.renewed" → "Subscription renewed"; "payment_link.paid" → "Payment link paid". */
export function webhookEventLabel(eventType: string): string {
  const known = KNOWN[eventType];
  if (known) return known;
  const words = eventType
    .split(/[._:-]+/)
    .filter(Boolean)
    .join(' ')
    .trim();
  return words ? sentence(words) : eventType;
}

function sentence(text: string): string {
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

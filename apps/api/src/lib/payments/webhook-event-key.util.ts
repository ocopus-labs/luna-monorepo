/**
 * The `WebhookEvent.eventId` for a tenant gateway webhook (Razorpay, Stripe).
 *
 * The id is scoped by provider and business. Each business signs its own
 * webhooks with a secret it chose, so a gateway-wide id (a Razorpay payment
 * id, a Stripe event id) is not proof of whose event it is: with a global key,
 * tenant B could sign an event naming tenant A's payment, have it recorded as
 * `ignored` on B's endpoint, and A's real delivery would then be skipped as
 * already processed. Scoped, each business's endpoint dedupes only its own
 * deliveries. `businessId` is null for the legacy platform endpoint.
 */
export function tenantWebhookEventId(
  provider: 'razorpay' | 'stripe',
  businessId: string | null,
  providerEventKey: string,
): string {
  return `${provider}:${businessId ?? 'platform'}:${providerEventKey}`;
}

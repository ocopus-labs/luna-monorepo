import type { QueryClient } from '@tanstack/query-core';

/**
 * Query keys (PRD 00 `FND-FR-32`). Every load declares its key here and every
 * mutation names the keys it refreshes. Business-scoped keys all start with
 * `['biz', businessId]`, so switching business can drop everything belonging
 * to the old one in one call (`FND-FR-09`).
 */
export const queryKeys = {
  session: () => ['session'] as const,
  account: {
    businesses: () => ['account', 'businesses'] as const,
    /** CQ-22: invitations open for this account's email. */
    invitations: () => ['account', 'invitations'] as const,
    profile: () => ['account', 'profile'] as const,
    /** `get-session`, read fresh (AUTH-FR-20). */
    session: () => ['account', 'session'] as const,
    sessions: () => ['account', 'sessions'] as const,
    linkedAccounts: () => ['account', 'linked-accounts'] as const,
    preferences: () => ['account', 'preferences'] as const,
    consent: () => ['account', 'consent'] as const,
    consentHistory: () => ['account', 'consent', 'history'] as const,
    notice: () => ['account', 'consent', 'notice'] as const,
    assistantConsents: () => ['account', 'consent', 'assistant'] as const,
    franchises: () => ['account', 'franchises'] as const,
    /** RX-38: the caller's brands (HQ list and the switcher's Brands group). */
    brands: () => ['account', 'brands'] as const,
    subscription: () => ['account', 'subscription'] as const,
    plans: () => ['account', 'plans'] as const,
    usage: () => ['account', 'usage'] as const,
    /** pa21: the owner's businesses and their plans. */
    billing: () => ['account', 'billing'] as const,
  },
  businessContext: (slug: string) => ['business-context', slug] as const,
  business: (businessId: string) => ['biz', businessId] as const,
  businessResource: (businessId: string, resource: string, params?: Record<string, unknown>) =>
    params === undefined
      ? (['biz', businessId, resource] as const)
      : (['biz', businessId, resource, params] as const),
} as const;

/** Refetch everything for one business (after a write that touches many sections). */
export function invalidateBusiness(client: QueryClient, businessId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.business(businessId) });
}

/**
 * Drop every query of a business you are leaving (`FND-FR-09`): in-flight
 * requests are cancelled and cached data removed, so nothing from business A
 * can render on business B.
 */
export async function releaseBusiness(client: QueryClient, businessId: string): Promise<void> {
  const queryKey = queryKeys.business(businessId);
  await client.cancelQueries({ queryKey });
  client.removeQueries({ queryKey });
}

/** Identity switch / sign-out: cancel and clear every query (`FND-FR-76` step 4). */
export async function clearAllQueries(client: QueryClient): Promise<void> {
  await client.cancelQueries();
  client.clear();
}

import type { Page, Route } from '@playwright/test';

/** Billing states the dev API can't produce, served at the network layer. */
export const PLAN = (slug: string, over: Record<string, unknown> = {}) => ({
  id: `p-${slug}`,
  name: slug.toUpperCase(),
  slug,
  displayName: slug === 'free' ? 'Free' : slug === 'pro' ? 'Pro' : 'Enterprise',
  description: null,
  priceMonthly: slug === 'free' ? '0.00' : slug === 'pro' ? '2499.00' : '8499.00',
  priceYearly: null,
  currency: 'INR',
  purchasable: slug !== 'free',
  maxLocations: slug === 'free' ? 1 : slug === 'pro' ? 5 : null,
  maxTeamMembers: slug === 'free' ? 2 : slug === 'pro' ? 15 : null,
  maxOrdersPerMonth: slug === 'free' ? 0 : null,
  features: {
    analytics: slug === 'free' ? 'basic' : 'advanced',
    kitchenDisplay: slug !== 'free',
    inventory: slug !== 'free',
    expenses: slug !== 'free',
    api: slug === 'enterprise',
    whiteLabel: slug === 'enterprise',
  },
  sortOrder: slug === 'free' ? 0 : slug === 'pro' ? 1 : 2,
  ...over,
});

export function subscription(plan: string, over: Record<string, unknown> = {}) {
  return {
    subscription: {
      id: 's1',
      status: 'active',
      plan: PLAN(plan),
      currentPeriodStart: '2026-10-01T00:00:00.000Z',
      currentPeriodEnd: '2026-11-01T00:00:00.000Z',
      cancelAtPeriodEnd: false,
      canceledAt: null,
      trialStart: null,
      trialEnd: null,
      hasBillingAccount: plan !== 'free',
      ...over,
    },
  };
}

export async function stubBilling(page: Page, me: () => unknown) {
  const json = (route: Route, body: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/v1/subscription/plans', (r) =>
    json(r, { plans: [PLAN('free'), PLAN('pro'), PLAN('enterprise')] }),
  );
  await page.route('**/api/v1/subscription/me', (r) => json(r, me()));
  await page.route('**/api/v1/subscription/usage', (r) =>
    json(r, {
      usage: {
        ordersThisMonth: 40,
        orderLimit: 0,
        locationsCount: 3,
        locationLimit: 5,
        teamMembersCount: 12,
        largestTeamSize: 9,
        teamMemberLimit: null,
        periodStart: '2026-10-01T00:00:00.000Z',
        periodEnd: '2026-10-31T23:59:59.000Z',
      },
    }),
  );
}

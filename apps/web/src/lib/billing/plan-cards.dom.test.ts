// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { parsePlans, type BusinessBilling } from '@ocopus/client-core';
import PlanCards from './PlanCards.svelte';
import PlanEndChanges from './PlanEndChanges.svelte';

/**
 * CQ-28 (VE-22, RE-10): an Enterprise comp marks the Enterprise card "Your
 * plan · free until …" instead of offering "Talk to us", and the page says
 * what changes on the day the comp ends. Both render axe-clean.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const PLANS = parsePlans({
  plans: [
    {
      id: 'p0',
      slug: 'free',
      displayName: 'Free',
      priceMonthly: '0.00',
      currency: 'INR',
      purchasable: false,
      maxTeamMembers: 2,
      maxOrdersPerMonth: 100,
      features: {},
      sortOrder: 0,
    },
    {
      id: 'p1',
      slug: 'pro',
      displayName: 'Pro',
      priceMonthly: '2499.00',
      currency: 'INR',
      purchasable: true,
      maxTeamMembers: 15,
      maxOrdersPerMonth: null,
      features: {},
      sortOrder: 1,
    },
    {
      id: 'p2',
      slug: 'enterprise',
      displayName: 'Enterprise',
      tier: 'ENTERPRISE',
      priceMonthly: '0.00',
      currency: 'INR',
      purchasable: false,
      contactSales: true,
      maxTeamMembers: null,
      maxOrdersPerMonth: null,
      features: {},
      sortOrder: 2,
    },
  ],
});

const ref = (slug: string, displayName: string) => ({
  id: `p-${slug}`,
  slug,
  displayName,
  maxTeamMembers: null,
  maxOrdersPerMonth: null,
  aiMessagesPerPeriod: null,
  maxDevices: null,
  campaignEmailsPerPeriod: null,
});

const COMP = {
  businessId: 'biz-1',
  subscriptionId: 's1',
  plan: ref('enterprise', 'Enterprise'),
  billedPlan: ref('enterprise', 'Enterprise'),
  tier: 'ENTERPRISE',
  grants: [],
  grantedTier: null,
  grantsValidUntil: null,
  entitled: 'comp',
  status: 'active',
  source: 'comp',
  currentPeriodStart: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  pendingPlan: null,
  pendingPlanEffectiveAt: null,
  trialEndsAt: null,
  compUntil: '2027-05-13T00:00:00Z',
  pastDueEndsAt: null,
  graceExpiresAt: null,
  recurringAmountPaise: null,
  currency: 'INR',
  hasBillingAccount: false,
  hasPaidSubscription: false,
  canManage: true,
  ownerName: 'Asha',
  trialIneligibleReason: null,
  ownInvoicesRequired: false,
} as unknown as BusinessBilling;

// `region` is off: the harness mounts bare components, outside the page's <main>.
async function axeClean() {
  const result = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe('plan page on an Enterprise comp (CQ-28)', () => {
  it('marks the Enterprise card as your plan, with no "Talk to us"', async () => {
    app = mount(PlanCards, {
      target: document.body,
      props: {
        plans: PLANS,
        billing: COMP,
        usage: null,
        businessType: 'retail',
        busySlug: null,
        supportEmail: 'help@example.com',
        onChoose: () => {},
      },
    });
    flushSync();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Your plan · free until 13 May 2027');
    expect(text).toContain(
      'No charge until 13 May 2027. Then this business moves to Free, unless you choose a plan.',
    );
    expect(text).not.toContain('Talk to us');
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
    await axeClean();
  });

  it('lists what changes on the comp end date, worded for the business type', async () => {
    app = mount(PlanEndChanges, {
      target: document.body,
      props: { billing: COMP, plans: PLANS, businessType: 'retail' },
    });
    flushSync();
    const section = document.querySelector('[data-testid="plan-end-changes"]')!;
    expect(section.querySelector('h2')?.textContent?.trim()).toBe('What changes on 13 May 2027');
    const items = [...section.querySelectorAll('li')].map((li) => li.textContent?.trim());
    // Pricing v4: the retail label.
    expect(items).toContain('Branch transfers');
    expect(items).not.toContain('Kitchen display');
    expect(items).toContain('Limited to 100 bills a month');
    await axeClean();
  });

  it('renders nothing when the plan does not end', () => {
    app = mount(PlanEndChanges, {
      target: document.body,
      props: {
        billing: { ...COMP, entitled: 'paid', hasPaidSubscription: true },
        plans: PLANS,
        businessType: 'retail',
      },
    });
    flushSync();
    expect(document.querySelector('[data-testid="plan-end-changes"]')).toBeNull();
  });
});

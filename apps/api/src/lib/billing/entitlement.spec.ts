import {
  entitlementKindOf,
  resolveEntitlement,
  limitForApi,
} from './entitlement';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * The one resolver (platform-admin brief §3.1, §4): what each subscription
 * state grants now. Money path: these decide plan limits and features.
 */
const NOW = new Date('2026-10-20T10:00:00Z');
const LATER = new Date('2026-11-20T10:00:00Z');
const EARLIER = new Date('2026-09-20T10:00:00Z');

const row = (over: Record<string, unknown> = {}) =>
  ({
    status: 'active',
    source: 'dodo',
    trialEnd: null,
    compUntil: null,
    pastDueEndsAt: null,
    cancelAtPeriodEnd: false,
    currentPeriodEnd: LATER,
    dodoSubscriptionId: 'sub_1',
    ...over,
  }) as any;

describe('entitlementKindOf: every §4 state', () => {
  it.each([
    [
      'Free row',
      row({ source: 'free', dodoSubscriptionId: null, currentPeriodEnd: null }),
      'free',
    ],
    [
      'trial running',
      row({ status: 'trialing', source: 'trial', trialEnd: LATER }),
      'trial',
    ],
    [
      'trial ended (lazily, before the job runs)',
      row({ status: 'trialing', source: 'trial', trialEnd: EARLIER }),
      'free',
    ],
    ['paid', row(), 'paid'],
    [
      'cancel scheduled, inside the period',
      row({ cancelAtPeriodEnd: true }),
      'paid',
    ],
    [
      'cancel scheduled, period over',
      row({ cancelAtPeriodEnd: true, currentPeriodEnd: EARLIER }),
      'free',
    ],
    [
      'past due inside Dodo grace',
      row({ status: 'past_due', pastDueEndsAt: LATER }),
      'grace',
    ],
    [
      'past due, grace end unknown',
      row({ status: 'past_due', pastDueEndsAt: null }),
      'grace',
    ],
    [
      'past due, grace over',
      row({ status: 'past_due', pastDueEndsAt: EARLIER }),
      'free',
    ],
    ['on hold', row({ status: 'on_hold' }), 'free'],
    [
      'comp running',
      row({ source: 'comp', dodoSubscriptionId: null, compUntil: LATER }),
      'comp',
    ],
    [
      'comp ended',
      row({ source: 'comp', dodoSubscriptionId: null, compUntil: EARLIER }),
      'free',
    ],
    [
      'admin comp',
      row({ source: 'admin', dodoSubscriptionId: null, compUntil: LATER }),
      'comp',
    ],
    [
      'cancelled by Dodo, paid period still running',
      row({ status: 'canceled', currentPeriodEnd: LATER }),
      'paid',
    ],
    [
      'cancelled, period over',
      row({ status: 'canceled', currentPeriodEnd: EARLIER }),
      'free',
    ],
    ['expired', row({ status: 'expired' }), 'free'],
    ['failed mandate', row({ status: 'failed' }), 'free'],
  ])('%s → %s', (_label, r, kind) => {
    expect(entitlementKindOf(r, NOW)).toBe(kind);
  });
});

describe('resolveEntitlement', () => {
  const base = () =>
    createFakeBillingDb({
      subscriptionPlan: [PLANS.free, PLANS.pro, PLANS.enterprise],
      business: [seedBusiness('biz-1')],
    });

  it('no subscription row → Free limits, never "unlimited" (BE-PA-08)', async () => {
    const db = base();
    const e = await resolveEntitlement(db as any, 'biz-1', NOW);
    expect(e.entitled).toBe('free');
    expect(e.tier).toBe('FREE');
    expect(e.limits.ordersPerMonth).toBe(100);
    expect(e.limits.teamMembers).toBe(2);
  });

  it('no Free plan in the database → built-in Free limits (fail closed)', async () => {
    const db = createFakeBillingDb({ business: [seedBusiness('biz-1')] });
    const e = await resolveEntitlement(db as any, 'biz-1', NOW);
    // Pricing v4: unlimited bills, 1 device, 2 users.
    expect(e.limits.ordersPerMonth).toBe(-1);
    expect(e.limits.devices).toBe(1);
    expect(e.limits.teamMembers).toBe(2);
  });

  it('two businesses of one owner resolve independently (Pro and Free)', async () => {
    const db = createFakeBillingDb({
      subscriptionPlan: [PLANS.free, PLANS.pro],
      business: [seedBusiness('biz-1'), seedBusiness('biz-2')],
      subscription: [
        {
          id: 's1',
          businessId: 'biz-1',
          billingUserId: 'u-owner',
          planId: 'plan-pro',
          status: 'active',
          source: 'dodo',
          dodoSubscriptionId: 'sub_1',
          currentPeriodEnd: LATER,
          createdAt: NOW,
        },
        {
          id: 's2',
          businessId: 'biz-2',
          billingUserId: 'u-owner',
          planId: 'plan-free',
          status: 'active',
          source: 'free',
          createdAt: NOW,
        },
      ],
    });
    const pro = await resolveEntitlement(db as any, 'biz-1', NOW);
    const free = await resolveEntitlement(db as any, 'biz-2', NOW);
    expect(pro.tier).toBe('PRO');
    expect(pro.limits.ordersPerMonth).toBe(-1);
    expect(limitForApi(pro.limits.ordersPerMonth)).toBeNull();
    expect(free.tier).toBe('FREE');
    expect(free.limits.ordersPerMonth).toBe(100);
  });

  it('past due keeps the plan; on hold drops to Free', async () => {
    const db = base();
    db.tables.subscription.push({
      id: 's1',
      businessId: 'biz-1',
      billingUserId: 'u',
      planId: 'plan-pro',
      status: 'past_due',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      pastDueEndsAt: LATER,
      currentPeriodEnd: LATER,
      createdAt: NOW,
    });
    expect((await resolveEntitlement(db as any, 'biz-1', NOW)).tier).toBe(
      'PRO',
    );
    db.tables.subscription[0].status = 'on_hold';
    const held = await resolveEntitlement(db as any, 'biz-1', NOW);
    expect(held.tier).toBe('FREE');
    expect(held.rowPlan.slug).toBe('pro');
  });

  it('a cancelled Dodo row with no live row keeps the plan until the paid period ends', async () => {
    const db = base();
    db.tables.subscription.push({
      id: 's1',
      businessId: 'biz-1',
      billingUserId: 'u',
      planId: 'plan-pro',
      status: 'canceled',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      currentPeriodEnd: LATER,
      createdAt: NOW,
    });
    expect((await resolveEntitlement(db as any, 'biz-1', NOW)).entitled).toBe(
      'paid',
    );
    expect(
      (
        await resolveEntitlement(
          db as any,
          'biz-1',
          new Date(LATER.getTime() + 1),
        )
      ).entitled,
    ).toBe('free');
  });

  it('the live row wins over a lingering cancelled row', async () => {
    const db = base();
    db.tables.subscription.push(
      {
        id: 'old',
        businessId: 'biz-1',
        billingUserId: 'u',
        planId: 'plan-ent',
        status: 'canceled',
        source: 'dodo',
        dodoSubscriptionId: 'sub_old',
        currentPeriodEnd: LATER,
        createdAt: EARLIER,
      },
      {
        id: 'new',
        businessId: 'biz-1',
        billingUserId: 'u',
        planId: 'plan-pro',
        status: 'active',
        source: 'dodo',
        dodoSubscriptionId: 'sub_new',
        currentPeriodEnd: LATER,
        createdAt: NOW,
      },
    );
    const e = await resolveEntitlement(db as any, 'biz-1', NOW);
    expect(e.subscriptionId).toBe('new');
    expect(e.tier).toBe('PRO');
  });
});

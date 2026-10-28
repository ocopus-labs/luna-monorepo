import { describe, expect, it } from 'vitest';
import {
  accountRowBanner,
  billingBanner,
  billingKeys,
  billingTargetKey,
  billingStatusView,
  businessPlanAction,
  businessResultOutcome,
  targetPlanStorageKey,
  worstBanner,
  type AccountBillingRow,
  type BusinessBilling,
} from '../src/billing';
import { readStored, storageKey, writeStored } from '../src/storage/registry';
import type { Plan } from '../src/account/model';

const NOW = new Date('2026-10-20T10:00:00Z');
const plan = (slug: string, price: string, purchasable = slug !== 'free'): Plan =>
  ({ slug, displayName: slug, priceMonthly: price, purchasable }) as unknown as Plan;
const PLANS = [plan('free', '0.00'), plan('pro', '2499.00'), plan('enterprise', '8499.00')];
const ref = (slug: string) => ({
  id: slug,
  slug,
  displayName: slug,
  maxTeamMembers: null,
  maxOrdersPerMonth: null,
  aiMessagesPerPeriod: null,
  maxDevices: null,
  campaignEmailsPerPeriod: null,
});

function b(over: Partial<BusinessBilling> = {}): BusinessBilling {
  return {
    businessId: 'biz-1',
    subscriptionId: 's1',
    plan: ref('free'),
    billedPlan: ref('free'),
    tier: 'FREE',
    entitled: 'free',
    status: 'active',
    source: 'free',
    currentPeriodStart: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    pendingPlanEffectiveAt: null,
    trialEndsAt: null,
    compUntil: null,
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
    ...over,
  } as BusinessBilling;
}
const paid = (over: Partial<BusinessBilling> = {}) =>
  b({
    plan: ref('pro'),
    billedPlan: ref('pro'),
    tier: 'PRO',
    entitled: 'paid',
    source: 'dodo',
    hasPaidSubscription: true,
    currentPeriodEnd: '2026-11-12T00:00:00Z',
    ...over,
  });

describe('billingStatusView', () => {
  it.each([
    [b(), 'Free'],
    [
      b({ entitled: 'trial', status: 'trialing', trialEndsAt: '2026-10-29T10:00:00Z' }),
      'Trial · 9 days left',
    ],
    [paid(), 'Active'],
    [paid({ cancelAtPeriodEnd: true }), 'Cancels 12 Nov 2026'],
    [paid({ status: 'past_due', entitled: 'grace' }), 'Payment failed'],
    [paid({ status: 'on_hold', entitled: 'free' }), 'On hold'],
    [
      b({ entitled: 'comp', source: 'comp', compUntil: '2026-11-23T00:00:00Z' }),
      'Free until 23 Nov 2026',
    ],
    // UI-0: a brand's coverage grant raises a Free outlet to Enterprise.
    [b({ plan: ref('enterprise'), tier: 'ENTERPRISE', grantedTier: 'ENTERPRISE' }), 'Granted'],
    [paid({ grantedTier: 'ENTERPRISE', plan: ref('enterprise') }), 'Active'],
  ])('%#: %s', (state, label) => {
    expect(billingStatusView(state, NOW).label).toBe(label);
  });
});

describe('businessPlanAction', () => {
  it('Free and trial businesses check out; never change in place', () => {
    expect(businessPlanAction(b(), PLANS[1], PLANS)).toEqual({ kind: 'checkout' });
    expect(
      businessPlanAction(
        b({ entitled: 'trial', plan: ref('pro'), billedPlan: ref('pro') }),
        PLANS[2],
        PLANS,
      ),
    ).toEqual({ kind: 'checkout' });
  });

  it('a paid business upgrades now and downgrades at the next billing date', () => {
    expect(businessPlanAction(paid(), PLANS[2], PLANS)).toEqual({ kind: 'upgrade' });
    expect(
      businessPlanAction(
        paid({ billedPlan: ref('enterprise'), plan: ref('enterprise') }),
        PLANS[1],
        PLANS,
      ),
    ).toEqual({ kind: 'downgrade' });
    expect(businessPlanAction(paid(), PLANS[0], PLANS)).toEqual({ kind: 'cancel' });
  });

  it('a scheduled downgrade target says so', () => {
    const s = paid({
      billedPlan: ref('enterprise'),
      pendingPlan: ref('pro'),
      pendingPlanEffectiveAt: '2026-11-12T00:00:00Z',
    });
    expect(businessPlanAction(s, PLANS[1], PLANS)).toEqual({
      kind: 'scheduled',
      effectiveAt: '2026-11-12T00:00:00Z',
    });
  });

  it('a paid plan with no payment product is "soon", never a checkout (plans v2)', () => {
    const starter = plan('starter', '299.00', false);
    expect(businessPlanAction(b(), starter, [...PLANS, starter])).toEqual({ kind: 'soon' });
    expect(
      businessPlanAction(
        b({ entitled: 'trial', plan: ref('pro'), billedPlan: ref('pro') }),
        { ...PLANS[1], purchasable: false },
        PLANS,
      ),
    ).toEqual({ kind: 'soon' });
    // Managers still only read.
    expect(businessPlanAction(b({ canManage: false }), starter, PLANS).kind).toBe('blocked');
  });

  it('a contact-sales plan is "contact", even priced 0.00', () => {
    const ent = {
      ...plan('enterprise', '0.00', false),
      tier: 'ENTERPRISE',
      contactSales: true,
    } as Plan;
    expect(businessPlanAction(b(), ent, [...PLANS, ent])).toEqual({ kind: 'contact' });
    expect(businessPlanAction(paid(), ent, [...PLANS, ent])).toEqual({ kind: 'contact' });
  });

  it('past due blocks changes; managers never get an action', () => {
    expect(businessPlanAction(paid({ status: 'past_due' }), PLANS[2], PLANS).kind).toBe('blocked');
    expect(businessPlanAction(b({ canManage: false }), PLANS[1], PLANS)).toMatchObject({
      kind: 'blocked',
    });
  });
});

describe('billingBanner (pa24)', () => {
  const summary = (over: Record<string, unknown>) =>
    ({
      status: 'active',
      entitled: 'free',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      trialEndsAt: null,
      compUntil: null,
      pastDueEndsAt: null,
      graceExpiresAt: null,
      planName: 'Pro',
      ...over,
    }) as Parameters<typeof billingBanner>[0];

  it('on hold beats past due beats trial; nothing for a quiet business', () => {
    expect(billingBanner(summary({}), NOW)).toBeNull();
    expect(
      billingBanner(summary({ entitled: 'trial', trialEndsAt: '2026-10-29T00:00:00Z' }), NOW),
    ).toBeNull();
    expect(
      billingBanner(summary({ entitled: 'trial', trialEndsAt: '2026-10-22T00:00:00Z' }), NOW)?.kind,
    ).toBe('trial-ending');
    const worst = worstBanner([
      billingBanner(summary({ entitled: 'trial', trialEndsAt: '2026-10-22T00:00:00Z' }), NOW),
      billingBanner(summary({ status: 'on_hold' }), NOW),
      billingBanner(summary({ status: 'past_due', pastDueEndsAt: '2026-10-27T00:00:00Z' }), NOW),
    ]);
    expect(worst?.kind).toBe('on-hold');
  });

  it('comp ending shows within 14 days; grace says when features switch off', () => {
    expect(
      billingBanner(summary({ entitled: 'comp', compUntil: '2026-11-01T00:00:00Z' }), NOW)?.kind,
    ).toBe('comp-ending');
    expect(
      billingBanner(summary({ entitled: 'comp', compUntil: '2026-12-20T00:00:00Z' }), NOW),
    ).toBeNull();
    expect(billingBanner(summary({ graceExpiresAt: '2026-10-25T00:00:00Z' }), NOW)?.kind).toBe(
      'grace',
    );
  });
});

describe('businessResultOutcome (pa23)', () => {
  const base = { target: 'pro', dodoStatus: null, elapsedMs: 0, budgetMs: 120_000 };
  it('succeeds only when this business shows a paid row on the target', () => {
    expect(businessResultOutcome({ ...base, billing: b() }).kind).toBe('pending');
    expect(businessResultOutcome({ ...base, billing: paid() })).toEqual({
      kind: 'confirmed',
      planName: 'pro',
    });
    expect(
      businessResultOutcome({ ...base, billing: paid({ billedPlan: ref('enterprise') }) }).kind,
    ).toBe('pending');
  });
  it('Dodo failure and abandonment short-circuit; time out is not cancelled', () => {
    expect(businessResultOutcome({ ...base, billing: null, dodoStatus: 'failed' }).kind).toBe(
      'payment-failed',
    );
    expect(businessResultOutcome({ ...base, billing: null, dodoStatus: 'cancelled' }).kind).toBe(
      'cancelled',
    );
    expect(businessResultOutcome({ ...base, billing: b(), elapsedMs: 130_000 }).kind).toBe(
      'timeout',
    );
  });
});

describe('account rail card (pa24)', () => {
  const row = (over: Partial<AccountBillingRow> = {}): AccountBillingRow =>
    ({
      businessId: 'biz-1',
      name: 'Bandra',
      type: 'cafe',
      slug: 'bandra',
      plan: ref('pro'),
      entitled: 'paid',
      status: 'active',
      source: 'dodo',
      currentPeriodEnd: '2026-11-12T00:00:00Z',
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      compUntil: null,
      pastDueEndsAt: null,
      pendingPlan: null,
      monthlyPaise: 249_900,
      currency: 'INR',
      holdsMigratedPlan: false,
      ...over,
    }) as AccountBillingRow;

  it('reads a row with the business rule and names the plan', () => {
    expect(accountRowBanner(row(), NOW)).toBeNull();
    expect(accountRowBanner(row({ cancelAtPeriodEnd: true }), NOW)?.title).toBe(
      'pro ends 12 Nov 2026',
    );
    const worst = worstBanner([
      accountRowBanner(row({ cancelAtPeriodEnd: true }), NOW),
      accountRowBanner(row({ status: 'past_due' }), NOW),
    ]);
    expect(worst?.kind).toBe('past-due');
  });
});

describe('checkout target (BIL-FR-07)', () => {
  it('is kept per business in session storage, scoped to the user', () => {
    const mem = () => {
      const m = new Map<string, string>();
      return {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        key: (i: number) => [...m.keys()][i] ?? null,
        get length() {
          return m.size;
        },
        clear: () => m.clear(),
      } as Storage;
    };
    const areas = { local: mem(), session: mem() };
    const def = billingTargetKey('biz-1');
    expect(def.storage).toBe('session');
    expect(storageKey(def, 'u1')).toBe(`u:u1:${targetPlanStorageKey('biz-1')}`);
    writeStored(areas, def, { slug: 'pro' }, 'u1');
    expect(readStored(areas, billingTargetKey('biz-2'), 'u1')).toBeNull();
    expect(readStored(areas, def, 'u1')).toEqual({ slug: 'pro' });
    expect(areas.local.length).toBe(0);
  });

  it('keys every billing read under the business, so leaving it drops them', () => {
    for (const k of [
      billingKeys.subscription('b1'),
      billingKeys.usage('b1'),
      billingKeys.invoices('b1'),
    ]) {
      expect(k.slice(0, 3)).toEqual(['biz', 'b1', 'billing']);
    }
  });
});

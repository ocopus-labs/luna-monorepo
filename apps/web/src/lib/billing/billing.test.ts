import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parsePlans,
  type AccountBillingRow,
  type AccountTrial,
  type BusinessBilling,
  type Plan,
} from '@ocopus/client-core';
import { accountRowView, trialLine } from './account-rows';
import { gstSuffix } from './copy';
import { planChoice, summaryFacts, summaryPrice } from './summary';

const NOW = new Date('2026-10-20T10:00:00Z');

const PLANS: Plan[] = parsePlans({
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
      features: { kitchenDisplay: true },
      sortOrder: 1,
    },
    {
      id: 'p2',
      slug: 'enterprise',
      displayName: 'Enterprise',
      priceMonthly: '8499.00',
      currency: 'INR',
      purchasable: true,
      maxTeamMembers: null,
      maxOrdersPerMonth: null,
      features: { kitchenDisplay: true, api: true },
      sortOrder: 2,
    },
  ],
});
const [FREE, PRO, ENT] = PLANS as [Plan, Plan, Plan];
const ref = (slug: string, name = slug[0]!.toUpperCase() + slug.slice(1)) => ({
  id: `p-${slug}`,
  slug,
  displayName: name,
  maxTeamMembers: null,
  maxOrdersPerMonth: null,
  aiMessagesPerPeriod: null,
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
    ownerName: 'Asha Kulkarni',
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
    hasBillingAccount: true,
    currentPeriodStart: '2026-10-12T00:00:00Z',
    currentPeriodEnd: '2026-11-12T00:00:00Z',
    recurringAmountPaise: 249_900,
    ...over,
  });

const facts = (state: BusinessBilling) =>
  Object.fromEntries(summaryFacts(state, PLANS).map((f) => [f.label, f.value]));
const choices = (state: BusinessBilling) =>
  PLANS.map((p) => {
    const c = planChoice(state, p, PLANS);
    return [p.slug, c.action.kind, c.label, c.marked] as const;
  });

describe('pa22 plan summary, every §4 state', () => {
  it('Free: what it includes and what Pro adds', () => {
    expect(summaryPrice(b(), PLANS)).toBeNull();
    expect(facts(b())).toEqual({
      Includes: '2 team members, 100 orders a month',
      'Pro adds': 'Kitchen display, for ₹2,499.00 a month',
    });
  });

  it('Free after a used trial says why', () => {
    expect(facts(b({ trialIneligibleReason: 'trial_used' }))['No free trial']).toBe(
      'You have already used your free trial on another business.',
    );
  });

  it('Trial: ends on a date, then Free, no card', () => {
    const f = facts(
      b({
        entitled: 'trial',
        status: 'trialing',
        source: 'trial',
        plan: ref('pro'),
        trialEndsAt: '2026-10-29T10:00:00Z',
      }),
    );
    expect(f).toMatchObject({
      'Trial ends': '29 Oct 2026',
      Then: 'Free, unless you choose a plan',
    });
  });

  it('Active: renews, the period, billed by Dodo', () => {
    expect(summaryPrice(paid(), PLANS)).toBe('₹2,499.00');
    expect(facts(paid())).toEqual({
      'Renews on': '12 Nov 2026',
      'This period': '12 Oct 2026 – 12 Nov 2026',
      'Billed by': 'Dodo Payments',
    });
  });

  it('Cancel scheduled, downgrade scheduled, past due, on hold, comp', () => {
    expect(facts(paid({ cancelAtPeriodEnd: true }))).toMatchObject({
      'Ends on': '12 Nov 2026',
      Then: 'Free, unless you keep the plan',
    });
    expect(
      facts(
        paid({
          billedPlan: ref('enterprise'),
          plan: ref('enterprise'),
          pendingPlan: ref('pro'),
          pendingPlanEffectiveAt: '2026-11-12T00:00:00Z',
        }),
      ),
    ).toMatchObject({ Scheduled: 'Changes to Pro on 12 Nov 2026' });
    expect(
      facts(paid({ status: 'past_due', entitled: 'grace', pastDueEndsAt: '2026-10-27T00:00:00Z' })),
    ).toMatchObject({
      Payment: 'The last charge failed',
      'Full access until': '27 Oct 2026',
    });
    const hold = facts(paid({ status: 'on_hold', entitled: 'free', plan: ref('free') }));
    expect(hold.Payment).toBe('Renewals of Pro stopped after failed charges');
    expect(hold['Billed by']).toBeUndefined();
    expect(
      facts(
        b({
          entitled: 'comp',
          source: 'comp',
          plan: ref('pro'),
          compUntil: '2026-11-23T00:00:00Z',
        }),
      ),
    ).toMatchObject({
      'Free until': '23 Nov 2026',
    });
  });

  it('a retired billed plan falls back to Dodo’s amount, in paise', () => {
    expect(summaryPrice(paid({ billedPlan: ref('legacy') }), PLANS)).toBe('₹2,499.00');
  });
});

describe('pa22 plan cards: businessPlanAction per business', () => {
  it('Free: checkout to a paid plan; Free is current', () => {
    expect(choices(b())).toEqual([
      ['free', 'current', 'Switch to Free', true],
      ['pro', 'checkout', 'Choose Pro', false],
      ['enterprise', 'checkout', 'Choose Enterprise', false],
    ]);
  });

  it('Trial: the trial plan is marked and "Keep Pro" checks out; Free is where it goes', () => {
    const trial = b({
      entitled: 'trial',
      status: 'trialing',
      source: 'trial',
      plan: ref('pro'),
      trialEndsAt: '2026-10-29T10:00:00Z',
    });
    expect(choices(trial)).toEqual([
      ['free', 'current', 'Switch to Free', false],
      ['pro', 'checkout', 'Keep Pro', true],
      ['enterprise', 'checkout', 'Choose Enterprise', false],
    ]);
    expect(planChoice(trial, FREE, PLANS).note).toBe(
      'Where this business goes after 29 Oct 2026, unless you choose a plan.',
    );
    expect(planChoice(trial, PRO, PLANS).badge).toBe('On trial');
  });

  it('Active Pro: upgrade now, cancel to Free at the period end', () => {
    expect(choices(paid())).toEqual([
      ['free', 'cancel', 'Move to Free', false],
      ['pro', 'current', 'Switch to Pro', true],
      ['enterprise', 'upgrade', 'Upgrade to Enterprise', false],
    ]);
    expect(planChoice(paid(), FREE, PLANS).note).toBe('At the end of this period, 12 Nov 2026.');
  });

  it('Enterprise: downgrade from the next billing date; the scheduled target says so', () => {
    const ent = paid({ plan: ref('enterprise'), billedPlan: ref('enterprise') });
    expect(planChoice(ent, PRO, PLANS)).toMatchObject({
      action: { kind: 'downgrade' },
      label: 'Switch to Pro',
      note: 'From 12 Nov 2026, the next billing date.',
    });
    const scheduled = paid({
      plan: ref('enterprise'),
      billedPlan: ref('enterprise'),
      pendingPlan: ref('pro'),
      pendingPlanEffectiveAt: '2026-11-12T00:00:00Z',
    });
    expect(planChoice(scheduled, PRO, PLANS).note).toBe('Changes to Pro on 12 Nov 2026.');
  });

  it('Cancel scheduled: Free shows the date; other changes wait for "Keep"', () => {
    const c = paid({ cancelAtPeriodEnd: true });
    expect(planChoice(c, FREE, PLANS)).toMatchObject({
      action: { kind: 'scheduled' },
      note: 'Moves to Free on 12 Nov 2026.',
    });
    expect(planChoice(c, ENT, PLANS).action.kind).toBe('blocked');
  });

  it('Past due and on hold block changes; managers never get an action', () => {
    expect(planChoice(paid({ status: 'past_due' }), ENT, PLANS)).toMatchObject({
      action: { kind: 'blocked' },
      note: 'Update the payment method before changing plans.',
    });
    expect(planChoice(paid({ status: 'on_hold', entitled: 'free' }), ENT, PLANS).action.kind).toBe(
      'blocked',
    );
    expect(planChoice(b({ canManage: false }), PRO, PLANS)).toMatchObject({
      action: { kind: 'blocked' },
      note: 'Only the owner can change the plan.',
    });
  });

  it('a plan without a payment product is "Talk to us"', () => {
    const ent = { ...ENT, purchasable: false };
    expect(planChoice(b(), ent, [FREE, PRO, ent]).action.kind).toBe('contact');
  });

  it('shows "+ 18% GST" only when prices are tax-exclusive', () => {
    expect(gstSuffix({ pricesTaxExclusive: true, gstRatePercent: 18 })).toBe('+ 18% GST');
    expect(gstSuffix({ pricesTaxExclusive: false, gstRatePercent: 18 })).toBeNull();
    expect(gstSuffix(null)).toBeNull();
  });
});

describe('pa21 rows', () => {
  const row = (over: Partial<AccountBillingRow> = {}): AccountBillingRow =>
    ({
      businessId: 'b1',
      name: 'Bandra',
      type: 'cafe',
      slug: 'bandra',
      plan: ref('free'),
      entitled: 'free',
      status: 'active',
      source: 'free',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      compUntil: null,
      pastDueEndsAt: null,
      pendingPlan: null,
      monthlyPaise: 0,
      currency: 'INR',
      holdsMigratedPlan: false,
      ...over,
    }) as AccountBillingRow;
  const pro = {
    plan: ref('pro'),
    entitled: 'paid',
    source: 'dodo',
    currentPeriodEnd: '2026-11-12T00:00:00Z',
    monthlyPaise: 249_900,
  } as const;

  it.each([
    [row(), 'Free', null, 'Free'],
    [row(pro), 'Active', 'Renews 12 Nov 2026', '₹2,499.00'],
    [
      row({ ...pro, cancelAtPeriodEnd: true }),
      'Cancels 12 Nov 2026',
      'Ends 12 Nov 2026',
      '₹2,499.00',
    ],
    [
      row({ ...pro, status: 'past_due', entitled: 'grace', pastDueEndsAt: '2026-10-27T00:00:00Z' }),
      'Payment failed',
      'Access until 27 Oct 2026',
      '₹2,499.00',
    ],
    [row({ ...pro, status: 'on_hold', entitled: 'free' }), 'On hold', null, '₹2,499.00'],
    [
      row({
        plan: ref('pro'),
        entitled: 'trial',
        status: 'trialing',
        source: 'trial',
        trialEndsAt: '2026-10-29T10:00:00Z',
      }),
      'Trial · 9 days left',
      'Trial ends 29 Oct 2026',
      'Free',
    ],
    [
      row({
        plan: ref('pro'),
        entitled: 'comp',
        source: 'comp',
        compUntil: '2026-11-23T00:00:00Z',
      }),
      'Free until 23 Nov 2026',
      'Free until 23 Nov 2026',
      'Free',
    ],
  ])('%#: status, next date and price', (r, status, next, price) => {
    const v = accountRowView(r, NOW);
    expect(v.status.label).toBe(status);
    expect(v.next ? `${v.next.label} ${v.next.date}` : null).toBe(next);
    expect(v.price).toBe(price);
    expect(v.icon).toBe('cup');
  });

  it('names a scheduled downgrade', () => {
    expect(
      accountRowView(row({ ...pro, plan: ref('enterprise'), pendingPlan: ref('pro') }), NOW)
        .pending,
    ).toBe('Changes to Pro on 12 Nov 2026');
  });

  const trial = (over: Partial<AccountTrial>): AccountTrial =>
    ({
      used: false,
      ended: false,
      available: false,
      businessId: null,
      businessName: null,
      endsAt: null,
      reason: null,
      trialDays: 14,
      trialPlanName: 'Pro',
      ...over,
    }) as AccountTrial;

  it('says where the trial went, or that it is available', () => {
    expect(
      trialLine(
        trial({ used: true, ended: true, businessName: 'Bandra', endsAt: '2026-10-03T06:00:00Z' }),
      )?.text,
    ).toBe('used on Bandra, ended 3 Oct 2026.');
    expect(
      trialLine(trial({ used: true, businessName: 'Bandra', endsAt: '2026-10-29T06:00:00Z' }))
        ?.text,
    ).toBe('on Bandra, ends 29 Oct 2026.');
    expect(trialLine(trial({ available: true }))).toEqual({
      text: 'available. Your next business starts with 14 days of Pro.',
      available: true,
    });
    expect(trialLine(trial({ reason: 'unverified_new_account' }))?.text).toContain(
      'Verify your email',
    );
  });
});

describe('money guardrail', () => {
  const SRC = fileURLToPath(new URL('../../', import.meta.url));
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  const BILLING = files(SRC).filter(
    (f) =>
      /[\\/](billing|admin)[\\/]/.test(f) ||
      /subscriptions[\\/]result|shell-data\.ts|AccountShell\.svelte|LaunchStep\.svelte/.test(f),
  );

  it('finds the billing files', () => {
    expect(BILLING.length).toBeGreaterThan(8);
  });

  it('never reduces over money in a billing file (no account total)', () => {
    for (const file of BILLING) {
      if (file.endsWith('.test.ts')) continue;
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/\.reduce\s*\(/);
      expect(text, file).not.toMatch(/(?:mrr|monthly|amount|tax|refunded)Paise\s*[+-]=?\s*[\w(]/i);
    }
  });
});

describe('plan card assistant line (BE-AI-05)', () => {
  it('states messages a month, unlimited, or nothing', async () => {
    const { assistantAllowanceLine } = await import('./copy');
    const with_ = (limit: unknown) => ({ ...PRO, assistantMessages: limit }) as unknown as Plan;
    expect(assistantAllowanceLine(with_({ kind: 'limited', max: 1000 }))).toBe(
      '1,000 assistant messages a month',
    );
    expect(assistantAllowanceLine(with_({ kind: 'unlimited' }))).toBe(
      'Unlimited assistant messages',
    );
    expect(assistantAllowanceLine(with_({ kind: 'not-included' }))).toBeNull();
    expect(assistantAllowanceLine(PRO)).toBeNull();
  });
});

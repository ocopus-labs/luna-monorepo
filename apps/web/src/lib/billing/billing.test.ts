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
import { gstSuffix, planPrice, priceView } from './copy';
import { pickList, planBlurb, tierFeatures } from './plan-features';
import { planEndChanges } from './plan-end';
import { planChoice, plansNotice, summaryFacts, summaryPrice } from './summary';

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
    grants: [],
    grantedTier: null,
    grantsValidUntil: null,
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
      Includes: '2 team members, 100 bills a month',
      // Generated from the registry when the plan row has no description.
      'Pro adds':
        'Email campaigns, remove “Powered by Luna”, outlet hub: tills keep syncing when the internet drops, accounting exports for Tally, Zoho Books, QuickBooks and Xero, auto-reorder and reorder suggestions, priority support, books, e-invoice and e-way bill, for ₹2,499 a month',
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
    expect(summaryPrice(paid(), PLANS)).toBe('₹2,499');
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

  it('a paid plan without a payment product opens soon; contact sales is "Talk to us"', () => {
    const ent = { ...ENT, purchasable: false };
    expect(planChoice(b(), ent, [FREE, PRO, ent])).toMatchObject({
      action: { kind: 'soon' },
      label: 'Upgrades open soon',
      note: null,
    });
    const sales = { ...ENT, purchasable: false, contactSales: true, priceMonthly: '0.00' };
    expect(planChoice(b(), sales, [FREE, PRO, sales])).toMatchObject({
      action: { kind: 'contact' },
      label: 'Talk to us',
    });
    // A paid business choosing it is never a cancel to Free.
    expect(planChoice(paid(), sales, [FREE, PRO, sales]).action.kind).toBe('contact');
  });

  it('shows "+ 18% GST" only when prices are tax-exclusive', () => {
    expect(gstSuffix({ pricesTaxExclusive: true, gstRatePercent: 18 })).toBe('+ 18% GST');
    expect(gstSuffix({ pricesTaxExclusive: false, gstRatePercent: 18 })).toBeNull();
    expect(gstSuffix(null)).toBeNull();
  });
});

// ── Plans v2: the five-plan ladder as the API sends it ──────────────────
const paidRow = (
  slug: string,
  tier: string,
  monthly: string,
  yearly: string,
  ai: number,
  aiTrial: number,
  sortOrder: number,
) => ({
  id: `v-${slug}`,
  slug,
  tier,
  displayName: slug[0]!.toUpperCase() + slug.slice(1),
  priceMonthly: monthly,
  priceYearly: null,
  listPriceYearly: yearly,
  contactSales: false,
  currency: 'INR',
  purchasable: false,
  maxTeamMembers: null,
  maxOrdersPerMonth: null,
  aiMessagesPerPeriod: ai,
  aiTrialMessages: aiTrial,
  features: {},
  sortOrder,
});
const V2: Plan[] = parsePlans({
  plans: [
    {
      ...paidRow('free', 'FREE', '0.00', '', 0, 0, 0),
      displayName: 'Free',
      listPriceYearly: null,
      maxTeamMembers: 2,
      maxOrdersPerMonth: 300,
    },
    {
      ...paidRow('starter', 'STARTER', '299.00', '2990.00', 0, 0, 1),
      description: 'QR ordering at the table',
    },
    paidRow('growth', 'GROWTH', '699.00', '6990.00', 0, 0, 2),
    paidRow('pro', 'PRO', '1199.00', '11990.00', 1000, 150, 3),
    {
      ...paidRow('enterprise', 'ENTERPRISE', '0.00', '', 5000, 150, 4),
      listPriceYearly: null,
      contactSales: true,
    },
  ],
});
const [V_FREE, V_STARTER, V_GROWTH, V_PRO, V_ENT] = V2 as [Plan, Plan, Plan, Plan, Plan];
const GST = { pricesTaxExclusive: true, gstRatePercent: 18 };

describe('UI-0: a plan granted by a brand (outlet coverage)', () => {
  const granted = b({
    plan: ref('enterprise'),
    tier: 'ENTERPRISE',
    grantedTier: 'ENTERPRISE',
    grants: ['tier:ENTERPRISE'],
  });

  it('marks the granted plan, not Free; Free reads as the business’s own plan', () => {
    expect(planChoice(granted, ENT, PLANS)).toMatchObject({
      marked: true,
      badge: 'Granted, no charge',
    });
    expect(planChoice(granted, FREE, PLANS)).toMatchObject({
      marked: false,
      badge: null,
      note: 'This business’s own plan. It uses Enterprise through a grant, at no charge.',
    });
    expect(
      planChoice({ ...granted, grantsValidUntil: '2026-12-31T00:00:00Z' }, FREE, PLANS).note,
    ).toBe(
      'This business’s own plan. It uses Enterprise through a grant, at no charge, until 31 Dec 2026.',
    );
  });

  it('a paid subscription with a grant on top stays marked by its billed plan', () => {
    const p = paid({ grantedTier: 'ENTERPRISE', plan: ref('enterprise') });
    expect(planChoice(p, ENT, PLANS).marked).toBe(false);
  });
});

describe('plans v2: prices by interval', () => {
  it('yearly shows the list price as whole rupees a month, plus the yearly total and GST', () => {
    expect(priceView(V_STARTER, 'yearly', GST)).toEqual({
      amount: '₹249',
      perMonth: true,
      detail: 'billed yearly, ₹2,990 a year',
      gst: '+ 18% GST',
    });
    expect(priceView(V_GROWTH, 'yearly', GST).amount).toBe('₹582');
    expect(priceView(V_PRO, 'yearly', GST)).toMatchObject({
      amount: '₹999',
      detail: 'billed yearly, ₹11,990 a year',
    });
  });

  it('monthly shows the monthly price', () => {
    expect(priceView(V_STARTER, 'monthly', GST)).toEqual({
      amount: '₹299',
      perMonth: true,
      detail: 'billed monthly',
      gst: '+ 18% GST',
    });
    expect(priceView(V_PRO, 'monthly', null).gst).toBeNull();
  });

  it('Free is free and Enterprise shows its "from" anchor in either interval, never "₹0"', () => {
    for (const interval of ['yearly', 'monthly'] as const) {
      expect(priceView(V_FREE, interval, GST)).toMatchObject({ amount: 'Free', gst: null });
      expect(priceView(V_ENT, interval, GST)).toEqual({
        amount: 'From ₹2,499',
        perMonth: true,
        detail: 'Yearly ₹24,990 per outlet (10 × monthly)',
        gst: '+ 18% GST',
      });
    }
    // The anchor is always before GST, even where plan prices include it.
    expect(priceView(V_ENT, 'monthly', null).gst).toBe('+ GST');
    // A business on Enterprise pays what sales set: its own price stays "Custom".
    expect(planPrice(V_ENT)).toBe('Custom');
    expect(planPrice(V_FREE)).toBe('Free');
  });

  it('a contact-sales plan without the anchor stays "Custom"', () => {
    const bare = { ...V_ENT, fromPrice: null };
    expect(priceView(bare, 'monthly', GST)).toMatchObject({ amount: 'Custom', gst: null });
  });

  it('Enterprise says custom pricing starts at 5 outlets', () => {
    expect(planChoice(b(), V_ENT, V2)).toMatchObject({
      action: { kind: 'contact' },
      label: 'Talk to us',
      note: 'Custom pricing from 5 outlets.',
    });
  });
});

describe('plans v2: what each card offers a Free business', () => {
  it('Free is current; Starter to Pro open soon; Enterprise is "Talk to us"; nothing checks out', () => {
    expect(V2.map((p) => [p.slug, planChoice(b(), p, V2).action.kind])).toEqual([
      ['free', 'current'],
      ['starter', 'soon'],
      ['growth', 'soon'],
      ['pro', 'soon'],
      ['enterprise', 'contact'],
    ]);
  });

  it('the Pro trial is marked and says when it ends', () => {
    const trial = b({
      entitled: 'trial',
      status: 'trialing',
      source: 'trial',
      plan: ref('pro'),
      tier: 'PRO',
      trialEndsAt: '2026-10-29T10:00:00Z',
    });
    expect(planChoice(trial, V_PRO, V2)).toMatchObject({
      marked: true,
      badge: 'On trial',
      action: { kind: 'soon' },
      note: 'Your trial runs until 29 Oct 2026, then Free.',
    });
    expect(planChoice(trial, V_FREE, V2).marked).toBe(false);
  });

  it('says once why nothing is on sale, and that yearly opens later', () => {
    expect(plansNotice(V2, b(), 'monthly')).toBe(
      'Paid plans go on sale soon, with our new payment provider. Nothing is charged until then.',
    );
    expect(plansNotice(V2, b(), 'yearly')).toContain('yearly billing opens then too');
    // A paying business is not told "nothing is charged".
    expect(plansNotice(V2, paid(), 'monthly')).not.toContain('Nothing is charged');
    // Everything on sale monthly: only the yearly view needs a word.
    const onSale = V2.map((p) => ({ ...p, purchasable: !p.contactSales }));
    expect(plansNotice(onSale, b(), 'monthly')).toBeNull();
    expect(plansNotice(onSale, b(), 'yearly')).toBe(
      'Yearly billing opens with our new payment provider. Until then every plan is billed monthly.',
    );
  });

  it('the summary names what Starter adds at its monthly price', () => {
    expect(
      Object.fromEntries(summaryFacts(b(), V2, GST).map((f) => [f.label, f.value])),
    ).toMatchObject({
      Includes: '2 team members, 300 bills a month',
      'Starter adds': 'QR ordering at the table, for ₹299 a month + 18% GST',
    });
  });
});

describe('plans v2: tier feature lists from the registry', () => {
  it('Free lists what it runs on and the two picks', () => {
    expect(tierFeatures('FREE', 'restaurant')).toEqual({
      lead: null,
      lines: [
        'POS with GST bills',
        'Kitchen tickets (KOT)',
        'Tables and menu',
        'Email receipts',
        '2 of coupons, reservations, expenses',
      ],
    });
    expect(pickList('cafe')).toBe('coupons, bookings, expenses');
  });

  it('Free names no kitchen tickets or tables for a shop (UI-4f)', () => {
    const lines = tierFeatures('FREE', 'retail').lines;
    expect(lines.join(' | ')).not.toMatch(/KOT|Tables/);
    expect(lines[0]).toBe('POS with GST bills');
    expect(lines).toHaveLength(4);
  });

  it('the seeded plan line (food copy) reaches food businesses only', () => {
    const plan = { description: 'Run the counter: billing, KOT, tables and GST on one device' };
    expect(planBlurb(plan, 'restaurant')).toBe(plan.description);
    expect(planBlurb(plan, 'cafe')).toBe(plan.description);
    expect(planBlurb(plan, 'retail')).toBeNull();
    expect(planBlurb({ description: null }, 'restaurant')).toBeNull();
  });

  it('each paid tier says what it adds over the one below', () => {
    expect(tierFeatures('STARTER', 'restaurant')).toEqual({
      lead: 'Everything in Free, plus',
      lines: [
        'QR ordering at the table',
        'Coupons',
        'Reservations and waitlist',
        'Expenses, with the GST return',
        'Online ordering on your page, no commission',
        'Online table bookings',
        'Guest reviews and a public reviews page',
        'Guest page themes, banner and featured items',
        // Pricing v4: simple stock and one kitchen screen move to Starter.
        'Simple stock',
        'Daily summary on WhatsApp',
        'Staff scheduling',
        'Kitchen display',
        // Catering quotes (2026-11-05: the back office is offered to food types).
        'Estimates',
      ],
    });
    expect(tierFeatures('GROWTH', 'restaurant').lines).toEqual([
      'Inventory',
      'Loyalty',
      'Full analytics, reports and exports',
      'Your own delivery: zones, riders and live tracking',
      'Staff attendance and overtime',
      'The assistant',
      // Pricing v4: company tools and transfers for one owner on Growth.
      'Company tools',
      'Purchasing',
      'Stock transfers',
      'Promotions',
    ]);
    expect(tierFeatures('PRO', 'restaurant')).toEqual({
      lead: 'Everything in Growth, plus',
      lines: [
        'Email campaigns',
        'Remove “Powered by Luna”',
        'Outlet hub: tills keep syncing when the internet drops',
        'Accounting exports for Tally, Zoho Books, QuickBooks and Xero',
        'Auto-reorder and reorder suggestions',
        'Priority support',
        'Books',
        'E-invoice and e-way bill',
      ],
    });
    // Franchise comes from the registry now; the custom domain isn't built
    // yet (`backed: false`), so no card lists it. Pricing v4: Enterprise is
    // for franchise networks; transfers moved to Growth.
    expect(tierFeatures('ENTERPRISE', 'restaurant').lines).toEqual([
      'API keys and MCP',
      'Franchise networks: outlets owned by other people',
    ]);
  });

  it('pricing v4: a retail Free card is not offered simple stock again on Starter', () => {
    expect(tierFeatures('STARTER', 'retail').lines).not.toContain('Stock levels');
    expect(tierFeatures('STARTER', 'cafe').lines).toContain('Simple stock');
  });

  it('lists delivery on Growth again (pricing v3: D5 is over)', () => {
    expect(tierFeatures('GROWTH', 'restaurant').lines).toContain(
      'Your own delivery: zones, riders and live tracking',
    );
    // A type that doesn't offer delivery doesn't get the line.
    expect(JSON.stringify(tierFeatures('GROWTH', 'bar'))).not.toMatch(/delivery/i);
  });

  it('Free never lists the guest channels (view-only guest page)', () => {
    expect(JSON.stringify(tierFeatures('FREE', 'restaurant'))).not.toMatch(
      /online|review|booking/i,
    );
  });

  it('reads the Pro assistant allowance', () => {
    expect(V_PRO.assistantMessages).toEqual({ kind: 'limited', max: 1000 });
    expect(V_PRO.aiTrialMessages).toEqual({ kind: 'limited', max: 150 });
    expect(V_STARTER.assistantMessages).toEqual({ kind: 'not-included' });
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

describe('Razorpay AutoPay on the billing page (billing-razorpay phase B)', () => {
  it('an AutoPay row shows the masked method and the next debit, not Dodo', () => {
    const f = facts(
      paid({
        source: 'razorpay',
        gateway: 'razorpay',
        razorpay: {
          mandateMethod: 'upi',
          mandateMasked: 'UPI · r***@okhdfc',
          nextChargeAt: '2026-11-12T00:00:00Z',
          checkout: null,
        },
      } as Partial<BusinessBilling>),
    );
    expect(f['Pays with']).toBe('UPI · r***@okhdfc, AutoPay');
    expect(f['Next debit']).toBe('12 Nov 2026');
    expect(f['Billed by']).toBeUndefined();
  });

  it('an approved trial conversion says when AutoPay starts', () => {
    const f = facts(
      b({
        plan: ref('pro'),
        entitled: 'trial',
        status: 'trialing',
        source: 'trial',
        trialEndsAt: '2026-10-30T10:00:00Z',
        razorpay: {
          mandateMethod: null,
          mandateMasked: null,
          nextChargeAt: null,
          checkout: {
            state: 'authorized',
            planSlug: 'pro',
            interval: 'month',
            firstChargeAt: '2026-10-30T10:00:00Z',
            startedAt: '2026-10-20T10:00:00Z',
          },
        },
      } as Partial<BusinessBilling>),
    );
    expect(f['Then']).toBe('Pro on AutoPay, first debit 30 Oct 2026');
    expect(f['Card']).toBeUndefined();
  });

  it('a checkout during a trial with a day or more left charges at the trial end (D5)', () => {
    const trial = b({
      plan: ref('pro'),
      entitled: 'trial',
      status: 'trialing',
      source: 'trial',
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    });
    expect(planChoice(trial, PRO, PLANS).note).toMatch(
      /^Approve AutoPay now; the first debit is on /,
    );
    const lastDay = b({ ...trial, trialEndsAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(planChoice(lastDay, PRO, PLANS).note).toBe('Billing starts today; the trial ends.');
  });
});

describe('CQ-28: the plan and billing page tells the truth', () => {
  const ENT_CS: Plan = {
    ...ENT,
    tier: 'ENTERPRISE',
    purchasable: false,
    contactSales: true,
    priceMonthly: '0.00',
  };
  const CS_PLANS = [FREE, PRO, ENT_CS];
  const comp = b({
    plan: ref('enterprise'),
    billedPlan: ref('enterprise'),
    tier: 'ENTERPRISE',
    entitled: 'comp',
    source: 'comp',
    compUntil: '2027-05-13T00:00:00Z',
  });

  it('VE-22: a comped contact-sales plan is "Your plan", not "Talk to us"', () => {
    expect(planChoice(comp, ENT_CS, CS_PLANS)).toMatchObject({
      action: { kind: 'current' },
      marked: true,
      badge: 'Your plan · free until 13 May 2027',
      note: 'No charge until 13 May 2027. Then this business moves to Free, unless you choose a plan.',
    });
    // Free stays where it goes; a comped plan that is on sale still checks out.
    expect(planChoice(comp, FREE, CS_PLANS)).toMatchObject({
      action: { kind: 'current' },
      marked: false,
      note: 'Where this business goes after 13 May 2027, unless you choose a plan.',
    });
    const compPro = b({ ...comp, plan: ref('pro'), billedPlan: ref('pro'), tier: 'PRO' });
    expect(planChoice(compPro, PRO, CS_PLANS).action.kind).toBe('checkout');
  });

  it('a granted contact-sales plan is current too; a Free business still sees "Talk to us"', () => {
    const granted = b({
      plan: ref('enterprise'),
      tier: 'ENTERPRISE',
      grantedTier: 'ENTERPRISE',
      grants: ['tier:ENTERPRISE'],
      grantsValidUntil: '2026-12-31T00:00:00Z',
    });
    expect(planChoice(granted, ENT_CS, CS_PLANS)).toMatchObject({
      action: { kind: 'current' },
      badge: 'Granted, no charge',
      note: 'No charge until 31 Dec 2026. Then this business moves to Free, unless you choose a plan.',
    });
    expect(planChoice(b(), ENT_CS, CS_PLANS).action.kind).toBe('contact');
    expect(planChoice({ ...comp, canManage: false }, ENT_CS, CS_PLANS).action.kind).toBe('current');
  });

  it('VE-18: the trial line does not say "ended" while the business holds a comp', () => {
    const trial = {
      used: true,
      businessId: 'b1',
      businessName: 'Mehta Fashions',
      endsAt: '2026-11-14T06:00:00Z',
      ended: true,
      available: false,
      reason: null,
      trialDays: 14,
      trialPlanName: 'Pro',
    } as AccountTrial;
    const row = (entitled: string, compUntil: string | null) =>
      ({ businessId: 'b1', plan: ref('enterprise'), entitled, compUntil }) as AccountBillingRow;
    expect(trialLine(trial, [row('comp', '2027-05-13T00:00:00Z')])?.text).toBe(
      'used on Mehta Fashions. It is now on Enterprise, free until 13 May 2027.',
    );
    expect(trialLine(trial, [row('free', null)])?.text).toBe(
      'used on Mehta Fashions, ended 14 Nov 2026.',
    );
    expect(trialLine(trial)?.text).toBe('used on Mehta Fashions, ended 14 Nov 2026.');
  });

  it('RE-10: "What changes" lists what the comp plan has and Free lacks, per business type', () => {
    const restaurant = planEndChanges(comp, CS_PLANS, 'restaurant')!;
    const retail = planEndChanges(comp, CS_PLANS, 'retail')!;
    expect(restaurant).toMatchObject({ date: '13 May 2027', from: 'Enterprise', to: 'Free' });
    // Worded for the business type, from the registry.
    expect(restaurant.lines).toEqual(
      expect.arrayContaining(['Kitchen display', 'QR ordering at the table', 'Inventory']),
    );
    // Pricing v4: transfers read "Branch transfers" for a shop.
    expect(retail.lines).toEqual(expect.arrayContaining(['Stock', 'Branch transfers']));
    expect(retail.lines).not.toContain('Kitchen display');
    expect(retail.lines).not.toContain('QR ordering at the table');
    expect(restaurant.lines).toContain(`Only 2 of: ${pickList('restaurant')}`);
    expect(retail.lines).toContain(`Only 2 of: ${pickList('retail')}`);
    const limits = ['Limited to 100 bills a month', 'Limited to 2 team members'];
    expect(restaurant.lines.slice(-2)).toEqual(limits);
    expect(retail.lines.slice(-2)).toEqual(limits);
  });

  it('"What changes" is null when nothing ends, and on a trial follows the trial date', () => {
    expect(planEndChanges(b(), CS_PLANS, 'cafe')).toBeNull();
    expect(planEndChanges(paid(), CS_PLANS, 'cafe')).toBeNull();
    const trial = b({
      entitled: 'trial',
      status: 'trialing',
      source: 'trial',
      plan: ref('pro'),
      tier: 'PRO',
      trialEndsAt: '2026-10-29T10:00:00Z',
    });
    expect(planEndChanges(trial, CS_PLANS, 'cafe')).toMatchObject({
      date: '29 Oct 2026',
      from: 'Pro',
      to: 'Free',
    });
    const approved = {
      ...trial,
      razorpay: { checkout: { state: 'authorized', planSlug: 'pro' } },
    } as unknown as BusinessBilling;
    expect(planEndChanges(approved, CS_PLANS, 'cafe')).toBeNull();
    // A grant with no end date never ends here.
    const forever = b({ plan: ref('enterprise'), grantedTier: 'ENTERPRISE' });
    expect(planEndChanges(forever, CS_PLANS, 'cafe')).toBeNull();
  });
});

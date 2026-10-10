import pg from 'pg';
import type { Page, Route } from '@playwright/test';

/**
 * Per-business billing fixtures (platform-admin brief §3, §12.1). Real states
 * come from the API with `BILLING_GATEWAY=fake` (checkout and plan changes
 * run through the real webhook handler, network-free); the states the dev
 * API can't reach on demand (past due, on hold, comp, the migration notice,
 * a scheduled downgrade at a given date) are served at the network layer for
 * the browser, or written to the business's live row for server-rendered
 * parts (the shell banner).
 */

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The business's live row on Pro, as an admin comp would (no Dodo). */
export async function businessOnPro(businessId: string, days = 30): Promise<void> {
  await db((c) =>
    c.query(
      `update subscriptions set plan_id = (select id from subscription_plans where slug = 'pro'),
         source = 'admin', comp_until = now() + ($2 || ' days')::interval
       where restaurant_id = $1 and status in ('trialing', 'active', 'past_due', 'on_hold')`,
      [businessId, String(days)],
    ),
  );
}

/** Test-only: write fields on the business's live row (banner states). */
export async function setLiveRow(
  businessId: string,
  set: Record<string, string | boolean | null>,
): Promise<void> {
  const cols = Object.keys(set);
  if (cols.length === 0) return;
  const assignments = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
  await db((c) =>
    c.query(
      `update subscriptions set ${assignments}
       where restaurant_id = $1 and status in ('trialing', 'active', 'past_due', 'on_hold')`,
      [businessId, ...cols.map((k) => set[k])],
    ),
  );
}

/** The business's live row, for asserting a webhook landed. */
export async function liveRow(
  businessId: string,
): Promise<{ status: string; source: string; slug: string; cancel: boolean } | null> {
  return db(async (c) => {
    const r = await c.query(
      `select s.status, s.source, p.slug, s.cancel_at_period_end as cancel
         from subscriptions s join subscription_plans p on p.id = s.plan_id
        where s.restaurant_id = $1 and s.status in ('trialing', 'active', 'past_due', 'on_hold')
        order by s.created_at desc limit 1`,
      [businessId],
    );
    return r.rows[0] ?? null;
  });
}

/** Test-only: forget this user's trial so a new business starts one. */
export async function clearTrialGrant(email: string): Promise<void> {
  await db((c) =>
    c.query(
      'delete from trial_grants where owner_user_id = (select id from users where email = $1)',
      [email],
    ),
  );
}

// ── Network stubs ───────────────────────────────────────────────────────

export const PLAN = (slug: string, over: Record<string, unknown> = {}) => ({
  id: `p-${slug}`,
  name: slug.toUpperCase(),
  slug,
  displayName: slug === 'free' ? 'Free' : slug === 'pro' ? 'Pro' : 'Enterprise',
  description:
    slug === 'free'
      ? 'For a small counter getting started.'
      : slug === 'pro'
        ? 'For a busy outlet with a kitchen and a team.'
        : 'For groups that need the API and white label.',
  priceMonthly: slug === 'free' ? '0.00' : slug === 'pro' ? '2499.00' : '8499.00',
  priceYearly: null,
  currency: 'INR',
  purchasable: slug !== 'free',
  maxLocations: null,
  maxTeamMembers: slug === 'free' ? 2 : slug === 'pro' ? 15 : null,
  maxOrdersPerMonth: slug === 'free' ? 100 : null,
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

const ref = (slug: string) => {
  const p = PLAN(slug);
  return {
    id: p.id,
    slug,
    displayName: p.displayName,
    maxTeamMembers: p.maxTeamMembers,
    maxOrdersPerMonth: p.maxOrdersPerMonth,
  };
};

const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** A BusinessBillingStateDto; `state` picks a §4 state, `over` adjusts it. */
export function billingState(
  businessId: string,
  state:
    | 'free'
    | 'trial'
    | 'active'
    | 'cancel-scheduled'
    | 'downgrade-scheduled'
    | 'past-due'
    | 'on-hold'
    | 'comp',
  over: Record<string, unknown> = {},
) {
  const base = {
    businessId,
    subscriptionId: `sub-${businessId}`,
    plan: ref('free'),
    billedPlan: ref('free'),
    tier: 'FREE',
    entitled: 'free',
    status: 'active',
    source: 'free',
    currentPeriodStart: null as string | null,
    currentPeriodEnd: null as string | null,
    cancelAtPeriodEnd: false,
    pendingPlan: null as unknown,
    pendingPlanEffectiveAt: null as string | null,
    trialEndsAt: null as string | null,
    compUntil: null as string | null,
    pastDueEndsAt: null as string | null,
    graceExpiresAt: null as string | null,
    recurringAmountPaise: null as number | null,
    currency: 'INR',
    hasBillingAccount: false,
    hasPaidSubscription: false,
    canManage: true,
    ownerName: 'Asha Kulkarni',
    trialIneligibleReason: null as string | null,
    ownInvoicesRequired: false,
  };
  const paid = {
    plan: ref('pro'),
    billedPlan: ref('pro'),
    tier: 'PRO',
    entitled: 'paid',
    source: 'dodo',
    currentPeriodStart: iso(-8),
    currentPeriodEnd: iso(22),
    recurringAmountPaise: 249_900,
    hasBillingAccount: true,
    hasPaidSubscription: true,
  };
  const states: Record<string, Record<string, unknown>> = {
    free: {},
    trial: {
      plan: ref('pro'),
      tier: 'PRO',
      entitled: 'trial',
      status: 'trialing',
      source: 'trial',
      trialEndsAt: iso(9),
    },
    active: paid,
    'cancel-scheduled': { ...paid, cancelAtPeriodEnd: true },
    'downgrade-scheduled': {
      ...paid,
      plan: ref('enterprise'),
      billedPlan: ref('enterprise'),
      tier: 'ENTERPRISE',
      recurringAmountPaise: 849_900,
      pendingPlan: ref('pro'),
      pendingPlanEffectiveAt: iso(22),
    },
    'past-due': { ...paid, status: 'past_due', entitled: 'grace', pastDueEndsAt: iso(5) },
    'on-hold': {
      ...paid,
      plan: ref('free'),
      tier: 'FREE',
      status: 'on_hold',
      entitled: 'free',
      graceExpiresAt: iso(6),
    },
    comp: { plan: ref('pro'), tier: 'PRO', entitled: 'comp', source: 'comp', compUntil: iso(12) },
  };
  return { ...base, ...states[state], ...over };
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

export interface BillingStubs {
  /** The current state; read on every request, so a test can change it. */
  subscription: () => unknown;
  usage?: () => unknown;
  invoices?: () => unknown;
  details?: () => unknown;
  taxExclusive?: boolean;
}

/** Serve one business's billing reads (and the plan list) to the browser. */
export async function stubBusinessBilling(page: Page, businessId: string, stubs: BillingStubs) {
  await page.route('**/api/v1/subscription/plans', (r) =>
    json(r, {
      plans: [PLAN('free'), PLAN('pro'), PLAN('enterprise')],
      pricesTaxExclusive: stubs.taxExclusive ?? false,
      gstRatePercent: 18,
    }),
  );
  const base = `**/api/v1/business/${businessId}/billing`;
  await page.route(`${base}/subscription`, (r) => json(r, { subscription: stubs.subscription() }));
  await page.route(`${base}/usage`, (r) =>
    json(
      r,
      stubs.usage?.() ?? {
        periodStart: '2026-10-01T00:00:00.000Z',
        periodEnd: '2026-10-31T18:29:59.000Z',
        usage: [
          { metric: 'teamMembers', used: 6, limit: 15 },
          { metric: 'ordersPerMonth', used: 1840, limit: null },
        ],
      },
    ),
  );
  await page.route(`${base}/invoices**`, (r) =>
    json(r, stubs.invoices?.() ?? { invoices: [], nextCursor: null }),
  );
  await page.route(`${base}/billing-details`, (r) =>
    r.request().method() === 'GET'
      ? json(
          r,
          stubs.details?.() ?? {
            details: {
              legalName: 'Masala Junction Foods LLP',
              gstin: '27AAPFU0939F1ZV',
              stateCode: '27',
              pincode: '400050',
              prefilled: false,
            },
          },
        )
      : r.fallback(),
  );
}

/** Invoices as Dodo's payments mirror them (amount incl. GST, in paise). */
export function invoicePage(count: number, nextCursor: string | null = null) {
  return {
    invoices: Array.from({ length: count }, (_, i) => ({
      id: `pay_${i}`,
      status: 'succeeded',
      paidAt: iso(-8 - i * 30),
      createdAt: iso(-8 - i * 30),
      amountPaise: 294_882,
      taxPaise: 44_982,
      refundedPaise: 0,
      currency: 'INR',
      invoiceUrl: 'https://test.dodopayments.com/invoices/inv_demo',
    })),
    nextCursor,
  };
}

export interface AccountRowInput {
  businessId: string;
  name: string;
  slug: string;
  type?: string;
  state: Parameters<typeof billingState>[1];
}

/** Serve `GET /subscription/businesses` (pa21 and the account rail card). */
export async function stubAccountBilling(
  page: Page,
  rows: () => AccountRowInput[],
  extra: { trial?: Record<string, unknown>; migration?: Record<string, unknown> | null } = {},
) {
  await page.route('**/api/v1/subscription/businesses', (r) =>
    json(r, {
      businesses: rows().map((row) => {
        const s = billingState(row.businessId, row.state);
        return {
          businessId: row.businessId,
          name: row.name,
          slug: row.slug,
          type: row.type ?? 'cafe',
          plan: s.billedPlan && s.hasPaidSubscription ? s.billedPlan : s.plan,
          entitled: s.entitled,
          status: s.status,
          source: s.source,
          currentPeriodEnd: s.currentPeriodEnd,
          cancelAtPeriodEnd: s.cancelAtPeriodEnd,
          trialEndsAt: s.trialEndsAt,
          compUntil: s.compUntil,
          pastDueEndsAt: s.pastDueEndsAt,
          pendingPlan: s.pendingPlan,
          monthlyPaise: s.hasPaidSubscription ? (s.recurringAmountPaise ?? 0) : 0,
          currency: 'INR',
          holdsMigratedPlan: false,
        };
      }),
      trial: {
        used: false,
        ended: false,
        available: true,
        businessId: null,
        businessName: null,
        endsAt: null,
        reason: null,
        trialDays: 14,
        trialPlanName: 'Pro',
        ...extra.trial,
      },
      migration: extra.migration ?? null,
    }),
  );
}

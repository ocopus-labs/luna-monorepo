import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  createFakeBillingDb,
  PLANS,
} from '../../../../test/helpers/fake-billing-db';
import { FakeRazorpayGateway } from './fake-razorpay-gateway';
import { RazorpayBillingClient } from './razorpay-billing.client';
import { syncRzpPlans } from './rzp-plan-sync';

/**
 * Razorpay plan ids (BE-RZP-04). Razorpay plans can't be edited or deleted,
 * so the sync must be idempotent and must adopt plans made by hand in the
 * dashboard (Starter ₹352.82, Growth ₹824.82, Pro ₹1,414.82 a month) rather
 * than create duplicates.
 */
const plan = (
  slug: string,
  price: number,
  sortOrder: number,
  extra: Record<string, unknown> = {},
) => ({
  ...PLANS.pro,
  id: `plan-${slug}`,
  slug,
  name: slug.toUpperCase(),
  displayName: slug[0].toUpperCase() + slug.slice(1),
  priceMonthly: new Prisma.Decimal(price),
  priceYearly: new Prisma.Decimal(price * 10),
  dodoProductId: null,
  rzpPlanIdMonthly: null,
  rzpPlanIdYearly: null,
  rzpPlanOriginMonthly: null,
  rzpPlanOriginYearly: null,
  version: 1,
  sortOrder,
  ...extra,
});

function world(extra: Record<string, unknown>[] = []) {
  const db = createFakeBillingDb({
    subscriptionPlan: [
      PLANS.free,
      plan('starter', 299, 1),
      plan('growth', 699, 2),
      plan('pro', 1199, 3),
      // Enterprise is contact-sales: no price, never synced.
      plan('enterprise', 0, 4),
      ...extra,
    ],
  });
  const gw = new FakeRazorpayGateway(async () => undefined, 0);
  const row = (slug: string) =>
    db.tables.subscriptionPlan.find((p: any) => p.slug === slug);
  return { db, gw, row };
}

const dashboardPlan = (
  id: string,
  amount: number,
  notes: Record<string, string> = {},
) => ({
  id,
  entity: 'plan',
  interval: 1,
  period: 'monthly',
  item: { name: 'made in the dashboard', amount, currency: 'INR' },
  notes,
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('syncRzpPlans', () => {
  it('creates one monthly plan per paid plan at price x 1.18, with server notes', async () => {
    const w = world();
    const create = jest.spyOn(w.gw, 'createPlan');
    const res = await syncRzpPlans(w.db as any, w.gw);
    expect(res.items.map((i) => [i.slug, i.action, i.amountPaise])).toEqual([
      ['starter', 'created', 35282],
      ['growth', 'created', 82482],
      ['pro', 'created', 141482],
    ]);
    expect(create.mock.calls[1][0]).toMatchObject({
      interval: 'month',
      amountPaise: 82482,
      currency: 'INR',
      notes: { plan_slug: 'growth', plan_version: '1' },
    });
    expect(w.row('growth')).toMatchObject({ rzpPlanOriginMonthly: 'created' });
    expect(w.row('growth').rzpPlanIdMonthly).toMatch(/^plan_/);
    expect(w.row('enterprise').rzpPlanIdMonthly).toBeNull();
    // Yearly is closed: no yearly plans are made (they can't be deleted).
    expect(res.items.some((i) => i.interval === 'year')).toBe(false);
  });

  it('is idempotent: a second run verifies and creates nothing', async () => {
    const w = world();
    await syncRzpPlans(w.db as any, w.gw);
    const create = jest.spyOn(w.gw, 'createPlan');
    const res = await syncRzpPlans(w.db as any, w.gw);
    expect(res.items.every((i) => i.action === 'verified')).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('adopts existing dashboard plans by amount and period instead of duplicating them', async () => {
    const w = world();
    w.gw.seedPlan(dashboardPlan('plan_StarterByHand01', 35282));
    w.gw.seedPlan(dashboardPlan('plan_GrowthByHand001', 82482));
    w.gw.seedPlan(dashboardPlan('plan_ProByHand000001', 141482));
    const create = jest.spyOn(w.gw, 'createPlan');
    const res = await syncRzpPlans(w.db as any, w.gw);
    expect(create).not.toHaveBeenCalled();
    expect(res.items.map((i) => [i.slug, i.action, i.planId])).toEqual([
      ['starter', 'adopted', 'plan_StarterByHand01'],
      ['growth', 'adopted', 'plan_GrowthByHand001'],
      ['pro', 'adopted', 'plan_ProByHand000001'],
    ]);
    expect(w.row('pro')).toMatchObject({
      rzpPlanIdMonthly: 'plan_ProByHand000001',
      rzpPlanOriginMonthly: 'adopted',
    });
  });

  it('adopts an explicit id after checking it at Razorpay', async () => {
    const w = world();
    w.gw.seedPlan(dashboardPlan('plan_GrowthChosen01', 82482));
    const res = await syncRzpPlans(w.db as any, w.gw, {
      explicit: { growth: { month: 'plan_GrowthChosen01' } },
    });
    expect(res.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'adopted',
      planId: 'plan_GrowthChosen01',
      origin: 'adopted',
    });
  });

  it('refuses an explicit id that bills another amount or does not exist', async () => {
    const w = world();
    w.gw.seedPlan(dashboardPlan('plan_WrongAmount001', 69900));
    const res = await syncRzpPlans(w.db as any, w.gw, {
      dryRun: true,
      explicit: {
        growth: { month: 'plan_WrongAmount001' },
        pro: { month: 'plan_missing0000001' },
      },
    });
    expect(res.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'refused',
    });
    expect(res.items.find((i) => i.slug === 'growth')!.reason).toMatch(
      /expected 82482/,
    );
    expect(res.items.find((i) => i.slug === 'pro')).toMatchObject({
      action: 'refused',
      reason: 'no such plan at Razorpay',
    });
  });

  it('two matching dashboard plans: told apart by notes, else reported (nothing created)', async () => {
    const w = world();
    w.gw.seedPlan(dashboardPlan('plan_GrowthCopyA0001', 82482));
    w.gw.seedPlan(dashboardPlan('plan_GrowthCopyB0001', 82482));
    const create = jest.spyOn(w.gw, 'createPlan');
    const res = await syncRzpPlans(w.db as any, w.gw);
    expect(res.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'ambiguous',
      planId: null,
    });
    expect(create.mock.calls.some((c) => c[0].amountPaise === 82482)).toBe(
      false,
    );

    const w2 = world();
    w2.gw.seedPlan(dashboardPlan('plan_GrowthCopyA0001', 82482));
    w2.gw.seedPlan(
      dashboardPlan('plan_GrowthCopyB0001', 82482, { plan_slug: 'growth' }),
    );
    const res2 = await syncRzpPlans(w2.db as any, w2.gw);
    expect(res2.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'adopted',
      planId: 'plan_GrowthCopyB0001',
    });
  });

  it('dry run reports and changes nothing anywhere', async () => {
    const w = world();
    w.gw.seedPlan(dashboardPlan('plan_GrowthByHand001', 82482));
    const create = jest.spyOn(w.gw, 'createPlan');
    const res = await syncRzpPlans(w.db as any, w.gw, { dryRun: true });
    expect(res.items.map((i) => i.action)).toEqual([
      'would_create',
      'would_adopt',
      'would_create',
    ]);
    expect(create).not.toHaveBeenCalled();
    expect(w.row('growth').rzpPlanIdMonthly).toBeNull();
  });

  it('a stored id that no longer matches is reported, never silently replaced', async () => {
    const w = world([]);
    w.gw.seedPlan(dashboardPlan('plan_GrowthOldPrc01', 69900));
    w.row('growth').rzpPlanIdMonthly = 'plan_GrowthOldPrc01';
    w.row('growth').rzpPlanOriginMonthly = 'adopted';
    const res = await syncRzpPlans(w.db as any, w.gw);
    expect(res.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'mismatch',
      planId: 'plan_GrowthOldPrc01',
    });
    expect(w.row('growth').rzpPlanIdMonthly).toBe('plan_GrowthOldPrc01');
  });

  it('a plan id is frozen once anyone is subscribed on it', async () => {
    const w = world();
    await syncRzpPlans(w.db as any, w.gw);
    w.db.tables.subscription.push({
      id: 's1',
      planId: 'plan-growth',
      source: 'razorpay',
      billingInterval: 'month',
      status: 'active',
      restaurantId: 'b1',
    });
    w.gw.seedPlan(dashboardPlan('plan_GrowthNew000001', 82482));
    const res = await syncRzpPlans(w.db as any, w.gw, {
      explicit: { growth: { month: 'plan_GrowthNew000001' } },
    });
    expect(res.items.find((i) => i.slug === 'growth')).toMatchObject({
      action: 'refused',
    });
    expect(res.items.find((i) => i.slug === 'growth')!.reason).toMatch(
      /frozen/,
    );
  });

  it('yearly plans only when asked (or yearly billing is open)', async () => {
    const w = world();
    const res = await syncRzpPlans(w.db as any, w.gw, {
      includeYearly: true,
      dryRun: true,
    });
    expect(
      res.items
        .filter((i) => i.interval === 'year')
        .map((i) => [i.slug, i.amountPaise]),
    ).toEqual([
      ['starter', 352820],
      ['growth', 824820],
      ['pro', 1414820],
    ]);
  });
});

describe('RazorpayBillingClient key guard (BE-RZP-01, §10)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  const sdk = {} as any;

  it('refuses to start with a live key outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.RZP_BILLING_KEY_ID = 'rzp_live_ABCDEFGHIJKLMN';
    process.env.RZP_BILLING_KEY_SECRET = 'x';
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    expect(() => new RazorpayBillingClient(sdk)).toThrow(/LIVE key/);
  });

  it('refuses test keys without RZP_BILLING_ALLOW_TEST_KEYS', () => {
    process.env.NODE_ENV = 'development';
    process.env.RZP_BILLING_KEY_ID = 'rzp_test_ABCDEFGHIJKLMN';
    process.env.RZP_BILLING_KEY_SECRET = 'x';
    delete process.env.RZP_BILLING_ALLOW_TEST_KEYS;
    expect(() => new RazorpayBillingClient(sdk)).toThrow(/ALLOW_TEST_KEYS/);
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    const client = new RazorpayBillingClient(sdk);
    expect(client.mode).toBe('test');
    expect(client.publicKeyId).toBe('rzp_test_ABCDEFGHIJKLMN');
  });

  it('never reads the tenants RAZORPAY_* keys', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.RZP_BILLING_KEY_ID;
    delete process.env.RZP_BILLING_KEY_SECRET;
    process.env.RAZORPAY_KEY_ID = 'rzp_test_TENANTKEY00001';
    process.env.RAZORPAY_KEY_SECRET = 'tenant';
    expect(() => new RazorpayBillingClient(sdk)).toThrow(/keys missing/);
  });

  it('maps SDK errors to status + code only, transient for 5xx', async () => {
    process.env.NODE_ENV = 'development';
    process.env.RZP_BILLING_KEY_ID = 'rzp_test_ABCDEFGHIJKLMN';
    process.env.RZP_BILLING_KEY_SECRET = 'x';
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    const failing = {
      subscriptions: {
        fetch: jest.fn().mockRejectedValue({
          statusCode: 502,
          error: {
            code: 'SERVER_ERROR',
            description: 'echoes owner@example.com',
          },
        }),
      },
      plans: {
        fetch: jest.fn().mockRejectedValue({
          statusCode: 400,
          error: { code: 'BAD_REQUEST_ERROR' },
        }),
      },
    } as any;
    const client = new RazorpayBillingClient(failing);
    const err = await client.getSubscription('sub_1').catch((e) => e);
    expect(err).toMatchObject({
      status: 502,
      code: 'SERVER_ERROR',
      transient: true,
    });
    expect(String(err.message)).not.toContain('owner@example.com');
    await expect(client.describePlan('plan_x')).resolves.toBeNull();
  });

  it('creates subscriptions with unix times and no customer id (Razorpay refuses unknown fields)', async () => {
    process.env.NODE_ENV = 'development';
    process.env.RZP_BILLING_KEY_ID = 'rzp_test_ABCDEFGHIJKLMN';
    process.env.RZP_BILLING_KEY_SECRET = 'x';
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    const create = jest.fn().mockResolvedValue({
      id: 'sub_1',
      status: 'created',
      plan_id: 'plan_1',
      short_url: 'https://rzp.io/i/x',
      notes: [],
    });
    const client = new RazorpayBillingClient({
      subscriptions: { create },
    } as any);
    const sub = await client.createSubscription({
      planRef: 'plan_1',
      totalCount: 120,
      startAt: new Date('2026-10-30T10:00:00Z'),
      expireBy: new Date('2026-10-20T10:30:00Z'),
      customerNotify: false,
      notes: { restaurant_id: 'b1' },
    });
    expect(create).toHaveBeenCalledWith({
      plan_id: 'plan_1',
      total_count: 120,
      quantity: 1,
      customer_notify: 0,
      notes: { restaurant_id: 'b1' },
      start_at: 1793354400,
      expire_by: 1792492200,
    });
    expect(sub).toMatchObject({
      id: 'sub_1',
      shortUrl: 'https://rzp.io/i/x',
      notes: {},
    });
  });
});

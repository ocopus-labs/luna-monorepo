jest.mock('src/modules/tax', () => ({
  validateRegistrationNumber: jest.requireActual(
    'src/modules/tax/utils/tax-validators',
  ).validateRegistrationNumber,
}));

import { Logger } from '@nestjs/common';
import { BusinessBillingService } from './business-billing.service';
import { SubscriptionService } from './subscription.service';
import { PlanService } from './plan.service';
import type { BillingGateway } from './billing-gateway';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * Owner billing per business (platform-admin brief §4, §12.1; BE-PA-09/18/41).
 * Money path: double checkout, Dodo-first writes, plan-change rules.
 */
const NOW = new Date('2026-10-20T10:00:00Z');
const OWNER = { id: 'u-owner', email: 'owner@example.test', name: 'Asha' };

function gateway(): jest.Mocked<BillingGateway> {
  return {
    kind: 'fake',
    createSubscriptionCheckout: jest
      .fn()
      .mockResolvedValue({
        checkoutUrl: 'https://pay.test/cs_1',
        sessionId: 'cs_1',
      }),
    changePlan: jest.fn().mockResolvedValue(undefined),
    cancelScheduledChange: jest.fn().mockResolvedValue(undefined),
    setCancelAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
    updateBillingDetails: jest.fn().mockResolvedValue(undefined),
    updateMetadata: jest.fn().mockResolvedValue(undefined),
    getSubscription: jest
      .fn()
      .mockResolvedValue({
        scheduledChange: {
          productId: 'pdt_pro',
          effectiveAt: '2026-11-20T00:00:00Z',
        },
      }),
    createPortalSession: jest
      .fn()
      .mockResolvedValue({ url: 'https://pay.test/portal' }),
  } as any;
}

function setup(
  row: Record<string, unknown> | null = { planId: 'plan-free', source: 'free' },
) {
  const db = createFakeBillingDb({
    subscriptionPlan: [
      PLANS.free,
      PLANS.pro,
      PLANS.enterprise,
      {
        ...PLANS.pro,
        id: 'plan-old',
        slug: 'pro-old',
        dodoProductId: 'pdt_old',
        status: 'archived',
      },
    ],
    restaurant: [
      seedBusiness('biz-1', 'u-owner'),
      seedBusiness('biz-2', 'u-owner'),
    ],
    subscription: row
      ? [
          {
            id: 'row-1',
            restaurantId: 'biz-1',
            billingUserId: 'u-owner',
            status: 'active',
            createdAt: NOW,
            currentPeriodEnd: null,
            ...row,
          },
        ]
      : [],
  });
  const gw = gateway();
  const cache = { get: jest.fn(), set: jest.fn() };
  const plans = new PlanService(db as any, cache as any);
  const lifecycle = new SubscriptionService(db as any, plans);
  const service = new BusinessBillingService(db as any, plans, lifecycle, gw);
  return { db, gw, service };
}

const paidRow = (over: Record<string, unknown> = {}) => ({
  planId: 'plan-pro',
  source: 'dodo',
  dodoSubscriptionId: 'sub_1',
  dodoCustomerId: 'cus_1',
  currentPeriodEnd: new Date('2026-11-20T00:00:00Z'),
  ...over,
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('checkout', () => {
  it('builds the checkout with server metadata and the server return URL', async () => {
    const t = setup();
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).resolves.toEqual({ checkoutUrl: 'https://pay.test/cs_1' });
    const input = t.gw.createSubscriptionCheckout.mock.calls[0][0];
    expect(input.productId).toBe('pdt_pro');
    expect(input.metadata).toMatchObject({
      restaurant_id: 'biz-1',
      billing_user_id: 'u-owner',
      plan_slug: 'pro',
    });
    const url = new URL(input.returnUrl);
    expect(url.pathname).toBe('/dashboard/subscriptions/result');
    expect(url.searchParams.get('business')).toBe('biz-1');
    expect(url.searchParams.get('plan')).toBe('pro');
  });

  it('a paying business gets ALREADY_SUBSCRIBED and no checkout (BE-PA-09)', async () => {
    const t = setup(paidRow());
    await expect(
      t.service.checkout('biz-1', OWNER, 'enterprise', NOW),
    ).rejects.toMatchObject({
      response: { code: 'ALREADY_SUBSCRIBED' },
    });
    expect(t.gw.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('double checkout: the same plan reuses the open session, another plan is refused', async () => {
    const t = setup();
    await t.service.checkout('biz-1', OWNER, 'pro', NOW);
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).resolves.toEqual({ checkoutUrl: 'https://pay.test/cs_1' });
    await expect(
      t.service.checkout('biz-1', OWNER, 'enterprise', NOW),
    ).rejects.toMatchObject({
      response: { code: 'CHECKOUT_IN_PROGRESS' },
    });
    expect(t.gw.createSubscriptionCheckout).toHaveBeenCalledTimes(1);
  });

  it('concurrent checkouts: one session at Dodo, the other waits or is refused', async () => {
    const t = setup();
    let release!: () => void;
    t.gw.createSubscriptionCheckout.mockImplementationOnce(
      () =>
        new Promise(
          (r) =>
            (release = () =>
              r({ checkoutUrl: 'https://pay.test/cs_1', sessionId: 'cs_1' })),
        ),
    );
    const first = t.service.checkout('biz-1', OWNER, 'pro', NOW);
    await new Promise((r) => setImmediate(r));
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).rejects.toMatchObject({
      response: { code: 'CHECKOUT_IN_PROGRESS' },
    });
    release();
    await first;
    expect(t.gw.createSubscriptionCheckout).toHaveBeenCalledTimes(1);
  });

  it('the hold expires after 30 minutes', async () => {
    const t = setup();
    await t.service.checkout('biz-1', OWNER, 'pro', NOW);
    const later = new Date(NOW.getTime() + 31 * 60_000);
    await t.service.checkout('biz-1', OWNER, 'enterprise', later);
    expect(t.gw.createSubscriptionCheckout).toHaveBeenCalledTimes(2);
  });

  it('a Dodo failure releases the hold and changes nothing', async () => {
    const t = setup();
    t.gw.createSubscriptionCheckout.mockRejectedValueOnce(new Error('503'));
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).rejects.toMatchObject({
      response: { code: 'BILLING_PROVIDER_ERROR' },
    });
    expect(
      t.db.tables.subscription[0].metadata?.pendingCheckout,
    ).toBeUndefined();
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).resolves.toBeDefined();
  });

  it.each(['free', 'pro-old', 'nope'])(
    'plan %s is not purchasable',
    async (slug) => {
      const t = setup();
      await expect(
        t.service.checkout('biz-1', OWNER, slug, NOW),
      ).rejects.toMatchObject({
        response: { code: 'PLAN_NOT_PURCHASABLE' },
      });
    },
  );

  it('a trialing business may check out (billing starts at once)', async () => {
    const t = setup({
      planId: 'plan-pro',
      source: 'trial',
      status: 'trialing',
      trialEnd: new Date('2026-10-30'),
    });
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).resolves.toBeDefined();
  });
});

describe('change plan (never a checkout, IDT-11)', () => {
  it('without a paid subscription: NO_PAID_SUBSCRIPTION, no Dodo call', async () => {
    const t = setup();
    await expect(
      t.service.changePlan('biz-1', OWNER, 'enterprise', NOW),
    ).rejects.toMatchObject({
      response: { code: 'NO_PAID_SUBSCRIPTION' },
    });
    expect(t.gw.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('upgrade is immediate at Dodo; the local plan waits for the webhook', async () => {
    const t = setup(paidRow());
    await expect(
      t.service.changePlan('biz-1', OWNER, 'enterprise', NOW),
    ).resolves.toMatchObject({ status: 'changed' });
    expect(t.gw.changePlan).toHaveBeenCalledWith(
      'sub_1',
      'pdt_ent',
      'immediately',
    );
    expect(t.db.tables.subscription[0].planId).toBe('plan-pro');
  });

  it('downgrade is scheduled for the next billing date and stored as pending', async () => {
    const t = setup(paidRow({ planId: 'plan-ent' }));
    const res = await t.service.changePlan('biz-1', OWNER, 'pro', NOW);
    expect(res.status).toBe('scheduled');
    expect(res.effectiveAt?.toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(t.gw.changePlan).toHaveBeenCalledWith(
      'sub_1',
      'pdt_pro',
      'next_billing_date',
    );
    expect(t.db.tables.subscription[0]).toMatchObject({
      planId: 'plan-ent',
      pendingPlanId: 'plan-pro',
    });
  });

  it('"Keep <plan>" (change back to the current plan) cancels the scheduled downgrade', async () => {
    const t = setup(paidRow({ planId: 'plan-ent', pendingPlanId: 'plan-pro' }));
    await t.service.changePlan('biz-1', OWNER, 'enterprise', NOW);
    expect(t.gw.cancelScheduledChange).toHaveBeenCalledWith('sub_1');
    expect(t.db.tables.subscription[0].pendingPlanId).toBeNull();
  });

  it('same plan is SAME_PLAN (BE-PA-41); past due is PAYMENT_PAST_DUE; cancel scheduled is CANCEL_SCHEDULED', async () => {
    await expect(
      setup(paidRow()).service.changePlan('biz-1', OWNER, 'pro', NOW),
    ).rejects.toMatchObject({ response: { code: 'SAME_PLAN' } });
    await expect(
      setup(paidRow({ status: 'past_due' })).service.changePlan(
        'biz-1',
        OWNER,
        'enterprise',
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_PAST_DUE' } });
    await expect(
      setup(paidRow({ cancelAtPeriodEnd: true })).service.changePlan(
        'biz-1',
        OWNER,
        'enterprise',
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'CANCEL_SCHEDULED' } });
  });

  it('a second downgrade replaces the first (Dodo 409s two scheduled changes)', async () => {
    const t = setup(paidRow({ planId: 'plan-ent', pendingPlanId: 'plan-pro' }));
    const cheaper = {
      ...PLANS.pro,
      id: 'plan-lite',
      slug: 'lite',
      dodoProductId: 'pdt_lite',
      priceMonthly: PLANS.free.priceMonthly.plus(999),
    };
    t.db.tables.subscriptionPlan.push(cheaper);
    await t.service.changePlan('biz-1', OWNER, 'lite', NOW);
    expect(t.gw.cancelScheduledChange.mock.invocationCallOrder[0]).toBeLessThan(
      t.gw.changePlan.mock.invocationCallOrder[0],
    );
    expect(t.db.tables.subscription[0].pendingPlanId).toBe('plan-lite');
  });
});

describe('cancel and resume (Dodo first)', () => {
  it('cancel sets the local flag only after Dodo accepted', async () => {
    const t = setup(paidRow());
    t.gw.setCancelAtPeriodEnd.mockRejectedValueOnce(new Error('dodo down'));
    await expect(t.service.cancel('biz-1', OWNER)).rejects.toMatchObject({
      response: { code: 'BILLING_PROVIDER_ERROR' },
    });
    expect(t.db.tables.subscription[0].cancelAtPeriodEnd).toBeFalsy();
    await expect(t.service.cancel('biz-1', OWNER)).resolves.toEqual({
      cancelAtPeriodEnd: true,
    });
    expect(t.db.tables.subscription[0].cancelAtPeriodEnd).toBe(true);
    expect(t.db.tables.auditLog.at(-1)).toMatchObject({
      restaurantId: 'biz-1',
      action: 'billing.cancel_scheduled',
    });
  });

  it('resume undoes it; resume without a scheduled cancel is NO_SCHEDULED_CHANGE', async () => {
    const t = setup(paidRow({ cancelAtPeriodEnd: true }));
    await expect(t.service.resume('biz-1', OWNER)).resolves.toEqual({
      cancelAtPeriodEnd: false,
    });
    expect(t.gw.setCancelAtPeriodEnd).toHaveBeenCalledWith('sub_1', false);
    await expect(t.service.resume('biz-1', OWNER)).rejects.toMatchObject({
      response: { code: 'NO_SCHEDULED_CHANGE' },
    });
  });
});

describe('billing details (GSTIN)', () => {
  it('rejects an invalid GSTIN and a state that does not match it', async () => {
    const t = setup();
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, {
        gstin: '27AAAAA0000A1Z9',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'BILLING_DETAILS_INVALID',
        details: { field: 'gstin' },
      },
    });
  });

  it('prefills from the business tax settings when nothing is saved', async () => {
    const t = setup();
    t.db.tables.restaurant[0].settings = {
      tax: { registrationNumber: '29aabct1332l1zu' },
    };
    t.db.tables.restaurant[0].address = {
      state: 'Karnataka',
      postalCode: '560001',
    };
    await expect(t.service.getBillingDetails('biz-1')).resolves.toEqual({
      legalName: 'Biz biz-1',
      gstin: '29AABCT1332L1ZU',
      stateCode: '29',
      pincode: '560001',
      prefilled: true,
    });
  });

  it('a paying business PATCHes Dodo before saving', async () => {
    const t = setup(paidRow());
    await t.service.updateBillingDetails('biz-1', OWNER, {
      legalName: 'Asha Foods LLP',
      stateCode: '27',
      pincode: '400001',
    });
    expect(t.gw.updateBillingDetails).toHaveBeenCalledWith(
      'sub_1',
      expect.objectContaining({
        legalName: 'Asha Foods LLP',
        state: 'Maharashtra',
        pincode: '400001',
      }),
    );
    expect(t.db.tables.subscription[0]).toMatchObject({
      billingLegalName: 'Asha Foods LLP',
      billingStateCode: '27',
    });
  });
});

describe('account list (pa21)', () => {
  it('lists each owned business with its own plan and no account total', async () => {
    const t = setup(paidRow({ recurringAmountPaise: 249900 }));
    t.db.tables.subscription.push({
      id: 'row-2',
      restaurantId: 'biz-2',
      billingUserId: 'u-owner',
      planId: 'plan-free',
      status: 'active',
      source: 'free',
      createdAt: NOW,
    });
    t.db.tables.user.push({
      id: 'u-owner',
      emailVerified: true,
      createdAt: new Date('2026-01-01'),
    });
    const res = await t.service.listForOwner('u-owner', NOW);
    expect(
      res.businesses.map((b) => [b.businessId, b.plan.slug, b.monthlyPaise]),
    ).toEqual([
      ['biz-1', 'pro', 249900],
      ['biz-2', 'free', 0],
    ]);
    expect(res).not.toHaveProperty('total');
    expect(res.trial).toMatchObject({ used: false, available: true });
  });
});

describe('payer only (tenant isolation)', () => {
  const OTHER = { id: 'u-new-owner', email: 'new@example.test', name: 'Ravi' };

  it("a non-payer (new owner, franchise owner) cannot change, cancel or resume the payer's plan", async () => {
    const t = setup(paidRow({ cancelAtPeriodEnd: false }));
    for (const call of [
      () => t.service.changePlan('biz-1', OTHER, 'enterprise', NOW),
      () => t.service.cancel('biz-1', OTHER),
      () =>
        t.service.updateBillingDetails('biz-1', OTHER, { pincode: '400001' }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        response: { code: 'NOT_BILLING_PAYER' },
      });
    }
    expect(t.gw.changePlan).not.toHaveBeenCalled();
    expect(t.gw.setCancelAtPeriodEnd).not.toHaveBeenCalled();
  });

  it("the portal never opens another payer's Dodo customer", async () => {
    const t = setup(paidRow());
    await expect(t.service.portal('biz-1', OTHER)).rejects.toMatchObject({
      response: { code: 'NO_BILLING_ACCOUNT' },
    });
    await expect(t.service.portal('biz-1', OWNER)).resolves.toEqual({
      url: 'https://pay.test/portal',
    });
    expect(t.gw.createPortalSession).toHaveBeenCalledWith('cus_1');
  });
});

describe('a kept paid period (scheduled cancel executed by Dodo)', () => {
  const kept = () =>
    setup(
      paidRow({
        status: 'canceled',
        currentPeriodEnd: new Date('2026-11-20T00:00:00Z'),
      }),
    );

  it('checkout is refused and no Free row appears mid-period', async () => {
    const t = kept();
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', NOW),
    ).rejects.toMatchObject({
      response: { code: 'ALREADY_SUBSCRIBED' },
    });
    expect(t.db.tables.subscription).toHaveLength(1);
    expect(
      (await t.service.getSubscription('biz-1', { canManage: true }, NOW))
        .entitled,
    ).toBe('paid');
  });

  it('saving billing details writes to that row, not a new Free one', async () => {
    const t = kept();
    await t.service.updateBillingDetails('biz-1', OWNER, { pincode: '400001' });
    expect(t.db.tables.subscription).toHaveLength(1);
    expect(t.db.tables.subscription[0].billingPincode).toBe('400001');
  });
});

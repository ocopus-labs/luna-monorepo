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

// The Dodo checkout path (BILLING_GATEWAY=dodo); Razorpay is the default and
// has its own suites (razorpay/*.spec.ts).
const previousGateway = process.env.BILLING_GATEWAY;
beforeAll(() => {
  process.env.BILLING_GATEWAY = 'dodo';
});
afterAll(() => {
  if (previousGateway === undefined) delete process.env.BILLING_GATEWAY;
  else process.env.BILLING_GATEWAY = previousGateway;
});

/**
 * Owner billing per business (platform-admin brief §4, §12.1; BE-PA-09/18/41).
 * Money path: double checkout, Dodo-first writes, plan-change rules.
 */
const NOW = new Date('2026-10-20T10:00:00Z');
const OWNER = { id: 'u-owner', email: 'owner@example.test', name: 'Asha' };

function gateway(): jest.Mocked<BillingGateway> {
  return {
    kind: 'fake',
    createSubscriptionCheckout: jest.fn().mockResolvedValue({
      checkoutUrl: 'https://pay.test/cs_1',
      sessionId: 'cs_1',
    }),
    changePlan: jest.fn().mockResolvedValue(undefined),
    cancelScheduledChange: jest.fn().mockResolvedValue(undefined),
    setCancelAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
    updateBillingDetails: jest.fn().mockResolvedValue(undefined),
    updateMetadata: jest.fn().mockResolvedValue(undefined),
    getSubscription: jest.fn().mockResolvedValue({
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
    business: [
      seedBusiness('biz-1', 'u-owner'),
      seedBusiness('biz-2', 'u-owner'),
    ],
    subscription: row
      ? [
          {
            id: 'row-1',
            businessId: 'biz-1',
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
  const service = new BusinessBillingService(
    db as any,
    plans,
    lifecycle,
    gw,
    {} as any,
  );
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
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
    ).resolves.toEqual({
      gateway: 'dodo',
      checkoutUrl: 'https://pay.test/cs_1',
      razorpay: null,
    });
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
      t.service.checkout('biz-1', OWNER, 'enterprise', 'month', NOW),
    ).rejects.toMatchObject({
      response: { code: 'ALREADY_SUBSCRIBED' },
    });
    expect(t.gw.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('double checkout: the same plan reuses the open session, another plan is refused', async () => {
    const t = setup();
    await t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW);
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
    ).resolves.toEqual({
      gateway: 'dodo',
      checkoutUrl: 'https://pay.test/cs_1',
      razorpay: null,
    });
    await expect(
      t.service.checkout('biz-1', OWNER, 'enterprise', 'month', NOW),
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
    const first = t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW);
    await new Promise((r) => setImmediate(r));
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
    ).rejects.toMatchObject({
      response: { code: 'CHECKOUT_IN_PROGRESS' },
    });
    release();
    await first;
    expect(t.gw.createSubscriptionCheckout).toHaveBeenCalledTimes(1);
  });

  it('the hold expires after 30 minutes', async () => {
    const t = setup();
    await t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW);
    const later = new Date(NOW.getTime() + 31 * 60_000);
    await t.service.checkout('biz-1', OWNER, 'enterprise', 'month', later);
    expect(t.gw.createSubscriptionCheckout).toHaveBeenCalledTimes(2);
  });

  it('a Dodo failure releases the hold and changes nothing', async () => {
    const t = setup();
    t.gw.createSubscriptionCheckout.mockRejectedValueOnce(new Error('503'));
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
    ).rejects.toMatchObject({
      response: { code: 'BILLING_PROVIDER_ERROR' },
    });
    expect(
      t.db.tables.subscription[0].metadata?.pendingCheckout,
    ).toBeUndefined();
    await expect(
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
    ).resolves.toBeDefined();
  });

  it.each(['free', 'pro-old', 'nope'])(
    'plan %s is not purchasable',
    async (slug) => {
      const t = setup();
      await expect(
        t.service.checkout('biz-1', OWNER, slug, 'month', NOW),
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
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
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
      businessId: 'biz-1',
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
        stateCode: '27',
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
    t.db.tables.business[0].settings = {
      tax: { registrationNumber: '29aabct1332l1zu' },
    };
    t.db.tables.business[0].address = {
      state: 'Karnataka',
      postalCode: '560001',
    };
    await expect(t.service.getBillingDetails('biz-1')).resolves.toEqual({
      legalName: 'Biz biz-1',
      gstin: '29AABCT1332L1ZU',
      stateCode: '29',
      addressLine1: null,
      city: null,
      pincode: '560001',
      prefilled: true,
    });
  });

  it('prefills the legal name from tax settings, not the trade name (CQ-28)', async () => {
    const t = setup();
    t.db.tables.business[0].settings = {
      tax: { legalName: '  Tandoor Tales Hospitality LLP ' },
    };
    await expect(t.service.getBillingDetails('biz-1')).resolves.toMatchObject({
      legalName: 'Tandoor Tales Hospitality LLP',
      prefilled: true,
    });
    t.db.tables.business[0].settings = { tax: { legalName: '   ' } };
    await expect(t.service.getBillingDetails('biz-1')).resolves.toMatchObject({
      legalName: 'Biz biz-1',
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
      businessId: 'biz-2',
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
        t.service.updateBillingDetails('biz-1', OTHER, {
          stateCode: '27',
          pincode: '400001',
        }),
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
      t.service.checkout('biz-1', OWNER, 'pro', 'month', NOW),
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
    await t.service.updateBillingDetails(
      'biz-1',
      OWNER,
      { stateCode: '27', pincode: '400001' },
      NOW,
    );
    expect(t.db.tables.subscription).toHaveLength(1);
    expect(t.db.tables.subscription[0].billingPincode).toBe('400001');
  });
});

describe('billing details hardening (BE-INV-12)', () => {
  const invalid = (field: string, message?: string) => ({
    response: {
      code: 'BILLING_DETAILS_INVALID',
      details: { field },
      ...(message ? { message } : {}),
    },
  });

  it('requires the state, even without a GSTIN', async () => {
    const t = setup();
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, { stateCode: '' }),
    ).rejects.toMatchObject(invalid('stateCode'));
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, { stateCode: '99' }),
    ).rejects.toMatchObject(invalid('stateCode'));
  });

  it('names the GSTIN state when the chosen state differs', async () => {
    const t = setup();
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, {
        gstin: '29AAACO1234A1Z2',
        stateCode: '27',
        addressLine1: '1 MG Road',
        city: 'Bengaluru',
      }),
    ).rejects.toMatchObject(
      invalid(
        'stateCode',
        'Your GSTIN is registered in Karnataka; choose Karnataka.',
      ),
    );
  });

  it('with a GSTIN (B2B) the address line and city are required', async () => {
    const t = setup();
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, {
        gstin: '29AAACO1234A1Z2',
        stateCode: '29',
      }),
    ).rejects.toMatchObject(invalid('addressLine1'));
    await expect(
      t.service.updateBillingDetails('biz-1', OWNER, {
        gstin: '29AAACO1234A1Z2',
        stateCode: '29',
        addressLine1: '1 MG Road',
      }),
    ).rejects.toMatchObject(invalid('city'));
  });

  it('B2C: no GSTIN, just the state, saves; the address is encrypted at rest', async () => {
    const prev = process.env.FIELD_ENCRYPTION_KEY;
    process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
    try {
      const t = setup();
      await expect(
        t.service.updateBillingDetails('biz-1', OWNER, {
          stateCode: '27',
          addressLine1: '12 Hill Road',
          city: 'Mumbai',
        }),
      ).resolves.toMatchObject({
        gstin: null,
        stateCode: '27',
        addressLine1: '12 Hill Road',
        city: 'Mumbai',
        prefilled: false,
      });
      const row = t.db.tables.subscription[0];
      expect(row.billingAddressLine1).not.toBe('12 Hill Road');
      expect(row.billingCity).toBe('Mumbai');
      await expect(t.service.getBillingDetails('biz-1')).resolves.toMatchObject(
        {
          addressLine1: '12 Hill Road',
        },
      );
    } finally {
      if (prev === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
      else process.env.FIELD_ENCRYPTION_KEY = prev;
    }
  });
});

describe('invoice list (BE-INV-09)', () => {
  it('labels Dodo rows and attaches our invoice and credit notes, scoped to the business', async () => {
    const t = setup();
    const doc = (over: Record<string, unknown>) => ({
      id: 'd',
      kind: 'invoice',
      number: 'OC/26-27/000001',
      issuedAt: NOW,
      supplyFrom: null,
      supplyTo: null,
      description: 'ocopus Pro plan, monthly',
      taxablePaise: 69_900,
      cgstPaise: 6_291,
      sgstPaise: 6_291,
      igstPaise: 0,
      totalPaise: 82_482,
      currency: 'INR',
      ...over,
    });
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'pay-ours',
        status: 'succeeded',
        paidAt: NOW,
        createdAt: NOW,
        amountPaise: 82_482,
        taxPaise: 12_582,
        refundedPaise: 1_000,
        currency: 'INR',
        gateway: 'fake',
        invoiceUrl: null,
        platformInvoices: [
          doc({ id: 'inv-1' }),
          doc({
            id: 'cn-1',
            kind: 'credit_note',
            number: 'OCCN/26-27/00001',
            taxablePaise: 847,
            cgstPaise: 77,
            sgstPaise: 76,
            totalPaise: 1_000,
          }),
        ],
      },
      {
        id: 'pay-dodo',
        status: 'succeeded',
        paidAt: NOW,
        createdAt: NOW,
        amountPaise: 294_882,
        taxPaise: 44_982,
        refundedPaise: 0,
        currency: 'INR',
        gateway: 'dodo',
        invoiceUrl: 'https://dodo.test/inv/1',
        platformInvoices: [],
      },
    ]);
    (t.db as any).subscriptionPayment.findMany = findMany;
    const page = await t.service.listInvoices('biz-1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'biz-1' },
        include: {
          platformInvoices: expect.objectContaining({
            where: { businessId: 'biz-1' },
          }),
        },
      }),
    );
    expect(page.invoices[0]).toMatchObject({
      issuer: 'ocopus',
      invoiceUrl: null,
      document: { id: 'inv-1', number: 'OC/26-27/000001', taxPaise: 12_582 },
      creditNotes: [
        { id: 'cn-1', kind: 'credit_note', totalPaise: 1_000, taxPaise: 153 },
      ],
    });
    expect(page.invoices[1]).toMatchObject({
      issuer: 'dodo',
      invoiceUrl: 'https://dodo.test/inv/1',
      document: null,
      creditNotes: [],
    });
  });
});

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AdminService,
  changedPlanFields,
  maskedOrderCustomer,
  redactWebhookPayload,
} from './admin.service';
import { streamCsv } from 'src/lib/common/utils/csv-stream.util';

// ML-1: the ownership transfer re-stamps HQ's history window by raw SQL;
// these specs' hand-built tx has no `$executeRaw` (it has its own specs).
jest.mock('src/lib/franchise/visible-from', () => ({
  restampVisibleFrom: jest.fn().mockResolvedValue(0),
}));

/**
 * Admin console phase B (platform-admin brief §6, §8, §12.2): plan
 * versioning (D22, BE-PA-26), PII masking and audited reveals (D19,
 * BE-PA-21), user deletion (BE-PA-24) and streamed exports (BE-PA-30).
 */

const CTX = { adminId: 'u-admin', ipAddress: '10.0.0.1', userAgent: 'jest' };

const pro = {
  id: 'plan-pro',
  name: 'PRO',
  slug: 'pro',
  displayName: 'Pro',
  description: null,
  priceMonthly: new Prisma.Decimal(2499),
  priceYearly: null,
  currency: 'INR',
  dodoProductId: 'pdt_pro',
  maxTeamMembers: 15,
  maxOrdersPerMonth: -1,
  maxDevices: -1,
  campaignEmailsPerPeriod: 2000,
  includedCreditsPaise: 0,
  features: {},
  isPublic: true,
  sortOrder: 1,
  status: 'active',
  version: 1,
  supersedesPlanId: null,
};

function service(over: Record<string, any> = {}) {
  const tx: any = {
    subscriptionPlan: {
      create: jest.fn(async ({ data }: any) => ({
        id: 'plan-pro-v2',
        ...data,
      })),
      update: jest.fn(async ({ data }: any) => ({ ...pro, ...data })),
    },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    twoFactor: { deleteMany: jest.fn() },
    account: { deleteMany: jest.fn() },
    businessUser: {
      deleteMany: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
    user: {
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ email: 'Ravi@Example.test' }),
    },
    business: {
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    franchiseInvite: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    subscription: {
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({}),
    },
    teamInvitation: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    verification: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    apiKey: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    deviceToken: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    franchiseUser: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma: any = {
    subscriptionPlan: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'plan-pro' || where.slug === 'pro'
          ? pro
          : where.id === 'plan-pro-v2'
            ? {
                ...pro,
                id: 'plan-pro-v2',
                slug: 'pro-v2',
                version: 2,
                supersedesPlanId: 'plan-pro',
              }
            : null,
      ),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    subscription: { count: jest.fn().mockResolvedValue(0) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    order: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    user: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    business: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    ...over,
  };
  const gateway = {
    describeProduct: jest.fn(async (id: string) =>
      id.includes('missing')
        ? null
        : {
            productId: id,
            pricePaise: id.includes('priced') ? 249900 : null,
            currency: id.includes('usd') ? 'USD' : 'INR',
            recurring: !id.includes('onetime'),
            interval: id.includes('yearly')
              ? 'year'
              : id.includes('quarterly')
                ? null
                : 'month',
          },
    ),
    setCancelAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
  };
  const cache = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const svc = new AdminService(
    prisma,
    cache as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    gateway as never,
    {} as never,
  );
  return { svc, prisma, tx, gateway };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('plan versioning (D22)', () => {
  it('changedPlanFields compares decimals by value', () => {
    expect(
      changedPlanFields(pro as never, {
        priceMonthly: 2499,
        displayName: 'Pro',
      }),
    ).toEqual([]);
    expect(changedPlanFields(pro as never, { priceMonthly: 2999 })).toEqual([
      'priceMonthly',
    ]);
    expect(
      changedPlanFields(pro as never, { maxTeamMembers: 20, isPublic: true }),
    ).toEqual(['maxTeamMembers']);
  });

  it('a plan with subscribers refuses price, product and limit edits (PLAN_FROZEN)', async () => {
    const t = service();
    t.prisma.subscription.count.mockResolvedValue(3);
    await expect(
      t.svc.updatePlan(
        'plan-pro',
        { priceMonthly: 2999, maxTeamMembers: 20 } as never,
        CTX,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_FROZEN',
        details: { fields: ['priceMonthly', 'maxTeamMembers'] },
      },
    });
    expect(t.tx.subscriptionPlan.update).not.toHaveBeenCalled();
  });

  it('pricing v3: maxDevices is frozen like seats; campaign emails and credits are not (D22)', async () => {
    const t = service();
    t.prisma.subscription.count.mockResolvedValue(3);
    await expect(
      t.svc.updatePlan('plan-pro', { maxDevices: 3 } as never, CTX),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_FROZEN', details: { fields: ['maxDevices'] } },
    });
    await t.svc.updatePlan(
      'plan-pro',
      { campaignEmailsPerPeriod: 5000, includedCreditsPaise: 10000 } as never,
      CTX,
    );
    expect(t.tx.subscriptionPlan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          campaignEmailsPerPeriod: 5000,
          includedCreditsPaise: 10000,
        }),
      }),
    );
  });

  it('createPlanVersion carries maxDevices (or the new value)', async () => {
    const t = service();
    await t.svc.createPlanVersion(
      'plan-pro',
      { dodoProductId: 'pdt_pro_v2', maxDevices: 10, reason: 'Device cap' },
      CTX,
    );
    expect(t.tx.subscriptionPlan.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        maxDevices: 10,
        campaignEmailsPerPeriod: 2000,
      }),
    });
    const created = t.tx.subscriptionPlan.create.mock.calls[0][0].data;
    expect(created).not.toHaveProperty('maxLocations');
  });

  it('scheduled subscribers count too', async () => {
    const t = service();
    t.prisma.subscription.count
      .mockResolvedValueOnce(0) // live
      .mockResolvedValueOnce(1); // scheduled (pending_plan_id)
    await expect(
      t.svc.updatePlan('plan-pro', { dodoProductId: 'pdt_new' } as never, CTX),
    ).rejects.toMatchObject({ response: { code: 'PLAN_FROZEN' } });
  });

  it('name and description stay editable on a plan with subscribers', async () => {
    const t = service();
    t.prisma.subscription.count.mockResolvedValue(3);
    await t.svc.updatePlan(
      'plan-pro',
      { displayName: 'Pro (new name)' } as never,
      CTX,
    );
    expect(t.tx.subscriptionPlan.update).toHaveBeenCalled();
  });

  it('a plan nobody is on can change price; a new product is checked at Dodo', async () => {
    const t = service();
    await expect(
      t.svc.updatePlan(
        'plan-pro',
        { dodoProductId: 'pdt_missing' } as never,
        CTX,
      ),
    ).rejects.toMatchObject({ response: { code: 'PLAN_PRODUCT_INVALID' } });
    await t.svc.updatePlan(
      'plan-pro',
      { priceMonthly: 1999, dodoProductId: 'pdt_new' } as never,
      CTX,
    );
    expect(t.gateway.describeProduct).toHaveBeenCalledWith('pdt_new');
    expect(t.tx.subscriptionPlan.update).toHaveBeenCalled();
  });

  it('createPlanVersion: new slug and product, supersedes the old, old goes private; audited with reason', async () => {
    const t = service();
    await t.svc.createPlanVersion(
      'plan-pro',
      {
        priceMonthly: 2999,
        dodoProductId: 'pdt_pro_v2',
        reason: 'New price from Nov',
      },
      CTX,
    );
    expect(t.tx.subscriptionPlan.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        slug: 'pro-v2',
        name: 'PRO_V2',
        version: 2,
        supersedesPlanId: 'plan-pro',
        dodoProductId: 'pdt_pro_v2',
        priceMonthly: 2999,
        maxTeamMembers: 15,
        isPublic: true,
      }),
    });
    expect(t.tx.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-pro' },
      data: { isPublic: false },
    });
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.plan.version_create',
        reason: 'New price from Nov',
      }),
    });
  });

  it('a version needs a product Dodo knows and nobody else uses', async () => {
    const missing = service();
    await expect(
      missing.svc.createPlanVersion(
        'plan-pro',
        { dodoProductId: 'pdt_missing', reason: 'x-ray' },
        CTX,
      ),
    ).rejects.toMatchObject({ response: { code: 'PLAN_PRODUCT_INVALID' } });
    const taken = service();
    taken.prisma.subscriptionPlan.findFirst.mockResolvedValueOnce({
      slug: 'enterprise',
    });
    await expect(
      taken.svc.createPlanVersion(
        'plan-pro',
        { dodoProductId: 'pdt_ent', reason: 'x-ray' },
        CTX,
      ),
    ).rejects.toMatchObject({ response: { code: 'PLAN_PRODUCT_INVALID' } });
    expect(taken.tx.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it('Free and the trial plan cannot be archived', async () => {
    const t = service();
    t.prisma.subscriptionPlan.findUnique.mockResolvedValueOnce({
      ...pro,
      id: 'plan-free',
      slug: 'free',
    });
    await expect(t.svc.archivePlan('plan-free', CTX)).rejects.toMatchObject({
      response: { code: 'PLAN_PROTECTED' },
    });
    await expect(t.svc.archivePlan('plan-pro', CTX)).rejects.toMatchObject({
      response: { code: 'PLAN_PROTECTED' },
    });
  });
});

describe('PII in admin (D19, BE-PA-21)', () => {
  it('order rows show an initial and a masked phone, never the address, email or token', () => {
    expect(
      maskedOrderCustomer(
        {
          name: 'priya sharma',
          phone: '+91 98765 43210',
          email: 'p@x.test',
          trackingToken: 'secret',
        },
        '12 MG Road',
      ),
    ).toEqual({
      initial: 'P.',
      phoneMasked: '•••• 3210',
      hasEmail: true,
      hasDeliveryAddress: true,
    });
    expect(maskedOrderCustomer({}, null)).toEqual({
      initial: null,
      phoneMasked: null,
      hasEmail: false,
      hasDeliveryAddress: false,
    });
  });

  it('the orders tab never returns customerInfo or the tracking token', async () => {
    const t = service();
    t.prisma.order.findMany.mockResolvedValue([
      {
        id: 'o-1',
        orderNumber: 'A-1',
        pricing: { total: 540 },
        customerInfo: {
          name: 'Ravi',
          phone: '9876543210',
          trackingToken: 'tok',
        },
        deliveryAddress: '12 MG Road',
        payments: [],
        staff: null,
      },
    ]);
    t.prisma.order.count.mockResolvedValue(1);
    const page = await t.svc.adminGetBusinessOrders('biz-1', CTX);
    const json = JSON.stringify(page.data);
    expect(json).not.toContain('tok');
    expect(json).not.toContain('MG Road');
    expect(json).not.toContain('9876543210');
    expect(page.data[0]).toMatchObject({
      total: '540.00',
      customer: { initial: 'R.' },
    });
    expect(t.prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.read.orders',
        businessId: 'biz-1',
      }),
    });
  });

  it('a reveal returns the snapshot for that response only and is audited with the reason', async () => {
    const t = service();
    t.prisma.order.findFirst.mockResolvedValue({
      id: 'o-1',
      customerInfo: {
        name: 'Ravi',
        phone: '9876543210',
        email: null,
        trackingToken: 'tok',
      },
      deliveryAddress: '12 MG Road',
    });
    const r = await t.svc.revealOrderCustomer(
      'biz-1',
      'o-1',
      'Owner disputes a delivery',
      CTX,
    );
    expect(r).toEqual({
      orderId: 'o-1',
      name: 'Ravi',
      phone: '9876543210',
      email: null,
      deliveryAddress: '12 MG Road',
    });
    expect(t.prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o-1', businessId: 'biz-1' } }),
    );
    const audit = t.prisma.platformAuditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'admin.reveal.order_customer',
      reason: 'Owner disputes a delivery',
      after: { fields: ['name', 'phone', 'deliveryAddress'] },
    });
    // The audit row itself holds no PII.
    expect(JSON.stringify(audit)).not.toContain('9876543210');
  });

  it('webhook payloads are redacted of customer, card and tax details', () => {
    expect(
      redactWebhookPayload({
        type: 'payment.succeeded',
        data: {
          payment_id: 'pay_1',
          customer: { customer_id: 'cus_1', email: 'a@b.test', name: 'Asha' },
          billing: { city: 'Pune' },
          card_last_four: '4242',
          tax_id: '27AAAAA0000A1Z5',
          total_amount: 294882,
        },
      }),
    ).toEqual({
      type: 'payment.succeeded',
      data: {
        payment_id: 'pay_1',
        customer: {
          customer_id: 'cus_1',
          email: '[redacted]',
          name: '[redacted]',
        },
        billing: '[redacted]',
        card_last_four: '[redacted]',
        tax_id: '[redacted]',
        total_amount: 294882,
      },
    });
  });
});

describe('delete user (BE-PA-24)', () => {
  it('refused while the user owns businesses or pays for a plan', async () => {
    const owner = service();
    owner.prisma.user.findUnique.mockResolvedValue({
      id: 'u',
      role: 'user',
      _count: { ownedRestaurants: 2 },
    });
    await expect(owner.svc.adminDeleteUser('u', CTX)).rejects.toMatchObject({
      response: {
        code: 'USER_DELETE_BLOCKED',
        details: { ownedBusinesses: 2 },
      },
    });
    const payer = service();
    payer.prisma.user.findUnique.mockResolvedValue({
      id: 'u',
      role: 'user',
      _count: { ownedRestaurants: 0 },
    });
    payer.prisma.subscription.count.mockResolvedValue(1);
    await expect(payer.svc.adminDeleteUser('u', CTX)).rejects.toMatchObject({
      response: {
        code: 'USER_DELETE_BLOCKED',
        details: { paidSubscriptions: 1 },
      },
    });
    expect(payer.tx.user.update).not.toHaveBeenCalled();
  });

  it('otherwise anonymises (no hard delete) and audits by id only', async () => {
    const t = service();
    t.prisma.user.findUnique.mockResolvedValue({
      id: 'u-9',
      role: 'user',
      _count: { ownedRestaurants: 0 },
    });
    await t.svc.adminDeleteUser('u-9', CTX);
    expect(t.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-9' },
      data: expect.objectContaining({
        email: 'deleted+u-9@deleted.invalid',
        name: null,
        banned: true,
      }),
    });
    expect(t.tx.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-9' },
    });
    // The DSR steps: invitations to the address cancelled and redacted, API
    // keys off, push tokens and franchise membership gone.
    expect(t.tx.teamInvitation.updateMany).toHaveBeenCalledWith({
      where: { email: 'ravi@example.test', status: 'pending' },
      data: expect.objectContaining({ status: 'cancelled' }),
    });
    expect(t.tx.apiKey.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-9' },
      data: { isActive: false },
    });
    expect(t.tx.deviceToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-9' },
    });
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.user.delete',
        targetId: 'u-9',
        after: { anonymised: true },
      }),
    });
  });
});

describe('streamed exports (BE-PA-30)', () => {
  function sink() {
    const chunks: string[] = [];
    const headers: Record<string, string> = {};
    return {
      chunks,
      headers,
      setHeader: (k: string, v: string) => void (headers[k] = v),
      write: (c: string) => (chunks.push(c), true),
      end: jest.fn(),
    };
  }
  const source = (n: number) => async (cursor: number | null, take: number) => {
    const start = cursor ?? 0;
    const rows = Array.from(
      { length: Math.max(0, Math.min(take, n - start)) },
      (_, i) => [`row ${start + i}`, '=SUM(A1)'],
    );
    return { rows, next: start + rows.length < n ? start + rows.length : null };
  };

  it('pages past 100 rows (the old silent clamp) in batches', async () => {
    const s = sink();
    const r = await streamCsv(s, {
      filename: 'users-2026-10-20.csv',
      headers: ['Name', 'Formula'],
      batch: source(1234),
      batchSize: 500,
    });
    expect(r).toEqual({ rows: 1234, truncated: false });
    const lines = s.chunks.join('').trim().split('\n');
    expect(lines).toHaveLength(1235);
    expect(lines[1]).toBe("row 0,'=SUM(A1)");
    expect(s.headers['Content-Disposition']).toContain('users-2026-10-20.csv');
    expect(s.end).toHaveBeenCalled();
  });

  it('stops at the cap and says so in a trailer row', async () => {
    const s = sink();
    const r = await streamCsv(s, {
      filename: 'x.csv',
      headers: ['Name', 'Formula'],
      batch: source(120),
      cap: 100,
      batchSize: 30,
    });
    expect(r).toEqual({ rows: 100, truncated: true });
    expect(s.chunks.join('')).toContain(
      '# truncated: the export stops at 100 rows',
    );
  });

  it('exactly at the cap is not truncated', async () => {
    const s = sink();
    await expect(
      streamCsv(s, {
        filename: 'x.csv',
        headers: ['a'],
        batch: source(100),
        cap: 100,
        batchSize: 50,
      }),
    ).resolves.toEqual({ rows: 100, truncated: false });
  });
});

describe('Dodo product must match the plan (money-path review)', () => {
  it.each([
    ['pdt_priced_onetime', 'recurring'],
    ['pdt_priced_usd', 'currency'],
    ['pdt_priced', 'price'],
  ])(
    'refuses %s (%s mismatch) on a new version priced 2999',
    async (id, mismatch) => {
      const t = service();
      await expect(
        t.svc.createPlanVersion(
          'plan-pro',
          { priceMonthly: 2999, dodoProductId: id, reason: 'x-ray' },
          CTX,
        ),
      ).rejects.toMatchObject({
        response: { code: 'PLAN_PRODUCT_INVALID', details: { mismatch } },
      });
      expect(t.tx.subscriptionPlan.create).not.toHaveBeenCalled();
    },
  );

  it('accepts a product at the same price (2499 = 249900 paise)', async () => {
    const t = service();
    await t.svc.createPlanVersion(
      'plan-pro',
      { dodoProductId: 'pdt_priced_v2', reason: 'new product' },
      CTX,
    );
    expect(t.tx.subscriptionPlan.create).toHaveBeenCalled();
  });

  it('a price edit on an unused plan re-checks its current product', async () => {
    const t = service();
    t.prisma.subscriptionPlan.findUnique.mockImplementation(async () => ({
      ...pro,
      dodoProductId: 'pdt_priced',
    }));
    await expect(
      t.svc.updatePlan('plan-pro', { priceMonthly: 1999 } as never, CTX),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_PRODUCT_INVALID',
        details: { mismatch: 'price' },
      },
    });
  });

  it('refuses a yearly Dodo product as a plan’s (monthly) product (BE-PA-37)', async () => {
    const t = service();
    await expect(
      t.svc.createPlanVersion(
        'plan-pro',
        { dodoProductId: 'pdt_yearly', reason: 'yearly by mistake' },
        CTX,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_PRODUCT_INVALID',
        details: { mismatch: 'interval' },
      },
    });
  });

  it('refuses a product that bills every 3 months (no monthly interval reported)', async () => {
    const t = service();
    await expect(
      t.svc.createPlanVersion(
        'plan-pro',
        { dodoProductId: 'pdt_quarterly', reason: 'quarterly by mistake' },
        CTX,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_PRODUCT_INVALID',
        details: { mismatch: 'interval' },
      },
    });
  });

  it('a version with a lower monthly price drops a yearly price that no longer fits', async () => {
    const t = service();
    t.prisma.subscriptionPlan.findUnique.mockImplementation(
      async ({ where }: any) =>
        where.id === 'plan-pro'
          ? { ...pro, priceYearly: new Prisma.Decimal(24990) }
          : null,
    );
    await t.svc
      .createPlanVersion(
        'plan-pro',
        { priceMonthly: 1999, dodoProductId: 'pdt_new', reason: 'cheaper' },
        CTX,
      )
      // The re-read after create isn't mocked; only the create matters here.
      .catch(() => undefined);
    // 24,990 > 12 × 1,999 = 23,988: the version starts without a yearly price.
    expect(
      t.tx.subscriptionPlan.create.mock.calls[0][0].data.priceYearly,
    ).toBeNull();
  });

  it.each([
    [0, 'zero'],
    [-1, 'negative'],
    [2499 * 12 + 0.01, 'more than twelve months'],
  ])(
    'refuses a yearly price of %p (%s) on an unused plan (BE-PA-37)',
    async (yearly) => {
      const t = service();
      await expect(
        t.svc.updatePlan('plan-pro', { priceYearly: yearly } as never, CTX),
      ).rejects.toMatchObject({
        response: { code: 'PLAN_YEARLY_PRICE_INVALID' },
      });
      expect(t.tx.subscriptionPlan.update).not.toHaveBeenCalled();
    },
  );

  it('accepts a yearly price up to twelve months', async () => {
    const t = service();
    await t.svc.updatePlan('plan-pro', { priceYearly: 24990 } as never, CTX);
    expect(t.tx.subscriptionPlan.update).toHaveBeenCalled();
  });

  it('a new version keeps the yearly price', async () => {
    const t = service();
    t.prisma.subscriptionPlan.findUnique.mockImplementation(
      async ({ where }: any) =>
        where.id === 'plan-pro'
          ? { ...pro, priceYearly: new Prisma.Decimal(24990) }
          : null,
    );
    await t.svc
      .createPlanVersion(
        'plan-pro',
        { dodoProductId: 'pdt_new', reason: 'v2' },
        CTX,
      )
      .catch(() => undefined);
    expect(
      t.tx.subscriptionPlan.create.mock.calls[0][0].data.priceYearly,
    ).toEqual(new Prisma.Decimal(24990));
  });
});

describe('ownership transfer is Dodo first (§3.6, money-path review)', () => {
  function transferWorld(live: Record<string, unknown> | null) {
    const t = service({
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'b-1', ownerId: 'u-old' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      subscription: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(live),
      },
    });
    t.prisma.user.findUnique.mockResolvedValue({
      id: 'u-new',
      banned: false,
      email: 'new@example.test',
      deletionRequestedAt: null,
      role: 'user',
    });
    (t.svc as any).subscriptionService = { handleOwnershipTransfer: jest.fn() };
    (t.svc as any).notices = {
      notifyNewOwner: jest.fn().mockResolvedValue(undefined),
    };
    return t;
  }

  it("sets the old payer's plan to cancel at Dodo before moving the business", async () => {
    const t = transferWorld({
      id: 'row-1',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      billingUserId: 'u-old',
      cancelAtPeriodEnd: false,
    });
    await t.svc.adminTransferOwnership('b-1', 'u-new', CTX, 'Sold the cafe');
    expect((t.svc as any).gateway.setCancelAtPeriodEnd).toHaveBeenCalledWith(
      'sub_1',
      true,
    );
    expect(t.tx.subscription.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { cancelAtPeriodEnd: true },
    });
    expect(t.tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.business.transfer_ownership',
        reason: 'Sold the cafe',
        after: { ownerId: 'u-new', oldPayerCancelScheduled: true },
      }),
    });
  });

  it('a Dodo failure transfers nothing', async () => {
    const t = transferWorld({
      id: 'row-1',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      billingUserId: 'u-old',
      cancelAtPeriodEnd: false,
    });
    (t.svc as any).gateway.setCancelAtPeriodEnd.mockRejectedValueOnce(
      new Error('503'),
    );
    await expect(
      t.svc.adminTransferOwnership('b-1', 'u-new', CTX, 'Sold the cafe'),
    ).rejects.toMatchObject({ response: { code: 'BILLING_PROVIDER_ERROR' } });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  // CH-4c (CH-4a review nit): the new-owner notice runs after the commit;
  // its failure is logged and never undoes or fails the transfer.
  it('CH-4c: a rejecting new-owner notice still transfers, with a warning', async () => {
    const t = transferWorld(null);
    (t.svc as any).notices.notifyNewOwner.mockRejectedValueOnce(
      new Error('smtp down'),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(
      t.svc.adminTransferOwnership('b-1', 'u-new', CTX, 'Sold the cafe'),
    ).resolves.toEqual({ message: 'Ownership transferred successfully' });
    expect((t.svc as any).notices.notifyNewOwner).toHaveBeenCalledWith(
      'b-1',
      'u-new',
    );
    expect(t.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(t.prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      (t.svc as any).notices.notifyNewOwner.mock.invocationCallOrder[0],
    );
    expect(warn).toHaveBeenCalledWith(
      'Ownership transfer of b-1: new-owner notice failed: smtp down',
    );
    warn.mockRestore();
  });
});

describe('redaction of PII in admin payloads (D19)', () => {
  it('masks Razorpay/Stripe customer fields and email/phone-looking strings anywhere', () => {
    expect(
      redactWebhookPayload({
        payload: {
          payment: {
            entity: {
              contact: '+919876543210',
              vpa: '9876543210@upi',
              amount: 50000,
            },
          },
        },
        data: {
          object: {
            receipt_email: 'a@b.test',
            description: 'Order for ravi@x.test, call 98765 43210',
          },
        },
      }),
    ).toEqual({
      payload: {
        payment: {
          entity: { contact: '[redacted]', vpa: '[redacted]', amount: 50000 },
        },
      },
      data: {
        object: {
          receipt_email: '[redacted]',
          description: 'Order for [redacted], call [redacted]',
        },
      },
    });
  });
});

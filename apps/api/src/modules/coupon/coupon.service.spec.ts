/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access -- jest mock args and fake-db rows are untyped */
/**
 * CouponService (customers phase B, BE-CUS-22..46).
 *
 * What these prove, as contracts rather than call sequences:
 *  - the public checkout (online / QR) learns only `COUPON_INVALID` for any
 *    refusal it can't fix itself, so codes can't be probed; the till (staff)
 *    gets the specific reason;
 *  - the authoritative redemption runs under the coupon row lock: the total
 *    cap is a conditional increment, the first-order rule holds under a
 *    customer lock, per-customer limits key on the customer or the keyed phone
 *    hash, and only LIVE (unreleased) uses count;
 *  - a release keeps the row (history) with `releasedAt` + a reason and moves
 *    the counter exactly once, however many times it is replayed;
 *  - admin writes stay inside the tenant and a used coupon can't be deleted.
 *
 * The concurrency suites run on the race-exposing in-memory db
 * (test/helpers/fake-loyalty-db.ts); the admin and rule suites on plain mocks.
 */
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'crypto';
import { Prisma } from '@prisma/client';
import { CouponService, couponCustomerKey } from './coupon.service';
import { releaseCouponsForOrderTx } from './coupon-release';
import { sealContact } from 'src/lib/crypto';
import {
  createFakeLoyaltyDb,
  type FakeLoyaltyDb,
} from '../../../test/helpers/fake-loyalty-db';

const ALL_CHANNELS = ['pos', 'qr', 'online'];

function coupon(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c-1',
    businessId: 'r-1',
    code: 'SAVE10',
    description: null,
    discountType: 'flat',
    discountValue: 100,
    maxDiscount: null,
    minOrderValue: 0,
    firstOrderOnly: false,
    totalRedemptionLimit: null,
    perCustomerLimit: null,
    redemptionCount: 0,
    validFrom: null,
    validUntil: null,
    active: true,
    archivedAt: null,
    channels: ALL_CHANNELS,
    requiresCustomer: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

const makeMocks = (features: string[] = ['coupons']) => {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: 'Asia/Kolkata',
        enabledFeatures: features,
      }),
    },
    coupon: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    couponRedemption: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    order: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service = new CouponService(prisma as any);
  return { service, prisma };
};

const codeOf = (code: string) => ({
  response: expect.objectContaining({ code }),
});

describe('CouponService.validateAndCompute: discount maths', () => {
  const ctx = (over = {}) => ({
    subtotal: 500,
    orderType: 'delivery',
    endCustomerId: 'ec-1',
    isFirstOrder: true,
    ...over,
  });

  it('computes a flat discount', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ discountValue: 100 }));
    const res = await service.validateAndCompute('r-1', 'save10', ctx());
    expect(res.discountAmount).toBe(100);
    expect(res.freeDelivery).toBe(false);
    // Looked up in this tenant, by the normalised code.
    expect(prisma.coupon.findFirst).toHaveBeenCalledWith({
      where: { businessId: 'r-1', code: 'SAVE10' },
    });
  });

  it('caps a percentage discount at maxDiscount (50% of 1000 → 150)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 50, maxDiscount: 150 }),
    );
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 1000 }),
    );
    expect(res.discountAmount).toBe(150);
  });

  it('rounds a percentage to the paisa (10% of 333.33 → 33.33)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 10 }),
    );
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 333.33 }),
    );
    expect(res.discountAmount).toBe(33.33);
  });

  it('never discounts more than the subtotal', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ discountValue: 999 }));
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 200 }),
    );
    expect(res.discountAmount).toBe(200);
  });

  it('free delivery flags the fee and takes nothing off the subtotal', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'free_delivery' }),
    );
    const res = await service.validateAndCompute('r-1', 'x', ctx());
    expect(res).toMatchObject({ freeDelivery: true, discountAmount: 0 });
  });

  it('returns the terms the order stores for re-pricing (BE-CUS-28)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({
        discountType: 'percent',
        discountValue: 10,
        maxDiscount: 80,
        minOrderValue: 300,
      }),
    );
    const res = await service.validateAndCompute('r-1', 'x', ctx());
    expect(res.terms).toEqual({
      couponId: 'c-1',
      code: 'SAVE10',
      type: 'percent',
      value: 10,
      maxDiscount: 80,
      minOrderValue: 300,
    });
  });
});

describe('CouponService.validateAndCompute: refusals by audience (BE-CUS-46)', () => {
  const now = Date.now();
  // Each refusal, the coupon/context that triggers it, and the staff code.
  const cases: Array<
    [string, Record<string, unknown>, Record<string, unknown>]
  > = [
    ['COUPON_EXPIRED', { validUntil: new Date(now - 1000) }, {}],
    ['COUPON_NOT_STARTED', { validFrom: new Date(now + 60_000) }, {}],
    [
      'COUPON_LIMIT_REACHED',
      { totalRedemptionLimit: 100, redemptionCount: 100 },
      {},
    ],
    ['COUPON_MIN_ORDER_NOT_MET', { minOrderValue: 800 }, {}],
    // Free delivery is an online code; staff see the delivery rule there.
    [
      'COUPON_DELIVERY_ONLY',
      { discountType: 'free_delivery' },
      { orderType: 'takeaway', channel: 'online', endCustomerId: 'ec-1' },
    ],
    ['COUPON_CHANNEL_UNAVAILABLE', { channels: ['online'] }, {}],
    [
      'COUPON_FIRST_ORDER_ONLY',
      { firstOrderOnly: true },
      { isFirstOrder: false },
    ],
  ];
  const staffCtx = (over: Record<string, unknown>) => ({
    subtotal: 500,
    orderType: 'dine_in',
    channel: 'pos' as const,
    audience: 'staff' as const,
    customerId: 'cust-1',
    ...over,
  });

  it('a free-delivery code is refused at the till (it waives no zone fee there)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'free_delivery' }),
    );
    await expect(
      service.validateAndCompute(
        'r-1',
        'FREEDEL',
        staffCtx({ orderType: 'delivery' }),
      ),
    ).rejects.toMatchObject({
      status: 422,
      ...codeOf('COUPON_CHANNEL_UNAVAILABLE'),
    });
  });

  it.each(cases)('staff at the till sees %s', async (code, over, ctxOver) => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon(over));
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', staffCtx(ctxOver)),
    ).rejects.toMatchObject({ status: 422, ...codeOf(code) });
  });

  it.each(cases)(
    'the public checkout sees COUPON_INVALID instead of %s',
    async (code, over, ctxOver) => {
      const { service, prisma } = makeMocks();
      // The public path is online/QR; flip the channel case to a POS-only code.
      const c =
        code === 'COUPON_CHANNEL_UNAVAILABLE' ? { channels: ['pos'] } : over;
      prisma.coupon.findFirst.mockResolvedValue(coupon(c));
      const err = await service
        .validateAndCompute('r-1', 'SAVE10', {
          subtotal: 500,
          orderType: 'delivery',
          channel: 'online',
          audience: 'public',
          endCustomerId: 'ec-1',
          ...ctxOver,
        })
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 422, ...codeOf('COUPON_INVALID') });
      // Nothing in the body hints at the real reason.
      expect(JSON.stringify((err as any).response)).not.toMatch(
        /expired|limit|minimum|delivery|first order|accepted here|minOrderValue/i,
      );
    },
  );

  it('the public checkout sees COUPON_INVALID for a per-customer limit it has hit', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ perCustomerLimit: 1 }));
    prisma.couponRedemption.count.mockResolvedValue(1);
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'delivery',
        endCustomerId: 'ec-1',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_INVALID'));
  });

  it('defaults to the public audience when none is given', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ validUntil: new Date(now - 1000) }),
    );
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'delivery',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_INVALID'));
  });

  it('staff sees COUPON_ALREADY_USED for a customer at the per-customer limit', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ perCustomerLimit: 1 }));
    prisma.couponRedemption.count.mockResolvedValue(1);
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', staffCtx({})),
    ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
    // Only live uses count, keyed on the attached customer.
    expect(prisma.couponRedemption.count).toHaveBeenCalledWith({
      where: {
        couponId: 'c-1',
        releasedAt: null,
        OR: [{ customerId: 'cust-1' }],
      },
    });
  });

  it('an unknown code, an inactive code and an archived code are COUPON_INVALID, even for staff', async () => {
    const { service, prisma } = makeMocks();
    for (const row of [
      null,
      coupon({ active: false }),
      coupon({ archivedAt: new Date('2026-02-01T00:00:00Z') }),
    ]) {
      prisma.coupon.findFirst.mockResolvedValueOnce(row);
      await expect(
        service.validateAndCompute('r-1', 'SAVE10', staffCtx({})),
      ).rejects.toMatchObject(codeOf('COUPON_INVALID'));
    }
  });

  it('a per-customer coupon at the till without a customer: COUPON_CUSTOMER_REQUIRED', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ perCustomerLimit: 1, requiresCustomer: true }),
    );
    await expect(
      service.validateAndCompute(
        'r-1',
        'SAVE10',
        staffCtx({ customerId: null }),
      ),
    ).rejects.toMatchObject(codeOf('COUPON_CUSTOMER_REQUIRED'));
  });

  it('a requires-customer coupon online when signed out: COUPON_SIGN_IN_REQUIRED, even for the public', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ requiresCustomer: true }),
    );
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'delivery',
        channel: 'online',
        audience: 'public',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_SIGN_IN_REQUIRED'));
  });

  it.each([
    ['first-order', { firstOrderOnly: true }],
    ['per-customer', { perCustomerLimit: 1 }],
    ['requires-customer', { requiresCustomer: true }],
  ])(
    'QA-6: a %s coupon for a signed-in but unverified account asks for a verified phone (public)',
    async (_label, rule) => {
      const { service, prisma } = makeMocks();
      prisma.coupon.findFirst.mockResolvedValue(coupon(rule));
      await expect(
        service.validateAndCompute('r-1', 'SAVE10', {
          subtotal: 500,
          orderType: 'delivery',
          channel: 'online',
          audience: 'public',
          endCustomerId: null,
          accountUnverified: true,
        }),
      ).rejects.toMatchObject(codeOf('COUPON_PHONE_VERIFICATION_REQUIRED'));
    },
  );

  it('QA-6: an unverified account still uses an open coupon', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'delivery',
        channel: 'online',
        audience: 'public',
        accountUnverified: true,
      }),
    ).resolves.toMatchObject({ discountAmount: expect.any(Number) });
  });

  it('the coupons feature off: 403 FEATURE_DISABLED before the code is even looked up', async () => {
    const { service, prisma } = makeMocks([]);
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', staffCtx({})),
    ).rejects.toMatchObject({ status: 403, ...codeOf('FEATURE_DISABLED') });
    expect(prisma.coupon.findFirst).not.toHaveBeenCalled();
  });
});

describe('CouponService admin', () => {
  afterEach(() => jest.useRealTimers());

  it('stores a date-only validUntil as the end of that day in the business timezone', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.create.mockImplementation(({ data }: any) =>
      Promise.resolve(coupon({ ...data, id: 'c-new' })),
    );
    const created = await service.create('r-1', {
      code: 'diwali',
      discountType: 'flat',
      discountValue: 50,
      validFrom: '2026-10-20',
      validUntil: '2026-10-31',
    } as any);
    // IST is UTC+5:30: local midnight 20 Oct = 19 Oct 18:30Z; the last
    // instant of 31 Oct local = 31 Oct 18:29:59.999Z.
    expect(created.validFrom).toEqual(new Date('2026-10-19T18:30:00.000Z'));
    expect(created.validUntil).toEqual(new Date('2026-10-31T18:29:59.999Z'));
    expect(prisma.coupon.create.mock.calls[0][0].data).toMatchObject({
      businessId: 'r-1',
      code: 'DIWALI',
    });
  });

  it('treats validUntil as inclusive and rejects one millisecond after', async () => {
    const { service, prisma } = makeMocks();
    const until = new Date('2026-10-31T18:29:59.999Z');
    prisma.coupon.findFirst.mockResolvedValue(coupon({ validUntil: until }));
    const ctx = {
      subtotal: 500,
      orderType: 'delivery',
      audience: 'staff' as const,
    };

    jest.useFakeTimers({ now: until });
    await expect(
      service.validateAndCompute('r-1', 'x', ctx),
    ).resolves.toBeDefined();

    jest.setSystemTime(new Date(until.getTime() + 1));
    await expect(
      service.validateAndCompute('r-1', 'x', ctx),
    ).rejects.toMatchObject(codeOf('COUPON_EXPIRED'));
  });

  it('derives requiresCustomer from a per-customer limit or first-order rule (D10)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.create.mockImplementation(({ data }: any) =>
      Promise.resolve(coupon(data)),
    );
    await service.create('r-1', {
      code: 'A',
      discountType: 'flat',
      discountValue: 10,
    } as any);
    await service.create('r-1', {
      code: 'B',
      discountType: 'flat',
      discountValue: 10,
      perCustomerLimit: 2,
    } as any);
    await service.create('r-1', {
      code: 'C',
      discountType: 'flat',
      discountValue: 10,
      firstOrderOnly: true,
    } as any);
    expect(
      prisma.coupon.create.mock.calls.map(
        ([a]: any) => a.data.requiresCustomer,
      ),
    ).toEqual([false, true, true]);
  });

  it('a duplicate code is 409 COUPON_CODE_EXISTS', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(
      service.create('r-1', {
        code: 'A',
        discountType: 'flat',
        discountValue: 10,
      } as any),
    ).rejects.toMatchObject({ status: 409, ...codeOf('COUPON_CODE_EXISTS') });
  });

  it('rejects a percentage over 100 at creation', async () => {
    const { service, prisma } = makeMocks();
    await expect(
      service.create('r-1', {
        code: 'BIG',
        discountType: 'percent',
        discountValue: 150,
      } as any),
    ).rejects.toThrow(/exceed 100/i);
    expect(prisma.coupon.create).not.toHaveBeenCalled();
  });

  it('validates an update against the merged coupon (>100% via a value-only patch)', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 10 }),
    );
    await expect(
      service.update('r-1', 'c-1', { discountValue: 150 } as any),
    ).rejects.toThrow(/exceed 100/i);
    expect(prisma.coupon.updateMany).not.toHaveBeenCalled();
  });

  it('an update writes through updateMany scoped to the tenant and keeps requiresCustomer in step', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ perCustomerLimit: 1 }));
    await service.update('r-1', 'c-1', { perCustomerLimit: null });
    expect(prisma.coupon.updateMany).toHaveBeenCalledWith({
      where: { id: 'c-1', businessId: 'r-1' },
      data: expect.objectContaining({
        perCustomerLimit: null,
        requiresCustomer: false,
      }),
    });
  });

  it("another business's coupon can't be updated, archived or deleted", async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(null);
    await expect(
      service.update('r-1', 'c-x', { description: 'x' } as any),
    ).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.setArchived('r-1', 'c-x', true)).rejects.toMatchObject(
      { status: 404 },
    );
    await expect(service.remove('r-1', 'c-x')).rejects.toMatchObject({
      status: 404,
    });
    expect(prisma.coupon.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-x', businessId: 'r-1' },
    });
    expect(prisma.coupon.updateMany).not.toHaveBeenCalled();
    expect(prisma.coupon.deleteMany).not.toHaveBeenCalled();
  });

  it('remove of a used coupon is 409 COUPON_IN_USE and deletes nothing', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon({ redemptionCount: 0 }));
    // Released uses still count: history must survive.
    prisma.couponRedemption.count.mockResolvedValue(2);
    await expect(service.remove('r-1', 'c-1')).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'COUPON_IN_USE', uses: 2 }),
    });
    expect(prisma.couponRedemption.count).toHaveBeenCalledWith({
      where: { businessId: 'r-1', couponId: 'c-1' },
    });
    expect(prisma.coupon.deleteMany).not.toHaveBeenCalled();
  });

  it('remove of an unused coupon deletes it, in the tenant', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    await expect(service.remove('r-1', 'c-1')).resolves.toEqual({
      deleted: true,
    });
    expect(prisma.coupon.deleteMany).toHaveBeenCalledWith({
      where: { id: 'c-1', businessId: 'r-1' },
    });
  });

  it('a redemption racing the delete (FK P2003) is still COUPON_IN_USE', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    prisma.coupon.deleteMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );
    await expect(service.remove('r-1', 'c-1')).rejects.toMatchObject(
      codeOf('COUPON_IN_USE'),
    );
  });

  it('list reports server-computed status and counts per status', async () => {
    const { service, prisma } = makeMocks();
    const past = new Date(Date.now() - 86_400_000);
    const future = new Date(Date.now() + 86_400_000);
    prisma.coupon.findMany.mockResolvedValue([
      coupon({ id: 'a' }),
      coupon({ id: 'b', validUntil: past }),
      coupon({ id: 'c', validFrom: future }),
      coupon({ id: 'd', active: false }),
      coupon({ id: 'e', archivedAt: past, active: false }),
      coupon({ id: 'f', totalRedemptionLimit: 1, redemptionCount: 1 }),
    ]);
    const res = await service.list('r-1', { status: 'expired' });
    expect(res.counts).toEqual({
      all: 6,
      active: 1,
      scheduled: 1,
      expired: 2,
      inactive: 1,
      archived: 1,
    });
    expect(res.coupons.map((c) => c.id)).toEqual(['b', 'f']);
    expect(prisma.coupon.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { businessId: 'r-1' } }),
    );
  });

  it('get shows a name for each use, never a phone, and a label for an erased customer', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    prisma.couponRedemption.findMany.mockResolvedValue([
      {
        id: 'cr-1',
        orderId: 'o-1',
        createdAt: new Date(),
        discountAmount: 100,
        releasedAt: null,
        releaseReason: null,
        customerKey: 'hash',
        customer: { id: 'cust-1', name: 'Asha', status: 'active' },
      },
      {
        id: 'cr-2',
        orderId: null,
        createdAt: new Date(),
        discountAmount: 100,
        releasedAt: new Date(),
        releaseReason: 'order_cancelled',
        customer: { id: 'cust-2', name: 'enc:xyz', status: 'erased' },
      },
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', orderNumber: 'ORD-1' },
    ]);
    const res = await service.get('r-1', 'c-1');
    expect(res.redemptions).toEqual([
      expect.objectContaining({
        orderNumber: 'ORD-1',
        customerName: 'Asha',
        releasedAt: null,
      }),
      expect.objectContaining({
        customerName: null,
        releaseReason: 'order_cancelled',
      }),
    ]);
    expect(JSON.stringify(res.redemptions)).not.toContain('hash');
    // UI-4e: the weekly use comes with it, 26 zero weeks when nothing grouped.
    expect(res.usage.weeks).toHaveLength(26);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.couponRedemption.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'r-1', couponId: 'c-1' },
      }),
    );
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'r-1', id: { in: ['o-1'] } },
      }),
    );
  });

  it('setArchived stamps archivedAt in the tenant, and an archived coupon no longer validates', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findFirst.mockResolvedValue(coupon());
    await service.setArchived('r-1', 'c-1', true);
    expect(prisma.coupon.updateMany).toHaveBeenCalledWith({
      where: { id: 'c-1', businessId: 'r-1' },
      data: { archivedAt: expect.any(Date) },
    });
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ archivedAt: new Date() }),
    );
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'dine_in',
        channel: 'pos',
        audience: 'staff',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_INVALID'));
  });

  it('listApplicable offers only live coupons the till accepts', async () => {
    const { service, prisma } = makeMocks();
    prisma.coupon.findMany.mockResolvedValue([
      coupon({ id: 'a', code: 'POS' }),
      coupon({ id: 'b', code: 'WEB', channels: ['online'] }),
      coupon({ id: 'c', code: 'OLD', archivedAt: new Date() }),
    ]);
    const res = await service.listApplicable('r-1');
    expect(res.map((c) => c.code)).toEqual(['POS']);
  });
});

describe('CouponService.recordRedemption under concurrency (CUS-18 / ORD-22)', () => {
  let db: FakeLoyaltyDb;
  let service: CouponService;

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  function seedCoupon(over: Record<string, unknown> = {}) {
    return db.insert('coupon', {
      businessId: 'r-1',
      code: 'SAVE10',
      discountType: 'flat',
      discountValue: 10,
      channels: ALL_CHANNELS,
      requiresCustomer: false,
      archivedAt: null,
      ...over,
    });
  }

  interface CheckoutOpts {
    phone?: string;
    endCustomerId?: string;
    orderId?: string;
    customerId?: string | null;
    subtotal?: number;
    orderType?: string;
    discountAmount?: number;
    channel?: 'pos' | 'qr' | 'online';
    audience?: 'public' | 'staff';
    /** The order's contact copy as stored after PR-2 (or a given value). */
    customerInfo?: Record<string, unknown>;
  }

  /**
   * One checkout: create the order and record the redemption in one tx. The
   * default is a till sale by staff with the customer attached, so refusals
   * carry their specific code.
   */
  function checkout(
    couponId: string,
    opts: CheckoutOpts = {},
  ): Promise<string> {
    const orderId = opts.orderId ?? randomUUID();
    const phone = opts.phone ?? '9876543210';
    const customerId =
      opts.customerId === undefined ? `cust-${phone}` : opts.customerId;
    return db.client.$transaction(async (tx) => {
      await tx.order.create({
        data: {
          id: orderId,
          businessId: 'r-1',
          customerId,
          orderType: opts.orderType ?? 'dine_in',
          status: 'active',
          pricing: { subtotal: opts.subtotal ?? 500 },
          customerInfo: opts.customerInfo ?? { phone },
        } as unknown as Prisma.OrderUncheckedCreateInput,
      });
      await service.recordRedemption(tx, {
        couponId,
        businessId: 'r-1',
        endCustomerId: opts.endCustomerId ?? null,
        orderId,
        discountAmount: opts.discountAmount ?? 10,
        channel: opts.channel ?? 'pos',
        audience: opts.audience ?? 'staff',
      });
      return orderId;
    });
  }

  const release = (
    orderId: string,
    reason: 'order_cancelled' | 'removed' | 'order_refunded',
  ) =>
    db.client.$transaction((tx) =>
      service.releaseForOrderTx(tx, 'r-1', orderId, reason),
    );

  beforeEach(() => {
    db = createFakeLoyaltyDb();
    db.insert('business', {
      id: 'r-1',
      enabledFeatures: ['coupons'],
      timezone: 'UTC',
    });
    service = new CouponService(db.client);
  });

  it('20 parallel checkouts of a limit-10 coupon redeem exactly 10', async () => {
    const c = seedCoupon({ totalRedemptionLimit: 10 });
    const settled = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        checkout(c.id, { phone: `98765432${String(i).padStart(2, '0')}` }),
      ),
    );

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(10);
    expect(db.tables.couponRedemption).toHaveLength(10);
    expect(db.tables.coupon[0].redemptionCount).toBe(10);
    // Refused checkouts rolled back their orders too.
    expect(db.tables.order).toHaveLength(10);
    // Everyone refused learned the specific reason (staff at the till).
    const reasons = settled
      .filter((s): s is PromiseRejectedResult => s.status === 'rejected')
      .map((s) => s.reason.response.code);
    expect(new Set(reasons)).toEqual(new Set(['COUPON_LIMIT_REACHED']));
  });

  it('the total cap is a conditional increment on redemptionCount < limit', async () => {
    const c = seedCoupon({ totalRedemptionLimit: 3 });
    await checkout(c.id);
    // The increment the redemption makes is conditioned on the cap.
    await db.client.$transaction(async (tx) => {
      const spyTx = jest.spyOn(tx.coupon, 'updateMany');
      await tx.order.create({
        data: {
          id: 'o-cap',
          businessId: 'r-1',
          customerId: 'cust-x',
          orderType: 'dine_in',
          pricing: { subtotal: 500 },
          customerInfo: {},
        } as any,
      });
      await service.recordRedemption(tx, {
        couponId: c.id,
        businessId: 'r-1',
        orderId: 'o-cap',
        discountAmount: 10,
        channel: 'pos',
        audience: 'staff',
      });
      expect(spyTx).toHaveBeenCalledWith({
        where: { id: c.id, businessId: 'r-1', redemptionCount: { lt: 3 } },
        data: { redemptionCount: { increment: 1 } },
      });
    });
    expect(db.tables.coupon[0].redemptionCount).toBe(2);
  });

  it('the public checkout gets COUPON_INVALID from the authoritative check too', async () => {
    const c = seedCoupon({ totalRedemptionLimit: 1, redemptionCount: 1 });
    await expect(
      checkout(c.id, {
        channel: 'online',
        audience: 'public',
        endCustomerId: 'ec-1',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_INVALID'));
    expect(db.tables.order).toHaveLength(0);
  });

  it('a different customer with the same phone (another format) is held to a once-per-customer coupon', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await checkout(c.id, { phone: '9876543210', customerId: 'cust-a' });
    await expect(
      checkout(c.id, { phone: '+91 98765 43210', customerId: 'cust-b' }),
    ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
    expect(db.tables.couponRedemption).toHaveLength(1);
    expect(db.tables.coupon[0].redemptionCount).toBe(1);
  });

  it('concurrent checkouts by one customer redeem a once-per-customer coupon once', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => checkout(c.id, { customerId: 'cust-1' })),
    );
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(db.tables.couponRedemption).toHaveLength(1);
    expect(db.tables.coupon[0].redemptionCount).toBe(1);
  });

  it('stores the customer id and a keyed phone hash, never the plaintext phone', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await checkout(c.id, { phone: '9876543210', customerId: 'cust-1' });
    const row = db.tables.couponRedemption[0];
    expect(row).toMatchObject({
      customerId: 'cust-1',
      customerKey: couponCustomerKey('+919876543210'),
      discountAmount: 10,
    });
    expect(JSON.stringify(row)).not.toContain('9876543210');
  });

  describe('the order phone is sealed at rest (compliance PR-2)', () => {
    const saved = {
      FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
      BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
      NODE_ENV: process.env.NODE_ENV,
    };
    beforeEach(() => {
      process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
      process.env.BLIND_INDEX_KEY = randomBytes(24).toString('hex');
    });
    afterEach(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    it('a sealed order phone keys the cap like the plaintext one', async () => {
      const c = seedCoupon({ perCustomerLimit: 1 });
      // A legacy plaintext order first, then a sealed one: two customer rows,
      // one phone, so only the keyed phone hash can link them.
      await checkout(c.id, { customerId: 'cust-1', phone: '+91 98765 43210' });
      expect(db.tables.couponRedemption[0].customerKey).toBe(
        couponCustomerKey('9876543210'),
      );
      await expect(
        checkout(c.id, {
          customerId: 'cust-2',
          customerInfo: sealContact({ phone: '+91 98765 43210' }),
        }),
      ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
    });

    it('a sealed phone first, then a plaintext one: still once per customer', async () => {
      const c = seedCoupon({ perCustomerLimit: 1 });
      await checkout(c.id, {
        customerId: 'cust-3',
        customerInfo: sealContact({ phone: '9876543210' }),
      });
      await expect(
        checkout(c.id, { customerId: 'cust-4', phone: '+919876543210' }),
      ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
    });

    it('a sealed phone no key opens fails closed, never lifting the cap', async () => {
      const c = seedCoupon({ perCustomerLimit: 1 });
      const foreign = sealContact({ phone: '9876543210' });
      process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(
        checkout(c.id, { customerId: 'cust-5', customerInfo: foreign }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(db.tables.couponRedemption).toHaveLength(0);
    });
  });

  it('a signed-in online customer is limited by id even across phones', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await checkout(c.id, {
      channel: 'online',
      endCustomerId: 'ec-1',
      phone: '9876543210',
      customerId: 'cust-a',
    });
    await expect(
      checkout(c.id, {
        channel: 'online',
        endCustomerId: 'ec-1',
        phone: '9123456789',
        customerId: 'cust-b',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
  });

  it('a requires-customer coupon at the till without a customer is COUPON_CUSTOMER_REQUIRED', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await expect(checkout(c.id, { customerId: null })).rejects.toMatchObject(
      codeOf('COUPON_CUSTOMER_REQUIRED'),
    );
    expect(db.tables.coupon[0].redemptionCount).toBe(0);
  });

  it('a requires-customer coupon online when signed out is COUPON_SIGN_IN_REQUIRED, for the public too', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await expect(
      checkout(c.id, { channel: 'online', audience: 'public' }),
    ).rejects.toMatchObject(codeOf('COUPON_SIGN_IN_REQUIRED'));
  });

  it('refuses a coupon the channel does not accept', async () => {
    const c = seedCoupon({ channels: ['online'] });
    await expect(checkout(c.id)).rejects.toMatchObject(
      codeOf('COUPON_CHANNEL_UNAVAILABLE'),
    );
    expect(db.tables.couponRedemption).toHaveLength(0);
  });

  it('a first-order-only coupon is once per customer', async () => {
    const c = seedCoupon({ firstOrderOnly: true, requiresCustomer: true });
    await checkout(c.id, { phone: '9876543210', customerId: 'cust-1' });
    // Same phone, new customer row (e.g. a fresh guest record): still refused.
    await expect(
      checkout(c.id, { phone: '9876543210', customerId: 'cust-new' }),
    ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
  });

  it('refuses stacking a second coupon on the same order (COUPON_ONE_PER_ORDER)', async () => {
    const a = seedCoupon({ code: 'A' });
    const b = seedCoupon({ code: 'B' });
    const orderId = await checkout(a.id);
    await expect(
      db.client.$transaction((tx) =>
        service.recordRedemption(tx, {
          couponId: b.id,
          businessId: 'r-1',
          orderId,
          discountAmount: 10,
          channel: 'pos',
          audience: 'staff',
        }),
      ),
    ).rejects.toMatchObject({ status: 409, ...codeOf('COUPON_ONE_PER_ORDER') });
    expect(db.tables.coupon.find((x) => x.id === b.id)?.redemptionCount).toBe(
      0,
    );
  });

  it('refuses a coupon belonging to another business', async () => {
    const c = db.insert('coupon', {
      businessId: 'r-2',
      code: 'X',
      discountType: 'flat',
      discountValue: 10,
      channels: ALL_CHANNELS,
    });
    await expect(checkout(c.id)).rejects.toMatchObject(
      codeOf('COUPON_INVALID'),
    );
    expect(db.tables.coupon[0].redemptionCount).toBe(0);
  });

  it('the till preview also counts a customer by phone', async () => {
    const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
    await checkout(c.id, { phone: '9876543210', customerId: 'cust-a' });
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'dine_in',
        channel: 'pos',
        audience: 'staff',
        customerId: 'cust-b',
        customerPhone: '+919876543210',
      }),
    ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
  });

  describe('release (BE-CUS-20/21)', () => {
    it('keeps the row with releasedAt and the reason, and decrements the counter once under replay', async () => {
      const c = seedCoupon({ totalRedemptionLimit: 1 });
      const orderId = await checkout(c.id);

      const counts = await Promise.all([
        release(orderId, 'order_cancelled'),
        release(orderId, 'order_cancelled'),
        release(orderId, 'order_cancelled'),
      ]);

      expect(counts.reduce((s, n) => s + n, 0)).toBe(1);
      expect(db.tables.couponRedemption).toHaveLength(1);
      expect(db.tables.couponRedemption[0]).toMatchObject({
        orderId,
        releaseReason: 'order_cancelled',
        releasedAt: expect.any(Date),
      });
      expect(db.tables.coupon[0].redemptionCount).toBe(0);
      // The limit is free again for a new order.
      await expect(checkout(c.id)).resolves.toBeDefined();
      expect(db.tables.coupon[0].redemptionCount).toBe(1);
    });

    it('a second release with another reason does not overwrite the first or decrement again', async () => {
      const c = seedCoupon();
      const orderId = await checkout(c.id);
      await release(orderId, 'removed');
      await release(orderId, 'order_refunded');
      expect(db.tables.couponRedemption[0].releaseReason).toBe('removed');
      expect(db.tables.coupon[0].redemptionCount).toBe(0);
    });

    it('never drives the counter below zero', async () => {
      const c = seedCoupon();
      const orderId = await checkout(c.id);
      db.tables.coupon[0].redemptionCount = 0; // drifted (manual fix-up)
      await release(orderId, 'order_cancelled');
      expect(db.tables.coupon[0].redemptionCount).toBe(0);
    });

    it("only releases this tenant's rows", async () => {
      const c = seedCoupon();
      const orderId = await checkout(c.id);
      const n = await db.client.$transaction((tx) =>
        releaseCouponsForOrderTx(tx, 'r-2', orderId, 'order_cancelled'),
      );
      expect(n).toBe(0);
      expect(db.tables.couponRedemption[0].releasedAt).toBeUndefined();
      expect(db.tables.coupon[0].redemptionCount).toBe(1);
    });

    it('the per-customer count ignores released uses', async () => {
      const c = seedCoupon({ perCustomerLimit: 1, requiresCustomer: true });
      const first = await checkout(c.id, { customerId: 'cust-1' });
      await expect(
        checkout(c.id, { customerId: 'cust-1' }),
      ).rejects.toMatchObject(codeOf('COUPON_ALREADY_USED'));
      await release(first, 'order_cancelled');

      // Preview and the authoritative check both see the use as given back.
      await expect(
        service.validateAndCompute('r-1', 'SAVE10', {
          subtotal: 500,
          orderType: 'dine_in',
          channel: 'pos',
          audience: 'staff',
          customerId: 'cust-1',
        }),
      ).resolves.toMatchObject({ discountAmount: 10 });
      await expect(
        checkout(c.id, { customerId: 'cust-1' }),
      ).resolves.toBeDefined();
      expect(db.tables.couponRedemption).toHaveLength(2);
      expect(db.tables.coupon[0].redemptionCount).toBe(1);
    });
  });

  describe('re-validates under the coupon lock (review item 6)', () => {
    it('refuses a coupon deactivated after the preview', async () => {
      const c = seedCoupon();
      db.tables.coupon[0].active = false;
      await expect(checkout(c.id)).rejects.toMatchObject(
        codeOf('COUPON_INVALID'),
      );
      expect(db.tables.order).toHaveLength(0);
    });

    it('refuses a coupon archived after the preview', async () => {
      const c = seedCoupon();
      db.tables.coupon[0].archivedAt = new Date();
      await expect(checkout(c.id)).rejects.toMatchObject(
        codeOf('COUPON_INVALID'),
      );
    });

    it('refuses a coupon that expired after the preview', async () => {
      const c = seedCoupon({ validUntil: new Date(Date.now() - 1000) });
      await expect(checkout(c.id)).rejects.toMatchObject(
        codeOf('COUPON_EXPIRED'),
      );
    });

    it('refuses when the discount the order was priced with is not what the coupon gives now', async () => {
      const c = seedCoupon({ discountValue: 10 });
      db.tables.coupon[0].discountValue = 50; // edited after the preview
      await expect(
        checkout(c.id, { discountAmount: 10 }),
      ).rejects.toMatchObject({
        status: 409,
        ...codeOf('COUPON_CHANGED'),
      });
      expect(db.tables.coupon[0].redemptionCount).toBe(0);
    });

    it('records the server-recomputed discount', async () => {
      const c = seedCoupon({
        discountType: 'percent',
        discountValue: 10,
        maxDiscount: null,
      });
      await checkout(c.id, { subtotal: 333.33, discountAmount: 33.33 });
      expect(db.tables.couponRedemption[0].discountAmount).toBe(33.33);
    });

    it('checks the minimum order value against the persisted subtotal', async () => {
      const c = seedCoupon({ minOrderValue: 600 });
      await expect(checkout(c.id, { subtotal: 500 })).rejects.toMatchObject(
        codeOf('COUPON_MIN_ORDER_NOT_MET'),
      );
    });

    it('refuses a free-delivery coupon on a takeaway order', async () => {
      const c = seedCoupon({ discountType: 'free_delivery', discountValue: 0 });
      await expect(
        checkout(c.id, {
          orderType: 'takeaway',
          discountAmount: 0,
          channel: 'online',
          endCustomerId: 'ec-1',
        }),
      ).rejects.toMatchObject(codeOf('COUPON_DELIVERY_ONLY'));
    });

    it('refuses first-order-only when the customer already has an order', async () => {
      const c = seedCoupon({ firstOrderOnly: true, requiresCustomer: true });
      db.insert('order', {
        businessId: 'r-1',
        customerId: 'cust-9876543210',
        status: 'completed',
      });
      await expect(checkout(c.id)).rejects.toMatchObject(
        codeOf('COUPON_FIRST_ORDER_ONLY'),
      );
    });

    it('ignores cancelled prior orders for first-order-only', async () => {
      const c = seedCoupon({ firstOrderOnly: true, requiresCustomer: true });
      db.insert('order', {
        businessId: 'r-1',
        customerId: 'cust-9876543210',
        status: 'cancelled',
      });
      await expect(checkout(c.id)).resolves.toBeDefined();
    });

    it('two concurrent first orders with two different first-order coupons: only one succeeds', async () => {
      db.insert('customer', { id: 'cust-1', businessId: 'r-1' });
      const a = seedCoupon({
        code: 'WELCOME',
        firstOrderOnly: true,
        requiresCustomer: true,
      });
      const b = seedCoupon({
        code: 'HELLO',
        firstOrderOnly: true,
        requiresCustomer: true,
      });

      const settled = await Promise.allSettled([
        checkout(a.id, { customerId: 'cust-1', phone: '9876543210' }),
        checkout(b.id, { customerId: 'cust-1', phone: '9876543210' }),
      ]);

      expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
      expect(db.tables.couponRedemption).toHaveLength(1);
      expect(db.tables.order).toHaveLength(1);
    });

    it('locks the customer FOR NO KEY UPDATE, not FOR UPDATE (deadlock fix)', async () => {
      // The fake cannot model Postgres lock modes or the FOR KEY SHARE that
      // the just-inserted order's customer_id FK holds on the customer, so it
      // cannot reproduce the 40P01 deadlock itself. Assert the lock mode: FOR
      // UPDATE conflicts with KEY SHARE (two concurrent first orders deadlock);
      // FOR NO KEY UPDATE does not, yet still serializes the checkouts.
      const c = seedCoupon({ firstOrderOnly: true, requiresCustomer: true });
      await checkout(c.id);
      const customerLocks = db.lockSql.filter((q) => q.includes('"customers"'));
      expect(customerLocks).toHaveLength(1);
      expect(customerLocks[0]).toMatch(/FOR NO KEY UPDATE$/);
      // The coupon row itself has no FK children in the tx before its lock.
      expect(db.lockSql.find((q) => q.includes('"coupons"'))).toMatch(
        /FOR UPDATE$/,
      );
    });
  });
});

describe('couponCustomerKey (review item 2)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  const KEY_A = 'a'.repeat(64);

  it('is an HMAC under an HKDF subkey of FIELD_ENCRYPTION_KEY', () => {
    process.env.FIELD_ENCRYPTION_KEY = KEY_A;
    delete process.env.BLIND_INDEX_KEY;
    const sub = Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(KEY_A, 'hex'),
        Buffer.alloc(0),
        'coupon-customer-key-v1',
        32,
      ),
    );
    const expected = createHmac('sha256', sub)
      .update('+919876543210')
      .digest('hex');
    expect(couponCustomerKey('98765 43210')).toBe(expected);
  });

  it('does not change when BLIND_INDEX_KEY is added later', () => {
    process.env.FIELD_ENCRYPTION_KEY = KEY_A;
    delete process.env.BLIND_INDEX_KEY;
    const before = couponCustomerKey('9876543210');
    process.env.BLIND_INDEX_KEY = 'b'.repeat(64);
    expect(couponCustomerKey('9876543210')).toBe(before);
  });

  it('depends on the encryption key (not an unkeyed hash)', () => {
    process.env.FIELD_ENCRYPTION_KEY = KEY_A;
    const a = couponCustomerKey('9876543210');
    process.env.FIELD_ENCRYPTION_KEY = 'c'.repeat(64);
    expect(couponCustomerKey('9876543210')).not.toBe(a);
    expect(a).not.toBe(
      createHash('sha256').update('coupon-phone:+919876543210').digest('hex'),
    );
  });

  it.each(['production', 'staging', 'preview', undefined])(
    'throws without FIELD_ENCRYPTION_KEY when NODE_ENV=%p',
    (env) => {
      delete process.env.FIELD_ENCRYPTION_KEY;
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
      expect(() => couponCustomerKey('9876543210')).toThrow(
        /FIELD_ENCRYPTION_KEY/,
      );
    },
  );

  it('allows the unkeyed fallback under NODE_ENV=test', () => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    process.env.NODE_ENV = 'test';
    expect(couponCustomerKey('9876543210')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('falls back to an unkeyed hash with a warning in development only', () => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    process.env.NODE_ENV = 'development';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    expect(couponCustomerKey('9876543210')).toBe(
      createHash('sha256').update('coupon-phone:+919876543210').digest('hex'),
    );
    expect(couponCustomerKey('+91 98765 43210')).toBe(
      couponCustomerKey('9876543210'),
    );
    warn.mockRestore();
  });
});

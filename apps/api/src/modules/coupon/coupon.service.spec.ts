/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- jest mock args and fake-db rows are untyped */
import { Test } from '@nestjs/testing';
import { BadRequestException, Logger } from '@nestjs/common';
import { createHash, createHmac, hkdfSync, randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { CouponService, couponCustomerKey } from './coupon.service';
import { CouponOrderListener } from './coupon-order.listener';
import { PrismaService } from '../prisma/prisma.service';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import {
  createFakeLoyaltyDb,
  type FakeLoyaltyDb,
} from '../../../test/helpers/fake-loyalty-db';

const makePrismaMock = () => ({
  coupon: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  couponRedemption: {
    count: jest.fn(),
  },
});

function coupon(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c-1',
    restaurantId: 'r-1',
    code: 'SAVE10',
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
    ...overrides,
  };
}

describe('CouponService.validateAndCompute', () => {
  let service: CouponService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(async () => {
    prisma = makePrismaMock();
    const module = await Test.createTestingModule({
      providers: [CouponService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(CouponService);
  });

  const ctx = (over = {}) => ({
    subtotal: 500,
    orderType: 'delivery' as const,
    endCustomerId: 'ec-1',
    isFirstOrder: true,
    ...over,
  });

  it('computes a flat discount', async () => {
    prisma.coupon.findFirst.mockResolvedValue(coupon({ discountValue: 100 }));
    const res = await service.validateAndCompute('r-1', 'save10', ctx());
    expect(res.discountAmount).toBe(100);
    expect(res.freeDelivery).toBe(false);
  });

  it('caps a percentage discount at maxDiscount', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 50, maxDiscount: 150 }),
    );
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 1000 }),
    );
    expect(res.discountAmount).toBe(150); // 50% of 1000 = 500, capped to 150
  });

  it('computes an uncapped percentage discount', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 20, maxDiscount: null }),
    );
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 500 }),
    );
    expect(res.discountAmount).toBe(100);
  });

  it('never discounts more than the subtotal', async () => {
    prisma.coupon.findFirst.mockResolvedValue(coupon({ discountValue: 999 }));
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ subtotal: 200 }),
    );
    expect(res.discountAmount).toBe(200);
  });

  it('flags free delivery and applies no subtotal discount', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'free_delivery' }),
    );
    const res = await service.validateAndCompute(
      'r-1',
      'x',
      ctx({ orderType: 'delivery' }),
    );
    expect(res.freeDelivery).toBe(true);
    expect(res.discountAmount).toBe(0);
  });

  it('rejects a free-delivery coupon on a takeaway order', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'free_delivery' }),
    );
    await expect(
      service.validateAndCompute('r-1', 'x', ctx({ orderType: 'takeaway' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown or inactive code', async () => {
    prisma.coupon.findFirst.mockResolvedValue(null);
    await expect(
      service.validateAndCompute('r-1', 'nope', ctx()),
    ).rejects.toThrow(/invalid coupon/i);
    prisma.coupon.findFirst.mockResolvedValue(coupon({ active: false }));
    await expect(service.validateAndCompute('r-1', 'x', ctx())).rejects.toThrow(
      /invalid coupon/i,
    );
  });

  it('rejects an expired coupon', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ validUntil: new Date(Date.now() - 1000) }),
    );
    await expect(service.validateAndCompute('r-1', 'x', ctx())).rejects.toThrow(
      /expired/i,
    );
  });

  it('rejects a not-yet-active coupon', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ validFrom: new Date(Date.now() + 60_000) }),
    );
    await expect(service.validateAndCompute('r-1', 'x', ctx())).rejects.toThrow(
      /not active yet/i,
    );
  });

  it('enforces the minimum order value', async () => {
    prisma.coupon.findFirst.mockResolvedValue(coupon({ minOrderValue: 800 }));
    await expect(
      service.validateAndCompute('r-1', 'x', ctx({ subtotal: 500 })),
    ).rejects.toThrow(/add 300 more/i);
  });

  it('enforces first-order-only', async () => {
    prisma.coupon.findFirst.mockResolvedValue(coupon({ firstOrderOnly: true }));
    await expect(
      service.validateAndCompute('r-1', 'x', ctx({ isFirstOrder: false })),
    ).rejects.toThrow(/first order/i);
  });

  it('enforces the total redemption cap', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ totalRedemptionLimit: 100, redemptionCount: 100 }),
    );
    await expect(service.validateAndCompute('r-1', 'x', ctx())).rejects.toThrow(
      /usage limit/i,
    );
  });

  it('enforces the per-customer limit', async () => {
    prisma.coupon.findFirst.mockResolvedValue(coupon({ perCustomerLimit: 1 }));
    prisma.couponRedemption.count.mockResolvedValue(1);
    await expect(service.validateAndCompute('r-1', 'x', ctx())).rejects.toThrow(
      /already used/i,
    );
  });

  it('rejects a percentage over 100 at creation', async () => {
    await expect(
      service.create('r-1', {
        code: 'BIG',
        discountType: 'percent',
        discountValue: 150,
      }),
    ).rejects.toThrow(/exceed 100/i);
  });
});

describe('CouponService validity window and update validation', () => {
  let service: CouponService;
  let prisma: ReturnType<typeof makePrismaMock> & {
    restaurant: { findUnique: jest.Mock };
  };

  beforeEach(() => {
    prisma = {
      ...makePrismaMock(),
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }),
      },
    };
    service = new CouponService(prisma as unknown as PrismaService);
  });
  afterEach(() => jest.useRealTimers());

  it('stores a date-only validUntil as the end of that day in the business timezone', async () => {
    prisma.coupon.create.mockImplementation(({ data }) => data);
    const created = await service.create('r-1', {
      code: 'DIWALI',
      discountType: 'flat',
      discountValue: 50,
      validFrom: '2026-10-20',
      validUntil: '2026-10-31',
    });
    // IST is UTC+5:30: local midnight 20 Oct = 19 Oct 18:30Z; the last
    // instant of 31 Oct local = 31 Oct 18:29:59.999Z.
    expect(created.validFrom).toEqual(new Date('2026-10-19T18:30:00.000Z'));
    expect(created.validUntil).toEqual(new Date('2026-10-31T18:29:59.999Z'));
  });

  it('treats validUntil as inclusive and rejects one millisecond after', async () => {
    const until = new Date('2026-10-31T18:29:59.999Z');
    prisma.coupon.findFirst.mockResolvedValue(coupon({ validUntil: until }));
    const ctx = { subtotal: 500, orderType: 'delivery', isFirstOrder: true };

    jest.useFakeTimers({ now: until });
    await expect(
      service.validateAndCompute('r-1', 'x', ctx),
    ).resolves.toBeDefined();

    jest.setSystemTime(new Date(until.getTime() + 1));
    await expect(service.validateAndCompute('r-1', 'x', ctx)).rejects.toThrow(
      /expired/i,
    );
  });

  it('validates an update against the merged coupon (>100% via a value-only patch)', async () => {
    prisma.coupon.findFirst.mockResolvedValue(
      coupon({ discountType: 'percent', discountValue: 10 }),
    );
    await expect(
      service.update('r-1', 'c-1', { discountValue: 150 }),
    ).rejects.toThrow(/exceed 100/i);
    expect(prisma.coupon.update).not.toHaveBeenCalled();
  });
});

describe('CouponService redemption under concurrency (CUS-18 / ORD-22)', () => {
  let db: FakeLoyaltyDb;
  let service: CouponService;

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  function seedCoupon(over: Record<string, unknown> = {}) {
    return db.insert('coupon', {
      restaurantId: 'r-1',
      code: 'SAVE10',
      discountType: 'flat',
      discountValue: 10,
      ...over,
    });
  }

  /** One checkout: create the order and record the redemption in one tx. */
  interface CheckoutOpts {
    phone?: string;
    endCustomerId?: string;
    orderId?: string;
    customerId?: string;
    subtotal?: number;
    orderType?: string;
    discountAmount?: number;
  }

  /** One checkout: create the order and record the redemption in one tx. */
  function checkout(
    couponId: string,
    opts: CheckoutOpts = {},
  ): Promise<string> {
    const orderId = opts.orderId ?? randomUUID();
    const phone = opts.phone ?? '9876543210';
    return db.client.$transaction(async (tx) => {
      await tx.order.create({
        data: {
          id: orderId,
          restaurantId: 'r-1',
          customerId: opts.customerId ?? `cust-${phone}`,
          orderType: opts.orderType ?? 'delivery',
          status: 'pending_approval',
          pricing: { subtotal: opts.subtotal ?? 500 },
          customerInfo: { phone },
        } as unknown as Prisma.OrderUncheckedCreateInput,
      });
      await service.recordRedemption(tx, {
        couponId,
        restaurantId: 'r-1',
        endCustomerId: opts.endCustomerId ?? null,
        orderId,
        discountAmount: opts.discountAmount ?? 10,
      });
      return orderId;
    });
  }

  beforeEach(() => {
    db = createFakeLoyaltyDb();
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
  });

  it('a guest cannot reuse a once-per-customer coupon with the same phone in another format', async () => {
    const c = seedCoupon({ perCustomerLimit: 1 });
    await checkout(c.id, { phone: '9876543210' });
    await expect(checkout(c.id, { phone: '+91 98765 43210' })).rejects.toThrow(
      /already used/i,
    );
    expect(db.tables.couponRedemption).toHaveLength(1);
    expect(db.tables.coupon[0].redemptionCount).toBe(1);
  });

  it('concurrent guest checkouts with one phone redeem a once-per-customer coupon once', async () => {
    const c = seedCoupon({ perCustomerLimit: 1 });
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => checkout(c.id, { phone: '9876543210' })),
    );
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(db.tables.couponRedemption).toHaveLength(1);
  });

  it('stores a keyed hash, never the plaintext phone', async () => {
    const c = seedCoupon({ perCustomerLimit: 1 });
    await checkout(c.id, { phone: '9876543210' });
    const row = db.tables.couponRedemption[0];
    expect(row.customerKey).toBe(couponCustomerKey('+919876543210'));
    expect(JSON.stringify(row)).not.toContain('9876543210');
  });

  it('a logged-in customer is limited by id even across phones', async () => {
    const c = seedCoupon({ perCustomerLimit: 1 });
    await checkout(c.id, { endCustomerId: 'ec-1', phone: '9876543210' });
    await expect(
      checkout(c.id, { endCustomerId: 'ec-1', phone: '9123456789' }),
    ).rejects.toThrow(/already used/i);
  });

  it('a first-order-only coupon is once per customer', async () => {
    const c = seedCoupon({ firstOrderOnly: true });
    await checkout(c.id, { phone: '9876543210' });
    // Same phone, new customer row (e.g. a fresh guest record): still refused.
    await expect(
      checkout(c.id, { phone: '9876543210', customerId: 'cust-new' }),
    ).rejects.toThrow(/already used/i);
  });

  it('refuses stacking a second coupon on the same order', async () => {
    const a = seedCoupon({ code: 'A' });
    const b = seedCoupon({ code: 'B' });
    const orderId = await checkout(a.id);
    await expect(
      db.client.$transaction((tx) =>
        service.recordRedemption(tx, {
          couponId: b.id,
          restaurantId: 'r-1',
          orderId,
          discountAmount: 10,
        }),
      ),
    ).rejects.toThrow(/one coupon/i);
    expect(db.tables.coupon.find((x) => x.id === b.id)?.redemptionCount).toBe(
      0,
    );
  });

  it('refuses a coupon belonging to another business', async () => {
    const c = db.insert('coupon', {
      restaurantId: 'r-2',
      code: 'X',
      discountType: 'flat',
      discountValue: 10,
    });
    await expect(checkout(c.id)).rejects.toThrow(/invalid coupon/i);
  });

  it('the checkout preview also counts a guest by phone', async () => {
    const c = seedCoupon({ perCustomerLimit: 1 });
    await checkout(c.id, { phone: '9876543210' });
    await expect(
      service.validateAndCompute('r-1', 'SAVE10', {
        subtotal: 500,
        orderType: 'takeaway',
        customerPhone: '+919876543210',
      }),
    ).rejects.toThrow(/already used/i);
  });

  it('cancelling the order releases the redemption exactly once', async () => {
    const c = seedCoupon({ totalRedemptionLimit: 1, perCustomerLimit: 1 });
    const orderId = await checkout(c.id);
    const listener = new CouponOrderListener(service);
    const event = new OrderStatusChangedEvent(
      'r-1',
      orderId,
      'pending_approval',
      'cancelled',
      {},
    );

    await Promise.all([
      listener.handleOrderStatusChanged(event),
      listener.handleOrderStatusChanged(event),
    ]);

    expect(db.tables.couponRedemption).toHaveLength(0);
    expect(db.tables.coupon[0].redemptionCount).toBe(0);
    // The limit is free again.
    await expect(checkout(c.id)).resolves.toBeDefined();
  });

  describe('re-validates under the coupon lock (review item 6)', () => {
    it('refuses a coupon deactivated after the preview', async () => {
      const c = seedCoupon();
      db.tables.coupon[0].active = false;
      await expect(checkout(c.id)).rejects.toThrow(/invalid coupon/i);
      expect(db.tables.order).toHaveLength(0);
    });

    it('refuses a coupon that expired after the preview', async () => {
      const c = seedCoupon({ validUntil: new Date(Date.now() - 1000) });
      await expect(checkout(c.id)).rejects.toThrow(/expired/i);
    });

    it('refuses when the discount the order was priced with is not what the coupon gives now', async () => {
      const c = seedCoupon({ discountValue: 10 });
      db.tables.coupon[0].discountValue = 50; // edited after the preview
      await expect(checkout(c.id, { discountAmount: 10 })).rejects.toThrow(
        /changed/i,
      );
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
      await expect(checkout(c.id, { subtotal: 500 })).rejects.toThrow(
        /minimum/i,
      );
    });

    it('refuses a free-delivery coupon on a takeaway order', async () => {
      const c = seedCoupon({ discountType: 'free_delivery', discountValue: 0 });
      await expect(
        checkout(c.id, { orderType: 'takeaway', discountAmount: 0 }),
      ).rejects.toThrow(/delivery orders only/i);
    });

    it('refuses first-order-only when the customer already has an order', async () => {
      const c = seedCoupon({ firstOrderOnly: true });
      db.insert('order', {
        restaurantId: 'r-1',
        customerId: 'cust-9876543210',
        status: 'completed',
      });
      await expect(checkout(c.id)).rejects.toThrow(/first order/i);
    });

    it('ignores cancelled prior orders for first-order-only', async () => {
      const c = seedCoupon({ firstOrderOnly: true });
      db.insert('order', {
        restaurantId: 'r-1',
        customerId: 'cust-9876543210',
        status: 'cancelled',
      });
      await expect(checkout(c.id)).resolves.toBeDefined();
    });

    it('two concurrent first orders with two different first-order coupons: only one succeeds', async () => {
      db.insert('customer', { id: 'cust-1', restaurantId: 'r-1' });
      const a = seedCoupon({ code: 'WELCOME', firstOrderOnly: true });
      const b = seedCoupon({ code: 'HELLO', firstOrderOnly: true });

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
      const c = seedCoupon({ firstOrderOnly: true });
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

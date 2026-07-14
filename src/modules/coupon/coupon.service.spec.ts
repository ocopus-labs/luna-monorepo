import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { CouponService } from './coupon.service';
import { PrismaService } from '../prisma/prisma.service';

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

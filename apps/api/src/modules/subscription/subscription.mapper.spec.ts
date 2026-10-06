import { Prisma } from '@prisma/client';
import {
  limitOrNull,
  toPlanDto,
  toSubscriptionDto,
  toUsageDto,
} from './subscription.mapper';
import { UsageTrackingService } from './usage-tracking.service';

/**
 * Billing responses (PRD 18 BIL-FR-*): limits go out as `null` = unlimited,
 * `0` = not included, never the stored `-1`; prices are two-place strings
 * whether the row came from Prisma or from the JSON plans cache; internal
 * columns (Dodo product id, status, visibility) stay off the wire.
 */
const PRO = {
  id: 'p-pro',
  name: 'PRO',
  slug: 'pro',
  displayName: 'Pro',
  description: null,
  priceMonthly: new Prisma.Decimal('2499'),
  priceYearly: new Prisma.Decimal('24990.5'),
  currency: 'INR',
  dodoProductId: 'pdt_secret',
  maxLocations: 5,
  maxTeamMembers: 0,
  maxOrdersPerMonth: -1,
  features: { kitchenDisplay: true, analytics: 'advanced', extra: 'x' },
  isPublic: true,
  sortOrder: 1,
  status: 'active',
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('limitOrNull', () => {
  it.each([
    [-1, null],
    [-5, null],
    [null, null],
    [undefined, null],
    [0, 0],
    [100, 100],
  ])('%p -> %p', (input, expected) => {
    expect(limitOrNull(input as number | null | undefined)).toBe(expected);
  });
});

describe('toPlanDto', () => {
  it('maps unlimited to null, keeps 0 as not included, formats prices', () => {
    const dto = toPlanDto(PRO as never);

    expect(dto).toEqual({
      id: 'p-pro',
      name: 'PRO',
      slug: 'pro',
      displayName: 'Pro',
      description: null,
      priceMonthly: '2499.00',
      priceYearly: '24990.50',
      currency: 'INR',
      purchasable: true,
      maxLocations: 5,
      maxTeamMembers: 0,
      maxOrdersPerMonth: null,
      features: {
        kitchenDisplay: true,
        analytics: 'advanced',
        inventory: false,
        expenses: false,
        api: false,
        whiteLabel: false,
      },
      sortOrder: 1,
    });
    expect(dto).not.toHaveProperty('dodoProductId');
    expect(dto).not.toHaveProperty('status');
  });

  it('handles a row read back from the JSON cache (Decimal as string)', () => {
    const cached = JSON.parse(
      JSON.stringify({ ...PRO, dodoProductId: null, priceYearly: null }),
    );

    const dto = toPlanDto(cached);

    expect(dto.priceMonthly).toBe('2499.00');
    expect(dto.priceYearly).toBeNull();
    expect(dto.purchasable).toBe(false);
  });
});

describe('toSubscriptionDto', () => {
  it('carries the cancel/trial state and the mapped plan', () => {
    const end = new Date('2026-11-01T00:00:00Z');
    const dto = toSubscriptionDto({
      id: 's-1',
      userId: 'u-1',
      planId: 'p-pro',
      status: 'past_due',
      currentPeriodStart: new Date('2026-10-01T00:00:00Z'),
      currentPeriodEnd: end,
      cancelAtPeriodEnd: true,
      canceledAt: null,
      trialStart: null,
      trialEnd: null,
      dodoSubscriptionId: 'sub_1',
      dodoCustomerId: 'cus_1',
      metadata: null,
      franchiseId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      plan: PRO,
    } as never);

    expect(dto).toEqual(
      expect.objectContaining({
        status: 'past_due',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: end,
        canceledAt: null,
        trialEnd: null,
      }),
    );
    expect(dto.plan.maxOrdersPerMonth).toBeNull();
    expect(dto).not.toHaveProperty('dodoSubscriptionId');
  });
});

describe('toUsageDto', () => {
  it('turns -1 limits into null and keeps 0', () => {
    const periodStart = new Date('2026-10-01T00:00:00Z');
    const periodEnd = new Date('2026-10-31T23:59:59Z');

    expect(
      toUsageDto({
        ordersThisMonth: 42,
        orderLimit: -1,
        locationsCount: 2,
        locationLimit: 0,
        teamMembersCount: 9,
        largestTeamSize: 6,
        teamMemberLimit: 15,
        periodStart,
        periodEnd,
      }),
    ).toEqual({
      ordersThisMonth: 42,
      orderLimit: null,
      locationsCount: 2,
      locationLimit: 0,
      teamMembersCount: 9,
      largestTeamSize: 6,
      teamMemberLimit: 15,
      periodStart,
      periodEnd,
    });
  });
});

describe('UsageTrackingService.getCurrentUsage team counts', () => {
  it('reports the total and the largest team (the limit is per business)', async () => {
    const prisma = {
      subscription: {
        findFirst: jest.fn().mockResolvedValue({
          id: 's-1',
          plan: { maxOrdersPerMonth: -1, maxLocations: 5, maxTeamMembers: 5 },
        }),
      },
      restaurant: {
        findMany: jest.fn().mockResolvedValue([{ id: 'b-1' }, { id: 'b-2' }]),
      },
      usageRecord: {
        findMany: jest.fn().mockResolvedValue([{ ordersCount: 3 }]),
      },
      businessUser: {
        groupBy: jest.fn().mockResolvedValue([
          { restaurantId: 'b-1', _count: { _all: 4 } },
          { restaurantId: 'b-2', _count: { _all: 3 } },
        ]),
      },
    };
    const service = new UsageTrackingService(prisma as never);

    const usage = await service.getCurrentUsage('u-1');

    expect(usage).toEqual(
      expect.objectContaining({
        ordersThisMonth: 3,
        orderLimit: -1,
        locationsCount: 2,
        teamMembersCount: 7,
        largestTeamSize: 4,
        teamMemberLimit: 5,
      }),
    );
    expect(toUsageDto(usage).orderLimit).toBeNull();
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await -- hand-built prisma and hqScope mocks */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/franchise', () => ({
  FranchiseService: class FranchiseService {},
}));
const mockHqScope = jest.fn();
jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual('src/lib/franchise'),
  hqScope: (...args: unknown[]) => mockHqScope(...args),
}));

import { PromotionService } from './promotion.service';

const outlet = (over: Record<string, unknown>) => ({
  businessId: 'b-1',
  currency: 'INR',
  name: 'Andheri',
  slug: 'trendz-andheri',
  status: 'active',
  kind: 'store',
  relation: 'company',
  hqAccess: 'manager',
  ...over,
});

function setup(
  role: string,
  outlets: Record<string, unknown>[],
  rows: any[],
  brandCurrency: string | null = 'INR',
) {
  mockHqScope.mockResolvedValue({ role, outlets });
  const prisma = {
    business: { findMany: jest.fn(async () => rows) },
    franchise: {
      // Is the brand catalog in this currency?
      count: jest.fn(async ({ where }: any) =>
        where.catalog.is.currency === brandCurrency ? 1 : 0,
      ),
    },
  };
  const service = new PromotionService(
    prisma as never,
    { create: jest.fn() } as never,
    {} as never,
  );
  return { service, prisma };
}

describe('PromotionService.reachForFranchise (QA HQ-1)', () => {
  beforeEach(() => mockHqScope.mockReset());

  it('lists the brand’s stores that have Promotions off', async () => {
    const { service, prisma } = setup(
      'franchise_owner',
      [
        outlet({ businessId: 'b-1', name: 'Andheri' }),
        outlet({ businessId: 'b-2', name: 'Bandra', slug: 'trendz-bandra' }),
        outlet({ businessId: 'dc', name: 'DC', kind: 'warehouse' }),
        outlet({ businessId: 'b-3', name: 'Thane' }),
        // A store in another currency never gets the brand's (₹) schemes.
        outlet({ businessId: 'b-4', name: 'London', currency: 'GBP' }),
      ],
      [
        { id: 'b-1', type: 'retail', enabledFeatures: ['pos'] },
        { id: 'b-2', type: 'retail', enabledFeatures: ['pos', 'promotions'] },
        // b-3 left the brand since the scope was read: not returned.
      ],
    );

    const reach = await service.reachForFranchise('f-1', 'u-1');

    expect(mockHqScope).toHaveBeenCalledWith(prisma, 'f-1', 'u-1', {
      activeOnly: true,
    });
    // Warehouses never sell: not asked about.
    expect(prisma.business.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['b-1', 'b-2', 'b-3'] },
        franchiseId: 'f-1',
      },
      select: { id: true, type: true, enabledFeatures: true },
    });
    expect(reach).toEqual({
      brandStores: 2,
      promotionsOff: [
        {
          businessId: 'b-1',
          name: 'Andheri',
          type: 'retail',
          slug: 'trendz-andheri',
          canEnable: true,
        },
      ],
    });
  });

  it('only the owner of a company outlet can turn it on from HQ', async () => {
    const { service } = setup(
      'area_manager',
      [outlet({ businessId: 'b-1' })],
      [{ id: 'b-1', type: 'retail', enabledFeatures: [] }],
    );
    const reach = await service.reachForFranchise('f-1', 'u-2');
    expect(reach.promotionsOff[0].canEnable).toBe(false);

    const franchisee = setup(
      'franchise_owner',
      [outlet({ businessId: 'b-1', relation: 'franchisee' })],
      [{ id: 'b-1', type: 'retail', enabledFeatures: [] }],
    );
    expect(
      (await franchisee.service.reachForFranchise('f-1', 'u-1'))
        .promotionsOff[0].canEnable,
    ).toBe(false);
  });

  it('no brand catalog: brand schemes apply nowhere, so no store is counted', async () => {
    const { service, prisma } = setup(
      'franchise_owner',
      [outlet({ businessId: 'b-1' })],
      [],
      null,
    );
    expect(await service.reachForFranchise('f-1', 'u-1')).toEqual({
      brandStores: 0,
      promotionsOff: [],
    });
    expect(prisma.business.findMany).not.toHaveBeenCalled();
  });

  it('no stores in scope: nothing read, nothing to warn about', async () => {
    const { service, prisma } = setup(
      'viewer',
      [outlet({ businessId: 'dc', kind: 'warehouse' })],
      [],
    );
    expect(await service.reachForFranchise('f-1', 'u-3')).toEqual({
      brandStores: 0,
      promotionsOff: [],
    });
    expect(prisma.business.findMany).not.toHaveBeenCalled();
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma mocks */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/franchise', () => ({
  FranchiseService: class FranchiseService {},
}));

import { PromotionService } from './promotion.service';

const now = new Date('2026-10-25T10:00:00.000Z');
const baseRow = (over: Record<string, any> = {}) => ({
  id: 'p-1',
  name: 'Season sale',
  kind: 'percent_off',
  rule: { value: 20 },
  stackable: false,
  priority: 0,
  startsOn: null,
  endsOn: null,
  days: [],
  fromTime: null,
  toTime: null,
  businessId: 'b-1',
  franchiseId: null,
  active: true,
  version: 1,
  updatedAt: now,
  ...over,
});

function setup(rows: Record<string, any>[] = []) {
  const prisma = {
    // The outlet's currency (brand schemes reach it only in that currency).
    business: {
      findUnique: jest.fn<Promise<any>, [any]>(async () => ({
        currency: 'INR',
      })),
    },
    promotion: {
      findMany: jest.fn<Promise<any>, [any]>(async () => rows),
      count: jest.fn<Promise<number>, [any]>(async () => 0),
      findFirst: jest.fn<Promise<any>, [any]>(async () => rows[0] ?? null),
      create: jest.fn(async ({ data }: any) =>
        baseRow({ ...data, id: 'p-new' }),
      ),
      updateMany: jest.fn<Promise<any>, [any]>(async () => ({ count: 1 })),
    },
    franchiseAuditLog: { create: jest.fn(async () => ({ id: 'a-1' })) },
  };
  const audit = { create: jest.fn() };
  const franchises = {
    validateFranchiseAccess: jest.fn(),
    assertHqWritable: jest.fn(),
  };
  const service = new PromotionService(
    prisma as never,
    audit as never,
    franchises as never,
  );
  return { service, prisma, audit, franchises };
}

describe('PromotionService (RX-21)', () => {
  it('creates an outlet scheme with only the figures its kind uses, audited', async () => {
    const { service, prisma, audit } = setup();
    const out = await service.createForBusiness(
      'b-1',
      {
        name: ' Buy 2 get 1 ',
        kind: 'buy_x_get_y',
        buyQty: 2,
        getQty: 1,
        value: 50,
        target: { categoryIds: ['c-1'] },
        startsOn: '2026-11-01',
        days: [6, 0, 6],
      },
      'u-1',
    );
    const data = prisma.promotion.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: 'b-1',
      name: 'Buy 2 get 1',
      kind: 'buy_x_get_y',
      rule: { buyQty: 2, getQty: 1, target: { categoryIds: ['c-1'] } },
      days: [0, 6],
      createdBy: 'u-1',
    });
    expect(data.rule.value).toBeUndefined();
    expect((data.startsOn as Date).toISOString()).toBe(
      '2026-11-01T00:00:00.000Z',
    );
    expect(out.scope).toBe('outlet');
    expect(audit.create).toHaveBeenCalledWith(
      'b-1',
      'u-1',
      'promotion.created',
      'promotion',
      'p-new',
      expect.any(Object),
    );
  });

  it('refuses a scheme its kind can’t price (400 PROMOTION_INVALID, the field named)', async () => {
    const { service, prisma } = setup();
    await expect(
      service.createForBusiness(
        'b-1',
        { name: 'x', kind: 'percent_off', value: 120 },
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_INVALID', details: { field: 'value' } },
    });
    await expect(
      service.createForBusiness(
        'b-1',
        {
          name: 'x',
          kind: 'bill_tier',
          tiers: [{ minSubtotal: 500, type: 'fixed', value: 900 }],
        },
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_INVALID', details: { field: 'tiers' } },
    });
    expect(prisma.promotion.create).not.toHaveBeenCalled();
  });

  it('lists own and brand schemes, scoped to the business; brand ones read-only', async () => {
    const { service, prisma } = setup([
      baseRow(),
      baseRow({ id: 'p-2', businessId: null, franchiseId: 'f-1' }),
    ]);
    const list = await service.listForBusiness('b-1');
    const where = prisma.promotion.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { businessId: 'b-1' },
      // QA HQ-1: brand membership is `franchise_id` (LOC-1), in the
      // brand catalog's currency.
      {
        franchise: {
          businesses: { some: { id: 'b-1' } },
          catalog: { is: { currency: 'INR' } },
        },
      },
    ]);
    expect(list.map((p) => [p.id, p.scope, p.editable])).toEqual([
      ['p-1', 'outlet', true],
      ['p-2', 'brand', false],
    ]);
  });

  it('an outlet can’t change its brand’s scheme (403 PROMOTION_BRAND_OWNED)', async () => {
    const { service, prisma } = setup([
      baseRow({ businessId: null, franchiseId: 'f-1' }),
    ]);
    await expect(
      service.updateForBusiness('b-1', 'p-1', { active: false }, 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_BRAND_OWNED' },
    });
    await expect(
      service.archiveForBusiness('b-1', 'p-1', 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_BRAND_OWNED' },
    });
    expect(prisma.promotion.updateMany).not.toHaveBeenCalled();
  });

  it('an edit merges into the stored rule, re-validated, scoped to its owner', async () => {
    const { service, prisma } = setup([baseRow()]);
    await service.updateForBusiness(
      'b-1',
      'p-1',
      { kind: 'amount_off', value: 100 },
      'u-1',
    );
    const call = prisma.promotion.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({
      id: 'p-1',
      businessId: 'b-1',
      archivedAt: null,
    });
    expect(call.data).toMatchObject({
      kind: 'amount_off',
      rule: { value: 100 },
      version: { increment: 1 },
    });
  });

  it('an unknown id is 404 PROMOTION_NOT_FOUND', async () => {
    const { service } = setup([]);
    await expect(
      service.updateForBusiness('b-1', 'nope', { active: false }, 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_NOT_FOUND' },
    });
  });

  it('brand HQ writes need the owner role and the RX-36 coverage gate', async () => {
    const { service, prisma, franchises } = setup();
    await service.createForFranchise(
      'f-1',
      { name: 'Brand sale', kind: 'percent_off', value: 10 },
      'u-hq',
    );
    expect(franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'u-hq',
      'f-1',
      ['franchise_owner'],
    );
    expect(franchises.assertHqWritable).toHaveBeenCalledWith('f-1', 'u-hq');
    expect(prisma.promotion.create.mock.calls[0][0].data.franchiseId).toBe(
      'f-1',
    );
    expect(
      prisma.promotion.create.mock.calls[0][0].data.businessId,
    ).toBeUndefined();

    franchises.assertHqWritable.mockRejectedValueOnce(
      Object.assign(new Error('no'), { status: 403 }),
    );
    await expect(
      service.createForFranchise(
        'f-1',
        { name: 'Brand sale', kind: 'percent_off', value: 10 },
        'u-hq',
      ),
    ).rejects.toThrow('no');
    expect(prisma.promotion.create).toHaveBeenCalledTimes(1);
  });

  it('brand HQ archives only its own rows', async () => {
    const { service, prisma } = setup();
    prisma.promotion.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.archiveForFranchise('f-1', 'p-x', 'u-hq'),
    ).rejects.toMatchObject({
      response: { code: 'PROMOTION_NOT_FOUND' },
    });
    expect(prisma.promotion.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'p-x',
      franchiseId: 'f-1',
    });
  });

  it('refuses a 201st live scheme (409 PROMOTION_LIMIT_REACHED)', async () => {
    const { service, prisma } = setup();
    prisma.promotion.count.mockResolvedValueOnce(200);
    await expect(
      service.createForBusiness(
        'b-1',
        { name: 'One more', kind: 'percent_off', value: 5 },
        'u-1',
      ),
    ).rejects.toMatchObject({ response: { code: 'PROMOTION_LIMIT_REACHED' } });
    expect(prisma.promotion.count.mock.calls[0][0].where).toEqual({
      businessId: 'b-1',
      archivedAt: null,
    });
    expect(prisma.promotion.create).not.toHaveBeenCalled();
  });
});

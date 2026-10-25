import { BadRequestException, NotFoundException } from '@nestjs/common';
import { readCategories } from 'src/modules/catalog';
import { CommissionService } from './commission.service';

// RX-20: the category check reads the business's categories through the
// catalog module (its scope); stubbed here.
jest.mock('src/modules/catalog', () => ({
  readCategories: jest.fn(),
}));

const REST = 'r-1';
const ACTOR = 'u-1';
const FROM = new Date('2026-08-01T00:00:00.000Z');
const TO = new Date('2026-09-01T00:00:00.000Z');

const makePrismaMock = () => ({
  staffCommission: { findMany: jest.fn().mockResolvedValue([]) },
  businessUser: {
    findFirst: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    update: jest.fn(),
  },
});

const makeAuditMock = () => ({ create: jest.fn() });

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'sc-1',
    businessUserId: 'bu-1',
    orderId: 'ord-1',
    appointmentId: 'apt-1',
    itemName: "Women's Haircut",
    basisAmount: 1000,
    rateType: 'percentage',
    rateValue: 40,
    amount: 400,
    currency: 'INR',
    source: 'staff',
    earnedAt: new Date('2026-08-04T09:30:00.000Z'),
    businessUser: { id: 'bu-1', user: { name: 'Priya', email: 'p@salon.in' } },
    order: { orderNumber: 'ORD-1' },
    ...over,
  };
}

describe('CommissionService', () => {
  let svc: CommissionService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: ReturnType<typeof makeAuditMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = makeAuditMock();
    svc = new CommissionService(prisma as never, audit as never);
  });

  describe('report', () => {
    const teamMember = (over: Record<string, unknown> = {}) => ({
      id: 'bu-1',
      commissionType: 'percentage',
      commissionValue: 40,
      user: { name: 'Priya', email: 'p@salon.in' },
      ...over,
    });

    beforeEach(() => {
      prisma.businessUser.findMany.mockResolvedValue([teamMember()]);
    });

    it('scopes the period query by restaurant', async () => {
      await svc.report(REST, FROM, TO);
      const [{ where }] = prisma.staffCommission.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.businessId).toBe(REST);
    });

    it('bounds the period half-open', async () => {
      // `lte` would put a row landing exactly on midnight in two pay periods,
      // and pay it twice.
      await svc.report(REST, FROM, TO);
      const [{ where }] = prisma.staffCommission.findMany.mock.calls[0] as [
        { where: { earnedAt: Record<string, Date> } },
      ];
      expect(where.earnedAt).toEqual({ gte: FROM, lt: TO });
    });

    it('refuses a period that ends before it starts', async () => {
      await expect(svc.report(REST, TO, FROM)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses a zero-length period', async () => {
      await expect(svc.report(REST, FROM, FROM)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('totals one member across their lines', async () => {
      prisma.staffCommission.findMany.mockResolvedValue([
        row({ amount: 400 }),
        row({ id: 'sc-2', amount: 250, basisAmount: 1000 }),
      ]);

      const result = await svc.report(REST, FROM, TO);

      expect(result.staff).toHaveLength(1);
      expect(result.staff[0].total).toEqual({ INR: 650 });
      expect(result.staff[0].lineCount).toBe(2);
    });

    it('keeps currencies apart rather than summing them', async () => {
      // A franchise can span countries. Adding INR to AED produces a number
      // that is wrong in both.
      prisma.staffCommission.findMany.mockResolvedValue([
        row({ amount: 400, currency: 'INR' }),
        row({ id: 'sc-2', amount: 30, currency: 'AED' }),
      ]);

      const result = await svc.report(REST, FROM, TO);

      expect(result.staff[0].total).toEqual({ INR: 400, AED: 30 });
      expect(result.total).toEqual({ INR: 400, AED: 30 });
    });

    it('reports what the rates were applied to', async () => {
      prisma.staffCommission.findMany.mockResolvedValue([row()]);
      const result = await svc.report(REST, FROM, TO);
      expect(result.staff[0].basis).toEqual({ INR: 1000 });
    });

    it('separates members', async () => {
      prisma.businessUser.findMany.mockResolvedValue([
        teamMember(),
        teamMember({
          id: 'bu-2',
          commissionValue: 25,
          user: { name: 'Amit', email: 'a@x.in' },
        }),
      ]);
      prisma.staffCommission.findMany.mockResolvedValue([
        row({ businessUserId: 'bu-1', amount: 400 }),
        row({
          id: 'sc-2',
          businessUserId: 'bu-2',
          amount: 250,
          businessUser: { id: 'bu-2', user: { name: 'Amit', email: 'a@x.in' } },
        }),
      ]);

      const result = await svc.report(REST, FROM, TO);

      expect(result.staff.map((s) => [s.name, s.total])).toEqual([
        ['Priya', { INR: 400 }],
        ['Amit', { INR: 250 }],
      ]);
    });

    it('falls back to the email when a member has no name', async () => {
      prisma.businessUser.findMany.mockResolvedValue([
        teamMember({ user: { name: null, email: 'p@salon.in' } }),
      ]);
      const result = await svc.report(REST, FROM, TO);
      expect(result.staff[0].name).toBe('p@salon.in');
    });

    describe('who appears on it', () => {
      it('lists an active member who earned nothing, at zero', async () => {
        // Someone off sick all month belongs on the report. Omitting them
        // reads as a bug the first time it happens.
        const result = await svc.report(REST, FROM, TO);
        expect(result.staff).toHaveLength(1);
        expect(result.staff[0]).toMatchObject({
          businessUserId: 'bu-1',
          total: {},
          lineCount: 0,
        });
      });

      it('only lists active members of this business', async () => {
        await svc.report(REST, FROM, TO);
        const [{ where }] = prisma.businessUser.findMany.mock.calls[0] as [
          { where: Record<string, unknown> },
        ];
        expect(where).toEqual({ businessId: REST, status: 'active' });
      });

      it('keeps someone who earned but has since left', async () => {
        // They are still owed the money.
        prisma.businessUser.findMany.mockResolvedValue([]);
        prisma.staffCommission.findMany.mockResolvedValue([
          row({ amount: 400 }),
        ]);

        const result = await svc.report(REST, FROM, TO);

        expect(result.staff).toHaveLength(1);
        expect(result.staff[0]).toMatchObject({
          businessUserId: 'bu-1',
          total: { INR: 400 },
          // No current rate, because there is no current membership.
          commissionType: null,
        });
      });

      it('does not list a departed member twice', async () => {
        prisma.staffCommission.findMany.mockResolvedValue([
          row({ amount: 400 }),
        ]);
        const result = await svc.report(REST, FROM, TO);
        expect(result.staff).toHaveLength(1);
        expect(result.staff[0].total).toEqual({ INR: 400 });
      });
    });

    describe('the rates it carries', () => {
      it('includes each member’s current rate', async () => {
        const result = await svc.report(REST, FROM, TO);
        expect(result.staff[0]).toMatchObject({
          commissionType: 'percentage',
          commissionValue: 40,
        });
      });

      it('reports no rate for a member who is not on commission', async () => {
        prisma.businessUser.findMany.mockResolvedValue([
          teamMember({ commissionType: null, commissionValue: null }),
        ]);
        const result = await svc.report(REST, FROM, TO);
        expect(result.staff[0].commissionType).toBeNull();
        expect(result.staff[0].commissionValue).toBeNull();
      });

      it('reads them from the payroll query, never the team list', async () => {
        // Deliberately not on `TeamMember`: every role that can list the team
        // would then be able to read what colleagues are paid. They live
        // behind the payroll roles on CommissionController instead.
        await svc.report(REST, FROM, TO);
        const [{ select }] = prisma.businessUser.findMany.mock.calls[0] as [
          { select: Record<string, unknown> },
        ];
        expect(select.commissionType).toBe(true);
        expect(select.commissionValue).toBe(true);
      });
    });

    it('is all zeroes for a salon that has configured nothing', async () => {
      const result = await svc.report(REST, FROM, TO);
      expect(result.total).toEqual({});
      expect(result.staff.every((s) => s.lineCount === 0)).toBe(true);
    });
  });

  describe('statement', () => {
    beforeEach(() => {
      prisma.businessUser.findFirst.mockResolvedValue({ id: 'bu-1' });
    });

    it('refuses a member from another business', async () => {
      prisma.businessUser.findFirst.mockResolvedValue(null);
      await expect(
        svc.statement(REST, 'bu-elsewhere', FROM, TO),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.staffCommission.findMany).not.toHaveBeenCalled();
    });

    it('checks the member against this restaurant specifically', async () => {
      await svc.statement(REST, 'bu-1', FROM, TO);
      expect(prisma.businessUser.findFirst).toHaveBeenCalledWith({
        where: { id: 'bu-1', businessId: REST },
        select: { id: true },
      });
    });

    it('scopes the lines by restaurant as well as by member', async () => {
      await svc.statement(REST, 'bu-1', FROM, TO);
      const [{ where }] = prisma.staffCommission.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.businessId).toBe(REST);
      expect(where.businessUserId).toBe('bu-1');
    });

    it('shows the rate that was applied to each line', async () => {
      // "Why is this one 15% when I'm on 40%?" has to be answerable from the
      // row, because the rule that produced it may since have changed.
      prisma.staffCommission.findMany.mockResolvedValue([
        row({ rateType: 'percentage', rateValue: 15, source: 'service' }),
      ]);

      const result = await svc.statement(REST, 'bu-1', FROM, TO);

      expect(result.lines[0]).toMatchObject({
        rateType: 'percentage',
        rateValue: 15,
        basisAmount: 1000,
        source: 'service',
        orderNumber: 'ORD-1',
      });
    });

    it('totals per currency', async () => {
      prisma.staffCommission.findMany.mockResolvedValue([
        row({ amount: 400, currency: 'INR' }),
        row({ id: 'sc-2', amount: 30, currency: 'AED' }),
      ]);
      const result = await svc.statement(REST, 'bu-1', FROM, TO);
      expect(result.total).toEqual({ INR: 400, AED: 30 });
    });
  });

  describe('setRate', () => {
    const member = (over: Record<string, unknown> = {}) => ({
      id: 'bu-1',
      commissionType: null,
      commissionValue: null,
      ...over,
    });

    beforeEach(() => {
      prisma.businessUser.findFirst.mockResolvedValue(member());
      prisma.businessUser.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => ({
          id: 'bu-1',
          ...data,
        }),
      );
    });

    it('refuses a member from another business', async () => {
      prisma.businessUser.findFirst.mockResolvedValue(null);
      await expect(
        svc.setRate(REST, ACTOR, 'bu-elsewhere', {
          commissionType: 'percentage',
          commissionValue: 40,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.businessUser.update).not.toHaveBeenCalled();
    });

    it('sets a percentage rate', async () => {
      const result = await svc.setRate(REST, ACTOR, 'bu-1', {
        commissionType: 'percentage',
        commissionValue: 40,
      });
      expect(result).toEqual({
        businessUserId: 'bu-1',
        commissionType: 'percentage',
        commissionValue: 40,
      });
    });

    it('clears the rate when the type is null', async () => {
      // Not a value of 0: that means "on commission, earning nothing", which
      // behaves differently the moment a per-service rate is added.
      prisma.businessUser.findFirst.mockResolvedValue(
        member({ commissionType: 'percentage', commissionValue: 40 }),
      );

      const result = await svc.setRate(REST, ACTOR, 'bu-1', {
        commissionType: null,
      });

      expect(result.commissionType).toBeNull();
      expect(result.commissionValue).toBeNull();
    });

    it('refuses a type with no value', async () => {
      await expect(
        svc.setRate(REST, ACTOR, 'bu-1', { commissionType: 'flat' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.businessUser.update).not.toHaveBeenCalled();
    });

    it('refuses a percentage above 100', async () => {
      // A flat 500 is ordinary; a percentage of 500 is a typo, and the money
      // path is not where a typo should first be noticed.
      await expect(
        svc.setRate(REST, ACTOR, 'bu-1', {
          commissionType: 'percentage',
          commissionValue: 500,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows a flat rate above 100', async () => {
      const result = await svc.setRate(REST, ACTOR, 'bu-1', {
        commissionType: 'flat',
        commissionValue: 500,
      });
      expect(result.commissionValue).toBe(500);
    });

    it('audits the change with both sides of it', async () => {
      prisma.businessUser.findFirst.mockResolvedValue(
        member({ commissionType: 'percentage', commissionValue: 40 }),
      );

      await svc.setRate(REST, ACTOR, 'bu-1', {
        commissionType: 'percentage',
        commissionValue: 45,
      });

      const [businessId, actorId, action, resource, resourceId, details] = audit
        .create.mock.calls[0] as [
        string,
        string,
        string,
        string,
        string,
        { from: unknown; to: unknown },
      ];
      expect([businessId, actorId, action, resource, resourceId]).toEqual([
        REST,
        ACTOR,
        'commission.rate_changed',
        'business_user',
        'bu-1',
      ]);
      expect(details.from).toEqual({ type: 'percentage', value: 40 });
      expect(details.to).toEqual({ type: 'percentage', value: 45 });
    });

    it('does not touch commission already earned', async () => {
      // The whole reason every row stores its own rate. A renegotiated split
      // must not restate a pay period that has already been paid out.
      await svc.setRate(REST, ACTOR, 'bu-1', {
        commissionType: 'percentage',
        commissionValue: 45,
      });
      expect(prisma.staffCommission.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('CommissionService category rates (RX-20)', () => {
  const setup = (known = true) => {
    (readCategories as jest.Mock).mockResolvedValue(
      known ? [{ id: 'c-1', name: 'Kurtas' }] : [{ id: 'c-2', name: 'Shirts' }],
    );
    const prisma = {
      commissionCategoryRate: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest
          .fn()
          .mockResolvedValue([
            { categoryId: 'c-1', rateType: 'percentage', rateValue: '3.00' },
          ]),
        upsert: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const audit = { create: jest.fn() };
    return {
      svc: new CommissionService(prisma as never, audit as never),
      prisma,
      audit,
    };
  };

  it('lists the outlet’s rates as numbers', async () => {
    const { svc, prisma } = setup();
    await expect(svc.categoryRates(REST)).resolves.toEqual({
      categories: [
        { categoryId: 'c-1', commissionType: 'percentage', commissionValue: 3 },
      ],
    });
    expect(
      prisma.commissionCategoryRate.findMany.mock.calls[0][0].where,
    ).toEqual({ businessId: REST });
  });

  it('sets a rate on a category of this business’s catalog, audited', async () => {
    const { svc, prisma, audit } = setup();
    await svc.setCategoryRate(REST, ACTOR, 'c-1', {
      commissionType: 'percentage',
      commissionValue: 3,
    });
    expect(readCategories).toHaveBeenCalledWith(prisma, REST);
    expect(prisma.commissionCategoryRate.upsert.mock.calls[0][0]).toMatchObject(
      {
        where: {
          businessId_categoryId: { businessId: REST, categoryId: 'c-1' },
        },
        create: {
          businessId: REST,
          categoryId: 'c-1',
          rateType: 'percentage',
          rateValue: 3,
        },
      },
    );
    expect(audit.create).toHaveBeenCalledWith(
      REST,
      ACTOR,
      'commission.category_rate_changed',
      'catalog_category',
      'c-1',
      expect.any(Object),
    );
  });

  it('404s a category outside this business’s catalog; refuses a bad rate', async () => {
    await expect(
      setup(false).svc.setCategoryRate(REST, ACTOR, 'c-x', {
        commissionType: 'flat',
        commissionValue: 10,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      setup().svc.setCategoryRate(REST, ACTOR, 'c-1', {
        commissionType: 'percentage',
        commissionValue: 101,
      }),
    ).rejects.toMatchObject({ response: { code: 'COMMISSION_RATE_INVALID' } });
    await expect(
      setup().svc.setCategoryRate(REST, ACTOR, 'c-1', {
        commissionType: 'flat',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('commissionType: null removes it', async () => {
    const { svc, prisma } = setup();
    await expect(
      svc.setCategoryRate(REST, ACTOR, 'c-1', { commissionType: null }),
    ).resolves.toEqual({
      categoryId: 'c-1',
      commissionType: null,
      commissionValue: null,
    });
    expect(prisma.commissionCategoryRate.deleteMany).toHaveBeenCalledWith({
      where: { businessId: REST, categoryId: 'c-1' },
    });
  });
});

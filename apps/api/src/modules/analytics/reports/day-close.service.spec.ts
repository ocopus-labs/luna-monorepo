/**
 * CQ-21 (R-19): the day close ("Z report"). It only gathers existing
 * aggregates, so these tests pin who may read it, which business day it
 * reads (the business clock, not UTC) and that each section is the
 * aggregate it names, passed through unchanged.
 */
import { ForbiddenException } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { DayCloseService, DAY_CLOSE_ROLES } from './day-close.service';

const rolledSalesFigures = jest.fn<Promise<unknown>, [unknown, unknown]>();
jest.mock('src/lib/reporting', () => ({
  ...jest.requireActual<object>('src/lib/reporting'),
  rolledSalesFigures: (a: unknown, b: unknown) => rolledSalesFigures(a, b),
}));

interface DrawerWhere {
  businessId: string;
  status: string;
  closedAt: { gte: Date; lt: Date };
}

const TZ = 'Asia/Kolkata';
// 15 Nov 01:30 in India, still 14 Nov in UTC.
const NOW = new Date('2026-11-14T20:00:00Z');

const FIGURES = {
  netSales: 2489,
  grossSales: 2589,
  refunds: 100,
  taxableValue: 2370.48,
  tax: 118.52,
  discounts: 0,
  serviceCharge: 0,
  bills: 4,
  creditNotes: 1,
  averageBill: 647.25,
  invoiceTaxableValue: 2465.71,
  invoiceTax: 123.29,
  creditNoteTaxableValue: 95.23,
  creditNoteTax: 4.77,
  excluded: { count: 0, currencies: [] },
};

function setup(opts: { gst?: boolean; drawers?: boolean } = {}) {
  const { gst = true, drawers = true } = opts;
  const analytics = {
    context: jest.fn().mockResolvedValue({ timeZone: TZ, currency: 'INR' }),
    range: jest.fn((_: string, q: { from: string; to: string }) =>
      Promise.resolve({ range: parseFinanceRange(q.from, q.to, TZ) }),
    ),
  };
  const payments = {
    getPaymentSummary: jest.fn().mockResolvedValue({
      summary: {
        netAmount: 2489,
        grossAmount: 2589,
        refundedAmount: 100,
        byMethod: {
          cash: { count: 2, gross: 1089, refunds: 100, net: 989 },
          upi: { count: 2, gross: 1500, refunds: 0, net: 1500 },
        },
      },
    }),
  };
  const tax = {
    getSettings: jest
      .fn()
      .mockResolvedValue({ enabled: gst, regime: 'gst_india' }),
    getGstSummary: jest.fn().mockResolvedValue({
      rateSummary: [
        {
          rate: 5,
          invoiceCount: 4,
          orderCount: 4,
          taxableValue: 2465.71,
          cgst: 61.65,
          sgst: 61.64,
          igst: 0,
          otherTax: 0,
          totalTax: 123.29,
        },
      ],
    }),
  };
  const session = {
    id: 'd-1',
    openedAt: new Date('2026-11-14T03:30:00Z'),
    closedAt: new Date('2026-11-14T16:30:00Z'),
    openingAmount: '500.00',
    expectedAmount: '1489.00',
    actualAmount: '1480.00',
    difference: '-9.00',
    closedBy: { name: 'Asha' },
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Mehta Fashions' }),
    },
    cashDrawerSession: {
      findFirst: jest.fn().mockResolvedValue(drawers ? { id: 'd-1' } : null),
      findMany: jest.fn().mockResolvedValue(drawers ? [session] : []),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { difference: drawers ? '-9.00' : null } }),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const service = new DayCloseService(
    prisma as never,
    analytics as never,
    payments as never,
    tax as never,
  );
  return { service, prisma, payments, tax };
}

beforeEach(() => {
  rolledSalesFigures.mockReset().mockResolvedValue(FIGURES);
});

describe('CQ-21 day close: who reads it', () => {
  it('is MANAGER and above only', () => {
    expect(new Set(DAY_CLOSE_ROLES)).toEqual(
      new Set([
        USER_ROLES.SUPER_ADMIN,
        USER_ROLES.FRANCHISE_OWNER,
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.MANAGER,
      ]),
    );
  });

  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, ''])(
    'refuses %p with 403 ROLE_REQUIRED and reads no figure',
    async (role) => {
      const { service, payments, prisma } = setup();
      await expect(
        service.getDayClose('b-1', undefined, role, NOW),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(rolledSalesFigures).not.toHaveBeenCalled();
      expect(payments.getPaymentSummary).not.toHaveBeenCalled();
      expect(prisma.cashDrawerSession.findMany).not.toHaveBeenCalled();
    },
  );
});

describe('CQ-21 day close: figures', () => {
  it('defaults to today on the business clock, not UTC', async () => {
    const { service, payments } = setup();
    const r = await service.getDayClose(
      'b-1',
      undefined,
      USER_ROLES.MANAGER,
      NOW,
    );
    expect(r.range).toMatchObject({
      from: '2026-11-15',
      to: '2026-11-15',
      timeZone: TZ,
    });
    expect(rolledSalesFigures.mock.calls[0][1]).toMatchObject({
      businessId: 'b-1',
      currency: 'INR',
      from: '2026-11-15',
      to: '2026-11-15',
      today: '2026-11-15',
    });
    expect(payments.getPaymentSummary).toHaveBeenCalledWith('b-1', {
      from: '2026-11-15',
      to: '2026-11-15',
    });
  });

  it('passes each aggregate through unchanged', async () => {
    const { service, prisma, tax } = setup();
    const r = await service.getDayClose(
      'b-1',
      '2026-11-14',
      USER_ROLES.RESTAURANT_OWNER,
      NOW,
    );
    expect(r.businessName).toBe('Mehta Fashions');
    expect(r.summary).toMatchObject({
      netSales: 2489,
      grossSales: 2589,
      refunds: 100,
      taxableValue: 2370.48,
      tax: 118.52,
      bills: 4,
      creditNotes: 1,
      invoiceTax: 123.29,
      creditNoteTax: 4.77,
    });
    const cash = r.payments.methods.find((m) => m.key === 'cash');
    expect(cash).toEqual({
      key: 'cash',
      label: 'Cash',
      count: 2,
      gross: 1089,
      refunds: 100,
      net: 989,
    });
    expect(r.payments.netAmount).toBe(2489);
    expect(r.drawers).toEqual({
      sessions: [
        {
          id: 'd-1',
          openedAt: '2026-11-14T03:30:00.000Z',
          closedAt: '2026-11-14T16:30:00.000Z',
          closedBy: 'Asha',
          openingAmount: 500,
          expectedAmount: 1489,
          countedAmount: 1480,
          difference: -9,
        },
      ],
      difference: -9,
      stillOpen: 0,
    });
    // Drawers closed inside the business day only, this business only.
    const calls = prisma.cashDrawerSession.findMany.mock.calls as [
      { where: DrawerWhere },
    ][];
    const where = calls[0][0].where;
    expect(where).toMatchObject({ businessId: 'b-1', status: 'closed' });
    expect(where.closedAt.gte.toISOString()).toBe('2026-11-13T18:30:00.000Z');
    expect(where.closedAt.lt.toISOString()).toBe('2026-11-14T18:30:00.000Z');
    expect(tax.getGstSummary).toHaveBeenCalledWith(
      'b-1',
      '2026-11-14',
      '2026-11-14',
    );
    expect(r.taxByRate).toEqual([
      {
        rate: 5,
        invoiceCount: 4,
        taxableValue: 2465.71,
        cgst: 61.65,
        sgst: 61.64,
        igst: 0,
        otherTax: 0,
        totalTax: 123.29,
      },
    ]);
  });

  it('no drawer ever and no GST: those sections are null, not zeros', async () => {
    const { service, tax } = setup({ gst: false, drawers: false });
    const r = await service.getDayClose(
      'b-1',
      undefined,
      USER_ROLES.MANAGER,
      NOW,
    );
    expect(r.drawers).toBeNull();
    expect(r.taxByRate).toBeNull();
    expect(tax.getGstSummary).not.toHaveBeenCalled();
  });
});

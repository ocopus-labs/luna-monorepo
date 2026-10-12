/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/payment/payment.service', () => ({
  PaymentService: class PaymentService {},
}));
const reporting = {
  rolledSalesFigures: jest.fn(),
  rolledSalesBySource: jest.fn(),
  orderCounts: jest.fn(),
  itemSales: jest.fn(),
  rollupPlan: jest.fn(),
};
jest.mock('src/lib/reporting', () => ({
  rolledSalesFigures: (...a: unknown[]) => reporting.rolledSalesFigures(...a),
  rolledSalesBySource: (...a: unknown[]) => reporting.rolledSalesBySource(...a),
  orderCounts: (...a: unknown[]) => reporting.orderCounts(...a),
  itemSales: (...a: unknown[]) => reporting.itemSales(...a),
  rollupPlan: (...a: unknown[]) => reporting.rollupPlan(...a),
}));
jest.mock('src/lib/billing', () => ({
  resolveEntitlement: jest.fn().mockResolvedValue({ tier: 'GROWTH' }),
}));

import { Prisma } from '@prisma/client';
import {
  DailySummaryDataService,
  isClosedWeekday,
  shiftDay,
} from './daily-summary-data.service';

/**
 * WA-05 / R5: the summary reads the very figures Analytics › Sales reads
 * (the rollup library, business currency, business-day window), and adds
 * nothing across currencies.
 */

const sales = (netSales: number, bills: number, excluded = 0) => ({
  netSales,
  bills,
  refunds: 0,
  averageBill: bills ? netSales / bills : null,
  excluded: { count: excluded, currencies: excluded ? ['USD'] : [] },
});

function setup() {
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'biz-1',
        name: 'Apla Adda',
        slug: 'apla-adda',
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        settings: { businessHours: { Monday: { isClosed: true } } },
        enabledFeatures: ['inventory'],
      }),
    },
    cashDrawerSession: {
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 1 },
        _sum: { difference: new Prisma.Decimal('-120.50') },
      }),
      findFirst: jest.fn((args: any) =>
        Promise.resolve(
          args.select?.closedBy
            ? {
                closedAt: new Date('2026-10-11T18:12:00Z'),
                closedBy: { name: 'Ravi Kumar' },
              }
            : { id: 's-1' },
        ),
      ),
    },
    inventoryItem: {
      fields: { parBase: 'par_base' },
      findMany: jest.fn().mockResolvedValue([
        {
          name: 'Cups',
          stockBase: new Prisma.Decimal(40),
          parBase: new Prisma.Decimal(200),
        },
        {
          name: 'Milk',
          stockBase: new Prisma.Decimal(2000),
          parBase: new Prisma.Decimal(10000),
        },
        {
          name: 'Paneer',
          stockBase: new Prisma.Decimal(400),
          parBase: new Prisma.Decimal(3000),
        },
      ]),
      count: jest.fn().mockResolvedValue(3),
    },
  };
  const payments = {
    getPaymentSummary: jest.fn().mockResolvedValue({
      summary: {
        byMethod: {
          upi: { net: 900 },
          cash: { net: 300 },
          aggregator: { net: 450 },
        },
      },
    }),
  };
  return {
    service: new DailySummaryDataService(prisma as never, payments as never),
    prisma,
    payments,
  };
}

describe('DailySummaryDataService', () => {
  beforeEach(() => {
    reporting.rolledSalesFigures.mockImplementation((_p: unknown, q: any) =>
      Promise.resolve(
        q.from === '2026-10-11' ? sales(1650, 6, 1) : sales(1500, 5),
      ),
    );
    reporting.rolledSalesBySource.mockResolvedValue(
      new Map([['aggregator', sales(450, 1)]]),
    );
    reporting.orderCounts.mockResolvedValue({
      orders: 6,
      cancelled: 1,
      open: 0,
      completed: 6,
    });
    reporting.itemSales.mockResolvedValue({
      items: [{ name: 'Chai', quantity: 4 }],
    });
  });

  it('reads the same rollup as Analytics › Sales for the business day', async () => {
    const { service, payments } = setup();
    const now = new Date('2026-10-12T04:00:00Z');
    const b = await service.business('biz-1', now);
    const f = await service.figures(b, '2026-10-11', undefined, now);

    expect(reporting.rolledSalesFigures).toHaveBeenCalledWith(
      expect.anything(),
      {
        restaurantId: 'biz-1',
        timeZone: 'Asia/Kolkata',
        currency: 'INR',
        from: '2026-10-11',
        to: '2026-10-11',
        today: '2026-10-12',
      },
    );
    // Same weekday last week, same definition.
    expect(reporting.rolledSalesFigures).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ from: '2026-10-04', to: '2026-10-04' }),
    );
    // The business day is the Kolkata day, half-open in UTC.
    const window = reporting.orderCounts.mock.calls[0][2];
    expect(window.start.toISOString()).toBe('2026-10-10T18:30:00.000Z');
    expect(window.end.toISOString()).toBe('2026-10-11T18:30:00.000Z');
    expect(payments.getPaymentSummary).toHaveBeenCalledWith('biz-1', {
      from: '2026-10-11',
      to: '2026-10-11',
    });

    expect(f.sales).toEqual({
      netSales: 1650,
      bills: 6,
      refunds: 0,
      averageBill: 275,
      otherCurrencyRows: 1,
    });
    expect(f.lastWeek).toEqual({ netSales: 1500, bills: 5 });
    expect(f.apps).toEqual({ netSales: 450, bills: 1 });
    expect(f.cash).toEqual({
      closedSessions: 1,
      difference: -120.5,
      closedBy: 'Ravi Kumar',
      closedAt: '11:42 pm',
    });
    // Most depleted first, whatever the unit: paneer 13%, cups 20%, milk 20%.
    expect(f.lowStock).toEqual({ names: ['Paneer', 'Cups'], total: 3 });
    expect(f.inventoryAvailable).toBe(true);
    expect(f.closedDay).toBe(false); // a Sunday
  });

  it('treats only configured, closed weekdays as closed', () => {
    const hours = {
      businessHours: {
        monday: { isClosed: true },
        Tuesday: { open: '09:00', close: '22:00' },
      },
    };
    expect(isClosedWeekday(hours, '2026-10-12')).toBe(true); // Monday, any key casing
    expect(isClosedWeekday(hours, '2026-10-13')).toBe(false);
    expect(isClosedWeekday({}, '2026-10-12')).toBe(false);
    expect(isClosedWeekday(null, '2026-10-12')).toBe(false);
  });

  it('shifts calendar days without a zone', () => {
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDay('2026-10-11', -7)).toBe('2026-10-04');
  });

  it('a closed day the rollup holds is ready; anything live is not', async () => {
    const { service } = setup();
    const b = await service.business('biz-1');
    reporting.rollupPlan.mockResolvedValueOnce({
      rolled: ['2026-10-11'],
      live: [],
    });
    await expect(service.isDayRolledUp(b, '2026-10-11')).resolves.toBe(true);
    reporting.rollupPlan.mockResolvedValueOnce({ rolled: [], live: [{}] });
    await expect(service.isDayRolledUp(b, '2026-10-11')).resolves.toBe(false);
  });
});

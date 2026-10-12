/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { AnalyticsChannelsService } from './channels.service';

/**
 * AG-04 sales by channel: each app on its own row beside the in-house
 * sources, on the one definition of sales (invoices − credit-note refunds),
 * with commission only as an estimate from Settings › Online apps.
 */

const sqlText = (q: unknown) => (q as Prisma.Sql).sql;

function setup(opts: {
  invoices: Array<{ key: string; orders: number; gross: number | string }>;
  refunds?: Array<{ key: string; refunds: number | string }>;
  settings?: Record<string, unknown>;
}) {
  const queryRaw = jest.fn((q: Prisma.Sql) =>
    Promise.resolve(
      sqlText(q).includes('FROM refunds rf')
        ? (opts.refunds ?? [])
        : opts.invoices,
    ),
  );
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        settings: opts.settings ?? {},
      }),
    },
    $queryRaw: queryRaw,
  };
  return {
    service: new AnalyticsChannelsService(prisma as never),
    prisma,
    queryRaw,
  };
}

describe('GET …/analytics/channels', () => {
  it('splits app orders by app beside the in-house sources, net of refunds', async () => {
    const { service, queryRaw } = setup({
      invoices: [
        { key: 'pos', orders: 10, gross: '5000.00' },
        { key: 'app:swiggy', orders: 4, gross: '2000.00' },
        { key: 'app:zomato', orders: 2, gross: 900 },
        { key: 'customer_qr', orders: 3, gross: 1200 },
      ],
      refunds: [{ key: 'app:swiggy', refunds: '200.00' }],
      settings: {
        aggregators: {
          channels: [
            { channel: 'swiggy', enabled: true, commissionPct: 25 },
            { channel: 'zomato', enabled: true },
          ],
        },
      },
    });
    const res = await service.getChannels('r-1', {
      from: '2026-10-01',
      to: '2026-10-12',
    });

    // Both reads are tenant- and currency-scoped and key app orders by channel.
    for (const [q] of queryRaw.mock.calls) {
      const sql = sqlText(q);
      expect(sql).toContain("'app:' || COALESCE(o.channel, 'other')");
      expect(sql).toContain('o.currency =');
      expect(sql).toMatch(/restaurant_id IN \(/);
      expect((q as Prisma.Sql).values).toContain('r-1');
    }

    expect(res.rows.map((r) => r.key)).toEqual([
      'pos',
      'customer_qr',
      'swiggy',
      'zomato',
    ]);
    const swiggy = res.rows.find((r) => r.key === 'swiggy')!;
    expect(swiggy).toMatchObject({
      label: 'Swiggy',
      kind: 'app',
      orders: 4,
      grossSales: 2000,
      refunds: 200,
      netSales: 1800,
      averageOrderValue: 500,
      commissionPct: 25,
      estimatedCommission: 450,
      estimatedPayout: 1350,
    });
    // No commission % set: no estimate, rather than a made-up one.
    expect(res.rows.find((r) => r.key === 'zomato')).toMatchObject({
      netSales: 900,
      commissionPct: null,
      estimatedCommission: null,
      estimatedPayout: null,
    });
    expect(res.rows.find((r) => r.key === 'pos')).toMatchObject({
      kind: 'in_house',
      label: 'POS',
      estimatedCommission: null,
    });
    expect(res.totals).toEqual({
      orders: 19,
      grossSales: 9100,
      refunds: 200,
      netSales: 8900,
    });
    expect(res.apps).toEqual({
      orders: 6,
      netSales: 2700,
      estimatedCommission: 450,
    });
    expect(res.commissionIsEstimate).toBe(true);
    expect(res.period).toMatchObject({ from: '2026-10-01', to: '2026-10-12' });
  });

  it('every enabled app shows, at zero, on a day without app orders', async () => {
    const { service } = setup({
      invoices: [{ key: 'pos', orders: 1, gross: 100 }],
    });
    const res = await service.getChannels('r-1', {});
    expect(res.rows.map((r) => [r.key, r.orders])).toEqual([
      ['pos', 1],
      ['swiggy', 0],
      ['zomato', 0],
    ]);
  });
});

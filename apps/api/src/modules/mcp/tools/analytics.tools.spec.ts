import { z } from 'zod';
import { USER_ROLES } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { rangeKeys, registerAnalyticsTools } from './analytics.tools';

/**
 * The MCP analytics tools on the one definition of sales (analytics-brief
 * BE-ANA-24): explicit dates are business-timezone keys passed through as
 * `from`/`to`; managers and owners read the analytics page's trend and
 * breakdown, an ACCOUNTANT key (a revenue role, but not on the analytics
 * page, §4) gets the same days from the revenue-role services, never the
 * page's routes.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function setup(role: string) {
  const tools = new Map<
    string,
    { schema: Record<string, z.ZodTypeAny>; handler: Handler }
  >();
  const server = {
    tool: (
      name: string,
      _d: string,
      schema: Record<string, z.ZodTypeAny>,
      handler: Handler,
    ) => tools.set(name, { schema, handler }),
  };
  const analyticsService = {
    context: jest
      .fn()
      .mockResolvedValue({ timeZone: 'Asia/Kolkata', currency: 'INR' }),
    getTopSellingItems: jest.fn().mockResolvedValue({
      items: [{ key: 'mi-1', name: 'Thali', quantity: 4, value: 1120 }],
    }),
    getDateRangeReport: jest.fn().mockResolvedValue({
      currency: 'INR',
      summary: { netSales: 300 },
      daily: [
        {
          date: '2026-03-01',
          netSales: 100,
          grossSales: 100,
          refunds: 0,
          bills: 1,
        },
        {
          date: '2026-03-02',
          netSales: 200,
          grossSales: 200,
          refunds: 0,
          bills: 2,
        },
      ],
    }),
  };
  const analyticsTrendsService = {
    getTrend: jest.fn().mockResolvedValue({
      currency: 'INR',
      points: [
        {
          from: '2026-03-01',
          to: '2026-03-01',
          netSales: 100,
          bills: 1,
          previous: { netSales: 80 },
        },
      ],
      total: { netSales: 100 },
      previousTotal: { netSales: 80 },
      netSalesChange: { changePct: 25 },
    }),
    getBreakdown: jest.fn().mockResolvedValue({
      rows: [{ label: 'Thali', quantity: 4, value: 1120 }],
    }),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    role,
    hasScope: () => true,
    hasPermission: () => true,
    canDestruct: () => false,
    audit: jest.fn().mockResolvedValue(undefined),
    analyticsService,
    analyticsTrendsService,
    orderService: { getPeakHours: jest.fn(), getRevenueTrends: jest.fn() },
    paymentService: { getPaymentSummary: jest.fn() },
  } as unknown as McpContext;
  registerAnalyticsTools(server as never, ctx);
  const run = (name: string, args: Record<string, unknown>) => {
    const t = tools.get(name);
    if (!t) throw new Error(`no tool ${name}`);
    return t.handler(z.object(t.schema).parse(args));
  };
  return { run, analyticsService, analyticsTrendsService };
}

const MARCH = { startDate: '2026-03-01', endDate: '2026-03-31' };

describe('MCP analytics tools (BE-ANA-24)', () => {
  it('MANAGER: revenue trends read the analytics trend for the asked dates', async () => {
    const { run, analyticsTrendsService, analyticsService } = setup(
      USER_ROLES.MANAGER,
    );
    await run('get-revenue-trends', MARCH);
    expect(analyticsTrendsService.getTrend).toHaveBeenCalledWith(
      'biz-a',
      { from: '2026-03-01', to: '2026-03-31', grain: 'day', compare: 'prev' },
      USER_ROLES.MANAGER,
    );
    expect(analyticsService.getDateRangeReport).not.toHaveBeenCalled();
  });

  it('ACCOUNTANT: the same dates from the revenue-role report, never the page’s routes', async () => {
    const { run, analyticsTrendsService, analyticsService } = setup(
      USER_ROLES.ACCOUNTANT,
    );
    await run('get-revenue-trends', MARCH);
    expect(analyticsService.getDateRangeReport).toHaveBeenCalledWith('biz-a', {
      from: '2026-03-01',
      to: '2026-03-31',
    });
    await run('get-top-selling-items', MARCH);
    expect(analyticsService.getTopSellingItems).toHaveBeenCalledWith(
      'biz-a',
      { from: '2026-03-01', to: '2026-03-31' },
      10,
    );
    expect(analyticsTrendsService.getTrend).not.toHaveBeenCalled();
    expect(analyticsTrendsService.getBreakdown).not.toHaveBeenCalled();
  });

  it('no dates: the last N days ending today on the business calendar', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-09T19:00:00.000Z'));
    try {
      const { run, analyticsTrendsService } = setup(
        USER_ROLES.RESTAURANT_OWNER,
      );
      await run('get-top-selling-items', { days: 7 });
      // 19:00 UTC on 9 Oct is 00:30 on 10 Oct in Kolkata.
      expect(analyticsTrendsService.getBreakdown).toHaveBeenCalledWith(
        'biz-a',
        { from: '2026-10-04', to: '2026-10-10', by: 'item', limit: '10' },
        USER_ROLES.RESTAURANT_OWNER,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('sales summary passes YYYY-MM-DD keys, never a parsed Date', async () => {
    const { run, analyticsService } = setup(USER_ROLES.MANAGER);
    (
      analyticsService as unknown as { getSalesSummary: jest.Mock }
    ).getSalesSummary = jest
      .fn()
      .mockResolvedValue({ summary: { netSales: 1 }, currency: 'INR' });
    await run('get-sales-summary', MARCH);
    expect(
      (analyticsService as unknown as { getSalesSummary: jest.Mock })
        .getSalesSummary,
    ).toHaveBeenCalledWith('biz-a', { from: '2026-03-01', to: '2026-03-31' });
  });
});

describe('rangeKeys: half ranges from the model (assistant bug 2026-11-04)', () => {
  const ctx = {
    businessId: 'b-1',
    analyticsService: {
      context: jest.fn().mockResolvedValue({ timeZone: 'Asia/Kolkata' }),
    },
  } as unknown as Pick<McpContext, 'analyticsService' | 'businessId'>;

  beforeAll(() => {
    jest.useFakeTimers({ now: new Date('2026-11-04T20:00:00Z') }); // 5 Nov 01:30 IST
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('keeps a full range as sent', async () => {
    await expect(
      rangeKeys(ctx, 30, '2026-10-01', '2026-10-31'),
    ).resolves.toEqual({ from: '2026-10-01', to: '2026-10-31' });
  });

  it('ends a start-only range today in the business timezone', async () => {
    await expect(rangeKeys(ctx, 30, '2026-11-01')).resolves.toEqual({
      from: '2026-11-01',
      to: '2026-11-05',
    });
  });

  it('starts an end-only range `days` before the end', async () => {
    await expect(rangeKeys(ctx, 7, undefined, '2026-10-31')).resolves.toEqual({
      from: '2026-10-25',
      to: '2026-10-31',
    });
  });

  it('treats empty strings as missing and trims timestamps to dates', async () => {
    await expect(
      rangeKeys(ctx, 30, '', '2026-10-31T18:30:00Z'),
    ).resolves.toEqual({ from: '2026-10-02', to: '2026-10-31' });
    await expect(rangeKeys(ctx, 30, '', '')).resolves.toEqual({
      from: '2026-10-07',
      to: '2026-11-05',
    });
  });
});

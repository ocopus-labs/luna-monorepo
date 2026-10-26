import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AccountingService } from './accounting.service';
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import { grantedGuestAccess } from 'src/lib/billing/guest-feature.testing';

// Pricing v3 §3.10: provider exports read the plan; granted unless a test
// says otherwise (the fixture has no subscription tables).
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});
import { priceOrder } from 'src/modules/tax/utils/order-pricing';

/**
 * Accounting exports (finance-brief §5.5; BE-FIN-05, -07, -18, -19, -30):
 * the right pricing keys, invoiced orders only, approved/paid expenses only,
 * business-timezone dates, one-day ranges, repeat downloads, audit rows.
 */

type Row = Record<string, any>;

// subtotal 1000, discount 100, service charge 10% (90), GST 5% → tax 49.50.
const PRICING = priceOrder({
  lines: [{ id: 'a', name: 'Thali', amount: 1000, taxRate: 5 }],
  discount: { type: 'fixed', value: 100 },
  serviceChargeRate: 10,
  tax: {
    mode: 'regime',
    regime: 'gst_india',
    regionCode: '29',
    placeOfSupply: '29',
  },
});

function setup(rows: { orders?: Row[]; exportRow?: Row | null } = {}) {
  const store: Row = { export: rows.exportRow ?? null };
  const audit: Row[] = [];
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'Masala Junction',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      }),
    },
    order: {
      findMany: jest.fn().mockResolvedValue(
        rows.orders ?? [
          {
            orderNumber: 'ORD-1',
            invoiceNumber: 'INV/2026-27/0001',
            // 19:00 UTC on 4 Oct = 00:30 IST on 5 Oct.
            invoicedAt: new Date('2026-10-04T19:00:00Z'),
            createdAt: new Date('2026-10-04T18:00:00Z'),
            pricing: PRICING,
            customerInfo: { name: 'Asha' },
            status: 'completed',
            paymentStatus: 'paid',
            orderType: 'takeaway',
          },
        ],
      ),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([
        {
          paymentNumber: 'PAY-1',
          orderNumber: 'ORD-1',
          createdAt: new Date('2026-10-04T19:00:00Z'),
          amount: 1039.5,
          method: 'upi',
          status: 'completed',
          taxDetails: null,
          order: { orderNumber: 'ORD-1', pricing: PRICING },
        },
      ]),
    },
    expense: {
      findMany: jest.fn().mockResolvedValue([
        {
          expenseDate: new Date('2026-10-05T00:00:00Z'),
          title: 'Vegetables',
          vendorName: 'Market',
          amount: 1980,
          taxAmount: null,
          paymentMethod: 'cash',
          status: 'approved',
          category: { name: 'Groceries' },
        },
      ]),
    },
    refund: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'u-1', name: 'Neha Gupta' }]),
    },
    accountingExport: {
      create: jest.fn(({ data }: { data: Row }) => {
        store.export = {
          id: 'x-1',
          createdAt: new Date(),
          ...data,
          downloadCount: 0,
        };
        return Promise.resolve(store.export);
      }),
      updateMany: jest.fn(({ data }: { data: Row; where?: Row }) => {
        const { downloadCount, ...rest } = data;
        Object.assign(store.export, rest);
        if (downloadCount?.increment)
          store.export.downloadCount += downloadCount.increment;
        return Promise.resolve({ count: 1 });
      }),
      findMany: jest.fn(() =>
        Promise.resolve(store.export ? [store.export] : []),
      ),
      findFirst: jest.fn((_args: { where: Row }) =>
        Promise.resolve(store.export),
      ),
      count: jest.fn(() => Promise.resolve(store.export ? 1 : 0)),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: Row }) => {
        audit.push(data);
        return Promise.resolve(data);
      }),
    },
  };
  const service = new AccountingService(prisma as never);
  return { prisma, service, store, audit };
}

const file = (store: Row) =>
  Buffer.from(store.export.fileUrl.split(',')[1], 'base64').toString('utf-8');

describe('BE-FIN-07: the right pricing keys, the right rows', () => {
  // Tally reads the journal since RX-32 (tally/tally-export.spec.ts).
  it.each(['generic', 'zoho', 'xero', 'quickbooks'])(
    '%s: tax 49.50 (and the generic file: discount 100, taxable 990)',
    async (provider) => {
      const { service, store } = setup();
      await service.createExport('r-1', provider, '2026-10-05', '2026-10-05', {
        userId: 'u-1',
      });
      const out = file(store);
      expect(out).toContain('49.50');
      if (provider === 'generic') {
        expect(out).toContain(
          'ORD-1,INV/2026-27/0001,2026-10-05,takeaway,Asha,1000.00,100.00,90.00,990.00,24.75,24.75,0.00,49.50,1039.50,completed,paid',
        );
        expect(out).toContain('Tax on Invoices,49.50');
      }
    },
  );

  it('pricing v3 §3.10: a provider file needs accounting-integrations (assistant path too); CSV never asks', async () => {
    jest
      .mocked(loadGuestFeatureState)
      .mockResolvedValueOnce(grantedGuestAccess({ tier: 'GROWTH' }));
    const { service, prisma } = setup();
    await expect(
      service.createExport('r-1', 'tally', '2026-10-05', '2026-10-05', {
        userId: 'u-1',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'FEATURE_NOT_IN_PLAN',
        feature: 'accounting-integrations',
        details: { provider: 'tally' },
      },
    });
    expect(prisma.accountingExport.create).not.toHaveBeenCalled();
    jest.mocked(loadGuestFeatureState).mockClear();
    await service.createExport('r-1', 'generic', '2026-10-05', '2026-10-05', {
      userId: 'u-1',
    });
    expect(loadGuestFeatureState).not.toHaveBeenCalled();
  });

  it('asks only for invoiced orders, money-taking payments, approved/paid expenses and completed refunds', async () => {
    const { service, prisma } = setup();
    await service.createExport('r-1', 'generic', '2026-10-01', '2026-10-31', {
      userId: 'u-1',
    });
    const o = prisma.order.findMany.mock.calls[0][0].where;
    expect(o).toMatchObject({
      businessId: 'r-1',
      deletedAt: null,
      currency: 'INR',
    });
    // Legacy rows without an invoice date: settled orders only.
    expect(o.OR[2]).toMatchObject({
      invoicedAt: null,
      paymentStatus: { in: ['paid', 'partially_refunded', 'refunded'] },
    });
    const window = {
      gte: new Date('2026-09-30T18:30:00Z'),
      lt: new Date('2026-10-31T18:30:00Z'),
    };
    // OFF-05a: an offline sale's time of supply, else the invoice date.
    expect(o.OR[0]).toEqual({ suppliedAt: window });
    expect(o.OR[1]).toEqual({ suppliedAt: null, invoicedAt: window });
    expect(prisma.payment.findMany.mock.calls[0][0].where).toMatchObject({
      businessId: 'r-1',
      status: { in: ['completed', 'partially_refunded', 'refunded'] },
    });
    expect(prisma.expense.findMany.mock.calls[0][0].where).toEqual({
      businessId: 'r-1',
      currency: 'INR',
      status: { in: ['approved', 'paid'] },
      expenseDate: {
        gte: new Date('2026-10-01T00:00:00Z'),
        lte: new Date('2026-10-31T00:00:00Z'),
      },
    });
    expect(prisma.refund.findMany.mock.calls[0][0].where).toMatchObject({
      businessId: 'r-1',
      status: 'completed',
      payment: { businessId: 'r-1', currency: 'INR' },
    });
  });

  it('a payment carries the order tax pro-rata when the payment recorded none', async () => {
    const { service } = setup();
    const range = {
      from: '2026-10-05',
      to: '2026-10-05',
      start: new Date('2026-10-04T18:30:00Z'),
      end: new Date('2026-10-05T18:30:00Z'),
      timeZone: 'Asia/Kolkata',
    };
    const data = await service.fetchFinancialData('r-1', range, 'INR');
    expect(data.payments[0]).toMatchObject({ amount: 1039.5, taxAmount: 49.5 });
    // Dated in IST, not UTC (BE-FIN-05).
    expect(data.orders[0].dateKey).toBe('2026-10-05');
    expect(data.payments[0].dateKey).toBe('2026-10-05');
    expect(data.expenses[0].dateKey).toBe('2026-10-05');
  });
});

describe('split payments carry their share of the tax (review H1)', () => {
  it('590 + 590 on an order of 1,180 with 180 tax: 90 each, 180 in all', async () => {
    const pricing = { subtotal: 1000, taxAmount: 180, total: 1180 };
    const { service, prisma } = setup();
    // taxDetails as createPayment writes it: a copy of the whole order's pricing.
    prisma.payment.findMany.mockResolvedValue(
      ['PAY-A', 'PAY-B'].map((n) => ({
        paymentNumber: n,
        orderNumber: 'ORD-9',
        createdAt: new Date('2026-10-05T06:00:00Z'),
        amount: 590,
        method: n === 'PAY-A' ? 'cash' : 'upi',
        status: 'completed',
        taxDetails: { taxAmount: 180 },
        order: { orderNumber: 'ORD-9', pricing },
      })),
    );
    const data = await service.fetchFinancialData(
      'r-1',
      {
        from: '2026-10-05',
        to: '2026-10-05',
        start: new Date('2026-10-04T18:30:00Z'),
        end: new Date('2026-10-05T18:30:00Z'),
        timeZone: 'Asia/Kolkata',
      },
      'INR',
    );
    expect(data.payments.map((p) => p.taxAmount)).toEqual([90, 90]);
  });

  it('more rows than the export limit fails the export (EXPORT_TOO_LARGE inside)', async () => {
    const { service, prisma, store } = setup();
    prisma.refund.findMany.mockResolvedValue(
      Array.from({ length: 50_001 }, () => ({
        refundedAt: new Date('2026-10-05T06:00:00Z'),
        amount: 1,
        reason: '',
        method: 'cash',
        payment: { paymentNumber: 'P' },
      })),
    );
    await expect(
      service.createExport('r-1', 'generic', '2026-10-05', '2026-10-05', {
        userId: 'u-1',
      }),
    ).rejects.toMatchObject({
      status: 413,
      response: { code: 'EXPORT_TOO_LARGE' },
    });
    expect(store.export.status).toBe('failed');
  });
});

describe('BE-FIN-05/-18: ranges', () => {
  it('a single day is allowed and stored as that calendar day', async () => {
    const { service, store } = setup();
    const row = await service.createExport(
      'r-1',
      'zoho',
      '2026-10-05',
      '2026-10-05',
      {
        userId: 'u-1',
      },
    );
    expect(store.export.startDate).toEqual(new Date('2026-10-05T00:00:00Z'));
    expect(store.export.endDate).toEqual(new Date('2026-10-05T00:00:00Z'));
    expect(row).toMatchObject({
      from: '2026-10-05',
      to: '2026-10-05',
      status: 'ready',
      recordCount: 3,
      createdByName: 'Neha Gupta',
    });
  });

  it.each([
    ['2026-10-06', '2026-10-05'],
    ['2026-10-05T00:00:00Z', '2026-10-06'],
    ['2025-01-01', '2026-10-05'],
  ])(
    '%s → %s is 400 FINANCE_RANGE_INVALID and creates nothing',
    async (from, to) => {
      const { service, prisma } = setup();
      await expect(
        service.createExport('r-1', 'generic', from, to, { userId: 'u-1' }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_RANGE_INVALID' },
      });
      expect(prisma.accountingExport.create).not.toHaveBeenCalled();
    },
  );

  it('an unknown provider is 400 ACCOUNTING_PROVIDER_UNSUPPORTED', async () => {
    const { service } = setup();
    await expect(
      service.createExport('r-1', 'sage', '2026-10-05', '2026-10-05', {
        userId: 'u-1',
      }),
    ).rejects.toMatchObject({
      response: { code: 'ACCOUNTING_PROVIDER_UNSUPPORTED' },
    });
  });
});

describe('BE-FIN-19/-30: downloads and audit', () => {
  it('a ready export downloads twice, counted, each audited', async () => {
    const { service, store, audit } = setup();
    await service.createExport('r-1', 'generic', '2026-10-05', '2026-10-05', {
      userId: 'u-1',
    });
    const a = await service.downloadExport('r-1', 'x-1', { userId: 'u-1' });
    const b = await service.downloadExport('r-1', 'x-1', { userId: 'u-2' });
    expect(a.buffer.equals(b.buffer)).toBe(true);
    expect(a.filename).toBe('accounting-generic-2026-10-05-to-2026-10-05.csv');
    expect(store.export.downloadCount).toBe(2);
    expect(store.export.status).toBe('ready');
    expect(audit.map((r) => r.action)).toEqual([
      'finance.accounting.export',
      'finance.accounting.download',
      'finance.accounting.download',
    ]);
    // Never the file content in the audit row.
    expect(JSON.stringify(audit)).not.toContain('Asha');
  });

  it('a pre-BE-FIN-19 `downloaded` row still downloads', async () => {
    const { service } = setup({
      exportRow: {
        id: 'x-old',
        businessId: 'r-1',
        provider: 'generic',
        format: 'csv',
        status: 'downloaded',
        startDate: new Date('2026-09-01T00:00:00Z'),
        endDate: new Date('2026-09-30T00:00:00Z'),
        fileUrl: `data:text/csv;base64,${Buffer.from('a,b').toString('base64')}`,
        downloadCount: 1,
      },
    });
    const r = await service.downloadExport('r-1', 'x-old');
    expect(r.buffer.toString()).toBe('a,b');
  });

  it.each(['generating', 'failed'])(
    'a %s export is 409 ACCOUNTING_EXPORT_NOT_READY',
    async (status) => {
      const { service } = setup({
        exportRow: {
          id: 'x-2',
          status,
          fileUrl: null,
          startDate: new Date(),
          endDate: new Date(),
        },
      });
      await expect(service.downloadExport('r-1', 'x-2')).rejects.toMatchObject({
        status: 409,
        response: { code: 'ACCOUNTING_EXPORT_NOT_READY', details: { status } },
      });
    },
  );

  it('a failed build keeps the row as failed and answers 500 ACCOUNTING_EXPORT_FAILED', async () => {
    const { service, prisma, store } = setup();
    prisma.order.findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.createExport('r-1', 'generic', '2026-10-05', '2026-10-05', {
        userId: 'u-1',
      }),
    ).rejects.toMatchObject({
      status: 500,
      response: {
        code: 'ACCOUNTING_EXPORT_FAILED',
        details: { exportId: 'x-1' },
      },
    });
    expect(store.export).toMatchObject({ status: 'failed', error: 'db down' });
  });

  it('reads and writes are scoped to the business', async () => {
    const { service, prisma } = setup();
    await service.createExport('r-1', 'generic', '2026-10-05', '2026-10-05', {
      userId: 'u-1',
    });
    await service.downloadExport('r-1', 'x-1');
    for (const call of prisma.accountingExport.updateMany.mock.calls) {
      expect(call[0].where).toMatchObject({ businessId: 'r-1' });
    }
    expect(prisma.accountingExport.findFirst.mock.calls[0][0].where).toEqual({
      id: 'x-1',
      businessId: 'r-1',
    });
    expect(prisma.user.findMany.mock.calls[0][0].where).toMatchObject({
      businessUsers: { some: { businessId: 'r-1' } },
    });
  });
});

describe('RX-32: Tally from the journal', () => {
  const withJournal = () => {
    const ctx = setup();
    Object.assign(ctx.prisma, {
      accountingOutbox: { count: jest.fn().mockResolvedValue(0) },
      journalEntry: { findMany: jest.fn().mockResolvedValue([]) },
      journalLine: { count: jest.fn().mockResolvedValue(0) },
      ledgerAccount: { findMany: jest.fn().mockResolvedValue([]) },
    });
    ctx.prisma.business.findUnique.mockResolvedValue({
      name: 'Masala Junction',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      settings: {},
      type: 'retail',
    });
    return ctx;
  };

  it('builds the XML from the journal, never the document queries; counts vouchers', async () => {
    const { service, store, prisma, audit } = withJournal();
    const row = await service.createExport(
      'r-1',
      'tally',
      '2026-10-01',
      '2026-10-31',
      {
        userId: 'u-1',
      },
    );
    expect(row).toMatchObject({
      provider: 'tally',
      format: 'xml',
      status: 'ready',
      recordCount: 0,
    });
    expect(file(store)).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
    expect(audit[0]).toMatchObject({ businessId: 'r-1' });
  });

  it('planChecked (Books route behind accounting-ledgers) skips the provider plan read', async () => {
    const { service } = withJournal();
    jest.mocked(loadGuestFeatureState).mockClear();
    await service.createExport(
      'r-1',
      'tally',
      '2026-10-01',
      '2026-10-31',
      { userId: 'u-1' },
      {
        planChecked: true,
      },
    );
    expect(loadGuestFeatureState).not.toHaveBeenCalled();
  });

  it('a non-INR business: 400 TALLY_CURRENCY_UNSUPPORTED, the row marked failed', async () => {
    const { service, store, prisma } = withJournal();
    prisma.business.findUnique.mockResolvedValue({
      name: 'X',
      timezone: 'Asia/Dubai',
      currency: 'AED',
      settings: {},
      type: 'retail',
    });
    await expect(
      service.createExport('r-1', 'tally', '2026-10-01', '2026-10-31', {
        userId: 'u-1',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TALLY_CURRENCY_UNSUPPORTED' },
    });
    expect(store.export.status).toBe('failed');
  });

  it('history and download can be narrowed to Tally files', async () => {
    const { service, prisma } = withJournal();
    await service.getExports('r-1', 10, 0, 'tally');
    expect(prisma.accountingExport.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'r-1', provider: 'tally' },
      }),
    );
    expect(prisma.accountingExport.count).toHaveBeenCalledWith({
      where: { businessId: 'r-1', provider: 'tally' },
    });
    await expect(
      service.downloadExport('r-1', 'x-9', undefined, { provider: 'tally' }),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(prisma.accountingExport.findFirst).toHaveBeenCalledWith({
      where: { id: 'x-9', businessId: 'r-1', provider: 'tally' },
    });
  });
});

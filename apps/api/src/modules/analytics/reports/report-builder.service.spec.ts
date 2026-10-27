/**
 * The report builder (analytics-brief §6.4, BE-ANA-08, -21) against a real
 * Postgres (PGlite):
 *
 *  - SQL safety: filter values are bound parameters (never in the SQL
 *    text); an injection-shaped value is a 400 before any SQL runs; there
 *    is no `$queryRawUnsafe` in the service.
 *  - `paymentMethod=card` returns card only, and a split bill is divided by
 *    what each payment paid.
 *  - `to=2026-10-31` includes 31 Oct 23:50 IST (the end day whole).
 *  - 1,001 groups → `truncated: true`, 1,000 rows, totals over all 1,001.
 *  - Totals equal `salesFigures` for the same range (the one definition).
 *  - Saved reports: a colleague's private report can't be run (BE-ANA-21);
 *    only the creator deletes; legacy configs are mapped onto §3 metrics.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import {
  createCatalogTables,
  seedCatalog,
} from '../../../../test/helpers/pglite-catalog';
import type { Prisma } from '@prisma/client';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { salesFigures } from 'src/lib/reporting';
import { ReportBuilderService } from './report-builder.service';
import { rowsSql, totalsSql, type BuilderSpec } from './report-builder.sql';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);
const NOW = new Date('2026-11-05T06:30:00Z');

let db: PGlite;
const prisma = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values)).rows as T,
  business: {
    findUnique: () => Promise.resolve({ timezone: TZ, currency: 'INR' }),
  },
  user: {
    findMany: ({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(
        where.id.in
          .filter((id) => id === 'u-asha')
          .map((id) => ({ id, name: 'Asha' })),
      ),
  },
  savedReport: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    deleteMany: jest.fn(),
  },
};
const service = new ReportBuilderService(prisma as never);

async function order(
  id: string,
  at: string,
  total: number,
  opts: {
    staff?: string;
    source?: string;
    items?: unknown[];
    payments?: Array<[string, number]>;
    tax?: number;
  } = {},
) {
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at,
       currency, status, payment_status, order_source, staff_id, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$5,'INR','completed','paid',$6,$7,$8,$9)`,
    [
      id,
      R,
      `ORD-${id}`,
      `INV-${id}`,
      ist(at),
      opts.source ?? 'pos',
      opts.staff ?? null,
      JSON.stringify({ subtotal: total, taxAmount: opts.tax ?? 0, total }),
      JSON.stringify(opts.items ?? []),
    ],
  );
  for (const [i, [method, amount]] of (
    opts.payments ?? [['cash', total]]
  ).entries()) {
    await db.query(
      `INSERT INTO payments (id, business_id, order_id, method, amount, status)
       VALUES ($1,$2,$3,$4,$5,'completed')`,
      [`pay-${id}-${i}`, R, id, method, amount],
    );
  }
}

const query = (over: Record<string, unknown> = {}) => ({
  dimensions: ['date'],
  metrics: ['netSales', 'grossSales', 'bills'],
  filters: { from: '2026-10-01', to: '2026-10-31' },
  ...over,
});

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text, sales_staff_id text,
      pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL,
      method text NOT NULL DEFAULT 'cash', amount numeric(10,2) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'completed', deleted_at timestamp(3),
      settlement_info jsonb, refunds jsonb[] NOT NULL DEFAULT '{}', verification text);
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
    CREATE TABLE sales_returns (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL,
      refund_ids text[] NOT NULL DEFAULT '{}');
  `);
  await createCatalogTables(db);
  await seedCatalog(db, R, { categories: [{ id: 'cat-main', name: 'Mains' }] });
  // A split bill: ₹300 cash + ₹700 card.
  await order('split', '2026-10-03 13:00', 1000, {
    staff: 'u-asha',
    payments: [
      ['cash', 300],
      ['card', 700],
    ],
    items: [
      {
        menuItemId: 'mi-dosa',
        name: 'Dosa',
        quantity: 2,
        totalPrice: 600,
        categoryId: 'cat-main',
      },
      {
        menuItemId: 'mi-dosa',
        name: 'Dosa',
        quantity: 1,
        totalPrice: 300,
        status: 'cancelled',
      },
    ],
  });
  await order('card', '2026-10-10 20:00', 500, {
    payments: [['card', 500]],
    source: 'customer_qr',
  });
  // 23:50 IST on the last day of the range.
  await order('late', '2026-10-31 23:50', 250, { staff: 'u-gone' });
  // 00:10 IST on 1 Nov: outside October.
  await order('nov', '2026-11-01 00:10', 99);
  // A refund of the card bill: follows the card payment's method.
  await db.query(
    `INSERT INTO refunds VALUES ('rf1', $1, 'pay-card-0', 'completed', 100, NULL, $2)`,
    [R, ist('2026-10-12 10:00')],
  );
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe('SQL safety (BE-ANA-08)', () => {
  it('has no $queryRawUnsafe and no string escaping', () => {
    const src = readFileSync(
      join(__dirname, 'report-builder.service.ts'),
      'utf8',
    );
    const sql = readFileSync(join(__dirname, 'report-builder.sql.ts'), 'utf8');
    for (const s of [src, sql]) {
      expect(s).not.toMatch(
        /\.\$(query|execute)RawUnsafe\s*[<(]|Prisma\.raw\s*\(/,
      );
      expect(s).not.toMatch(/escapeString\s*\(/);
    }
  });

  it('filter values are bound parameters, never in the SQL text', () => {
    const spec: BuilderSpec = {
      businessId: R,
      currency: 'INR',
      timeZone: TZ,
      window: parseFinanceRange('2026-10-01', '2026-10-31', TZ),
      dimensions: ['staff'],
      metrics: ['netSales'],
      filters: {
        staffId: 'u-asha',
        orderSource: 'pos',
        orderStatus: 'completed',
      },
      sort: [],
      limit: 1000,
    };
    for (const q of [rowsSql(spec), totalsSql(spec)]) {
      expect(q.text).not.toContain('u-asha');
      expect(q.values).toContain('u-asha');
      expect(q.values).toContain(R);
    }
  });

  it.each([
    [{ staffId: "x' OR '1'='1" }],
    [{ category: "cat'; DROP TABLE orders; --" }],
    [{ paymentMethod: "card' OR 1=1 --" }],
    [{ orderStatus: 'completed OR TRUE' }],
  ])('an injection-shaped filter %j is a 400, before any SQL', async (bad) => {
    const spy = jest.spyOn(prisma, '$queryRaw');
    await expect(
      service.executeQuery(
        R,
        query({ filters: { from: '2026-10-01', to: '2026-10-31', ...bad } }),
        NOW,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'REPORT_QUERY_INVALID',
      }) as unknown,
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('unknown dimensions, metrics and sort keys are 400s', async () => {
    for (const bad of [
      query({ dimensions: ['orders.id'] }),
      query({ metrics: ['revenue; DELETE'] }),
      query({ sortBy: ['-"netSales" DESC; --'] }),
      query({ sortBy: ['hour'] }),
      query({ dimensions: ['date', 'hour', 'staff'] }),
    ]) {
      await expect(service.executeQuery(R, bad, NOW)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it('item dimensions take item metrics only; item figures never split by method', async () => {
    await expect(
      service.executeQuery(
        R,
        query({ dimensions: ['menuItem'], metrics: ['netSales'] }),
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.executeQuery(
        R,
        query({ dimensions: ['paymentMethod'], metrics: ['itemSales'] }),
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a range over 366 days is a 400 FINANCE_RANGE_INVALID', async () => {
    await expect(
      service.executeQuery(
        R,
        query({ filters: { from: '2025-01-01', to: '2026-10-31' } }),
        NOW,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'FINANCE_RANGE_INVALID',
      }) as unknown,
    });
  });
});

describe('figures', () => {
  it('to=31 Oct includes 31 Oct 23:50 IST; 1 Nov 00:10 is out', async () => {
    const r = await service.executeQuery(R, query(), NOW);
    expect(r.rows.map((x) => x.keys[0])).toEqual([
      '2026-10-03',
      '2026-10-10',
      '2026-10-12',
      '2026-10-31',
    ]);
    expect(r.rows.at(-1)?.metrics.grossSales).toBe(250);
  });

  it('totals equal salesFigures for the range (over every row)', async () => {
    const r = await service.executeQuery(R, query(), NOW);
    const f = await salesFigures(prisma, {
      scope: R,
      currency: 'INR',
      window: parseFinanceRange('2026-10-01', '2026-10-31', TZ),
    });
    expect(r.totals).toEqual({
      netSales: f.netSales,
      grossSales: f.grossSales,
      bills: f.bills,
    });
    expect(r.totals.netSales).toBe(1650);
  });

  it('paymentMethod=card returns card only: the split bill’s ₹700 and the card bill less its refund', async () => {
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['date'],
        metrics: ['grossSales', 'refunds', 'netSales'],
        filters: {
          from: '2026-10-01',
          to: '2026-10-31',
          paymentMethod: 'card',
        },
      }),
      NOW,
    );
    expect(
      r.rows.map((x) => [x.keys[0], x.metrics.grossSales, x.metrics.refunds]),
    ).toEqual([
      ['2026-10-03', 700, 0],
      ['2026-10-10', 500, 0],
      ['2026-10-12', 0, 100],
    ]);
    expect(r.totals.netSales).toBe(1100);
  });

  it('QA-F1 RCP-5: a split-tender return’s one credit note is spread over its refunds by what each gave back', async () => {
    // September: ₹1,000 = ₹700 cash + ₹300 card, returned whole. The one
    // note (₹1,000) sits on the cash refund; the card refund carries none.
    await order('sep-ret', '2026-09-05 12:00', 1000, {
      payments: [
        ['cash', 700],
        ['card', 300],
      ],
    });
    await db.query(
      `INSERT INTO refunds (id, business_id, payment_id, status, amount, credit_note_amount, refunded_at)
       VALUES ('rf-sep-a', $1, 'pay-sep-ret-0', 'completed', 700, 1000, $2),
              ('rf-sep-b', $1, 'pay-sep-ret-1', 'completed', 300, 0, $2)`,
      [R, ist('2026-09-06 10:00')],
    );
    await db.query(
      `INSERT INTO sales_returns VALUES ('ret-sep', $1, 'sep-ret', ARRAY['rf-sep-a','rf-sep-b'])`,
      [R],
    );
    const sep = { from: '2026-09-01', to: '2026-09-30' };
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['paymentMethod'],
        metrics: ['grossSales', 'refunds', 'netSales'],
        filters: sep,
      }),
      NOW,
    );
    const by = Object.fromEntries(r.rows.map((x) => [x.keys[0], x.metrics]));
    expect(by.cash).toMatchObject({
      grossSales: 700,
      refunds: 700,
      netSales: 0,
    });
    expect(by.card).toMatchObject({
      grossSales: 300,
      refunds: 300,
      netSales: 0,
    });
    expect(r.totals).toMatchObject({ refunds: 1000, netSales: 0 });
    // Filtered to card: the returned bill nets to nothing.
    const card = await service.executeQuery(
      R,
      query({
        dimensions: ['date'],
        metrics: ['netSales'],
        filters: { ...sep, paymentMethod: 'card' },
      }),
      NOW,
    );
    expect(card.totals.netSales).toBe(0);
    // Unsplit, the month is the same note once.
    const all = await service.executeQuery(
      R,
      query({ metrics: ['refunds', 'netSales'], filters: sep }),
      NOW,
    );
    expect(all.totals).toMatchObject({ refunds: 1000, netSales: 0 });
  });

  it('by payment method, a split bill is divided by what each payment paid', async () => {
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['paymentMethod'],
        metrics: ['grossSales', 'bills'],
      }),
      NOW,
    );
    const by = Object.fromEntries(r.rows.map((x) => [x.keys[0], x.metrics]));
    expect(by.cash).toEqual({ grossSales: 550, bills: 2 });
    expect(by.card).toEqual({ grossSales: 1200, bills: 2 });
    // The total counts the split bill once, so Bills is not additive here.
    expect(r.totals.bills).toBe(3);
    expect(r.columns.find((c) => c.key === 'bills')?.additive).toBe(false);
  });

  it('a split weighs what each payment applied: overpayment refunds and surplus never count', async () => {
    // A 1,000 bill: 500 cash + 1,000 card, 500 of the card refunded as an
    // overpayment; a 200 bill: 300 UPI with 200 surplus + 100 cash.
    await order('over', '2026-10-25 12:00', 1000, {
      payments: [
        ['cash', 500],
        ['card', 1000],
      ],
    });
    await db.query(
      `UPDATE payments SET refunds = ARRAY[$1::jsonb] WHERE id = 'pay-over-1'`,
      [JSON.stringify({ amount: 500, overpaymentAmount: 500 })],
    );
    await order('surplus', '2026-10-25 13:00', 200, {
      payments: [
        ['upi', 300],
        ['cash', 100],
      ],
    });
    await db.query(
      `UPDATE payments SET settlement_info = '{"excessAmount": 200}' WHERE id = 'pay-surplus-0'`,
    );
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['paymentMethod'],
        metrics: ['grossSales'],
        filters: { from: '2026-10-25', to: '2026-10-25' },
      }),
      NOW,
    );
    const by = Object.fromEntries(
      r.rows.map((x) => [x.keys[0], x.metrics.grossSales]),
    );
    expect(by).toEqual({ cash: 600, card: 500, upi: 100 });
    expect(r.totals.grossSales).toBe(1200);
    for (const id of ['over', 'surplus']) {
      await db.query(`DELETE FROM payments WHERE order_id = $1`, [id]);
      await db.query(`DELETE FROM orders WHERE id = $1`, [id]);
    }
  });

  it('staff are grouped by id with the current name; a removed member is labelled', async () => {
    const r = await service.executeQuery(
      R,
      query({ dimensions: ['staff'], metrics: ['netSales'] }),
      NOW,
    );
    const labels = Object.fromEntries(
      r.rows.map((x) => [x.keys[0], x.labels[0]]),
    );
    expect(labels['u-asha']).toBe('Asha');
    expect(labels['u-gone']).toBe('Removed staff');
    expect(labels['']).toBe('No staff');
  });

  it('item lines exclude cancelled lines (BE-ANA-05) and name the category', async () => {
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['menuItem', 'category'],
        metrics: ['itemQuantity', 'itemSales'],
      }),
      NOW,
    );
    expect(r.rows).toEqual([
      {
        keys: ['mi-dosa', 'cat-main'],
        labels: ['Dosa', 'Mains'],
        metrics: { itemQuantity: 2, itemSales: 600 },
      },
    ]);
  });

  it('1,001 groups: 1,000 rows, truncated, totals over all 1,001', async () => {
    const lines = Array.from({ length: 1001 }, (_, i) => ({
      menuItemId: `bulk-${String(i).padStart(4, '0')}`,
      name: `Bulk ${i}`,
      quantity: 1,
      totalPrice: 1,
    }));
    await order('bulk', '2026-10-20 12:00', 1001, { items: lines });
    const r = await service.executeQuery(
      R,
      query({
        dimensions: ['menuItem'],
        metrics: ['itemQuantity'],
        filters: { from: '2026-10-20', to: '2026-10-20' },
      }),
      NOW,
    );
    expect(r.rows).toHaveLength(1000);
    expect(r.meta).toMatchObject({
      truncated: true,
      totalRows: 1001,
      rowCount: 1000,
    });
    expect(r.totals.itemQuantity).toBe(1001);
    const csv = service.toCsv(r);
    expect(csv.preamble).toBe(
      'Showing 1000 of 1001 rows; totals cover all rows',
    );
    expect(csv.rows.at(-1)).toEqual(['TOTAL', 1001]);
    await db.query(`DELETE FROM payments WHERE order_id = 'bulk'`);
    await db.query(`DELETE FROM orders WHERE id = 'bulk'`);
  });
});

describe('saved reports (BE-ANA-21)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('run reads only the caller’s own or shared reports', async () => {
    prisma.savedReport.findFirst.mockResolvedValue(null);
    await expect(
      service.runSavedReport(R, 'rep-1', 'u-me'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.savedReport.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'rep-1',
        businessId: R,
        OR: [{ createdBy: 'u-me' }, { isShared: true }],
      },
    });
  });

  it('delete is the creator’s only, tenant-scoped', async () => {
    prisma.savedReport.deleteMany.mockResolvedValue({ count: 0 });
    await expect(
      service.deleteSavedReport(R, 'rep-1', 'u-me'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'REPORT_NOT_FOUND',
      }) as unknown,
    });
    expect(prisma.savedReport.deleteMany).toHaveBeenCalledWith({
      where: { id: 'rep-1', businessId: R, createdBy: 'u-me' },
    });
  });

  it('a legacy config runs on the §3 metrics (revenue → gross sales, dates → keys)', async () => {
    prisma.savedReport.findFirst.mockResolvedValue({
      id: 'rep-old',
      name: 'Old',
      isShared: true,
      createdBy: 'u-asha',
      createdAt: new Date(),
      config: {
        dimensions: ['date'],
        metrics: ['revenue', 'orderCount'],
        filters: {
          startDate: '2026-10-01T00:00:00.000Z',
          endDate: '2026-10-31T00:00:00.000Z',
        },
        sortBy: ['-revenue'],
      },
    });
    const { report, result } = await service.runSavedReport(
      R,
      'rep-old',
      'u-me',
    );
    expect(result.meta.metrics).toEqual(['grossSales', 'bills']);
    expect(result.meta).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(result.rows[0].metrics.grossSales).toBe(1000);
    expect(report).toMatchObject({ mine: false, creatorName: 'Asha' });
    // The list/run payload carries the mapped config, so the builder opens it.
    expect(report.config).toMatchObject({
      metrics: ['grossSales', 'bills'],
      filters: { from: '2026-10-01', to: '2026-10-31' },
      sortBy: ['-grossSales'],
    });
  });

  it('save trims the name and stores the normalised config', async () => {
    prisma.savedReport.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'rep-2', createdAt: new Date(), ...data }),
    );
    const r = await service.saveReport(
      R,
      {
        name: '  Card sales  ',
        config: query(),
        isShared: false,
      },
      'u-me',
    );
    expect(r).toMatchObject({ name: 'Card sales', mine: true });
    const created = prisma.savedReport.create.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(created[0].data).toMatchObject({
      businessId: R,
      createdBy: 'u-me',
    });
  });
});

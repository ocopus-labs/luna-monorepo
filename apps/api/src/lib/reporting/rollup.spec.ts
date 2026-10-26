/**
 * The `sales_daily` rollup against a real Postgres (PGlite, in-process),
 * with the real migration (analytics-brief §9, BE-ANA-10):
 *
 *  1. **Parity: rollup = live = GST.** After every October day is
 *     recomputed, the rolled-up October figures equal `salesFigures` live
 *     and the GST return folded by the real `buildGstReturn` over the same
 *     rows, to the paisa; per day, per source and per item/category too.
 *  2. **Safety.** Today, a dirty day (pending event) and a day never
 *     computed are read live; a missing table means "all live".
 *  3. **The marker.** `markOrderSalesDays` appends the order's created and
 *     invoice days and today, on the business clock, inside the caller's
 *     transaction; when the insert fails the savepoint rolls back and the
 *     transaction still commits (a rollup failure never blocks an order).
 *     The hot paths' `{ savepoint: false }` form is one statement (perf PR 2).
 *  4. **Recompute** is idempotent (delete + insert, never increment) and a
 *     refund on 5 Oct of a 4 Oct sale moves 5 Oct only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  createCatalogTables,
  seedCatalog,
} from '../../../test/helpers/pglite-catalog';
import { asRenamedByFnd1b } from '../../../test/helpers/fnd1b-history';
import type { Prisma } from '@prisma/client';
import { buildGstReturn } from 'src/modules/tax/utils/gst-return';
import { loadCreditNotes } from 'src/modules/tax/utils/credit-notes';
import { loadReturnInvoices } from 'src/modules/tax/utils/return-data';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  categorySales,
  dayKeys,
  itemSales,
  markOrderSalesDays,
  recomputeSalesDay,
  rolledSalesByDay,
  rolledSalesBySource,
  rolledSalesFigures,
  rollupPlan,
  salesByDay,
  salesFigures,
  salesFiguresBy,
  type RollupClient,
} from './index';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const OTHER = 'r-2';
const TODAY = '2026-11-05';

let db: PGlite;
const clientOf = (q: { query: PGlite['query'] }): RollupClient => ({
  $queryRaw: async <T>(s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).rows as T,
  $executeRaw: async (s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).affectedRows ?? 0,
});
let client: RollupClient;

const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);

const line = (name: string, qty: number, total: number, extra = {}) => ({
  menuItemId: `mi-${name.toLowerCase()}`,
  name,
  quantity: qty,
  totalPrice: total,
  status: 'served',
  categoryId: 'cat-main',
  ...extra,
});

const gstPricing = (taxable: number, rate: number) => {
  const tax = Math.round(taxable * rate) / 100;
  const half = Math.round((tax / 2) * 100) / 100;
  return {
    subtotal: taxable,
    discountAmount: 0,
    serviceCharge: 0,
    taxRate: rate,
    taxAmount: tax,
    total: Math.round((taxable + tax) * 100) / 100,
    taxBreakdown: {
      items: [
        {
          itemId: 'l1',
          itemName: 'Thali',
          taxCode: '9963',
          taxRate: rate,
          taxableValue: taxable,
          totalTax: tax,
          components: [
            { name: 'CGST', amount: half },
            { name: 'SGST', amount: Math.round((tax - half) * 100) / 100 },
          ],
        },
      ],
      componentTotals: {
        CGST: half,
        SGST: Math.round((tax - half) * 100) / 100,
      },
    },
  };
};

interface Seed {
  id: string;
  rid?: string;
  status?: string;
  paymentStatus?: string;
  currency?: string;
  createdAt: string;
  invoicedAt?: string | null;
  invoiceNumber?: string | null;
  source?: string;
  pricing: Record<string, unknown>;
  items?: unknown[];
}

async function order(s: Seed) {
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at,
       currency, status, payment_status, order_source, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      s.id,
      s.rid ?? R,
      `ORD-${s.id}`,
      s.invoiceNumber === undefined ? `INV-${s.id}` : s.invoiceNumber,
      s.invoicedAt === null ? null : ist(s.invoicedAt ?? s.createdAt),
      ist(s.createdAt),
      s.currency ?? 'INR',
      s.status ?? 'completed',
      s.paymentStatus ?? 'paid',
      s.source ?? 'pos',
      JSON.stringify(s.pricing),
      JSON.stringify(s.items ?? []),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${s.id}`, s.rid ?? R, s.id],
  );
}

async function refund(
  id: string,
  orderId: string,
  amount: number,
  at: string,
  opts: {
    creditNote?: number;
    status?: string;
    /** ORD-4: a line return's own credit-note split. */
    own?: { taxable: number; tax: number };
  } = {},
) {
  await db.query(
    `INSERT INTO refunds (id, business_id, payment_id, status, amount, credit_note_amount, refunded_at, credit_note_taxable, credit_note_tax)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      R,
      `pay-${orderId}`,
      opts.status ?? 'completed',
      amount,
      opts.creditNote ?? null,
      ist(at),
      opts.own?.taxable ?? null,
      opts.own?.tax ?? null,
    ],
  );
}

/**
 * Recompute days as the processor would after they closed. The spec's "now"
 * is 5 Nov (TODAY), the test clock isn't, so `computed_at` is stamped as if
 * the recompute ran on 5 Nov (the rollup only trusts a day computed after
 * it closed).
 */
async function recomputeRange(from: string, to: string, at = `${TODAY} 06:00`) {
  for (const day of dayKeys(from, to)) {
    await db.transaction(async (tx) => {
      await recomputeSalesDay(clientOf(tx), R, day, TZ);
    });
  }
  await db.query(
    `UPDATE sales_daily_days SET computed_at = $1::timestamp
     WHERE business_id = $2 AND business_day BETWEEN $3::date AND $4::date`,
    [at, R, from, to],
  );
}

const rq = (from: string, to: string) => ({
  businessId: R,
  currency: 'INR',
  timeZone: TZ,
  from,
  to,
  today: TODAY,
});

beforeAll(async () => {
  db = new PGlite();
  client = clientOf(db);
  await db.exec(`
    CREATE TABLE businesses (id text PRIMARY KEY, timezone text NOT NULL DEFAULT 'UTC');
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text, sales_staff_id text,
      customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
    -- RX-01's outbox: the marker re-arms each order's books (RX-28).
    CREATE TABLE accounting_outbox (id text PRIMARY KEY, business_id text NOT NULL, doc_type text NOT NULL,
      doc_id text NOT NULL, version integer NOT NULL DEFAULT 1,
      created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, projected_at timestamp(3),
      UNIQUE (business_id, doc_type, doc_id, version));
  `);
  // The real migration, so the spec breaks if the table shapes drift.
  await db.exec(
    asRenamedByFnd1b(
      readFileSync(
        join(
          __dirname,
          '../../../prisma/migrations/20261022100000_analytics_rollup/migration.sql',
        ),
        'utf8',
      ),
    ),
  );
  // RX-33: the rollup's variant and salesperson dimensions.
  await db.exec(
    readFileSync(
      join(
        __dirname,
        '../../../prisma/migrations/20261221700200_rx33_rollup_dimensions/migration.sql',
      ),
      'utf8',
    ),
  );
  await db.query(
    `INSERT INTO businesses VALUES ($1, $2), ($3, $2), ('r-bad', 'Not/AZone')`,
    [R, TZ, OTHER],
  );
  await createCatalogTables(db);
  await seedCatalog(db, R, { categories: [{ id: 'cat-main', name: 'Mains' }] });

  // §3 worked set: sale ₹1,000 on 4 Oct, refund ₹300 on 5 Oct, an unpaid
  // open order, a cancelled order and a USD order.
  await order({
    id: 'sale',
    createdAt: '2026-10-04 19:00',
    pricing: { subtotal: 1000, discountAmount: 0, taxAmount: 0, total: 1000 },
    items: [
      line('Dosa', 2, 600),
      line('Dosa', 1, 300, { status: 'cancelled' }),
      line('Lassi', 4, 400, { categoryId: 'cat-drinks' }),
    ],
  });
  await refund('rf-sale', 'sale', 300, '2026-10-05 12:00');
  await order({
    id: 'open',
    status: 'active',
    paymentStatus: 'pending',
    invoicedAt: null,
    invoiceNumber: null,
    createdAt: '2026-10-04 20:00',
    pricing: { total: 500 },
  });
  await order({
    id: 'cancelled',
    status: 'cancelled',
    paymentStatus: 'pending',
    invoicedAt: null,
    invoiceNumber: null,
    createdAt: '2026-10-04 21:00',
    pricing: { total: 200 },
  });
  await order({
    id: 'usd',
    currency: 'USD',
    createdAt: '2026-10-04 13:00',
    pricing: { total: 40, taxAmount: 0 },
  });
  // GST-shaped invoices; 00:30 IST on 6 Oct; a legacy unstamped row; a
  // fully refunded bill; a half-paisa pro-rata credit note; a September
  // bill refunded in October.
  await order({
    id: 'g1',
    createdAt: '2026-10-06 00:30',
    pricing: gstPricing(847.46, 18),
    source: 'customer_qr',
    items: [line('Thali', 1, 847.46)],
  });
  await order({
    id: 'g2',
    createdAt: '2026-10-07 13:15',
    pricing: gstPricing(333.33, 5),
    items: [line('Thali', 1, 333.33, { name: 'Veg thali' })],
  });
  await order({
    id: 'legacy',
    invoicedAt: null,
    invoiceNumber: null,
    createdAt: '2026-10-08 14:00',
    pricing: {
      subtotal: 500,
      discount: 50,
      serviceCharge: 25,
      taxAmount: 23.75,
      taxRate: 5,
      total: 498.75,
    },
  });
  await order({
    id: 'full',
    paymentStatus: 'refunded',
    createdAt: '2026-10-09 18:00',
    pricing: gstPricing(100, 18),
  });
  await refund('rf-full', 'full', 118, '2026-10-09 19:00');
  await refund('rf-g1', 'g1', 333.33, '2026-10-10 12:00');
  await refund('rf-g2', 'g2', 120, '2026-10-11 12:00', { creditNote: 100 });
  await refund('rf-pend', 'g2', 50, '2026-10-11 13:00', { status: 'pending' });
  // ORD-4: a line return's note carries its own taxable value and tax (not
  // the invoice's pro-rata split); rollup, live and GST must all read them.
  await refund('rf-ret', 'sale', 21, '2026-10-12 11:00', {
    creditNote: 21,
    own: { taxable: 20, tax: 1 },
  });
  await order({
    id: 'sept',
    createdAt: '2026-09-28 12:00',
    pricing: gstPricing(200, 5),
  });
  await refund('rf-sept', 'sept', 105, '2026-10-02 10:00');
  await order({
    id: 'other',
    rid: OTHER,
    createdAt: '2026-10-04 19:00',
    pricing: { total: 7777 },
  });

  await recomputeRange('2026-10-01', '2026-10-31');
}, 120_000);

afterAll(async () => {
  await db?.close();
});

type Row = Record<string, unknown>;
const OPS = new Set(['in', 'gte', 'gt', 'lt', 'lte', 'not', 'equals']);

/** A Prisma `where` over plain rows: the shapes the GST loaders use. */
function matches(row: Row | null | undefined, where: Row): boolean {
  if (!row) return false;
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (k === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const v = row[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return +(v as Date) === +cond;
    if (typeof cond === 'object' && !Array.isArray(cond)) {
      const c = cond as Row;
      if (Object.keys(c).some((o) => OPS.has(o))) {
        return Object.entries(c).every(([op, x]) => {
          const n = v instanceof Date ? +v : v;
          const m = x instanceof Date ? +x : x;
          switch (op) {
            case 'in':
              return (x as unknown[]).includes(v);
            case 'gte':
              return (n as number) >= (m as number);
            case 'gt':
              return (n as number) > (m as number);
            case 'lt':
              return (n as number) < (m as number);
            case 'lte':
              return (n as number) <= (m as number);
            case 'not':
              return x === null ? v !== null && v !== undefined : v !== x;
            default:
              return v === x;
          }
        });
      }
      return matches(v as Row, c);
    }
    return v === cond;
  });
}

async function gstFor(range: ReturnType<typeof parseFinanceRange>) {
  const orders = (await db.query<Row>(`SELECT * FROM orders`)).rows.map(
    (o) => ({
      id: o.id,
      businessId: o.business_id,
      orderNumber: o.order_number,
      invoiceNumber: o.invoice_number,
      invoicedAt: o.invoiced_at,
      createdAt: o.created_at,
      deletedAt: o.deleted_at,
      currency: o.currency,
      status: o.status,
      paymentStatus: o.payment_status,
      customerId: o.customer_id,
      customerInfo: null,
      pricing: o.pricing,
      items: o.items,
    }),
  );
  const payments = (await db.query<Row>(`SELECT * FROM payments`)).rows;
  const refunds = (await db.query<Row>(`SELECT * FROM refunds`)).rows.map(
    (r) => {
      const p: Row = payments.find((x) => x.id === r.payment_id) ?? {};
      return {
        id: r.id,
        businessId: r.business_id,
        status: r.status,
        amount: r.amount,
        creditNoteAmount: r.credit_note_amount,
        creditNoteTaxable: r.credit_note_taxable,
        creditNoteTax: r.credit_note_tax,
        refundedAt: r.refunded_at,
        payment: {
          businessId: p.business_id,
          deletedAt: p.deleted_at,
          order: orders.find((o) => o.id === p.order_id) ?? null,
        },
      };
    },
  );
  const fake = {
    order: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(orders.filter((o) => matches(o, where))),
    },
    refund: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(
          refunds
            .filter((r) => matches(r, where))
            .sort((a, b) => +(a.refundedAt as Date) - +(b.refundedAt as Date)),
        ),
    },
  };
  const invoices = await loadReturnInvoices(fake as never, R, range, 'INR');
  const creditNotes = await loadCreditNotes(fake as never, R, {
    start: range.start,
    end: range.end,
    timeZone: TZ,
    currency: 'INR',
  });
  return buildGstReturn({
    invoices,
    creditNotes,
    buyers: new Map(),
    timeZone: TZ,
    placeOfSupply: 'KA',
  });
}

describe('rollup = live = GST (October, to the paisa)', () => {
  it('every October day is read from the rollup', async () => {
    const plan = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    expect(plan.rolled).toHaveLength(31);
    expect(plan.live).toEqual([]);
  });

  it('the rolled-up month equals the live figure and the GST return', async () => {
    const range = parseFinanceRange('2026-10-01', '2026-10-31', TZ);
    const rolled = await rolledSalesFigures(
      client,
      rq('2026-10-01', '2026-10-31'),
    );
    const live = await salesFigures(client, {
      scope: R,
      currency: 'INR',
      window: range,
    });
    const { rolledDays, ...figures } = rolled;
    expect(rolledDays).toBe(31);
    expect(figures).toEqual(live);

    const gst = await gstFor(range);
    expect(rolled.bills).toBe(gst.invoices.invoiceCount);
    expect(rolled.grossSales).toBe(gst.invoices.invoiceValue);
    expect(rolled.refunds).toBe(gst.creditNotes.value);
    expect(rolled.creditNotes).toBe(gst.creditNotes.count);
    expect(rolled.invoiceTaxableValue).toBe(gst.invoices.taxableValue);
    expect(rolled.invoiceTax).toBe(gst.invoices.totalTax);
    expect(rolled.creditNoteTaxableValue).toBe(gst.creditNotes.taxableValue);
    expect(rolled.creditNoteTax).toBe(gst.creditNotes.totalTax);
    expect(rolled.taxableValue).toBe(gst.net.taxableValue);
    expect(rolled.tax).toBe(gst.netTaxLiability);
    // The worked figure in the PR: gross 1000 + 1000 + 350 + 498.75 + 118 =
    // 2,966.75; credit notes 300 + 118 + 333.33 + 100 + 105 + 21 (ORD-4
    // return) = 977.33.
    expect(rolled.grossSales).toBe(2966.75);
    expect(rolled.netSales).toBe(1989.42);
    // The USD invoice is excluded and counted, from the rollup too.
    expect(rolled.excluded).toEqual({ count: 1, currencies: ['USD'] });
  });

  it('per day and per source equal the live buckets', async () => {
    const window = parseFinanceRange('2026-10-01', '2026-10-31', TZ);
    const days = await rolledSalesByDay(client, rq('2026-10-01', '2026-10-31'));
    const live = await salesByDay(client, {
      scope: R,
      currency: 'INR',
      window,
      timeZone: TZ,
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(days).toEqual(live);
    // 00:30 IST on 6 Oct is 6 Oct's (BE-ANA-03); 5 Oct is the refund alone.
    expect(days.find((d) => d.date === '2026-10-05')?.netSales).toBe(-300);
    expect(days.find((d) => d.date === '2026-10-06')?.grossSales).toBe(1000);

    const bySource = await rolledSalesBySource(
      client,
      rq('2026-10-01', '2026-10-31'),
    );
    const liveSource = await salesFiguresBy(
      client,
      { scope: R, currency: 'INR', window },
      { by: 'source' },
    );
    expect(Object.fromEntries(bySource)).toEqual(
      Object.fromEntries(liveSource),
    );
  });

  it('items and categories from sales_daily_items equal the live lines', async () => {
    const window = parseFinanceRange('2026-10-01', '2026-10-31', TZ);
    const plan = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    const hybrid = {
      businessId: R,
      currency: 'INR',
      liveWindows: plan.live,
      rolled: plan.rolled,
    };
    const live = { businessId: R, currency: 'INR', window };
    expect(await itemSales(client, { ...hybrid, limit: 50 })).toEqual(
      await itemSales(client, { ...live, limit: 50 }),
    );
    expect(await categorySales(client, { ...hybrid, limit: 50 })).toEqual(
      await categorySales(client, { ...live, limit: 50 }),
    );
    // The cancelled Dosa line never counts (BE-ANA-05); the latest name wins.
    const items = await itemSales(client, { ...hybrid, limit: 50 });
    expect(items.items.find((i) => i.key === 'mi-dosa')?.quantity).toBe(2);
    expect(items.items.find((i) => i.key === 'mi-thali')?.name).toBe(
      'Veg thali',
    );
  });
});

describe('what is read live', () => {
  it('today is never rolled up, even when computed', async () => {
    await db.transaction((tx) => recomputeSalesDay(clientOf(tx), R, TODAY, TZ));
    const plan = await rollupPlan(client, rq('2026-11-01', TODAY));
    expect(plan.rolled).not.toContain(TODAY);
    expect(plan.live.at(-1)).toMatchObject({ to: TODAY });
  });

  it('a dirty day goes live and the figure is unchanged', async () => {
    await db.query(
      `INSERT INTO sales_daily_events (business_id, business_day) VALUES ($1, '2026-10-05')`,
      [R],
    );
    const plan = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    expect(plan.rolled).not.toContain('2026-10-05');
    expect(plan.live).toEqual([
      expect.objectContaining({ from: '2026-10-05', to: '2026-10-05' }),
    ]);
    const live = await salesFigures(client, {
      scope: R,
      currency: 'INR',
      window: parseFinanceRange('2026-10-01', '2026-10-31', TZ),
    });
    const { rolledDays, ...rolled } = await rolledSalesFigures(
      client,
      rq('2026-10-01', '2026-10-31'),
      plan,
    );
    expect(rolledDays).toBe(30);
    expect(rolled).toEqual(live);
    await db.query(`DELETE FROM sales_daily_events`);
  });

  it('a day computed before it closed goes live (no marker can leave it stale)', async () => {
    // 9 Oct recomputed at 21:00 IST on 9 Oct, before it closed.
    await recomputeRange('2026-10-09', '2026-10-09', '2026-10-09 15:30');
    const plan = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    expect(plan.rolled).not.toContain('2026-10-09');
    expect(plan.live).toEqual([
      expect.objectContaining({ from: '2026-10-09', to: '2026-10-09' }),
    ]);
    await recomputeRange('2026-10-09', '2026-10-09');
  });

  it('a day computed on another timezone goes live (the business moved zones)', async () => {
    await db.query(
      `UPDATE sales_daily_days SET time_zone = 'UTC' WHERE business_id = $1 AND business_day = '2026-10-12'`,
      [R],
    );
    const plan = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    expect(plan.rolled).not.toContain('2026-10-12');
    await recomputeRange('2026-10-12', '2026-10-12');
    const again = await rollupPlan(client, rq('2026-10-01', '2026-10-31'));
    expect(again.rolled).toContain('2026-10-12');
  });

  it('a day never computed goes live', async () => {
    const plan = await rollupPlan(client, rq('2026-09-25', '2026-10-02'));
    expect(plan.live).toEqual([
      expect.objectContaining({ from: '2026-09-25', to: '2026-09-30' }),
    ]);
    expect(plan.rolled).toEqual(['2026-10-01', '2026-10-02']);
  });

  it('no rollup tables (not migrated) means everything live, no error', async () => {
    const broken: RollupClient = {
      ...client,
      $queryRaw: async <T>(s: Prisma.Sql) => {
        if (s.text.includes('sales_daily')) {
          throw new Error('relation "sales_daily_days" does not exist');
        }
        return client.$queryRaw<T>(s);
      },
    };
    const plan = await rollupPlan(broken, rq('2026-10-01', '2026-10-31'));
    expect(plan.rolled).toEqual([]);
    expect(plan.live).toHaveLength(1);
    const f = await rolledSalesFigures(broken, rq('2026-10-01', '2026-10-31'));
    expect(f.netSales).toBe(1989.42);
  });

  it('the other tenant is never in this business’s rollup', async () => {
    const rows = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM sales_daily WHERE business_id = $1`,
      [OTHER],
    );
    expect(rows.rows[0].n).toBe(0);
    const f = await rolledSalesFigures(client, rq('2026-10-04', '2026-10-04'));
    expect(f.grossSales).toBe(1000);
  });
});

describe('recomputeSalesDay', () => {
  it('is idempotent: twice gives the same rows', async () => {
    const snap = async () =>
      (
        await db.query(
          `SELECT currency, order_source, invoice_count, invoice_value::text, credit_note_value::text,
                  orders_placed, orders_cancelled
           FROM sales_daily WHERE business_id = $1 AND business_day = '2026-10-04'
           ORDER BY currency, order_source`,
          [R],
        )
      ).rows;
    const before = await snap();
    await recomputeRange('2026-10-04', '2026-10-04');
    await recomputeRange('2026-10-04', '2026-10-04');
    expect(await snap()).toEqual(before);
    // M10/M11 counts by creation day: sale, open (+ usd in USD), cancelled.
    expect(before).toEqual([
      expect.objectContaining({
        currency: 'INR',
        order_source: 'pos',
        invoice_count: 1,
        orders_placed: 2,
        orders_cancelled: 1,
      }),
      expect.objectContaining({ currency: 'USD', invoice_count: 1 }),
    ]);
  });

  it('a refund on 5 Oct of a 4 Oct sale moves 5 Oct only', async () => {
    const day = async (d: string) =>
      (await rolledSalesFigures(client, rq(d, d))).netSales;
    expect(await day('2026-10-04')).toBe(1000);
    expect(await day('2026-10-05')).toBe(-300);
    await refund('rf-extra', 'sale', 100, '2026-10-05 18:00');
    // Until recomputed (and the day is clean) the rollup still says −300…
    expect(await day('2026-10-05')).toBe(-300);
    await recomputeRange('2026-10-05', '2026-10-05');
    expect(await day('2026-10-05')).toBe(-400);
    expect(await day('2026-10-04')).toBe(1000);
    await db.query(`DELETE FROM refunds WHERE id = 'rf-extra'`);
    await recomputeRange('2026-10-05', '2026-10-05');
  });
});

describe('markOrderSalesDays (the in-transaction marker)', () => {
  afterEach(async () => {
    await db.query(`DELETE FROM sales_daily_events`);
  });

  it('marks the created and invoice days and today, on the business clock', async () => {
    // g1: created and invoiced 00:30 IST on 6 Oct (18:00 UTC on 5 Oct).
    const now = new Date('2026-11-05T06:30:00Z');
    await db.transaction(async (tx) => {
      await markOrderSalesDays(clientOf(tx), R, ['g1', 'g1'], now);
    });
    const days = (
      await db.query<{ d: string }>(
        `SELECT DISTINCT to_char(business_day, 'YYYY-MM-DD') AS d FROM sales_daily_events
         WHERE business_id = $1 ORDER BY 1`,
        [R],
      )
    ).rows.map((r) => r.d);
    expect(days).toContain('2026-10-06');
    expect(days).toContain('2026-11-05');
    expect(days).not.toContain('2026-10-05');
  });

  it('marks the days of the order’s completed refunds (a re-price moves their tax)', async () => {
    await db.transaction(async (tx) => {
      await markOrderSalesDays(
        clientOf(tx),
        R,
        ['sale'],
        new Date('2026-11-05T06:30:00Z'),
      );
    });
    const days = (
      await db.query<{ d: string }>(
        `SELECT DISTINCT to_char(business_day, 'YYYY-MM-DD') AS d FROM sales_daily_events ORDER BY 1`,
      )
    ).rows.map((r) => r.d);
    // Created and invoiced 4 Oct, refunded 5 Oct, today 5 Nov.
    expect(days).toEqual(
      expect.arrayContaining(['2026-10-04', '2026-10-05', '2026-11-05']),
    );
  });

  it('never marks another tenant’s order', async () => {
    await db.transaction(async (tx) => {
      await markOrderSalesDays(
        clientOf(tx),
        R,
        ['other'],
        new Date('2026-11-05T06:30:00Z'),
      );
    });
    const rows = (
      await db.query<{ d: string }>(
        `SELECT to_char(business_day, 'YYYY-MM-DD') AS d FROM sales_daily_events`,
      )
    ).rows.map((r) => r.d);
    // Only "today" for r-1; the other tenant's 4 Oct order is not read.
    expect(rows).not.toContain('2026-10-04');
  });

  it('a failing insert rolls back to the savepoint: the transaction still commits', async () => {
    await db.transaction(async (tx) => {
      await tx.query(`INSERT INTO businesses VALUES ('r-tx', 'UTC')`);
      // 'r-bad' has an invalid zone: the marker's insert raises.
      await markOrderSalesDays(clientOf(tx), 'r-bad', ['sale']);
      // The transaction is not aborted: the next statement works.
      await tx.query(
        `UPDATE businesses SET timezone = 'UTC' WHERE id = 'r-tx'`,
      );
    });
    const r = await db.query(`SELECT id FROM businesses WHERE id = 'r-tx'`);
    expect(r.rows).toHaveLength(1);
    await db.query(`DELETE FROM businesses WHERE id = 'r-tx'`);
  });

  it('{ savepoint: false } is one statement, and a failing insert fails its transaction (perf PR 2)', async () => {
    const texts: string[] = [];
    await expect(
      db.transaction(async (tx) => {
        await tx.query(`INSERT INTO businesses VALUES ('r-tx', 'UTC')`);
        const c = clientOf(tx);
        await markOrderSalesDays(
          {
            ...c,
            $executeRaw: (q: Prisma.Sql) => {
              texts.push(q.text);
              return c.$executeRaw(q);
            },
          },
          'r-bad',
          ['sale'],
          new Date(),
          { savepoint: false },
        );
      }),
    ).rejects.toThrow();
    expect(texts).toHaveLength(1);
    expect(texts[0]).not.toContain('SAVEPOINT');
    const r = await db.query(`SELECT id FROM businesses WHERE id = 'r-tx'`);
    expect(r.rows).toHaveLength(0);
  });

  it('{ savepoint: false } still writes the same days', async () => {
    const now = new Date('2026-11-05T06:30:00Z');
    await db.transaction(async (tx) => {
      await markOrderSalesDays(clientOf(tx), R, ['g1'], now, {
        savepoint: false,
      });
    });
    const days = (
      await db.query<{ d: string }>(
        `SELECT DISTINCT to_char(business_day, 'YYYY-MM-DD') AS d FROM sales_daily_events
         WHERE business_id = $1 ORDER BY 1`,
        [R],
      )
    ).rows.map((r) => r.d);
    expect(days).toContain('2026-10-06');
    expect(days).toContain('2026-11-05');
  });

  it('re-arms each order’s books in the same statement (RX-28)', async () => {
    await db.query(`DELETE FROM accounting_outbox`);
    const texts: string[] = [];
    await db.transaction(async (tx) => {
      const c = clientOf(tx);
      await markOrderSalesDays(
        {
          ...c,
          $executeRaw: (q: Prisma.Sql) => {
            texts.push(q.text);
            return c.$executeRaw(q);
          },
        },
        R,
        ['g1', 'g1'],
        new Date(),
        { savepoint: false },
      );
    });
    expect(texts).toHaveLength(1);
    const pending = async () =>
      (
        await db.query<{ doc_id: string; projected: boolean }>(
          `SELECT doc_id, projected_at IS NOT NULL AS projected FROM accounting_outbox
           WHERE business_id = $1 AND doc_type = 'sales_invoice'`,
          [R],
        )
      ).rows;
    expect(await pending()).toEqual([{ doc_id: 'g1', projected: false }]);
    // Projected, then changed again: the one row is re-armed, not duplicated.
    await db.query(`UPDATE accounting_outbox SET projected_at = now()`);
    await db.transaction(async (tx) => {
      await markOrderSalesDays(clientOf(tx), R, ['g1'], new Date());
    });
    expect(await pending()).toEqual([{ doc_id: 'g1', projected: false }]);
    await db.query(`DELETE FROM accounting_outbox`);
  });

  it('a failing marker still re-arms the books (RX-28)', async () => {
    await db.query(`DELETE FROM accounting_outbox`);
    await db.transaction(async (tx) => {
      // 'r-bad' has an invalid zone: the marker fails, the touch doesn't.
      await markOrderSalesDays(clientOf(tx), 'r-bad', ['sale']);
    });
    const rows = (
      await db.query<{ doc_id: string }>(
        `SELECT doc_id FROM accounting_outbox WHERE business_id = 'r-bad' AND projected_at IS NULL`,
      )
    ).rows;
    expect(rows).toEqual([{ doc_id: 'sale' }]);
    await db.query(`DELETE FROM accounting_outbox`);
  });

  it('a client without $executeRaw (a unit-test double) is a no-op', async () => {
    await expect(
      markOrderSalesDays({ order: {} }, R, ['sale']),
    ).resolves.toBeUndefined();
  });
});

/**
 * The one definition of sales against a real Postgres (PGlite, in-process):
 * the analytics-brief §3 worked set, GST parity to the paisa, currency
 * exclusion, cancelled lines, soft-deleted orders and business-timezone
 * buckets (BE-ANA-01, -03, -04, -05, -06).
 *
 * Parity: the same rows are read back with the GST return's own predicates
 * and folded by the real `buildGstReturn` / `summariseCreditNotes`; the SQL
 * figures must equal that fold exactly. Net sales is deliberately NOT equal
 * to the payments summary (cash basis, "Money taken"): a refund of last
 * week's bill lowers today's sales but not today's takings' gross.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { buildGstReturn } from 'src/modules/tax/utils/gst-return';
import { summariseCreditNotes } from 'src/modules/tax/utils/credit-notes';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  categorySales,
  itemSales,
  orderCounts,
  placedOrdersByHour,
  salesByDay,
  salesFigures,
  salesFiguresBy,
  type ReportingClient,
} from './index';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const OTHER = 'r-2';

let db: PGlite;
const client: ReportingClient = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values as unknown[])).rows as T,
};

/** `2026-10-04 19:00` IST → the UTC instant stored in a `timestamp(3)` column. */
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);

interface Seed {
  id: string;
  rid?: string;
  status?: string;
  paymentStatus?: string;
  currency?: string;
  createdAt: string;
  invoicedAt?: string | null;
  invoiceNumber?: string | null;
  deleted?: boolean;
  source?: string;
  pricing: Record<string, unknown>;
  items?: unknown[];
}

const line = (
  id: string,
  name: string,
  qty: number,
  total: number,
  extra: Record<string, unknown> = {},
) => ({ id, menuItemId: `mi-${name}`, name, quantity: qty, totalPrice: total, status: 'served', categoryId: 'cat-main', ...extra });

async function order(s: Seed) {
  await db.query(
    `INSERT INTO orders (id, restaurant_id, order_number, invoice_number, invoiced_at, created_at, deleted_at,
       currency, status, payment_status, order_source, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      s.id,
      s.rid ?? R,
      `ORD-${s.id}`,
      s.invoiceNumber === undefined ? `INV-${s.id}` : s.invoiceNumber,
      s.invoicedAt === null ? null : ist(s.invoicedAt ?? s.createdAt),
      ist(s.createdAt),
      s.deleted ? ist(s.createdAt) : null,
      s.currency ?? 'INR',
      s.status ?? 'completed',
      s.paymentStatus ?? 'paid',
      s.source ?? 'pos',
      JSON.stringify(s.pricing),
      JSON.stringify(s.items ?? []),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, restaurant_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${s.id}`, s.rid ?? R, s.id],
  );
}

async function refund(
  id: string,
  orderId: string,
  amount: number,
  at: string,
  opts: { creditNote?: number | null; status?: string; rid?: string } = {},
) {
  await db.query(
    `INSERT INTO refunds (id, restaurant_id, payment_id, status, amount, credit_note_amount, refunded_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      id,
      opts.rid ?? R,
      `pay-${orderId}`,
      opts.status ?? 'completed',
      amount,
      opts.creditNote === undefined ? null : opts.creditNote,
      ist(at),
    ],
  );
}

/** A GST-style pricing block: per-line breakdown, CGST/SGST split. */
const gstPricing = (taxable: number, rate: number, extra: Record<string, unknown> = {}) => {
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
      items: [{ itemId: 'l1', itemName: 'Thali', taxCode: '9963', taxRate: rate, taxableValue: taxable, totalTax: tax, components: [{ name: 'CGST', amount: half }, { name: 'SGST', amount: Math.round((tax - half) * 100) / 100 }] }],
      componentTotals: { CGST: half, SGST: Math.round((tax - half) * 100) / 100 },
    },
    ...extra,
  };
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, restaurant_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text,
      customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, restaurant_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, restaurant_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL);
    CREATE TABLE menu_items (id text PRIMARY KEY, restaurant_id text NOT NULL, categories jsonb NOT NULL);
  `);
  await db.query(`INSERT INTO menu_items VALUES ('m1', $1, $2)`, [
    R,
    JSON.stringify([{ id: 'cat-main', name: 'Mains' }]),
  ]);

  // §3 worked set: sale ₹1,000 on 4 Oct, refund ₹300 on 5 Oct, an unpaid open
  // order, a cancelled order and a USD order.
  await order({
    id: 'sale',
    createdAt: '2026-10-04 19:00',
    pricing: { subtotal: 1000, discountAmount: 0, taxAmount: 0, total: 1000 },
    items: [line('l1', 'Dosa', 2, 600), line('l2', 'Dosa', 1, 300, { status: 'cancelled' }), line('l3', 'Lassi', 4, 400)],
  });
  await refund('rf-sale', 'sale', 300, '2026-10-05 12:00');
  await order({
    id: 'open',
    status: 'active',
    paymentStatus: 'pending',
    invoicedAt: null,
    invoiceNumber: null,
    createdAt: '2026-10-04 20:00',
    pricing: { total: 500, taxAmount: 0 },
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

  // GST-shaped invoices: breakdown, rounding paisa, a legacy unstamped row
  // with a discount and service charge, a fully refunded bill.
  await order({ id: 'g1', createdAt: '2026-10-06 00:30', pricing: gstPricing(847.46, 18), source: 'qr' });
  await order({ id: 'g2', createdAt: '2026-10-07 13:15', pricing: gstPricing(333.33, 5) });
  await order({
    id: 'legacy',
    invoicedAt: null,
    invoiceNumber: null,
    createdAt: '2026-10-08 14:00',
    pricing: { subtotal: 500, discount: 50, serviceCharge: 25, taxAmount: 23.75, taxRate: 5, total: 498.75 },
  });
  await order({ id: 'full', paymentStatus: 'refunded', createdAt: '2026-10-09 18:00', pricing: gstPricing(100, 18) });
  await refund('rf-full', 'full', 118, '2026-10-09 19:00');
  // A partial refund whose pro-rata tax lands on a half paisa; one with a
  // credit-note amount below the money returned.
  await refund('rf-g1', 'g1', 333.33, '2026-10-10 12:00');
  await refund('rf-g2', 'g2', 120, '2026-10-11 12:00', { creditNote: 100 });
  // Not credit notes: pending and failed refunds.
  await refund('rf-pend', 'g2', 50, '2026-10-11 13:00', { status: 'pending' });
  await refund('rf-fail', 'g2', 50, '2026-10-11 14:00', { status: 'failed' });
  // A September bill refunded in October reduces October.
  await order({ id: 'sept', createdAt: '2026-09-28 12:00', pricing: gstPricing(200, 5) });
  await refund('rf-sept', 'sept', 105, '2026-10-02 10:00');
  // Soft-deleted: never counts.
  await order({ id: 'deleted', deleted: true, createdAt: '2026-10-12 12:00', pricing: { total: 999 } });
  // Another tenant on the same days: never in r-1's figures.
  await order({ id: 'other', rid: OTHER, createdAt: '2026-10-04 19:00', pricing: { total: 7777 } });
}, 60_000);

afterAll(async () => {
  await db?.close();
});

const october = () => parseFinanceRange('2026-10-01', '2026-10-31', TZ);

describe('salesFigures: the §3 worked set', () => {
  it('4 Oct nets 1,000 and 5 Oct nets −300; unpaid, cancelled and USD are out', async () => {
    const day4 = parseFinanceRange('2026-10-04', '2026-10-04', TZ);
    const day5 = parseFinanceRange('2026-10-05', '2026-10-05', TZ);
    const f4 = await salesFigures(client, { scope: R, currency: 'INR', window: day4 });
    const f5 = await salesFigures(client, { scope: R, currency: 'INR', window: day5 });
    expect(f4).toMatchObject({ netSales: 1000, grossSales: 1000, refunds: 0, bills: 1, averageBill: 1000 });
    expect(f4.excluded).toEqual({ count: 1, currencies: ['USD'] });
    expect(f5).toMatchObject({ netSales: -300, grossSales: 0, refunds: 300, bills: 0, creditNotes: 1, averageBill: null });
    expect(f5.excluded).toEqual({ count: 0, currencies: [] });
  });

  it('per business day, every day present', async () => {
    const days = await salesByDay(client, {
      scope: R,
      currency: 'INR',
      window: parseFinanceRange('2026-10-03', '2026-10-06', TZ),
      timeZone: TZ,
      from: '2026-10-03',
      to: '2026-10-06',
    });
    expect(days.map((d) => [d.date, d.netSales])).toEqual([
      ['2026-10-03', 0],
      ['2026-10-04', 1000],
      ['2026-10-05', -300],
      // 00:30 IST on 6 Oct is 6 Oct, not 5 Oct (BE-ANA-03).
      ['2026-10-06', 1000],
    ]);
  });

  it('average bill is gross ÷ bills (D3), unpaid orders never in the denominator', async () => {
    const f = await salesFigures(client, { scope: R, currency: 'INR', window: parseFinanceRange('2026-10-04', '2026-10-04', TZ) });
    expect(f.averageBill).toBe(1000);
  });
});

describe('salesFigures: GST parity for October, to the paisa', () => {
  it('equals buildGstReturn over the same rows', async () => {
    const range = october();
    const f = await salesFigures(client, { scope: R, currency: 'INR', window: range });

    // The GST return's own predicates (invoiceWindowWhere / loadCreditNotes).
    const inv = await db.query<{ id: string; order_number: string; invoice_number: string | null; ts: Date; pricing: unknown; items: unknown }>(
      `SELECT id, order_number, invoice_number, COALESCE(invoiced_at, created_at) AS ts, pricing, items FROM orders
       WHERE restaurant_id = $1 AND deleted_at IS NULL AND currency = 'INR'
         AND ((invoiced_at >= $2 AND invoiced_at < $3)
           OR (invoiced_at IS NULL AND payment_status IN ('paid','partially_refunded','refunded') AND created_at >= $2 AND created_at < $3))`,
      [R, range.start, range.end],
    );
    const cn = await db.query<{ id: string; amount: string; credit_note_amount: string | null; refunded_at: Date; oid: string; order_number: string; invoice_number: string | null; pricing: unknown }>(
      `SELECT rf.id, rf.amount, rf.credit_note_amount, rf.refunded_at, o.id AS oid, o.order_number, o.invoice_number, o.pricing
       FROM refunds rf JOIN payments p ON p.id = rf.payment_id JOIN orders o ON o.id = p.order_id
       WHERE rf.restaurant_id = $1 AND rf.status = 'completed' AND rf.refunded_at >= $2 AND rf.refunded_at < $3
         AND p.restaurant_id = $1 AND o.restaurant_id = $1 AND o.deleted_at IS NULL AND o.currency = 'INR'
         AND (o.invoice_number IS NOT NULL OR o.payment_status IN ('paid','partially_refunded','refunded'))`,
      [R, range.start, range.end],
    );
    const creditNotes = summariseCreditNotes(
      cn.rows.map((r) => ({
        id: r.id,
        amount: r.amount,
        creditNoteAmount: r.credit_note_amount,
        refundedAt: r.refunded_at,
        payment: { order: { id: r.oid, orderNumber: r.order_number, invoiceNumber: r.invoice_number, pricing: r.pricing } },
      })),
      TZ,
    );
    const gst = buildGstReturn({
      invoices: inv.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        invoiceNumber: r.invoice_number,
        invoicedAt: r.ts,
        customerId: null,
        pricing: r.pricing,
        items: r.items,
      })),
      creditNotes,
      buyers: new Map(),
      timeZone: TZ,
      placeOfSupply: 'KA',
    });

    expect(f.bills).toBe(gst.invoices.invoiceCount);
    expect(f.grossSales).toBe(gst.invoices.invoiceValue);
    expect(f.refunds).toBe(gst.creditNotes.value);
    expect(f.creditNotes).toBe(gst.creditNotes.count);
    expect(f.netSales).toBe(
      Math.round((gst.invoices.invoiceValue - gst.creditNotes.value) * 100) / 100,
    );
    expect(f.invoiceTaxableValue).toBe(gst.invoices.taxableValue);
    expect(f.invoiceTax).toBe(gst.invoices.totalTax);
    expect(f.creditNoteTaxableValue).toBe(gst.creditNotes.taxableValue);
    expect(f.creditNoteTax).toBe(gst.creditNotes.totalTax);
    expect(f.taxableValue).toBe(gst.net.taxableValue);
    expect(f.tax).toBe(gst.netTaxLiability);
    // The seeded month is not trivial: refunds, legacy rows, a prior-month bill.
    expect(gst.invoices.invoiceCount).toBe(5);
    expect(gst.creditNotes.count).toBe(5);
    // Worked figure for the PR: gross 1000 + 1000 + 350 + 498.75 + 118.
    expect(f.grossSales).toBe(2966.75);
    // Credit notes 300 + 118 + 333.33 + 100 + 105 = 956.33.
    expect(f.netSales).toBe(2010.42);
  });

  it('legacy rows read discount from `discount` and include service charge in taxable value', async () => {
    const f = await salesFigures(client, { scope: R, currency: 'INR', window: parseFinanceRange('2026-10-08', '2026-10-08', TZ) });
    expect(f).toMatchObject({ grossSales: 498.75, taxableValue: 475, tax: 23.75, discounts: 50, serviceCharge: 25, bills: 1 });
  });
});

describe('scope, currency and deletion', () => {
  it('a soft-deleted order and another tenant contribute nothing', async () => {
    const f = await salesFigures(client, { scope: R, currency: 'INR', window: parseFinanceRange('2026-10-12', '2026-10-12', TZ) });
    expect(f.grossSales).toBe(0);
    const both = await salesFiguresBy(client, { scope: [R, OTHER], currency: 'INR', window: parseFinanceRange('2026-10-04', '2026-10-04', TZ) }, { by: 'restaurant' });
    expect(both.get(R)?.grossSales).toBe(1000);
    expect(both.get(OTHER)?.grossSales).toBe(7777);
  });

  it('an empty scope matches nothing', async () => {
    const f = await salesFigures(client, { scope: [], currency: 'INR', window: october() });
    expect(f).toMatchObject({ grossSales: 0, bills: 0, excluded: { count: 0 } });
  });

  it('sales by source sum to net sales; a credit note follows its order', async () => {
    const w = october();
    const by = await salesFiguresBy(client, { scope: R, currency: 'INR', window: w }, { by: 'source' });
    const total = await salesFigures(client, { scope: R, currency: 'INR', window: w });
    const sum = [...by.values()].reduce((s, f) => s + Math.round(f.netSales * 100), 0) / 100;
    expect(sum).toBe(total.netSales);
    expect(by.get('qr')?.netSales).toBe(Math.round((1000 - 333.33) * 100) / 100);
  });
});

describe('items, hours and counts', () => {
  it('top items exclude cancelled lines (BE-ANA-05) and group by menu item', async () => {
    const r = await itemSales(client, { restaurantId: R, currency: 'INR', window: parseFinanceRange('2026-10-04', '2026-10-04', TZ), limit: 10 });
    expect(r.items.map((i) => [i.name, i.quantity, i.value])).toEqual([
      ['Lassi', 4, 400],
      ['Dosa', 2, 600],
    ]);
    expect(r.totalQuantity).toBe(6);
    const cats = await categorySales(client, { restaurantId: R, currency: 'INR', window: parseFinanceRange('2026-10-04', '2026-10-04', TZ), limit: 10 });
    expect(cats.categories).toEqual([{ categoryId: 'cat-main', name: 'Mains', quantity: 6, value: 1000 }]);
  });

  it('hours are on the business clock; cancelled and deleted excluded', async () => {
    const hours = await placedOrdersByHour(client, { restaurantId: R, currency: 'INR', timeZone: TZ, window: parseFinanceRange('2026-10-04', '2026-10-04', TZ) });
    expect(hours).toHaveLength(24);
    expect(hours[19]).toEqual({ hour: 19, orders: 1, value: 1000 });
    expect(hours[20]).toEqual({ hour: 20, orders: 1, value: 500 });
    expect(hours[21].orders).toBe(0); // cancelled
    // The USD order counts as an order but is never valued in rupees.
    expect(hours[13]).toEqual({ hour: 13, orders: 1, value: 0 });
    const six = await placedOrdersByHour(client, { restaurantId: R, currency: 'INR', timeZone: TZ, window: parseFinanceRange('2026-10-06', '2026-10-06', TZ) });
    expect(six[0].orders).toBe(1);
  });

  it('order counts: created in range, not deleted, split by status', async () => {
    const c = await orderCounts(client, R, parseFinanceRange('2026-10-04', '2026-10-04', TZ));
    expect(c).toEqual({ orders: 3, open: 1, completed: 2, cancelled: 1 });
  });

  it('a UTC process zone does not move a 00:30 IST order', async () => {
    const prev = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      const w = parseFinanceRange('2026-10-06', '2026-10-06', TZ);
      const f = await salesFigures(client, { scope: R, currency: 'INR', window: w });
      expect(f.bills).toBe(1);
    } finally {
      process.env.TZ = prev;
    }
  });
});

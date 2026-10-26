/**
 * Analytics phase B building blocks against a real Postgres (PGlite):
 * the trend's day and week buckets, the weekday × hour heatmap on the
 * business clock (BE-ANA-03: a 00:30 IST order, and DST days in New York and
 * London), voided lines (M12), new vs returning customers with merges
 * (M26), stock cost and wastage (M23, M25), and `compareWindows` (an09).
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  compareWindows,
  customerCounts,
  defaultGrain,
  orderCounts,
  percentOf,
  placedOrdersHeatmap,
  salesFigures,
  salesTrend,
  stockCosts,
  trendBuckets,
  voidedLines,
  weekdayOccurrences,
  type ReportingClient,
} from './index';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const NY = 'r-ny';
const LDN = 'r-ldn';

let db: PGlite;
const client: ReportingClient = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values)).rows as T,
};

/** `2026-10-04 19:00` at a UTC offset → the UTC instant. */
const at = (s: string, offset = '+05:30') =>
  new Date(`${s.replace(' ', 'T')}:00${offset}`);

let n = 0;
async function order(o: {
  rid?: string;
  at: Date;
  total: number;
  status?: string;
  paymentStatus?: string;
  invoiced?: boolean;
  deleted?: boolean;
  currency?: string;
  customer?: string | null;
  items?: unknown[];
}) {
  const id = `o${++n}`;
  const invoiced = o.invoiced ?? true;
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at, deleted_at,
       currency, status, payment_status, order_source, customer_id, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pos',$11,$12,$13)`,
    [
      id,
      o.rid ?? R,
      `ORD-${id}`,
      invoiced ? `INV-${id}` : null,
      invoiced ? o.at : null,
      o.at,
      o.deleted ? o.at : null,
      o.currency ?? 'INR',
      o.status ?? 'completed',
      o.paymentStatus ?? (invoiced ? 'paid' : 'pending'),
      o.customer ?? null,
      JSON.stringify({ subtotal: o.total, taxAmount: 0, total: o.total }),
      JSON.stringify(o.items ?? []),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${id}`, o.rid ?? R, id],
  );
  return id;
}

/**
 * A ledger row as `postMovements` writes it: signed quantity, the unit cost
 * it was valued at, and `value = qty × cost` rounded (0.00, never NULL, for
 * an item with no cost).
 */
async function movement(
  kind: string,
  qty: number,
  unitCost: number,
  when: Date,
  rid = R,
) {
  const value = Math.round(qty * unitCost * 100) / 100;
  await db.query(
    `INSERT INTO stock_transactions (id, business_id, kind, qty_base, unit_cost_base, value, performed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [`st${++n}`, rid, kind, qty, unitCost, value, when],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text, sales_staff_id text,
      customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
    CREATE TABLE customers (id text PRIMARY KEY, business_id text NOT NULL, merged_into_id text);
    CREATE TABLE stock_transactions (id text PRIMARY KEY, business_id text NOT NULL, kind text NOT NULL,
      qty_base numeric(14,3) NOT NULL DEFAULT 0, unit_cost_base numeric(14,6),
      value numeric(14,2), performed_at timestamp(3) NOT NULL);
  `);

  // Two and a half weeks of trade (Mon 29 Sep – Wed 15 Oct), one bill a day
  // of 100 × the day of month, plus a refund on 8 Oct of the 1 Oct bill.
  for (let d = 29; d <= 30; d++) {
    await order({ at: at(`2026-09-${d} 13:00`), total: 100 * d });
  }
  let first = '';
  for (let d = 1; d <= 15; d++) {
    const id = await order({
      at: at(`2026-10-${String(d).padStart(2, '0')} 13:00`),
      total: 100 * d,
    });
    if (d === 1) first = id;
  }
  await db.query(
    `INSERT INTO refunds VALUES ('rf1', $1, $2, 'completed', 40, NULL, $3)`,
    [R, `pay-${first}`, at('2026-10-08 18:00')],
  );

  // 00:30 IST on Tuesday 6 Oct 2026: 19:00 UTC on Monday 5 Oct. Business
  // clock: 6 Oct, Tuesday, hour 0, everywhere. (The brief's "Monday" is the
  // 2025 calendar; the point is the UTC day and weekday are both wrong.)
  await order({ at: at('2026-10-06 00:30'), total: 250 });

  // Voids (M12): a live order with one cancelled line; a cancelled order and a
  // deleted order whose cancelled lines never count; a USD void is counted, not valued.
  await order({
    at: at('2026-10-07 20:00'),
    total: 300,
    items: [
      { name: 'Dosa', quantity: 1, totalPrice: 300, status: 'served' },
      { name: 'Dosa', quantity: 2, totalPrice: 600, status: 'cancelled' },
      { name: 'Lassi', quantity: 0.5, totalPrice: 45, status: 'cancelled' },
    ],
  });
  await order({
    at: at('2026-10-07 21:00'),
    total: 200,
    status: 'cancelled',
    invoiced: false,
    items: [{ name: 'Tea', quantity: 1, totalPrice: 200, status: 'cancelled' }],
  });
  await order({
    at: at('2026-10-07 21:30'),
    total: 200,
    deleted: true,
    invoiced: false,
    status: 'completed',
    items: [{ name: 'Tea', quantity: 1, totalPrice: 200, status: 'cancelled' }],
  });
  await order({
    at: at('2026-10-07 22:00'),
    total: 10,
    currency: 'USD',
    items: [{ name: 'Tea', quantity: 1, totalPrice: 5, status: 'cancelled' }],
  });

  // Customers (M26): c1 first bought in September (returning in October); c2
  // first buys in October (new); c3 was merged into c2, so its October bill is
  // c2's; c4's only bill is in USD (not in the INR figure).
  await db.query(
    `INSERT INTO customers VALUES ('c1',$1,NULL),('c2',$1,NULL),('c3',$1,'c2'),('c4',$1,NULL)`,
    [R],
  );
  await order({ at: at('2026-09-20 12:00'), total: 1, customer: 'c1' });
  await order({ at: at('2026-10-09 12:00'), total: 1, customer: 'c1' });
  await order({ at: at('2026-10-10 12:00'), total: 1, customer: 'c2' });
  await order({ at: at('2026-10-11 12:00'), total: 1, customer: 'c3' });
  await order({
    at: at('2026-10-12 12:00'),
    total: 1,
    customer: 'c4',
    currency: 'USD',
  });
  // c5 paid in USD in August and in rupees in October: returning, not new.
  await db.query(`INSERT INTO customers VALUES ('c5',$1,NULL)`, [R]);
  await order({
    at: at('2026-08-15 12:00'),
    total: 1,
    customer: 'c5',
    currency: 'USD',
  });
  await order({ at: at('2026-10-13 12:00'), total: 1, customer: 'c5' });

  // Stock (M23, M25): signed values, out < 0.
  await movement('sale', -0.5, 241, at('2026-10-03 13:00')); // -120.50
  await movement('sale', -0.25, 321, at('2026-10-04 13:00')); // -80.25
  await movement('sale_reversal', 0.1, 205, at('2026-10-05 13:00')); // +20.50
  await movement('waste', -0.2, 150, at('2026-10-05 22:00')); // -30.00
  await movement('add', 5, 199.8, at('2026-10-05 10:00'));
  await movement('waste', -1, 500, at('2026-10-05 10:00'), 'r-other');
  // November: sales of items with no cost only. The ledger writes 0.00, so
  // nothing is costed → null, never ₹0.
  await movement('sale', -2, 0, at('2026-11-03 13:00'));
  // December: one costed sale and one of an item with no cost → partial.
  await movement('sale', -1, 90, at('2026-12-03 13:00'));
  await movement('sale', -3, 0, at('2026-12-03 13:05'));

  // DST: New York falls back on Sun 1 Nov 2026 at 02:00 EDT → 01:00 EST, so
  // 01:30 happens twice; London on Sun 25 Oct 2026 at 02:00 BST → 01:00 GMT.
  await order({ rid: NY, at: at('2026-11-01 01:30', '-04:00'), total: 10 });
  await order({ rid: NY, at: at('2026-11-01 01:30', '-05:00'), total: 20 });
  await order({ rid: NY, at: at('2026-11-01 23:30', '-05:00'), total: 30 });
  await order({ rid: LDN, at: at('2026-10-25 01:30', '+01:00'), total: 10 });
  await order({ rid: LDN, at: at('2026-10-25 01:30', '+00:00'), total: 20 });
}, 60_000);

afterAll(async () => {
  await db?.close();
});

const range = (from: string, to: string, tz = TZ) =>
  parseFinanceRange(from, to, tz);

describe('trend buckets', () => {
  it('days, or seven-day runs from `from` (the last one cut short)', () => {
    expect(
      trendBuckets({ from: '2026-10-01', to: '2026-10-03' }, 'day'),
    ).toEqual([
      { from: '2026-10-01', to: '2026-10-01' },
      { from: '2026-10-02', to: '2026-10-02' },
      { from: '2026-10-03', to: '2026-10-03' },
    ]);
    expect(
      trendBuckets({ from: '2026-10-01', to: '2026-10-16' }, 'week'),
    ).toEqual([
      { from: '2026-10-01', to: '2026-10-07' },
      { from: '2026-10-08', to: '2026-10-14' },
      { from: '2026-10-15', to: '2026-10-16' },
    ]);
  });

  it('daily up to 92 days, weekly beyond', () => {
    expect(defaultGrain({ from: '2026-01-01', to: '2026-04-02' })).toBe('day');
    expect(defaultGrain({ from: '2026-01-01', to: '2026-04-03' })).toBe('week');
  });

  it('daily sales on the business clock; Σ buckets = the period figure', async () => {
    const r = range('2026-10-01', '2026-10-15');
    const q = { scope: R, currency: 'INR', range: r, window: r };
    const days = await salesTrend(client, { ...q, grain: 'day' });
    const total = await salesFigures(client, {
      scope: R,
      currency: 'INR',
      window: r,
    });
    expect(days).toHaveLength(15);
    // The 00:30 IST order sits on 6 Oct, not 5 Oct (its UTC date).
    expect(days.find((d) => d.from === '2026-10-05')?.grossSales).toBe(500);
    expect(days.find((d) => d.from === '2026-10-06')?.grossSales).toBe(850);
    // The refund reduces the day it was made.
    expect(days.find((d) => d.from === '2026-10-08')?.refunds).toBe(40);
    expect(days.find((d) => d.from === '2026-10-08')?.netSales).toBe(760);
    const sum = (k: 'netSales' | 'grossSales' | 'bills') =>
      Math.round(days.reduce((a, d) => a + d[k], 0) * 100) / 100;
    expect(sum('netSales')).toBe(total.netSales);
    expect(sum('grossSales')).toBe(total.grossSales);
    expect(sum('bills')).toBe(total.bills);
  });

  it('weekly buckets sum to the same figure, and line up with the previous period', async () => {
    const r = range('2026-10-01', '2026-10-15');
    const weeks = await salesTrend(client, {
      scope: R,
      currency: 'INR',
      range: r,
      window: r,
      grain: 'week',
    });
    const total = await salesFigures(client, {
      scope: R,
      currency: 'INR',
      window: r,
    });
    expect(weeks.map((w) => [w.from, w.to])).toEqual([
      ['2026-10-01', '2026-10-07'],
      ['2026-10-08', '2026-10-14'],
      ['2026-10-15', '2026-10-15'],
    ]);
    // Week 1: 100+…+700 + the 00:30 order 250 + the void order 300.
    expect(weeks[0].grossSales).toBe(2800 + 250 + 300);
    expect(weeks[2].grossSales).toBe(1500);
    expect(
      Math.round(weeks.reduce((a, w) => a + w.netSales, 0) * 100) / 100,
    ).toBe(total.netSales);
  });
});

describe('heatmap (M19 by weekday × hour)', () => {
  it('168 cells; the 00:30 IST order is Tuesday hour 0; Σ cells = M10', async () => {
    const r = range('2026-10-01', '2026-10-15');
    const map = await placedOrdersHeatmap(client, {
      businessId: R,
      currency: 'INR',
      timeZone: TZ,
      window: r,
    });
    expect(map.cells).toHaveLength(168);
    expect(map.cells[0]).toMatchObject({ weekday: 1, hour: 0 });
    const cell = (w: number, h: number) =>
      map.cells.find((c) => c.weekday === w && c.hour === h);
    expect(cell(2, 0)).toEqual({ weekday: 2, hour: 0, orders: 1, value: 250 });
    // Nothing lands on its UTC weekday and hour (Monday 19:00).
    expect(cell(1, 19).orders).toBe(0);
    // Cancelled and deleted orders are out; a USD order is counted, not valued.
    expect(cell(3, 21).orders).toBe(0);
    expect(cell(3, 22)).toMatchObject({ orders: 1, value: 0 });
    const counts = await orderCounts(client, R, r);
    expect(map.totalOrders).toBe(counts.orders);
    expect(map.daysWithOrders).toBe(15);
  });

  it('New York fall-back day: both 01:30s are hour 1 on Sunday 1 Nov', async () => {
    const tz = 'America/New_York';
    const r = range('2026-11-01', '2026-11-01', tz);
    const map = await placedOrdersHeatmap(client, {
      businessId: NY,
      currency: 'INR',
      timeZone: tz,
      window: r,
    });
    const sunday = map.cells.filter((c) => c.weekday === 7 && c.orders > 0);
    expect(sunday.map((c) => [c.hour, c.orders, c.value])).toEqual([
      [1, 2, 30],
      [23, 1, 30],
    ]);
    // The 25-hour day holds all three, and nothing spills into Monday.
    expect(map.totalOrders).toBe(3);
  });

  it('London fall-back day: both 01:30s are hour 1 on Sunday 25 Oct', async () => {
    const tz = 'Europe/London';
    const map = await placedOrdersHeatmap(client, {
      businessId: LDN,
      currency: 'INR',
      timeZone: tz,
      window: range('2026-10-25', '2026-10-25', tz),
    });
    expect(
      map.cells
        .filter((c) => c.orders > 0)
        .map((c) => [c.weekday, c.hour, c.orders]),
    ).toEqual([[7, 1, 2]]);
  });

  it('weekday occurrences of a range', () => {
    // Thu 1 Oct – Wed 14 Oct 2026: two of each weekday.
    expect(weekdayOccurrences('2026-10-01', '2026-10-14')).toEqual([
      2, 2, 2, 2, 2, 2, 2,
    ]);
    // Thu 1 – Sat 3: Thu, Fri, Sat.
    expect(weekdayOccurrences('2026-10-01', '2026-10-03')).toEqual([
      0, 0, 0, 1, 1, 1, 0,
    ]);
  });
});

describe('voided lines (M12)', () => {
  it('cancelled lines on live orders only; USD counted, not valued; fractional quantities', async () => {
    const v = await voidedLines(client, {
      businessId: R,
      currency: 'INR',
      window: range('2026-10-07', '2026-10-07'),
    });
    expect(v).toEqual({ lines: 3, quantity: 3.5, value: 645 });
  });
});

describe('customers (M26)', () => {
  it('new vs returning, merged duplicates as the survivor, walk-ins counted', async () => {
    const c = await customerCounts(client, {
      businessId: R,
      currency: 'INR',
      window: range('2026-10-01', '2026-10-31'),
    });
    // c1 (returning), c2 (new; c3's bill is c2's), c5 (returning: its first
    // bill was in USD). c4 is USD only.
    expect(c.customers).toBe(3);
    expect(c.newCustomers).toBe(1);
    expect(c.returningCustomers).toBe(2);
    // 15 daily bills + the 00:30 and void orders, no customer.
    expect(c.walkInBills).toBe(17);
  });

  it('a customer whose first bill is in the window is new there, returning after', async () => {
    const sept = await customerCounts(client, {
      businessId: R,
      currency: 'INR',
      window: range('2026-09-01', '2026-09-30'),
    });
    expect(sept).toMatchObject({ customers: 1, newCustomers: 1 });
  });
});

describe('stock costs (M23, M25)', () => {
  it('cost of sales is −Σ sale and sale_reversal values; wastage −Σ waste; tenant-scoped', async () => {
    const s = await stockCosts(client, {
      businessId: R,
      window: range('2026-10-01', '2026-10-31'),
    });
    expect(s).toEqual({
      costOfSales: 180.25,
      wastage: 30,
      costedSaleMovements: 2,
      uncostedSaleMovements: 0,
    });
    expect(percentOf(180.25, 1000)).toBe(18);
  });

  it('nothing costed (the ledger wrote 0.00) → null cost of sales, never ₹0', async () => {
    const s = await stockCosts(client, {
      businessId: R,
      window: range('2026-11-01', '2026-11-30'),
    });
    expect(s.costOfSales).toBeNull();
    expect(s.wastage).toBe(0);
    expect(s.uncostedSaleMovements).toBe(1);
  });

  it('some items without a cost → the figure is flagged partial', async () => {
    const s = await stockCosts(client, {
      businessId: R,
      window: range('2026-12-01', '2026-12-31'),
    });
    expect(s).toEqual({
      costOfSales: 90,
      wastage: 0,
      costedSaleMovements: 1,
      uncostedSaleMovements: 1,
    });
  });
});

describe('compareWindows (an09)', () => {
  // Saturday 10 Oct 2026, 14:05 IST.
  const NOW = new Date('2026-10-10T08:35:00.000Z');

  it('today, default: the same weekday last week up to the same time (D4)', () => {
    const c = compareWindows(range('2026-10-10', '2026-10-10'), undefined, NOW);
    expect(c.mode).toBe('same_weekday');
    expect(c.previous).toMatchObject({ from: '2026-10-03', to: '2026-10-03' });
    expect(c.previous.end.toISOString()).toBe('2026-10-03T08:35:00.000Z');
    expect(c.current.end).toEqual(NOW);
    expect(c.cutoff).toBe('14:05');
    // The ghost is the whole of last Saturday.
    expect(c.ghost.end.toISOString()).toBe('2026-10-03T18:30:00.000Z');
  });

  it('today vs the previous period: yesterday up to the same time', () => {
    const c = compareWindows(range('2026-10-10', '2026-10-10'), 'prev', NOW);
    expect(c.mode).toBe('previous_period');
    expect(c.previous).toMatchObject({ from: '2026-10-09', to: '2026-10-09' });
    expect(c.previous.end.toISOString()).toBe('2026-10-09T08:35:00.000Z');
    expect(c.cutoff).toBe('14:05');
  });

  it('the last 7 days vs the same days a week earlier, cut at now', () => {
    const c = compareWindows(range('2026-10-04', '2026-10-10'), 'week', NOW);
    expect(c.mode).toBe('previous_week');
    expect(c.previous).toMatchObject({ from: '2026-09-27', to: '2026-10-03' });
    expect(c.previous.end.toISOString()).toBe('2026-10-03T08:35:00.000Z');
  });

  it('a closed range vs the previous period of the same length, uncut', () => {
    const r = range('2026-09-01', '2026-09-30');
    const c = compareWindows(r, undefined, NOW);
    expect(c.mode).toBe('previous_period');
    expect(c.previous).toMatchObject({ from: '2026-08-02', to: '2026-08-31' });
    expect(c.current.end).toEqual(r.end);
    expect(c.cutoff).toBeNull();
  });

  it('a range that ends after today is open too: both sides stop at now', () => {
    const c = compareWindows(range('2026-10-01', '2026-10-31'), undefined, NOW);
    expect(c.mode).toBe('previous_period');
    expect(c.current.end).toEqual(NOW);
    expect(c.previous).toMatchObject({ from: '2026-08-31', to: '2026-09-30' });
    // 31 days earlier, same wall-clock time.
    expect(c.previous.end.toISOString()).toBe('2026-09-09T08:35:00.000Z');
    expect(c.cutoff).toBe('14:05');
  });

  it('`week` on a range longer than 7 days is a 400', () => {
    expect(() =>
      compareWindows(range('2026-10-01', '2026-10-08'), 'week', NOW),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'ANALYTICS_COMPARE_INVALID',
        }) as unknown,
      }),
    );
  });

  it('DST: a London week across the fall-back compares wall-clock days', () => {
    const tz = 'Europe/London';
    const c = compareWindows(
      range('2026-10-26', '2026-11-01', tz),
      'week',
      NOW,
    );
    // Sun 25 Oct is 25 hours long; the windows are wall-clock midnights:
    // Mon 19 Oct 00:00 BST to Mon 26 Oct 00:00 GMT (7 days and 1 hour).
    expect(c.previous.from).toBe('2026-10-19');
    expect(c.previous.start.toISOString()).toBe('2026-10-18T23:00:00.000Z');
    expect(c.previous.end.toISOString()).toBe('2026-10-26T00:00:00.000Z');
  });
});

/**
 * UI-4h dashboard tiles against a real Postgres (PGlite): pieces sold and
 * the share paid by one method, per window (range, cut at now, the same
 * time last week) and per business day, tenant- and currency-scoped.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { compareRange, type ReportingClient } from 'src/lib/reporting';
import {
  createCatalogTables,
  seedCatalog,
} from '../../../test/helpers/pglite-catalog';
import {
  itemsSoldWindows,
  paymentShareWindows,
  sharePct,
  type TileWindows,
} from './home-tiles.queries';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const OTHER = 'r-2';
let db: PGlite;
const client: ReportingClient = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values)).rows as T,
};
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);

let n = 0;
const shirtLine = (id: string, quantity: number, status: string) => ({
  id,
  menuItemId: 'mi-Shirt',
  name: 'Shirt',
  quantity,
  totalPrice: quantity * 100,
  status,
  categoryId: 'cat-main',
});
async function sale(
  at: string,
  qty: number,
  opts: {
    rid?: string;
    currency?: string;
    cancelledLine?: boolean;
    method?: string;
    amount?: number;
    status?: string;
    verification?: string | null;
    deleted?: boolean;
    /** An offline sale's time of supply (the tax point), when it differs. */
    suppliedAt?: string;
  } = {},
) {
  const id = `o${++n}`;
  const rid = opts.rid ?? R;
  const items = [
    shirtLine(`${id}-a`, qty, 'served'),
    ...(opts.cancelledLine ? [shirtLine(`${id}-b`, 9, 'cancelled')] : []),
  ];
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at, currency, status, payment_status, pricing, items, supplied_at)
     VALUES ($1,$2,$3,$4,$5,$5,$6,'completed','paid',$7,$8,$9)`,
    [
      id,
      rid,
      `ORD-${id}`,
      `INV-${id}`,
      ist(at),
      opts.currency ?? 'INR',
      JSON.stringify({ total: qty * 100 }),
      JSON.stringify(items),
      opts.suppliedAt ? ist(opts.suppliedAt) : null,
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id, method, status, amount, currency, verification, created_at, deleted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      `pay-${id}`,
      rid,
      id,
      opts.method ?? 'cash',
      opts.status ?? 'completed',
      opts.amount ?? qty * 100,
      opts.currency ?? 'INR',
      opts.verification ?? null,
      ist(at),
      opts.deleted ? ist(at) : null,
    ],
  );
}

// Tue 3 Nov 2026, 11:00 IST; last Tue = 27 Oct.
const NOW = ist('2026-11-03 11:00');
function windows(): TileWindows {
  const range = parseFinanceRange('2026-11-03', '2026-11-03', TZ);
  const cmp = compareRange(range, NOW);
  return {
    range,
    cut: cmp.current,
    previous: cmp.previous,
    spark: parseFinanceRange('2026-10-21', '2026-11-03', TZ),
  };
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
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL,
      method text NOT NULL, status text NOT NULL, amount numeric(10,2) NOT NULL, currency text NOT NULL,
      verification text, created_at timestamp(3) NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, payment_id text NOT NULL, business_id text NOT NULL,
      amount numeric(10,2) NOT NULL, method text NOT NULL, status text NOT NULL);
  `);
  await createCatalogTables(db);
  await seedCatalog(db, R, {
    categories: [{ id: 'cat-main', name: 'Mains' }],
    items: [
      { id: 'mi-Shirt', name: 'Shirt', categoryId: 'cat-main', image: null },
    ],
  });

  // Today: 2 pieces at 10:30 (before now) + a cancelled line that never counts.
  await sale('2026-11-03 10:30', 2, { method: 'upi', cancelledLine: true });
  await sale('2026-11-03 10:45', 1, { method: 'cash' });
  // Last Tue: 3 by 11:00, 5 after (outside the cut, inside the day).
  await sale('2026-10-27 10:00', 3, { method: 'upi' });
  await sale('2026-10-27 18:00', 5, { method: 'cash' });
  // Noise: other tenant, other currency, a disputed UPI, a deleted payment, a non-money tender.
  await sale('2026-11-03 10:10', 7, { rid: OTHER, method: 'upi' });
  await sale('2026-11-03 10:20', 4, { currency: 'USD', method: 'upi' });
  await db.query(
    `INSERT INTO payments VALUES ('p-disp',$1,'o1','upi','completed',500,'INR','disputed',$2,NULL)`,
    [R, ist('2026-11-03 10:31')],
  );
  await db.query(
    `INSERT INTO payments VALUES ('p-del',$1,'o1','upi','completed',500,'INR',NULL,$2,$2)`,
    [R, ist('2026-11-03 10:32')],
  );
  await db.query(
    `INSERT INTO payments VALUES ('p-acct',$1,'o1','on_account','completed',500,'INR',NULL,$2,NULL)`,
    [R, ist('2026-11-03 10:33')],
  );
  await db.query(
    `INSERT INTO payments VALUES ('p-pend',$1,'o1','upi','pending',500,'INR',NULL,$2,NULL)`,
    [R, ist('2026-11-03 10:34')],
  );
});
afterAll(async () => db.close());

describe('itemsSoldWindows', () => {
  it('counts live lines of the window, like for like, per day, this tenant and currency only', async () => {
    const f = await itemsSoldWindows(client, {
      businessId: R,
      currency: 'INR',
      timeZone: TZ,
      windows: windows(),
    });
    expect(f.range).toBe(3);
    expect(f.cut).toBe(3);
    // Last Tue by 11:00 only: the 18:00 sale is outside the comparison.
    expect(f.previous).toBe(3);
    expect(f.byDay.get('2026-11-03')).toBe(3);
    expect(f.byDay.get('2026-10-27')).toBe(8);
    expect(f.byDay.get('2026-10-28')).toBeUndefined();
  });
});

describe('paymentShareWindows', () => {
  it('UPI against money received: no disputed, deleted, pending, non-money, other tenant or currency', async () => {
    const s = await paymentShareWindows(client, {
      businessId: R,
      currency: 'INR',
      timeZone: TZ,
      method: 'upi',
      windows: windows(),
    });
    expect(s.method.range).toBe(200);
    expect(s.total.range).toBe(300);
    expect(s.method.previous).toBe(300);
    expect(s.total.previous).toBe(300);
    expect(s.total.byDay.get('2026-10-27')).toBe(800);
    expect(sharePct(s.method.range, s.total.range)).toBe(66.7);
  });
});

describe('sharePct', () => {
  it('is null with no basis', () => {
    expect(sharePct(0, 0)).toBeNull();
    expect(sharePct(5, 10)).toBe(50);
  });
});

describe('money-path edges (review)', () => {
  const R3 = 'r-3';
  beforeAll(async () => {
    await seedCatalog(db, R3, {
      categories: [{ id: 'cat-main', name: 'Mains' }],
      items: [
        { id: 'mi-Shirt', name: 'Shirt', categoryId: 'cat-main', image: null },
      ],
    });
    // Refunded since: still money received that day (the refund is its own day's).
    await sale('2026-11-03 09:00', 1, {
      rid: R3,
      method: 'upi',
      status: 'refunded',
    });
    await sale('2026-11-03 09:10', 1, {
      rid: R3,
      method: 'upi',
      status: 'partially_refunded',
    });
    // Stored value and vouchers aren't money received.
    await sale('2026-11-03 09:20', 1, { rid: R3, method: 'store_credit' });
    await sale('2026-11-03 09:30', 1, { rid: R3, method: 'gift_voucher' });
    // Taken offline last Tue 10:00, invoiced at sync today: its tax point is last Tue.
    await sale('2026-11-03 09:40', 4, {
      rid: R3,
      suppliedAt: '2026-10-27 10:00',
    });
    // After now, inside today: in the range, outside the cut.
    await sale('2026-11-03 18:00', 2, { rid: R3, method: 'card' });
  });

  it('counts refunded and partly refunded payments with no refund rows in full; leaves stored value out', async () => {
    const s = await paymentShareWindows(client, {
      businessId: R3,
      currency: 'INR',
      timeZone: TZ,
      method: 'upi',
      windows: windows(),
    });
    expect(s.method.cut).toBe(200);
    // 2 UPI + the cash of the offline sale (paid today), not the 2 stored-value tenders.
    expect(s.total.cut).toBe(600);
    // The 18:00 card payment is today's but after the cut.
    expect(s.total.range).toBe(800);
  });

  it('pieces follow the tax point (supplied_at), and the cut stops at now', async () => {
    const f = await itemsSoldWindows(client, {
      businessId: R3,
      currency: 'INR',
      timeZone: TZ,
      windows: windows(),
    });
    expect(f.previous).toBe(4);
    expect(f.byDay.get('2026-10-27')).toBe(4);
    expect(f.cut).toBe(4);
    expect(f.range).toBe(6);
  });

  it('card for a non-INR business, in that currency only', async () => {
    await sale('2026-11-03 10:00', 3, {
      rid: 'r-4',
      method: 'card',
      currency: 'AED',
    });
    await sale('2026-11-03 10:05', 1, {
      rid: 'r-4',
      method: 'cash',
      currency: 'AED',
    });
    await sale('2026-11-03 10:06', 1, {
      rid: 'r-4',
      method: 'card',
      currency: 'INR',
    });
    const s = await paymentShareWindows(client, {
      businessId: 'r-4',
      currency: 'AED',
      timeZone: TZ,
      method: 'card',
      windows: windows(),
    });
    expect(s.method.cut).toBe(300);
    expect(s.total.cut).toBe(400);
  });

  it('a past range: the cut is the whole range', () => {
    const range = parseFinanceRange('2026-10-25', '2026-10-31', TZ);
    const cmp = compareRange(range, NOW);
    expect(cmp.current).toEqual({ start: range.start, end: range.end });
    expect(cmp.previous.from).toBe('2026-10-18');
    expect(cmp.previous.to).toBe('2026-10-24');
  });
});

describe('CQ-5 (A-16): shares net of refunds', () => {
  const R5 = 'r-5';
  beforeAll(async () => {
    await seedCatalog(db, R5, {
      categories: [{ id: 'cat-main', name: 'Mains' }],
      items: [
        { id: 'mi-Shirt', name: 'Shirt', categoryId: 'cat-main', image: null },
      ],
    });
    // The cafe's day: Order 1 paid ₹380 by UPI and refunded in full, then ₹230 cash.
    await sale('2026-11-03 09:00', 1, {
      rid: R5,
      method: 'upi',
      amount: 380,
      status: 'refunded',
    });
    await sale('2026-11-03 09:30', 1, { rid: R5, method: 'cash', amount: 230 });
    // ₹100 card, ₹40 refunded: ₹60 kept.
    await sale('2026-11-03 09:40', 1, {
      rid: R5,
      method: 'card',
      amount: 100,
      status: 'partially_refunded',
    });
    type RefundRow = {
      id: string;
      paymentId: string;
      amount: number;
      method: string;
      status?: string;
      rid?: string;
    };
    const refund = (r: RefundRow) =>
      db.query(
        `INSERT INTO refunds (id, payment_id, business_id, amount, method, status) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          r.id,
          r.paymentId,
          r.rid ?? R5,
          r.amount,
          r.method,
          r.status ?? 'completed',
        ],
      );
    const upi = `pay-o${n - 2}`;
    const card = `pay-o${n}`;
    await refund({ id: 'rf-1', paymentId: upi, amount: 380, method: 'upi' });
    await refund({ id: 'rf-2', paymentId: card, amount: 40, method: 'cash' });
    // Not money out: a pending gateway refund, a refund to store credit,
    // and a row of another tenant naming the same payment.
    await refund({
      id: 'rf-3',
      paymentId: card,
      amount: 10,
      method: 'original',
      status: 'pending',
    });
    await refund({
      id: 'rf-4',
      paymentId: card,
      amount: 5,
      method: 'store_credit',
    });
    await refund({
      id: 'rf-5',
      paymentId: card,
      amount: 50,
      method: 'cash',
      rid: OTHER,
    });
  });

  it('each payment counts net of its money refunds, on the day it was taken', async () => {
    const s = await paymentShareWindows(client, {
      businessId: R5,
      currency: 'INR',
      timeZone: TZ,
      method: 'upi',
      windows: windows(),
    });
    expect(s.method.range).toBe(0);
    expect(s.total.range).toBe(290);
    expect(s.total.byDay.get('2026-11-03')).toBe(290);
    expect(sharePct(s.method.range, s.total.range)).toBe(0);
    expect(Object.fromEntries(s.byMethod)).toEqual({
      upi: 0,
      cash: 230,
      card: 60,
    });
  });
});

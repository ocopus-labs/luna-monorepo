/**
 * RX-33 retail rollup dimensions against a real Postgres (PGlite, in
 * process) with the real migrations:
 *
 *  1. **Rollup parity vs orders.** Sales by salesperson and by variant read
 *     from `sales_daily_items` equal the same figures read live from the
 *     order lines, to the paisa; Σ over salespeople = item sales.
 *  2. **The dimensions.** A line's seller is its `soldBy`, else the order's
 *     `sales_staff_id`; `line_discount` = line discount + scheme shares;
 *     cancelled lines and unpaid orders never count.
 *  3. **Version gate.** A day rolled up before RX-33 (`dimensions_version`
 *     0) is read live by the dimension readers, so it never reports sales
 *     under "no salesperson"; the item readers still use it.
 *  4. **Recompute / rebuild is idempotent** (twice = same rows).
 *  5. **Currency buckets.** A USD sale is its own bucket, never added to INR.
 *  6. **Commission** earned and reversed per salesperson in the window,
 *     tenant-scoped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { createCatalogTables } from '../../../test/helpers/pglite-catalog';
import { asRenamedByFnd1b } from '../../../test/helpers/fnd1b-history';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  commissionBySalesperson,
  dayKeys,
  itemSales,
  rebuildSalesDay,
  recomputeSalesDay,
  rollupParity,
  rollupPlan,
  salesBySalesperson,
  salesByVariant,
  type RollupClient,
  type RunInTransaction,
  type SalesDimensionRange,
} from './index';

const TZ = 'Asia/Kolkata';
const B = 'b-retail';
const OTHER = 'b-other';
const TODAY = '2026-11-05';
const FROM = '2026-10-20';
const TO = '2026-10-22';

let db: PGlite;
const clientOf = (q: { query: PGlite['query'] }): RollupClient => ({
  $queryRaw: async <T>(s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).rows as T,
  $executeRaw: async (s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).affectedRows ?? 0,
});
let client: RollupClient;

const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);

const shirt = (
  variant: string,
  qty: number,
  total: number,
  extra: Record<string, unknown> = {},
) => ({
  id: `l-${variant}-${Math.random().toString(36).slice(2, 8)}`,
  menuItemId: 'mi-shirt',
  name: 'Oxford shirt',
  quantity: qty,
  totalPrice: total,
  status: 'served',
  categoryId: 'cat-shirts',
  variantId: `v-${variant}`,
  variant: { id: `v-${variant}`, label: variant, sku: `SH-${variant}` },
  ...extra,
});

interface Seed {
  id: string;
  business?: string;
  createdAt: string;
  currency?: string;
  salesStaffId?: string | null;
  paymentStatus?: string;
  invoiced?: boolean;
  items: unknown[];
}

async function order(s: Seed) {
  const invoiced = s.invoiced ?? true;
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at,
       currency, status, payment_status, order_source, pricing, items, sales_staff_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pos',$10,$11,$12)`,
    [
      s.id,
      s.business ?? B,
      `ORD-${s.id}`,
      invoiced ? `INV-${s.id}` : null,
      invoiced ? ist(s.createdAt) : null,
      ist(s.createdAt),
      s.currency ?? 'INR',
      invoiced ? 'completed' : 'active',
      s.paymentStatus ?? (invoiced ? 'paid' : 'pending'),
      JSON.stringify({ total: 0 }),
      JSON.stringify(s.items),
      s.salesStaffId ?? null,
    ],
  );
}

async function recompute(business = B, from = FROM, to = TO) {
  for (const day of dayKeys(from, to)) {
    await db.transaction(async (tx) => {
      await recomputeSalesDay(clientOf(tx), business, day, TZ);
    });
  }
  // The spec's "now" is TODAY: stamp the days as computed after they closed.
  await db.query(
    `UPDATE sales_daily_days SET computed_at = $1::timestamp
     WHERE business_id = $2 AND business_day BETWEEN $3::date AND $4::date`,
    [`${TODAY} 06:00`, business, from, to],
  );
}

const range = (from = FROM, to = TO): SalesDimensionRange => ({
  businessId: B,
  timeZone: TZ,
  from,
  to,
  today: TODAY,
  window: parseFinanceRange(from, to, TZ),
});

async function itemRows(business = B) {
  return (
    await db.query<Record<string, unknown>>(
      `SELECT business_day::text, currency, item_key, category_key, variant_id,
              sales_staff_id, quantity::text, item_value::text, line_discount::text,
              variant_label, sku
       FROM sales_daily_items WHERE business_id = $1
       ORDER BY 1, 2, 3, 4, 5, 6`,
      [business],
    )
  ).rows;
}

beforeAll(async () => {
  db = new PGlite();
  client = clientOf(db);
  await db.exec(`
    CREATE TABLE businesses (id text PRIMARY KEY, timezone text NOT NULL DEFAULT 'UTC');
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text,
      sales_staff_id text, customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL,
      credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
    CREATE TABLE business_users (id text PRIMARY KEY, business_id text NOT NULL, user_id text NOT NULL);
    CREATE TABLE staff_commissions (id text PRIMARY KEY, business_id text NOT NULL,
      business_user_id text NOT NULL, amount numeric(10,2) NOT NULL, currency text NOT NULL,
      earned_at timestamp(3) NOT NULL, sales_return_id text);
  `);
  const migration = (name: string) =>
    readFileSync(
      join(__dirname, `../../../prisma/migrations/${name}/migration.sql`),
      'utf8',
    );
  await db.exec(asRenamedByFnd1b(migration('20261022100000_analytics_rollup')));
  await db.exec(migration('20261221700200_rx33_rollup_dimensions'));
  await db.query(`INSERT INTO businesses VALUES ($1, $2), ($3, $2)`, [
    B,
    TZ,
    OTHER,
  ]);
  await createCatalogTables(db);

  // 20 Oct: Asha sells the whole bill (order salesperson); one line is
  // cancelled; one has a 10 % line discount, another a scheme share.
  await order({
    id: 'o1',
    createdAt: '2026-10-20 11:00',
    salesStaffId: 'u-asha',
    items: [
      shirt('M-Navy', 2, 2000, {
        lineDiscount: { type: 'percentage', value: 10, amount: 200 },
      }),
      shirt('L-Navy', 1, 1000, {
        promotions: [{ id: 'p1', name: 'Diwali', amount: 150.5 }],
      }),
      shirt('L-Navy', 1, 1000, { status: 'cancelled' }),
    ],
  });
  // 21 Oct: the order names Asha but one line is Ravi's (`soldBy` wins);
  // a line without a variant; a 00:30 IST sale belongs to 21 Oct.
  await order({
    id: 'o2',
    createdAt: '2026-10-21 00:30',
    salesStaffId: 'u-asha',
    items: [
      shirt('M-Navy', 1, 1000, { soldBy: 'u-ravi' }),
      {
        id: 'l-belt',
        menuItemId: 'mi-belt',
        name: 'Belt',
        quantity: 1,
        totalPrice: 499.99,
        status: 'served',
        lineDiscount: { type: 'fixed', value: 0.33, amount: 0.33 },
      },
    ],
  });
  // 22 Oct: no salesperson at all; an unpaid order never counts.
  await order({
    id: 'o3',
    createdAt: '2026-10-22 18:00',
    items: [shirt('S-White', 3, 2400)],
  });
  await order({
    id: 'open',
    createdAt: '2026-10-22 19:00',
    salesStaffId: 'u-asha',
    invoiced: false,
    items: [shirt('S-White', 9, 9999)],
  });
  // A USD sale by Ravi (its own bucket) and another business's sale.
  await order({
    id: 'usd',
    createdAt: '2026-10-21 13:00',
    currency: 'USD',
    salesStaffId: 'u-ravi',
    items: [shirt('M-Navy', 1, 40)],
  });
  await order({
    id: 'other',
    business: OTHER,
    createdAt: '2026-10-21 13:00',
    salesStaffId: 'u-asha',
    items: [shirt('M-Navy', 5, 77777)],
  });

  await db.query(
    `INSERT INTO business_users VALUES
       ('bu-asha', $1, 'u-asha'), ('bu-ravi', $1, 'u-ravi'), ('bu-x', $2, 'u-asha')`,
    [B, OTHER],
  );
  await db.query(
    `INSERT INTO staff_commissions VALUES
       ('c1', $1, 'bu-asha', 180, 'INR', $3, NULL),
       ('c2', $1, 'bu-asha', 84.95, 'INR', $3, NULL),
       ('c3', $1, 'bu-asha', -18, 'INR', $4, 'ret-1'),
       ('c4', $1, 'bu-ravi', 100, 'INR', $4, NULL),
       ('c5', $1, 'bu-ravi', 4, 'USD', $4, NULL),
       ('c6', $1, 'bu-asha', 999, 'INR', $5, NULL),
       ('c7', $2, 'bu-x', 5000, 'INR', $4, NULL)`,
    [
      B,
      OTHER,
      ist('2026-10-20 11:00'),
      ist('2026-10-21 12:00'),
      ist('2026-10-25 12:00'),
    ],
  );
}, 120_000);

afterAll(async () => {
  await db?.close();
});

const byStaff = (
  rows: Awaited<ReturnType<typeof salesBySalesperson>>['rows'],
  currency = 'INR',
) =>
  Object.fromEntries(
    rows
      .filter((r) => r.currency === currency)
      .map((r) => [r.staffId ?? 'none', r]),
  );

describe('RX-33: rollup parity vs orders', () => {
  let live: Awaited<ReturnType<typeof salesBySalesperson>>;
  let liveVariants: Awaited<ReturnType<typeof salesByVariant>>;

  beforeAll(async () => {
    // Nothing rolled up yet: everything is read live from the order lines.
    live = await salesBySalesperson(client, range());
    liveVariants = await salesByVariant(client, range(), { limit: 100 });
    await recompute();
  });

  it('live: seller = soldBy, else the order salesperson; cancelled and unpaid never count', () => {
    expect(live.rolledDays).toBe(0);
    const s = byStaff(live.rows);
    // Asha: o1's two live lines (2,000 + 1,000) and o2's belt (499.99).
    expect(s['u-asha']).toMatchObject({
      quantity: 4,
      grossValue: 3499.99,
      lineDiscounts: 350.83,
      netValue: 3149.16,
      items: 2,
    });
    // Ravi: o2's shirt (his `soldBy`), INR only.
    expect(s['u-ravi']).toMatchObject({
      quantity: 1,
      grossValue: 1000,
      lineDiscounts: 0,
      netValue: 1000,
    });
    expect(s.none).toMatchObject({
      quantity: 3,
      grossValue: 2400,
      netValue: 2400,
    });
  });

  it('every closed day is served from the rollup and equals the live figures to the paisa', async () => {
    const rolled = await salesBySalesperson(client, range());
    expect(rolled.rolledDays).toBe(3);
    expect(rolled.rows).toEqual(live.rows);
    const rolledVariants = await salesByVariant(client, range(), {
      limit: 100,
    });
    expect(rolledVariants.rolledDays).toBe(3);
    expect(rolledVariants.rows).toEqual(liveVariants.rows);
  });

  it('Σ over salespeople = item sales (business currency)', async () => {
    const rolled = await salesBySalesperson(client, range());
    const items = await itemSales(client, {
      businessId: B,
      currency: 'INR',
      window: range().window,
      limit: 100,
    });
    const gross = rolled.rows
      .filter((r) => r.currency === 'INR')
      .reduce((t, r) => t + Math.round(r.grossValue * 100), 0);
    expect(gross).toBe(Math.round(items.totalValue * 100));
  });

  it('variants: label and SKU, a line without a variant, per salesperson and per item', async () => {
    const all = await salesByVariant(client, range(), { limit: 100 });
    const inr = all.rows.filter((r) => r.currency === 'INR');
    expect(inr.find((r) => r.variantId === 'v-M-Navy')).toMatchObject({
      itemKey: 'mi-shirt',
      variantLabel: 'M-Navy',
      sku: 'SH-M-Navy',
      quantity: 3,
      grossValue: 3000,
      lineDiscounts: 200,
      netValue: 2800,
    });
    expect(inr.find((r) => r.itemKey === 'mi-belt')).toMatchObject({
      variantId: null,
      netValue: 499.66,
    });
    const ravi = await salesByVariant(client, range(), {
      staffId: 'u-ravi',
      limit: 100,
    });
    expect(ravi.rows.map((r) => [r.currency, r.variantId, r.quantity])).toEqual(
      [
        ['INR', 'v-M-Navy', 1],
        ['USD', 'v-M-Navy', 1],
      ],
    );
    const nobody = await salesByVariant(client, range(), {
      staffId: '',
      limit: 100,
    });
    expect(nobody.rows.map((r) => r.variantId)).toEqual(['v-S-White']);
    const belts = await salesByVariant(client, range(), {
      itemKey: 'mi-belt',
      limit: 100,
    });
    expect(belts.rows).toHaveLength(1);
  });

  it('currency buckets: the USD sale is its own bucket, never in INR', async () => {
    const rolled = await salesBySalesperson(client, range());
    expect(byStaff(rolled.rows, 'USD')['u-ravi']).toMatchObject({
      grossValue: 40,
      quantity: 1,
    });
    expect(byStaff(rolled.rows)['u-ravi'].grossValue).toBe(1000);
    expect(new Set(rolled.rows.map((r) => r.currency))).toEqual(
      new Set(['INR', 'USD']),
    );
  });

  it('the other business is never in this business’s figures', async () => {
    const rolled = await salesBySalesperson(client, range());
    expect(rolled.rows.some((r) => r.grossValue > 70000)).toBe(false);
    const others = await itemRows(OTHER);
    expect(others).toHaveLength(0);
  });
});

describe('RX-33: the rollup rows', () => {
  it('split each item by variant and salesperson and carry the line discounts', async () => {
    const rows = await itemRows();
    const day20 = rows.filter((r) => r.business_day === '2026-10-20');
    expect(day20).toEqual([
      expect.objectContaining({
        item_key: 'mi-shirt',
        variant_id: 'v-L-Navy',
        sales_staff_id: 'u-asha',
        quantity: '1',
        item_value: '1000',
        line_discount: '150.5',
        variant_label: 'L-Navy',
        sku: 'SH-L-Navy',
      }),
      expect.objectContaining({
        variant_id: 'v-M-Navy',
        sales_staff_id: 'u-asha',
        quantity: '2',
        item_value: '2000',
        line_discount: '200',
      }),
    ]);
    const day22 = rows.filter((r) => r.business_day === '2026-10-22');
    expect(day22).toEqual([
      expect.objectContaining({ sales_staff_id: '', variant_id: 'v-S-White' }),
    ]);
  });

  it('recompute is idempotent: twice gives the same rows', async () => {
    const before = await itemRows();
    await recompute();
    await recompute();
    expect(await itemRows()).toEqual(before);
  });

  it('marks each recomputed day with the dimensions version', async () => {
    const days = (
      await db.query<{ v: number }>(
        `SELECT dimensions_version AS v FROM sales_daily_days WHERE business_id = $1`,
        [B],
      )
    ).rows;
    expect(days).toHaveLength(3);
    expect(days.every((d) => d.v === 1)).toBe(true);
  });
});

describe('RX-33: a day rolled up before the dimensions', () => {
  afterAll(async () => {
    await recompute();
  });

  it('is read live by the dimension readers (same figures), still rolled for items', async () => {
    const expected = await salesBySalesperson(client, range());
    // As the migration leaves a pre-RX-33 day: every line under '' and v0.
    await db.query(
      `UPDATE sales_daily_items SET sales_staff_id = 'x-' || sales_staff_id
       WHERE business_id = $1 AND business_day = '2026-10-21'`,
      [B],
    );
    await db.query(
      `UPDATE sales_daily_days SET dimensions_version = 0
       WHERE business_id = $1 AND business_day = '2026-10-21'`,
      [B],
    );
    const plan = await rollupPlan(client, { ...range(), dimensions: true });
    expect(plan.rolled).toEqual(['2026-10-20', '2026-10-22']);
    expect(plan.live.map((w) => [w.from, w.to])).toEqual([
      ['2026-10-21', '2026-10-21'],
    ]);
    const itemsPlan = await rollupPlan(client, range());
    expect(itemsPlan.rolled).toHaveLength(3);
    const got = await salesBySalesperson(client, range());
    expect(got.rolledDays).toBe(2);
    expect(got.rows).toEqual(expected.rows);
  });
});

describe('RX-33: commission by salesperson', () => {
  it('earned and reversed in the window, per currency, tenant-scoped', async () => {
    const rows = await commissionBySalesperson(client, B, range().window);
    expect(rows).toEqual([
      {
        currency: 'INR',
        userId: 'u-asha',
        earned: 264.95,
        reversed: 18,
        net: 246.95,
        lines: 2,
      },
      {
        currency: 'INR',
        userId: 'u-ravi',
        earned: 100,
        reversed: 0,
        net: 100,
        lines: 1,
      },
      {
        currency: 'USD',
        userId: 'u-ravi',
        earned: 4,
        reversed: 0,
        net: 4,
        lines: 1,
      },
    ]);
  });
});

describe('RX-33: the rebuild (scripts/rebuild-sales-daily.ts)', () => {
  const runTx: RunInTransaction = (fn) =>
    db.transaction((tx) => fn(clientOf(tx)));

  it('dry run: reports a stale day and writes nothing', async () => {
    await db.query(
      `UPDATE sales_daily_days SET dimensions_version = 0
       WHERE business_id = $1 AND business_day = '2026-10-20'`,
      [B],
    );
    await db.query(
      `UPDATE sales_daily_items SET sales_staff_id = ''
       WHERE business_id = $1 AND business_day = '2026-10-20'`,
      [B],
    );
    const before = await itemRows();
    const r = await rebuildSalesDay(runTx, B, '2026-10-20', TZ, {
      apply: false,
    });
    expect(r).toMatchObject({ day: '2026-10-20', changed: true, stale: true });
    expect(await itemRows()).toEqual(before);
    const parity = await rollupParity(client, B, TZ, FROM, TO);
    // 20 Oct is version 0, so not checked; the other two match.
    expect(parity).toEqual({ days: 2, mismatches: [] });
  });

  it('apply: rebuilds, then a second apply changes nothing (idempotent) and parity holds', async () => {
    const first = await rebuildSalesDay(runTx, B, '2026-10-20', TZ, {
      apply: true,
    });
    expect(first).toMatchObject({ changed: true, stale: true });
    const rows = await itemRows();
    for (const day of dayKeys(FROM, TO)) {
      const again = await rebuildSalesDay(runTx, B, day, TZ, { apply: true });
      expect(again).toMatchObject({ changed: false, stale: false });
    }
    expect(await itemRows()).toEqual(rows);
    expect(await rollupParity(client, B, TZ, FROM, TO)).toEqual({
      days: 3,
      mismatches: [],
    });
  });

  it('parity catches a rollup row that drifted from the orders', async () => {
    await db.query(
      `UPDATE sales_daily_items SET item_value = item_value + 1
       WHERE business_id = $1 AND business_day = '2026-10-22'`,
      [B],
    );
    const p = await rollupParity(client, B, TZ, FROM, TO);
    expect(p.mismatches).toEqual([
      {
        day: '2026-10-22',
        currency: 'INR',
        salesStaffId: '',
        variantId: 'v-S-White',
        rollup: { quantity: '3', value: '2401', lineDiscount: '0' },
        live: { quantity: '3', value: '2400', lineDiscount: '0' },
      },
    ]);
    // A pending marker on the day: readers read it live, so parity skips it.
    await db.query(
      `INSERT INTO sales_daily_events (business_id, business_day) VALUES ($1, '2026-10-22')`,
      [B],
    );
    expect(await rollupParity(client, B, TZ, FROM, TO)).toEqual({
      days: 2,
      mismatches: [],
    });
    await db.query(`DELETE FROM sales_daily_events WHERE business_id = $1`, [
      B,
    ]);
    await rebuildSalesDay(runTx, B, '2026-10-22', TZ, { apply: true });
    expect((await rollupParity(client, B, TZ, FROM, TO)).mismatches).toEqual(
      [],
    );
  });
});

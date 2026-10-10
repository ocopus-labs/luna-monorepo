import pg from 'pg';
import { addExpense, approve, seedCategories } from './expense-fixtures';
import { istDay, istInstant, seedTradingDay, type AnalyticsScenario } from './analytics-fixtures';
import type { Owner } from './catalog-fixtures';

/**
 * Analytics phase B setup (analytics-brief §13.2, §13.3): the phase A
 * trading day, light (today in full, a bill an hour on the same weekday last
 * week and one a day before that, a refund, kitchen, drawer, expenses,
 * stock, people) through the real API, which is rate-limited,
 * then **test-only** database writes that give the analytics page several
 * weeks of believable history:
 *
 *  - settled bills cloned from the API-made ones onto the days before, shaped
 *    by weekday (weekends busier) and hour (lunch and dinner), spread across
 *    the POS, QR and online sources and three order takers;
 *  - a few cancelled orders and voided lines;
 *  - costed sale and waste movements on the stock ledger (cost of sales,
 *    food cost, wastage);
 *  - approved expenses through the API across the month.
 *
 * Clones copy the template row (`jsonb_populate_record`) so every column the
 * API wrote stays valid, with fresh ids, numbers and times.
 */

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Bills per weekday (index 0 = Sunday, the JS `getUTCDay` of a date key). */
const PER_WEEKDAY = [26, 13, 14, 15, 17, 24, 30];

/** Hours of a lunch-and-dinner restaurant, weighted (repeats = weight). */
const HOURS = [
  9, 10, 11, 12, 12, 12, 13, 13, 13, 13, 14, 14, 15, 16, 17, 18, 19, 19, 19, 20, 20, 20, 20, 21, 21,
  22,
];
/** Weekend brunch: earlier and fuller mornings. */
const WEEKEND_HOURS = [
  9, 10, 10, 11, 11, 12, 12, 13, 13, 13, 14, 14, 15, 16, 18, 19, 20, 20, 21, 21,
];

/** Deterministic pseudo-random in [0, 1) from integers. */
const rand = (a: number, b: number) => {
  const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

export interface TrendsScenario extends AnalyticsScenario {
  /** Days of history before today (cloned + API). */
  days: number;
}

/**
 * `weeks` of history: the phase A seed covers today and the 13 days before;
 * clones fill days 14 … `weeks × 7 − 1` before today. Days 1–13 also get a
 * weekday-shaped top-up so the heatmap and the trend aren't flat.
 */
export async function seedTrends(host: Owner, weeks = 6): Promise<TrendsScenario> {
  // Light through the API (rate-limited); the history comes from clones.
  const s = await seedTradingDay(host, { light: true });
  const rid = host.business.id;
  const days = weeks * 7;
  const takers = await db(async (c) => {
    const r = await c.query<{ staff_id: string | null }>(
      `select distinct staff_id from orders where restaurant_id = $1 and staff_id is not null`,
      [rid],
    );
    return [...r.rows.map((x) => x.staff_id as string), s.manager.userId, s.staff.userId];
  });

  await db(async (c) => {
    const tpl = await c.query<{ id: string }>(
      `select o.id from orders o
        where o.restaurant_id = $1 and o.deleted_at is null and o.status = 'completed'
          and o.payment_status = 'paid' and o.invoice_number is not null
          and exists (select 1 from payments p where p.order_id = o.id and p.status = 'completed')
        order by o.created_at limit 60`,
      [rid],
    );
    const templates = tpl.rows.map((r) => r.id);
    if (templates.length === 0) return;

    let n = 0;
    for (let d = 1; d < days; d++) {
      const key = istDay(-d);
      const dow = new Date(`${key}T00:00:00Z`).getUTCDay();
      const weekend = dow === 0 || dow === 6;
      // Days 1–13 already have one API bill (two a week ago); top them up
      // to the weekday shape.
      const target = Math.round(PER_WEEKDAY[dow]! * (0.85 + rand(d, 1) * 0.3));
      const count = d < 14 ? Math.max(0, target - (d === 7 ? 15 : 1)) : target;
      const hours = weekend ? WEEKEND_HOURS : HOURS;
      for (let k = 0; k < count; k++) {
        n++;
        const hour = hours[Math.floor(rand(d, k + 7) * hours.length)]!;
        const minute = Math.floor(rand(k, d + 3) * 60);
        const at = istInstant(
          -d,
          `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        ).toISOString();
        const source = k % 9 === 4 ? 'customer_qr' : k % 13 === 6 ? 'online' : 'pos';
        const staff = takers[(d + k) % takers.length] ?? null;
        const cancelled = k % 29 === 17;
        const voided = !cancelled && k % 19 === 11;
        const template = templates[(d * 7 + k) % templates.length]!;
        const id = `ana-${rid.slice(0, 8)}-${d}-${k}`;
        const overrides = {
          id,
          order_number: `ANA-${rid.slice(0, 6)}-${d}-${k}`,
          invoice_number: cancelled ? null : `ANA/${key}/${k}`,
          idempotency_key: null,
          daily_number: null,
          table_id: null,
          table_number: null,
          created_at: at,
          updated_at: at,
          invoiced_at: cancelled ? null : at,
          business_day: key,
          order_source: source,
          staff_id: staff,
          status: cancelled ? 'cancelled' : 'completed',
          payment_status: cancelled ? 'pending' : 'paid',
        };
        await c.query(
          `insert into orders
           select (jsonb_populate_record(null::orders,
             to_jsonb(t) || $2::jsonb
             || case when $3::boolean and jsonb_typeof(t.items) = 'array' and jsonb_array_length(t.items) > 0
                  then jsonb_build_object('items', t.items || jsonb_build_array(
                    (t.items->0) || jsonb_build_object('id', 'void-' || $1::text, 'status', 'cancelled')))
                  else '{}'::jsonb end)).*
           from orders t where t.id = $4`,
          [id, JSON.stringify(overrides), voided, template],
        );
        if (cancelled) continue;
        await c.query(
          `insert into payments
           select (jsonb_populate_record(null::payments, to_jsonb(p) || $2::jsonb)).*
           from payments p where p.order_id = $3 and p.status = 'completed'
           order by p.created_at limit 1`,
          [
            id,
            JSON.stringify({
              id: `${id}-p`,
              order_id: id,
              payment_number: `PAY-${id}`,
              idempotency_key: null,
              created_at: at,
              updated_at: at,
              processed_at: at,
            }),
            template,
          ],
        );
      }
    }
    void n;

    // Stock: costed sales every day and some waste, cloned from an opening row.
    const item = await c.query<{ id: string }>(
      `select id from stock_transactions where restaurant_id = $1 order by performed_at limit 1`,
      [rid],
    );
    const src = item.rows[0]?.id;
    if (src) {
      for (let d = 0; d < days; d++) {
        const at = istInstant(-d, '23:30').toISOString();
        const sold = -(4 + Math.round(rand(d, 99) * 5));
        const cost = 96.5;
        for (const [kind, qty] of [
          ['sale', sold],
          ...(d % 4 === 1 ? [['waste', -0.6] as const] : []),
        ] as const) {
          await c.query(
            `insert into stock_transactions
             select (jsonb_populate_record(null::stock_transactions, to_jsonb(t) || $2::jsonb)).*
             from stock_transactions t where t.id = $3`,
            [
              null,
              JSON.stringify({
                id: `ana-st-${rid.slice(0, 8)}-${d}-${kind}`,
                kind,
                type: kind === 'waste' ? 'waste' : 'remove',
                qty_base: qty,
                quantity: Math.abs(qty),
                unit_cost_base: cost,
                value: Math.round(qty * cost * 100) / 100,
                performed_at: at,
                created_at: at,
                idempotency_key: null,
                source_type: kind === 'sale' ? 'order' : 'manual',
              }),
              src,
            ],
          );
        }
      }
    }
  });

  // Expenses across the month, approved (M21 counts approved + paid).
  // The phase A seed made the categories; find Groceries rather than re-create.
  const listed = await host
    .call<{ categories?: { id: string; name: string }[] } | { id: string; name: string }[]>(
      'GET',
      `/api/v1/business/${rid}/expenses/categories`,
    )
    .catch(() => null);
  const all = Array.isArray(listed) ? listed : (listed?.categories ?? []);
  const groceries =
    all.find((c) => c.name === 'Groceries')?.id ??
    (await seedCategories(host).catch(() => null))?.groceries ??
    null;
  const cat = groceries ? { groceries } : null;
  if (cat) {
    for (const [d, title, amount] of [
      [3, 'Vegetables and dairy', 6420],
      [8, 'Gas cylinders', 3700],
      [12, 'Staff meals', 2150],
      [17, 'Packaging restock', 1840],
      [22, 'Vegetables and dairy', 5980],
      [27, 'Pest control', 1500],
    ] as const) {
      const e = await addExpense(host.call, host, {
        title,
        amount,
        categoryId: cat.groceries,
        expenseDate: istDay(-d),
      });
      await approve(host.call, host, e.id).catch(() => {});
    }
  }
  return { ...s, days };
}

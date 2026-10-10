import pg from 'pg';
import { grantFeatures } from './support';
import { setFeature, type Owner } from './catalog-fixtures';
import { createOrder, orderStatus, upgradeToPro, type SeededOrder } from './orders-fixtures';
import { seedTables } from './pos-fixtures';
import {
  fin,
  openDrawer,
  refundPayment,
  sale,
  seedFinanceMenu,
  type FinanceMenu,
} from './finance-fixtures';
import { addExpense, approve, seedCategories } from './expense-fixtures';
import { seedClockEntry, setUserName, teamMember, type TeamMemberFixture } from './team-fixtures';

/**
 * Analytics phase A setup (analytics-brief §13.2): a restaurant's trading
 * day through the real API (orders, payments, refunds, kitchen, tables,
 * drawer, expenses, stock, a booking, people on duty), then test-only
 * database writes that move orders and payments to the hours of today and
 * of the same weekday last week, so the hour chart and its ghost, the
 * sparkline and the "Now" column all have something true to show.
 */

const IST_MS = 330 * 60_000;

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

/** Today's `YYYY-MM-DD` in Asia/Kolkata, shifted `days`. */
export function istDay(days = 0): string {
  return new Date(Date.now() + IST_MS + days * 86_400_000).toISOString().slice(0, 10);
}

/** The instant of `HH:mm` IST on `istDay(days)`. */
export function istInstant(days: number, hhmm: string): Date {
  return new Date(`${istDay(days)}T${hhmm}:00+05:30`);
}

/** Minutes past midnight IST, now. */
export function istMinutesNow(): number {
  const d = new Date(Date.now() + IST_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/**
 * Test-only: move an order (its creation and invoice) and its payments to
 * `at`. Columns are `timestamp without time zone` holding UTC.
 */
export async function retimeOrder(orderId: string, at: Date): Promise<void> {
  await db(async (c) => {
    await c.query(
      `update orders set created_at = $2::timestamp,
         invoiced_at = case when invoiced_at is null then null else $2::timestamp end,
         updated_at = $2::timestamp where id = $1`,
      [orderId, at.toISOString()],
    );
    await c.query('update payments set created_at = $2, processed_at = $2 where order_id = $1', [
      orderId,
      at.toISOString(),
    ]);
  });
}

export interface AnalyticsScenario {
  host: Owner;
  menu: FinanceMenu;
  manager: TeamMemberFixture;
  staff: TeamMemberFixture;
  accountant: TeamMemberFixture;
  /** Server-agnostic expectations for the e2e: what the seed put in today. */
  today: { refundedFromEarlier: number };
}

/** Orders per hour for a lunch-and-dinner restaurant (index = hour). */
const SHAPE: Record<number, number> = {
  8: 1,
  9: 2,
  10: 3,
  11: 3,
  12: 6,
  13: 7,
  14: 4,
  15: 2,
  16: 2,
  17: 3,
  18: 4,
  19: 7,
  20: 8,
  21: 5,
  22: 2,
};

type Pick = { id: string; name: string; price: number };

function picker(menu: FinanceMenu): (i: number) => { item: Pick; quantity: number } {
  const items: Pick[] = [
    { id: menu.thali, name: 'Veg thali', price: 280 },
    { id: menu.paneer, name: 'Paneer tikka', price: 260 },
    { id: menu.chai, name: 'Masala chai', price: 40 },
    { id: menu.lassi, name: 'Sweet lassi', price: 90 },
  ];
  return (i) => ({ item: items[(i * 7 + 3) % items.length]!, quantity: 1 + (i % 3) });
}

const methods = ['cash', 'upi', 'card', 'upi', 'cash', 'upi'] as const;

/** One paid sale at `at`. */
async function saleAt(host: Owner, pick: { item: Pick; quantity: number }, at: Date, i: number) {
  const s = await sale(
    host,
    pick.item.id,
    pick.item.name,
    pick.item.price,
    methods[i % methods.length]!,
    {
      quantity: pick.quantity,
    },
  );
  // A paid takeaway is handed over: completed, as the counter would.
  await orderStatus(host, s.orderId, 'completed').catch(() => {});
  await retimeOrder(s.orderId, at);
  return s;
}

/**
 * A trading day: today up to now and the same weekday last week in full
 * (the ghost), the last 13 days lightly (the sparkline), a refund made
 * today of a bill from three days ago, kitchen tickets, an open drawer,
 * approvals, low stock, a booking and three people clocked in.
 */
export async function seedTradingDay(
  host: Owner,
  options: { light?: boolean } = {},
): Promise<AnalyticsScenario> {
  await upgradeToPro(host);
  await grantFeatures(host.business.id, [
    'tables',
    'menu',
    'kds',
    'reservations',
    'inventory',
    'expenses',
    'team',
    'qr-ordering',
    'analytics',
  ]);
  await setUserName(host.email, 'Asha Kulkarni');
  const menu = await seedFinanceMenu(host);
  const pick = picker(menu);
  const tag = host.business.slug.slice(0, 12);
  const manager = await teamMember(host, `ana-mgr-${tag}`, 'manager', 'Ravi Menon');
  const staff = await teamMember(host, `ana-stf-${tag}`, 'staff', 'Priya Sharma');
  const accountant = await teamMember(host, `ana-acc-${tag}`, 'accountant', 'Kiran Rao');

  let n = 0;
  const now = istMinutesNow();
  // Today, up to five minutes ago.
  for (const [hourText, count] of Object.entries(SHAPE)) {
    const hour = Number(hourText);
    for (let k = 0; k < count; k++) {
      const minute = Math.floor(((k + 0.5) * 60) / count);
      if (hour * 60 + minute > now - 5) continue;
      await saleAt(
        host,
        pick(n),
        istInstant(0, `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`),
        n++,
      );
    }
  }
  // The same weekday last week, the whole day (the ghost).
  for (const [hourText, count] of Object.entries(SHAPE)) {
    const hour = Number(hourText);
    for (let k = 0; k < (options.light ? 1 : count); k++) {
      const minute = Math.floor(((k + 0.5) * 60) / count);
      await saleAt(
        host,
        pick(n),
        istInstant(-7, `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`),
        n++,
      );
    }
  }
  // The other days of the last two weeks: a few each, for the sparkline.
  let earlier: { paymentId: string; total: number } | null = null;
  for (let d = 1; d <= 13; d++) {
    if (d === 7) continue;
    const count = options.light ? 1 : 9 + ((d * 5) % 6);
    for (let k = 0; k < count; k++) {
      const hh = String(9 + Math.floor((k * 13) / count)).padStart(2, '0');
      const s = await saleAt(
        host,
        pick(n),
        istInstant(-d, `${hh}:${String((k * 17) % 60).padStart(2, '0')}`),
        n++,
      );
      if (d === 3 && k === 0) earlier = s;
    }
  }
  // A refund made today of a bill from three days ago: it lowers today.
  let refundedFromEarlier = 0;
  if (earlier) {
    refundedFromEarlier = Math.round(Math.min(150, earlier.total) * 100) / 100;
    await refundPayment(host, earlier.paymentId, refundedFromEarlier, 'cash', 'Cold food');
  }

  // Tables, and orders still in the kitchen (the oldest past the 20 min SLA),
  // from a category that goes to the kitchen.
  const tables = await seedTables(host);
  const menuBase = `${fin(host)}/menu`;
  const hot = await host.call<{ category?: { id: string }; id?: string }>(
    'POST',
    `${menuBase}/categories`,
    {
      name: 'From the tandoor',
      requiresKitchen: true,
    },
  );
  const hotId = hot.category?.id ?? hot.id ?? '';
  const naan = await host.call<{ item?: { id: string }; id?: string }>(
    'POST',
    `${menuBase}/items`,
    {
      name: 'Butter naan',
      price: 60,
      categoryId: hotId,
      isVegetarian: true,
    },
  );
  const naanId = naan.item?.id ?? naan.id ?? '';
  const tickets: SeededOrder[] = [];
  for (const [i, ago] of [26, 12, 4].entries()) {
    const order = await createOrder(host, {
      orderType: i === 0 ? 'dine_in' : 'takeaway',
      ...(i === 0 ? { tableId: tables[0]!.id } : {}),
      items: [{ menuItemId: naanId, name: 'Butter naan', quantity: 2 + i, basePrice: 60 }],
    });
    tickets.push(order);
    await retimeOrder(order.id, new Date(Date.now() - ago * 60_000));
  }

  // The drawer, opened this morning.
  await openDrawer(host.call, host, 2000);
  await db((c) =>
    c.query(
      `update cash_drawer_sessions set opened_at = $2 where restaurant_id = $1 and status = 'open'`,
      [host.business.id, istInstant(0, '08:55').toISOString()],
    ),
  );

  // Expenses waiting for approval.
  const cat = await seedCategories(host);
  for (const [title, amount] of [
    ['Vegetables from the market', 2340],
    ['Gas cylinder refill', 1850],
    ['Packaging boxes', 640],
  ] as const) {
    await addExpense(staff.call, host, {
      title,
      amount,
      categoryId: cat.groceries,
      expenseDate: istDay(),
    });
  }
  const paid = await addExpense(manager.call, host, {
    title: 'Milk and curd',
    amount: 960,
    categoryId: cat.groceries,
    expenseDate: istDay(),
  });
  await approve(host.call, host, paid.id);

  // Stock below par.
  const inv = `/api/v1/business/${host.business.id}/inventory`;
  for (const body of [
    {
      name: 'Paneer',
      category: 'dairy',
      displayUnit: 'kg',
      unitCost: 380,
      parLevel: 3,
      openingStock: { qty: 0.4, unit: 'kg' },
    },
    {
      name: 'Milk',
      category: 'dairy',
      displayUnit: 'l',
      unitCost: 64,
      parLevel: 10,
      openingStock: { qty: 2, unit: 'l' },
    },
    {
      name: 'Takeaway cups',
      category: 'packaging',
      displayUnit: 'piece',
      unitCost: 3,
      parLevel: 200,
      openingStock: { qty: 40, unit: 'piece' },
    },
    {
      name: 'Basmati rice',
      category: 'raw_materials',
      displayUnit: 'kg',
      unitCost: 110,
      parLevel: 10,
      openingStock: { qty: 25, unit: 'kg' },
    },
  ]) {
    await host.call('POST', inv, body);
  }

  // The next booking, ninety minutes from now (or the first slot tomorrow).
  const at = new Date(Date.now() + IST_MS + 90 * 60_000);
  const sameDay = at.toISOString().slice(0, 10) === istDay();
  if (sameDay) {
    const r = await host.call<{ reservation?: { id: string }; id?: string }>(
      'POST',
      `${fin(host)}/reservations`,
      {
        customerName: 'Neha Gupta',
        partySize: 4,
        reservationDate: istDay(),
        reservationTime: at.toISOString().slice(11, 16),
        tableId: tables[1]!.id,
      },
    );
    const id = r.reservation?.id ?? r.id;
    if (id) await host.call('POST', `${fin(host)}/reservations/${id}/confirm`);
  }

  // People on duty.
  for (const member of [manager, staff]) {
    await seedClockEntry(host, member.userId, { start: istInstant(0, '08:45') });
  }
  void setFeature;
  return { host, menu, manager, staff, accountant, today: { refundedFromEarlier } };
}

/** A small business (pos + orders only, an05): a handful of sales today. */
export async function seedMinimal(host: Owner): Promise<FinanceMenu> {
  await setFeature(host, 'tables', false).catch(() => {});
  await db((c) =>
    c.query(
      `update restaurants set enabled_features = array(select unnest(enabled_features) except select unnest($2::text[])) where id = $1`,
      [
        host.business.id,
        ['tables', 'kds', 'reservations', 'inventory', 'expenses', 'team', 'qr-ordering'],
      ],
    ),
  );
  const menu = await seedFinanceMenu(host);
  const pick = picker(menu);
  const now = istMinutesNow();
  let n = 0;
  for (let hour = 8; hour <= 22; hour++) {
    if (hour * 60 + 10 > now - 5) break;
    for (let k = 0; k < (hour % 3) + 1; k++) {
      await saleAt(
        host,
        pick(n),
        istInstant(0, `${String(hour).padStart(2, '0')}:${String(10 + k * 15).padStart(2, '0')}`),
        n++,
      );
    }
  }
  for (let hour = 9; hour <= 21; hour += 2) {
    await saleAt(host, pick(n), istInstant(-7, `${String(hour).padStart(2, '0')}:20`), n++);
  }
  return menu;
}

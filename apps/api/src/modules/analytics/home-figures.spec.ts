/**
 * Perf PR 2: `homeFigures` folds the home's order figures into one
 * statement. This runs it against Postgres (PGlite) next to the functions
 * it replaces (`orderCounts`, `liveOrders`, `placedOrdersByHour`,
 * `tradingHours`) on the same rows and asserts the same answers, plus the
 * parts that had no raw-SQL twin (recent orders, tables, drawer, bookings,
 * pending), and that another business's rows never count.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import {
  orderCounts,
  placedOrdersByHour,
  type ReportingClient,
} from 'src/lib/reporting';
import { homeFigures, liveOrders, tradingHours } from './home.queries';

const R = 'r-1';
const OTHER = 'r-2';
const TZ = 'Asia/Kolkata';
let db: PGlite;
let client: ReportingClient;

const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);
// timestamp(3) columns hold UTC wall time, as Prisma writes them.
const utc = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '');

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, restaurant_id text NOT NULL, order_number text NOT NULL,
      daily_number int, order_type text NOT NULL DEFAULT 'dine_in',
      order_source text NOT NULL DEFAULT 'pos', status text NOT NULL,
      payment_status text NOT NULL DEFAULT 'pending', table_number text,
      currency text NOT NULL DEFAULT 'INR', created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), pricing jsonb NOT NULL DEFAULT '{}',
      items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE tables (id text PRIMARY KEY, restaurant_id text NOT NULL,
      table_number text NOT NULL, capacity int NOT NULL, status text NOT NULL);
    CREATE TABLE users (id text PRIMARY KEY, name text);
    CREATE TABLE cash_drawer_sessions (id text PRIMARY KEY, restaurant_id text NOT NULL,
      opened_by_id text NOT NULL, status text NOT NULL, opened_at timestamp(3) NOT NULL,
      closed_at timestamp(3));
    CREATE TABLE reservations (id text PRIMARY KEY, restaurant_id text NOT NULL,
      table_id text, party_size int NOT NULL, reservation_date text NOT NULL,
      reservation_time text NOT NULL, status text NOT NULL);
  `);
  const order = (
    id: string,
    at: string,
    status: string,
    extra: {
      rid?: string;
      total?: number;
      items?: unknown[];
      deleted?: boolean;
      currency?: string;
    } = {},
  ) =>
    db.query(
      `INSERT INTO orders (id, restaurant_id, order_number, daily_number, status, table_number,
         currency, created_at, deleted_at, pricing, items)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id,
        extra.rid ?? R,
        `ORD-${id}`,
        Number(id.replace(/\D/g, '')) || null,
        status,
        'T1',
        extra.currency ?? 'INR',
        utc(ist(at)),
        extra.deleted ? utc(ist(at)) : null,
        JSON.stringify({ total: extra.total ?? 100 }),
        JSON.stringify(extra.items ?? [{ status: 'served' }]),
      ],
    );
  // Today is 10 Oct 2026 (IST). Yesterday 9 Oct is the comparison ghost day
  // for a same-weekday compare a week earlier: use 3 Oct for it.
  await order('o1', '2026-10-10 09:15', 'completed', { total: 250 });
  await order('o2', '2026-10-10 13:05', 'active', {
    items: [{ status: 'pending' }],
  });
  await order('o3', '2026-10-10 13:40', 'preparing', {
    items: [{ status: 'preparing' }],
  });
  await order('o4', '2026-10-10 13:55', 'pending_approval');
  await order('o5', '2026-10-10 14:00', 'cancelled');
  await order('o6', '2026-10-10 12:00', 'ready', { currency: 'USD' });
  await order('o7', '2026-10-10 11:00', 'completed', { deleted: true });
  await order('o8', '2026-10-03 13:10', 'completed', { total: 90 });
  await order('o9', '2026-09-20 06:30', 'completed');
  // Another business, same hours: must never count.
  await order('x1', '2026-10-10 13:00', 'active', {
    rid: OTHER,
    items: [{ status: 'pending' }],
  });
  await order('x2', '2026-10-10 05:00', 'pending_approval', { rid: OTHER });

  await db.exec(`
    INSERT INTO tables VALUES
      ('t1','${R}','T1',4,'occupied'), ('t2','${R}','T2',2,'available'),
      ('t3','${R}','T3',6,'occupied'), ('tx','${OTHER}','X1',8,'occupied');
    INSERT INTO users VALUES ('u1','Asha'), ('u2','Ravi');
    INSERT INTO cash_drawer_sessions VALUES
      ('d0','${R}','u2','closed','2026-10-09 03:00:00','2026-10-09 16:00:00'),
      ('d1','${R}','u1','open','2026-10-10 03:30:00',NULL),
      ('dx','${OTHER}','u2','open','2026-10-10 05:00:00',NULL);
    INSERT INTO reservations VALUES
      ('b1','${R}','t2',4,'2026-10-10','19:30','confirmed'),
      ('b2','${R}',NULL,2,'2026-10-10','20:00','pending'),
      ('b3','${R}','t2',3,'2026-10-10','12:00','confirmed'),
      ('b4','${R}','t2',3,'2026-10-10','21:00','cancelled'),
      ('bx','${OTHER}',NULL,9,'2026-10-10','15:00','confirmed');
  `);
  client = {
    $queryRaw: async <T>(s: Prisma.Sql) =>
      (await db.query(s.text, s.values)).rows as T,
  } as unknown as ReportingClient;
});

afterAll(() => db.close());

const day = (d: string) => ({
  start: ist(`${d} 00:00`),
  end: new Date(ist(`${d} 00:00`).getTime() + 86_400_000),
});
const TODAY = day('2026-10-10');
const GHOST = day('2026-10-03');

describe('homeFigures (perf PR 2): one statement, same answers', () => {
  it('matches orderCounts, liveOrders, both hour series and today’s trading hours', async () => {
    const f = await homeFigures(client, {
      restaurantId: R,
      currency: 'INR',
      timeZone: TZ,
      range: TODAY,
      ghost: GHOST,
      today: TODAY,
    });
    const hw = { restaurantId: R, currency: 'INR', timeZone: TZ };
    expect(f.counts).toEqual(await orderCounts(client, R, TODAY));
    // PGlite hands a bare timestamp to JS in the machine's zone, so the old
    // function's Date is skewed here (Prisma reads it as UTC); compare the
    // counts, and the instant below against the known order time.
    const { oldestTicketAt: _skewed, ...legacyLive } = await liveOrders(
      client,
      R,
    );
    expect(f.live).toMatchObject(legacyLive);
    expect(f.hours).toEqual(
      await placedOrdersByHour(client, { ...hw, window: TODAY }),
    );
    expect(f.previousHours).toEqual(
      await placedOrdersByHour(client, { ...hw, window: GHOST }),
    );
    expect(f.todayTrading).toEqual(await tradingHours(client, R, TZ, TODAY));
    // Spot-check the figures themselves (o7 deleted, o5 cancelled, x* other).
    expect(f.counts).toEqual({
      orders: 5,
      open: 4,
      completed: 1,
      cancelled: 1,
    });
    expect(f.live.kitchenTickets).toBe(2);
    expect(f.live.oldestTicketAt).toEqual(ist('2026-10-10 13:05'));
    expect(f.hours[13]).toMatchObject({ orders: 3 });
    expect(f.todayTrading).toEqual({ first: 9, last: 13 });
  });

  it('recent orders, tables, drawer, bookings and pending, tenant-scoped', async () => {
    const f = await homeFigures(client, {
      restaurantId: R,
      currency: 'INR',
      timeZone: TZ,
      range: TODAY,
      ghost: GHOST,
      today: TODAY,
      recent: true,
      tables: true,
      drawer: true,
      reservations: { todayKey: '2026-10-10', nowTime: '14:05' },
      pending: true,
    });
    // Newest first, deleted left out, cancelled kept (as recentOrdersInRange).
    expect(f.recent.map((o) => o.id)).toEqual([
      'o5',
      'o4',
      'o3',
      'o2',
      'o6',
      'o1',
    ]);
    expect(f.recent[0]).toEqual({
      id: 'o5',
      orderNumber: 'ORD-o5',
      dailyNumber: 5,
      orderType: 'dine_in',
      orderSource: 'pos',
      status: 'cancelled',
      paymentStatus: 'pending',
      tableNumber: 'T1',
      createdAt: ist('2026-10-10 14:00'),
    });
    expect(f.tables).toEqual({
      total: 3,
      occupied: 2,
      totalCapacity: 12,
      occupiedCapacity: 10,
    });
    expect(f.drawer).toEqual({
      open: {
        openedAt: new Date('2026-10-10T03:30:00.000Z'),
        openedBy: 'Asha',
      },
      lastClosed: { closedAt: new Date('2026-10-09T16:00:00.000Z') },
    });
    expect(f.reservations).toEqual({
      next: { time: '19:30', partySize: 4, tableNumber: 'T2' },
      remainingToday: 2,
    });
    expect(f.pending).toBe(1);
  });

  it('a business with nothing: zeros and nulls, never another tenant’s rows', async () => {
    const f = await homeFigures(client, {
      restaurantId: 'r-empty',
      currency: 'INR',
      timeZone: TZ,
      range: TODAY,
      ghost: GHOST,
      today: TODAY,
      recent: true,
      tables: true,
      drawer: true,
      reservations: { todayKey: '2026-10-10', nowTime: '00:00' },
      pending: true,
    });
    expect(f.counts).toEqual({
      orders: 0,
      open: 0,
      completed: 0,
      cancelled: 0,
    });
    expect(f.live).toEqual({
      openOrders: 0,
      kitchenTickets: 0,
      oldestTicketAt: null,
    });
    expect(f.hours.every((h) => h.orders === 0)).toBe(true);
    expect(f.todayTrading).toBeNull();
    expect(f.recent).toEqual([]);
    expect(f.tables).toEqual({
      total: 0,
      occupied: 0,
      totalCapacity: 0,
      occupiedCapacity: 0,
    });
    expect(f.drawer).toEqual({ open: null, lastClosed: null });
    expect(f.reservations).toEqual({ next: null, remainingToday: 0 });
    expect(f.pending).toBe(0);
  });
});

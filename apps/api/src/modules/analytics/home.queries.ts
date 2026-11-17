import { Prisma } from '@prisma/client';
import { RESERVATION_STATUSES, TABLE_STATUSES } from '@ocopus/domain';
import {
  OPEN_ORDER_STATUSES,
  ORDER_TOTAL_SQL,
  localHourSql,
  money,
  type HourBucket,
  type InstantWindow,
  type OrderCounts,
  type ReportingClient,
} from 'src/lib/reporting';

/**
 * Small tenant-scoped reads the home composes (M27, M30, recent orders).
 * Every query filters `business_id` and `deleted_at`.
 */

export interface RecentOrderRow {
  id: string;
  orderNumber: string;
  /** The day's call number ("27"), when stamped. */
  dailyNumber: number | null;
  orderType: string;
  orderSource: string;
  status: string;
  paymentStatus: string;
  tableNumber: string | null;
  createdAt: Date;
  total: number;
  currency: string;
}

/** The last 10 orders created in the window, newest first. */
export async function recentOrdersInRange(
  prisma: Pick<Prisma.TransactionClient, 'order'>,
  businessId: string,
  w: InstantWindow,
  take = 10,
): Promise<RecentOrderRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      businessId,
      deletedAt: null,
      createdAt: { gte: w.start, lt: w.end },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: {
      id: true,
      orderNumber: true,
      dailyNumber: true,
      currency: true,
      orderType: true,
      orderSource: true,
      status: true,
      paymentStatus: true,
      tableNumber: true,
      createdAt: true,
      pricing: true,
    },
  });
  return rows.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    dailyNumber: o.dailyNumber ?? null,
    orderType: o.orderType,
    orderSource: o.orderSource,
    status: o.status,
    paymentStatus: o.paymentStatus,
    tableNumber: o.tableNumber,
    createdAt: o.createdAt,
    total: money(
      Number((o.pricing as { total?: unknown } | null)?.total ?? 0) || 0,
    ),
    currency: o.currency,
  }));
}

/** Kitchen statuses: open and accepted (pending approval never reaches the KDS). */
const KITCHEN_ORDER_STATUSES = OPEN_ORDER_STATUSES.filter(
  (s) => s !== 'pending_approval',
);

export interface LiveOrders {
  openOrders: number;
  kitchenTickets: number;
  oldestTicketAt: Date | null;
}

/**
 * M27: open orders now, and kitchen tickets (accepted open orders with a line
 * still pending or preparing, not refunded in full: CQ-23, as the KDS) with
 * the oldest one's time. One statement.
 */
export async function liveOrders(
  prisma: ReportingClient,
  businessId: string,
): Promise<LiveOrders> {
  const rows = await prisma.$queryRaw<
    Array<{ open: number; tickets: number; oldest: Date | null }>
  >(Prisma.sql`
    SELECT COUNT(*)::int AS open,
           COUNT(*) FILTER (WHERE k.cooking)::int AS tickets,
           MIN(o.created_at) FILTER (WHERE k.cooking) AS oldest
    FROM orders o
    CROSS JOIN LATERAL (
      SELECT o.status IN (${Prisma.join([...KITCHEN_ORDER_STATUSES])})
         AND o.payment_status <> 'refunded'
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li
           WHERE li->>'status' IN ('pending', 'preparing')
         ) AS cooking
    ) k
    WHERE o.business_id = ${businessId}
      AND o.deleted_at IS NULL
      AND o.status IN (${Prisma.join([...OPEN_ORDER_STATUSES])})`);
  const r = rows[0];
  return {
    openOrders: Number(r?.open ?? 0),
    kitchenTickets: Number(r?.tickets ?? 0),
    oldestTicketAt: r?.oldest ?? null,
  };
}

/** The business's first order ever (an04: null until there is one). */
export async function firstOrderAt(
  prisma: Pick<Prisma.TransactionClient, 'order'>,
  businessId: string,
): Promise<Date | null> {
  const first = await prisma.order.findFirst({
    where: { businessId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  return first?.createdAt ?? null;
}

/**
 * First and last hour with orders over the 28 days before `before`, on the
 * business clock, for the hour chart's axis (an01); null with no orders.
 */
export async function tradingHours(
  prisma: ReportingClient,
  businessId: string,
  timeZone: string,
  w: InstantWindow,
): Promise<{ first: number; last: number } | null> {
  const rows = await prisma.$queryRaw<
    Array<{ first: number | null; last: number | null }>
  >(Prisma.sql`
    SELECT MIN(${localHourSql(Prisma.sql`o.created_at`, timeZone)}) AS first,
           MAX(${localHourSql(Prisma.sql`o.created_at`, timeZone)}) AS last
    FROM orders o
    WHERE o.business_id = ${businessId}
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.created_at >= ${w.start} AND o.created_at < ${w.end}`);
  const r = rows[0];
  if (r?.first === null || r?.first === undefined || r.last === null) {
    return null;
  }
  return { first: Number(r.first), last: Number(r.last) };
}

/** Bookings still holding a table (not seated, finished or cancelled). */
const HOLDING_RESERVATION = RESERVATION_STATUSES.filter((s) =>
  ['pending', 'confirmed'].includes(s),
);

/**
 * M30: the next holding booking at or after `nowTime` today (business
 * calendar date and wall clock, both strings on the row), and how many are
 * still to come today. No guest names: the home is every member's.
 */
export async function nextBooking(
  prisma: Pick<Prisma.TransactionClient, 'reservation'>,
  businessId: string,
  todayKey: string,
  nowTime: string,
): Promise<{
  next: { time: string; partySize: number; tableNumber: string | null } | null;
  remainingToday: number;
}> {
  const where = {
    businessId,
    reservationDate: todayKey,
    status: { in: [...HOLDING_RESERVATION] },
    reservationTime: { gte: nowTime },
  };
  const [next, remainingToday] = await Promise.all([
    prisma.reservation.findFirst({
      where,
      orderBy: [{ reservationTime: 'asc' }, { id: 'asc' }],
      select: {
        reservationTime: true,
        partySize: true,
        table: { select: { tableNumber: true } },
      },
    }),
    prisma.reservation.count({ where }),
  ]);
  return {
    next: next
      ? {
          time: next.reservationTime,
          partySize: next.partySize,
          tableNumber: next.table?.tableNumber ?? null,
        }
      : null,
    remainingToday,
  };
}

// ── Perf PR 2: the home's order figures in one statement ────────────────

/** What {@link homeFigures} reads, beyond the order figures every caller gets. */
export interface HomeFiguresQuery {
  businessId: string;
  currency: string;
  timeZone: string;
  /** The range the counts, hours and recent orders cover. */
  range: InstantWindow;
  /** The comparison ghost's window for the hour series. */
  ghost: InstantWindow;
  /** Today on the business clock, for today's trading hours. */
  today: InstantWindow;
  /** Recent orders (the home); off for owner-home. */
  recent?: boolean;
  /** Table occupancy (the `tables` feature). */
  tables?: boolean;
  /** Drawer status in words (home). */
  drawer?: boolean;
  /** The next booking: business date and wall-clock time (today only). */
  reservations?: { todayKey: string; nowTime: string } | null;
  /** Orders waiting for acceptance (owner-home). */
  pending?: boolean;
}

export interface HomeFigures {
  counts: OrderCounts;
  live: LiveOrders;
  hours: HourBucket[];
  previousHours: HourBucket[];
  /** First/last hour with orders today (merged with the cached 28 days). */
  todayTrading: { first: number; last: number } | null;
  recent: Omit<RecentOrderRow, 'total' | 'currency'>[];
  tables: {
    total: number;
    occupied: number;
    totalCapacity: number;
    occupiedCapacity: number;
  } | null;
  drawer: {
    open: { openedAt: Date; openedBy: string | null } | null;
    lastClosed: { closedAt: Date | null } | null;
  } | null;
  reservations: {
    next: {
      time: string;
      partySize: number;
      tableNumber: string | null;
    } | null;
    remainingToday: number;
  } | null;
  pending: number | null;
}

const fromMs = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(Number(v));
const int = (v: unknown): number => Number(v ?? 0) || 0;

/** `[0..23]` buckets from grouped `{hour, orders, value}` rows. */
function hourBuckets(rows: unknown): HourBucket[] {
  const list = Array.isArray(rows)
    ? (rows as Array<{ hour: unknown; orders: unknown; value: unknown }>)
    : [];
  const byHour = new Map(list.map((r) => [Number(r.hour), r]));
  return Array.from({ length: 24 }, (_, hour) => {
    const r = byHour.get(hour);
    return {
      hour,
      orders: int(r?.orders),
      value: money(r?.value as string | null | undefined),
    };
  });
}

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- JSON built by the statement below, shape fixed there */
/**
 * The home's (and owner-home's) order figures in ONE statement, where they
 * used to be 5–9 round-trips: `orderCounts`, `liveOrders`, both
 * `placedOrdersByHour` series, `recentOrdersInRange`, today's trading hours,
 * and (when asked) table occupancy, the drawer line, the next booking and
 * the pending-approval count. Each part is a scalar subquery with the SAME
 * predicates as the function it replaces (the spec runs both on one
 * database and compares). Every subquery filters this `business_id`.
 * Instants come back as epoch milliseconds (the columns are UTC
 * `timestamp(3)`), so JSON never re-interprets a zone.
 */
export async function homeFigures(
  prisma: ReportingClient,
  q: HomeFiguresQuery,
): Promise<HomeFigures> {
  const rid = q.businessId;
  const open = Prisma.join([...OPEN_ORDER_STATUSES]);
  const kitchen = Prisma.join([...KITCHEN_ORDER_STATUSES]);
  const hour = localHourSql(Prisma.sql`o.created_at`, q.timeZone);
  const hoursOf = (w: InstantWindow) => Prisma.sql`(
    SELECT COALESCE(json_agg(json_build_object('hour', h.hour, 'orders', h.orders, 'value', h.value)), '[]'::json)
    FROM (
      SELECT ${hour} AS hour,
             COUNT(*)::int AS orders,
             COALESCE(SUM(${ORDER_TOTAL_SQL}) FILTER (WHERE o.currency = ${q.currency}), 0)::text AS value
      FROM orders o
      WHERE o.business_id = ${rid}
        AND o.deleted_at IS NULL
        AND o.status <> 'cancelled'
        AND o.created_at >= ${w.start} AND o.created_at < ${w.end}
      GROUP BY 1
    ) h)`;
  const parts: Prisma.Sql[] = [
    Prisma.sql`(
      SELECT json_build_object(
        'orders', COUNT(*) FILTER (WHERE o.status <> 'cancelled'),
        'open', COUNT(*) FILTER (WHERE o.status IN (${open})),
        'completed', COUNT(*) FILTER (WHERE o.status IN ('completed', 'refunded')),
        'cancelled', COUNT(*) FILTER (WHERE o.status = 'cancelled'))
      FROM orders o
      WHERE o.business_id = ${rid}
        AND o.deleted_at IS NULL
        AND o.created_at >= ${q.range.start} AND o.created_at < ${q.range.end}
    ) AS counts`,
    Prisma.sql`(
      SELECT json_build_object(
        'open', COUNT(*),
        'tickets', COUNT(*) FILTER (WHERE k.cooking),
        'oldest', (EXTRACT(EPOCH FROM MIN(o.created_at) FILTER (WHERE k.cooking)) * 1000)::bigint)
      FROM orders o
      CROSS JOIN LATERAL (
        SELECT o.status IN (${kitchen})
           AND o.payment_status <> 'refunded'
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li
             WHERE li->>'status' IN ('pending', 'preparing')
           ) AS cooking
      ) k
      WHERE o.business_id = ${rid}
        AND o.deleted_at IS NULL
        AND o.status IN (${open})
    ) AS live`,
    Prisma.sql`${hoursOf(q.range)} AS hours`,
    Prisma.sql`${hoursOf(q.ghost)} AS previous_hours`,
    Prisma.sql`(
      SELECT json_build_object('first', MIN(${hour}), 'last', MAX(${hour}))
      FROM orders o
      WHERE o.business_id = ${rid}
        AND o.deleted_at IS NULL
        AND o.status <> 'cancelled'
        AND o.created_at >= ${q.today.start} AND o.created_at < ${q.today.end}
    ) AS today_trading`,
  ];
  if (q.recent) {
    parts.push(Prisma.sql`(
      SELECT COALESCE(json_agg(r ORDER BY r.created DESC, r.id DESC), '[]'::json)
      FROM (
        SELECT o.id, o.order_number, o.daily_number, o.order_type, o.order_source,
               o.status, o.payment_status, o.table_number,
               (EXTRACT(EPOCH FROM o.created_at) * 1000)::bigint AS created
        FROM orders o
        WHERE o.business_id = ${rid}
          AND o.deleted_at IS NULL
          AND o.created_at >= ${q.range.start} AND o.created_at < ${q.range.end}
        ORDER BY o.created_at DESC, o.id DESC
        LIMIT 10
      ) r
    ) AS recent`);
  }
  if (q.tables) {
    parts.push(Prisma.sql`(
      SELECT json_build_object(
        'total', COUNT(*),
        'occupied', COUNT(*) FILTER (WHERE t.status = ${TABLE_STATUSES.OCCUPIED}),
        'total_capacity', COALESCE(SUM(t.capacity), 0),
        'occupied_capacity', COALESCE(SUM(t.capacity) FILTER (WHERE t.status = ${TABLE_STATUSES.OCCUPIED}), 0))
      FROM tables t
      WHERE t.business_id = ${rid}
    ) AS tables`);
  }
  if (q.drawer) {
    parts.push(Prisma.sql`(
      SELECT json_build_object(
        'open', (
          SELECT json_build_object(
            'opened_at', (EXTRACT(EPOCH FROM s.opened_at) * 1000)::bigint,
            'opened_by', u.name)
          FROM cash_drawer_sessions s
          LEFT JOIN users u ON u.id = s.opened_by_id
          WHERE s.business_id = ${rid} AND s.status = 'open'
          ORDER BY s.opened_at DESC
          LIMIT 1),
        'last_closed', (
          SELECT json_build_object(
            'closed_at', (EXTRACT(EPOCH FROM s.closed_at) * 1000)::bigint)
          FROM cash_drawer_sessions s
          WHERE s.business_id = ${rid} AND s.status = 'closed'
          ORDER BY s.closed_at DESC
          LIMIT 1))
    ) AS drawer`);
  }
  if (q.reservations) {
    const { todayKey, nowTime } = q.reservations;
    const where = Prisma.sql`r.business_id = ${rid}
      AND r.reservation_date = ${todayKey}
      AND r.status IN (${Prisma.join([...HOLDING_RESERVATION])})
      AND r.reservation_time >= ${nowTime}`;
    parts.push(Prisma.sql`(
      SELECT json_build_object(
        'next', (
          SELECT json_build_object('time', r.reservation_time, 'party_size', r.party_size, 'table_number', t.table_number)
          FROM reservations r
          LEFT JOIN tables t ON t.id = r.table_id AND t.business_id = r.business_id
          WHERE ${where}
          ORDER BY r.reservation_time ASC, r.id ASC
          LIMIT 1),
        'remaining', (SELECT COUNT(*) FROM reservations r WHERE ${where}))
    ) AS reservations`);
  }
  if (q.pending) {
    parts.push(Prisma.sql`(
      SELECT COUNT(*)::int FROM orders o
      WHERE o.business_id = ${rid}
        AND o.status = 'pending_approval'
        AND o.deleted_at IS NULL
    ) AS pending`);
  }

  const rows = await prisma.$queryRaw<Array<Record<string, any>>>(
    Prisma.sql`SELECT ${Prisma.join(parts, ', ')}`,
  );
  const row = rows[0] ?? {};
  const counts = row.counts ?? {};
  const live = row.live ?? {};
  const trading = row.today_trading ?? {};
  const tables = row.tables;
  const drawer = row.drawer;
  const reservations = row.reservations;
  return {
    counts: {
      orders: int(counts.orders),
      open: int(counts.open),
      completed: int(counts.completed),
      cancelled: int(counts.cancelled),
    },
    live: {
      openOrders: int(live.open),
      kitchenTickets: int(live.tickets),
      oldestTicketAt: fromMs(live.oldest),
    },
    hours: hourBuckets(row.hours),
    previousHours: hourBuckets(row.previous_hours),
    todayTrading:
      trading.first === null || trading.first === undefined
        ? null
        : { first: Number(trading.first), last: Number(trading.last) },
    recent: Array.isArray(row.recent)
      ? (row.recent as Array<Record<string, any>>).map((o) => ({
          id: o.id,
          orderNumber: o.order_number,
          dailyNumber: o.daily_number ?? null,
          orderType: o.order_type,
          orderSource: o.order_source,
          status: o.status,
          paymentStatus: o.payment_status,
          tableNumber: o.table_number ?? null,
          createdAt: fromMs(o.created) ?? new Date(0),
        }))
      : [],
    tables: tables
      ? {
          total: int(tables.total),
          occupied: int(tables.occupied),
          totalCapacity: int(tables.total_capacity),
          occupiedCapacity: int(tables.occupied_capacity),
        }
      : null,
    drawer: drawer
      ? {
          open: drawer.open
            ? {
                openedAt: fromMs(drawer.open.opened_at) ?? new Date(0),
                openedBy: drawer.open.opened_by ?? null,
              }
            : null,
          lastClosed: drawer.last_closed
            ? { closedAt: fromMs(drawer.last_closed.closed_at) }
            : null,
        }
      : null,
    reservations: reservations
      ? {
          next: reservations.next
            ? {
                time: reservations.next.time,
                partySize: int(reservations.next.party_size),
                tableNumber: reservations.next.table_number ?? null,
              }
            : null,
          remainingToday: int(reservations.remaining),
        }
      : null,
    pending: q.pending ? int(row.pending) : null,
  };
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

/** Two trading-hour spans as one (null when both are). */
export function mergeTradingHours(
  a: { first: number; last: number } | null,
  b: { first: number; last: number } | null,
): { first: number; last: number } | null {
  if (!a) return b;
  if (!b) return a;
  return { first: Math.min(a.first, b.first), last: Math.max(a.last, b.last) };
}

import { Prisma } from '@prisma/client';
import { RESERVATION_STATUSES } from '@ocopus/domain';
import {
  OPEN_ORDER_STATUSES,
  localHourSql,
  money,
  type InstantWindow,
  type ReportingClient,
} from 'src/lib/reporting';

/**
 * Small tenant-scoped reads the home composes (M27, M30, recent orders).
 * Every query filters `restaurant_id` and `deleted_at`.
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
  restaurantId: string,
  w: InstantWindow,
  take = 10,
): Promise<RecentOrderRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      restaurantId,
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
 * still pending or preparing) with the oldest one's time. One statement.
 */
export async function liveOrders(
  prisma: ReportingClient,
  restaurantId: string,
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
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li
           WHERE li->>'status' IN ('pending', 'preparing')
         ) AS cooking
    ) k
    WHERE o.restaurant_id = ${restaurantId}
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
  restaurantId: string,
): Promise<Date | null> {
  const first = await prisma.order.findFirst({
    where: { restaurantId, deletedAt: null },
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
  restaurantId: string,
  timeZone: string,
  w: InstantWindow,
): Promise<{ first: number; last: number } | null> {
  const rows = await prisma.$queryRaw<
    Array<{ first: number | null; last: number | null }>
  >(Prisma.sql`
    SELECT MIN(${localHourSql(Prisma.sql`o.created_at`, timeZone)}) AS first,
           MAX(${localHourSql(Prisma.sql`o.created_at`, timeZone)}) AS last
    FROM orders o
    WHERE o.restaurant_id = ${restaurantId}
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
  restaurantId: string,
  todayKey: string,
  nowTime: string,
): Promise<{
  next: { time: string; partySize: number; tableNumber: string | null } | null;
  remainingToday: number;
}> {
  const where = {
    restaurantId,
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

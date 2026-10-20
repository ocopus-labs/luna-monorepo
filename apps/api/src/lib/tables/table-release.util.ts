import { Prisma } from '@prisma/client';
import {
  ACCEPTED_OPEN_ORDER_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  TABLE_HOLDING_ORDER_STATUSES,
  TABLE_STATUSES,
  type TableStatus,
} from '@ocopus/domain';
import { businessToday } from 'src/lib/common/utils/business-today.util';

/**
 * The one table-release rule (QA P1-1, P1-2): every path that ends a party's
 * time at a table (an order closing or cancelling, a move, a merge, staff
 * ending the session) goes through here, so they all agree on:
 *
 *  - a table another open order still holds is not freed (a second round,
 *    the order a move left behind); its session moves to that order when it
 *    named the one leaving;
 *  - a freed table goes back to `reserved` when a booking still holds it
 *    today, else `available` (never `available` under tonight's booking);
 *  - a table under maintenance or out of service is left alone.
 *
 * Tenant-scoped on every query. Call inside the writer's transaction.
 */
type ReleaseTx = Pick<
  Prisma.TransactionClient,
  'order' | 'table' | 'reservation' | 'restaurant'
>;

/** `reserved` when a pending/confirmed booking holds the table today, else `available`. */
export async function tableReleaseStatus(
  tx: Pick<Prisma.TransactionClient, 'reservation' | 'restaurant'>,
  restaurantId: string,
  tableId: string,
  now: Date = new Date(),
): Promise<TableStatus> {
  // "Today" is the business's calendar day (BE-DR-08).
  const today = await businessToday(tx, restaurantId, now);
  const holding = await tx.reservation.count({
    where: {
      restaurantId,
      tableId,
      reservationDate: today,
      status: { in: [...HOLDING_RESERVATION_STATUSES] },
    },
  });
  return holding > 0 ? TABLE_STATUSES.RESERVED : TABLE_STATUSES.AVAILABLE;
}

/**
 * The orders that belong to the party seated now: the order the session
 * names, and anything placed since the session started (rounds, a second
 * bill, a QR order). A bill a manager left open when ending an earlier
 * session (QA P1-4 `confirmUnpaid`) stays on the till but is not this
 * party's: it never holds the table, joins its running bill or shows on a
 * guest's table bill. A table with no session start is not scoped.
 */
export function currentSessionScope(
  session: unknown,
): Prisma.OrderWhereInput | null {
  const s = (session ?? null) as {
    startedAt?: unknown;
    orderId?: unknown;
  } | null;
  const started =
    typeof s?.startedAt === 'string' ? new Date(s.startedAt) : null;
  if (!started || !Number.isFinite(started.getTime())) return null;
  return {
    OR: [
      { createdAt: { gte: started } },
      ...(typeof s?.orderId === 'string' ? [{ id: s.orderId }] : []),
    ],
  };
}

/** The first other order still holding the table (not closed), or null. */
export async function orderHoldingTable(
  tx: Pick<Prisma.TransactionClient, 'order'>,
  restaurantId: string,
  tableId: string,
  exceptOrderIds: readonly string[],
  session?: unknown,
): Promise<{ id: string; orderNumber: string } | null> {
  const scope = session === undefined ? null : currentSessionScope(session);
  return tx.order.findFirst({
    where: {
      restaurantId,
      tableId,
      deletedAt: null,
      ...(exceptOrderIds.length > 0 && { id: { notIn: [...exceptOrderIds] } }),
      status: { in: [...TABLE_HOLDING_ORDER_STATUSES] },
      ...(scope && { AND: [scope] }),
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, orderNumber: true },
  });
}

export type TableReleaseResult =
  | { released: true; status: TableStatus }
  | {
      released: false;
      /** Another open order holds it (its id), or the table was left alone. */
      heldBy: string | null;
    };

/**
 * Free the table unless another open order holds it. `exceptOrderIds` are
 * the orders leaving (closing, cancelled, moved away, merged out).
 */
export async function releaseTableIfIdle(
  tx: ReleaseTx,
  p: {
    restaurantId: string;
    tableId: string;
    exceptOrderIds: readonly string[];
    now?: Date;
  },
): Promise<TableReleaseResult> {
  const table = await tx.table.findFirst({
    where: { id: p.tableId, restaurantId: p.restaurantId },
    select: { id: true, status: true, currentSession: true },
  });
  if (!table) return { released: false, heldBy: null };

  // A bill left open from an earlier party (a manager ended that session
  // with it unpaid, QA P1-4) closing now is not this party's leaving: the
  // table and whoever sits there now are left alone.
  const scope = currentSessionScope(table.currentSession);
  if (scope && p.exceptOrderIds.length > 0) {
    const ours = await tx.order.count({
      where: {
        restaurantId: p.restaurantId,
        id: { in: [...p.exceptOrderIds] },
        AND: [scope],
      },
    });
    if (ours === 0) return { released: false, heldBy: null };
  }

  const holder = await orderHoldingTable(
    tx,
    p.restaurantId,
    p.tableId,
    p.exceptOrderIds,
    table.currentSession,
  );
  if (holder) {
    // The session named an order that is leaving: it is the holder's now,
    // so the floor tile and "open order" link follow the bill that stays.
    const session = table.currentSession as Record<string, unknown> | null;
    if (
      session &&
      typeof session.orderId === 'string' &&
      p.exceptOrderIds.includes(session.orderId)
    ) {
      await tx.table.updateMany({
        where: {
          id: table.id,
          restaurantId: p.restaurantId,
          status: table.status,
        },
        data: {
          currentSession: {
            ...session,
            orderId: holder.id,
            orderNumber: holder.orderNumber,
          },
        },
      });
    }
    return { released: false, heldBy: holder.id };
  }

  if (
    table.status === TABLE_STATUSES.MAINTENANCE ||
    table.status === TABLE_STATUSES.OUT_OF_SERVICE
  ) {
    return { released: false, heldBy: null };
  }
  if (table.status === TABLE_STATUSES.AVAILABLE && !table.currentSession) {
    return { released: false, heldBy: null };
  }

  const status = await tableReleaseStatus(tx, p.restaurantId, p.tableId, p.now);
  // Conditional on the status read: a host seating it at this moment wins.
  const written = await tx.table.updateMany({
    where: { id: table.id, restaurantId: p.restaurantId, status: table.status },
    data: { status, currentSession: Prisma.DbNull },
  });
  if (written.count !== 1) return { released: false, heldBy: null };
  return { released: true, status };
}

/**
 * QA P2-10: staff already accepted this table's party: a table-QR order of
 * the party seated now is open (accepted, not closed). Scoped to the
 * current table session (`currentSessionScope`), so a bill left open from
 * an earlier party doesn't wave a new party's first order through. A table
 * with no session start never counts (its orders all wait for staff).
 */
export async function tableHasAcceptedParty(
  db: Pick<Prisma.TransactionClient, 'order'>,
  restaurantId: string,
  table: { id: string; currentSession: unknown },
): Promise<boolean> {
  const scope = currentSessionScope(table.currentSession);
  // No session start: we can't tell this party from an earlier one, so
  // every order waits for staff.
  if (!scope) return false;
  const accepted = await db.order.findFirst({
    where: {
      restaurantId,
      tableId: table.id,
      orderSource: 'customer_qr',
      status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
      deletedAt: null,
      ...scope,
    },
    select: { id: true },
  });
  return accepted !== null;
}

/**
 * The same check for an auto-accept, inside the accepting transaction (QA-3
 * follow-up): the table row is locked first (`SELECT … FOR UPDATE`, as the
 * writers that end a session update it), then its session and the party's
 * orders are read fresh. A session ending concurrently is serialised on the
 * table row. A bill closing writes its order before the table, so this can
 * still read it open and accept: the same outcome as the order arriving a
 * moment before the close, which is fine. What it rules out is accepting a
 * new party's first order after the old party's session has ended.
 */
export async function tableHasAcceptedPartyLocked(
  tx: Pick<Prisma.TransactionClient, 'order' | 'table' | '$queryRawUnsafe'>,
  restaurantId: string,
  tableId: string,
): Promise<boolean> {
  await tx.$queryRawUnsafe(
    'SELECT "id" FROM "tables" WHERE "id" = $1 AND "restaurant_id" = $2 FOR UPDATE',
    tableId,
    restaurantId,
  );
  const table = await tx.table.findFirst({
    where: { id: tableId, restaurantId },
    select: { id: true, currentSession: true },
  });
  if (!table) return false;
  return tableHasAcceptedParty(tx, restaurantId, table);
}

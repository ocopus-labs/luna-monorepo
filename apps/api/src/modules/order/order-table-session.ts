import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TABLE_STATUSES } from '@ocopus/domain';
import { generateTablePin } from 'src/lib/qr-abuse/qr-abuse';

/**
 * Seat a dine-in order at its table inside the order-creation transaction
 * (BE-POS-02), so an order and its table session commit or roll back
 * together: no "order #12 created but T4 isn't occupied" half-state.
 *
 *  - `available` / `reserved`: the table becomes `occupied` with a session
 *    naming this order. The write is conditional on the status just read, so
 *    two tills seating the same free table can't both start a session; the
 *    loser keeps its order and the table keeps the winner's session.
 *  - `occupied` with a session that has no order yet (seated from the waitlist
 *    or by hand): this order is attached to that session.
 *  - `occupied` by another order: left as it is. A table can carry several
 *    open orders (a second round); the session stays with the first.
 *  - `out_of_service` / `maintenance`: refused, and the order with it.
 *
 * Returns what happened, so the caller can auto-seat a reservation after
 * commit when the table was `reserved`.
 */
export type TableSeatOutcome =
  'started' | 'started_from_reservation' | 'attached' | 'already_occupied';

export async function seatOrderAtTable(
  tx: Prisma.TransactionClient,
  p: {
    restaurantId: string;
    tableId: string;
    orderId: string;
    orderNumber: string;
    staffId: string | null;
    staffName: string | null;
    /**
     * The seat comes from accepting a QR order (BE-OO-25): a session it
     * starts is marked `qrSeated`, so cancelling that order frees the table.
     */
    seatedByQrAccept?: boolean;
    /** Guests on the session it starts (a move keeps the party's count). */
    customerCount?: number | null;
  },
): Promise<TableSeatOutcome> {
  const table = await tx.table.findFirst({
    where: { id: p.tableId, restaurantId: p.restaurantId },
    select: { id: true, status: true, currentSession: true },
  });
  // The caller has already checked the id belongs to this business.
  if (!table) throw new BadRequestException('Table not found');

  if (
    table.status === TABLE_STATUSES.OUT_OF_SERVICE ||
    table.status === TABLE_STATUSES.MAINTENANCE
  ) {
    throw new BadRequestException(
      table.status === TABLE_STATUSES.MAINTENANCE
        ? 'Table is under maintenance'
        : 'Table is out of service',
    );
  }

  const now = new Date().toISOString();
  if (table.status === TABLE_STATUSES.OCCUPIED) {
    const session = (table.currentSession ?? null) as Record<
      string,
      unknown
    > | null;
    if (session && !session.orderId) {
      await tx.table.updateMany({
        where: {
          id: table.id,
          restaurantId: p.restaurantId,
          status: TABLE_STATUSES.OCCUPIED,
        },
        data: {
          currentSession: {
            ...session,
            orderId: p.orderId,
            orderNumber: p.orderNumber,
          },
        },
      });
      return 'attached';
    }
    return 'already_occupied';
  }

  const previous = table.status;
  const seated = await tx.table.updateMany({
    where: { id: table.id, restaurantId: p.restaurantId, status: previous },
    data: {
      status: TABLE_STATUSES.OCCUPIED,
      currentSession: {
        orderId: p.orderId,
        orderNumber: p.orderNumber,
        startedAt: now,
        staffId: p.staffId,
        staffName: p.staffName,
        // BE-OO-26: the session's QR PIN (staff reads only).
        qrPin: generateTablePin(),
        ...(p.customerCount != null && { customerCount: p.customerCount }),
        ...(p.seatedByQrAccept && { source: 'order', qrSeated: true }),
      },
    },
  });
  if (seated.count !== 1) return 'already_occupied';
  return previous === TABLE_STATUSES.RESERVED
    ? 'started_from_reservation'
    : 'started';
}

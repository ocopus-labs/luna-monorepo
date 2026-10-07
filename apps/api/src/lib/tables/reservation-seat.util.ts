import type { Prisma } from '@prisma/client';
import { HOLDING_RESERVATION_STATUSES } from '@ocopus/domain';

type ReservationTx = Pick<Prisma.TransactionClient, 'reservation'>;

/**
 * Mark today's earliest pending/confirmed booking for a table `seated`, when a
 * reserved table is seated some other way than `POST …/reservations/:id/seat`
 * (a POS dine-in order, a manual session start). Conditional on the status
 * just read, so it can't overwrite a concurrent cancel. Returns the booking's
 * id, or null when there was none (or another device moved it first).
 */
export async function seatTodaysReservation(
  tx: ReservationTx,
  p: { restaurantId: string; tableId: string; today: string },
): Promise<string | null> {
  const reservation = await tx.reservation.findFirst({
    where: {
      restaurantId: p.restaurantId,
      tableId: p.tableId,
      reservationDate: p.today,
      status: { in: [...HOLDING_RESERVATION_STATUSES] },
    },
    orderBy: { reservationTime: 'asc' },
    select: { id: true, status: true },
  });
  if (!reservation) return null;

  const seated = await tx.reservation.updateMany({
    where: {
      id: reservation.id,
      restaurantId: p.restaurantId,
      status: reservation.status,
    },
    data: { status: 'seated', seatedAt: new Date() },
  });
  return seated.count === 1 ? reservation.id : null;
}

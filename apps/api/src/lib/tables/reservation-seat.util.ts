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

/** How close to its time a booking counts as "for now" (QA P1-6). */
export const BOOKING_DUE_WINDOW_MINUTES = 60;

export interface DueBooking {
  id: string;
  customerName: string;
  /** `HH:mm`, the business's wall clock. */
  time: string;
  partySize: number;
}

const minutesOf = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * Today's earliest pending/confirmed booking for this table when it is due
 * (QA P1-6): its time is at most {@link BOOKING_DUE_WINDOW_MINUTES} from
 * now, or already past (a guest running late is still holding it). Seating
 * a walk-in then needs staff to choose between the booking and the walk-in;
 * a booking later today is left alone (the table goes back to `reserved`
 * when the walk-in leaves). `nowHHmm` is the business's wall clock.
 */
export async function bookingDueForTable(
  tx: ReservationTx,
  p: {
    restaurantId: string;
    tableId: string;
    today: string;
    nowHHmm: string;
    windowMinutes?: number;
  },
): Promise<DueBooking | null> {
  const booking = await tx.reservation.findFirst({
    where: {
      restaurantId: p.restaurantId,
      tableId: p.tableId,
      reservationDate: p.today,
      status: { in: [...HOLDING_RESERVATION_STATUSES] },
    },
    orderBy: { reservationTime: 'asc' },
    select: {
      id: true,
      customerName: true,
      reservationTime: true,
      partySize: true,
    },
  });
  if (!booking) return null;
  const at = minutesOf(booking.reservationTime);
  const now = minutesOf(p.nowHHmm);
  if (at === null || now === null) return null;
  if (at - now > (p.windowMinutes ?? BOOKING_DUE_WINDOW_MINUTES)) return null;
  return {
    id: booking.id,
    customerName: booking.customerName,
    time: booking.reservationTime,
    partySize: booking.partySize,
  };
}

/**
 * Mark one booking `seated` (the staff chose "seat the booking"),
 * conditional on it still holding the table. Returns whether it moved.
 */
export async function seatBooking(
  tx: ReservationTx,
  p: { restaurantId: string; reservationId: string },
): Promise<boolean> {
  const seated = await tx.reservation.updateMany({
    where: {
      id: p.reservationId,
      restaurantId: p.restaurantId,
      status: { in: [...HOLDING_RESERVATION_STATUSES] },
    },
    data: { status: 'seated', seatedAt: new Date() },
  });
  return seated.count === 1;
}

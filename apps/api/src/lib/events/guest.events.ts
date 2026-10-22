/**
 * Guest notification events (CX10, consumer-pages-plan v2 §10). Emitted
 * after the write commits; `GuestNotifyListener` queues the guest's email
 * and push from them. Ids only, never a name, phone, email or address.
 */

/** Anything with `emit` (EventEmitter2); keeps the helpers free of Nest DI. */
interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

function emitSafely(
  emitter: Emitter | undefined,
  name: string,
  payload: unknown,
): void {
  try {
    emitter?.emit(name, payload);
  } catch {
    // Listeners are fire-and-forget: the write has already committed.
  }
}

/** An online order was placed (its confirmation email with the receipt link). */
export const GUEST_ORDER_PLACED_EVENT = 'guest.order_placed';

export class GuestOrderPlacedEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string,
  ) {}
}

export function emitGuestOrderPlaced(
  emitter: Emitter | undefined,
  businessId: string,
  orderId: string,
): void {
  emitSafely(
    emitter,
    GUEST_ORDER_PLACED_EVENT,
    new GuestOrderPlacedEvent(businessId, orderId),
  );
}

/** Staff replied to a guest's visit review (CX8 reply → the author hears it). */
export const GUEST_REVIEW_REPLIED_EVENT = 'guest.review_replied';

export class GuestReviewRepliedEvent {
  constructor(
    public readonly businessId: string,
    public readonly reviewId: string,
  ) {}
}

export function emitGuestReviewReplied(
  emitter: Emitter | undefined,
  businessId: string,
  reviewId: string,
): void {
  emitSafely(
    emitter,
    GUEST_REVIEW_REPLIED_EVENT,
    new GuestReviewRepliedEvent(businessId, reviewId),
  );
}

/**
 * An online booking moment (CX11): requested (a guest sent it), confirmed
 * (instant mode or staff), cancelled (staff, a reject). The same moment is
 * also written to `outbox_events` (`booking.<moment>`) inside the write's
 * transaction, so the guest's message survives a crash between the commit
 * and this emit; both paths build the same job id, so it is sent once.
 */
export const GUEST_BOOKING_EVENT = 'guest.booking';

export type GuestBookingMoment = 'requested' | 'confirmed' | 'cancelled';

export class GuestBookingEvent {
  constructor(
    public readonly businessId: string,
    public readonly reservationId: string,
    public readonly moment: GuestBookingMoment,
  ) {}
}

export function emitGuestBooking(
  emitter: Emitter | undefined,
  businessId: string,
  reservationId: string,
  moment: GuestBookingMoment,
): void {
  emitSafely(
    emitter,
    GUEST_BOOKING_EVENT,
    new GuestBookingEvent(businessId, reservationId, moment),
  );
}

/** The `outbox_events` row for a booking moment (ids only). */
export function bookingOutboxRow(
  businessId: string,
  reservationId: string,
  moment: GuestBookingMoment,
): {
  type: `booking.${GuestBookingMoment}`;
  payload: { businessId: string; reservationId: string };
} {
  return { type: `booking.${moment}`, payload: { businessId, reservationId } };
}

/** Write the booking moment's outbox row inside the caller's transaction. */
export async function recordBookingOutbox(
  tx: { outboxEvent: { create(args: { data: any }): Promise<unknown> } },
  businessId: string,
  reservationId: string,
  moment: GuestBookingMoment,
): Promise<void> {
  const row = bookingOutboxRow(businessId, reservationId, moment);
  await tx.outboxEvent.create({
    data: { type: row.type, payload: row.payload },
  });
}

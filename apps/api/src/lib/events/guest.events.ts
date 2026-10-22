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

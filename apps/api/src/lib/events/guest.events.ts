/**
 * Guest notification events (CX10, consumer-pages-plan v2 §10). Emitted
 * after the write commits; `GuestNotifyListener` queues the guest's email
 * and push from them. Ids only, never a name, phone, email or address
 * (the rider link's URL is the one exception, see below).
 */

/** Anything with `emit` (EventEmitter2); keeps the helpers free of Nest DI. */
interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

function emitSafely(emitter: Emitter | undefined, name: string, payload: unknown): void {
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
  emitSafely(emitter, GUEST_ORDER_PLACED_EVENT, new GuestOrderPlacedEvent(businessId, orderId));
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
  emitSafely(emitter, GUEST_REVIEW_REPLIED_EVENT, new GuestReviewRepliedEvent(businessId, reviewId));
}

/**
 * A rider link was issued (CX7). Carries the URL because only its hash is
 * stored: the in-process listener texts it to the driver when
 * `RIDER_SMS_ENABLE` and the business allow it, and never logs or stores it.
 */
export const RIDER_LINK_ISSUED_EVENT = 'guest.rider_link_issued';

export class RiderLinkIssuedEvent {
  constructor(
    public readonly businessId: string,
    public readonly deliveryId: string,
    public readonly url: string,
  ) {}
}

export function emitRiderLinkIssued(
  emitter: Emitter | undefined,
  businessId: string,
  deliveryId: string,
  url: string,
): void {
  emitSafely(emitter, RIDER_LINK_ISSUED_EVENT, new RiderLinkIssuedEvent(businessId, deliveryId, url));
}

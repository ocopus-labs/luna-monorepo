import type {
  DeliveryStatus,
  DeliveryUpdatedPayload,
  DeliveryUpdateReason,
} from '@ocopus/domain';

/** In-process event; the order gateway relays it as `delivery:updated` (BE-DLV-02). */
export const DELIVERY_UPDATED_EVENT = 'delivery.updated';

export class DeliveryUpdatedEvent implements DeliveryUpdatedPayload {
  constructor(
    public readonly businessId: string,
    public readonly deliveryId: string | null,
    public readonly orderId: string,
    public readonly status: DeliveryStatus | null,
    public readonly reason: DeliveryUpdateReason,
  ) {}
}

/** Anything with `emit` (EventEmitter2); keeps the helper free of Nest DI. */
interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/**
 * Emit after the write has committed: the board refetches on it. Ids and a
 * status only, never a name, phone or address. Never throws; a lost ping
 * only costs the board a poll cycle.
 */
export function emitDeliveryUpdated(
  emitter: Emitter | undefined,
  businessId: string,
  payload: {
    deliveryId: string | null;
    orderId: string;
    status: string | null;
    reason: DeliveryUpdateReason;
  },
): void {
  try {
    emitter?.emit(
      DELIVERY_UPDATED_EVENT,
      new DeliveryUpdatedEvent(
        businessId,
        payload.deliveryId,
        payload.orderId,
        payload.status as DeliveryStatus | null,
        payload.reason,
      ),
    );
  } catch {
    // Listeners are fire-and-forget.
  }
}

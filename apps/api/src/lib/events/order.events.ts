export class OrderCreatedEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string,
    public readonly orderNumber: string,
    public readonly orderType: string,
    public readonly itemCount: number,
    public readonly total: number,
    public readonly staffId: string | null,
    public readonly order: any,
  ) {}
}

export class OrderCompletedEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string,
    public readonly orderNumber: string,
    public readonly customerId: string | null,
    public readonly total: number,
  ) {}
}

export class OrderStatusChangedEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string,
    public readonly previousStatus: string,
    public readonly newStatus: string,
    public readonly order: any,
  ) {}
}

export class PaymentReceivedEvent {
  constructor(
    public readonly businessId: string,
    public readonly paymentId: string,
    public readonly orderId: string,
    public readonly amount: number,
    public readonly method: string,
  ) {}
}

/**
 * Something that changes an order's money state was committed: a payment,
 * split payment, refund (incl. a gateway refund going pending, failed or
 * completed), self-report (customer report, staff confirm/reject), gateway
 * settlement or a voided payment (BE-ORD-03). Emitted **after** the write's
 * transaction commits; `OrderEventListener` re-reads the order and pushes
 * `order:updated` to the business room, so open order screens refetch
 * without polling. `orderId` may be null when only the payment id is to hand;
 * the listener resolves it (tenant-scoped).
 */
export const ORDER_MONEY_CHANGED_EVENT = 'order.money_changed';

export type OrderMoneyChangeCause =
  | 'payment'
  | 'refund'
  | 'self_report'
  | 'settlement'
  | 'payment_void'
  | 'gateway_attempt';

export class OrderMoneyChangedEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string | null,
    public readonly cause: OrderMoneyChangeCause,
    public readonly paymentId?: string,
  ) {}
}

/**
 * Fire-and-forget {@link OrderMoneyChangedEvent}. Never throws: the write has
 * already committed, so a failed notification must not turn into an error
 * response that invites a retry.
 */
export function emitOrderMoneyChanged(
  emitter: { emit(event: string, payload: unknown): unknown } | undefined,
  event: OrderMoneyChangedEvent,
): void {
  if (!emitter) return;
  try {
    emitter.emit(ORDER_MONEY_CHANGED_EVENT, event);
  } catch {
    // Realtime is best-effort; clients also refetch on focus/poll.
  }
}

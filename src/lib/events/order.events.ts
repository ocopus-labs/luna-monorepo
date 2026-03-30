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

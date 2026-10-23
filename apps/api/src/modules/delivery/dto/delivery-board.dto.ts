/**
 * `GET …/delivery/active` (BE-DLV-12): the dispatch board, typed. Money as
 * decimal strings (`"40.00"`, BE-DLV-06). The order is a summary: never its
 * lines or the guest's order JSON. Staff-only: the guest's name, phone,
 * address and exact pin are here because the dispatcher and rider need them.
 */
export class DeliveryBoardOrderDto {
  id: string;
  orderNumber: string;
  dailyNumber: number | null;
  status: string;
  orderType: string;
  paymentStatus: string;
  /** Still to collect (decimal string); the rider's cash on delivery. */
  balanceDue: string;
  /** QA-5: the guest's checkout method (`cash`, `card`, `online`, …), or null. */
  paymentMethod: string | null;
  createdAt: string;
}

export class DeliveryBoardPointDto {
  lat: number;
  lng: number;
}

export class DeliveryBoardRiderPointDto {
  lat: number;
  lng: number;
  at: string;
}

export class DeliveryBoardZoneDto {
  id: string;
  name: string;
}

export class DeliveryBoardBandDto {
  id: string;
  maxKm: number;
}

export class DeliveryBoardDriverDto {
  id: string;
  name: string;
  phone: string;
  vehicleType: string | null;
}

export class DeliveryBoardItemDto {
  id: string;
  orderId: string;
  status: string;
  order: DeliveryBoardOrderDto;
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string;
  location: DeliveryBoardPointDto | null;
  notes: string | null;
  deliveryFee: string;
  feeTax: string;
  zone: DeliveryBoardZoneDto | null;
  band: DeliveryBoardBandDto | null;
  estimatedMinutes: number | null;
  etaFrom: string | null;
  etaTo: string | null;
  driver: DeliveryBoardDriverDto | null;
  assignedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  endedAt: string | null;
  failedReason: string | null;
  createdAt: string;
  /** Null once the public link expired (hide "Copy tracking link"). */
  trackingToken: string | null;
  trackingExpiresAt: string | null;
  riderLinkActive: boolean;
  riderLinkExpiresAt: string | null;
  /** The rider's latest shared point (staff see it whenever it is set). */
  riderLocation: DeliveryBoardRiderPointDto | null;
  /** QA-5: staff's decision on a failed delivery (`pickup`), else null. */
  resolution: string | null;
  /** QA-5: a failed delivery waiting for staff (cancel, send again, pickup). */
  needsAction: boolean;
  /** QA-5: why it can't go out yet (`not_accepted`, `awaiting_online_payment`), else null. */
  dispatchBlock: string | null;
}

export class DeliveryBoardResponseDto {
  /** Pending, assigned, picked up and on the way, newest first. */
  deliveries: DeliveryBoardItemDto[];
  /** Ended in the last 12 hours (≤ 30), newest first. */
  recent: DeliveryBoardItemDto[];
}

export class RiderLinkResponseDto {
  /** Shown once: a new share rotates the token. */
  url: string;
  expiresAt: string;
}

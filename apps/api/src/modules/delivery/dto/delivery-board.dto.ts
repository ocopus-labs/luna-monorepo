/**
 * `GET …/delivery/active` (BE-DLV-12): the dispatch board, typed. Money as
 * decimal strings (`"40.00"`, BE-DLV-06). The order is a summary: never its
 * lines or the guest's order JSON. Staff-only, and role-shaped (QA-6
 * P1-2, `presentDeliveryBoardItem`): MANAGER+ read the guest's full phone,
 * exact pin, fee and balance; STAFF get the phone's last four digits, no
 * pin, no fee, and the balance only as the cash to collect at the door.
 */
export class DeliveryBoardOrderDto {
  id: string;
  orderNumber: string;
  dailyNumber: number | null;
  status: string;
  orderType: string;
  paymentStatus: string;
  /**
   * Still to collect (decimal string); the rider's cash on delivery. STAFF:
   * only the cash to collect on an open pay-at-door delivery, else null.
   */
  balanceDue: string | null;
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
  /** MANAGER+ only; null for STAFF (see `customerPhoneMasked`). */
  customerPhone: string | null;
  /** `•••• 3210` for every caller ('' without a phone). */
  customerPhoneMasked: string;
  customerAddress: string;
  /** The exact pin: MANAGER+ only (the rider link carries it for STAFF). */
  location: DeliveryBoardPointDto | null;
  /** True when the order has a pin the caller's role doesn't see. */
  pinHidden: boolean;
  notes: string | null;
  /** MANAGER+ only; null for STAFF. */
  deliveryFee: string | null;
  /** MANAGER+ only; null for STAFF. */
  feeTax: string | null;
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
  /** Null once the public link expired (hide "Copy tracking link"); MANAGER+ only. */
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

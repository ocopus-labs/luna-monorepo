export interface OnlineOrderingConfig {
  enabled: boolean;
  acceptsDelivery: boolean;
  acceptsTakeaway: boolean;
  minOrderAmount: number;
  acceptedPaymentMethods: string[];
  estimatedPrepTime: number; // minutes
  authEnabled: boolean;
  /**
   * Whether a customer must OTP-verify their phone before checking out.
   * Defaults to false: a Google sign-in alone is enough. The phone number is
   * still collected on the checkout form (delivery needs it), just unverified.
   */
  requirePhoneVerification: boolean;
}

export interface OrderingSettings {
  selfOrderEnabled: boolean;
  requirePrepayment: boolean;
  /**
   * BE-OO-25: a QR order is only placed while the table is seated (an open
   * table session, or an open order on it). Default off since 2026-10-11:
   * guests sit down and scan before staff touch the system, and every QR
   * order already waits for staff approval. An order from an unseated table
   * carries the `tableNotSeated` risk flag instead.
   */
  qrRequireSeated: boolean;
  /**
   * BE-OO-26: a QR order needs the 4-digit PIN of the table session, once per
   * device per session. Staff read it from the table drawer or the KOT.
   */
  qrTablePin: boolean;
  /**
   * BE-OO-30: QR orders above this total (in the business currency) must be
   * paid before staff can accept them. `null` = off, `0` = always.
   */
  qrPrepayAbove: number | null;
  onlineOrdering: OnlineOrderingConfig;
}

export const DEFAULT_ONLINE_ORDERING_CONFIG: OnlineOrderingConfig = {
  enabled: false,
  acceptsDelivery: false,
  acceptsTakeaway: true,
  minOrderAmount: 0,
  acceptedPaymentMethods: ['cash', 'online'],
  estimatedPrepTime: 30,
  authEnabled: false,
  requirePhoneVerification: false,
};

export const DEFAULT_ORDERING_SETTINGS: OrderingSettings = {
  selfOrderEnabled: false,
  requirePrepayment: false,
  qrRequireSeated: false,
  qrTablePin: false,
  qrPrepayAbove: null,
  onlineOrdering: DEFAULT_ONLINE_ORDERING_CONFIG,
};

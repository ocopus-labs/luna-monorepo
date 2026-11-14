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
  /**
   * CX5: the owner's delivery rules (free above, COD rules, delivery hours,
   * rider link). Read through `deliverySettingsOf`; absent = the defaults.
   */
  delivery?: Partial<import('@ocopus/domain').DeliverySettings>;
}

/**
 * Keys `settings.ordering` used to carry and no longer does (BE-QR-02,
 * qr-ordering-simple-brief): table QR is paid at the end, so the prepay
 * threshold and "pay before the kitchen starts" are gone. Stored values are
 * inert; reads drop them and the one-off cleanup strips them.
 */
export const LEGACY_ORDERING_KEYS = [
  'qrPrepayAbove',
  'requirePrepayment',
] as const;

/** `stored` without the {@link LEGACY_ORDERING_KEYS}. */
export function withoutLegacyOrderingKeys<T extends object>(
  stored: T | null | undefined,
): Partial<T> {
  const copy: Record<string, unknown> = { ...(stored ?? {}) };
  for (const key of LEGACY_ORDERING_KEYS) delete copy[key];
  return copy as Partial<T>;
}

/**
 * The legacy prepay keys `stored` still carries, with their values (for the
 * BE-QR-06 cleanup's dry-run listing and audit row); `{}` when none.
 */
export function legacyOrderingKeysOf(
  stored: object | null | undefined,
): Partial<Record<(typeof LEGACY_ORDERING_KEYS)[number], unknown>> {
  const found: Record<string, unknown> = {};
  const source = (stored ?? {}) as Record<string, unknown>;
  for (const key of LEGACY_ORDERING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key))
      found[key] = source[key];
  }
  return found;
}

export interface OrderingSettings {
  selfOrderEnabled: boolean;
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
   * QA P2-10: once staff accepted a QR order at a table, later rounds from
   * that table (its party is seated and its order open) go straight to the
   * kitchen instead of the approval queue. Caps, blocks, the PIN and the
   * seated gate still apply. Default on.
   */
  qrSkipApprovalAfterAccept: boolean;
  /**
   * Call staff (restroiq-gaps-brief §2, D-WC-1): guests can call a waiter,
   * ask for the bill or water from the table QR. Default on; it only works
   * where table QR ordering is (the `qr-ordering` feature).
   */
  serviceRequestsEnabled: boolean;
  onlineOrdering: OnlineOrderingConfig;
}

export const DEFAULT_ONLINE_ORDERING_CONFIG: OnlineOrderingConfig = {
  enabled: false,
  acceptsDelivery: false,
  acceptsTakeaway: true,
  minOrderAmount: 0,
  // CQ-15: cash only; `online` is added at read/save time when payments are
  // ready (`defaultOnlinePaymentMethods`), never by a static default.
  acceptedPaymentMethods: ['cash'],
  estimatedPrepTime: 30,
  authEnabled: false,
  requirePhoneVerification: false,
};

export const DEFAULT_ORDERING_SETTINGS: OrderingSettings = {
  selfOrderEnabled: false,
  qrRequireSeated: false,
  qrTablePin: false,
  qrSkipApprovalAfterAccept: true,
  serviceRequestsEnabled: true,
  onlineOrdering: DEFAULT_ONLINE_ORDERING_CONFIG,
};

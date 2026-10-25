/**
 * Tenant settings vocabulary (PRD 16): the independently saved sections, the
 * optimistic-concurrency versions the API keeps per section, the online
 * payment methods, and the payments-readiness shape.
 *
 * Every section lives in `Restaurant.settings` (or, for identity, beside it)
 * and is written under the business row lock. Each write bumps
 * `settings.versions[section]`; a save that sends the version it loaded gets
 * 409 `SETTINGS_CONFLICT` when someone else saved that section in between.
 */

import { RETENTION } from "./retention";

export const SETTINGS_SECTIONS = [
  /** Name, description, address, contact (`PATCH /business/:businessId`). */
  "identity",
  /** Time zone, currency, flat tax rate, staff language (`PATCH …/settings`). */
  "defaults",
  /** `settings.businessHours`. */
  "hours",
  /** `settings.paymentMethods` (the POS tender list). */
  "paymentMethods",
  /** `settings.serviceCharge` (POS orders only; none on online/QR). */
  "serviceCharge",
  /** `settings.palette` (owners). */
  "appearance",
  /** `settings.tax` (`PUT …/tax/settings`). */
  "tax",
  /** `settings.upi` (`PUT …/qr/settings`). */
  "upi",
  /** `settings.ordering` QR self-ordering keys (`PUT …/ordering/settings`). */
  "qrOrdering",
  /** `settings.ordering.onlineOrdering` (`PUT …/online-ordering/settings`). */
  "onlineOrdering",
  /** `settings.loyalty` (`PUT …/loyalty/settings`). */
  "loyalty",
  /** `settings.inventory` (`PUT …/inventory/settings`). */
  "inventory",
  /** `settings.display`: the public order board switch and ready window. */
  "display",
  /** `settings.assistant` (`PUT …/agent/settings`, owners). */
  "assistant",
  /** `settings.aggregators`: Swiggy/Zomato channels, operator GSTIN, commission (`PUT …/settings/aggregators`). */
  "aggregators",
  /** `settings.notifications.dailySummary`: the owner's daily summary (`PUT …/notifications/daily-summary`). */
  "notifications",
  /** `settings.offline`: offline grant window and caps (`PUT …/offline/settings`, owners; OFF-02b). */
  "offline",
  /** `settings.privacy`: the guest privacy contact and notice URL (compliance PR-5). */
  "privacy",
  /** `settings.storefront`: guest page look, links and announcement (`PUT …/storefront/settings`, GC1). */
  "storefront",
  /** `settings.onlineBooking`: online table bookings (`PUT …/online-booking/settings`, CX11). */
  "onlineBooking",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Which section each `PATCH /business/:businessId/settings` field belongs to. */
export const BUSINESS_SETTINGS_FIELD_SECTIONS = {
  timezone: "defaults",
  currency: "defaults",
  taxRate: "defaults",
  language: "defaults",
  defaultOrderType: "defaults",
  staffReturnLimit: "defaults",
  businessHours: "hours",
  paymentMethods: "paymentMethods",
  serviceCharge: "serviceCharge",
  palette: "appearance",
  display: "display",
  privacy: "privacy",
} as const satisfies Record<string, SettingsSection>;
export type BusinessSettingsField =
  keyof typeof BUSINESS_SETTINGS_FIELD_SECTIONS;

/**
 * The business's default staff language (`settings.language`, i18n PR 5):
 * the app language for a member who never chose one, and the language of
 * server messages (emails, push, WhatsApp) to them. Absent = English.
 */
export const STAFF_LANGUAGES = ["en", "hi", "mr"] as const;
export type StaffLanguage = (typeof STAFF_LANGUAGES)[number];

/** `settings.language` read leniently: a launch language or null. */
export function staffLanguageOf(settings: unknown): StaffLanguage | null {
  const v = (settings as { language?: unknown } | null | undefined)?.language;
  return (STAFF_LANGUAGES as readonly unknown[]).includes(v)
    ? (v as StaffLanguage)
    : null;
}

/**
 * QA P1-8: the order type a new sale on the till starts as
 * (`settings.defaultOrderType`). Unset = by business type: a cafe or food
 * truck sells to take away, everything else seats guests. A device may
 * override it (the till remembers the last type picked on it).
 */
export const POS_DEFAULT_ORDER_TYPES = ["dine_in", "takeaway"] as const;
export type PosDefaultOrderType = (typeof POS_DEFAULT_ORDER_TYPES)[number];

/** Business types whose till starts on takeaway when the owner hasn't chosen. */
export const TAKEAWAY_FIRST_BUSINESS_TYPES: readonly string[] = [
  "cafe",
  "food_truck",
];

/** `settings.defaultOrderType` read leniently: a chosen type or null. */
export function storedDefaultOrderTypeOf(
  settings: unknown,
): PosDefaultOrderType | null {
  const v = (settings as { defaultOrderType?: unknown } | null | undefined)
    ?.defaultOrderType;
  return (POS_DEFAULT_ORDER_TYPES as readonly unknown[]).includes(v)
    ? (v as PosDefaultOrderType)
    : null;
}

/** The till's starting order type for a business: the owner's choice, else by type. */
export function defaultOrderTypeFor(
  settings: unknown,
  businessType: string | null | undefined,
): PosDefaultOrderType {
  return (
    storedDefaultOrderTypeOf(settings) ??
    (TAKEAWAY_FIRST_BUSINESS_TYPES.includes(businessType ?? "")
      ? "takeaway"
      : "dine_in")
  );
}

/**
 * RX-19 (retail-plan §2.3, R6 follow-up): the most a STAFF member may give
 * back on one bill (earlier returns on it included), in the business currency's major units
 * (`settings.staffReturnLimit`). 0, unset or malformed = STAFF make no
 * returns (MANAGER+ only, as before). The API checks the server-priced
 * return value against it under the order lock; the till reads it only to
 * offer Return and to warn before the server refuses.
 */
export const STAFF_RETURN_LIMIT_MAX = 10_000_000;

export function staffReturnLimitOf(settings: unknown): number {
  const v = (settings as { staffReturnLimit?: unknown } | null | undefined)
    ?.staffReturnLimit;
  return typeof v === "number" &&
    Number.isFinite(v) &&
    v > 0 &&
    v <= STAFF_RETURN_LIMIT_MAX
    ? Math.round(v * 100) / 100
    : 0;
}

/** `settings.versions`: missing or malformed = 0 (never saved through a versioned write). */
export function settingsVersionOf(
  settings: unknown,
  section: SettingsSection,
): number {
  const versions = (settings as { versions?: unknown } | null | undefined)
    ?.versions;
  if (!versions || typeof versions !== "object") return 0;
  const v = (versions as Record<string, unknown>)[section];
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

/**
 * Payment methods a storefront (online ordering) can accept. `online` is a
 * gateway payment and needs payments readiness (`PAYMENT_GATEWAY_NOT_READY`).
 */
export const ONLINE_PAYMENT_METHODS = ["cash", "online", "card"] as const;
export type OnlinePaymentMethod = (typeof ONLINE_PAYMENT_METHODS)[number];

export const ONLINE_PAYMENT_METHOD_LABELS: Readonly<
  Record<OnlinePaymentMethod, string>
> = {
  cash: "Cash on pickup",
  online: "Pay online",
  card: "Card on pickup",
};

// ── Payments readiness (SET-FR-20/41, BE-SET-03) ──────────────────────────

/** The customer-facing gateways a business connects itself. Dodo is platform billing. */
export const BUSINESS_GATEWAYS = ["razorpay", "stripe"] as const;
export type BusinessGateway = (typeof BUSINESS_GATEWAYS)[number];

export const BUSINESS_GATEWAY_LABELS: Readonly<
  Record<BusinessGateway, string>
> = {
  razorpay: "Razorpay",
  stripe: "Stripe",
};

/**
 * Whether a storefront checkout may be placed with `method`. The store's
 * settings speak in `ONLINE_PAYMENT_METHODS` (`cash`, `online`, `card`); the
 * checkout names the gateway the customer pays through (`razorpay`), and the
 * owner's `online` covers the business's own gateways (`BUSINESS_GATEWAYS`).
 * Whether that gateway is actually connected is checked separately.
 */
export function isCheckoutMethodAccepted(
  accepted: readonly string[],
  method: string,
): boolean {
  if (accepted.includes(method)) return true;
  return (
    accepted.includes("online") &&
    (BUSINESS_GATEWAYS as readonly string[]).includes(method)
  );
}

/**
 * Why one gateway isn't (fully) ready. `test_mode` and `not_verified` are
 * warnings: payments work, but not as an owner may expect.
 */
export const GATEWAY_ISSUES = [
  "not_configured",
  "disabled",
  "secret_missing",
  "webhook_secret_missing",
  "test_mode",
  "not_verified",
] as const;
export type GatewayIssue = (typeof GATEWAY_ISSUES)[number];

/** Issues that stop a gateway from settling payments. */
export const BLOCKING_GATEWAY_ISSUES: readonly GatewayIssue[] = [
  "not_configured",
  "disabled",
  "secret_missing",
  "webhook_secret_missing",
];

/** Overall readiness: the best gateway's state. */
export const PAYMENTS_READINESS_STATUSES = [
  "ready",
  /** Only test keys, in a deployment where they don't count (production). */
  "test_mode",
  "webhook_secret_missing",
  "secret_missing",
  "disabled",
  "not_configured",
] as const;
export type PaymentsReadinessStatus =
  (typeof PAYMENTS_READINESS_STATUSES)[number];

/** Webhook events to subscribe, per provider (SET-FR-19). */
export const GATEWAY_WEBHOOK_EVENTS: Readonly<
  Record<BusinessGateway, readonly { event: string; settles: boolean }[]>
> = {
  razorpay: [
    { event: "payment.captured", settles: true },
    { event: "order.paid", settles: true },
  ],
  stripe: [
    { event: "payment_intent.succeeded", settles: true },
    { event: "payment_intent.payment_failed", settles: false },
    { event: "charge.refunded", settles: false },
  ],
};

/** Key prefixes per field and mode (SET-FR-21). */
export const GATEWAY_KEY_PREFIXES = {
  stripe: {
    publishableKey: { test: ["pk_test_"], live: ["pk_live_"] },
    secretKey: {
      test: ["sk_test_", "rk_test_"],
      live: ["sk_live_", "rk_live_"],
    },
    webhookSecret: { test: ["whsec_"], live: ["whsec_"] },
  },
  razorpay: {
    keyId: { test: ["rzp_test_"], live: ["rzp_live_"] },
  },
} as const;

/** The webhook path the API serves per gateway (`/webhook/<provider>/:businessId`). */
export function gatewayWebhookPath(
  provider: BusinessGateway,
  businessId: string,
): string {
  return `/webhook/${provider}/${businessId}`;
}

/** Service charge bounds (Q65: percent only, 0–100, two decimals). */
export const SERVICE_CHARGE_MAX = 100;

// ── Guest privacy (compliance PR-5) ───────────────────────────────────────

/**
 * `settings.privacy`: who a guest contacts about their data at this
 * restaurant (it is the guests' data fiduciary) and, optionally, its own
 * privacy notice. Shown on the guest notice page Luna hosts per restaurant.
 */
export interface BusinessPrivacySettings {
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  /** The restaurant's own notice (https), linked from the hosted page. */
  readonly noticeUrl: string | null;
  /**
   * Erase guests with no visit for this many years (compliance PR-3), one of
   * `RETENTION.inactiveGuest.allowedYears`; null (the default) = off. The
   * owners get 48 hours' notice before each erase.
   */
  readonly inactiveGuestEraseYears: number | null;
}

/** Read `settings.privacy` leniently: anything malformed is null. */
export function privacySettingsOf(settings: unknown): BusinessPrivacySettings {
  const raw = (settings as { privacy?: unknown } | null | undefined)?.privacy;
  const p =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  const url = str(p.noticeUrl);
  return {
    contactEmail: str(p.contactEmail),
    contactPhone: str(p.contactPhone),
    noticeUrl: url && /^https:\/\//i.test(url) ? url : null,
    inactiveGuestEraseYears:
      typeof p.inactiveGuestEraseYears === "number" &&
      (RETENTION.inactiveGuest.allowedYears as readonly number[]).includes(
        p.inactiveGuestEraseYears,
      )
        ? p.inactiveGuestEraseYears
        : null,
  };
}

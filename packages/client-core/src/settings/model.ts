import type { Schema } from '@ocopus/contract';
import {
  businessPinMeta,
  fssaiNumberOf,
  cashDrawerRequired,
  type StoredLocationSource,
  staffLanguageOf,
  storedDefaultOrderTypeOf,
  staffReturnLimitOf,
  clockInBeforeSaleOf,
  storefrontMapPoint,
  deliverySettingsOf,
  type DeliverySettings,
  type PosDefaultOrderType,
  type StaffLanguage,
  DEFAULT_BUSINESS_PALETTE,
  FEATURE_TIERS,
  type FeatureTier,
  buildApiKeyCatalogue,
  type ApiKeyCatalogue,
  BUSINESS_GATEWAYS,
  GATEWAY_ISSUES,
  ONLINE_PAYMENT_METHODS,
  PAYMENTS_READINESS_STATUSES,
  SETTINGS_SECTIONS,
  financialYearStartFor,
  einvoiceDeadlineSettingsOf,
  type EinvoiceAatoBand,
  resolveDisplaySettings,
  privacySettingsOf,
  labelSettingsOf,
  type LabelSettings,
  type BusinessPrivacySettings,
  type DisplaySettings,
  type BusinessGateway,
  type GatewayIssue,
  type OnlinePaymentMethod,
  type PaymentsReadinessStatus,
  type SettingsSection,
} from '@ocopus/domain/browser';

/**
 * Tenant settings (PRD 16): what each section reads, with its save version
 * (BE-SET-02). Parsers are defensive (old rows, untyped JSON blobs) and always
 * return a complete shape, so a form never seeds from `undefined`.
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const version = (v: unknown): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
const settingsOf = (raw: unknown): Record<string, unknown> =>
  isRecord(raw) && isRecord(raw.settings) ? raw.settings : isRecord(raw) ? raw : {};

/** `settings.versions` from a business row, every section present. */
export function parseSectionVersions(settings: unknown): Record<SettingsSection, number> {
  const v = isRecord(settings) && isRecord(settings.versions) ? settings.versions : {};
  return Object.fromEntries(SETTINGS_SECTIONS.map((s) => [s, version(v[s])])) as Record<
    SettingsSection,
    number
  >;
}

// ── General (business row) ───────────────────────────────────────────────

export interface SettingsBusiness {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  readonly status: string;
  readonly logo: string | null;
  readonly description: string;
  readonly address: {
    readonly street: string;
    readonly city: string;
    readonly state: string;
    readonly postalCode: string;
    readonly country: string;
    /**
     * CX6: the outlet's map pin (`address.coordinates`). The API rewrites the
     * whole address on save, so the identity form sends it back unchanged
     * (a save without it would drop the pin distance bands need).
     */
    readonly lat: number | null;
    readonly lng: number | null;
    /** MAP-3: how the pin was set (`locationSource`); null = unknown or no pin. */
    readonly source: StoredLocationSource | null;
    /** MAP-3: a GPS fix's accuracy in metres. */
    readonly accuracyM: number | null;
  };
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  /** CQ-16: the 14-digit FSSAI number (`businessInfo.fssaiNumber`); '' when none. */
  readonly fssaiNumber: string;
  readonly timezone: string;
  readonly currency: string;
  /** `settings.taxRate` as the decimal string the API stores. */
  readonly taxRate: string;
  /** Default staff language (`settings.language`, i18n PR 5); null = English. */
  readonly staffLanguage: StaffLanguage | null;
  /** QA P1-8: the owner's choice for the till's starting order type; null = by business type. */
  readonly defaultOrderType: PosDefaultOrderType | null;
  /** RX-19: the most a STAFF member may give back on one bill (earlier returns on it included); 0 = none. */
  readonly staffReturnLimit: number;
  /** CQ-22: the till asks to clock in before the first sale (`settings.clockInBeforeSale`). */
  readonly clockInBeforeSale: boolean;
  readonly businessHours: Readonly<
    Record<string, { open: string; close: string; isClosed: boolean }>
  > | null;
  readonly paymentMethods: readonly string[] | null;
  /** CQ-3: cash needs an open drawer (`settings.cashDrawerRequired`; unset = required). */
  readonly cashDrawerRequired: boolean;
  /** `null` = never decided; 0 is a decision. */
  readonly serviceCharge: number | null;
  readonly palette: string;
  /** The public order board (`settings.display`, BE-PUB-01): off, 5 min, by default. */
  readonly display: DisplaySettings;
  /** Guest privacy contact and notice URL (`settings.privacy`, compliance PR-5). */
  readonly privacy: BusinessPrivacySettings;
  /** RX-14: the price-tag legal-metrology lines (`settings.labels`). */
  readonly labels: LabelSettings;
  /**
   * QA-F2 (POS-5): the UPI payment QR can be drawn (`settings.upi` on with a
   * VPA), so the till asks `POST …/qr/payment` only then.
   */
  readonly upiQrReady: boolean;
  /**
   * QA-F2 (POS-7): the invoice series as stored (`settings.tax.invoicePrefix`,
   * `financialYearStart`), for an example number in this store's own series.
   */
  readonly invoiceSeries: { readonly prefix: string | null; readonly financialYearStart: number };
  readonly versions: Readonly<Record<SettingsSection, number>>;
}

export function parseSettingsBusiness(raw: unknown): SettingsBusiness {
  const b = isRecord(raw) && isRecord(raw.business) ? raw.business : isRecord(raw) ? raw : {};
  if (typeof b.id !== 'string') throw new TypeError('Business: missing id');
  const address = isRecord(b.address) ? b.address : {};
  const contact = isRecord(b.contact) ? b.contact : {};
  const s = isRecord(b.settings) ? b.settings : {};
  const hours = isRecord(s.businessHours) ? s.businessHours : null;
  const sc = s.serviceCharge;
  return {
    id: b.id,
    name: str(b.name),
    slug: str(b.slug),
    type: str(b.type, 'restaurant'),
    status: str(b.status, 'active'),
    logo: typeof b.logo === 'string' && b.logo ? b.logo : null,
    description: str(b.description),
    address: {
      street: str(address.street),
      city: str(address.city),
      state: str(address.state),
      postalCode: str(address.postalCode),
      country: str(address.country, 'IN'),
      lat: storefrontMapPoint(address)?.lat ?? null,
      lng: storefrontMapPoint(address)?.lng ?? null,
      ...businessPinMeta(b),
    },
    phone: str(contact.phone),
    email: str(contact.email),
    website: str(contact.website),
    fssaiNumber: fssaiNumberOf(b.businessInfo) ?? '',
    timezone: str(b.timezone, str(s.timezone, 'Asia/Kolkata')),
    currency: str(b.currency, str(s.currency, 'INR')),
    taxRate: typeof s.taxRate === 'number' ? String(s.taxRate) : str(s.taxRate, '0'),
    staffLanguage: staffLanguageOf(s),
    defaultOrderType: storedDefaultOrderTypeOf(s),
    staffReturnLimit: staffReturnLimitOf(s),
    clockInBeforeSale: clockInBeforeSaleOf(s),
    cashDrawerRequired: cashDrawerRequired(s),
    businessHours: hours
      ? Object.fromEntries(
          Object.entries(hours).flatMap(([day, v]) =>
            isRecord(v)
              ? [[day, { open: str(v.open), close: str(v.close), isClosed: v.isClosed === true }]]
              : [],
          ),
        )
      : null,
    paymentMethods: Array.isArray(s.paymentMethods) ? strings(s.paymentMethods) : null,
    serviceCharge: typeof sc === 'number' && Number.isFinite(sc) ? sc : null,
    palette: str(s.palette, DEFAULT_BUSINESS_PALETTE),
    display: resolveDisplaySettings(s),
    privacy: privacySettingsOf(s),
    labels: labelSettingsOf(s),
    upiQrReady: upiQrReadyOf(s),
    invoiceSeries: invoiceSeriesOf(s),
    versions: parseSectionVersions(s),
  };
}

function upiQrReadyOf(s: Record<string, unknown>): boolean {
  const upi = isRecord(s.upi) ? s.upi : {};
  return upi.enabled === true && typeof upi.vpa === 'string' && upi.vpa.trim() !== '';
}

function invoiceSeriesOf(s: Record<string, unknown>): SettingsBusiness['invoiceSeries'] {
  const tax = isRecord(s.tax) ? s.tax : {};
  const start = tax.financialYearStart;
  return {
    prefix: typeof tax.invoicePrefix === 'string' && tax.invoicePrefix ? tax.invoicePrefix : null,
    financialYearStart:
      typeof start === 'number' && Number.isInteger(start) && start >= 1 && start <= 12 ? start : 4,
  };
}

// ── Tax ─────────────────────────────────────────────────────────────────

export interface TaxSettingsView {
  readonly enabled: boolean;
  readonly regime: string;
  readonly registrationNumber: string;
  readonly legalName: string;
  readonly regionCode: string;
  readonly regionName: string;
  readonly defaultTaxRate: number;
  readonly invoicePrefix: string;
  readonly financialYearStart: number;
  /** TAX-2: item prices include GST (MRP-style pricing). */
  readonly pricesIncludeTax: boolean;
  readonly gstConfig: {
    readonly compositionScheme: boolean;
    /**
     * Claim input tax credit on purchases; null = never chosen (the type's
     * default, `claimsInputTaxCredit`: off for food types).
     */
    readonly claimInputTax: boolean | null;
    readonly placeOfSupply: string;
    readonly eInvoiceEnabled: boolean;
    readonly autoGenerateEinvoice: boolean;
    /** TAX-3: the declared AATO band (`gstConfig.einvoice.aatoBand`), null = not set. */
    readonly aatoBand: EinvoiceAatoBand | null;
  };
  readonly version: number;
}

export function parseTaxSettingsView(raw: unknown): TaxSettingsView {
  const s = settingsOf(raw);
  const gst = isRecord(s.gstConfig) ? s.gstConfig : {};
  return {
    enabled: bool(s.enabled),
    regime: str(s.regime, 'custom'),
    registrationNumber: str(s.registrationNumber),
    legalName: str(s.legalName),
    regionCode: str(s.regionCode),
    regionName: str(s.regionName),
    defaultTaxRate: num(s.defaultTaxRate),
    invoicePrefix: str(s.invoicePrefix, 'INV'),
    // The API always sends the resolved month; without one, the same rule
    // with the signal this body carries (GST → April).
    financialYearStart: financialYearStartFor(s.financialYearStart, { taxRegime: str(s.regime) }),
    pricesIncludeTax: bool(s.pricesIncludeTax),
    gstConfig: {
      compositionScheme: bool(gst.compositionScheme),
      claimInputTax: typeof gst.claimInputTax === 'boolean' ? gst.claimInputTax : null,
      placeOfSupply: str(gst.placeOfSupply),
      eInvoiceEnabled: bool(gst.eInvoiceEnabled),
      autoGenerateEinvoice: bool(gst.autoGenerateEinvoice),
      aatoBand: einvoiceDeadlineSettingsOf({
        enabled: true,
        regime: 'gst_india',
        gstConfig: gst,
      }).aatoBand,
    },
    version: version(s.version),
  };
}

// ── UPI and QR ordering ─────────────────────────────────────────────────

export interface UpiSettingsView {
  readonly enabled: boolean;
  readonly vpa: string;
  readonly merchantName: string;
  readonly version: number;
}

export function parseUpiSettingsView(raw: unknown): UpiSettingsView {
  const s = settingsOf(raw);
  return {
    enabled: bool(s.enabled),
    vpa: str(s.vpa),
    merchantName: str(s.merchantName),
    version: version(s.version),
  };
}

export interface QrOrderingSettings {
  readonly selfOrderEnabled: boolean;
  /** BE-OO-25, default off (2026-10-11). */
  readonly qrRequireSeated: boolean;
  /** BE-OO-26, default off. */
  readonly qrTablePin: boolean;
  /** QA P2-10: later rounds from an accepted table skip approval, default on. */
  readonly qrSkipApprovalAfterAccept: boolean;
  /** Guests can call staff from the table QR (restroiq-gaps-brief §2), default on. */
  readonly serviceRequestsEnabled: boolean;
  readonly version: number;
}

/**
 * `GET/PUT …/ordering/settings`. The QR prepay keys (`requirePrepayment`,
 * `qrPrepayAbove`) were removed with BE-OO-30 (qr-ordering-simple-brief):
 * table QR is paid at the end.
 */
export function parseQrOrderingSettings(raw: unknown): QrOrderingSettings {
  const s = settingsOf(raw);
  return {
    selfOrderEnabled: bool(s.selfOrderEnabled, true),
    qrRequireSeated: bool(s.qrRequireSeated),
    qrTablePin: bool(s.qrTablePin),
    qrSkipApprovalAfterAccept: bool(s.qrSkipApprovalAfterAccept, true),
    serviceRequestsEnabled: bool(s.serviceRequestsEnabled, true),
    version: version(s.version),
  };
}

// ── Online store ────────────────────────────────────────────────────────

export interface OnlineStoreSettings {
  readonly enabled: boolean;
  readonly acceptsTakeaway: boolean;
  /** Delivery on the online store (Settings › Online store › Delivery, CX6). */
  readonly acceptsDelivery: boolean;
  /** CX5 delivery rules with their defaults filled in (`deliverySettingsOf`). */
  readonly delivery: DeliverySettings;
  readonly minOrderAmount: number;
  readonly acceptedPaymentMethods: readonly OnlinePaymentMethod[];
  readonly estimatedPrepTime: number;
  readonly authEnabled: boolean;
  readonly version: number;
}

export function parseOnlineStoreSettings(raw: unknown): OnlineStoreSettings {
  const s = settingsOf(raw);
  return {
    enabled: bool(s.enabled),
    acceptsTakeaway: bool(s.acceptsTakeaway, true),
    acceptsDelivery: bool(s.acceptsDelivery),
    minOrderAmount: num(s.minOrderAmount),
    acceptedPaymentMethods: strings(s.acceptedPaymentMethods).filter(
      (m): m is OnlinePaymentMethod => (ONLINE_PAYMENT_METHODS as readonly string[]).includes(m),
    ),
    estimatedPrepTime: num(s.estimatedPrepTime, 30) || 30,
    authEnabled: bool(s.authEnabled),
    delivery: deliverySettingsOf(s.delivery),
    version: version(s.version),
  };
}

// ── Loyalty ─────────────────────────────────────────────────────────────

export interface LoyaltyProgramme {
  readonly enabled: boolean;
  readonly pointsPerUnit: number;
  readonly redemptionRate: number;
  readonly minimumRedemption: number;
  /** null = never. */
  readonly pointsExpiryDays: number | null;
  /** Paying with points at the till (customers-brief §2.4). */
  readonly redemption: LoyaltyRedemption;
  /** A signed-in guest sees their points on the guest pages (CX13). */
  readonly showOnGuestPages: boolean;
  readonly version: number;
}

export interface LoyaltyRedemption {
  /** "Let customers pay with points". */
  readonly enabled: boolean;
  /** Most of the bill (after discount) points may pay, 1–100 %. */
  readonly maxPctOfBill: number;
  /** One redemption per customer per business-timezone day. */
  readonly oncePerDay: boolean;
}

export function parseLoyaltyProgramme(raw: unknown): LoyaltyProgramme {
  const s = settingsOf(raw);
  const expiry = s.pointsExpiryDays;
  const r = isRecord(s.redemption) ? s.redemption : {};
  const pct = num(r.maxPctOfBill, 50);
  return {
    enabled: bool(s.enabled),
    pointsPerUnit: num(s.pointsPerUnit, 1),
    redemptionRate: num(s.redemptionRate, 0.1),
    minimumRedemption: num(s.minimumRedemption, 100),
    pointsExpiryDays:
      typeof expiry === 'number' && Number.isInteger(expiry) && expiry > 0 ? expiry : null,
    redemption: {
      // Defaults match the server's (on, 50 %, any number a day).
      enabled: bool(r.enabled, true),
      maxPctOfBill: pct >= 1 && pct <= 100 ? pct : 50,
      oncePerDay: bool(r.oncePerDay),
    },
    // Defaults on, as the server does.
    showOnGuestPages: bool(s.showOnGuestPages, true),
    version: version(s.version),
  };
}

// ── Payments readiness and credentials ───────────────────────────────────

export type PaymentsReadinessView = Schema<'PaymentsReadinessDto'>;
export type GatewayReadinessView = Schema<'GatewayReadinessDto'>;

export function parsePaymentsReadiness(raw: unknown): PaymentsReadinessView {
  const r = isRecord(raw) ? raw : {};
  const upi = isRecord(r.upi) ? r.upi : {};
  const list = Array.isArray(r.gateways) ? r.gateways : [];
  const gateways = BUSINESS_GATEWAYS.map((provider): GatewayReadinessView => {
    const g = list.find((x) => isRecord(x) && x.provider === provider);
    const row = isRecord(g) ? g : {};
    return {
      provider,
      source: row.source === 'business' ? 'business' : 'none',
      enabled: bool(row.enabled),
      mode: row.mode === 'live' ? 'live' : 'test',
      hasSecretKey: bool(row.hasSecretKey),
      hasWebhookSecret: bool(row.hasWebhookSecret),
      lastVerifiedAt: typeof row.lastVerifiedAt === 'string' ? row.lastVerifiedAt : null,
      ready: bool(row.ready),
      issues: strings(row.issues).filter((i): i is GatewayIssue =>
        (GATEWAY_ISSUES as readonly string[]).includes(i),
      ),
    };
  });
  const status = (PAYMENTS_READINESS_STATUSES as readonly string[]).includes(str(r.status))
    ? (r.status as PaymentsReadinessStatus)
    : 'not_configured';
  const active = (BUSINESS_GATEWAYS as readonly string[]).includes(str(r.activeProvider))
    ? (r.activeProvider as BusinessGateway)
    : null;
  return {
    ready: bool(r.ready),
    status,
    activeProvider: active,
    gateways,
    upi: { enabled: bool(upi.enabled), hasVpa: bool(upi.hasVpa), ready: bool(upi.ready) },
    testModeBlocks: bool(r.testModeBlocks),
    qrCheckout: bool(r.qrCheckout),
    qrPaymentPath: bool(r.qrPaymentPath),
  };
}

export interface MaskedCredential {
  readonly provider: BusinessGateway;
  readonly enabled: boolean;
  readonly mode: 'test' | 'live';
  readonly publishableKey: string;
  readonly keyId: string;
  readonly secretKeyLastFour: string | null;
  readonly hasSecretKey: boolean;
  readonly hasWebhookSecret: boolean;
  readonly lastVerifiedAt: string | null;
  /** Only the business's own keys count: there is no platform fallback (BE-RZP-20). */
  readonly source: 'business' | 'none';
}

export function parseMaskedCredentials(raw: unknown): MaskedCredential[] {
  const list = isRecord(raw) && Array.isArray(raw.credentials) ? raw.credentials : [];
  return BUSINESS_GATEWAYS.map((provider) => {
    const found = list.find((c) => isRecord(c) && c.provider === provider);
    const c = isRecord(found) ? found : {};
    return {
      provider,
      enabled: bool(c.enabled),
      mode: c.mode === 'live' ? ('live' as const) : ('test' as const),
      publishableKey: str(c.publishableKey),
      keyId: str(c.keyId),
      secretKeyLastFour:
        typeof c.secretKeyLastFour === 'string' && c.secretKeyLastFour ? c.secretKeyLastFour : null,
      hasSecretKey: bool(c.hasSecretKey),
      hasWebhookSecret: bool(c.hasWebhookSecret),
      lastVerifiedAt: typeof c.lastVerifiedAt === 'string' ? c.lastVerifiedAt : null,
      source: c.source === 'business' ? ('business' as const) : ('none' as const),
    };
  });
}

// ── Features ────────────────────────────────────────────────────────────

export interface FeatureRow {
  readonly slug: string;
  readonly label: string;
  readonly description: string;
  readonly minimumTier: FeatureTier;
  /** One of the Free plan's module picks (only true while on FREE). */
  readonly freePick: boolean;
  readonly dependsOn: readonly string[];
  readonly isCore: boolean;
  readonly isEnabled: boolean;
}

export interface FeaturesView {
  readonly enabledFeatures: readonly string[];
  readonly coreFeatures: readonly string[];
  readonly available: readonly FeatureRow[];
  readonly extraSlots: number;
  readonly extraSlotsUsed: number;
  readonly tier: FeatureTier;
  /** Per-business feature grants (pricing v3 §2.2); pass to `featureGranted`. */
  readonly grants: readonly string[];
  readonly businessType: string;
  readonly graceActive: boolean;
  readonly graceExpiresAt: string | null;
}

const tier = (v: unknown): FeatureTier =>
  typeof v === 'string' && (FEATURE_TIERS as readonly string[]).includes(v)
    ? (v as FeatureTier)
    : 'FREE';

export function parseFeaturesView(raw: unknown): FeaturesView {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.availableFeatures) ? r.availableFeatures : [];
  return {
    enabledFeatures: strings(r.enabledFeatures),
    coreFeatures: strings(r.coreFeatures),
    available: list.flatMap((f) =>
      isRecord(f) && typeof f.slug === 'string'
        ? [
            {
              slug: f.slug,
              label: str(f.label, f.slug),
              description: str(f.description),
              minimumTier: tier(f.minimumTier),
              freePick: f.freePick === true,
              dependsOn: strings(f.dependsOn),
              isCore: f.isCore === true,
              isEnabled: f.isEnabled === true,
            },
          ]
        : [],
    ),
    extraSlots: num(r.extraSlots),
    extraSlotsUsed: num(r.extraSlotsUsed),
    tier: tier(r.tier),
    grants: strings(r.grants),
    businessType: str(r.businessType),
    graceActive: r.graceActive === true,
    graceExpiresAt: typeof r.graceExpiresAt === 'string' ? r.graceExpiresAt : null,
  };
}

export interface FeatureChange {
  readonly enabledFeatures: readonly string[];
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
}

export function parseFeatureChange(raw: unknown): FeatureChange {
  const r = isRecord(raw) ? raw : {};
  return {
    enabledFeatures: strings(r.enabledFeatures),
    enabled: strings(r.enabled),
    disabled: strings(r.disabled),
  };
}

export interface TypeChangePreview {
  readonly currentType: string;
  readonly newType: string;
  readonly willBeDisabled: readonly { slug: string; label: string }[];
  readonly willBeAdded: readonly { slug: string; label: string }[];
  readonly newSlotLimit: number;
}

export function parseTypeChangePreview(raw: unknown): TypeChangePreview {
  const r = isRecord(raw) ? raw : {};
  const pairs = (v: unknown) =>
    Array.isArray(v)
      ? v.flatMap((x) =>
          isRecord(x) && typeof x.slug === 'string'
            ? [{ slug: x.slug, label: str(x.label, x.slug) }]
            : [],
        )
      : [];
  return {
    currentType: str(r.currentType),
    newType: str(r.newType),
    willBeDisabled: pairs(r.willBeDisabled),
    willBeAdded: pairs(r.willBeAdded),
    newSlotLimit: num(r.newSlotLimit),
  };
}

// ── Kitchen stations ────────────────────────────────────────────────────

export interface StationRow {
  readonly id: string;
  readonly name: string;
  readonly displayColor: string;
  readonly categoryIds: readonly string[];
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export function parseStationRows(raw: unknown): StationRow[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.stations)
      ? raw.stations
      : [];
  return list
    .flatMap((s) =>
      isRecord(s) && typeof s.id === 'string'
        ? [
            {
              id: s.id,
              name: str(s.name),
              displayColor: str(s.displayColor),
              categoryIds: strings(s.categoryIds),
              sortOrder: num(s.sortOrder),
              isActive: s.isActive !== false,
            },
          ]
        : [],
    )
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export function parseUnassignedCategories(raw: unknown): { id: string; name: string }[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.categories)
      ? raw.categories
      : [];
  return list.flatMap((c) =>
    isRecord(c) && typeof c.id === 'string' ? [{ id: c.id, name: str(c.name) }] : [],
  );
}

// ── API keys ────────────────────────────────────────────────────────────

/** Why a key stopped working (BE-KEY-02). Null while it works. */
export type ApiKeyInactiveReason =
  'revoked' | 'rotated' | 'expired' | 'minter_removed' | 'plan' | 'business_status';

const INACTIVE_REASONS: readonly ApiKeyInactiveReason[] = [
  'revoked',
  'rotated',
  'expired',
  'minter_removed',
  'plan',
  'business_status',
];

export interface ApiKeyRow {
  readonly id: string;
  readonly name: string;
  /** Display prefix only (`pos_k_ab12cd34`), never the secret. */
  readonly keyPrefix: string;
  readonly scopes: readonly string[];
  readonly permissions: readonly string[];
  /** `write` when any permission changes something or `destructive` is on. */
  readonly access: 'read' | 'write';
  readonly destructive: boolean;
  readonly lastUsedAt: string | null;
  /** Network of the last caller (`203.0.113.0/24`). */
  readonly lastUsedIp: string | null;
  readonly expiresAt: string | null;
  /** True while the key works. */
  readonly isActive: boolean;
  readonly inactiveReason: ApiKeyInactiveReason | null;
  readonly revokedAt: string | null;
  readonly revokedByName: string | null;
  readonly createdAt: string | null;
  readonly userId: string | null;
  readonly userName: string | null;
  readonly userEmail: string | null;
}

export interface ApiKeyList {
  readonly keys: readonly ApiKeyRow[];
  /** Usable keys a business may hold (server value, BE-KEY-03). */
  readonly limit: number;
  /** Usable keys in the whole business now (the number the cap counts). */
  readonly activeCount: number;
}

function parseApiKeyRow(k: unknown): ApiKeyRow[] {
  if (!isRecord(k) || typeof k.id !== 'string') return [];
  const user = isRecord(k.user) ? k.user : {};
  const revokedBy = isRecord(k.revokedBy) ? k.revokedBy : {};
  const date = (v: unknown) => (typeof v === 'string' ? v : null);
  const scopes = strings(k.scopes);
  const reason =
    typeof k.inactiveReason === 'string' &&
    (INACTIVE_REASONS as readonly string[]).includes(k.inactiveReason)
      ? (k.inactiveReason as ApiKeyInactiveReason)
      : null;
  const isActive = k.isActive !== false && reason === null;
  return [
    {
      id: k.id,
      name: str(k.name),
      keyPrefix: str(k.keyPrefix),
      scopes,
      permissions: strings(k.permissions),
      access: k.access === 'write' ? 'write' : 'read',
      destructive: k.destructive === true || scopes.includes('destructive'),
      lastUsedAt: date(k.lastUsedAt),
      lastUsedIp: date(k.lastUsedIp),
      expiresAt: date(k.expiresAt),
      isActive,
      // A row the server marked inactive without a reason we know reads as "Inactive".
      inactiveReason: isActive ? null : (reason ?? null),
      revokedAt: date(k.revokedAt),
      revokedByName: typeof revokedBy.name === 'string' ? revokedBy.name : null,
      createdAt: date(k.createdAt),
      userId: typeof k.userId === 'string' ? k.userId : null,
      userName: typeof user.name === 'string' ? user.name : null,
      userEmail: typeof user.email === 'string' ? user.email : null,
    },
  ];
}

export function parseApiKeys(raw: unknown): ApiKeyRow[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.apiKeys)
      ? raw.apiKeys
      : isRecord(raw) && Array.isArray(raw.keys)
        ? raw.keys
        : [];
  return list.flatMap(parseApiKeyRow);
}

/** `GET …/api-keys` → `{keys, limit, activeCount}`; an older bare array still parses. */
export function parseApiKeyList(raw: unknown, fallbackLimit = 5): ApiKeyList {
  const keys = parseApiKeys(raw);
  const r = isRecord(raw) ? raw : {};
  const limit = typeof r.limit === 'number' && r.limit > 0 ? r.limit : fallbackLimit;
  const activeCount =
    typeof r.activeCount === 'number' ? r.activeCount : keys.filter((k) => k.isActive).length;
  return { keys, limit, activeCount };
}

export interface Grantable {
  readonly role: string;
  readonly permissions: readonly string[];
  readonly scopes: readonly string[];
}

export function parseGrantable(raw: unknown): Grantable {
  const r = isRecord(raw) ? raw : {};
  return { role: str(r.role), permissions: strings(r.permissions), scopes: strings(r.scopes) };
}

export interface ApiKeyActivityItem {
  readonly id: string;
  readonly action: 'created' | 'rotated' | 'revoked' | 'expiry_set' | 'other';
  readonly keyId: string | null;
  readonly keyName: string | null;
  readonly keyPrefix: string | null;
  readonly actorName: string | null;
  readonly at: string;
}

/** `GET …/api-keys/activity` (BE-KEY-12). */
export function parseApiKeyActivity(raw: unknown): ApiKeyActivityItem[] {
  const items =
    isRecord(raw) && Array.isArray(raw.items) ? raw.items : Array.isArray(raw) ? raw : [];
  return items.flatMap((i) => {
    if (!isRecord(i) || typeof i.id !== 'string' || typeof i.createdAt !== 'string') return [];
    const verb = str(i.action).replace(/^api_key\./, '');
    const action = (['created', 'rotated', 'revoked', 'expiry_set'] as const).find(
      (a) => a === verb,
    );
    const actor = isRecord(i.actor) ? i.actor : {};
    return [
      {
        id: i.id,
        action: action ?? 'other',
        keyId: typeof i.keyId === 'string' ? i.keyId : null,
        keyName: typeof i.keyName === 'string' ? i.keyName : null,
        keyPrefix: typeof i.keyPrefix === 'string' ? i.keyPrefix : null,
        actorName: typeof actor.name === 'string' ? actor.name : null,
        at: i.createdAt,
      },
    ];
  });
}

/**
 * `GET …/api-keys/catalogue` (BE-KEY-10). Anything malformed falls back to
 * the same table built locally from `@ocopus/domain`, so the form keeps its
 * labels even if the call fails.
 */
export function parseApiKeyCatalogue(raw: unknown, businessType = 'restaurant'): ApiKeyCatalogue {
  const fallback = buildApiKeyCatalogue(businessType);
  if (!isRecord(raw) || !Array.isArray(raw.scopes) || !Array.isArray(raw.permissions)) {
    return fallback;
  }
  const scopes = raw.scopes.flatMap((s) =>
    isRecord(s) && typeof s.id === 'string'
      ? [
          {
            id: s.id,
            label: str(s.label) || s.id,
            feature: typeof s.feature === 'string' ? s.feature : null,
            destructive: s.destructive === true,
            read: strings(s.read),
            write: strings(s.write),
          },
        ]
      : [],
  );
  const permissions = raw.permissions.flatMap((p) =>
    isRecord(p) && typeof p.id === 'string'
      ? [
          {
            id: p.id,
            label: str(p.label) || p.id,
            resource: str(p.resource),
            resourceLabel: str(p.resourceLabel) || str(p.resource),
            access: p.access === 'write' ? ('write' as const) : ('read' as const),
          },
        ]
      : [],
  );
  const num = (v: unknown, d: number) => (typeof v === 'number' && v > 0 ? v : d);
  return {
    scopes: scopes.length ? scopes : fallback.scopes,
    permissions: permissions.length ? permissions : fallback.permissions,
    limit: num(raw.limit, fallback.limit),
    defaultExpiryDays: num(raw.defaultExpiryDays, fallback.defaultExpiryDays),
    maxExpiryDays: num(raw.maxExpiryDays, fallback.maxExpiryDays),
  };
}

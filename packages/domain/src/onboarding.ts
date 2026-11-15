import { BUSINESS_TYPES } from './business-types';
import type { TaxRegime } from './misc';

/**
 * Business-setup vocabularies (PRD 02 §6 "Domain"): countries, Indian
 * states/UTs, the tender vocabulary, GST rate suggestion, menu templates and
 * the wizard's step ids. Generic lists stay complete; `LAUNCH_CONFIG`
 * decides what is offered at launch.
 */

// ── Countries ───────────────────────────────────────────────────────────

export interface CountryInfo {
  /** Stored value (`address.country`). */
  readonly id: 'in' | 'us' | 'ca' | 'uk' | 'au';
  /** ISO 3166-1 alpha-2, as used by `LAUNCH_CONFIG.launchCountries`. */
  readonly iso: string;
  readonly name: string;
  readonly defaultCurrency: string;
  readonly defaultTimezone: string;
  readonly suggestedRegime: TaxRegime;
}

export const COUNTRIES: readonly CountryInfo[] = [
  {
    id: 'in',
    iso: 'IN',
    name: 'India',
    defaultCurrency: 'INR',
    defaultTimezone: 'Asia/Kolkata',
    suggestedRegime: 'gst_india',
  },
  {
    id: 'us',
    iso: 'US',
    name: 'United States',
    defaultCurrency: 'USD',
    defaultTimezone: 'America/New_York',
    suggestedRegime: 'sales_tax_us',
  },
  {
    id: 'ca',
    iso: 'CA',
    name: 'Canada',
    defaultCurrency: 'CAD',
    defaultTimezone: 'America/Toronto',
    suggestedRegime: 'custom',
  },
  {
    id: 'uk',
    iso: 'GB',
    name: 'United Kingdom',
    defaultCurrency: 'GBP',
    defaultTimezone: 'Europe/London',
    suggestedRegime: 'vat_uk',
  },
  {
    id: 'au',
    iso: 'AU',
    name: 'Australia',
    defaultCurrency: 'AUD',
    defaultTimezone: 'Australia/Sydney',
    suggestedRegime: 'custom',
  },
];

/** Find a country by stored id (`in`) or ISO code (`IN`, `GB`). */
export function findCountry(
  value: string | null | undefined,
): CountryInfo | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  return COUNTRIES.find((c) => c.id === v || c.iso.toLowerCase() === v);
}

/** The generic country → tax regime map (`in` → `gst_india`, `uk` → `vat_uk`, …). */
export function suggestedRegimeFor(
  country: string | null | undefined,
): TaxRegime {
  return findCountry(country)?.suggestedRegime ?? 'custom';
}

// ── Business time zone (FY boundaries, invoice numbering) ────────────────

export const INDIA_TIME_ZONE = 'Asia/Kolkata';

/**
 * Zones that mean "never chosen": the column default (`UTC`) and its aliases.
 * A business on one of these gets its financial year boundary at 05:30 IST.
 */
const UNSET_TIME_ZONES: ReadonlySet<string> = new Set([
  'utc',
  'etc/utc',
  'gmt',
  'etc/gmt',
  'etc/universal',
  'universal',
  'zulu',
  'etc/zulu',
]);

/** Whether `tz` is empty or the UTC default (not a zone anyone picked for a shop). */
export function isUnsetTimeZone(tz: string | null | undefined): boolean {
  const v = (tz ?? '').trim().toLowerCase();
  return v === '' || UNSET_TIME_ZONES.has(v);
}

export interface BusinessLocaleSignals {
  /** `address.country`: a stored id (`in`) or ISO code (`IN`). */
  readonly country?: string | null;
  /** ISO 4217 (`INR`). */
  readonly currency?: string | null;
  /** `settings.tax.regime`. */
  readonly taxRegime?: string | null;
}

/**
 * Whether a business is clearly in India. A recognised country decides on its
 * own (India yes, anywhere else no, whatever the currency). Without one, INR
 * or the GST regime does. Conflicting or missing signals → not Indian.
 */
export function isIndianBusiness(s: BusinessLocaleSignals): boolean {
  const country = findCountry(s.country);
  if (country) return country.iso === 'IN';
  if ((s.country ?? '').trim()) return false; // an unknown country: don't guess
  return (s.currency ?? '').trim().toUpperCase() === 'INR' || s.taxRegime === 'gst_india';
}

/**
 * The zone to store for a business: the one given, unless it is unset (empty
 * or UTC) and the business is in India, which gets `Asia/Kolkata`. Other
 * countries keep what they sent.
 */
export function businessTimeZoneFor(
  timeZone: string | null | undefined,
  signals: BusinessLocaleSignals,
): string | null {
  if (isUnsetTimeZone(timeZone) && isIndianBusiness(signals)) return INDIA_TIME_ZONE;
  const v = (timeZone ?? '').trim();
  return v || null;
}

// ── Financial year ──────────────────────────────────────────────────────

/** India's financial year runs April to March (Income-tax Act s.3, GST). */
export const INDIA_FINANCIAL_YEAR_START = 4;

/** Everywhere else, unless the owner picks a month: the calendar year. */
export const DEFAULT_FINANCIAL_YEAR_START = 1;

/** Whether `value` is a stored FY start month (an integer 1–12). */
export function isFinancialYearStartMonth(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 12;
}

/**
 * The FY start month a business gets when it hasn't stored one: April for a
 * clearly Indian business (same signals as the time zone), January otherwise.
 */
export function defaultFinancialYearStart(signals: BusinessLocaleSignals): number {
  return isIndianBusiness(signals) ? INDIA_FINANCIAL_YEAR_START : DEFAULT_FINANCIAL_YEAR_START;
}

/**
 * The FY start month to number invoices with: the stored
 * `settings.tax.financialYearStart` when it is a month (an explicit choice,
 * January included, always wins), else `defaultFinancialYearStart`.
 */
export function financialYearStartFor(stored: unknown, signals: BusinessLocaleSignals): number {
  return isFinancialYearStartMonth(stored) ? stored : defaultFinancialYearStart(signals);
}

// ── Indian states and union territories (GST place of supply) ────────────

export interface IndianState {
  /** Two-digit GST state code (`regionCode` in tax settings). */
  readonly gstCode: string;
  readonly name: string;
  readonly kind: 'state' | 'ut';
}

/**
 * Mirrors the API's `gst_india` regions (`tax/utils/regime-config.ts`),
 * minus code 28 "Andhra Pradesh (Old)", which no new business can be in.
 */
export const INDIAN_STATES: readonly IndianState[] = [
  { gstCode: '35', name: 'Andaman & Nicobar Islands', kind: 'ut' },
  { gstCode: '37', name: 'Andhra Pradesh', kind: 'state' },
  { gstCode: '12', name: 'Arunachal Pradesh', kind: 'state' },
  { gstCode: '18', name: 'Assam', kind: 'state' },
  { gstCode: '10', name: 'Bihar', kind: 'state' },
  { gstCode: '04', name: 'Chandigarh', kind: 'ut' },
  { gstCode: '22', name: 'Chhattisgarh', kind: 'state' },
  { gstCode: '26', name: 'Dadra & Nagar Haveli and Daman & Diu', kind: 'ut' },
  { gstCode: '07', name: 'Delhi', kind: 'ut' },
  { gstCode: '30', name: 'Goa', kind: 'state' },
  { gstCode: '24', name: 'Gujarat', kind: 'state' },
  { gstCode: '06', name: 'Haryana', kind: 'state' },
  { gstCode: '02', name: 'Himachal Pradesh', kind: 'state' },
  { gstCode: '01', name: 'Jammu & Kashmir', kind: 'ut' },
  { gstCode: '20', name: 'Jharkhand', kind: 'state' },
  { gstCode: '29', name: 'Karnataka', kind: 'state' },
  { gstCode: '32', name: 'Kerala', kind: 'state' },
  { gstCode: '38', name: 'Ladakh', kind: 'ut' },
  { gstCode: '31', name: 'Lakshadweep', kind: 'ut' },
  { gstCode: '23', name: 'Madhya Pradesh', kind: 'state' },
  { gstCode: '27', name: 'Maharashtra', kind: 'state' },
  { gstCode: '14', name: 'Manipur', kind: 'state' },
  { gstCode: '17', name: 'Meghalaya', kind: 'state' },
  { gstCode: '15', name: 'Mizoram', kind: 'state' },
  { gstCode: '13', name: 'Nagaland', kind: 'state' },
  { gstCode: '21', name: 'Odisha', kind: 'state' },
  { gstCode: '34', name: 'Puducherry', kind: 'ut' },
  { gstCode: '03', name: 'Punjab', kind: 'state' },
  { gstCode: '08', name: 'Rajasthan', kind: 'state' },
  { gstCode: '11', name: 'Sikkim', kind: 'state' },
  { gstCode: '33', name: 'Tamil Nadu', kind: 'state' },
  { gstCode: '36', name: 'Telangana', kind: 'state' },
  { gstCode: '16', name: 'Tripura', kind: 'state' },
  { gstCode: '09', name: 'Uttar Pradesh', kind: 'state' },
  { gstCode: '05', name: 'Uttarakhand', kind: 'state' },
  { gstCode: '19', name: 'West Bengal', kind: 'state' },
];

export function findIndianState(
  value: string | null | undefined,
): IndianState | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  return INDIAN_STATES.find(
    (s) => s.gstCode === v || s.name.toLowerCase() === v,
  );
}

/** GSTIN shape (the API validates checksum and state code too, `POST …/tax/validate`). */
export const GSTIN_PATTERN =
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

// ── Tenders (Q66) ───────────────────────────────────────────────────────

/**
 * The one tender vocabulary shared by onboarding, Settings → Payment methods
 * and the POS tender list (PRD 02 ONB-FR-19).
 */
export const PAYMENT_TENDERS = ['cash', 'card', 'upi', 'digital'] as const;
export type PaymentTender = (typeof PAYMENT_TENDERS)[number];

export const PAYMENT_TENDER_LABELS: Readonly<Record<PaymentTender, string>> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  digital: 'Other digital',
};

// ── GST ─────────────────────────────────────────────────────────────────

const FOOD_SERVICE_TYPES: readonly string[] = [
  BUSINESS_TYPES.RESTAURANT,
  BUSINESS_TYPES.CAFE,
  BUSINESS_TYPES.BAR,
  BUSINESS_TYPES.FOOD_TRUCK,
];

/**
 * QA P1-9: SAC 996331, "services provided by restaurants, cafes and similar
 * eating facilities (incl. takeaway and door delivery)". The HSN summary of a
 * food-service business files a line with no HSN/SAC of its own under it.
 */
export const RESTAURANT_SERVICE_SAC = '996331';

/** QA P1-9: the HSN/SAC a line with none is filed under, by business type. */
export function defaultHsnFor(businessType: string | null | undefined): string | null {
  return businessType && FOOD_SERVICE_TYPES.includes(businessType) ? RESTAURANT_SERVICE_SAC : null;
}

/** QA P1-9: what each HSN/SAC the HSN summary knows is (GSTR-1 Table 12). */
export const HSN_DESCRIPTIONS: Readonly<Record<string, string>> = {
  [RESTAURANT_SERVICE_SAC]: 'Restaurant, cafe and takeaway food services',
};

/**
 * CQ-18: the business-level default GST rate by type and subtype, under
 * GST 2.0 (from 22 Sep 2025). Each item may still carry its own rate; this
 * is what a line with none is charged.
 *  - Food service: restaurant service, SAC 996331, 5% without ITC (18% only
 *    in a hotel with a room above Rs 7,500 a day, which the owner sets).
 *  - Salon, spa, gym: beauty, wellness and fitness services, 5% without ITC.
 *  - Clinic: health care by a clinical establishment is exempt (Nil).
 *  - Retail clothing: 5%, the low side of the apparel slab (5% up to
 *    Rs 2,500 a piece, 18% above; Notification 9/2025-CT(Rate)), which the
 *    tax-rule engine applies per sale by HSN. Grocery: most packaged food
 *    is 5% (staples sold loose are Nil per item).
 *  - Electronics, general retail and anything else: the 18% standard slab.
 */
const GST_DEFAULT_BY_TYPE: Readonly<Record<string, number>> = {
  [BUSINESS_TYPES.SALON]: 5,
  [BUSINESS_TYPES.SPA]: 5,
  [BUSINESS_TYPES.GYM]: 5,
  [BUSINESS_TYPES.CLINIC]: 0,
};
const GST_DEFAULT_BY_RETAIL_SUBTYPE: Readonly<Record<string, number>> = {
  clothing: 5,
  grocery: 5,
};

/** Suggested default GST rate for a new business (ONB-FR-21, CQ-18). */
export function suggestedGstRate(businessType: string, subType?: string | null): number {
  if (FOOD_SERVICE_TYPES.includes(businessType)) return 5;
  if (businessType === BUSINESS_TYPES.RETAIL) {
    return GST_DEFAULT_BY_RETAIL_SUBTYPE[subType ?? ''] ?? 18;
  }
  return GST_DEFAULT_BY_TYPE[businessType] ?? 18;
}

/**
 * QA ONB-4: whether a new business of this type starts with item prices
 * including GST (`settings.tax.pricesIncludeTax`). Retail sells at the
 * printed MRP, which is inclusive of all taxes (Legal Metrology (Packaged
 * Commodities) Rules 2011, r.2(m) and r.6(1)(e)); food service prices its menu
 * before GST. Only a new business gets this: an existing one keeps what it
 * stored, and "never stored" still reads as `false` everywhere.
 */
export function defaultPricesIncludeTax(businessType: string | null | undefined): boolean {
  return businessType === BUSINESS_TYPES.RETAIL;
}

// ── Menu templates ──────────────────────────────────────────────────────

export interface MenuTemplateInfo {
  readonly key: string;
  readonly label: string;
  readonly categories: number;
  readonly items: number;
  /** Service-vertical template, hidden while those verticals are deferred. */
  readonly serviceVertical: boolean;
  /** A shop's template (styles with variants); offered to retail only. */
  readonly retail?: boolean;
}

/**
 * Seed templates the API accepts (`POST …/menu/seed-template`), mirroring
 * `apps/api/src/modules/menu/config/menu-templates.ts`. Counts are what the
 * seed creates.
 */
export const MENU_TEMPLATES: readonly MenuTemplateInfo[] = [
  {
    key: 'indian',
    label: 'Indian restaurant',
    categories: 5,
    items: 18,
    serviceVertical: false,
  },
  {
    key: 'italian',
    label: 'Italian restaurant',
    categories: 5,
    items: 17,
    serviceVertical: false,
  },
  {
    key: 'fast-food',
    label: 'Fast food',
    categories: 5,
    items: 18,
    serviceVertical: false,
  },
  {
    key: 'cafe',
    label: 'Cafe',
    categories: 5,
    items: 18,
    serviceVertical: false,
  },
  {
    key: 'bakery',
    label: 'Bakery',
    categories: 5,
    items: 18,
    serviceVertical: false,
  },
  {
    key: 'bar',
    label: 'Bar and lounge',
    categories: 4,
    items: 16,
    serviceVertical: false,
  },
  {
    key: 'salon',
    label: 'Salon and spa',
    categories: 5,
    items: 16,
    serviceVertical: true,
  },
  {
    key: 'gym',
    label: 'Gym and fitness',
    categories: 4,
    items: 13,
    serviceVertical: true,
  },
  // QA ONB-2: retail templates. Their styles get size × colour variants
  // when seeded (the API runs the RX-13 generator per style).
  {
    key: 'apparel',
    label: 'Clothing store',
    categories: 4,
    items: 9,
    serviceVertical: false,
    retail: true,
  },
  {
    key: 'footwear',
    label: 'Footwear store',
    categories: 5,
    items: 8,
    serviceVertical: false,
    retail: true,
  },
  {
    key: 'general-store',
    label: 'General store',
    categories: 4,
    items: 14,
    serviceVertical: false,
    retail: true,
  },
];

const TEMPLATES_BY_TYPE: Readonly<Record<string, readonly string[]>> = {
  restaurant: ['indian', 'italian', 'fast-food'],
  cafe: ['cafe', 'bakery'],
  bar: ['bar'],
  salon: ['salon'],
  gym: ['gym'],
  retail: ['apparel', 'footwear', 'general-store'],
};

/**
 * Templates offered for a type (ONB-FR-14). Mirrors the API's
 * `getTemplatesForBusinessType`, where unmapped types (e.g. `food_truck`)
 * get every template but the retail ones; service-vertical templates are dropped unless
 * `includeServiceVerticals` (restaurant-only launch).
 */
export function menuTemplatesFor(
  businessType: string,
  options: { includeServiceVerticals?: boolean } = {},
): MenuTemplateInfo[] {
  const keys =
    TEMPLATES_BY_TYPE[businessType] ??
    MENU_TEMPLATES.filter((t) => !t.retail).map((t) => t.key);
  return MENU_TEMPLATES.filter(
    (t) =>
      keys.includes(t.key) &&
      (options.includeServiceVerticals || !t.serviceVertical),
  );
}

// ── Wizard steps ────────────────────────────────────────────────────────

export const ONBOARDING_STEP_IDS = [
  'essentials',
  'features',
  'catalog',
  'tables',
  'payment',
  'launch',
] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];

/** Step names at launch (menu vocabulary for every launch type, ONB-FR-13). */
export const ONBOARDING_STEP_LABELS: Readonly<
  Record<OnboardingStepId, string>
> = {
  essentials: 'Essentials',
  features: 'Features',
  catalog: 'Menu',
  tables: 'Tables',
  payment: 'Payments & tax',
  launch: 'Review & launch',
};

export function isOnboardingStepId(value: unknown): value is OnboardingStepId {
  return (
    typeof value === 'string' &&
    (ONBOARDING_STEP_IDS as readonly string[]).includes(value)
  );
}

/** Weekday keys of `settings.businessHours` (API `business-hours.util.ts`). */
export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** `HH:mm`, 24 h (the API's `WALL_CLOCK_TIME_PATTERN`). */
export const WALL_CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** UPI VPA, as the API validates it (`UpdateUpiSettingsDto`). */
export const UPI_VPA_PATTERN = /^[\w.-]+@[\w]+$/;

// ── What the caller may do in the setup wizard (PRD 02 §2, ONB-FR-12) ────

export interface SetupCapabilityContext {
  readonly role: string;
  readonly businessType: string;
  /** RX-08: `warehouse` narrows the features (no tables step). Absent = store. */
  readonly businessKind?: string | null;
  readonly businessStatus: string;
  readonly enabledFeatures: readonly string[];
}

export interface SetupCapabilities {
  editEssentials: boolean;
  editLogo: boolean;
  toggleFeatures: boolean;
  seedCatalog: boolean;
  createTables: boolean;
  savePaymentMethods: boolean;
  saveUpi: boolean;
  saveTax: boolean;
  saveHours: boolean;
  readCredentials: boolean;
}

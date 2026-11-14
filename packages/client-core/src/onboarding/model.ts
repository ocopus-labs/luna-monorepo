/**
 * Business-setup data (PRD 02 §6). Onboarding bodies are the contract's DTOs.
 * A few routes still return undocumented bodies (`GET /business/:id`, the
 * create response, features, usage, tax regimes, UPI, credentials, menu
 * categories); the parsers below read only the fields the wizard uses from
 * those and go away when the API documents them (backend follow-up).
 */

import type { Schema } from '@ocopus/contract';
import {
  fssaiNumberOf,
  FEATURE_TIERS,
  resolveBusinessPalette,
  type BusinessPalette,
  type FeatureTier,
  businessKindOf,
  businessPinMeta,
  storefrontMapPoint,
  type BusinessKind,
  type StoredLocationSource,
} from '@ocopus/domain/browser';

/** Server onboarding state (`OnboardingStateDto`). */
export type OnboardingState = Schema<'OnboardingStateDto'>;
/** `GET/PATCH …/onboarding` (`OnboardingStatusDto`). */
export type OnboardingStatus = Schema<'OnboardingStatusDto'>;
/** `PATCH …/onboarding` body (merged server-side; `complete` is one-way). */
export type OnboardingPatch = Schema<'UpdateOnboardingStateDto'>;
/** An item of `GET /onboarding/incomplete` (`IncompleteOnboardingBusinessDto`). */
export type IncompleteOnboarding = Schema<'IncompleteOnboardingBusinessDto'>;

export interface BusinessAddress {
  readonly street: string;
  readonly city: string;
  readonly state: string;
  readonly postalCode: string;
  readonly country: string;
  /** MAP-3: the pin (`address.coordinates`), or null. */
  readonly pin: { readonly lat: number; readonly lng: number } | null;
  /** MAP-3: how the pin was set (`locationSource`); null = unknown or no pin. */
  readonly source: StoredLocationSource | null;
  readonly accuracyM: number | null;
}

export interface DayHours {
  readonly open: string;
  readonly close: string;
  readonly isClosed?: boolean;
}

export interface BusinessRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  /** RX-08: `store` or `warehouse`; an older payload without it is a store. */
  readonly businessKind: BusinessKind;
  readonly subType: string | null;
  /** CQ-16: the 14-digit FSSAI number (`businessInfo.fssaiNumber`); '' when none. */
  readonly fssaiNumber: string;
  readonly status: string;
  readonly logo: string | null;
  readonly description: string | null;
  readonly address: BusinessAddress;
  readonly phone: string;
  readonly email: string;
  readonly timezone: string;
  readonly currency: string;
  readonly enabledFeatures: readonly string[];
  readonly franchiseId: string | null;
  readonly businessHours: Readonly<Record<string, DayHours>> | null;
  readonly paymentMethods: readonly string[] | null;
  /**
   * `settings.serviceCharge` in percent. `undefined` = the API doesn't
   * return it (before BE-05); `null` = not decided; `0` is a decision.
   */
  readonly serviceCharge: number | null | undefined;
  /** The owner's palette (`settings.palette`); `luna` when unset. */
  readonly palette: BusinessPalette;
  readonly onboardingCompletedAt: string | null;
  readonly createdAt: string | null;
}

export interface FeatureOption {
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

export interface BusinessFeatures {
  readonly enabledFeatures: readonly string[];
  readonly coreFeatures: readonly string[];
  /** Already filtered by the owner's tier: features above it are absent. */
  readonly availableFeatures: readonly FeatureOption[];
  readonly extraSlots: number;
  readonly extraSlotsUsed: number;
  readonly extraSlotsRemaining: number;
  readonly tier: FeatureTier;
  readonly businessType: string;
  readonly graceActive: boolean;
}

export interface TaxRegimeInfo {
  readonly id: string;
  readonly name: string;
  readonly registrationLabel: string;
  readonly standardRates: readonly number[];
  readonly regions: Readonly<Record<string, string>>;
}

export interface GstConfig {
  compositionScheme?: boolean;
  placeOfSupply?: string;
  eInvoiceEnabled?: boolean;
}

export interface TaxSettings {
  readonly enabled: boolean;
  readonly regime: string;
  readonly registrationNumber: string;
  readonly regionCode: string;
  readonly regionName: string;
  readonly defaultTaxRate: number;
  /**
   * TAX-2: item prices include the tax (MRP). Present only when the business
   * has stored a choice; absent means never chosen (setup suggests one).
   */
  readonly pricesIncludeTax?: boolean;
  readonly gstConfig: GstConfig;
}

export interface UpiSettings {
  readonly enabled: boolean;
  readonly vpa: string;
  readonly merchantName: string;
}

export interface PaymentCredential {
  readonly provider: string;
  readonly enabled: boolean;
  readonly hasSecretKey: boolean;
  readonly hasWebhookSecret: boolean;
  readonly source: 'business' | 'none';
}

export interface MenuCategory {
  readonly id: string;
  readonly name: string;
}

export interface FranchiseSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly userRole: string;
}

// ── parsing helpers ───────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const boolMap = (v: unknown): Record<string, boolean> =>
  isRecord(v)
    ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'boolean')) as Record<
        string,
        boolean
      >)
    : {};
const strMap = (v: unknown): Record<string, string> =>
  isRecord(v)
    ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<
        string,
        string
      >)
    : {};
const tier = (v: unknown): FeatureTier =>
  typeof v === 'string' && (FEATURE_TIERS as readonly string[]).includes(v)
    ? (v as FeatureTier)
    : 'FREE';

function parseHours(raw: unknown): Record<string, DayHours> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, DayHours> = {};
  for (const [day, v] of Object.entries(raw)) {
    if (!isRecord(v)) continue;
    out[day] = {
      open: str(v.open),
      close: str(v.close),
      ...(typeof v.isClosed === 'boolean' ? { isClosed: v.isClosed } : {}),
    };
  }
  return out;
}

function parseServiceCharge(settings: Record<string, unknown>): number | null | undefined {
  if (!('serviceCharge' in settings)) return undefined;
  const v = settings.serviceCharge;
  if (v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (isRecord(v) && typeof v.value === 'number') return v.value;
  return null;
}

export function parseBusinessRecord(raw: unknown): BusinessRecord {
  const wrapper = isRecord(raw) && isRecord(raw.business) ? raw.business : raw;
  if (!isRecord(wrapper) || typeof wrapper.id !== 'string') {
    throw new TypeError('Business: missing id');
  }
  const b = wrapper;
  const address = isRecord(b.address) ? b.address : {};
  const contact = isRecord(b.contact) ? b.contact : {};
  const settings = isRecord(b.settings) ? b.settings : {};
  const info = isRecord(b.businessInfo) ? b.businessInfo : {};
  return {
    id: b.id as string,
    name: str(b.name),
    slug: str(b.slug),
    type: str(b.type, 'restaurant'),
    businessKind: businessKindOf(b.businessKind),
    subType: strOrNull(info.subType),
    fssaiNumber: fssaiNumberOf(info) ?? '',
    status: str(b.status, 'active'),
    logo: strOrNull(b.logo),
    description: strOrNull(b.description),
    address: {
      street: str(address.street),
      city: str(address.city),
      state: str(address.state),
      postalCode: str(address.postalCode),
      country: str(address.country),
      pin: storefrontMapPoint(address),
      ...businessPinMeta(b),
    },
    phone: str(contact.phone),
    email: str(contact.email),
    timezone: str(b.timezone, str(settings.timezone, 'Asia/Kolkata')),
    currency: str(b.currency, str(settings.currency, 'INR')),
    enabledFeatures: strings(b.enabledFeatures),
    franchiseId: strOrNull(b.franchiseId),
    businessHours: parseHours(settings.businessHours),
    paymentMethods: Array.isArray(settings.paymentMethods)
      ? strings(settings.paymentMethods)
      : null,
    serviceCharge: parseServiceCharge(settings),
    palette: resolveBusinessPalette(settings.palette),
    onboardingCompletedAt: strOrNull(b.onboardingCompletedAt),
    createdAt: strOrNull(b.createdAt),
  };
}

export function parseBusinessFeatures(raw: unknown): BusinessFeatures {
  const r = isRecord(raw) ? raw : {};
  const available = Array.isArray(r.availableFeatures) ? r.availableFeatures : [];
  return {
    enabledFeatures: strings(r.enabledFeatures),
    coreFeatures: strings(r.coreFeatures),
    availableFeatures: available.flatMap((f) =>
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
    extraSlotsRemaining: num(r.extraSlotsRemaining),
    tier: tier(r.tier),
    businessType: str(r.businessType),
    graceActive: r.graceActive === true,
  };
}

export function parseTaxRegimes(raw: unknown): TaxRegimeInfo[] {
  const list = isRecord(raw) && Array.isArray(raw.regimes) ? raw.regimes : [];
  return list.flatMap((r) =>
    isRecord(r) && typeof r.id === 'string'
      ? [
          {
            id: r.id,
            name: str(r.name, r.id),
            registrationLabel: str(r.registrationLabel, 'Registration number'),
            standardRates: Array.isArray(r.standardRates)
              ? r.standardRates.filter((n): n is number => typeof n === 'number')
              : [],
            regions: strMap(r.regions),
          },
        ]
      : [],
  );
}

export function parseTaxSettings(raw: unknown): TaxSettings {
  const s = isRecord(raw) && isRecord(raw.settings) ? raw.settings : {};
  const gst = isRecord(s.gstConfig) ? s.gstConfig : {};
  return {
    enabled: s.enabled === true,
    regime: str(s.regime, 'custom'),
    registrationNumber: str(s.registrationNumber),
    regionCode: str(s.regionCode),
    regionName: str(s.regionName),
    defaultTaxRate: num(s.defaultTaxRate),
    ...(typeof s.pricesIncludeTax === 'boolean' ? { pricesIncludeTax: s.pricesIncludeTax } : {}),
    gstConfig: {
      ...(typeof gst.compositionScheme === 'boolean'
        ? { compositionScheme: gst.compositionScheme }
        : {}),
      ...(typeof gst.placeOfSupply === 'string' ? { placeOfSupply: gst.placeOfSupply } : {}),
      ...(typeof gst.eInvoiceEnabled === 'boolean' ? { eInvoiceEnabled: gst.eInvoiceEnabled } : {}),
    },
  };
}

export function parseUpiSettings(raw: unknown): UpiSettings {
  const s = isRecord(raw) && isRecord(raw.settings) ? raw.settings : {};
  return { enabled: s.enabled === true, vpa: str(s.vpa), merchantName: str(s.merchantName) };
}

export function parsePaymentCredentials(raw: unknown): PaymentCredential[] {
  const list = isRecord(raw) && Array.isArray(raw.credentials) ? raw.credentials : [];
  return list.flatMap((c) =>
    isRecord(c) && typeof c.provider === 'string'
      ? [
          {
            provider: c.provider,
            enabled: c.enabled === true,
            hasSecretKey: c.hasSecretKey === true,
            hasWebhookSecret: c.hasWebhookSecret === true,
            source: c.source === 'business' ? ('business' as const) : ('none' as const),
          },
        ]
      : [],
  );
}

export function parseMenuCategories(raw: unknown): MenuCategory[] {
  const list = isRecord(raw) && Array.isArray(raw.categories) ? raw.categories : [];
  return list.flatMap((c) =>
    isRecord(c) && typeof c.id === 'string' ? [{ id: c.id, name: str(c.name) }] : [],
  );
}

export function parseFranchises(raw: unknown): FranchiseSummary[] {
  const list = isRecord(raw) && Array.isArray(raw.franchises) ? raw.franchises : [];
  return list.flatMap((f) =>
    isRecord(f) && typeof f.id === 'string'
      ? [
          {
            id: f.id,
            name: str(f.name),
            slug: str(f.slug),
            status: str(f.status, 'active'),
            userRole: str(f.userRole),
          },
        ]
      : [],
  );
}

/** `{ itemsCreated, categoriesCreated }` from seed/import. */
export function parseCatalogResult(raw: unknown): { items: number; categories: number } {
  const r = isRecord(raw) ? raw : {};
  return { items: num(r.itemsCreated), categories: num(r.categoriesCreated) };
}

/** `{ tables: [...] }` from bulk create. */
export function parseTablesResult(raw: unknown): { created: number } {
  const r = isRecord(raw) ? raw : {};
  return { created: Array.isArray(r.tables) ? r.tables.length : 0 };
}

export function parseEffectiveConsent(raw: unknown): Record<string, boolean> {
  return isRecord(raw) ? boolMap(raw.effective) : {};
}

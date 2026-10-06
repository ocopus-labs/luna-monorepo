/**
 * Business-setup data as the API returns it (PRD 02 §6). The API has no
 * response DTOs for these routes yet, so the contract types the bodies as
 * `unknown`; the parsers below read only the fields the wizard uses and
 * check them at runtime. They go away when the API documents responses
 * (backend follow-up, listed in the PR).
 */

import { paletteOf, type BusinessPalette } from '../business/palette';

export interface OnboardingState {
  readonly currentStepId?: string;
  readonly furthestStepId?: string;
  readonly skippedStepIds?: readonly string[];
  readonly completed?: Readonly<Record<string, boolean>>;
  readonly summaries?: Readonly<Record<string, string>>;
  readonly selectedFeatures?: readonly string[];
}

export interface OnboardingStatus {
  readonly state: OnboardingState;
  readonly completedAt: string | null;
  readonly isComplete: boolean;
}

/** `PATCH …/onboarding` body (merged server-side; `complete` is one-way). */
export interface OnboardingPatch {
  currentStepId?: string;
  furthestStepId?: string;
  skippedStepIds?: string[];
  completed?: Record<string, boolean>;
  summaries?: Record<string, string>;
  selectedFeatures?: string[];
  complete?: boolean;
}

export interface IncompleteOnboarding {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  readonly state: OnboardingState;
}

export interface BusinessAddress {
  readonly street: string;
  readonly city: string;
  readonly state: string;
  readonly postalCode: string;
  readonly country: string;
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
  readonly subType: string | null;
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
  /** The owner's palette (`settings.palette`, PR #45); default when absent. */
  readonly palette: BusinessPalette;
  readonly onboardingCompletedAt: string | null;
  readonly createdAt: string | null;
}

export interface FeatureOption {
  readonly slug: string;
  readonly label: string;
  readonly description: string;
  readonly minimumTier: 'FREE' | 'PRO' | 'ENTERPRISE';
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
  readonly tier: 'FREE' | 'PRO' | 'ENTERPRISE';
  readonly businessType: string;
  readonly graceActive: boolean;
}

export interface SubscriptionUsage {
  readonly locationsCount: number;
  /** `-1` = unlimited. */
  readonly locationLimit: number;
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
  readonly source: 'business' | 'platform' | 'none';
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
const tier = (v: unknown): 'FREE' | 'PRO' | 'ENTERPRISE' =>
  v === 'PRO' || v === 'ENTERPRISE' ? v : 'FREE';

export function parseOnboardingState(raw: unknown): OnboardingState {
  if (!isRecord(raw)) return {};
  return {
    ...(typeof raw.currentStepId === 'string' ? { currentStepId: raw.currentStepId } : {}),
    ...(typeof raw.furthestStepId === 'string' ? { furthestStepId: raw.furthestStepId } : {}),
    ...(Array.isArray(raw.skippedStepIds) ? { skippedStepIds: strings(raw.skippedStepIds) } : {}),
    ...(isRecord(raw.completed) ? { completed: boolMap(raw.completed) } : {}),
    ...(isRecord(raw.summaries) ? { summaries: strMap(raw.summaries) } : {}),
    ...(Array.isArray(raw.selectedFeatures)
      ? { selectedFeatures: strings(raw.selectedFeatures) }
      : {}),
  };
}

export function parseOnboardingStatus(raw: unknown): OnboardingStatus {
  const r = isRecord(raw) ? raw : {};
  return {
    state: parseOnboardingState(r.state),
    completedAt: strOrNull(r.completedAt),
    isComplete: r.isComplete === true,
  };
}

export function parseIncompleteOnboarding(raw: unknown): IncompleteOnboarding[] {
  const list = isRecord(raw) && Array.isArray(raw.businesses) ? raw.businesses : [];
  return list.flatMap((b) =>
    isRecord(b) && typeof b.id === 'string'
      ? [
          {
            id: b.id,
            name: str(b.name, 'Untitled business'),
            slug: str(b.slug),
            type: str(b.type, 'restaurant'),
            state: parseOnboardingState(b.state),
          },
        ]
      : [],
  );
}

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
    subType: strOrNull(info.subType),
    status: str(b.status, 'active'),
    logo: strOrNull(b.logo),
    description: strOrNull(b.description),
    address: {
      street: str(address.street),
      city: str(address.city),
      state: str(address.state),
      postalCode: str(address.postalCode),
      country: str(address.country),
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
    palette: paletteOf(b),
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

export function parseUsage(raw: unknown): SubscriptionUsage {
  const usage = isRecord(raw) && isRecord(raw.usage) ? raw.usage : {};
  return {
    locationsCount: num(usage.locationsCount),
    locationLimit: num(usage.locationLimit, -1),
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
            source:
              c.source === 'business' || c.source === 'platform' ? c.source : ('none' as const),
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

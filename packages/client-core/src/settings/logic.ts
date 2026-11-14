import {
  DEFAULT_FINANCIAL_YEAR_START,
  DEFAULT_INVOICE_PREFIX,
  GATEWAY_KEY_PREFIXES,
  LAUNCH_CONFIG,
  WALL_CLOCK_TIME_PATTERN,
  WEEKDAYS,
  compactInvoicePrefix,
  financialYearAt,
  invoiceNumberFor,
  invoicePrefixNeedsChange,
  type BusinessGateway,
  type InvoiceNumberFormat,
  type Vertical,
} from '@ocopus/domain/browser';
import type { PaymentsReadinessView, TaxSettingsView } from './model';

/**
 * Settings decisions that several screens share and that must agree with the
 * server: the rate in effect (SET-FR-23), the launch essentials (SET-FR-67),
 * gateway key checks (SET-FR-21) and the invoice-number example (SET-FR-26).
 * No tax arithmetic: the server prices every order.
 */

// ── Rate in effect ──────────────────────────────────────────────────────

const REGIME_NAMES: Record<string, string> = {
  gst_india: 'GST India',
  vat_eu: 'EU VAT',
  vat_uk: 'UK VAT',
  sales_tax_us: 'US sales tax',
  custom: 'Custom tax',
};

export type RateInEffect =
  | {
      readonly kind: 'regime';
      readonly regime: string;
      readonly rate: number;
      readonly label: string;
    }
  | { readonly kind: 'flat'; readonly rate: number; readonly label: string }
  | { readonly kind: 'none'; readonly label: string };

/**
 * The rate the server charges (FIX-LOG 2026-10-06, one tax-rate source): an
 * enabled regime wins over the flat `settings.taxRate`; items with their own
 * rate keep it either way.
 */
export function rateInEffect(
  tax: Pick<TaxSettingsView, 'enabled' | 'regime' | 'defaultTaxRate'> | null,
  flatTaxRate: string | number | null | undefined,
): RateInEffect {
  if (tax?.enabled && tax.regime && tax.regime !== 'custom') {
    const name = REGIME_NAMES[tax.regime] ?? tax.regime;
    return {
      kind: 'regime',
      regime: tax.regime,
      rate: tax.defaultTaxRate,
      label: `${name}: default ${formatRate(tax.defaultTaxRate)} (items with their own rate keep it)`,
    };
  }
  const flat = Number(flatTaxRate ?? 0);
  if (Number.isFinite(flat) && flat > 0) {
    return { kind: 'flat', rate: flat, label: `Flat rate ${formatRate(flat)}` };
  }
  return { kind: 'none', label: 'No tax charged' };
}

export function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate : Number(rate.toFixed(2))}%`;
}

/** Regimes the picker may offer: the API's list ∩ the launch list (`gst_india`). */
export function offeredRegimes<T extends { id: string }>(regimes: readonly T[]): T[] {
  const launch = LAUNCH_CONFIG.launchTaxRegimes as readonly string[];
  return regimes.filter((r) => launch.includes(r.id));
}

/** A stored regime that the picker can't offer: blocks Save (SET-FR-25). */
export function unknownRegime(tax: Pick<TaxSettingsView, 'enabled' | 'regime'>): string | null {
  if (!tax.enabled || tax.regime === 'custom' || !tax.regime) return null;
  return (LAUNCH_CONFIG.launchTaxRegimes as readonly string[]).includes(tax.regime)
    ? null
    : tax.regime;
}

/**
 * The first invoice number of the current financial year, in the business
 * time zone (SET-FR-26), shaped by the same rule the API allocates with
 * (`@ocopus/domain` `invoiceNumberFor`, OFF-00): `INV/2026-27/0001` while FY
 * 2026-27 numbers fit 16 characters, `INV2728/000001` from FY 2027-28.
 */
export function invoiceExample(
  prefix: string,
  fyStartMonth: number,
  timeZone: string,
  now: Date = new Date(),
): string {
  return invoiceNumberPreview(prefix, fyStartMonth, timeZone, now).thisYear;
}

export interface InvoiceNumberPreview {
  /** The FY label in the business zone, e.g. `2026-27`. */
  readonly financialYear: string;
  /** Number 1 of this FY. */
  readonly thisYear: string;
  readonly format: InvoiceNumberFormat;
  /** Number 1 of next FY when the shape changes then (legacy → compact). */
  readonly nextYear: string | null;
  /** The FY label `nextYear` belongs to. */
  readonly nextFinancialYear: string;
  /**
   * The 4-character prefix numbers use when the entered one can't be used
   * as is (longer than 4, or not only letters and digits); else null.
   */
  readonly derivedPrefix: string | null;
}

/** What Settings › Tax shows about invoice numbering (OFF-00). */
export function invoiceNumberPreview(
  prefix: string,
  fyStartMonth: number,
  timeZone: string,
  now: Date = new Date(),
): InvoiceNumberPreview {
  const start = Math.min(12, Math.max(1, Math.round(fyStartMonth || DEFAULT_FINANCIAL_YEAR_START)));
  const value = prefix || DEFAULT_INVOICE_PREFIX;
  const financialYear = financialYearAt(start, now, timeZone);
  const current = invoiceNumberFor({
    prefix: value,
    financialYear,
    financialYearStart: start,
    sequence: 1,
  });
  const nextFinancialYear = followingFinancialYear(financialYear);
  const next = invoiceNumberFor({
    prefix: value,
    financialYear: nextFinancialYear,
    financialYearStart: start,
    sequence: 1,
  });
  return {
    financialYear,
    thisYear: current.number,
    format: current.format,
    nextYear: next.format !== current.format ? next.number : null,
    nextFinancialYear,
    derivedPrefix: invoicePrefixNeedsChange(value) ? compactInvoicePrefix(value) : null,
  };
}

/** `2026-27` → `2027-28`, `2026` → `2027`. */
function followingFinancialYear(label: string): string {
  const first = Number(label.slice(0, 4)) + 1;
  return label.length === 4 ? String(first) : `${first}-${String(first + 1).slice(-2)}`;
}

// ── Launch essentials ───────────────────────────────────────────────────

export type EssentialId = 'gateway' | 'tax' | 'hours' | 'serviceCharge' | 'onlineStore' | 'fssai';

export interface Essential {
  readonly id: EssentialId;
  readonly label: string;
  readonly ready: boolean;
  /** One line under the label: why it is or isn't ready. */
  readonly detail: string;
  /**
   * CQ-17b: a choice, not a launch essential (a gateway, hours, a service
   * charge, the online store: setup says none of them block selling). It
   * is never counted in "N of M" and never marked as needing attention.
   */
  readonly optional: boolean;
}

export interface EssentialsInput {
  readonly readiness?: PaymentsReadinessView | null;
  readonly tax?: Pick<TaxSettingsView, 'enabled' | 'regime' | 'defaultTaxRate'> | null;
  readonly businessHours?: Readonly<
    Record<string, { open: string; close: string; isClosed: boolean }>
  > | null;
  /** `undefined` = the caller can't see it; `null` = never decided. */
  readonly serviceCharge?: number | null;
  /** `undefined` = the store feature is off or the caller can't see it. */
  readonly onlineStoreEnabled?: boolean;
  /**
   * CQ-16: the FSSAI number saved ('' = none). `undefined` = not a food
   * business (or the caller can't see it): the essential is left out.
   */
  readonly fssaiNumber?: string;
  /**
   * CQ-17b: whose essentials. A service charge is a restaurant's choice, so
   * a shop or a salon isn't asked about it. Absent = restaurant.
   */
  readonly vertical?: Vertical;
}

/**
 * "N of M launch essentials" (SET-FR-67), derived from data on every load and
 * never stored. An essential the caller can't see (input `undefined`) is left
 * out of M.
 */
/**
 * CQ-16: FSSAI order of 8 June 2021, the number on every food bill. A
 * reminder, never a block on selling.
 */
function fssaiEssential(fssaiNumber: string | undefined): Essential[] {
  if (fssaiNumber === undefined) return [];
  const saved = fssaiNumber !== '';
  return [
    {
      id: 'fssai',
      label: 'FSSAI licence',
      ready: saved,
      detail: saved ? `Printed on bills (${fssaiNumber})` : 'Not on your bills yet',
      optional: false,
    },
  ];
}

function gatewayEssential(r: PaymentsReadinessView | null | undefined): Essential[] {
  if (r === undefined || r === null) return [];
  return [
    {
      id: 'gateway',
      label: 'Payment gateway',
      ready: r.ready,
      detail: r.ready
        ? `${r.activeProvider === 'stripe' ? 'Stripe' : 'Razorpay'} is ready`
        : readinessSentence(r.status),
      optional: true,
    },
  ];
}

function taxEssential(t: EssentialsInput['tax']): Essential[] {
  if (t === undefined || t === null) return [];
  const configured = !t.enabled || (!!t.regime && t.regime !== 'custom');
  let detail = 'Choose GST';
  if (!t.enabled) detail = 'Not collecting tax';
  else if (configured) detail = `GST, default ${formatRate(t.defaultTaxRate)}`;
  return [{ id: 'tax', label: 'Tax', ready: configured, detail, optional: false }];
}

function hoursEssential(hours: EssentialsInput['businessHours']): Essential[] {
  if (hours === undefined) return [];
  const open = countOpenDays(hours);
  let detail = `Open ${open} days a week`;
  if (open === 0) detail = 'Not set yet';
  else if (open === 7) detail = 'Open every day';
  return [{ id: 'hours', label: 'Opening hours', ready: open > 0, detail, optional: true }];
}

/** A restaurant's choice only (CQ-17b): a shop or a salon isn't asked. */
function serviceChargeEssential(input: EssentialsInput): Essential[] {
  const charge = input.serviceCharge;
  if (charge === undefined || (input.vertical ?? 'restaurant') !== 'restaurant') return [];
  let detail = `${formatRate(charge ?? 0)} on dine-in bills`;
  if (charge === null) detail = 'Not decided yet';
  else if (charge === 0) detail = 'No service charge';
  return [
    {
      id: 'serviceCharge',
      label: 'Service charge',
      ready: charge !== null,
      detail,
      optional: true,
    },
  ];
}

function onlineStoreEssential(enabled: boolean | undefined): Essential[] {
  if (enabled === undefined) return [];
  return [
    {
      id: 'onlineStore',
      label: 'Online store',
      ready: enabled,
      detail: enabled ? 'Taking orders' : 'Switched off',
      optional: true,
    },
  ];
}

export function launchEssentials(input: EssentialsInput): Essential[] {
  return [
    ...gatewayEssential(input.readiness),
    ...taxEssential(input.tax),
    ...hoursEssential(input.businessHours),
    ...serviceChargeEssential(input),
    ...fssaiEssential(input.fssaiNumber),
    ...onlineStoreEssential(input.onlineStoreEnabled),
  ];
}

export function countOpenDays(
  hours: Readonly<Record<string, { open: string; close: string; isClosed: boolean }>> | null,
): number {
  if (!hours) return 0;
  return WEEKDAYS.filter((d) => {
    const day = hours[d] ?? hours[d.toLowerCase()];
    return (
      !!day &&
      !day.isClosed &&
      WALL_CLOCK_TIME_PATTERN.test(day.open) &&
      WALL_CLOCK_TIME_PATTERN.test(day.close) &&
      day.open !== day.close
    );
  }).length;
}

/** One sentence for a readiness status, shown wherever the gateway matters. */
export function readinessSentence(status: PaymentsReadinessView['status']): string {
  switch (status) {
    case 'ready':
      return 'Online payments are ready';
    case 'webhook_secret_missing':
      return "Webhook secret missing, so payments won't be confirmed";
    case 'secret_missing':
      return 'Secret key missing';
    case 'disabled':
      return 'Gateway is switched off';
    case 'test_mode':
      return "Test keys only: real payments won't be taken";
    default:
      return 'No payment gateway connected';
  }
}

// ── Gateway keys ────────────────────────────────────────────────────────

export type KeyField = 'publishableKey' | 'secretKey' | 'webhookSecret' | 'keyId';

export type KeyCheck =
  | { readonly kind: 'ok' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'mode'; readonly keyMode: 'test' | 'live'; readonly message: string };

/**
 * Check one pasted key (SET-FR-21): a prefix for another field or provider is
 * an error; a key for the other mode says which mode it is (the server takes
 * the mode from the key and refuses a mismatch, `CREDENTIAL_MODE_MISMATCH`).
 */
export function checkGatewayKey(
  provider: BusinessGateway,
  field: KeyField,
  value: string,
  mode: 'test' | 'live',
): KeyCheck {
  const v = value.trim();
  if (!v) return { kind: 'ok' };
  const rules = (
    GATEWAY_KEY_PREFIXES as Record<
      string,
      Record<string, { test: readonly string[]; live: readonly string[] }>
    >
  )[provider]?.[field];
  if (!rules) return { kind: 'ok' };
  const isTest = rules.test.some((p) => v.startsWith(p));
  const isLive = rules.live.some((p) => v.startsWith(p));
  if (!isTest && !isLive) {
    const all = [...new Set([...rules.test, ...rules.live])];
    return { kind: 'error', message: `This should start with ${all.join(' or ')}.` };
  }
  // Webhook secrets share one prefix across modes.
  if (isTest && isLive) return { kind: 'ok' };
  const keyMode = isLive ? 'live' : 'test';
  if (keyMode !== mode) {
    return {
      kind: 'mode',
      keyMode,
      message: `This is a ${keyMode} key. Switch the mode to ${keyMode === 'live' ? 'Live' : 'Test'} to save it.`,
    };
  }
  return { kind: 'ok' };
}

/** `${PUBLIC_BACKEND_URL}/webhook/<provider>/<businessId>`, one slash (edge case 12). */
export function webhookUrl(
  backendOrigin: string,
  provider: BusinessGateway,
  businessId: string,
): string {
  return `${backendOrigin.replace(/\/+$/, '')}/webhook/${provider}/${businessId}`;
}

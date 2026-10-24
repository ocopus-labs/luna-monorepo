import { unwrap, type Schema } from '@ocopus/contract';
import type { AccountingProviderId } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { PolicyClient } from '../http/clients';
import { uiDateLocale } from '../format/date';
import { addDays, monthEnd, monthStart, type Period } from './period';

/**
 * Finance phase C: GST and exports (PRD 13, finance-brief §5.4, §5.5). Every
 * figure is the server's GST return; the web never sums money. CSV and file
 * downloads are same-origin paths the page links to (the API sets the name).
 */

export type GstSummary = Schema<'GstSummaryDto'>;
export type GstFigures = Schema<'GstFiguresDto'>;
export type GstSupplyBucket = Schema<'GstSupplyBucketDto'>;
export type GstRateSlab = Schema<'GstRateSlabDto'>;
export type GstHsnRow = Schema<'GstHsnRowDto'>;
export type GstCreditNote = Schema<'GstCreditNoteRowDto'>;
export type AccountingExport = Schema<'AccountingExportDto'>;
export type AccountingExportList = Schema<'AccountingExportListResponseDto'>;
/** TAX-3: B2B invoices waiting for an IRN, near or past the portal's limit. */
export type EinvoiceDeadlines = Schema<'EinvoiceDeadlineSummaryDto'>;
export type EinvoiceDeadlineInvoice = Schema<'EinvoiceDeadlineInvoiceDto'>;

/** Query keys under `biz:<id>:finance…`, released with the business. */
export const taxKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance', 'tax'] as const,
  gst: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'finance', 'tax', 'gst', from, to] as const,
  einvoiceDeadlines: (businessId: string) =>
    ['biz', businessId, 'finance', 'tax', 'einvoice-deadlines'] as const,
  accounting: (businessId: string) => ['biz', businessId, 'finance', 'exports'] as const,
  accountingList: (businessId: string, offset: number) =>
    ['biz', businessId, 'finance', 'exports', 'accounting', offset] as const,
} as const;

export async function fetchGstSummary(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<GstSummary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/gst-summary', {
      params: { path: { businessId }, query: { from, to } },
    }),
  );
  return res.summary;
}

/** TAX-3: the e-invoice deadline badge and list (MANAGER+, ACCOUNTANT). */
export async function fetchEinvoiceDeadlines(
  client: PolicyClient,
  businessId: string,
): Promise<EinvoiceDeadlines> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/einvoice/deadlines', {
      params: { path: { businessId } },
    }),
  );
  return res.deadlines;
}

/** TAX-3: record the IRN the e-invoice portal issued (clears its alert). */
export async function recordEinvoiceIrn(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  body: { irn: string; ackNo?: string },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/einvoice/irn/{orderId}', {
      params: { path: { businessId, orderId } },
      body,
    }),
  );
}

/** An IRN as the portal shows it: 64 hexadecimal characters. */
export function isIrn(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value.trim());
}

/** Same-origin path of the tax return as CSV (MANAGER+, ACCOUNTANT). */
export function taxReturnExportPath(businessId: string, from: string, to: string): string {
  const q = new URLSearchParams({ from, to, format: 'csv' });
  return `/api/v1/business/${encodeURIComponent(businessId)}/tax/export?${q.toString()}`;
}

export async function fetchAccountingExports(
  client: PolicyClient,
  businessId: string,
  offset = 0,
  limit = 10,
): Promise<AccountingExportList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/accounting/exports', {
      params: {
        path: { businessId },
        query: { limit: String(limit), offset: String(offset) },
      },
    }),
  );
}

export async function createAccountingExport(
  client: PolicyClient,
  businessId: string,
  input: { provider: AccountingProviderId; from: string; to: string },
): Promise<AccountingExport> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/accounting/export', {
      params: { path: { businessId } },
      body: { provider: input.provider, startDate: input.from, endDate: input.to },
    }),
  );
  return res.export;
}

/** Same-origin path of an accounting export file (downloadable again, BE-FIN-19). */
export function accountingDownloadPath(businessId: string, exportId: string): string {
  return `/api/v1/business/${encodeURIComponent(businessId)}/accounting/exports/${encodeURIComponent(exportId)}/download`;
}

// ── Filing periods (D14; financial year from tax settings) ─────────────

export type FilingPreset =
  'last_month' | 'this_month' | 'this_quarter' | 'last_quarter' | 'this_fy';

/** `label` is a getter: each read is in the current UI language. */
export const FILING_PRESETS: readonly { id: FilingPreset; readonly label: string }[] = [
  {
    id: 'last_month',
    get label() {
      return m.finance_cc_preset_last_month();
    },
  },
  {
    id: 'this_month',
    get label() {
      return m.finance_cc_preset_this_month();
    },
  },
  {
    id: 'this_quarter',
    get label() {
      return m.finance_cc_filing_this_quarter();
    },
  },
  {
    id: 'last_quarter',
    get label() {
      return m.finance_cc_filing_last_quarter();
    },
  },
  {
    id: 'this_fy',
    get label() {
      return m.finance_cc_filing_this_fy();
    },
  },
];

const toDate = (key: string) => new Date(`${key}T00:00:00Z`);
const toKey = (d: Date) => d.toISOString().slice(0, 10);

function shiftMonths(key: string, months: number): string {
  const d = toDate(monthStart(key));
  d.setUTCMonth(d.getUTCMonth() + months);
  return toKey(d);
}

/**
 * First day of the financial quarter containing `key`. Quarters follow the
 * financial year: with an April start, Q1 is April–June.
 */
export function quarterStart(key: string, fyStartMonth: number): string {
  const month = Number(key.slice(5, 7));
  const offset = (((month - fyStartMonth) % 3) + 3) % 3;
  return shiftMonths(key, -offset);
}

/** First day of the financial year containing `key`. */
export function financialYearStart(key: string, fyStartMonth: number): string {
  const month = Number(key.slice(5, 7));
  const offset = (((month - fyStartMonth) % 12) + 12) % 12;
  return shiftMonths(key, -offset);
}

/** "FY 2026–27" (or "FY 2026" for a calendar financial year). */
export function financialYearLabel(key: string, fyStartMonth: number): string {
  const start = financialYearStart(key, fyStartMonth);
  const y = Number(start.slice(0, 4));
  return fyStartMonth === 1 ? `FY ${y}` : `FY ${y}–${String(y + 1).slice(2)}`;
}

/** A filing preset as a period, never past `today` (business zone). */
export function filingPeriod(preset: FilingPreset, today: string, fyStartMonth: number): Period {
  const clamp = (to: string) => (to > today ? today : to);
  switch (preset) {
    case 'this_month':
      return { from: monthStart(today), to: today, preset: 'custom' };
    case 'last_month': {
      const from = shiftMonths(today, -1);
      return { from, to: monthEnd(from), preset: 'custom' };
    }
    case 'this_quarter': {
      const from = quarterStart(today, fyStartMonth);
      return { from, to: clamp(monthEnd(shiftMonths(from, 2))), preset: 'custom' };
    }
    case 'last_quarter': {
      const from = shiftMonths(quarterStart(today, fyStartMonth), -3);
      return { from, to: monthEnd(shiftMonths(from, 2)), preset: 'custom' };
    }
    case 'this_fy': {
      const from = financialYearStart(today, fyStartMonth);
      return { from, to: clamp(addDays(shiftMonths(from, 12), -1)), preset: 'custom' };
    }
  }
}

/** Which filing preset a range is, or `null`. */
export function classifyFiling(
  from: string,
  to: string,
  today: string,
  fyStartMonth: number,
): FilingPreset | null {
  for (const p of FILING_PRESETS) {
    const r = filingPeriod(p.id, today, fyStartMonth);
    if (r.from === from && r.to === to) return p.id;
  }
  return null;
}

/** "October 2026" for a month key `2026-10`. */
export function monthName(month: string, withYear = true): string {
  return new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: 'UTC',
    month: 'long',
    ...(withYear ? { year: 'numeric' } : {}),
  }).format(toDate(`${month}-01`));
}

/** `2026-10` → `2026-09` (n = −1). */
export function shiftMonth(month: string, n: number): string {
  return shiftMonths(`${month}-01`, n).slice(0, 7);
}

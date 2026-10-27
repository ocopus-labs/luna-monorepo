import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-50: GSTR-2B import + ITC reconciliation (Finance › GST › GSTR-2B). The
 * server parses the portal's JSON, matches it against the purchase bills,
 * debit notes and transfer invoices on the GSTIN, and returns every row with
 * its verdict and both sides' amounts; the screen filters and shows them and
 * never sums money itself.
 */

export type Gstr2bSummary = Schema<'Gstr2bSummaryDto'>;
export type Gstr2bReconRow = Schema<'Gstr2bReconRowDto'>;
export type Gstr2bHeads = Schema<'Gstr2bHeadsDto'>;
export type Gstr2bStatusTotal = Schema<'Gstr2bStatusTotalDto'>;
export type Gstr2bImportResult = Schema<'Gstr2bImportResultDto'>;
export type Gstr2bImportInfo = Schema<'Gstr2bImportInfoDto'>;
export type Gstr2bReconStatus = Gstr2bReconRow['status'];

export const gstr2bKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance', 'tax', 'gstr2b'] as const,
  summary: (businessId: string, period: string, tolerance: number) =>
    ['biz', businessId, 'finance', 'tax', 'gstr2b', period, tolerance] as const,
  imports: (businessId: string) =>
    ['biz', businessId, 'finance', 'tax', 'gstr2b', 'imports'] as const,
} as const;

export async function fetchGstr2bSummary(
  client: PolicyClient,
  businessId: string,
  period: string,
  tolerance: number,
): Promise<Gstr2bSummary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/gstr2b', {
      params: { path: { businessId }, query: { period, tolerance } },
    }),
  );
  return res.summary;
}

export async function fetchGstr2bImports(
  client: PolicyClient,
  businessId: string,
): Promise<Gstr2bImportInfo[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/gstr2b/imports', {
      params: { path: { businessId } },
    }),
  );
  return res.imports;
}

/** Upload the GSTR-2B JSON file(s) for `period` (the month on screen). */
export async function importGstr2b(
  client: PolicyClient,
  businessId: string,
  files: readonly File[],
  period: string,
): Promise<Gstr2bImportResult> {
  const form = new FormData();
  for (const f of files) form.append('files', f, f.name);
  form.append('period', period);
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/gstr2b/import', {
      params: { path: { businessId } },
      body: form as unknown as Schema<'Gstr2bImportFormDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

/** Same-origin path of the reconciliation CSV (the API names it). */
export function gstr2bCsvPath(businessId: string, period: string, tolerance: number): string {
  return `/api/v1/business/${encodeURIComponent(businessId)}/tax/gstr2b/export?${new URLSearchParams(
    { period, tolerance: String(tolerance) },
  ).toString()}`;
}

/** The verdicts in screen order (the summary's `totals` come in this order too). */
export const GSTR2B_STATUS_ORDER: readonly Gstr2bReconStatus[] = [
  'mismatch',
  'missing_in_books',
  'missing_in_2b',
  'itc_not_available',
  'matched',
  'not_tracked',
];

/** Rows of one verdict (or all), searched by supplier, GSTIN or number. */
export function filterGstr2bRows(
  rows: readonly Gstr2bReconRow[],
  status: Gstr2bReconStatus | 'all',
  search: string,
): Gstr2bReconRow[] {
  const q = search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (status === 'all' || r.status === status) &&
      (!q ||
        r.docNumber.toLowerCase().includes(q) ||
        (r.supplierName ?? '').toLowerCase().includes(q) ||
        (r.supplierGstin ?? '').toLowerCase().includes(q) ||
        (r.document?.reference ?? '').toLowerCase().includes(q)),
  );
}

/** Where a row's Luna document opens (inventory routes under the tenant). */
export function gstr2bDocumentPath(
  tenant: string,
  doc: Gstr2bReconRow['document'],
  currentBusinessId: string,
): string | null {
  // A sibling outlet's document opens in that outlet, not here.
  if (!doc || doc.outletId !== currentBusinessId) return null;
  switch (doc.kind) {
    case 'bill':
      return `${tenant}/inventory/bills/${encodeURIComponent(doc.id)}`;
    case 'debit_note':
      return `${tenant}/inventory/purchase-returns/${encodeURIComponent(doc.id)}`;
    default:
      return `${tenant}/inventory/transfers/${encodeURIComponent(doc.id)}`;
  }
}

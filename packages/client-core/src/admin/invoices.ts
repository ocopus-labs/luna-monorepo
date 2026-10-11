import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Every GST invoice and credit note ocopus issued to the businesses it bills
 * (Razorpay brief §8, BE-INV-09). SUPER_ADMIN. The list carries no buyer
 * name or GSTIN; the PDF does, and the API audits each download. Money is
 * integer paise incl. GST; totals are net of credit notes (server-side).
 */

export type AdminPlatformInvoice = Schema<'AdminPlatformInvoiceRowDto'>;
export type AdminPlatformInvoicePage = Schema<'AdminPlatformInvoiceListDto'>;

export interface AdminInvoiceQuery {
  kind?: 'invoice' | 'credit_note';
  /** Leading part of a document number. */
  number?: string;
  /** ISO instants, `[from, to)`. */
  from?: string;
  to?: string;
  cursor?: string | null;
}

export const adminInvoiceKeys = {
  list: (query: Omit<AdminInvoiceQuery, 'cursor'> = {}) =>
    ['admin', 'billing', 'invoices', query] as const,
} as const;

export function fetchAdminInvoices(
  client: PolicyClient,
  query: AdminInvoiceQuery = {},
): Promise<AdminPlatformInvoicePage> {
  return unwrap(
    client.api.GET('/api/v1/admin/billing/invoices', {
      params: {
        query: {
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.number ? { number: query.number.trim().toUpperCase() } : {}),
          ...(query.from ? { from: query.from } : {}),
          ...(query.to ? { to: query.to } : {}),
          ...(query.cursor ? { cursor: query.cursor } : {}),
        },
      },
    }),
  );
}

/** The PDF; the API writes a platform audit row for the read. */
export async function downloadAdminInvoicePdf(client: PolicyClient, id: string): Promise<Blob> {
  const result = await client.api.GET('/api/v1/admin/billing/invoices/{id}/pdf', {
    params: { path: { id } },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

/** "Tax invoice" / "Credit note". */
export function invoiceKindLabel(kind: AdminPlatformInvoice['kind']): string {
  return kind === 'credit_note' ? 'Credit note' : 'Tax invoice';
}

/** "Intra-state" (CGST + SGST) or "Inter-state" (IGST). */
export function supplyTypeLabel(type: AdminPlatformInvoice['supplyType']): string {
  return type === 'inter' ? 'Inter-state · IGST' : 'Intra-state · CGST + SGST';
}

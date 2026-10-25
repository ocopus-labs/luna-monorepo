import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-24: e-invoice by manual bulk upload (Finance › GST › E-invoice). The
 * server builds the IRP file and reads the portal's response; the screen
 * only lists, downloads and uploads. Never a buyer name or GSTIN here (they
 * live only in the downloaded file).
 */

export type EinvoiceDocuments = Schema<'EinvoiceDocumentsResponseDto'>;
export type EinvoiceDocument = Schema<'EinvoiceDocumentDto'>;
export type EinvoiceExport = Schema<'EinvoiceExportResponseDto'>;
export type EinvoiceImport = Schema<'EinvoiceImportResponseDto'>;
export type EinvoiceImportRow = Schema<'EinvoiceImportRowDto'>;
export type EinvoiceCancelList = Schema<'EinvoiceCancelListResponseDto'>;

export const einvoiceKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance', 'tax', 'einvoice'] as const,
  documents: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'finance', 'tax', 'einvoice', 'documents', from, to] as const,
  cancelList: (businessId: string) =>
    ['biz', businessId, 'finance', 'tax', 'einvoice', 'cancel-list'] as const,
} as const;

export async function fetchEinvoiceDocuments(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<EinvoiceDocuments> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/einvoice/bulk/documents', {
      params: { path: { businessId }, query: { from, to } },
    }),
  );
}

/** The IRP bulk-upload JSON for up to 100 ready documents (they become `exported`). */
export async function exportEinvoiceBulk(
  client: PolicyClient,
  businessId: string,
  body: { from: string; to: string; includeExported?: boolean },
): Promise<EinvoiceExport> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/einvoice/bulk/export', {
      params: { path: { businessId } },
      body,
    }),
  );
}

/** The bulk file as the portal takes it: the documents array, as JSON. */
export function einvoiceBulkFileText(result: Pick<EinvoiceExport, 'file'>): string {
  return JSON.stringify(result.file);
}

/** Upload the portal's response (JSON, CSV or XLSX). */
export async function importEinvoiceResponse(
  client: PolicyClient,
  businessId: string,
  file: Blob,
  name: string,
): Promise<EinvoiceImport> {
  const form = new FormData();
  form.append('file', file, name);
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/einvoice/bulk/import', {
      params: { path: { businessId } },
      body: form as unknown as Schema<'EinvoiceImportFileDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export async function fetchEinvoiceCancelList(
  client: PolicyClient,
  businessId: string,
): Promise<EinvoiceCancelList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/einvoice/bulk/cancel-list', {
      params: { path: { businessId } },
    }),
  );
}

/** Mark an IRN for cancellation (within 24 h of its acknowledgement). */
export async function requestEinvoiceCancel(
  client: PolicyClient,
  businessId: string,
  documentId: string,
  body: { reason: '1' | '2' | '3' | '4'; remark?: string },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/einvoice/documents/{documentId}/cancel', {
      params: { path: { businessId, documentId } },
      body,
    }),
  );
}

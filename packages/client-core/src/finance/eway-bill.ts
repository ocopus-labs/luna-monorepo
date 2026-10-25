import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-25: e-way bill by manual bulk upload (Finance › GST › E-way bill). The
 * server applies the state thresholds, builds the portal's bulk JSON and
 * reads its result; the screen lists, takes the transport details,
 * downloads and uploads. Never a buyer name, GSTIN or address here (they
 * live only in the downloaded file).
 */

export type EwayBillDocuments = Schema<'EwayBillDocumentsResponseDto'>;
export type EwayBillDocument = Schema<'EwayBillDocumentDto'>;
export type EwayBillTransportInput = Schema<'EwayBillTransportDto'>;
export type EwayBillExport = Schema<'EwayBillExportResponseDto'>;
export type EwayBillPartBExport = Schema<'EwayBillPartBExportResponseDto'>;
export type EwayBillImport = Schema<'EwayBillImportResponseDto'>;
export type EwayBillImportRow = Schema<'EwayBillImportRowDto'>;
export type EwayBillCancelList = Schema<'EwayBillCancelListResponseDto'>;
export type EwayBillOrderState = Schema<'EwayBillOrderStatusDto'>;

export const ewayBillKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance', 'tax', 'eway-bill'] as const,
  documents: (businessId: string, from: string, to: string, all: boolean) =>
    ['biz', businessId, 'finance', 'tax', 'eway-bill', 'documents', from, to, all] as const,
  cancelList: (businessId: string) =>
    ['biz', businessId, 'finance', 'tax', 'eway-bill', 'cancel-list'] as const,
  order: (businessId: string, orderId: string) =>
    ['biz', businessId, 'orders', 'eway-bill', orderId] as const,
} as const;

export async function fetchEwayBillDocuments(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
  all = false,
): Promise<EwayBillDocuments> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/eway-bill/bulk/documents', {
      params: { path: { businessId }, query: { from, to, ...(all && { all: true }) } },
    }),
  );
}

/** Save one document's transport details (Part-B and the transporter). */
export async function saveEwayBillTransport(
  client: PolicyClient,
  businessId: string,
  sourceKind: string,
  sourceId: string,
  body: EwayBillTransportInput,
): Promise<void> {
  await unwrap(
    client.api.PUT(
      '/api/v1/business/{businessId}/tax/eway-bill/documents/{sourceKind}/{sourceId}/transport',
      { params: { path: { businessId, sourceKind, sourceId } }, body },
    ),
  );
}

/** The portal's bulk-generation JSON for up to 100 ready documents (they become `exported`). */
export async function exportEwayBillBulk(
  client: PolicyClient,
  businessId: string,
  body: { from: string; to: string; includeExported?: boolean },
): Promise<EwayBillExport> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/eway-bill/bulk/export', {
      params: { path: { businessId } },
      body,
    }),
  );
}

/** The portal's bulk vehicle-update (Part-B) JSON for the vehicle changes waiting. */
export async function exportEwayBillPartB(
  client: PolicyClient,
  businessId: string,
): Promise<EwayBillPartBExport> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/eway-bill/bulk/part-b-export', {
      params: { path: { businessId } },
    }),
  );
}

/** A downloaded file as the portal takes it, as JSON. */
export function ewayBillFileText(result: { file: unknown }): string {
  return JSON.stringify(result.file);
}

/** Upload the portal's result (JSON, CSV or XLSX). */
export async function importEwayBillResponse(
  client: PolicyClient,
  businessId: string,
  file: Blob,
  name: string,
): Promise<EwayBillImport> {
  const form = new FormData();
  form.append('file', file, name);
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/eway-bill/bulk/import', {
      params: { path: { businessId } },
      body: form as unknown as Schema<'EwayBillImportFileDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
}

export async function fetchEwayBillCancelList(
  client: PolicyClient,
  businessId: string,
): Promise<EwayBillCancelList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/eway-bill/bulk/cancel-list', {
      params: { path: { businessId } },
    }),
  );
}

/** Mark an e-way bill for cancellation (within 24 h of its generation). */
export async function requestEwayBillCancel(
  client: PolicyClient,
  businessId: string,
  documentId: string,
  body: { reason: '1' | '2' | '3' | '4'; remark?: string },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/eway-bill/documents/{documentId}/cancel', {
      params: { path: { businessId, documentId } },
      body,
    }),
  );
}

/** The owner cancelled it on the portal. */
export async function confirmEwayBillCancelled(
  client: PolicyClient,
  businessId: string,
  documentId: string,
): Promise<void> {
  await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/tax/eway-bill/documents/{documentId}/cancelled',
      { params: { path: { businessId, documentId } } },
    ),
  );
}

/** Record a number keyed on the portal for one invoice of this business. */
export async function recordEwayBill(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  body: { ewbNo: string; ewbDate?: string | null; validUntil?: string | null },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/tax/eway-bill/manual/{sourceKind}/{sourceId}', {
      params: { path: { businessId, sourceKind: 'order', sourceId: orderId } },
      body,
    }),
  );
}

/** One order's e-way bill (the order page). */
export async function fetchOrderEwayBill(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<EwayBillOrderState> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/tax/eway-bill/status/{orderId}', {
      params: { path: { businessId, orderId } },
    }),
  );
  return res.ewayBill;
}

import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';
import { invalidateInventory } from './api';

/**
 * Stock transfers (RX-09 API, RX-10 screens): request → approve → dispatch
 * (delivery challan) → receive, between outlets of one entity on one GSTIN.
 * Quantities are base-unit decimal strings (3 dp); values are the server's
 * and null for roles that don't see cost. Every write carries an
 * idempotency key: a retry with the same key returns the first result.
 */

export type StockTransfer = Schema<'StockTransferDto'>;
export type StockTransferLine = Schema<'TransferLineDto'>;
export type StockTransferReceipt = Schema<'TransferReceiptDto'>;
export type StockTransferList = Schema<'StockTransferListResponseDto'>;
export type StockTransferResult = Schema<'StockTransferResponseDto'>;
export type TransferPartner = Schema<'TransferPartnerDto'>;
/** CQ-24: an outlet of the business that can't move stock with this one yet, and why. */
export type TransferBlockedPartner = Schema<'TransferBlockedPartnerDto'>;
export type TransferPartners = Schema<'TransferPartnersResponseDto'>;
/** CQ-24: a line the destination has no usable stock item for. */
export type TransferUnreadyLine = Schema<'TransferUnreadyLineDto'>;
export type CreateTransferInput = Schema<'CreateTransferDto'>;
export type CreateTransferLineInput = Schema<'CreateTransferLineDto'>;
export type DispatchTransferInput = Schema<'DispatchTransferDto'>;
export type ReceiveTransferInput = Schema<'ReceiveTransferDto'>;
export type ReceiveTransferLineInput = Schema<'ReceiveTransferLineDto'>;
export type CancelTransferInput = Schema<'CancelTransferDto'>;
export type StockElsewhere = Schema<'StockElsewhereResponseDto'>;
export type StockElsewhereOutlet = Schema<'StockElsewhereOutletDto'>;
/** RX-11: the tax invoice of a transfer to another GSTIN of the entity. */
export type StockTransferInvoice = Schema<'TransferInvoiceDto'>;
export type TransferInwardRow = Schema<'TransferInwardRowDto'>;

export interface TransferFilters {
  readonly status?: StockTransfer['status'];
  /** `out` = this outlet sends, `in` = it receives; default both. */
  readonly direction?: 'in' | 'out';
  readonly limit?: number;
  readonly offset?: number;
}

/** A catalog variant, or one of this outlet's stock items. */
export type StockElsewhereRef =
  | { readonly catalogItemId: string; readonly variantId?: string | null }
  | { readonly inventoryItemId: string };

/** Under `biz:<id>:inventory…`, so a stock movement invalidates them too (class C: values). */
export const transferKeys = {
  list: (businessId: string, filters: TransferFilters = {}) =>
    ['biz', businessId, 'inventory', 'transfers', 'list', filters] as const,
  detail: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'transfers', 'detail', id] as const,
  partners: (businessId: string) =>
    ['biz', businessId, 'inventory', 'transfers', 'partners'] as const,
  elsewhere: (businessId: string, ref: StockElsewhereRef) =>
    [
      'biz',
      businessId,
      'inventory',
      'transfers',
      'elsewhere',
      'inventoryItemId' in ref
        ? ref.inventoryItemId
        : `${ref.catalogItemId}:${ref.variantId ?? ''}`,
    ] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

export async function fetchTransfers(
  client: PolicyClient,
  businessId: string,
  filters: TransferFilters = {},
): Promise<StockTransferList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/transfers', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.direction ? { direction: filters.direction } : {}),
          limit: filters.limit ?? 25,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

export async function fetchTransfer(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<StockTransfer> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/transfers/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.transfer;
}

export async function fetchTransferPartners(
  client: PolicyClient,
  businessId: string,
): Promise<TransferPartners> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/transfers/partners', {
      params: { path: biz(businessId) },
    }),
  );
}

export async function createTransfer(
  client: PolicyClient,
  businessId: string,
  body: CreateTransferInput,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

export async function approveTransfer(
  client: PolicyClient,
  businessId: string,
  id: string,
  idempotencyKey: string,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers/{id}/approve', {
      params: { path: { businessId, id } },
      body: { idempotencyKey },
    }),
  );
}

export async function cancelTransfer(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: CancelTransferInput,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers/{id}/cancel', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

export async function dispatchTransfer(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: DispatchTransferInput,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers/{id}/dispatch', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

export async function receiveTransfer(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: ReceiveTransferInput,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers/{id}/receive', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

/** The Rule 55 delivery challan, as a blob to print or save. */
export async function fetchTransferChallan(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<Blob> {
  const result = await client.api.GET(
    '/api/v1/business/{businessId}/inventory/transfers/{id}/challan.pdf',
    { params: { path: { businessId, id } }, parseAs: 'blob' },
  );
  return (await unwrap(result as never)) as Blob;
}

/**
 * RX-11: the tax invoice (Rule 46) or the credit note for short pieces
 * (Rule 53) of a transfer to another GSTIN, as a blob to print or save.
 */
export async function fetchTransferTaxDoc(
  client: PolicyClient,
  businessId: string,
  id: string,
  kind: 'invoice' | 'credit_note',
): Promise<Blob> {
  const result =
    kind === 'invoice'
      ? await client.api.GET('/api/v1/business/{businessId}/inventory/transfers/{id}/invoice.pdf', {
          params: { path: { businessId, id } },
          parseAs: 'blob',
        })
      : await client.api.GET(
          '/api/v1/business/{businessId}/inventory/transfers/{id}/credit-note.pdf',
          { params: { path: { businessId, id } }, parseAs: 'blob' },
        );
  return (await unwrap(result as never)) as Blob;
}

/** RX-11: the source issues the credit note the destination's close valued. */
export async function issueTransferCreditNote(
  client: PolicyClient,
  businessId: string,
  id: string,
  idempotencyKey: string,
): Promise<StockTransferResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/transfers/{id}/credit-note', {
      params: { path: { businessId, id } },
      body: { idempotencyKey },
    }),
  );
}

/** "Other branches": one product's on-hand at the outlets the server allows (quantities only). */
export async function fetchStockElsewhere(
  client: PolicyClient,
  businessId: string,
  ref: StockElsewhereRef,
): Promise<StockElsewhere> {
  const query =
    'inventoryItemId' in ref
      ? { inventoryItemId: ref.inventoryItemId }
      : {
          catalogItemId: ref.catalogItemId,
          ...(ref.variantId ? { variantId: ref.variantId } : {}),
        };
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/transfers/stock-elsewhere', {
      params: { path: biz(businessId), query },
    }),
  );
}

/** After a transfer write: the transfers and every stock read (dispatch and receive move stock). */
export function invalidateTransfers(queryClient: QueryClient, businessId: string): Promise<void> {
  return invalidateInventory(queryClient, businessId);
}

/**
 * What one line still waits for at the destination: sent − received −
 * damaged, never below zero (base units, as a number for the screen; the
 * server decides).
 */
export function transferLineOutstanding(line: StockTransferLine): number {
  const sent = Number(line.qtySent ?? 0);
  const left = sent - Number(line.qtyReceived) - Number(line.qtyDamaged);
  return Math.max(0, Math.round(left * 1000) / 1000);
}

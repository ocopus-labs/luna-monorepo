import { unwrap, type Schema } from '@ocopus/contract';
import type { ReceiveVerdict } from '@ocopus/domain/browser';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';
import { toMilli } from './quantity';

/**
 * Inventory phase C (inventory-brief §5.7–5.8, PRD 09 §5.2–5.3): suppliers,
 * purchase orders and receiving, prep recipes and production. Every total,
 * received value and cost is the server's; quantities are decimal strings
 * (`quantity` in the line's purchase unit, `*Base` in base units).
 */

export type Supplier = Schema<'SupplierDto'>;
export type SupplierList = Schema<'SupplierListResponseDto'>;
export type CreateSupplierInput = Schema<'CreateSupplierDto'>;
export type UpdateSupplierInput = Schema<'UpdateSupplierDto'>;
export type SupplierBankDetails = Schema<'SupplierBankDetailsDto'>;
export type SupplierBankInput = Schema<'SupplierBankInputDto'>;
export type PurchaseOrder = Schema<'PurchaseOrderDto'>;
export type PurchaseOrderLine = Schema<'PurchaseOrderLineDto'>;
export type PurchaseReceipt = Schema<'PurchaseReceiptDto'>;
export type PurchaseReceiptLine = Schema<'PurchaseReceiptLineDto'>;
export type PurchaseOrderList = Schema<'PurchaseOrderListResponseDto'>;
export type CreatePurchaseOrderInput = Schema<'CreatePurchaseOrderDto'>;
export type UpdatePurchaseOrderInput = Schema<'UpdatePurchaseOrderDto'>;
export type ReceiveInput = Schema<'ReceiveItemsDto'>;
export type ReceiveLineInput = Schema<'ReceiveItemDto'>;
export type ReceiveResult = Schema<'ReceivePurchaseOrderResponseDto'>;
export type PoCatalogItem = Schema<'PoCatalogItemDto'>;
/** RX-04: goods receipts (a PO receive or a direct one). */
export type GoodsReceipt = Schema<'PurchaseReceiptDto'>;
export type GoodsReceiptList = Schema<'GoodsReceiptListResponseDto'>;
export type GoodsReceiptResult = Schema<'GoodsReceiptResponseDto'>;
export type CreateGoodsReceiptInput = Schema<'CreateGoodsReceiptDto'>;
export type DirectReceiptLineInput = Schema<'DirectReceiptLineDto'>;
export type GoodsReceiptLookup = Schema<'GoodsReceiptLookupResponseDto'>;
/** RX-05: purchase bills (supplier invoices against goods receipts). */
export type PurchaseBill = Schema<'PurchaseBillDto'>;
export type PurchaseBillLine = Schema<'PurchaseBillLineDto'>;
export type PurchaseBillList = Schema<'PurchaseBillListResponseDto'>;
export type PurchaseBillResult = Schema<'PurchaseBillResponseDto'>;
export type PurchaseBillPreview = Schema<'PurchaseBillPreviewDto'>;
export type CreatePurchaseBillInput = Schema<'CreatePurchaseBillDto'>;
export type PurchaseBillLineInput = Schema<'PurchaseBillLineInputDto'>;
export type BillableReceipts = Schema<'PurchaseBillBillableResponseDto'>;
export type BillableReceipt = Schema<'BillableReceiptDto'>;
export type BillableReceiptLine = Schema<'BillableReceiptLineDto'>;
/** RX-06: purchase returns / debit notes. */
export type PurchaseReturn = Schema<'PurchaseReturnDto'>;
export type PurchaseReturnLine = Schema<'PurchaseReturnLineDto'>;
export type PurchaseReturnList = Schema<'PurchaseReturnListResponseDto'>;
export type PurchaseReturnResult = Schema<'PurchaseReturnResponseDto'>;
export type PurchaseReturnPreview = Schema<'PurchaseReturnPreviewDto'>;
export type CreatePurchaseReturnInput = Schema<'CreatePurchaseReturnDto'>;
export type PurchaseReturnLineInput = Schema<'PurchaseReturnLineInputDto'>;
export type ReturnableBills = Schema<'PurchaseReturnReturnableResponseDto'>;
export type ReturnableBill = Schema<'ReturnableBillDto'>;
export type ReturnableBillLine = Schema<'ReturnableBillLineDto'>;
/** RX-07: vendor payments and payables. */
export type VendorPayment = Schema<'VendorPaymentDto'>;
export type VendorPaymentAllocation = Schema<'VendorPaymentAllocationDto'>;
export type VendorPaymentList = Schema<'VendorPaymentListResponseDto'>;
export type VendorPaymentResult = Schema<'VendorPaymentResponseDto'>;
export type CreateVendorPaymentInput = Schema<'CreateVendorPaymentDto'>;
export type VendorPaymentAllocationInput = Schema<'VendorPaymentAllocationInputDto'>;
export type ApplyVendorPaymentInput = Schema<'ApplyVendorPaymentDto'>;
export type Payables = Schema<'PayablesResponseDto'>;
export type SupplierPayable = Schema<'SupplierPayableDto'>;
export type PayableAgeing = Schema<'PayableAgeingDto'>;
export type SupplierPayableDetail = Schema<'SupplierPayableDetailDto'>;
export type PayableOpenItem = Schema<'PayableOpenItemDto'>;
/** UI-4c: goods received but not billed yet. */
export type PayableToBill = Schema<'PayableToBillDto'>;
export type SupplierStatement = Schema<'SupplierStatementDto'>;
export type SupplierStatementRow = Schema<'SupplierStatementRowDto'>;
export type PoCatalogGrid = Schema<'PoCatalogGridResponseDto'>;
export type PoGridVariant = Schema<'PoGridVariantDto'>;
export type PrepItemSummary = Schema<'PrepItemSummaryDto'>;
export type PrepRecipe = Schema<'PrepRecipeDto'>;
export type PrepRecipeLine = Schema<'PrepRecipeLineDto'>;
export type SavePrepRecipeInput = Schema<'SavePrepRecipeDto'>;
export type ProduceInput = Schema<'ProduceBatchDto'>;
export type ProduceResult = Schema<'ProduceBatchResponseDto'>;
export type ProductionBatch = Schema<'ProductionBatchDto'>;
export type ProductionBatchList = Schema<'ProductionBatchListResponseDto'>;

export interface SupplierFilters {
  readonly q?: string;
  readonly status?: 'active' | 'inactive';
  readonly limit?: number;
  readonly offset?: number;
}

export interface PurchaseOrderFilters {
  /** A status, or `open` (draft, sent, partly received). */
  readonly status?: string;
  readonly supplierId?: string;
  readonly q?: string;
  readonly inventoryItemId?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface GoodsReceiptFilters {
  readonly supplierId?: string;
  readonly purchaseOrderId?: string;
  readonly kind?: 'po' | 'direct';
  /** GRN number, supplier invoice number, supplier or PO number. */
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface PurchaseBillFilters {
  readonly status?: 'held' | 'posted' | 'cancelled';
  readonly supplierId?: string;
  /** Bill number, supplier invoice number or supplier name. */
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface PurchaseReturnFilters {
  readonly kind?: 'bill' | 'stock';
  readonly supplierId?: string;
  readonly billId?: string;
  /** Debit note number, supplier name or the bill's invoice number. */
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface VendorPaymentFilters {
  readonly supplierId?: string;
  readonly method?: 'cash' | 'bank_transfer' | 'upi' | 'cheque';
  /** Payment number, reference or supplier name. */
  readonly q?: string;
  /** Only payments with an advance left. */
  readonly advance?: boolean;
  /** RX-07b: `active` (standing) or `voided`; omit for both. */
  readonly status?: 'active' | 'voided';
  readonly limit?: number;
  readonly offset?: number;
}

export interface PayableFilters {
  readonly q?: string;
  readonly filter?: 'all' | 'owing' | 'overdue' | 'credit';
  readonly limit?: number;
  readonly offset?: number;
}

export interface StatementRange {
  readonly from?: string;
  readonly to?: string;
}

/** Keys under `biz:<id>:inventory…`, so a stock movement invalidates them too. */
export const purchasingKeys = {
  suppliers: (businessId: string, filters: SupplierFilters = {}) =>
    ['biz', businessId, 'inventory', 'suppliers', filters] as const,
  supplier: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'supplier', id] as const,
  orders: (businessId: string, filters: PurchaseOrderFilters = {}) =>
    ['biz', businessId, 'inventory', 'purchase-orders', filters] as const,
  order: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'purchase-order', id] as const,
  prepItems: (businessId: string) => ['biz', businessId, 'inventory', 'prep', 'items'] as const,
  prepRecipe: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'prep', 'recipe', id] as const,
  batches: (businessId: string, prepItemId?: string) =>
    ['biz', businessId, 'inventory', 'prep', 'batches', prepItemId ?? ''] as const,
  /** RX-03 (class C: costs): products to order by variant, and one product's grid. */
  poCatalog: (businessId: string, q: string) =>
    ['biz', businessId, 'inventory', 'purchasing', 'catalog', q] as const,
  poGrid: (businessId: string, itemId: string) =>
    ['biz', businessId, 'inventory', 'purchasing', 'grid', itemId] as const,
  /** RX-04 (class C: costs): goods receipts and one receipt. */
  receipts: (businessId: string, filters: GoodsReceiptFilters = {}) =>
    ['biz', businessId, 'inventory', 'goods-receipts', filters] as const,
  receipt: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'goods-receipt', id] as const,
  /** RX-05 (class C: costs, supplier invoices): bills, one bill, what's left to bill. */
  bills: (businessId: string, filters: PurchaseBillFilters = {}) =>
    ['biz', businessId, 'inventory', 'purchase-bills', filters] as const,
  bill: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'purchase-bill', id] as const,
  billable: (businessId: string, supplierId: string, receiptId = '') =>
    ['biz', businessId, 'inventory', 'purchase-bills', 'billable', supplierId, receiptId] as const,
  /** RX-06 (class C: costs, debit notes): returns, one return, what a bill can still return. */
  returns: (businessId: string, filters: PurchaseReturnFilters = {}) =>
    ['biz', businessId, 'inventory', 'purchase-returns', filters] as const,
  purchaseReturn: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'purchase-return', id] as const,
  returnable: (businessId: string, billId = '', receiptId = '') =>
    ['biz', businessId, 'inventory', 'purchase-returns', 'returnable', billId, receiptId] as const,
  /** RX-07 (class C: money owed and paid): payables, one supplier, statements, payments. */
  payables: (businessId: string, filters: PayableFilters = {}) =>
    ['biz', businessId, 'inventory', 'payables', filters] as const,
  supplierPayable: (businessId: string, supplierId: string) =>
    ['biz', businessId, 'inventory', 'payables', 'supplier', supplierId] as const,
  statement: (businessId: string, supplierId: string, range: StatementRange = {}) =>
    ['biz', businessId, 'inventory', 'payables', 'statement', supplierId, range] as const,
  vendorPayments: (businessId: string, filters: VendorPaymentFilters = {}) =>
    ['biz', businessId, 'inventory', 'vendor-payments', filters] as const,
  vendorPayment: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'vendor-payment', id] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

// ── Suppliers ─────────────────────────────────────────────────────────

export async function fetchSuppliers(
  client: PolicyClient,
  businessId: string,
  filters: SupplierFilters = {},
): Promise<SupplierList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/suppliers', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          limit: String(filters.limit ?? 50),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchSupplier(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<Supplier> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/suppliers/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.supplier;
}

export async function createSupplier(
  client: PolicyClient,
  businessId: string,
  body: CreateSupplierInput,
): Promise<Supplier> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/suppliers', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return r.supplier;
}

export async function updateSupplier(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdateSupplierInput,
): Promise<Supplier> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/suppliers/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.supplier;
}

export async function deleteSupplier(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/suppliers/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

/**
 * A supplier's full bank details (RX-02; MANAGER+ and ACCOUNTANT, audited on
 * the server). Never cached or persisted: read on demand, shown, dropped.
 */
export async function fetchSupplierBank(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<SupplierBankDetails | null> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/suppliers/{id}/bank', {
      params: { path: { businessId, id } },
    }),
  );
  return r.bank ?? null;
}

/**
 * The supplier list as CSV (RX-02; MANAGER+ and ACCOUNTANT), as a blob so a
 * 413 `EXPORT_TOO_LARGE` comes back as an `ApiError` with its message.
 */
export async function exportSuppliersCsv(
  client: PolicyClient,
  businessId: string,
  query: { status?: 'active' | 'inactive' } = {},
): Promise<Blob> {
  const result = await client.api.GET('/api/v1/business/{businessId}/suppliers/export', {
    params: {
      path: biz(businessId),
      query: (query.status ? { status: query.status } : {}) as never,
    },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

// ── Purchase orders ───────────────────────────────────────────────────

export async function fetchPurchaseOrders(
  client: PolicyClient,
  businessId: string,
  filters: PurchaseOrderFilters = {},
): Promise<PurchaseOrderList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-orders', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.status ? { status: filters.status as never } : {}),
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.inventoryItemId ? { inventoryItemId: filters.inventoryItemId } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-orders/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.purchaseOrder;
}

export async function createPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  body: CreatePurchaseOrderInput,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-orders', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return r.purchaseOrder;
}

export async function updatePurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdatePurchaseOrderInput,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/purchase-orders/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.purchaseOrder;
}

export async function sendPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
  supplierId?: string,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/purchase-orders/{id}/send', {
      params: { path: { businessId, id } },
      body: supplierId ? { supplierId } : {},
    }),
  );
  return r.purchaseOrder;
}

export async function cancelPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/purchase-orders/{id}/cancel', {
      params: { path: { businessId, id } },
    }),
  );
  return r.purchaseOrder;
}

export async function receivePurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: ReceiveInput,
): Promise<ReceiveResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-orders/{id}/receive', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

/** RX-03: an owner approves a PO waiting for approval (it goes out as sent). */
export async function approvePurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/purchase-orders/{id}/approve', {
      params: { path: { businessId, id } },
    }),
  );
  return r.purchaseOrder;
}

/** RX-03: an owner sends it back to draft, saying why. */
export async function rejectPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason: string,
): Promise<PurchaseOrder> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/purchase-orders/{id}/reject', {
      params: { path: { businessId, id } },
      body: { reason },
    }),
  );
  return r.purchaseOrder;
}

/** RX-03: the PO PDF (cost roles), as a blob to save or share. */
export async function fetchPurchaseOrderPdf(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<Blob> {
  const result = await client.api.GET('/api/v1/business/{businessId}/purchase-orders/{id}/pdf', {
    params: { path: { businessId, id } },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

/** RX-03: email the PO PDF to the supplier; returns the masked address. */
export async function emailPurchaseOrder(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: { to?: string; message?: string } = {},
): Promise<string> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-orders/{id}/email', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.sentTo;
}

/** RX-03: products to order by variant (MGR+). */
export async function fetchPoCatalogItems(
  client: PolicyClient,
  businessId: string,
  q?: string,
): Promise<PoCatalogItem[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-orders/catalog/items', {
      params: { path: biz(businessId), query: q ? { q } : {} },
    }),
  );
  return r.items;
}

/** RX-03: one product's size × colour grid with each variant's stock link. */
export async function fetchPoCatalogGrid(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<PoCatalogGrid> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-orders/catalog/items/{itemId}/grid', {
      params: { path: { businessId, itemId } },
    }),
  );
}

// ── Goods receipts (RX-04) ────────────────────────────────────────────

export async function fetchGoodsReceipts(
  client: PolicyClient,
  businessId: string,
  filters: GoodsReceiptFilters = {},
): Promise<GoodsReceiptList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/goods-receipts', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.purchaseOrderId ? { purchaseOrderId: filters.purchaseOrderId } : {}),
          ...(filters.kind ? { kind: filters.kind } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchGoodsReceipt(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<GoodsReceipt> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/goods-receipts/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.receipt;
}

/** A direct goods receipt from a supplier without a PO (MGR+: it needs a cost). */
export async function createGoodsReceipt(
  client: PolicyClient,
  businessId: string,
  body: CreateGoodsReceiptInput,
): Promise<GoodsReceiptResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/goods-receipts', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

/**
 * A scanned barcode or typed SKU → the stock item it receives into; with a
 * PO, also the open line it fills (null when it isn't on the order).
 */
export async function lookupReceiptCode(
  client: PolicyClient,
  businessId: string,
  code: string,
  purchaseOrderId?: string,
): Promise<GoodsReceiptLookup> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/goods-receipts/lookup', {
      params: {
        path: biz(businessId),
        query: { code, ...(purchaseOrderId ? { purchaseOrderId } : {}) },
      },
    }),
  );
}

// ── Purchase bills (RX-05) ────────────────────────────────────────────

export async function fetchPurchaseBills(
  client: PolicyClient,
  businessId: string,
  filters: PurchaseBillFilters = {},
): Promise<PurchaseBillList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-bills', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchPurchaseBill(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PurchaseBill> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-bills/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.bill;
}

/** A supplier's receipts with quantity or charges still to bill (optionally one GRN). */
export async function fetchBillableReceipts(
  client: PolicyClient,
  businessId: string,
  supplierId: string,
  receiptId?: string,
): Promise<BillableReceipts> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-bills/billable', {
      params: {
        path: biz(businessId),
        query: { supplierId, ...(receiptId ? { receiptId } : {}) },
      },
    }),
  );
}

/** What the server will make of the bill (match, tax, ITC), without saving. */
export async function previewPurchaseBill(
  client: PolicyClient,
  businessId: string,
  body: CreatePurchaseBillInput,
): Promise<PurchaseBillPreview> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-bills/preview', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

export async function createPurchaseBill(
  client: PolicyClient,
  businessId: string,
  body: CreatePurchaseBillInput,
): Promise<PurchaseBillResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-bills', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

export async function releasePurchaseBill(
  client: PolicyClient,
  businessId: string,
  id: string,
  note: string,
): Promise<PurchaseBill> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-bills/{id}/release', {
      params: { path: { businessId, id } },
      body: { note },
    }),
  );
  return r.bill;
}

export async function cancelPurchaseBill(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason?: string,
): Promise<PurchaseBill> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-bills/{id}/cancel', {
      params: { path: { businessId, id } },
      body: reason ? { reason } : {},
    }),
  );
  return r.bill;
}

/** The purchase register CSV for supplier invoice dates `from`..`to`. */
export async function exportPurchaseRegisterCsv(
  client: PolicyClient,
  businessId: string,
  query: { from: string; to: string; status?: 'posted' | 'held' | 'all' },
): Promise<Blob> {
  const result = await client.api.GET('/api/v1/business/{businessId}/purchase-bills/register', {
    params: { path: biz(businessId), query: query as never },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

// ── Purchase returns / debit notes (RX-06) ────────────────────────────

export async function fetchPurchaseReturns(
  client: PolicyClient,
  businessId: string,
  filters: PurchaseReturnFilters = {},
): Promise<PurchaseReturnList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-returns', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.kind ? { kind: filters.kind } : {}),
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.billId ? { billId: filters.billId } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchPurchaseReturn(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PurchaseReturn> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-returns/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.purchaseReturn;
}

/** Posted bills' lines with what each can still send back (one bill, or one GRN's). */
export async function fetchReturnableBills(
  client: PolicyClient,
  businessId: string,
  query: { billId?: string; receiptId?: string },
): Promise<ReturnableBills> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/purchase-returns/returnable', {
      params: {
        path: biz(businessId),
        query: {
          ...(query.billId ? { billId: query.billId } : {}),
          ...(query.receiptId ? { receiptId: query.receiptId } : {}),
        },
      },
    }),
  );
}

/** What the server will make of the return (value, tax, ITC reversal), without saving. */
export async function previewPurchaseReturn(
  client: PolicyClient,
  businessId: string,
  body: CreatePurchaseReturnInput,
): Promise<PurchaseReturnPreview> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-returns/preview', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

export async function createPurchaseReturn(
  client: PolicyClient,
  businessId: string,
  body: CreatePurchaseReturnInput,
): Promise<PurchaseReturnResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/purchase-returns', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

/** The debit note PDF (cost roles), as a blob to save or share. */
export async function fetchDebitNotePdf(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<Blob> {
  const result = await client.api.GET('/api/v1/business/{businessId}/purchase-returns/{id}/pdf', {
    params: { path: { businessId, id } },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

// ── Vendor payments and payables (RX-07) ──────────────────────────────

export async function fetchPayables(
  client: PolicyClient,
  businessId: string,
  filters: PayableFilters = {},
): Promise<Payables> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/payables', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.filter && filters.filter !== 'all' ? { filter: filters.filter } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchSupplierPayable(
  client: PolicyClient,
  businessId: string,
  supplierId: string,
): Promise<SupplierPayableDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/payables/suppliers/{supplierId}', {
      params: { path: { businessId, supplierId } },
    }),
  );
}

const rangeQuery = (range: StatementRange) => ({
  ...(range.from ? { from: range.from } : {}),
  ...(range.to ? { to: range.to } : {}),
});

export async function fetchSupplierStatement(
  client: PolicyClient,
  businessId: string,
  supplierId: string,
  range: StatementRange = {},
): Promise<SupplierStatement> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/payables/suppliers/{supplierId}/statement', {
      params: { path: { businessId, supplierId }, query: rangeQuery(range) },
    }),
  );
}

/** The supplier statement PDF, as a blob to save or share (never bank details). */
export async function fetchSupplierStatementPdf(
  client: PolicyClient,
  businessId: string,
  supplierId: string,
  range: StatementRange = {},
): Promise<Blob> {
  const result = await client.api.GET(
    '/api/v1/business/{businessId}/payables/suppliers/{supplierId}/statement/pdf',
    {
      params: { path: { businessId, supplierId }, query: rangeQuery(range) },
      parseAs: 'blob',
    },
  );
  return (await unwrap(result as never)) as Blob;
}

export async function emailSupplierStatement(
  client: PolicyClient,
  businessId: string,
  supplierId: string,
  body: { email?: string; message?: string; from?: string; to?: string },
): Promise<{ message: string; sentTo: string }> {
  return unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/payables/suppliers/{supplierId}/statement/email',
      { params: { path: { businessId, supplierId } }, body },
    ),
  );
}

export async function fetchVendorPayments(
  client: PolicyClient,
  businessId: string,
  filters: VendorPaymentFilters = {},
): Promise<VendorPaymentList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/vendor-payments', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.method ? { method: filters.method } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.advance ? { advance: '1' as const } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchVendorPayment(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<VendorPayment> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/vendor-payments/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.payment;
}

export async function createVendorPayment(
  client: PolicyClient,
  businessId: string,
  body: CreateVendorPaymentInput,
): Promise<VendorPaymentResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/vendor-payments', {
      params: { path: biz(businessId) },
      body,
    }),
  );
}

/**
 * RX-07b: void a payment entered by mistake (MANAGER+, reason required).
 * Its bills owe again, its advance goes, the books reverse it. Voiding twice
 * is a 409 `VENDOR_PAYMENT_ALREADY_VOIDED`.
 */
export async function voidVendorPayment(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason: string,
): Promise<VendorPaymentResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/vendor-payments/{id}/void', {
      params: { path: { businessId, id } },
      body: { reason },
    }),
  );
}

/** Apply what is left of a payment (its advance) to bills; oldest due first unless named. */
export async function applyVendorPayment(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: ApplyVendorPaymentInput,
): Promise<VendorPaymentResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/vendor-payments/{id}/allocations', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

// ── Prep ──────────────────────────────────────────────────────────────

export async function fetchPrepItems(
  client: PolicyClient,
  businessId: string,
): Promise<PrepItemSummary[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/prep/items', {
      params: { path: biz(businessId) },
    }),
  );
  return r.items;
}

export async function fetchPrepRecipe(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PrepRecipe | null> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/{id}/recipe', {
      params: { path: { businessId, id } },
    }),
  );
  return r.recipe ?? null;
}

export async function savePrepRecipe(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: SavePrepRecipeInput,
): Promise<PrepRecipe | null> {
  const r = await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/inventory/{id}/recipe', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.recipe ?? null;
}

export async function produceBatch(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: ProduceInput,
): Promise<ProduceResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/{id}/produce', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

export async function fetchProductionBatches(
  client: PolicyClient,
  businessId: string,
  opts: { prepItemId?: string; limit?: number; offset?: number } = {},
): Promise<ProductionBatchList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/prep/batches', {
      params: {
        path: biz(businessId),
        query: {
          ...(opts.prepItemId ? { prepItemId: opts.prepItemId } : {}),
          limit: String(opts.limit ?? 20),
          offset: String(opts.offset ?? 0),
        },
      },
    }),
  );
}

/** After a receive or a batch: every inventory read (stock, POs, prep). */
export function invalidatePurchasing(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient
    .invalidateQueries({ queryKey: ['biz', businessId, 'inventory'] })
    .then(() => undefined);
}

// ── Previews (the server decides; these only say what it will say) ─────

export interface ReceivingRules {
  readonly enforced: boolean;
  /** ± % that closes a weighed line. */
  readonly tolerancePct: number;
  /** Max over-delivery, %. */
  readonly overMaxPct: number;
}

export interface ReceivePreview {
  readonly verdict: ReceiveVerdict;
  /** The line closes with this receive. */
  readonly closes: boolean;
  /** Signed %, 1 dp, as text with a true minus ("−1.5"). */
  readonly pct: string;
  readonly needsReason: boolean;
  /** Beyond the over limit: the server will refuse it. */
  readonly refused: boolean;
}

/**
 * The verdict a receive line will get (inventory-brief §9.3 C, D14), for the
 * live hint on the receive screen. Mirrors the API's `receiveVerdict` on the
 * cumulative total; bigint thousandths, never a float on the quantities.
 */
export function previewReceive(input: {
  orderedBase: string;
  receivedBase: string;
  /** Entry in the line's unit ("9.85"). */
  qty: string;
  /** Base units per line unit ("1000.000000"). */
  factorBase: string;
  baseUnit: string;
  closeShort: boolean;
  rules: ReceivingRules;
}): ReceivePreview | null {
  const ordered = toMilli(input.orderedBase);
  const before = toMilli(input.receivedBase);
  const q = toMilli(input.qty);
  const f = toMicro(input.factorBase);
  if (ordered === null || before === null || q === null || f === null || q < 0n || ordered <= 0n)
    return null;
  // qty (milli) × factor (micro) = base in 1e-9; round half-up to milli,
  // as the server's roundQty(qty × factor) does.
  const raw = q * f;
  const total = before + (raw + 500_000n) / 1_000_000n;
  const diff = total - ordered;
  const absDiff = diff < 0n ? -diff : diff;
  // Basis points (1 bp = 0.01 %) of the ordered quantity, compared exactly.
  const tolBp =
    !input.rules.enforced || input.baseUnit === 'pc'
      ? 0n
      : BigInt(Math.round(input.rules.tolerancePct * 100));
  const overBp = BigInt(Math.round(input.rules.overMaxPct * 100));
  const exactWithin = absDiff * 10000n <= tolBp * ordered;
  const pct = signedPct(diff, ordered);
  if (exactWithin)
    return { verdict: 'within', closes: true, pct, needsReason: false, refused: false };
  if (diff > 0n) {
    const refused = input.rules.enforced && diff * 10000n > overBp * ordered;
    return { verdict: 'over', closes: true, pct, needsReason: true, refused };
  }
  if (input.closeShort)
    return { verdict: 'short_closed', closes: true, pct, needsReason: true, refused: false };
  return { verdict: 'short_open', closes: false, pct, needsReason: false, refused: false };
}

/** `qty × batches` on base strings, for the produce preview (3 dp, half-up). */
export function scaleBase(base: string, by: string): string | null {
  const a = toMilli(base);
  const b = toMilli(by);
  if (a === null || b === null) return null;
  const m = (a * b + (a * b >= 0n ? 500n : -500n)) / 1000n;
  const neg = m < 0n;
  const abs = neg ? -m : m;
  return `${neg ? '-' : ''}${abs / 1000n}.${(abs % 1000n).toString().padStart(3, '0')}`;
}

/**
 * The yield preview of a batch: `(actual − planned) ÷ planned`, as a signed
 * % with 1 dp, and whether it is outside ±`tolerancePct` (a note is needed).
 */
export function previewYield(
  plannedBase: string,
  actualBase: string,
  tolerancePct: number,
): { pct: string; outside: boolean } | null {
  const p = toMilli(plannedBase);
  const a = toMilli(actualBase);
  if (p === null || a === null || p <= 0n) return null;
  const diff = a - p;
  const absDiff = diff < 0n ? -diff : diff;
  const tolBp = BigInt(Math.round(tolerancePct * 100));
  const outside = absDiff * 10000n > tolBp * p;
  return { pct: signedPct(diff, p), outside };
}

/** `diff ÷ of × 100` with 1 dp, half-up, true minus ("−1.5", "4.0"). */
function signedPct(diff: bigint, of: bigint): string {
  const abs = diff < 0n ? -diff : diff;
  const tenths = (abs * 1000n * 2n + of) / (of * 2n);
  const s = tenths.toString().padStart(2, '0');
  const body = `${s.slice(0, -1)}.${s.slice(-1)}`;
  return diff < 0n && body !== '0.0' ? `−${body}` : body;
}

/** A decimal string → millionths (bigint), half-up past 6 dp (pack factors). */
function toMicro(value: string): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return null;
  const [, int, frac = ''] = m;
  const digits = (frac + '0000000').slice(0, 7);
  let micro = BigInt(int!) * 1_000_000n + BigInt(digits.slice(0, 6));
  if (Number(digits[6]) >= 5) micro += 1n;
  return micro;
}

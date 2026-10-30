/**
 * Purchase-order response shapes (BE-INV-20, PRD 09 INV-FR-24..27). Quantities
 * are decimal strings: `quantity`/`receivedQuantity` in the line's purchase
 * unit, `*Base` in the item's base unit (g, ml, pc). Money is a decimal string
 * and is null for roles that don't see costs (D19). Dates are business-tz
 * calendar dates (`YYYY-MM-DD`); stamps are ISO instants.
 */
import type {
  BaseUnit,
  GoodsReceiptKind,
  LandedCostBasis,
  PurchaseOrderSource,
  PurchaseOrderStatus,
  ReceiveVerdict,
} from '@ocopus/domain';

export class PurchaseOrderSupplierDto {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  /** RX-03: for sharing the PO (email, WhatsApp). Business data (BE-21). */
  email?: string | null;
  phone?: string | null;
  /** RX-02 GST state code; decides CGST + SGST vs IGST. */
  stateCode?: string | null;
  taxId?: string | null;
}

export class PurchaseOrderLineDto {
  id: string;
  inventoryItemId: string;
  name: string;
  sku: string;
  baseUnit: BaseUnit;
  displayUnit: string;
  itemActive: boolean;
  trackStock: boolean;
  /** The purchase unit the line was ordered in ("Bag", "kg"). */
  unit: string;
  /** Base units in one `unit`. */
  factorBase: string;
  quantity: string;
  qtyBase: string;
  receivedQuantity: string;
  receivedBase: string;
  /** max(ordered − received, 0), base units. */
  remainingBase: string;
  /** (received − ordered) ÷ ordered × 100, 2 dp; null before anything arrives. */
  variancePct: string | null;
  closed: boolean;
  closedShort: boolean;
  closeReason: string | null;
  closeNote: string | null;
  /** Per `unit`. */
  unitPrice: string | null;
  /** quantity × unitPrice (the taxable value), null for STAFF. */
  lineTotal: string | null;
  /** RX-03: the catalog item and variant ordered; null on a stock-item line. */
  catalogItemId: string | null;
  variantId: string | null;
  /** "Linen kurta · Navy / M" as ordered; null on a stock-item line. */
  description: string | null;
  hsnCode: string | null;
  /** Percent, 2 dp. */
  gstRate: string;
  /** Null for STAFF. */
  taxableValue: string | null;
  cgstAmount: string | null;
  sgstAmount: string | null;
  igstAmount: string | null;
}

export class PurchaseReceiptLineDto {
  id: string;
  /** Null on a direct receipt's line (RX-04). */
  purchaseOrderItemId: string | null;
  inventoryItemId: string;
  name: string;
  unit: string;
  /** Good quantity received, in the line's purchase unit. */
  qty: string;
  qtyBase: string;
  receivedTotalBase: string;
  variancePct: string;
  verdict: ReceiveVerdict;
  reasonCode: string | null;
  note: string | null;
  /** Per purchase unit as billed, before charges; null for STAFF. */
  unitCost: string | null;
  /** qty × unitCost; null for STAFF. */
  value: string | null;
  // ── RX-04 ──
  catalogItemId: string | null;
  variantId: string | null;
  /** "Linen kurta · Navy / M". */
  description: string | null;
  /** This line's share of the freight and other charges; null for STAFF. */
  landedCost: string | null;
  /** (value + landedCost) per purchase unit: what stock is valued at; null for STAFF. */
  landedUnitCost: string | null;
  /** Arrived damaged (not stocked), in the purchase unit. */
  damagedQty: string;
  damagedValue: string | null;
  /** (received − ordered) at the PO price when this receive closed the line; null for STAFF. */
  varianceValue: string | null;
}

export class PurchaseReceiptDto {
  id: string;
  receivedAt: string;
  receivedBy: string;
  note: string | null;
  /** Σ line values (as billed, before charges), null for STAFF. */
  value: string | null;
  lines: PurchaseReceiptLineDto[];
  // ── RX-04 ──
  /** `GRN-0001`. */
  grnNumber: string;
  number: number;
  kind: GoodsReceiptKind;
  purchaseOrderId: string | null;
  /** The PO's number, for a PO receipt. */
  orderNumber: string | null;
  supplier: { id: string; name: string } | null;
  supplierInvoiceNo: string | null;
  /** The supplier invoice's date, `YYYY-MM-DD`. */
  supplierInvoiceDate: string | null;
  freightAmount: string | null;
  otherCharges: string | null;
  landedBasis: LandedCostBasis;
  /** value + freight + other: what went into stock value; null for STAFF. */
  landedValue: string | null;
  damagedValue: string | null;
  /** An owner accepted a price above the approved PO price. */
  costOverride: { by: string; note: string | null } | null;
  /**
   * UI-4c: how much of the receipt is on supplier bills (held or posted):
   * `none`, `part` (some goods or the charges still to bill) or `billed`.
   * A quantity, not money, so every role gets it.
   */
  billing: 'none' | 'part' | 'billed';
  /** UI-4c: goods at the receipt price plus charges not on a bill yet; null for STAFF. */
  unbilledValue: string | null;
}

/** RX-04: one goods receipt (PO or direct). */
export class GoodsReceiptResponseDto {
  receipt: PurchaseReceiptDto;
  /** A retry with the same idempotency key returned the first result. */
  idempotentReplay?: boolean;
}

export class GoodsReceiptListResponseDto {
  receipts: PurchaseReceiptDto[];
  total: number;
}

/** RX-04: what a scanned barcode or SKU receives into. */
export class GoodsReceiptLookupResponseDto {
  code: string;
  inventoryItemId: string;
  /** The stock item's name. */
  name: string;
  sku: string | null;
  baseUnit: BaseUnit;
  displayUnit: string;
  /** The unit a delivery of it is entered in (its purchase default, else display). */
  unit: string;
  /** Base units in one `unit`. */
  factorBase: string;
  catalogItemId: string | null;
  variantId: string | null;
  /** "Linen kurta · Navy / M" for a catalog code. */
  description: string | null;
  /** The current average per `unit`, null for STAFF (a starting price for a direct receipt). */
  lastUnitCost: string | null;
  /** With `purchaseOrderId`: the open PO line it receives into, or null when it isn't on the order. */
  purchaseOrderItemId: string | null;
}

export class PurchaseOrderApprovalDto {
  requestedAt: string | null;
  requestedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt: string | null;
  rejectedBy: string | null;
  rejectionNote: string | null;
}

export class PurchaseOrderDto {
  id: string;
  number: number;
  /** As printed: `PO-0001` (older POs keep their original number). */
  orderNumber: string;
  status: PurchaseOrderStatus;
  source: PurchaseOrderSource;
  supplier: PurchaseOrderSupplierDto | null;
  orderDate: string;
  expectedDate: string | null;
  notes: string | null;
  /** Σ taxable values + GST, null for STAFF. */
  totalAmount: string | null;
  /** RX-03: Σ line taxable values and the GST heads, null for STAFF. */
  taxableAmount: string | null;
  cgstAmount: string | null;
  sgstAmount: string | null;
  igstAmount: string | null;
  /** intra = CGST + SGST, inter = IGST; null = no GST. Decided by the server. */
  supplyType: 'intra' | 'inter' | null;
  /** The outlet's GST state code (goods are supplied where delivered). */
  placeOfSupply: string | null;
  /** The supplier's state code the split was decided on. */
  supplierStateCode: string | null;
  /** RX-03 owner approval (sent above the threshold). */
  approval: PurchaseOrderApprovalDto;
  /** Σ received value (receipts, as billed), null for STAFF. */
  receivedValue: string | null;
  lineCount: number;
  closedLineCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  cancelledAt: string | null;
  lines: PurchaseOrderLineDto[];
  /** Detail only (newest first); empty on the list. */
  receipts: PurchaseReceiptDto[];
}

export class PurchaseOrderListResponseDto {
  orders: PurchaseOrderDto[];
  total: number;
}

export class PurchaseOrderResponseDto {
  message?: string;
  purchaseOrder: PurchaseOrderDto;
  /** A retried create/receive with the same key: nothing new was written. */
  idempotentReplay?: boolean;
}

export class ReceivePurchaseOrderResponseDto {
  message: string;
  purchaseOrder: PurchaseOrderDto;
  /** The receipt this call wrote (or the first one, on a replay). */
  receipt: PurchaseReceiptDto | null;
  idempotentReplay?: boolean;
}

export class AutoReorderRuleDto {
  id: string;
  inventoryItemId: string;
  itemName: string;
  itemActive: boolean;
  displayUnit: string;
  reorderPoint: string;
  reorderQuantity: string;
  enabled: boolean;
  supplier: PurchaseOrderSupplierDto | null;
  /** Why the rule won't run: item archived, supplier archived. */
  warnings: Array<'item_inactive' | 'supplier_inactive'>;
}

export class AutoReorderRuleListResponseDto {
  rules: AutoReorderRuleDto[];
}

export class AutoReorderRuleResponseDto {
  message: string;
  rule: AutoReorderRuleDto;
}

/** RX-03: a product to order by variant (`GET …/purchase-orders/catalog/items`). */
export class PoCatalogItemDto {
  id: string;
  name: string;
  styleCode: string | null;
  sku: string | null;
  hsnCode: string | null;
  variantCount: number;
}

export class PoCatalogItemListResponseDto {
  items: PoCatalogItemDto[];
}

export class PoGridAxisDto {
  key: string;
  label: string;
}

/** The stock item a variant is linked to. */
export class PoGridStockDto {
  inventoryItemId: string;
  name: string;
  /** The unit a PO line orders it in by default. */
  unit: string;
  /** Average cost per `unit`, null for STAFF. */
  avgCost: string | null;
}

export class PoGridVariantDto {
  /** Null for an item without variants (the item itself). */
  id: string | null;
  values: Record<string, string>;
  label: string;
  sku: string | null;
  /** Null = not linked to exactly one stock item: can't be ordered. */
  stock: PoGridStockDto | null;
}

/** RX-03: the size × colour grid of one product (`…/catalog/items/:itemId/grid`). */
export class PoCatalogGridResponseDto {
  item: PoCatalogItemDto;
  axes: PoGridAxisDto[];
  variants: PoGridVariantDto[];
}

export class PoEmailResponseDto {
  message: string;
  /** The address, masked (`r***@example.com`). */
  sentTo: string;
}

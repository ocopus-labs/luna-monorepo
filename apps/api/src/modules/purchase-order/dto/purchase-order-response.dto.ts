/**
 * Purchase-order response shapes (BE-INV-20, PRD 09 INV-FR-24..27). Quantities
 * are decimal strings: `quantity`/`receivedQuantity` in the line's purchase
 * unit, `*Base` in the item's base unit (g, ml, pc). Money is a decimal string
 * and is null for roles that don't see costs (D19). Dates are business-tz
 * calendar dates (`YYYY-MM-DD`); stamps are ISO instants.
 */
import type {
  BaseUnit,
  PurchaseOrderSource,
  PurchaseOrderStatus,
  ReceiveVerdict,
} from '@ocopus/domain';

export class PurchaseOrderSupplierDto {
  id: string;
  name: string;
  status: 'active' | 'inactive';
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
  lineTotal: string | null;
}

export class PurchaseReceiptLineDto {
  id: string;
  purchaseOrderItemId: string;
  inventoryItemId: string;
  name: string;
  unit: string;
  qty: string;
  qtyBase: string;
  receivedTotalBase: string;
  variancePct: string;
  verdict: ReceiveVerdict;
  reasonCode: string | null;
  note: string | null;
  unitCost: string | null;
  value: string | null;
}

export class PurchaseReceiptDto {
  id: string;
  receivedAt: string;
  receivedBy: string;
  note: string | null;
  /** Σ line values (as billed), null for STAFF. */
  value: string | null;
  lines: PurchaseReceiptLineDto[];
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
  /** Σ ordered line totals, null for STAFF. */
  totalAmount: string | null;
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

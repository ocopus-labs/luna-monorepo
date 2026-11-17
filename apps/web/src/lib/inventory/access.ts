import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/**
 * What the caller may do in Inventory (inventory-brief §3), as plain flags
 * from `$lib/access/inventory-access` (the capability map stays on the
 * server). Costs follow the role (D19): the API leaves cost fields out for
 * STAFF, and `seeCost` hides the columns that would be empty.
 */
export interface InventoryAccess {
  /** The `inventory` feature is on and the caller may read stock. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** The feature is in its grace period: reads stay, writes are disabled. */
  readonly graceReadOnly: boolean;
  /** Create / edit items, units, yield (MANAGER+). */
  readonly manage: boolean;
  /** Archive an item (owners). */
  readonly archive: boolean;
  /** Post a movement at all (STAFF+: add, waste). */
  readonly move: boolean;
  /** Log waste (pricing v4: full inventory, not simple stock). */
  readonly logWaste: boolean;
  /** The recipe "used in" list (pricing v4: full inventory). */
  readonly usedIn: boolean;
  /** Remove / adjust, and enter a cost on add (MANAGER+). */
  readonly adjust: boolean;
  /** Costs, values, food cost (OWN/FO/MGR/ACCT). */
  readonly seeCost: boolean;
  readonly exportCsv: boolean;
  /** Settings → Inventory (MANAGER+). */
  readonly settings: boolean;
  /** Edit catalog recipes (MANAGER+). */
  readonly editRecipes: boolean;
  /** May switch the feature on (owners, Settings → Features). */
  readonly canEnableFeature: boolean;
  /** Counts list and detail (STAFF+, ACCOUNTANT read). */
  readonly counts: boolean;
  /** Start or cancel a count (MANAGER+). */
  readonly startCount: boolean;
  /** Enter count lines and submit (STAFF+). */
  readonly enterCount: boolean;
  /** Post a count, approving its variances (MANAGER+). */
  readonly postCount: boolean;
  /** The variance report (OWN/FO/MGR/ACCT). */
  readonly variance: boolean;
  /** The wastage log (STAFF+, ₹ for cost roles). */
  readonly wastage: boolean;
  /** Purchase orders list and detail (every member; prices for cost roles). */
  readonly purchaseOrders: boolean;
  /** Create, edit, send and cancel POs (MANAGER+). */
  readonly managePurchasing: boolean;
  /** Receive a sent PO (MANAGER+ and STAFF, D14). */
  readonly receive: boolean;
  /** Approve or send back a PO waiting for approval (owners; RX-03). */
  readonly approvePurchaseOrders: boolean;
  /** Download the PO PDF (cost roles; RX-03). */
  readonly poPdf: boolean;
  /** Email the PO to the supplier (MANAGER+; RX-03). */
  readonly poEmail: boolean;
  /** RX-04: goods receipts list and detail (every member; costs for cost roles). */
  readonly goodsReceipts: boolean;
  /** RX-04: a direct goods receipt without a PO (MANAGER+: it needs a cost). */
  readonly directReceipt: boolean;
  /** RX-04: scan a barcode into a receipt (MANAGER+ and STAFF). */
  readonly receiptScan: boolean;
  /** RX-04: accept a receipt price above the approved PO price (owners). */
  readonly overrideReceiptCost: boolean;
  /** RX-05: purchase bills list and detail (MANAGER+ and ACCOUNTANT). */
  readonly purchaseBills: boolean;
  /** RX-05: enter a bill from goods receipts, cancel a held one (MANAGER+). */
  readonly enterBill: boolean;
  /** RX-05: accept a held bill's mismatch (owners). */
  readonly releaseBill: boolean;
  /** RX-05: the purchase register CSV (MANAGER+ and ACCOUNTANT). */
  readonly purchaseRegister: boolean;
  /** RX-06: purchase returns / debit notes list, detail and PDF (MANAGER+ and ACCOUNTANT). */
  readonly purchaseReturns: boolean;
  /** RX-06: send goods back to a supplier with a debit note (MANAGER+). */
  readonly enterReturn: boolean;
  /** RX-07: payables, ageing and supplier statements (MANAGER+ and ACCOUNTANT). */
  readonly payables: boolean;
  /** RX-07: the vendor payments list (MANAGER+ and ACCOUNTANT). */
  readonly vendorPayments: boolean;
  /** RX-07: record a payment, apply an advance, email a statement (MANAGER+). */
  readonly recordPayment: boolean;
  /** Close a PO line short (MANAGER+). */
  readonly closeShort: boolean;
  /** RX-10: stock transfers list and detail (MANAGER+ and ACCOUNTANT; `stock-transfers`). */
  readonly transfers: boolean;
  /** Why `transfers` is off (`plan` on a tier below Enterprise, `feature_disabled`, `role`…). */
  readonly transfersReason: CapabilityReason | null;
  /** RX-10: create, approve, dispatch, cancel and receive transfers (MANAGER+). */
  readonly manageTransfers: boolean;
  /** RX-10: print the delivery challan (MANAGER+ and ACCOUNTANT). */
  readonly transferChallan: boolean;
  /** RX-11: the tax invoice / credit note PDFs of an inter-GSTIN transfer. */
  readonly transferInvoice: boolean;
  /** RX-11: the source issues the credit note for short pieces (MANAGER+). */
  readonly issueTransferCreditNote: boolean;
  /** RX-10: "Other branches" on-hand (MANAGER+, ACCOUNTANT and STAFF; quantities only). */
  readonly stockElsewhere: boolean;
  /** RX-47: Inventory › Reorder, suggestions and rules (MANAGER+; `inventory-automation`, PRO). */
  readonly reorder: boolean;
  /** Why `reorder` is off (`plan` below Pro, `role`…). */
  readonly reorderReason: CapabilityReason | null;
  /** RX-47: save or remove reorder rules (MANAGER+). */
  readonly reorderRules: boolean;
  /** RX-47: confirm suggestions into transfer requests and draft POs (MANAGER+). */
  readonly reorderDrafts: boolean;
  /** Suppliers list and sheet (every member). */
  readonly suppliers: boolean;
  /** Create, edit, archive, delete suppliers (MANAGER+). */
  readonly manageSuppliers: boolean;
  /** The supplier CSV (MANAGER+ and ACCOUNTANT; RX-02). */
  readonly exportSuppliers: boolean;
  /** Open a supplier's full bank details (MANAGER+ and ACCOUNTANT; audited). */
  readonly supplierBank: boolean;
  /** Prep items and batches (every member). */
  readonly prep: boolean;
  /** Produce a prep batch (STAFF+). */
  readonly produce: boolean;
  /** Edit a prep item's batch recipe (MANAGER+). */
  readonly editPrepRecipe: boolean;
}

export interface InventoryPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly role: string;
  /** The business type, for its own word for this area (retail: "Stock"). */
  readonly businessType?: string;
}

export function inventoryPage(data: {
  outcome: string;
  context?: {
    role: string;
    business: {
      id: string;
      name: string;
      type: string;
      slug: string;
      timezone: string;
      currency: string;
    };
  };
}): InventoryPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    role: data.context.role,
    businessType: b.type,
  };
}

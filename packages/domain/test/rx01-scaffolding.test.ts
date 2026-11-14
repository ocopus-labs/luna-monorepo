import { describe, expect, it } from 'vitest';
import {
  ACCOUNTING_DOC_TYPES,
  ACCOUNTING_DOC_TYPE_LANE,
  BUSINESS_TYPE_CONFIGS,
  ERROR_CODE_LANE_BLOCKS,
  ERROR_CODE_LIST,
  FEATURE_REGISTRY,
  GST_NOTE_SERIES_KINDS,
  GST_SERIES_MARK,
  STOCK_MOVEMENT_KINDS,
  STOCK_MOVEMENT_LABELS,
  STOCK_SOURCE_TYPES,
  can,
  errorCodeLane,
  featureSwitchedOn,
  getAvailableFeatures,
  getFeatureBySlug,
  invoiceNumberFor,
  isAccountingDocType,
  type CapabilityContext,
} from '../src';

/**
 * RX-01 (retail-erp-plan §6) reserves the enums, slugs and error-code blocks
 * the seven lanes build on. These snapshots are the reservation: a lane that
 * renames or drops a value fails here and must say so in its PR.
 */
describe('RX-01 enum snapshot', () => {
  it('stock ledger kinds and source types', () => {
    expect(STOCK_MOVEMENT_KINDS).toMatchInlineSnapshot(`
      [
        "sale",
        "sale_reversal",
        "waste",
        "receive",
        "add",
        "remove",
        "adjust",
        "count_variance",
        "production_in",
        "production_out",
        "return_restock",
        "transfer_out",
        "transfer_in",
        "purchase_return",
        "revalue",
      ]
    `);
    expect(STOCK_SOURCE_TYPES).toMatchInlineSnapshot(`
      [
        "order_line",
        "po_receipt_line",
        "count_line",
        "production",
        "manual",
        "transfer_line",
        "purchase_return_line",
        "import",
        "purchase_bill_line",
      ]
    `);
    for (const k of STOCK_MOVEMENT_KINDS) expect(STOCK_MOVEMENT_LABELS[k]).toBeTruthy();
  });

  it('note series kinds, each with its own mark', () => {
    expect(GST_NOTE_SERIES_KINDS).toEqual([
      'credit_note',
      'debit_note',
      'delivery_challan',
      'transfer_invoice',
    ]);
    const marks = Object.values(GST_SERIES_MARK);
    expect(new Set(marks).size).toBe(marks.length);
    expect(
      invoiceNumberFor({
        prefix: 'INV',
        financialYear: '2026-27',
        financialYearStart: 4,
        sequence: 4,
        series: 'delivery_challan',
      }).number,
    ).toBe('INV2627/T000004');
  });

  it('accounting outbox document types', () => {
    expect(ACCOUNTING_DOC_TYPES).toMatchInlineSnapshot(`
      [
        "sales_invoice",
        "sales_payment",
        "credit_note",
        "refund",
        "return_credit",
        "customer_receipt",
        "expense",
        "purchase_bill",
        "debit_note",
        "vendor_payment",
        "transfer_challan",
        "transfer_invoice",
        "stock_adjustment",
        "goods_receipt",
        "stock_movement",
        "supplier_opening",
        "wallet_entry",
        "gift_voucher",
        "opening_balance",
      ]
    `);
    expect(Object.keys(ACCOUNTING_DOC_TYPE_LANE).sort()).toEqual([...ACCOUNTING_DOC_TYPES].sort());
    expect(isAccountingDocType('purchase_bill')).toBe(true);
    expect(isAccountingDocType('invoice')).toBe(false);
    expect(isAccountingDocType(1)).toBe(false);
  });
});

describe('RX-01 error-code lane blocks', () => {
  it('one block per lane, no prefix owned twice or nested in another lane', () => {
    expect(ERROR_CODE_LANE_BLOCKS.map((b) => b.lane)).toEqual(['A', 'S', 'C', 'T', 'D', 'E', 'B']);
    const all = ERROR_CODE_LANE_BLOCKS.flatMap((b) => b.prefixes.map((p) => ({ lane: b.lane, p })));
    for (const a of all) {
      expect(a.p).toMatch(/^[A-Z][A-Z0-9_]*_$/);
      for (const b of all) {
        if (a === b) continue;
        expect(b.p.startsWith(a.p) && a.lane !== b.lane, `${a.p} (${a.lane}) vs ${b.p} (${b.lane})`).toBe(
          false,
        );
        expect(a.p === b.p, a.p).toBe(false);
      }
    }
  });

  it('existing codes under a lane prefix are the ones that lane extends', () => {
    const owned = ERROR_CODE_LIST.filter((c) => errorCodeLane(c) !== null)
      .map((c) => `${errorCodeLane(c)}:${c}`)
      .sort();
    expect(owned).toMatchInlineSnapshot(`
      [
        "A:GRN_APPROVAL_REQUIRED",
        "A:GRN_CODE_NOT_FOUND",
        "A:GRN_COST_ABOVE_PO",
        "A:GRN_INVOICE_INVALID",
        "A:GRN_LANDED_NO_LINES",
        "A:GRN_LINE_INVALID",
        "A:GRN_OVERRIDE_NOTE_REQUIRED",
        "A:PAYABLE_OPENING_LOCKED",
        "A:PAYABLE_RANGE_INVALID",
        "A:PO_ALLOCATION_BELOW_SENT",
        "A:PO_ALLOCATION_BUSY",
        "A:PO_ALLOCATION_CLOSED",
        "A:PO_ALLOCATION_INVALID",
        "A:PO_ALLOCATION_NOTHING_TO_SEND",
        "A:PO_ALLOCATION_NOT_WAREHOUSE",
        "A:PO_ALLOCATION_STOCK_LINK_CHANGED",
        "A:PO_CATALOG_ITEM_INVALID",
        "A:PO_DATES_INVALID",
        "A:PO_EMAIL_FAILED",
        "A:PO_EMAIL_REQUIRED",
        "A:PO_NOT_RECEIVABLE",
        "A:PO_NOT_SHAREABLE",
        "A:PO_STATUS_CHANGED",
        "A:PO_SUPPLIER_REQUIRED",
        "A:PO_TAX_INVALID",
        "A:PO_VARIANT_NO_STOCK_LINK",
        "A:PURCHASE_BILL_DUPLICATE_INVOICE",
        "A:PURCHASE_BILL_INVOICE_INVALID",
        "A:PURCHASE_BILL_ITC_REASON_REQUIRED",
        "A:PURCHASE_BILL_LINE_INVALID",
        "A:PURCHASE_BILL_NOT_FOUND",
        "A:PURCHASE_BILL_NOT_HELD",
        "A:PURCHASE_BILL_RANGE_INVALID",
        "A:PURCHASE_BILL_RELEASE_NOTE_REQUIRED",
        "A:PURCHASE_RETURN_BILL_INVALID",
        "A:PURCHASE_RETURN_LINE_INVALID",
        "A:PURCHASE_RETURN_NOT_FOUND",
        "A:PURCHASE_RETURN_QTY_EXCEEDED",
        "A:PURCHASE_RETURN_REASON_REQUIRED",
        "A:SUPPLIER_BRAND_MANAGED",
        "A:SUPPLIER_BRAND_NOT_FOUND",
        "A:SUPPLIER_CODE_TAKEN",
        "A:SUPPLIER_HAS_PURCHASE_ORDERS",
        "A:SUPPLIER_INVALID",
        "A:SUPPLIER_NAME_TAKEN",
        "A:SUPPLIER_PAN_MISMATCH",
        "A:SUPPLIER_STATE_INVALID",
        "A:SUPPLIER_STATE_MISMATCH",
        "A:VENDOR_PAYMENT_ALLOCATION_INVALID",
        "A:VENDOR_PAYMENT_ALREADY_VOIDED",
        "A:VENDOR_PAYMENT_DRAWER_CLOSED",
        "A:VENDOR_PAYMENT_INVALID",
        "A:VENDOR_PAYMENT_NOT_FOUND",
        "A:VENDOR_PAYMENT_OVER_ALLOCATED",
        "A:VENDOR_PAYMENT_VOID_DRAWER_CLOSED",
        "A:VENDOR_PAYMENT_VOID_REASON_REQUIRED",
        "B:FRANCHISE_ACCESS_DENIED",
        "B:FRANCHISE_ALREADY_MEMBER",
        "B:FRANCHISE_INACTIVE",
        "B:FRANCHISE_INVITE_EXISTS",
        "B:FRANCHISE_INVITE_INVALID",
        "B:FRANCHISE_JOIN_CODES_LIMIT",
        "B:FRANCHISE_JOIN_CODE_INVALID",
        "B:FRANCHISE_NO_OUTLETS",
        "B:FRANCHISE_OUTLET_SCOPE_INVALID",
        "B:HQ_RANGE_TOO_LONG",
        "B:OUTLET_HQ_ACCESS_FIXED",
        "B:OUTLET_IN_FRANCHISE",
        "B:OUTLET_NOT_ELIGIBLE",
        "B:OUTLET_NOT_IN_FRANCHISE",
        "B:OUTLET_OWNER_REQUIRED",
        "B:OUTLET_TRANSFER_INVALID",
        "C:IMPORT_FEATURE_OFF",
        "C:IMPORT_FILE_CHANGED",
        "C:IMPORT_MAPPING_INVALID",
        "C:IMPORT_OUT_OF_STEP",
        "C:IMPORT_RUN_NOT_FOUND",
        "C:IMPORT_TEMPLATE_LIMIT",
        "C:IMPORT_TOO_LARGE",
        "C:IMPORT_UNREADABLE",
        "C:LABEL_SIZE_CHART_INVALID",
        "C:VARIANT_GEN_AXES_CHANGED",
        "C:VARIANT_GEN_AXES_INVALID",
        "C:VARIANT_GEN_BARCODES_EXHAUSTED",
        "C:VARIANT_GEN_CODE_CLASH",
        "C:VARIANT_GEN_INVENTORY_OFF",
        "C:VARIANT_GEN_PRICE_ABOVE_MRP",
        "C:VARIANT_GEN_SKU_NOT_UNIQUE",
        "C:VARIANT_GEN_SKU_PATTERN",
        "C:VARIANT_GEN_STOCK_SKU_TAKEN",
        "C:VARIANT_GEN_STYLE_REQUIRED",
        "C:VARIANT_GEN_TOO_MANY",
        "D:EINVOICE_CANCEL_WINDOW_CLOSED",
        "D:EINVOICE_DOCUMENT_NOT_FOUND",
        "D:EINVOICE_IMPORT_TOO_LARGE",
        "D:EINVOICE_IMPORT_UNREADABLE",
        "D:EINVOICE_IRN_INVALID",
        "D:EINVOICE_NOTHING_TO_EXPORT",
        "D:EINVOICE_NOT_B2B_INVOICE",
        "D:EINVOICE_NOT_CANCELLABLE",
        "D:EINVOICE_NO_GSTIN",
        "D:EINVOICE_QR_MISMATCH",
        "D:EINVOICE_RANGE_INVALID",
        "D:EWAY_BILL_CANCEL_WINDOW_CLOSED",
        "D:EWAY_BILL_DOCUMENT_NOT_FOUND",
        "D:EWAY_BILL_IMPORT_TOO_LARGE",
        "D:EWAY_BILL_IMPORT_UNREADABLE",
        "D:EWAY_BILL_LOCKED",
        "D:EWAY_BILL_NOTHING_TO_EXPORT",
        "D:EWAY_BILL_NOT_CANCELLABLE",
        "D:EWAY_BILL_NO_GSTIN",
        "D:EWAY_BILL_NUMBER_INVALID",
        "D:EWAY_BILL_NUMBER_TAKEN",
        "D:EWAY_BILL_RANGE_INVALID",
        "D:EWAY_BILL_TRANSPORT_INVALID",
        "D:GSTR_2B_GSTIN_MISMATCH",
        "D:GSTR_2B_IMPORT_TOO_LARGE",
        "D:GSTR_2B_IMPORT_UNREADABLE",
        "D:GSTR_2B_PERIOD_MISMATCH",
        "D:SERIES_PREFIX_TAKEN",
        "E:ACCOUNTING_EXPORT_FAILED",
        "E:ACCOUNTING_EXPORT_NOT_READY",
        "E:ACCOUNTING_PROVIDER_UNSUPPORTED",
        "E:CUSTOMER_RECEIPT_ALREADY_VOIDED",
        "E:CUSTOMER_RECEIPT_DRAWER_CLOSED",
        "E:CUSTOMER_RECEIPT_INVALID",
        "E:CUSTOMER_RECEIPT_NOT_FOUND",
        "E:CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED",
        "E:CUSTOMER_RECEIPT_VOID_REASON_REQUIRED",
        "E:LEDGER_ACCOUNT_NOT_FOUND",
        "E:LEDGER_OPENING_BELOW_PAID",
        "E:LEDGER_OPENING_INVALID",
        "E:LEDGER_OPENING_STOCK_MISMATCH",
        "E:LEDGER_POSTING_FAILED",
        "E:LEDGER_POSTING_PENDING",
        "E:LEDGER_RANGE_INVALID",
        "E:ON_ACCOUNT_CUSTOMER_LOCKED",
        "E:ON_ACCOUNT_CUSTOMER_REQUIRED",
        "E:ON_ACCOUNT_LIMIT_EXCEEDED",
        "E:ON_ACCOUNT_NOT_ENABLED",
        "E:ON_ACCOUNT_OFFLINE_NOT_ALLOWED",
        "E:ON_ACCOUNT_REFUND_TO_ACCOUNT",
        "E:ON_ACCOUNT_TENDER_INVALID",
        "E:PERIOD_CLOSED",
        "E:PERIOD_CLOSE_BLOCKED",
        "E:PERIOD_CLOSE_INVALID",
        "E:PERIOD_LOCK_INVALID",
        "E:PERIOD_REOPEN_INVALID",
        "E:PERIOD_REOPEN_REQUIRED",
        "E:RECEIVABLE_ALLOCATION_INVALID",
        "E:RECEIVABLE_OVER_ALLOCATED",
        "E:RECEIVABLE_RANGE_INVALID",
        "E:RECEIVABLE_STATEMENT_EMAIL_REQUIRED",
        "E:TALLY_CURRENCY_UNSUPPORTED",
        "S:REPLENISH_LINE_INVALID",
        "S:REPLENISH_RULE_INVALID",
        "S:REPLENISH_RULE_MISSING",
        "S:REPLENISH_WAREHOUSE_UNAVAILABLE",
        "S:STOCK_AUDIT_APPROVAL_REQUIRED",
        "S:STOCK_AUDIT_BELOW_ZERO",
        "S:STOCK_AUDIT_CODE_NOT_FOUND",
        "S:STOCK_AUDIT_NOT_ON_COUNT",
        "S:STOCK_AUDIT_NOT_PIECES",
        "S:STOCK_AUDIT_NO_STOCK_LINK",
        "S:TRANSFER_DEST_UNPLACEABLE",
        "S:TRANSFER_INVOICE_LINE_INCOMPLETE",
        "S:TRANSFER_ITEM_NOT_TRACKED",
        "S:TRANSFER_LINE_INVALID",
        "S:TRANSFER_LINE_NO_STOCK_LINK",
        "S:TRANSFER_NEEDS_GSTIN",
        "S:TRANSFER_NEEDS_SALE",
        "S:TRANSFER_NOT_FOUND",
        "S:TRANSFER_PARTNER_INACTIVE",
        "S:TRANSFER_PARTNER_NOT_FOUND",
        "S:TRANSFER_SAME_OUTLET",
        "S:TRANSFER_SOURCE_NO_ITEM",
        "S:TRANSFER_UNIT_MISMATCH",
        "S:TRANSFER_WRONG_SIDE",
        "S:TRANSFER_WRONG_STATUS",
        "S:WAREHOUSE_NEEDS_FRANCHISE",
        "S:WAREHOUSE_NO_SALES",
        "S:WAREHOUSE_STAYS_IN_BRAND",
        "T:ALTERATION_BALANCE_DUE",
        "T:ALTERATION_CHARGE_INVALID",
        "T:ALTERATION_CHARGE_VOID",
        "T:ALTERATION_INVALID",
        "T:ALTERATION_LINE_INVALID",
        "T:ALTERATION_NOT_FOUND",
        "T:ALTERATION_OFFLINE_NOT_ALLOWED",
        "T:ALTERATION_STATUS_INVALID",
        "T:COMMISSION_RATE_INVALID",
        "T:ESTIMATE_ALREADY_CONVERTED",
        "T:ESTIMATE_INVALID",
        "T:ESTIMATE_LINE_INVALID",
        "T:ESTIMATE_LINK_NOT_FOUND",
        "T:ESTIMATE_MANUAL_LINES",
        "T:ESTIMATE_NOTHING_TO_CONVERT",
        "T:ESTIMATE_NOT_FOUND",
        "T:ESTIMATE_PREFIX_INVALID",
        "T:ESTIMATE_REPRICED",
        "T:ESTIMATE_STAFF_DISABLED",
        "T:ESTIMATE_STATUS_INVALID",
        "T:LINE_DISCOUNT_CREATE_ONLY",
        "T:LINE_DISCOUNT_INVALID",
        "T:PROMOTION_BRAND_OWNED",
        "T:PROMOTION_INVALID",
        "T:PROMOTION_LIMIT_REACHED",
        "T:PROMOTION_NOT_FOUND",
        "T:RETAIL_TILL_STAFF_REFUND_METHOD",
        "T:RETAIL_TILL_STAFF_RETURN_LIMIT",
        "T:SALESPERSON_INVALID",
        "T:VOUCHER_CODE_INVALID",
        "T:VOUCHER_CURRENCY_MISMATCH",
        "T:VOUCHER_EXPIRED",
        "T:VOUCHER_INSUFFICIENT",
        "T:VOUCHER_ISSUE_INVALID",
        "T:VOUCHER_NOT_ACTIVE",
        "T:VOUCHER_NOT_FOUND",
        "T:VOUCHER_OFFLINE_NOT_ALLOWED",
        "T:VOUCHER_REFUND_TO_VOUCHER",
        "T:VOUCHER_TENDER_INVALID",
        "T:VOUCHER_VOID_INVALID",
        "T:WALLET_CURRENCY_MISMATCH",
        "T:WALLET_CUSTOMER_REQUIRED",
        "T:WALLET_DRAWER_CLOSED",
        "T:WALLET_INSUFFICIENT",
        "T:WALLET_NOT_FOUND",
        "T:WALLET_OFFLINE_NOT_ALLOWED",
        "T:WALLET_REFUND_TO_WALLET",
        "T:WALLET_TENDER_INVALID",
        "T:WALLET_TOP_UP_INVALID",
      ]
    `);
  });
});

describe('RX-01 registry slugs', () => {
  const RX01 = {
    purchasing: 'GROWTH',
    'stock-transfers': 'ENTERPRISE',
    'accounting-ledgers': 'PRO',
    einvoice: 'PRO',
    promotions: 'GROWTH',
    alterations: 'GROWTH',
  } as const;
  /** Slugs whose screen has shipped (RX-24: `einvoice`; RX-04: `purchasing`; RX-21: `promotions`). */
  const BACKED: ReadonlySet<string> = new Set([
    'einvoice',
    'purchasing',
    'stock-transfers',
    'promotions',
    // RX-30: Finance › Books.
    'accounting-ledgers',
    // RX-49: Operations › Alterations.
    'alterations',
  ]);

  it('are registered at the §8 Q8 tiers, offered to retail, unbacked until built', () => {
    for (const [slug, tier] of Object.entries(RX01)) {
      const f = getFeatureBySlug(slug);
      expect(f?.minimumTier, slug).toBe(tier);
      expect(f?.backed, slug).toBe(BACKED.has(slug) ? true : false);
      expect(f?.planOnly, slug).toBeFalsy();
      expect(BUSINESS_TYPE_CONFIGS.retail.availableFeatures, slug).toContain(slug);
    }
    expect(getFeatureBySlug('einvoice-gsp')).toBeUndefined();
  });

  it('an unbacked toggle is never offered, even at ENTERPRISE', () => {
    const offered = getAvailableFeatures('ENTERPRISE', 'retail').map((f) => f.slug);
    for (const slug of Object.keys(RX01)) {
      if (BACKED.has(slug)) expect(offered).toContain(slug);
      else expect(offered).not.toContain(slug);
    }
    expect(offered).toContain('inventory');
  });

  it('only purchasing has an alias, and inventory covers it', () => {
    expect(FEATURE_REGISTRY.filter((f) => f.coveredBy).map((f) => [f.slug, f.coveredBy])).toEqual([
      ['purchasing', ['inventory']],
    ]);
    expect(featureSwitchedOn('purchasing', ['inventory'])).toBe(true);
    expect(featureSwitchedOn('purchasing', ['purchasing'])).toBe(true);
    expect(featureSwitchedOn('purchasing', ['menu'])).toBe(false);
    // An alias is one-way.
    expect(featureSwitchedOn('inventory', ['purchasing'])).toBe(false);
  });

  it('can() honours the alias, even for a type not offered purchasing, and still checks the plan', () => {
    const ctx: CapabilityContext = {
      role: 'manager',
      businessType: 'salon',
      businessStatus: 'active',
      enabledFeatures: ['pos', 'orders', 'inventory'],
      planFeatures: { purchasing: true, inventory: true },
    };
    expect(can(ctx, { features: ['purchasing'] })).toEqual({ allowed: true });
    expect(
      can({ ...ctx, enabledFeatures: ['pos', 'orders'] }, { features: ['purchasing'] }),
    ).toMatchObject({ allowed: false, reason: 'feature_unavailable_for_type' });
    expect(
      can({ ...ctx, businessType: 'retail', enabledFeatures: ['pos'] }, { features: ['purchasing'] }),
    ).toMatchObject({ allowed: false, reason: 'feature_disabled' });
    expect(
      can({ ...ctx, planFeatures: { purchasing: false, inventory: false } }, { features: ['purchasing'] }),
    ).toMatchObject({ allowed: false, reason: 'plan' });
  });
});

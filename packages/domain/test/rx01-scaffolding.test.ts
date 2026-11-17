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
    // The list lives in __snapshots__ (it grows with every lane's codes).
    expect(owned).toMatchSnapshot();
  });
});

describe('RX-01 registry slugs', () => {
  const RX01 = {
    purchasing: 'GROWTH',
    // Pricing v4 (DECISIONS #7): was ENTERPRISE.
    'stock-transfers': 'GROWTH',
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

  it('the aliases: inventory covers purchasing and simple stock, loyalty covers loyalty-lite', () => {
    expect(FEATURE_REGISTRY.filter((f) => f.coveredBy).map((f) => [f.slug, f.coveredBy])).toEqual([
      ['simple-stock', ['inventory']],
      ['loyalty-lite', ['loyalty']],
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

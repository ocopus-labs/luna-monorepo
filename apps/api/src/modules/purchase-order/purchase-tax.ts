import {
  checkGstin,
  claimsInputTaxCredit,
  currentTaxRuleSet,
  evaluateTaxRules,
  inventorySettingsOf,
  registeredGstinOf,
  taxRuleSupplyDate,
} from '@ocopus/domain';
import { dec, roundMoney, ZERO, type Decimal } from 'src/lib/inventory';

/**
 * GST on a purchase order (RX-03, retail-erp-plan §6 lane A). Pure: no I/O.
 *
 * Goods are supplied where they are delivered (IGST Act s.10(1)(a)), and a PO
 * is delivered to the ordering outlet, so the place of supply is the outlet's
 * state. A supplier in that state charges CGST + SGST; one in another state
 * charges IGST. The server decides it from the supplier's state code (RX-02,
 * from its GSTIN or typed) and the outlet's; the client never sends it.
 *
 * Rounding is per head, per line, half-up to the paisa: CGST and SGST are
 * each `taxable × rate ÷ 2 ÷ 100` rounded on its own (so they are always
 * equal), IGST `taxable × rate ÷ 100`. The order's heads are the sums of its
 * lines' heads, and its total is the taxable value plus the heads exactly
 * (a SQL CHECK holds that line).
 */

export type PurchaseSupplyType = 'intra' | 'inter';

/** What the business row says about GST on its purchases. */
export interface PurchaseTaxContext {
  /** The business is on India GST (`settings.tax.regime = gst_india`). */
  gst: boolean;
  /**
   * It may claim ITC at all (`claimsInputTaxCredit`: never on composition;
   * not by default for food types, which charge 5 % without ITC).
   */
  claimsItc: boolean;
  /** The outlet's GST state code (its GSTIN's, else Settings › Tax state). */
  placeOfSupply: string | null;
  /** The rate an item without its own rate falls back to (Settings › Tax). */
  defaultTaxRate: number;
  /** Owner approval above this total (with GST); 0 = off. */
  approvalThreshold: number;
}

const STATE = /^\d{2}$/;

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The purchase tax context of a business from its `settings` JSON. The
 * outlet's state is its registered GSTIN's first two digits (RX-23
 * `registeredGstinOf`), else the GST state typed in Settings › Tax, else
 * unknown (then every purchase is treated as intra-state).
 */
export function purchaseTaxContextOf(
  settings: unknown,
  businessType?: string | null,
): PurchaseTaxContext {
  const tax = recordOf(recordOf(settings).tax);
  const gst = tax.regime === 'gst_india';
  const gstin = registeredGstinOf(settings);
  const fromGstin = gstin ? checkGstin(gstin) : null;
  const region =
    typeof tax.regionCode === 'string' && STATE.test(tax.regionCode.trim())
      ? tax.regionCode.trim()
      : null;
  const rate = Number(tax.defaultTaxRate);
  return {
    gst,
    claimsItc: claimsInputTaxCredit(tax, businessType),
    placeOfSupply: gst
      ? fromGstin && fromGstin.valid
        ? fromGstin.stateCode
        : region
      : null,
    defaultTaxRate:
      Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : 0,
    approvalThreshold: inventorySettingsOf(settings).poApprovalThreshold,
  };
}

/**
 * Intra- or inter-state, or null when the business is not on GST. A supplier
 * or outlet without a known state is treated as intra-state: an unregistered
 * local supplier is the common case, and IGST is only right when both states
 * are known and differ.
 */
export function purchaseSupplyType(
  ctx: Pick<PurchaseTaxContext, 'gst' | 'placeOfSupply'>,
  supplierStateCode: string | null | undefined,
): PurchaseSupplyType | null {
  if (!ctx.gst) return null;
  const supplier =
    supplierStateCode && STATE.test(supplierStateCode)
      ? supplierStateCode
      : null;
  return ctx.placeOfSupply && supplier && supplier !== ctx.placeOfSupply
    ? 'inter'
    : 'intra';
}

/**
 * The supply type a purchase order's GST heads are split on (QA INV-2): the
 * order's supply type, or none when its supplier has no valid GSTIN.
 *
 * A person not registered under GST can't collect tax (CGST Act s.32(1)) and
 * issues a bill of supply, not a tax invoice, so an order to one carries no
 * GST and there is no input tax to claim (s.16(2)(a)). That is what the bill
 * for the same goods computes (`purchase-bill-core` `rateOf`), so the order,
 * its HQ open value and the bill agree. Reverse charge doesn't put the tax
 * back on the order: since 1 February 2019 s.9(4) applies only to notified
 * classes of registered recipients (Notification 07/2019-Central Tax (Rate):
 * real-estate promoters), and s.9(3) only to notified goods and services;
 * the recipient self-assesses either on its own return, not as part of the
 * supplier's price. The line keeps its rate (the item's), so the heads come
 * back when the supplier's GSTIN is added and the order is re-taxed (on a
 * supplier change and at send). No supplier yet (a draft) is priced as if
 * registered: an estimate until one is picked.
 */
export function purchaseHeadsSupply(
  supply: PurchaseSupplyType | null,
  supplier: { taxId: string | null } | null,
): PurchaseSupplyType | null {
  if (!supply || !supplier) return supply;
  return checkGstin(supplier.taxId).valid ? supply : null;
}

/**
 * Whether a stored order shows as "no GST: supplier not registered" (QA
 * INV-2): on GST, no head charged, and either some line carries a rate (only
 * `purchaseHeadsSupply` leaves rated lines without heads) or the supplier has
 * no valid GSTIN. Decided from what the order stored first, so a GSTIN
 * changed after sending can't contradict the order's own total.
 */
export function poTaxedAsUnregistered(po: {
  supplyType: string | null;
  cgstAmount?: string | null;
  sgstAmount?: string | null;
  igstAmount?: string | null;
  supplier?: { taxId?: string | null } | null;
  lines: ReadonlyArray<{ gstRate: string }>;
}): boolean {
  if (po.supplyType == null) return false;
  const heads = [po.cgstAmount, po.sgstAmount, po.igstAmount];
  // Heads hidden (no cost access): nothing to decide from.
  if (heads.some((v) => v == null)) return false;
  if (!heads.every((v) => Number(v) === 0)) return false;
  return (
    po.lines.some((l) => Number(l.gstRate) > 0) ||
    (!!po.supplier && !checkGstin(po.supplier.taxId ?? null).valid)
  );
}

export interface GstHeads {
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
}

const NO_TAX: GstHeads = { cgst: ZERO, sgst: ZERO, igst: ZERO };

/** One line's GST heads, each rounded half-up to the paisa on its own. */
export function lineGstHeads(
  taxable: Decimal,
  ratePct: Decimal,
  supply: PurchaseSupplyType | null,
): GstHeads {
  if (!supply || ratePct.lte(0) || taxable.lte(0)) return NO_TAX;
  if (supply === 'inter') {
    return {
      cgst: ZERO,
      sgst: ZERO,
      igst: roundMoney(taxable.mul(ratePct).div(100)),
    };
  }
  const half = roundMoney(taxable.mul(ratePct).div(200));
  return { cgst: half, sgst: half, igst: ZERO };
}

export interface PurchaseTotals {
  taxable: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  total: Decimal;
}

/** The order's totals: sums of the lines' rounded values (no re-rounding). */
export function purchaseTotals(
  lines: ReadonlyArray<{ taxable: Decimal } & GstHeads>,
): PurchaseTotals {
  let taxable = ZERO;
  let cgst = ZERO;
  let sgst = ZERO;
  let igst = ZERO;
  for (const l of lines) {
    taxable = taxable.add(l.taxable);
    cgst = cgst.add(l.cgst);
    sgst = sgst.add(l.sgst);
    igst = igst.add(l.igst);
  }
  return {
    taxable,
    cgst,
    sgst,
    igst,
    total: taxable.add(cgst).add(sgst).add(igst),
  };
}

/**
 * The default GST rate of a catalog line (TAX-1): the item's own rate, else
 * the business default, through the rate rules in force on the order date
 * at the line's per-unit taxable value (apparel and footwear: 5 % up to
 * ₹2,500 a piece, 18 % above). The supplier's per-unit price is the value
 * its invoice is rated on. Zero when the business is not on GST.
 */
export function defaultPurchaseGstRate(
  ctx: Pick<PurchaseTaxContext, 'gst' | 'defaultTaxRate'>,
  line: {
    hsn?: string | null;
    taxCategory?: string | null;
    customTaxRate?: number | null;
    quantity: Decimal;
    taxable: Decimal;
  },
  orderDate: Date,
): number {
  if (!ctx.gst) return 0;
  const configured =
    typeof line.customTaxRate === 'number' &&
    Number.isFinite(line.customTaxRate) &&
    line.customTaxRate >= 0 &&
    line.customTaxRate <= 100
      ? line.customTaxRate
      : ctx.defaultTaxRate;
  const set = currentTaxRuleSet('gst_india');
  if (!set) return configured;
  // `orderDate` is the business-tz calendar date at UTC midnight; read it as
  // that date (not shifted by the rule set's offset).
  const supplyDate =
    taxRuleSupplyDate({ utcOffsetMinutes: 0 }, orderDate) ??
    orderDate.toISOString().slice(0, 10);
  return evaluateTaxRules(
    set,
    {
      ...(line.hsn ? { hsn: line.hsn } : {}),
      ...(line.taxCategory ? { taxCategory: line.taxCategory } : {}),
      configuredRate: configured,
      quantity: line.quantity.toNumber(),
      taxableValue: line.taxable.toNumber(),
    },
    supplyDate,
  ).rate;
}

/** `dec` of a stored rate, for callers that read `gst_rate` back. */
export const rateOf = (v: unknown): Decimal => dec((v ?? 0) as string);

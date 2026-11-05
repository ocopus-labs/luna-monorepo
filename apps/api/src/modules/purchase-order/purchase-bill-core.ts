import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  ITC_USER_BLOCK_REASONS,
  indianFinancialYearOf,
  isPurchaseGstRate,
  itcClaimDeadline,
  type ItcBlockReason,
  type PurchaseBillLineKind,
  type PurchaseBillMatchStatus,
} from '@ocopus/domain';
import {
  dec,
  roundMoney,
  roundPrice,
  roundQty,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import { lineGstHeads, type PurchaseSupplyType } from './purchase-tax';

/**
 * Purchase bills (RX-05, retail-erp-plan §6 lane A): the pure arithmetic.
 * No I/O; every amount is a `Prisma.Decimal` computed here from the receipt
 * rows the service read under lock and the bill as entered. Client totals
 * are never read.
 *
 * **3-way match.** Each goods line bills a receipt line (GRN). Quantity is
 * matched against what that receipt line still has unbilled: billing up to
 * `received × (1 + billQtyTolerancePct %) − already billed` is within (the
 * allowance is shared by every bill of the line); more is `qty_over`.
 * Price is matched against the reference price: the PO line's price (what an
 * owner approved, or the order said), or the GRN's price for a direct
 * receipt or one where an owner accepted a higher price at receipt (RX-04
 * cost override). A price more than `billPriceTolerancePct %` above or below
 * it is `price_over` / `price_under`. The receipt's freight and other charges
 * are billed once per receipt by a `charges` line, matched against what the
 * GRN spread into stock with the same price tolerance (RX-04 deferred: freight
 * is not capped by the PO approval; the match is where it is checked). Any
 * line out of tolerance holds the whole bill.
 *
 * **Tax.** CGST + SGST when the supplier's state is the outlet's, IGST when
 * they differ (`purchaseSupplyType`, RX-03), per head per line half-up to the
 * paisa (`lineGstHeads`); the bill's heads are the sums of its lines'.
 *
 * **ITC.** A line's input tax is claimable unless (in this order) the business
 * is not on GST, it claims no ITC at all (`no_itc_scheme`: composition, or a
 * food business on the 5 % restaurant rate, `claimsInputTaxCredit`), the
 * supplier has no valid GSTIN (s.16(2)(a)), the bill is
 * entered after the s.16(4) deadline (30 November after the invoice's
 * financial year), or the person marked it blocked under s.17(5) (reason
 * required). The bill keeps claimable tax per head and the blocked total.
 *
 * **Price variance.** `variance = taxable − GRN value` per line, where the GRN
 * value is the matched quantity at the receipt's price (charges: the receipt's
 * charges). On posting it is split (`splitVariance`):
 * - the part for quantity billed beyond what was received (`qty × price` of
 *   the excess) goes to the variance account: it never entered stock;
 * - the price part (`matched qty × (bill price − GRN price)`) is moved into
 *   stock value for the share of the matched quantity still on hand (on hand
 *   is shared out across the bill's lines of one item in line order), and the
 *   rest — the goods already sold or used — to the variance account. A credit
 *   never takes stock value below zero (the excess goes to the account);
 * - charges variance goes to the variance account (the charges were spread
 *   over the receipt's lines at GRN; re-spreading after part is sold is not
 *   attributable). Revaluation then sets the weighted average exactly
 *   (`postRevaluations`).
 */

export interface BillContext {
  /** The business is on India GST. */
  gst: boolean;
  /**
   * The business may claim input tax at all (`claimsInputTaxCredit`): false
   * on composition and, by default, for food types (5 % without ITC).
   */
  claimsItc: boolean;
  supplyType: PurchaseSupplyType | null;
  /** The supplier has a valid GSTIN (tax invoice from a registered person). */
  supplierRegistered: boolean;
  /** Entered after the s.16(4) deadline for the invoice date. */
  itcTimeBarred: boolean;
  qtyTolerancePct: Decimal;
  priceTolerancePct: Decimal;
  /** The rate a goods line without one (and no PO rate) falls back to. */
  defaultTaxRate: number;
}

/** One receipt line as read under lock, with what other bills already took. */
export interface GoodsSource {
  receiptId: string;
  receiptLineId: string;
  inventoryItemId: string;
  description: string;
  unit: string;
  /** Good quantity received, purchase unit. */
  qty: Decimal;
  qtyBase: Decimal;
  /** On held and posted bills already (this bill excluded). */
  billedQty: Decimal;
  /** The receipt's price per purchase unit (before landed charges). */
  grnUnitCost: Decimal;
  /** The price the bill is matched against (see refUnitPriceOf). */
  refUnitPrice: Decimal;
  /** The PO line's rate and HSN, as defaults. */
  gstRate: Decimal | null;
  hsnCode: string | null;
}

export interface ChargesSource {
  receiptId: string;
  grnNumber: string;
  /** freight + other charges spread at GRN. */
  charges: Decimal;
  /** Another held or posted bill already billed them. */
  billed: boolean;
}

export interface BillLineInput {
  kind: PurchaseBillLineKind;
  receiptLineId?: string;
  receiptId?: string;
  /** Goods: billed quantity in the receipt line's unit. Charges: ignored (1). */
  quantity?: number;
  /** Goods: price per unit before GST. Charges: the charges billed. */
  unitPrice: number;
  gstRate?: number;
  hsnCode?: string;
  itcEligible?: boolean;
  itcBlockReason?: string;
}

export interface ComputedBillLine {
  index: number;
  kind: PurchaseBillLineKind;
  receiptId: string;
  receiptLineId: string | null;
  inventoryItemId: string | null;
  description: string;
  hsnCode: string | null;
  unit: string | null;
  qty: Decimal;
  qtyBase: Decimal;
  unitPrice: Decimal;
  taxable: Decimal;
  gstRate: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  itcEligible: boolean;
  itcBlockReason: ItcBlockReason | null;
  refUnitPrice: Decimal;
  grnUnitCost: Decimal | null;
  matchedQty: Decimal;
  /** matchedQty in base units (goods), for the on-hand share. */
  matchedQtyBase: Decimal;
  grnValue: Decimal;
  matchStatus: PurchaseBillMatchStatus;
  variance: Decimal;
  /** Of the variance: the part for quantity billed beyond what was received. */
  qtyVariance: Decimal;
}

export interface BillTotals {
  taxable: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  roundOff: Decimal;
  total: Decimal;
  itcCgst: Decimal;
  itcSgst: Decimal;
  itcIgst: Decimal;
  itcBlocked: Decimal;
  grnValue: Decimal;
  variance: Decimal;
}

export interface ComputedBill {
  lines: ComputedBillLine[];
  totals: BillTotals;
  matchStatus: 'matched' | 'mismatch';
}

/** The most one bill may hold (the 14,2 money columns). */
const MAX_BILL_VALUE = '999999999999.99';

export const lineInvalid = (index: number, reason: string, message: string) =>
  new UnprocessableEntityException({
    code: 'PURCHASE_BILL_LINE_INVALID',
    message,
    details: { index, reason },
  });

/**
 * The price a bill line is matched against: the receipt's price when an owner
 * accepted it above the PO price (RX-04 override) or there is no PO line;
 * else the PO line's price.
 */
export function refUnitPriceOf(
  grnUnitCost: Decimal,
  poUnitPrice: Decimal | null,
  costOverridden: boolean,
): Decimal {
  return costOverridden || poUnitPrice == null ? grnUnitCost : poUnitPrice;
}

/** within / over / under the tolerance band around `ref` (Decimal). */
export function priceVerdict(
  price: Decimal,
  ref: Decimal,
  tolerancePct: Decimal,
): 'within' | 'over' | 'under' {
  const band = ref.mul(tolerancePct).div(100);
  if (price.gt(ref.add(band))) return 'over';
  if (price.lt(ref.sub(band))) return 'under';
  return 'within';
}

function matchStatusOf(
  qtyOver: boolean,
  price: 'within' | 'over' | 'under',
): PurchaseBillMatchStatus {
  if (qtyOver && price !== 'within') return 'qty_and_price';
  if (qtyOver) return 'qty_over';
  if (price === 'over') return 'price_over';
  if (price === 'under') return 'price_under';
  return 'matched';
}

/** The reason the server blocks every line of the bill by itself, in order; null = none. */
function serverItcBlock(ctx: BillContext): ItcBlockReason | null {
  if (!ctx.gst) return 'not_on_gst';
  if (!ctx.claimsItc) return 'no_itc_scheme';
  if (!ctx.supplierRegistered) return 'no_supplier_gstin';
  return ctx.itcTimeBarred ? 'time_barred' : null;
}

function itcOf(
  ctx: BillContext,
  input: BillLineInput,
  index: number,
): { eligible: boolean; reason: ItcBlockReason | null } {
  const blocked = serverItcBlock(ctx);
  if (blocked) return { eligible: false, reason: blocked };
  if (input.itcEligible === false) {
    const r = input.itcBlockReason;
    if (!r || !(ITC_USER_BLOCK_REASONS as readonly string[]).includes(r)) {
      throw new UnprocessableEntityException({
        code: 'PURCHASE_BILL_ITC_REASON_REQUIRED',
        message:
          'Say why this line’s input tax can’t be claimed: pick the blocked credit, or Other.',
        details: { index },
      });
    }
    return { eligible: false, reason: r as ItcBlockReason };
  }
  return { eligible: true, reason: null };
}

function rateOf(
  ctx: BillContext,
  requested: number | undefined,
  fallback: Decimal,
  index: number,
): Decimal {
  if (!ctx.gst) return ZERO;
  // An unregistered supplier issues a bill of supply and can't charge GST
  // (CGST Act s.32): no tax by default, and a rate is refused (add the
  // supplier's GSTIN if it has one).
  if (!ctx.supplierRegistered) {
    if (requested != null && requested > 0) {
      throw lineInvalid(
        index,
        'unregistered_gst',
        'This supplier has no GSTIN, so its bill can’t charge GST. Add its GSTIN to the supplier first if it has one.',
      );
    }
    return ZERO;
  }
  if (requested == null) return fallback;
  if (!isPurchaseGstRate(requested)) {
    throw lineInvalid(
      index,
      'gst_rate',
      `${requested} % isn’t a GST rate. Pick the rate on the supplier’s invoice.`,
    );
  }
  return dec(requested);
}

/**
 * Compute a bill from its lines and the sources they bill. Throws 422 for a
 * line that names no source, the wrong kind, or a source twice; charges
 * already billed; a bill too large for one document.
 */
export function computeBill(
  ctx: BillContext,
  inputs: readonly BillLineInput[],
  goods: ReadonlyMap<string, GoodsSource>,
  charges: ReadonlyMap<string, ChargesSource>,
  roundOffInput: number | undefined,
): ComputedBill {
  const seenLines = new Set<string>();
  const seenCharges = new Set<string>();
  const out: ComputedBillLine[] = [];
  // Goods first so a charges line without its own rate can take the highest.
  let maxGoodsRate = ZERO;
  const goodsRates = new Map<number, Decimal>();
  inputs.forEach((l, index) => {
    if (l.kind !== 'goods') return;
    const src = l.receiptLineId ? goods.get(l.receiptLineId) : undefined;
    const fallback = src?.gstRate ?? dec(ctx.defaultTaxRate);
    const r = rateOf(ctx, l.gstRate, fallback, index);
    goodsRates.set(index, r);
    if (r.gt(maxGoodsRate)) maxGoodsRate = r;
  });

  inputs.forEach((l, index) => {
    const itc = itcOf(ctx, l, index);
    const unitPrice = roundPrice(dec(l.unitPrice));
    if (l.kind === 'goods') {
      if (!l.receiptLineId) {
        throw lineInvalid(
          index,
          'source',
          'Pick the received line this bills.',
        );
      }
      const src = goods.get(l.receiptLineId);
      if (!src) {
        throw lineInvalid(
          index,
          'unknown',
          'A line bills a received item that is not on this supplier’s receipts. Reload and pick it again.',
        );
      }
      if (seenLines.has(src.receiptLineId)) {
        throw lineInvalid(
          index,
          'duplicate',
          `${src.description} is on this bill twice. Enter it once with the total.`,
        );
      }
      seenLines.add(src.receiptLineId);
      const qty = roundQty(dec(l.quantity ?? 0));
      if (qty.lte(0)) {
        throw lineInvalid(
          index,
          'nothing',
          `Enter how many ${src.description} the invoice bills.`,
        );
      }
      const factor = src.qty.gt(0) ? src.qtyBase.div(src.qty) : dec(1);
      const unbilled = maxDec(src.qty.sub(src.billedQty), ZERO);
      const matchedQty = minDec(qty, unbilled);
      // The cap is cumulative: received plus the tolerance, less everything
      // already billed (another bill that used the allowance leaves none).
      const allowance = src.qty.mul(ctx.qtyTolerancePct).div(100);
      const qtyOver = qty.gt(src.qty.add(allowance).sub(src.billedQty));
      const verdict = priceVerdict(
        unitPrice,
        src.refUnitPrice,
        ctx.priceTolerancePct,
      );
      const taxable = roundMoney(qty.mul(unitPrice));
      const rate = goodsRates.get(index) ?? ZERO;
      const heads = lineGstHeads(taxable, rate, ctx.supplyType);
      const grnValue = roundMoney(matchedQty.mul(src.grnUnitCost));
      const variance = taxable.sub(grnValue);
      const qtyVariance = taxable.sub(roundMoney(matchedQty.mul(unitPrice)));
      out.push({
        index,
        kind: 'goods',
        receiptId: src.receiptId,
        receiptLineId: src.receiptLineId,
        inventoryItemId: src.inventoryItemId,
        description: src.description,
        hsnCode: l.hsnCode?.trim() || src.hsnCode,
        unit: src.unit,
        qty,
        qtyBase: roundQty(qty.mul(factor)),
        unitPrice,
        taxable,
        gstRate: rate,
        ...heads,
        itcEligible: itc.eligible,
        itcBlockReason: itc.reason,
        refUnitPrice: src.refUnitPrice,
        grnUnitCost: src.grnUnitCost,
        matchedQty,
        matchedQtyBase: roundQty(matchedQty.mul(factor)),
        grnValue,
        matchStatus: matchStatusOf(qtyOver, verdict),
        variance,
        qtyVariance,
      });
      return;
    }
    // Charges: one receipt's freight and other charges, billed once.
    if (!l.receiptId) {
      throw lineInvalid(
        index,
        'source',
        'Pick the receipt whose charges this bills.',
      );
    }
    const src = charges.get(l.receiptId);
    if (!src) {
      throw lineInvalid(
        index,
        'unknown',
        'A line bills charges of a receipt that is not this supplier’s. Reload and pick it again.',
      );
    }
    if (seenCharges.has(src.receiptId)) {
      throw lineInvalid(
        index,
        'duplicate',
        `The charges of ${src.grnNumber} are on this bill twice. Enter them once.`,
      );
    }
    seenCharges.add(src.receiptId);
    if (src.billed) {
      throw lineInvalid(
        index,
        'charges_billed',
        `The charges of ${src.grnNumber} are already on another bill.`,
      );
    }
    const taxable = roundMoney(unitPrice);
    if (taxable.lte(0)) {
      throw lineInvalid(
        index,
        'nothing',
        'Enter the freight and other charges the invoice bills.',
      );
    }
    const rate = rateOf(ctx, l.gstRate, maxGoodsRate, index);
    const heads = lineGstHeads(taxable, rate, ctx.supplyType);
    const verdict = priceVerdict(taxable, src.charges, ctx.priceTolerancePct);
    out.push({
      index,
      kind: 'charges',
      receiptId: src.receiptId,
      receiptLineId: null,
      inventoryItemId: null,
      description: `Freight and other charges · ${src.grnNumber}`,
      hsnCode: l.hsnCode?.trim() || null,
      unit: null,
      qty: dec(1),
      qtyBase: ZERO,
      unitPrice: taxable,
      taxable,
      gstRate: rate,
      ...heads,
      itcEligible: itc.eligible,
      itcBlockReason: itc.reason,
      refUnitPrice: src.charges,
      grnUnitCost: null,
      matchedQty: ZERO,
      matchedQtyBase: ZERO,
      grnValue: src.charges,
      matchStatus: matchStatusOf(false, verdict),
      variance: taxable.sub(src.charges),
      qtyVariance: ZERO,
    });
  });

  const roundOff = roundMoney(dec(roundOffInput ?? 0));
  if (roundOff.abs().gt(1)) {
    throw lineInvalid(
      0,
      'round_off',
      'Round-off can be at most ₹1 either way.',
    );
  }
  const t: BillTotals = {
    taxable: ZERO,
    cgst: ZERO,
    sgst: ZERO,
    igst: ZERO,
    roundOff,
    total: ZERO,
    itcCgst: ZERO,
    itcSgst: ZERO,
    itcIgst: ZERO,
    itcBlocked: ZERO,
    grnValue: ZERO,
    variance: ZERO,
  };
  for (const l of out) {
    t.taxable = t.taxable.add(l.taxable);
    t.cgst = t.cgst.add(l.cgst);
    t.sgst = t.sgst.add(l.sgst);
    t.igst = t.igst.add(l.igst);
    t.grnValue = t.grnValue.add(l.grnValue);
    if (l.itcEligible) {
      t.itcCgst = t.itcCgst.add(l.cgst);
      t.itcSgst = t.itcSgst.add(l.sgst);
      t.itcIgst = t.itcIgst.add(l.igst);
    } else {
      t.itcBlocked = t.itcBlocked.add(l.cgst).add(l.sgst).add(l.igst);
    }
  }
  t.total = t.taxable.add(t.cgst).add(t.sgst).add(t.igst).add(roundOff);
  t.variance = t.taxable.sub(t.grnValue);
  if (t.total.abs().gt(MAX_BILL_VALUE) || t.taxable.gt(MAX_BILL_VALUE)) {
    throw lineInvalid(
      0,
      'too_large',
      'This bill is too large for one document. Split it.',
    );
  }
  if (t.total.lt(0)) {
    throw lineInvalid(0, 'nothing', 'This bill bills nothing.');
  }
  return {
    lines: out,
    totals: t,
    matchStatus: out.every((l) => l.matchStatus === 'matched')
      ? 'matched'
      : 'mismatch',
  };
}

function maxDec(a: Decimal, b: Decimal): Decimal {
  return a.gt(b) ? a : b;
}
function minDec(a: Decimal, b: Decimal): Decimal {
  return a.lt(b) ? a : b;
}

/** An item's stock as locked for the split. */
export interface ItemOnHand {
  stockBase: Decimal;
  avgCostBase: Decimal;
  trackStock: boolean;
}

export interface VarianceSplit {
  /** Per line, in input order: moved into stock value, and to the account. */
  lines: Array<{ revalued: Decimal; varianceAccount: Decimal }>;
  revalued: Decimal;
  varianceAccount: Decimal;
}

/**
 * Split each line's variance between stock value and the variance account
 * (see the file comment). `items` are the bill's items as locked now.
 */
export function splitVariance(
  lines: ReadonlyArray<
    Pick<
      ComputedBillLine,
      'kind' | 'inventoryItemId' | 'variance' | 'qtyVariance' | 'matchedQtyBase'
    >
  >,
  items: ReadonlyMap<string, ItemOnHand>,
): VarianceSplit {
  const qtyPool = new Map<string, Decimal>();
  const valuePool = new Map<string, Decimal>();
  for (const [id, it] of items) {
    const held = it.stockBase.gt(0) ? it.stockBase : ZERO;
    qtyPool.set(id, held);
    valuePool.set(id, held.mul(it.avgCostBase));
  }
  let revaluedTotal = ZERO;
  let accountTotal = ZERO;
  const out = lines.map((l) => {
    let revalued = ZERO;
    const item = l.inventoryItemId ? items.get(l.inventoryItemId) : undefined;
    const pricePart = l.variance.sub(l.qtyVariance);
    if (
      l.kind === 'goods' &&
      item?.trackStock &&
      !pricePart.isZero() &&
      l.matchedQtyBase.gt(0)
    ) {
      const id = l.inventoryItemId ?? '';
      const pool = qtyPool.get(id) ?? ZERO;
      const take = pool.lt(l.matchedQtyBase) ? pool : l.matchedQtyBase;
      qtyPool.set(id, pool.sub(take));
      if (take.gt(0)) {
        revalued = roundMoney(pricePart.mul(take).div(l.matchedQtyBase));
        const value = valuePool.get(id) ?? ZERO;
        if (revalued.lt(0) && revalued.abs().gt(value)) {
          // Never below zero stock value: what doesn't fit goes to the account.
          revalued = value
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN)
            .negated();
        }
        valuePool.set(id, value.add(revalued));
      }
    }
    const varianceAccount = l.variance.sub(revalued);
    revaluedTotal = revaluedTotal.add(revalued);
    accountTotal = accountTotal.add(varianceAccount);
    return { revalued, varianceAccount };
  });
  return { lines: out, revalued: revaluedTotal, varianceAccount: accountTotal };
}

const invoiceInvalid = (field: string, message: string) =>
  new UnprocessableEntityException({
    code: 'PURCHASE_BILL_INVOICE_INVALID',
    message,
    details: { field },
  });

/** The supplier invoice number as printed (trimmed), or 422. */
export function invoiceNoOf(value: string | null | undefined): string {
  const v = value?.trim();
  if (!v) {
    throw invoiceInvalid(
      'supplierInvoiceNo',
      'Enter the invoice number printed on the supplier’s bill.',
    );
  }
  return v;
}

/**
 * The invoice date as the `@db.Date` value and its key: a real calendar
 * date, not after today in the business's time zone.
 */
export function billInvoiceDateOf(
  key: string | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): { date: Date; key: string } {
  const k = key?.trim() ?? '';
  const d = new Date(`${k}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(k) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== k
  ) {
    throw invoiceInvalid(
      'supplierInvoiceDate',
      'The invoice date isn’t a date. Pick it again.',
    );
  }
  if (k > formatDateOnlyInTz(now, timeZone)) {
    throw invoiceInvalid(
      'supplierInvoiceDate',
      'The invoice date can’t be in the future.',
    );
  }
  return { date: d, key: k };
}

/** Due date: the invoice date plus the supplier's credit days. */
export function dueDateOf(invoiceDate: Date, creditDays: number): Date {
  const days = Number.isInteger(creditDays) && creditDays > 0 ? creditDays : 0;
  return new Date(invoiceDate.getTime() + days * 86_400_000);
}

/** Whether ITC on an invoice of `invoiceKey` is past its s.16(4) deadline today. */
export function itcTimeBarredOn(
  invoiceKey: string,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  return formatDateOnlyInTz(now, timeZone) > itcClaimDeadline(invoiceKey);
}

export { indianFinancialYearOf };

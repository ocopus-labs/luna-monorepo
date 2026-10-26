import {
  currentTaxRuleSet,
  evaluateTaxRules,
  TRANSFER_INVOICE_MARKUP_PCT,
  type TransferInvoiceValuation,
} from '@ocopus/domain';
import {
  dec,
  roundMoney,
  roundQty,
  ZERO,
  type Decimal,
  type DecimalLike,
} from 'src/lib/inventory';

/**
 * The tax of an inter-GSTIN transfer invoice (RX-11). Pure: every ₹ comes
 * from the value the source's ledger moved (`transfer_out` at its weighted
 * average cost), the valuation setting and the line's GST rate; nothing a
 * client sent.
 *
 * - **Value** (CGST Rule 28, retail-erp-plan §8 Q7): the line's dispatched
 *   cost value (`valueSent`, already half-up to the paisa per ledger row),
 *   times 1 + markup, half-up to the paisa. WAC = the cost itself (second
 *   proviso: the recipient takes full credit, so the invoice value is the
 *   open market value); `cost_plus_10` = cost × 1.10 (Rule 30).
 * - **Heads**: per head, per line, half-up: CGST and SGST are each
 *   `taxable × rate ÷ 200` (always equal), IGST `taxable × rate ÷ 100`. The
 *   invoice's heads are the sums of its lines' (never re-rounded), and its
 *   total is taxable + heads exactly (a SQL CHECK holds it).
 * - **Rate**: the catalog item's rate (else the business default) through
 *   the rate rules in force on the invoice date at the line's per-piece
 *   taxable value (apparel and footwear: 5 % up to ₹2,500, 18 % above).
 * - **Short receipt**: the credit note credits each short piece at the
 *   line's own per-piece value: `taxable × short ÷ sent` (the whole line when
 *   nothing arrived), with its heads rounded the same way, so a credit never
 *   exceeds its line, head by head.
 */

export type TransferSupplyType = 'intra' | 'inter';

export interface TransferTaxHeads {
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
}

export interface TransferTaxLine extends TransferTaxHeads {
  taxable: Decimal;
}

/** The invoice's taxable value of one line from its cost value. */
export function transferTaxableValue(
  valueSent: DecimalLike,
  valuation: TransferInvoiceValuation,
): Decimal {
  const pct = TRANSFER_INVOICE_MARKUP_PCT[valuation];
  const cost = roundMoney(dec(valueSent));
  return pct === 0 ? cost : roundMoney(cost.mul(100 + pct).div(100));
}

/** One line's GST heads, each half-up to the paisa on its own. */
export function transferLineHeads(
  taxable: Decimal,
  ratePct: DecimalLike,
  supply: TransferSupplyType,
): TransferTaxHeads {
  const rate = dec(ratePct);
  if (rate.lte(0) || taxable.lte(0))
    return { cgst: ZERO, sgst: ZERO, igst: ZERO };
  if (supply === 'inter') {
    return {
      cgst: ZERO,
      sgst: ZERO,
      igst: roundMoney(taxable.mul(rate).div(100)),
    };
  }
  const half = roundMoney(taxable.mul(rate).div(200));
  return { cgst: half, sgst: half, igst: ZERO };
}

/** A line of the invoice: value then heads. */
export function transferInvoiceLine(input: {
  valueSent: DecimalLike;
  ratePct: DecimalLike;
  valuation: TransferInvoiceValuation;
  supply: TransferSupplyType;
}): TransferTaxLine {
  const taxable = transferTaxableValue(input.valueSent, input.valuation);
  return {
    taxable,
    ...transferLineHeads(taxable, input.ratePct, input.supply),
  };
}

/** The share of a line the credit note gives back for `shortBase` pieces. */
export function transferCreditLine(input: {
  taxable: DecimalLike;
  ratePct: DecimalLike;
  sentBase: DecimalLike;
  shortBase: DecimalLike;
  supply: TransferSupplyType;
}): TransferTaxLine {
  const sent = roundQty(dec(input.sentBase));
  const short = roundQty(dec(input.shortBase));
  const lineTaxable = roundMoney(dec(input.taxable));
  if (short.lte(0) || sent.lte(0) || lineTaxable.lte(0)) {
    return { taxable: ZERO, cgst: ZERO, sgst: ZERO, igst: ZERO };
  }
  const taxable = short.gte(sent)
    ? lineTaxable
    : roundMoney(lineTaxable.mul(short).div(sent));
  return {
    taxable,
    ...transferLineHeads(taxable, input.ratePct, input.supply),
  };
}

export interface TransferTaxTotals extends TransferTaxLine {
  total: Decimal;
}

/** Σ of the lines' rounded figures (no re-rounding) and the total. */
export function transferTaxTotals(
  lines: ReadonlyArray<TransferTaxLine>,
): TransferTaxTotals {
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
 * The GST rate of a transfer invoice line: the item's own rate (else the
 * business default), through the rate rules on `invoiceDate` (`YYYY-MM-DD`)
 * at the line's per-piece taxable value. An explicit dispatch rate wins.
 */
export function transferLineRate(input: {
  explicitRate?: number | null;
  customTaxRate?: number | null;
  defaultTaxRate: number;
  hsn: string | null;
  taxCategory?: string | null;
  quantity: Decimal;
  taxable: Decimal;
  invoiceDate: string;
}): number {
  if (isGstRate(input.explicitRate)) return input.explicitRate;
  const configured = isGstRate(input.customTaxRate)
    ? input.customTaxRate
    : input.defaultTaxRate;
  const set = currentTaxRuleSet('gst_india');
  if (!set) return configured;
  return evaluateTaxRules(
    set,
    {
      ...(input.hsn ? { hsn: input.hsn } : {}),
      ...(input.taxCategory ? { taxCategory: input.taxCategory } : {}),
      configuredRate: configured,
      quantity: input.quantity.toNumber(),
      taxableValue: input.taxable.toNumber(),
    },
    input.invoiceDate,
  ).rate;
}

/** The GST rates a line may carry (notified rates, incl. 0.25 % and 3 %). */
export const TRANSFER_GST_RATES: readonly number[] = [
  0, 0.25, 1.5, 3, 5, 12, 18, 28, 40,
];

export function isGstRate(v: unknown): v is number {
  return typeof v === 'number' && TRANSFER_GST_RATES.includes(v);
}

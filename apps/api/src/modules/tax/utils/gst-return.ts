import { GST_B2CL_INVOICE_THRESHOLD } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  ZERO,
  breakdownItems,
  dec,
  money,
  orderTax,
  orderTaxableValue,
  pricingOf,
  type Dec,
} from './tax-value';
import { netTaxLiabilityLabel, type CreditNoteSummary } from './credit-notes';

/**
 * The GST return for a period (finance-brief §5.4, BE-FIN-06/-20/-21/-27):
 * one pure fold of the period's invoices and credit notes that the GST
 * summary, the tax export (JSON and CSV) and the GST page all read, so they
 * agree to the paisa.
 *
 *  - An invoice is a settled order, dated by `invoicedAt` (D10).
 *  - Its taxable value is what the tax was computed on: the sum of the
 *    breakdown's per-line taxable values (subtotal − discount + service
 *    charge, allocated per line). Legacy rows without a breakdown fall back
 *    to `subtotal − discount + service charge` (BE-FIN-06).
 *  - Rate slabs and the HSN summary are per breakdown line, at the line's
 *    own rate; HSN quantity is the line's quantity (BE-FIN-27).
 *  - B2B is an invoice to a buyer with a GSTIN; B2C large an inter-state
 *    invoice above the B2CL threshold; the rest B2C small.
 *  - Credit notes are completed refunds dated by when they were refunded
 *    (`credit-notes.ts`); net = invoices − credit notes, never clamped.
 *
 * Every sum is a `Decimal`; figures leave as numbers rounded to 2 dp.
 */

export interface GstFigures {
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** Components other than CGST/SGST/IGST (cess), summed. */
  otherTax: number;
  totalTax: number;
}

export interface GstSupplyBucket extends GstFigures {
  invoiceCount: number;
  /** Invoice value (taxable + tax + anything outside the taxable value). */
  invoiceValue: number;
}

export interface GstRateSlab extends GstFigures {
  rate: number;
  /** Invoices with at least one line at this rate. */
  invoiceCount: number;
}

export interface GstHsnRow extends GstFigures {
  hsnCode: string;
  description: string;
  rate: number;
  /** Sum of line quantities (BE-FIN-27). */
  quantity: number;
}

export interface GstB2bInvoice extends GstFigures {
  buyerGstin: string;
  buyerName: string;
  invoiceNumber: string;
  /** `YYYY-MM-DD`, business timezone. */
  invoiceDate: string;
  invoiceValue: number;
}

export interface GstB2cLargeInvoice extends GstFigures {
  invoiceNumber: string;
  invoiceDate: string;
  placeOfSupply: string;
  invoiceValue: number;
}

export interface GstReturn {
  /** Invoices (settled orders) in the period. */
  invoices: GstSupplyBucket;
  componentTotals: Record<string, number>;
  rateSummary: GstRateSlab[];
  hsnSummary: GstHsnRow[];
  supplies: {
    b2b: GstSupplyBucket;
    b2cLarge: GstSupplyBucket;
    b2cSmall: GstSupplyBucket;
  };
  /** Invoice detail for the export (the summary reports the buckets only). */
  b2bInvoices: GstB2bInvoice[];
  b2cLargeInvoices: GstB2cLargeInvoice[];
  creditNotes: CreditNoteSummary;
  /** Invoices − credit notes. */
  net: GstFigures;
  /** Tax on invoices − tax on credit notes (may be negative). */
  netTaxLiability: number;
  netTaxLiabilityLabel: 'payable' | 'adjustment carried forward';
}

export interface InvoiceForReturn {
  id: string;
  orderNumber: string;
  invoiceNumber: string | null;
  invoicedAt: Date;
  customerId: string | null;
  pricing: unknown;
  /** Order lines, for HSN quantities (`id` matches the breakdown `itemId`). */
  items: unknown;
}

export interface BuyerForReturn {
  name: string;
  /** Upper-cased, trimmed GSTIN; absent = an unregistered buyer (B2C). */
  gstin: string | null;
}

export interface GstReturnInput {
  invoices: readonly InvoiceForReturn[];
  creditNotes: CreditNoteSummary;
  buyers: ReadonlyMap<string, BuyerForReturn>;
  timeZone: string;
  /** Place of supply for B2C large rows (the business's state). */
  placeOfSupply: string;
  /** Inter-state B2C invoices above this are B2C large. */
  b2clThreshold?: number;
}

class Acc {
  taxable = ZERO();
  cgst = ZERO();
  sgst = ZERO();
  igst = ZERO();
  other = ZERO();
  total = ZERO();
  value = ZERO();
  count = 0;

  add(taxable: Dec, components: Record<string, Dec>, total: Dec, value?: Dec) {
    this.taxable = this.taxable.plus(taxable);
    for (const [name, amount] of Object.entries(components)) {
      if (name === 'CGST') this.cgst = this.cgst.plus(amount);
      else if (name === 'SGST') this.sgst = this.sgst.plus(amount);
      else if (name === 'IGST') this.igst = this.igst.plus(amount);
      else this.other = this.other.plus(amount);
    }
    this.total = this.total.plus(total);
    if (value) this.value = this.value.plus(value);
  }

  figures(): GstFigures {
    return {
      taxableValue: money(this.taxable),
      cgst: money(this.cgst),
      sgst: money(this.sgst),
      igst: money(this.igst),
      otherTax: money(this.other),
      totalTax: money(this.total),
    };
  }

  bucket(): GstSupplyBucket {
    return {
      ...this.figures(),
      invoiceCount: this.count,
      invoiceValue: money(this.value),
    };
  }
}

const componentsOfLine = (
  components: unknown,
): { map: Record<string, Dec>; total: Dec } => {
  const map: Record<string, Dec> = {};
  let total = ZERO();
  if (Array.isArray(components)) {
    for (const c of components as Array<{ name?: unknown; amount?: unknown }>) {
      const name = typeof c?.name === 'string' ? c.name : 'TAX';
      const amount = dec(c?.amount);
      map[name] = (map[name] ?? ZERO()).plus(amount);
      total = total.plus(amount);
    }
  }
  return { map, total };
};

function lineQuantities(items: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(items)) return out;
  for (const raw of items as Array<{ id?: unknown; quantity?: unknown }>) {
    if (typeof raw?.id !== 'string') continue;
    const q = Number(raw.quantity);
    out.set(raw.id, Number.isFinite(q) && q > 0 ? q : 1);
  }
  return out;
}

export function buildGstReturn(input: GstReturnInput): GstReturn {
  const threshold = dec(input.b2clThreshold ?? GST_B2CL_INVOICE_THRESHOLD);
  const all = new Acc();
  const b2b = new Acc();
  const b2cl = new Acc();
  const b2cs = new Acc();
  const componentTotals: Record<string, Dec> = {};
  const slabs = new Map<
    string,
    { rate: number; acc: Acc; orders: Set<string> }
  >();
  const hsn = new Map<
    string,
    { code: string; description: string; rate: number; qty: number; acc: Acc }
  >();
  const b2bInvoices: GstB2bInvoice[] = [];
  const b2cLargeInvoices: GstB2cLargeInvoice[] = [];

  for (const inv of input.invoices) {
    const p = pricingOf(inv.pricing);
    const taxable = orderTaxableValue(p);
    const tax = orderTax(p);
    const value = dec(p.total);
    all.add(taxable, tax.components, tax.total, value);
    all.count += 1;
    for (const [name, amount] of Object.entries(tax.components)) {
      componentTotals[name] = (componentTotals[name] ?? ZERO()).plus(amount);
    }

    const invoiceNumber = inv.invoiceNumber || inv.orderNumber;
    const invoiceDate = formatDateOnlyInTz(inv.invoicedAt, input.timeZone);
    const buyer = inv.customerId ? input.buyers.get(inv.customerId) : undefined;
    const interState = (tax.components.IGST ?? ZERO()).greaterThan(0);
    const one = new Acc();
    one.add(taxable, tax.components, tax.total, value);
    if (buyer?.gstin) {
      b2b.add(taxable, tax.components, tax.total, value);
      b2b.count += 1;
      b2bInvoices.push({
        ...one.figures(),
        buyerGstin: buyer.gstin,
        buyerName: buyer.name,
        invoiceNumber,
        invoiceDate,
        invoiceValue: money(value),
      });
    } else if (interState && value.greaterThan(threshold)) {
      b2cl.add(taxable, tax.components, tax.total, value);
      b2cl.count += 1;
      b2cLargeInvoices.push({
        ...one.figures(),
        invoiceNumber,
        invoiceDate,
        placeOfSupply: input.placeOfSupply,
        invoiceValue: money(value),
      });
    } else {
      b2cs.add(taxable, tax.components, tax.total, value);
      b2cs.count += 1;
    }

    // Slabs and HSN per line, at the line's own rate (BE-FIN-27).
    const items = breakdownItems(p);
    if (items.length === 0) {
      const rate = Number(p.taxRate) || 0;
      const key = String(rate);
      const slab = slabs.get(key) ?? {
        rate,
        acc: new Acc(),
        orders: new Set(),
      };
      slab.acc.add(taxable, tax.components, tax.total);
      slab.orders.add(inv.id);
      slabs.set(key, slab);
      continue;
    }
    const qty = lineQuantities(inv.items);
    for (const line of items) {
      const rate = Number(line.taxRate) || 0;
      const lineTaxable = dec(line.taxableValue);
      const { map, total } = componentsOfLine(line.components);
      const lineTotal = line.totalTax != null ? dec(line.totalTax) : total;
      const key = String(rate);
      const slab = slabs.get(key) ?? {
        rate,
        acc: new Acc(),
        orders: new Set(),
      };
      slab.acc.add(lineTaxable, map, lineTotal);
      slab.orders.add(inv.id);
      slabs.set(key, slab);

      const code = line.taxCode || 'NA';
      const hsnKey = `${code}|${rate}`;
      const row = hsn.get(hsnKey) ?? {
        code,
        description: line.itemName ?? '',
        rate,
        qty: 0,
        acc: new Acc(),
      };
      row.qty += qty.get(line.itemId) ?? 1;
      row.acc.add(lineTaxable, map, lineTotal);
      hsn.set(hsnKey, row);
    }
  }

  const cn = input.creditNotes;
  const cnComponents = cn.componentTotals ?? {};
  const cnSplit = (name: string) => dec(cnComponents[name]);
  const cnOther = Object.entries(cnComponents)
    .filter(([k]) => k !== 'CGST' && k !== 'SGST' && k !== 'IGST')
    .reduce((s, [, v]) => s.plus(dec(v)), ZERO());
  const net: GstFigures = {
    taxableValue: money(all.taxable.minus(dec(cn.taxableValue))),
    cgst: money(all.cgst.minus(cnSplit('CGST'))),
    sgst: money(all.sgst.minus(cnSplit('SGST'))),
    igst: money(all.igst.minus(cnSplit('IGST'))),
    otherTax: money(all.other.minus(cnOther)),
    totalTax: money(all.total.minus(dec(cn.totalTax))),
  };

  return {
    invoices: all.bucket(),
    componentTotals: Object.fromEntries(
      Object.entries(componentTotals).map(([k, v]) => [k, money(v)]),
    ),
    rateSummary: [...slabs.values()]
      .sort((a, b) => a.rate - b.rate)
      .map((s) => ({
        rate: s.rate,
        invoiceCount: s.orders.size,
        ...s.acc.figures(),
      })),
    hsnSummary: [...hsn.values()]
      .sort((a, b) => a.code.localeCompare(b.code) || a.rate - b.rate)
      .map((h) => ({
        hsnCode: h.code,
        description: h.description,
        rate: h.rate,
        quantity: h.qty,
        ...h.acc.figures(),
      })),
    supplies: {
      b2b: b2b.bucket(),
      b2cLarge: b2cl.bucket(),
      b2cSmall: b2cs.bucket(),
    },
    b2bInvoices,
    b2cLargeInvoices,
    creditNotes: cn,
    net,
    netTaxLiability: net.totalTax,
    netTaxLiabilityLabel: netTaxLiabilityLabel(net.totalTax),
  };
}

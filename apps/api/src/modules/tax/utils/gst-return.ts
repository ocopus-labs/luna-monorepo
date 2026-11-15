import {
  DELIVERY_FEE_TAX_LINE_ID,
  GST_B2CL_INVOICE_THRESHOLD,
  HSN_DESCRIPTIONS,
  aggregatorChannelLabel,
} from '@ocopus/domain';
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
 *  - AG-04: app (Swiggy/Zomato) orders under s.9(5) (`taxRegime ecom_9_5`)
 *    are not the restaurant's taxable invoices: the operator pays their GST.
 *    They stay out of every bucket above (invoices, B2B/B2C, rate slabs,
 *    HSN, net liability) and are reported in GSTR-1 Table 14(b), one row
 *    per operator GSTIN, at their value net of refunds in the period.
 *    **CA to confirm** (D-AG-4): the value reported and the treatment of
 *    refunds (14A amendments are not produced).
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

/**
 * GSTR-1 Table 14(b): supplies through an e-commerce operator that pays the
 * tax under s.9(5), per operator GSTIN (AG-04). No tax columns: the
 * restaurant charged none.
 */
export interface GstEcoSupplyRow {
  channel: string;
  /** "Swiggy", "Zomato", "Other app". */
  operator: string;
  /** From Settings › Online apps; null until it is filled in. */
  operatorGstin: string | null;
  /** App orders supplied in the period. */
  orderCount: number;
  /** Their value (after discount; no GST, no service charge). */
  supplyValue: number;
  /** Refunds of app orders in the period, at the same value basis. */
  returnsValue: number;
  /** `supplyValue − returnsValue`: what Table 14(b) reports. */
  netValue: number;
}

export interface GstEcoSupplies {
  rows: GstEcoSupplyRow[];
  orderCount: number;
  netValue: number;
  /** Some row has no operator GSTIN: Table 14(b) can't be filed as is. */
  missingOperatorGstin: boolean;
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
  /** AG-04: GSTR-1 Table 14(b) (app orders, tax paid by the operator). */
  ecoSupplies: GstEcoSupplies;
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
  /** AG-04: `ecom_9_5` = an app order whose GST the operator pays. */
  taxRegime?: string | null;
  /** AG-04: the app of an app order. */
  channel?: string | null;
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
  /** AG-04: refunds of 9(5) app orders in the period (kept out of `creditNotes`). */
  ecoCreditNotes?: CreditNoteSummary;
  /** AG-04: each channel's operator GSTIN (Settings › Online apps). */
  operatorGstins?: ReadonlyMap<string, string | null>;
  /**
   * QA P1-9: the HSN/SAC a line with none is filed under (SAC 996331 for a
   * food-service business, `defaultHsnFor`); absent = `NA`.
   */
  defaultHsn?: string | null;
}

/**
 * QA P1-9: one HSN summary row's description. A known code says what it is
 * (`HSN_DESCRIPTIONS`); otherwise the items filed under it, by name (one
 * name, or the first three and how many more), never the first dish alone.
 */
export function hsnDescription(
  code: string,
  itemNames: ReadonlySet<string>,
): string {
  const known = HSN_DESCRIPTIONS[code];
  if (known) return known;
  const names = [...itemNames]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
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

/**
 * CQ-21 (V-17): the item each line is a size or colour of. A variant line's
 * name is the base item's with its label after ` · ` ("Anarkali kurti ·
 * M / Maroon"); the HSN summary describes the goods (GSTR-1 Table 12), so
 * it names the item once, not every size and colour sold.
 */
export function lineBaseNames(items: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(items)) return out;
  for (const raw of items as RawLine[]) {
    if (typeof raw?.id === 'string' && typeof raw.name === 'string')
      out.set(raw.id, baseNameOf(raw.name, raw.variant?.label));
  }
  return out;
}

type RawLine = {
  id?: unknown;
  name?: unknown;
  variant?: { label?: unknown } | null;
};

/** The name without a trailing ` · <variant label>`, else as it is. */
function baseNameOf(name: string, label: unknown): string {
  if (typeof label !== 'string' || !label) return name;
  const suffix = ` · ${label}`;
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

/** Each line's quantity and the item it is a size or colour of. */
function lineFacts(items: unknown) {
  return { qty: lineQuantities(items), baseNames: lineBaseNames(items) };
}

/** The HSN row's item names: the base item's, else the tax line's own. */
function addLineName(
  names: Set<string>,
  baseNames: Map<string, string>,
  line: { itemId: string; itemName?: string | null },
): void {
  const name = baseNames.get(line.itemId) ?? line.itemName;
  if (name) names.add(name);
}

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
    { code: string; names: Set<string>; rate: number; qty: number; acc: Acc }
  >();
  const fallbackHsn = input.defaultHsn?.trim() || 'NA';
  const b2bInvoices: GstB2bInvoice[] = [];
  const b2cLargeInvoices: GstB2cLargeInvoice[] = [];
  const eco = new Map<string, { count: number; supply: Dec; returns: Dec }>();
  const ecoRow = (channel: string) => {
    const row = eco.get(channel) ?? {
      count: 0,
      supply: ZERO(),
      returns: ZERO(),
    };
    eco.set(channel, row);
    return row;
  };

  for (const inv of input.invoices) {
    const p = pricingOf(inv.pricing);
    // AG-04: an app order under s.9(5) is the operator's taxable supply,
    // not one of the restaurant's invoices: Table 14(b) only.
    if (inv.taxRegime === 'ecom_9_5') {
      const row = ecoRow(inv.channel || 'other');
      row.count += 1;
      row.supply = row.supply.plus(orderTaxableValue(p));
      continue;
    }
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
    const { qty, baseNames } = lineFacts(inv.items);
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

      const code = line.taxCode?.trim() || fallbackHsn;
      const hsnKey = `${code}|${rate}`;
      const row = hsn.get(hsnKey) ?? {
        code,
        names: new Set<string>(),
        rate,
        qty: 0,
        acc: new Acc(),
      };
      addLineName(row.names, baseNames, line);
      // CX5: the taxed delivery fee shares the principal supply's code but
      // isn't a unit sold.
      row.qty +=
        line.itemId === DELIVERY_FEE_TAX_LINE_ID
          ? 0
          : (qty.get(line.itemId) ?? 1);
      row.acc.add(lineTaxable, map, lineTotal);
      hsn.set(hsnKey, row);
    }
  }

  for (const note of input.ecoCreditNotes?.notes ?? []) {
    const row = ecoRow(note.channel || 'other');
    row.returns = row.returns.plus(dec(note.taxableValue));
  }
  const ecoRows: GstEcoSupplyRow[] = [...eco.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([channel, r]) => ({
      channel,
      operator: aggregatorChannelLabel(channel),
      operatorGstin: input.operatorGstins?.get(channel) ?? null,
      orderCount: r.count,
      supplyValue: money(r.supply),
      returnsValue: money(r.returns),
      netValue: money(r.supply.minus(r.returns)),
    }));
  const ecoSupplies: GstEcoSupplies = {
    rows: ecoRows,
    orderCount: ecoRows.reduce((n, r) => n + r.orderCount, 0),
    netValue: money(ecoRows.reduce((s, r) => s.plus(dec(r.netValue)), ZERO())),
    missingOperatorGstin: ecoRows.some((r) => !r.operatorGstin),
  };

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
        description: hsnDescription(h.code, h.names),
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
    ecoSupplies,
    net,
    netTaxLiability: net.totalTax,
    netTaxLiabilityLabel: netTaxLiabilityLabel(net.totalTax),
  };
}

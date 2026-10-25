import { Prisma } from '@prisma/client';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  EINVOICE_SCHEMA_VERSION,
  isIrpDocNumber,
  type EinvoiceDocType,
  type EinvoiceProblem,
} from '@ocopus/domain';
import {
  ZERO,
  breakdownItems,
  dec,
  pricingOf,
  type Dec,
} from '../../utils/tax-value';

/**
 * RX-24: one Luna document as an IRP e-invoice document (NIC schema INV-01,
 * `EINVOICE_SCHEMA_VERSION`, vendored in `./schema/`). Pure: the service
 * loads the order, the buyer and the seller and passes them in; nothing here
 * reads a clock, the database or the network, and nothing here logs (the
 * payload carries the buyer's name, address and GSTIN).
 *
 * Money mapping (the payload equals the invoice to the paisa):
 *  - one item per tax breakdown line (TAX-1/TAX-2): `AssAmt` is the line's
 *    taxable value (after discounts, service charge allocated), each head
 *    is the line's own CGST/SGST/IGST, anything else (cess) is `CesAmt`;
 *  - `UnitPrice` = `AssAmt / Qty` (3 dp), `TotAmt` = `AssAmt`, `Discount` 0:
 *    the breakdown carries the value after discount, so the discount is
 *    already inside it;
 *  - an untaxed delivery fee is `OthChrg`; whatever is left between the
 *    document's value and the sum (paisa rounding) is `RndOffAmt`, so
 *    `TotInvVal` is always the document's own value; a gap over ₹1 is a
 *    `totals_mismatch` problem and the document is held back.
 */

export interface IrpParty {
  gstin: string;
  legalName: string;
  tradeName?: string | null;
  address1: string | null;
  address2?: string | null;
  location: string | null;
  pin: string | null;
  /** GST state code, from the GSTIN. */
  stateCode: string;
}

export interface IrpLine {
  /** The order line (`orders.items[].id`; the delivery fee line's own id). */
  itemId?: string;
  name: string;
  hsn: string | null;
  quantity: number;
  taxableValue: Dec;
  rate: number;
  cgst: Dec;
  sgst: Dec;
  igst: Dec;
  /** Any other head (cess). */
  cess: Dec;
}

export interface IrpDocumentInput {
  docType: EinvoiceDocType;
  docNumber: string;
  /** `YYYY-MM-DD`, business calendar. */
  docDate: string;
  seller: IrpParty;
  buyer: IrpParty;
  lines: IrpLine[];
  /** Charges outside the taxable value (an untaxed delivery fee). */
  otherCharges: Dec;
  /** The document's value: the invoice total, or the credit note's value. */
  value: Dec;
  /** A credit / debit note's original invoice. */
  precedingInvoice?: { number: string; date: string } | null;
}

/** The subset of the INV-01 document Luna writes. */
export type IrpDocument = {
  Version: string;
  TranDtls: {
    TaxSch: 'GST';
    SupTyp: 'B2B';
    RegRev: 'N';
    IgstOnIntra: 'N';
  };
  DocDtls: { Typ: EinvoiceDocType; No: string; Dt: string };
  SellerDtls: Record<string, string | number>;
  BuyerDtls: Record<string, string | number>;
  ItemList: Array<Record<string, string | number>>;
  ValDtls: {
    AssVal: number;
    CgstVal: number;
    SgstVal: number;
    IgstVal: number;
    CesVal: number;
    StCesVal: number;
    Discount: number;
    OthChrg: number;
    RndOffAmt: number;
    TotInvVal: number;
  };
  RefDtls?: { PrecDocDtls: Array<{ InvNo: string; InvDt: string }> };
  /** RX-25: the e-way bill's transport details, so the IRP makes it with the IRN. */
  EwbDtls?: Record<string, string | number>;
};

export interface IrpBuildResult {
  /** Null when `problems` is not empty. */
  document: IrpDocument | null;
  problems: EinvoiceProblem[];
}

const D = (n: number | string) => new Prisma.Decimal(n);
const r2 = (d: Dec): number =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
const r3 = (d: Dec): number =>
  d.toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP).toNumber();

/** The IRP's free-text rule: no double quotes, trimmed, capped. */
function text(value: string | null | undefined, max: number): string {
  return String(value ?? '')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** `2026-10-25` → `25/10/2026` (the IRP's date). */
export function irpDate(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

/** A 4/6/8-digit HSN/SAC the IRP takes, else null. */
export function irpHsn(code: string | null | undefined): string | null {
  const c = String(code ?? '').replace(/\s+/g, '');
  return /^(?!0+$)(\d{4}|\d{6}|\d{8})$/.test(c) ? c : null;
}

/** A 6-digit PIN as the IRP's number, else null. */
export function irpPin(pin: string | null | undefined): number | null {
  const p = String(pin ?? '').replace(/\s+/g, '');
  return /^[1-9]\d{5}$/.test(p) ? Number(p) : null;
}

/** A state code without its leading zero is still a state code (`07`). */
const stcd = (code: string) => String(code ?? '').trim();

/** SAC (chapter 99) is a service. */
const isService = (hsn: string) => hsn.startsWith('99');

/** At least 3 characters, as `PrdDesc`/`LglNm`/`Loc` want. */
function atLeast3(value: string, fallback: string): string {
  return value.length >= 3
    ? value
    : `${value} ${fallback}`.trim().slice(0, 100);
}

function party(
  p: IrpParty,
  role: 'seller' | 'buyer',
  problems: Set<EinvoiceProblem>,
): Record<string, string | number> {
  const legal = text(p.legalName, 100);
  const addr1 = text(p.address1, 100);
  const loc = text(p.location, 50);
  const pin = irpPin(p.pin);
  if (role === 'buyer' && legal.length < 3) problems.add('buyer_name');
  if (!addr1 || loc.length < 3) {
    problems.add(role === 'seller' ? 'seller_address' : 'buyer_address');
  }
  if (pin == null) problems.add(role === 'seller' ? 'seller_pin' : 'buyer_pin');
  if (!/^(?!0+$)\d{1,2}$/.test(stcd(p.stateCode)) && role === 'seller') {
    problems.add('seller_state');
  }
  const out: Record<string, string | number> = {
    Gstin: p.gstin,
    LglNm: atLeast3(legal, 'Ltd'),
  };
  const trade = text(p.tradeName, 100);
  if (trade.length >= 3 && trade !== legal) out.TrdNm = trade;
  out.Addr1 = addr1 || '-';
  const addr2 = text(p.address2, 100);
  if (addr2.length >= 3) out.Addr2 = addr2;
  out.Loc = loc.length >= 3 ? loc : atLeast3(loc, 'City');
  if (pin != null) out.Pin = pin;
  out.Stcd = stcd(p.stateCode);
  return out;
}

/**
 * Build one IRP document. The buyer's phone and email are never written
 * (the schema allows them; the IRP doesn't need them).
 */
export function buildIrpDocument(input: IrpDocumentInput): IrpBuildResult {
  const problems = new Set<EinvoiceProblem>();
  if (!isIrpDocNumber(input.docNumber)) problems.add('doc_number_format');
  if (input.lines.length === 0) problems.add('no_lines');

  const interState = input.lines.some((l) => l.igst.greaterThan(0));
  // Place of supply: where the tax went. IGST = the buyer's state; CGST +
  // SGST = the supplier's own state (the rule `resolvePlaceOfSupply` used
  // when the order was priced).
  const pos = interState ? input.buyer.stateCode : input.seller.stateCode;

  let ass = ZERO();
  let cgst = ZERO();
  let sgst = ZERO();
  let igst = ZERO();
  let cess = ZERO();
  const items = input.lines.map((l, i) => {
    const hsn = irpHsn(l.hsn);
    if (!hsn) problems.add('hsn_missing');
    const qty = l.quantity > 0 ? D(l.quantity) : D(1);
    const tax = l.cgst.plus(l.sgst).plus(l.igst).plus(l.cess);
    ass = ass.plus(l.taxableValue);
    cgst = cgst.plus(l.cgst);
    sgst = sgst.plus(l.sgst);
    igst = igst.plus(l.igst);
    cess = cess.plus(l.cess);
    const service = hsn ? isService(hsn) : false;
    const item: Record<string, string | number> = {
      SlNo: String(i + 1),
      PrdDesc: atLeast3(text(l.name, 300), 'item'),
      IsServc: service ? 'Y' : 'N',
      HsnCd: hsn ?? '0000',
      Qty: r3(qty),
    };
    // UQC: `NOS` (numbers) for goods until the catalog carries a unit;
    // a service has none.
    if (!service) item.Unit = 'NOS';
    Object.assign(item, {
      UnitPrice: r3(l.taxableValue.dividedBy(qty)),
      TotAmt: r2(l.taxableValue),
      Discount: 0,
      AssAmt: r2(l.taxableValue),
      GstRt: Number(l.rate) || 0,
      IgstAmt: r2(l.igst),
      CgstAmt: r2(l.cgst),
      SgstAmt: r2(l.sgst),
      CesAmt: r2(l.cess),
      TotItemVal: r2(l.taxableValue.plus(tax)),
    });
    return item;
  });

  const other = input.otherCharges.isNegative() ? ZERO() : input.otherCharges;
  const sum = ass.plus(cgst).plus(sgst).plus(igst).plus(cess).plus(other);
  const roundOff = input.value.minus(sum);
  if (roundOff.abs().greaterThan(1)) problems.add('totals_mismatch');

  const document: IrpDocument = {
    Version: EINVOICE_SCHEMA_VERSION,
    TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
    DocDtls: {
      Typ: input.docType,
      No: input.docNumber,
      Dt: irpDate(input.docDate),
    },
    SellerDtls: party(input.seller, 'seller', problems),
    BuyerDtls: {
      ...party(input.buyer, 'buyer', problems),
      Pos: stcd(pos),
    },
    ItemList: items,
    ValDtls: {
      AssVal: r2(ass),
      CgstVal: r2(cgst),
      SgstVal: r2(sgst),
      IgstVal: r2(igst),
      CesVal: r2(cess),
      StCesVal: 0,
      Discount: 0,
      OthChrg: r2(other),
      RndOffAmt: r2(roundOff),
      TotInvVal: r2(input.value),
    },
  };
  if (input.precedingInvoice) {
    document.RefDtls = {
      PrecDocDtls: [
        {
          InvNo: input.precedingInvoice.number,
          InvDt: irpDate(input.precedingInvoice.date),
        },
      ],
    };
  }
  const list = [...problems];
  return list.length
    ? { document: null, problems: list }
    : { document, problems: [] };
}

// ── Order → lines ─────────────────────────────────────────────────────────

interface BreakdownComponent {
  name?: unknown;
  amount?: unknown;
}

function heads(components: unknown): {
  cgst: Dec;
  sgst: Dec;
  igst: Dec;
  cess: Dec;
} {
  const out = { cgst: ZERO(), sgst: ZERO(), igst: ZERO(), cess: ZERO() };
  if (!Array.isArray(components)) return out;
  for (const c of components as BreakdownComponent[]) {
    const amount = dec(c?.amount);
    const name = typeof c?.name === 'string' ? c.name.toUpperCase() : '';
    if (name === 'CGST') out.cgst = out.cgst.plus(amount);
    else if (name === 'SGST' || name === 'UTGST')
      out.sgst = out.sgst.plus(amount);
    else if (name === 'IGST') out.igst = out.igst.plus(amount);
    else out.cess = out.cess.plus(amount);
  }
  return out;
}

function quantities(items: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(items)) return out;
  for (const raw of items as Array<{ id?: unknown; quantity?: unknown }>) {
    if (typeof raw?.id !== 'string') continue;
    const q = Number(raw.quantity);
    out.set(raw.id, Number.isFinite(q) && q > 0 ? q : 1);
  }
  return out;
}

/**
 * An invoice's lines from its stored pricing: one per breakdown line, the
 * line's own taxable value and heads (a taxed delivery fee is its own line,
 * quantity 1). `defaultHsn` fills a line with no code (SAC 996331 for food
 * service), as the GSTR-1 HSN table does.
 */
export function invoiceLines(
  pricing: unknown,
  items: unknown,
  defaultHsn?: string | null,
): IrpLine[] {
  const p = pricingOf(pricing);
  const qty = quantities(items);
  return breakdownItems(p).map((line) => {
    const h = heads(line.components);
    return {
      itemId: line.itemId,
      name: line.itemName || 'Item',
      hsn: line.taxCode?.trim() || defaultHsn?.trim() || null,
      quantity:
        line.itemId === DELIVERY_FEE_TAX_LINE_ID
          ? 1
          : (qty.get(line.itemId) ?? 1),
      taxableValue: dec(line.taxableValue),
      rate: Number(line.taxRate) || 0,
      ...h,
    };
  });
}

/**
 * The delivery fee outside the taxable value: the whole fee unless the
 * breakdown carries it as a taxed line. Decided on the line, not the
 * `deliveryFeeTaxed` flag: a fee flagged taxed at 0 % has no line.
 */
export function invoiceOtherCharges(pricing: unknown): Dec {
  const p = pricingOf(pricing) as { deliveryFee?: unknown };
  const taxedLine = breakdownItems(pricingOf(pricing)).some(
    (l) => l.itemId === DELIVERY_FEE_TAX_LINE_ID,
  );
  return taxedLine ? ZERO() : dec(p.deliveryFee);
}

/** What a line return gave back, per order line. */
export interface ReturnedLine {
  orderLineId: string;
  quantity: number;
  /** Units on the order line when it was returned. */
  lineQuantity: number;
}

type Head = 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'cess';
const HEADS: Head[] = ['taxableValue', 'cgst', 'sgst', 'igst', 'cess'];

/**
 * Split `target` over `bases` in proportion, each share rounded to the
 * paisa, the remainder on the largest base: the shares add up to `target`
 * exactly and the remainder never lands on a zero or tiny line.
 */
function allocate(target: Dec, bases: Dec[]): Dec[] {
  const whole = bases.reduce((s, b) => s.plus(b), ZERO());
  if (bases.length === 0) return [];
  if (whole.isZero()) {
    // Nothing to weigh by: all of it on the first line (0 when target is 0).
    return bases.map((_, i) => (i === 0 ? target : ZERO()));
  }
  const shares = bases.map((b) =>
    target
      .times(b)
      .dividedBy(whole)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
  );
  const rest = target.minus(shares.reduce((s, x) => s.plus(x), ZERO()));
  if (!rest.isZero()) {
    let big = 0;
    bases.forEach((b, i) => {
      if (b.abs().greaterThan(bases[big].abs())) big = i;
    });
    shares[big] = shares[big].plus(rest);
  }
  return shares;
}

/**
 * A credit note's lines, adding up to the note exactly (every head).
 *
 * - **Pro-rata note** (an amount refund, `returned` null): every invoice
 *   line, each head split in proportion to the line's own head, so each
 *   line keeps its rate. Quantities stay the invoice's.
 * - **Line return** (ORD-4, `returned` given): only the returned order
 *   lines, at the returned quantity, each head split in proportion to those
 *   lines' own heads × the returned share of the line, so a return of the
 *   18 % jacket never credits the 5 % shirt. Empty when no returned line is
 *   on the invoice (the caller holds the note back).
 */
export function creditNoteLines(
  invoice: IrpLine[],
  note: { taxableValue: number; components: Record<string, number> },
  returned: ReturnedLine[] | null = null,
): IrpLine[] {
  const target: Record<Head, Dec> = {
    taxableValue: dec(note.taxableValue),
    cgst: dec(note.components.CGST),
    sgst: dec(note.components.SGST ?? note.components.UTGST),
    igst: dec(note.components.IGST),
    cess: Object.entries(note.components)
      .filter(([k]) => !['CGST', 'SGST', 'UTGST', 'IGST'].includes(k))
      .reduce((s, [, v]) => s.plus(dec(v)), ZERO()),
  };
  let lines: Array<{ line: IrpLine; share: Dec; quantity: number }>;
  if (returned) {
    const byLine = new Map<string, ReturnedLine>();
    for (const r of returned) {
      const prev = byLine.get(r.orderLineId);
      byLine.set(r.orderLineId, {
        orderLineId: r.orderLineId,
        quantity: (prev?.quantity ?? 0) + r.quantity,
        lineQuantity: r.lineQuantity,
      });
    }
    lines = invoice
      .filter((l) => l.itemId && byLine.has(l.itemId))
      .map((l) => {
        const r = byLine.get(l.itemId!)!;
        const of = r.lineQuantity > 0 ? r.lineQuantity : l.quantity || 1;
        return {
          line: l,
          share: Prisma.Decimal.min(1, dec(r.quantity).dividedBy(of)),
          quantity: r.quantity,
        };
      });
  } else {
    lines = invoice.map((l) => ({
      line: l,
      share: dec(1),
      quantity: l.quantity,
    }));
  }
  if (lines.length === 0) return [];
  const out = lines.map(({ line, quantity }) => ({ ...line, quantity }));
  for (const head of HEADS) {
    const shares = allocate(
      target[head],
      lines.map(({ line, share }) => line[head].times(share)),
    );
    shares.forEach((v, i) => (out[i][head] = v));
  }
  return out;
}

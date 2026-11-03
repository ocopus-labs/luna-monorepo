import {
  formatGoodsReceiptNumber,
  formatPurchaseBillNumber,
  formatVendorPaymentNumber,
} from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  componentRate,
  inputTaxAccount,
  templateAccount,
  vendorPaymentSourceAccount,
} from '../chart-of-accounts';
import {
  ZERO,
  buildLines,
  dec,
  paisa,
  type Dec,
  type DesiredEntry,
  type SignedLine,
} from '../journal-math';
import { rowsValue } from './stock-projection';

/**
 * RX-29: the purchase side of the books (retail-erp-plan §6 RX-29). Pure.
 *
 * **Goods receipts post stock** (decision): a GRN puts goods into stock at
 * landed cost (RX-04) before any bill exists, so it posts the stock and a
 * liability to the supplier that isn't a payable yet, *Goods received, not
 * invoiced* (GRNI). The bill then clears GRNI. Only this way does Stock in
 * hand equal the stock ledger at every moment (a bills-only projection would
 * leave received-but-unbilled goods out of the books).
 *
 *   GRN            Dr Stock in hand         Σ the receipt's `receive` rows
 *                  Dr Purchases (not stocked)  lines of untracked items
 *                                           (value + their charges share)
 *                  Cr GRNI (supplier)       landed value (goods + charges)
 *                  ± Purchase price variance  the paisa per-row rounding left
 *   Bill (posted)  Dr GRNI (supplier)       GRN value of the matched qty per
 *                                           goods line (`grniShares`), and
 *                                           the receipt charges a charges
 *                                           line bills
 *                  Dr Stock in hand         Σ the bill's `revalue` rows
 *                                           performed on the invoice date
 *                  Dr Purchase price variance  the rest of the taxable value
 *                                           (= RX-05's variance-account part)
 *                  Dr Input CGST/SGST/IGST @ c  heads of ITC-eligible lines
 *                  Dr GST not claimable     heads of blocked lines (s.17(5),
 *                                           s.16(4), no GSTIN, not on GST)
 *                  Dr/Cr Round off          the bill's round-off (≤ ₹1)
 *                  Cr Creditors (supplier)  total
 *                  (rows posted on a later day than the invoice date go to
 *                  Stock revaluation pending instead, see below)
 *   Bill revalued  Dr Stock in hand / Cr Stock revaluation pending: the
 *   on a later day   `revalue` rows posted on another day than the invoice
 *                  date (a bill entered after its invoice date), on the day
 *                  they were posted, so Stock in hand = the stock ledger on
 *                  every date. The pending head is a current asset, so the
 *                  month of the invoice date keeps its profit; it nets to
 *                  zero once the bill is posted
 *   Debit note     Dr Creditors (supplier)  total
 *                  Cr Stock in hand         Σ its `purchase_return` rows
 *                                           (= `stock_value`, never landed +
 *                                           revaluation)
 *                  Cr Input tax @ c         heads of lines whose ITC the bill
 *                                           claimed (`itc_reversed`)
 *                  Cr GST not claimable     heads of the other lines
 *                  ± Purchase price variance  the rest (= RX-06's
 *                                           `variance_account_amount`)
 *   Payment        Dr Creditors (supplier)  amount (an advance leaves the
 *                                           supplier in debit until applied;
 *                                           applying moves no money: no entry)
 *                  Cr Cash / Bank           by `paid_from`
 *   Opening        Dr Opening balance adjustment / Cr Creditors (supplier)
 *
 * Creditors carry the supplier as party, so the supplier's sub-ledger is
 * opening + bills − debit notes − payments: RX-07's payable and statement,
 * on the same dates (invoice date, debit note date, paid on, opening date).
 */

const supplier = (id: string | null | undefined) => ({
  partyType: 'supplier' as const,
  partyId: id ?? null,
});

/** A `@db.Date` column's calendar date. */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

const ROUND_OFF_LIMIT = 1;

// ── GRN ─────────────────────────────────────────────────────────────────

export interface GoodsReceiptSnapshot {
  id: string;
  number: number;
  supplierId: string | null;
  receivedAt: Date;
  landedValue: unknown;
  lines: Array<{ id: string; value: unknown; landedCost: unknown }>;
  /** The receipt's `receive` rows (source `po_receipt_line`, source id = line id). */
  stockRows: Array<{ sourceId: string | null; value: unknown }>;
}

export function projectGoodsReceipt(
  r: GoodsReceiptSnapshot | null,
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  if (!r) return [];
  const rowsByLine = new Map<string, Dec>();
  for (const row of r.stockRows) {
    if (!row.sourceId) continue;
    rowsByLine.set(
      row.sourceId,
      (rowsByLine.get(row.sourceId) ?? ZERO()).plus(paisa(dec(row.value))),
    );
  }
  const lineIds = new Set(r.lines.map((l) => l.id));
  let stock = ZERO();
  let nonStock = ZERO();
  for (const l of r.lines) {
    const rows = rowsByLine.get(l.id);
    if (rows) stock = stock.plus(rows);
    else nonStock = nonStock.plus(dec(l.value)).plus(dec(l.landedCost));
  }
  // A row whose line is gone can't happen (FK); count it anyway so stock
  // always equals the ledger.
  for (const [id, v] of rowsByLine) if (!lineIds.has(id)) stock = stock.plus(v);
  const landed = paisa(dec(r.landedValue));
  const signed: SignedLine[] = [
    { account: templateAccount('inventory'), amount: stock },
    { account: templateAccount('purchases.non_stock'), amount: nonStock },
    {
      account: templateAccount('grni'),
      amount: landed.negated(),
      ...supplier(r.supplierId),
    },
    {
      account: templateAccount('purchase_price_variance'),
      amount: landed.minus(stock).minus(nonStock),
    },
  ];
  const lines = buildLines(signed);
  if (!lines.length) return [];
  return [
    {
      sourceType: 'goods_receipt',
      sourceId: r.id,
      currency: ctx.currency,
      documentDate: formatDateOnlyInTz(r.receivedAt, ctx.timeZone),
      narration: `Goods received ${formatGoodsReceiptNumber(r.number)}`,
      lines,
    },
  ];
}

// ── Bills ───────────────────────────────────────────────────────────────

/**
 * How much GRNI each posted bill line clears on one receipt line. Bills are
 * taken in posting order; each clears its RX-05 `grn_value` (matched qty ×
 * receipt price, to the paisa), except the line whose matched quantity
 * completes the receipt line's received quantity: it clears what is left of
 * the receipt line's value, so a line billed in parts leaves GRNI at exactly
 * zero (the paisa goes to the variance account on that bill). Lines after it
 * match nothing and clear nothing beyond their own value.
 */
export function grniShares(
  receiptLine: { qty: unknown; value: unknown },
  billLines: ReadonlyArray<{
    id: string;
    matchedQty: unknown;
    grnValue: unknown;
  }>,
): Map<string, Dec> {
  const out = new Map<string, Dec>();
  const received = dec(receiptLine.qty);
  const value = paisa(dec(receiptLine.value));
  let matched = ZERO();
  let cleared = ZERO();
  let done = false;
  for (const l of billLines) {
    const own = paisa(dec(l.grnValue));
    const next = matched.plus(dec(l.matchedQty));
    if (!done && next.gte(received) && !dec(l.matchedQty).isZero()) {
      out.set(l.id, value.minus(cleared));
      cleared = value;
      done = true;
    } else {
      out.set(l.id, own);
      cleared = cleared.plus(own);
    }
    matched = next;
  }
  return out;
}

export interface PurchaseBillSnapshot {
  id: string;
  number: number;
  supplierId: string;
  status: string;
  supplierInvoiceNo: string;
  supplierInvoiceDate: Date;
  taxableAmount: unknown;
  roundOff: unknown;
  totalAmount: unknown;
  lines: Array<{
    id: string;
    kind: string;
    taxableValue: unknown;
    gstRate: unknown;
    cgstAmount: unknown;
    sgstAmount: unknown;
    igstAmount: unknown;
    itcEligible: boolean;
    grnValue: unknown;
  }>;
  /** GRNI each line clears (`grniShares`); a line not in it clears its `grnValue`. */
  grni: ReadonlyMap<string, Dec>;
  /**
   * The bill's `revalue` rows (source `purchase_bill_line`). `performedAt`
   * dates the revaluation (with `ctx.timeZone`); a row without it books on
   * the invoice date.
   */
  revalueRows: Array<{ value: unknown; performedAt?: Date | null }>;
}

/** Input tax per head at the head's own rate (CGST/SGST half the slab). */
function taxLines(
  l: {
    gstRate: unknown;
    cgstAmount: unknown;
    sgstAmount: unknown;
    igstAmount: unknown;
  },
  claimable: boolean,
  sign: 1 | -1,
): SignedLine[] {
  const rate = Number(dec(l.gstRate));
  const out: SignedLine[] = [];
  for (const [name, amount] of [
    ['cgst', l.cgstAmount],
    ['sgst', l.sgstAmount],
    ['igst', l.igstAmount],
  ] as const) {
    const a = paisa(dec(amount));
    if (a.isZero()) continue;
    out.push({
      account: claimable
        ? inputTaxAccount(name, componentRate(name, rate))
        : templateAccount('gst_not_claimable'),
      amount: sign === 1 ? a : a.negated(),
    });
  }
  return out;
}

/**
 * The bill's revaluation by business day: the stock ledger dates a `revalue`
 * row when the bill was posted, so Stock in hand must move that day too, or
 * the books and the stock ledger disagree between the invoice date and the
 * posting (and a month close across them is blocked for good). The invoice
 * day's share stays in the bill's own entry.
 */
function revaluationByDay(
  b: PurchaseBillSnapshot,
  timeZone: string,
): { onInvoiceDay: Dec; later: Map<string, Dec> } {
  const invoiceDay = dateKey(b.supplierInvoiceDate);
  let onInvoiceDay = ZERO();
  const later = new Map<string, Dec>();
  for (const r of b.revalueRows) {
    const v = paisa(dec(r.value));
    const day = r.performedAt
      ? formatDateOnlyInTz(r.performedAt, timeZone)
      : invoiceDay;
    if (day === invoiceDay) onInvoiceDay = onInvoiceDay.plus(v);
    else later.set(day, (later.get(day) ?? ZERO()).plus(v));
  }
  return { onInvoiceDay, later };
}

/** Dr/Cr Stock in hand ↔ Stock revaluation pending on the day stock was revalued. */
function revaluationEntries(
  b: PurchaseBillSnapshot,
  byDay: ReadonlyMap<string, Dec>,
  currency: string,
): DesiredEntry[] {
  const out: DesiredEntry[] = [];
  for (const [day, amount] of [...byDay].sort(([x], [y]) =>
    x.localeCompare(y),
  )) {
    const lines = buildLines([
      { account: templateAccount('inventory'), amount },
      {
        account: templateAccount('stock_revaluation_pending'),
        amount: amount.negated(),
      },
    ]);
    if (!lines.length) continue;
    out.push({
      sourceType: 'purchase_bill',
      sourceId: b.id,
      currency,
      documentDate: day,
      narration:
        `Stock revalued by purchase bill ${formatPurchaseBillNumber(b.number)} (${b.supplierInvoiceNo})`.slice(
          0,
          300,
        ),
      lines,
    });
  }
  return out;
}

export function projectPurchaseBill(
  b: PurchaseBillSnapshot | null,
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  if (!b || b.status !== 'posted') return [];
  const signed: SignedLine[] = [];
  let grni = ZERO();
  let taxable = ZERO();
  let tax = ZERO();
  for (const l of b.lines) {
    taxable = taxable.plus(paisa(dec(l.taxableValue)));
    grni = grni.plus(b.grni.get(l.id) ?? paisa(dec(l.grnValue)));
    for (const t of taxLines(l, l.itcEligible, 1)) {
      tax = tax.plus(t.amount);
      signed.push(t);
    }
  }
  const revaluation = revaluationByDay(b, ctx.timeZone);
  const revalued = revaluation.onInvoiceDay;
  const pending = [...revaluation.later.values()].reduce(
    (s, v) => s.plus(v),
    ZERO(),
  );
  const total = paisa(dec(b.totalAmount));
  const roundOff = total.minus(taxable).minus(tax);
  if (roundOff.abs().gt(ROUND_OFF_LIMIT)) {
    throw new Error(
      `LEDGER_ROUND_OFF_TOO_LARGE: bill ${b.id} total ${total.toFixed(2)} vs lines ${taxable.plus(tax).toFixed(2)}`,
    );
  }
  signed.push(
    {
      account: templateAccount('grni'),
      amount: grni,
      ...supplier(b.supplierId),
    },
    { account: templateAccount('inventory'), amount: revalued },
    { account: templateAccount('stock_revaluation_pending'), amount: pending },
    {
      account: templateAccount('purchase_price_variance'),
      amount: taxable.minus(grni).minus(revalued).minus(pending),
    },
    { account: templateAccount('round_off'), amount: roundOff },
    {
      account: templateAccount('creditors'),
      amount: total.negated(),
      ...supplier(b.supplierId),
    },
  );
  const lines = buildLines(signed);
  const later = revaluationEntries(b, revaluation.later, ctx.currency);
  if (!lines.length) return later;
  return [
    {
      sourceType: 'purchase_bill',
      sourceId: b.id,
      currency: ctx.currency,
      documentDate: dateKey(b.supplierInvoiceDate),
      narration:
        `Purchase bill ${formatPurchaseBillNumber(b.number)} (${b.supplierInvoiceNo})`.slice(
          0,
          300,
        ),
      lines,
    },
    ...later,
  ];
}

// ── Debit notes ─────────────────────────────────────────────────────────

export interface DebitNoteSnapshot {
  id: string;
  supplierId: string;
  debitNoteNumber: string;
  debitNoteDate: Date;
  totalAmount: unknown;
  lines: Array<{
    gstRate: unknown;
    cgstAmount: unknown;
    sgstAmount: unknown;
    igstAmount: unknown;
    itcReversed: boolean;
  }>;
  /** Its `purchase_return` rows (negative values). */
  stockRows: Array<{ value: unknown }>;
}

export function projectDebitNote(
  n: DebitNoteSnapshot | null,
  ctx: { currency: string },
): DesiredEntry[] {
  if (!n) return [];
  const total = paisa(dec(n.totalAmount));
  const signed: SignedLine[] = [
    {
      account: templateAccount('creditors'),
      amount: total,
      ...supplier(n.supplierId),
    },
    // Rows are negative: the stock goes out at what it was carried at.
    { account: templateAccount('inventory'), amount: rowsValue(n.stockRows) },
  ];
  for (const l of n.lines) signed.push(...taxLines(l, l.itcReversed, -1));
  const rest = signed.reduce((s, x) => s.plus(paisa(x.amount)), ZERO());
  signed.push({
    account: templateAccount('purchase_price_variance'),
    amount: rest.negated(),
  });
  const lines = buildLines(signed);
  if (!lines.length) return [];
  return [
    {
      sourceType: 'debit_note',
      sourceId: n.id,
      currency: ctx.currency,
      documentDate: dateKey(n.debitNoteDate),
      narration: `Debit note ${n.debitNoteNumber}`,
      lines,
    },
  ];
}

// ── Payments and opening ────────────────────────────────────────────────

export interface VendorPaymentSnapshot {
  id: string;
  number: number;
  supplierId: string;
  paidOn: Date;
  paidFrom: string;
  amount: unknown;
  currency: string;
  /** RX-07b: a voided payment wants no entry (its posting is reversed). */
  voidedAt?: Date | null;
}

/**
 * A supplier's Creditors balance is kept in one currency, the business's
 * (bills and GRNs are in it): a payment or opening in another refuses to
 * post and backs off, rather than mixing currencies in one sub-ledger.
 */
function assertBusinessCurrency(
  what: string,
  currency: string | null | undefined,
  ctx: { currency: string },
): void {
  if (currency && currency !== ctx.currency) {
    throw new Error(
      `LEDGER_CURRENCY_MISMATCH: ${what} is ${currency}, the business books in ${ctx.currency}`,
    );
  }
}

export function projectVendorPayment(
  p: VendorPaymentSnapshot | null,
  ctx: { currency: string },
): DesiredEntry[] {
  if (!p || p.voidedAt) return [];
  assertBusinessCurrency(`vendor payment ${p.id}`, p.currency, ctx);
  const amount = paisa(dec(p.amount));
  if (!amount.isPositive()) return [];
  return [
    {
      sourceType: 'vendor_payment',
      sourceId: p.id,
      currency: p.currency,
      documentDate: dateKey(p.paidOn),
      narration: `Supplier payment ${formatVendorPaymentNumber(p.number)}`,
      lines: buildLines([
        {
          account: templateAccount('creditors'),
          amount,
          ...supplier(p.supplierId),
        },
        {
          account: vendorPaymentSourceAccount(p.paidFrom),
          amount: amount.negated(),
        },
      ]),
    },
  ];
}

export interface SupplierOpeningSnapshot {
  id: string;
  openingBalance: unknown;
  openingBalanceOn: Date | null;
  openingBalanceCurrency: string | null;
  createdAt: Date;
}

export function projectSupplierOpening(
  s: SupplierOpeningSnapshot | null,
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  if (!s) return [];
  const amount = paisa(dec(s.openingBalance));
  if (amount.isZero()) return [];
  assertBusinessCurrency(
    `supplier ${s.id} opening`,
    s.openingBalanceCurrency,
    ctx,
  );
  return [
    {
      sourceType: 'supplier_opening',
      sourceId: s.id,
      currency: ctx.currency,
      documentDate: s.openingBalanceOn
        ? dateKey(s.openingBalanceOn)
        : formatDateOnlyInTz(s.createdAt, ctx.timeZone),
      narration: 'Supplier opening balance',
      lines: buildLines([
        { account: templateAccount('opening_balance'), amount },
        {
          account: templateAccount('creditors'),
          amount: amount.negated(),
          ...supplier(s.id),
        },
      ]),
    },
  ];
}

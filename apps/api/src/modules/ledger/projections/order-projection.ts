import {
  DELIVERY_FEE_TAX_LINE_ID,
  ON_ACCOUNT_TENDER,
  INVOICED_PAYMENT_STATUSES,
  RECEIVED_PAYMENT_STATUSES,
} from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { paymentTip } from 'src/lib/payments';
import { creditNoteFor } from 'src/modules/tax';
import {
  componentRate,
  ecomSalesAccount,
  outputTaxAccount,
  paymentMethodAccount,
  refundMethodAccount,
  salesAccount,
  salesReturnsAccount,
  templateAccount,
  type AccountRef,
} from '../chart-of-accounts';
import { Prisma } from '@prisma/client';
import {
  ZERO,
  allocate,
  paisa,
  buildLines,
  dec,
  type Dec,
  type DesiredEntry,
  type SignedLine,
} from '../journal-math';

/**
 * RX-28: the journal entries one order should have, from its current state
 * (the order, its payments, their refunds, its line returns). Pure: the
 * projector loads the snapshot and diffs the result against what is posted.
 *
 *   invoice  Dr Debtors (customer)        total
 *            Cr Sales @ r%                taxable per slab
 *            Cr Output CGST/SGST/IGST @ c tax per component and rate
 *            Cr Delivery charges          an untaxed delivery fee
 *            Cr/Dr Round off              the paisa the total was rounded by
 *   payment  Dr Cash / UPI / Card / …     amount + tip
 *            Cr Debtors (customer)        amount
 *            (none for `on_account`, RX-31: the invoice's debit stays as
 *            the receivable until a customer receipt clears it)
 *            Cr Tips payable              tip (outside the bill, QA P0-5)
 *   refund   Dr Sales returns @ r%        credit-note taxable (GST return's)
 *            Dr Output tax @ c            credit-note tax
 *            Dr Debtors                   any part beyond the credit note
 *            Cr Cash / … / Return credit  amount (exchange → liability, ORD-5)
 *
 * The invoice and the credit notes use exactly the figures the GST return
 * uses (`creditNoteFor`, the stored breakdown), so the books reconcile with
 * GSTR-1 to the paisa. A payment before its invoice simply leaves Debtors
 * in credit (an advance) until the invoice posts.
 */

export interface OrderRefundSnapshot {
  id: string;
  amount: unknown;
  method: string;
  status: string;
  refundedAt: Date;
  creditNoteAmount: unknown;
  creditNoteNumber: string | null;
  creditNoteTaxable: unknown;
  creditNoteTax: unknown;
}

export interface OrderPaymentSnapshot {
  id: string;
  paymentNumber: string;
  amount: unknown;
  tipAmount: unknown;
  receipt: unknown;
  method: string;
  status: string;
  verification: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  clientCapturedAt: Date | null;
  currency: string;
  refundRecords: OrderRefundSnapshot[];
}

export interface OrderReturnSnapshot {
  id: string;
  refundIds: string[];
  lines: Array<{ taxRate: unknown; taxableValue: unknown; taxValue: unknown }>;
}

export interface OrderSnapshot {
  id: string;
  orderNumber: string;
  invoiceNumber: string | null;
  currency: string;
  customerId: string | null;
  deletedAt: Date | null;
  invoicedAt: Date | null;
  suppliedAt: Date | null;
  createdAt: Date;
  paymentStatus: string;
  /** `ecom_9_5` = the operator pays the GST (CGST s.9(5)). */
  taxRegime?: string | null;
  pricing: unknown;
  channel?: string | null;
  payments: OrderPaymentSnapshot[];
  returns: OrderReturnSnapshot[];
}

interface BreakdownItem {
  itemId?: unknown;
  taxRate?: unknown;
  taxableValue?: unknown;
  components?: Array<{ name?: unknown; rate?: unknown; amount?: unknown }>;
}

interface Pricing {
  total?: unknown;
  taxAmount?: unknown;
  deliveryFee?: unknown;
  deliveryFeeTaxed?: unknown;
  taxBreakdown?: {
    items?: BreakdownItem[];
    componentTotals?: Record<string, unknown>;
    rateSummary?: Array<{
      rate?: unknown;
      taxableValue?: unknown;
      components?: Record<string, unknown>;
    }>;
  };
}

/** One tax slab of the invoice: its taxable head and its tax heads. */
interface Slab {
  rate: string;
  taxable: Map<string, Dec>;
  tax: Map<string, Dec>;
}

/**
 * The invoice's credit side, by head, plus the per-slab split the credit
 * notes are allocated by.
 */
export interface InvoiceStructure {
  taxable: Map<string, Dec>;
  tax: Map<string, Dec>;
  /** Tax head code → its component name (`CGST`). */
  taxComponent: Map<string, string>;
  slabs: Map<string, Slab>;
  accounts: Map<string, AccountRef>;
  total: Dec;
  /** Credits outside the tax breakdown (an untaxed delivery fee), by head. */
  untaxed: Map<string, Dec>;
  /** No per-line breakdown: the one sales head Sales = total − tax − fee. */
  flatSales: AccountRef | null;
}

const add = (m: Map<string, Dec>, k: string, v: Dec) => {
  if (v.isZero()) return;
  m.set(k, (m.get(k) ?? ZERO()).plus(v));
};

const rateOf = (v: unknown): string => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0
    ? String(Math.round(n * 1000) / 1000)
    : '0';
};

/** The order is an invoice (GST return's test: `invoiceWindowWhere`/`creditNoteWhere`). */
export function isInvoiced(o: OrderSnapshot): boolean {
  if (o.deletedAt) return false;
  return (
    !!o.invoicedAt ||
    !!o.suppliedAt ||
    !!o.invoiceNumber ||
    (INVOICED_PAYMENT_STATUSES as readonly string[]).includes(o.paymentStatus)
  );
}

export function invoiceStructure(
  pricingRaw: unknown,
  opts: { ecom?: boolean } = {},
): InvoiceStructure {
  const sales = (rate: string | null) =>
    opts.ecom ? ecomSalesAccount() : salesAccount(rate);
  const p = (
    pricingRaw && typeof pricingRaw === 'object' ? pricingRaw : {}
  ) as Pricing;
  const s: InvoiceStructure = {
    taxable: new Map(),
    tax: new Map(),
    taxComponent: new Map(),
    slabs: new Map(),
    accounts: new Map(),
    total: dec(p.total),
    untaxed: new Map(),
    flatSales: null,
  };
  const slab = (rate: string): Slab => {
    let x = s.slabs.get(rate);
    if (!x) {
      x = { rate, taxable: new Map(), tax: new Map() };
      s.slabs.set(rate, x);
    }
    return x;
  };
  const credit = (
    kind: 'taxable' | 'tax',
    account: AccountRef,
    amount: Dec,
    rate: string | null,
    component?: string,
  ) => {
    if (amount.isZero()) return;
    s.accounts.set(account.code, account);
    add(kind === 'taxable' ? s.taxable : s.tax, account.code, amount);
    if (component) s.taxComponent.set(account.code, component);
    if (rate !== null)
      add(
        kind === 'taxable' ? slab(rate).taxable : slab(rate).tax,
        account.code,
        amount,
      );
  };

  const items = Array.isArray(p.taxBreakdown?.items)
    ? p.taxBreakdown.items
    : [];
  const summary = Array.isArray(p.taxBreakdown?.rateSummary)
    ? p.taxBreakdown.rateSummary
    : [];
  let feeInBreakdown = false;
  if (items.length > 0) {
    for (const item of items) {
      const rate = rateOf(item.taxRate);
      const isFee = item.itemId === DELIVERY_FEE_TAX_LINE_ID;
      if (isFee) feeInBreakdown = true;
      credit(
        'taxable',
        isFee ? templateAccount('delivery_charges') : sales(rate),
        dec(item.taxableValue),
        rate,
      );
      for (const c of Array.isArray(item.components) ? item.components : []) {
        const name = typeof c.name === 'string' && c.name ? c.name : 'TAX';
        credit(
          'tax',
          outputTaxAccount(name, rateOf(c.rate)),
          dec(c.amount),
          rate,
          name,
        );
      }
    }
  } else if (summary.length > 0) {
    for (const row of summary) {
      const rate = rateOf(row.rate);
      credit('taxable', sales(rate), dec(row.taxableValue), rate);
      for (const [name, amount] of Object.entries(row.components ?? {})) {
        credit(
          'tax',
          outputTaxAccount(name, rateOf(componentRate(name, Number(rate)))),
          dec(amount),
          rate,
          name,
        );
      }
    }
  } else {
    // A flat or untaxed order (no per-line breakdown): sales is what's left
    // of the total after the tax and an untaxed fee, so nothing goes to
    // round off by construction.
    const taxAmount = dec(p.taxAmount);
    const fee = p.deliveryFeeTaxed === true ? ZERO() : dec(p.deliveryFee);
    const comps = Object.entries(p.taxBreakdown?.componentTotals ?? {}).filter(
      ([, v]) => !dec(v).isZero(),
    );
    if (comps.length > 0) {
      for (const [name, amount] of comps) {
        credit('tax', outputTaxAccount(name, null), dec(amount), null, name);
      }
    } else if (!taxAmount.isZero()) {
      credit('tax', outputTaxAccount('TAX', null), taxAmount, null, 'TAX');
    }
    if (!fee.isZero()) {
      credit('taxable', templateAccount('delivery_charges'), fee, null);
      add(s.untaxed, 'delivery_charges', fee);
    }
    s.flatSales = sales(null);
    credit('taxable', sales(null), s.total.minus(taxAmount).minus(fee), null);
    return s;
  }
  const fee = dec(p.deliveryFee);
  if (!feeInBreakdown && fee.isPositive()) {
    credit('taxable', templateAccount('delivery_charges'), fee, null);
    add(s.untaxed, 'delivery_charges', fee);
  }
  return s;
}

/**
 * The most a document may be off its own breakdown and still post the
 * difference to Round off: a total rounded to the rupee, or a paisa of tax
 * rounding. Anything bigger is a breakdown that doesn't add up (a stale
 * legacy re-price, a charge outside the breakdown): the unit fails and is
 * retried with backoff instead of hiding the gap in Round off.
 */
export const ROUND_OFF_LIMIT = 1;

function roundOff(amount: Dec, what: string): SignedLine {
  if (amount.abs().greaterThan(ROUND_OFF_LIMIT)) {
    throw new Error(
      `LEDGER_ROUND_OFF_TOO_LARGE: ${what} is ${amount.toFixed(2)} off its breakdown`,
    );
  }
  return { account: templateAccount('round_off'), amount };
}

const customerParty = (o: OrderSnapshot) => ({
  partyType: 'customer' as const,
  partyId: o.customerId ?? null,
});

function invoiceEntry(
  o: OrderSnapshot,
  tz: string,
  s: InvoiceStructure,
): DesiredEntry | null {
  if (!isInvoiced(o) || !s.total.isPositive()) return null;
  const signed: SignedLine[] = [
    {
      account: templateAccount('debtors'),
      amount: s.total,
      ...customerParty(o),
    },
  ];
  let credits = ZERO();
  for (const m of [s.taxable, s.tax]) {
    for (const [code, amount] of m) {
      signed.push({ account: s.accounts.get(code), amount: amount.negated() });
      credits = credits.plus(amount);
    }
  }
  // What the total was rounded by (or any paisa the breakdown misses).
  signed.push(roundOff(credits.minus(s.total), `invoice ${o.id}`));
  const date = o.suppliedAt ?? o.invoicedAt ?? o.createdAt;
  return {
    sourceType: 'sales_invoice',
    sourceId: o.id,
    currency: o.currency,
    documentDate: formatDateOnlyInTz(date, tz),
    narration: `Sales invoice ${o.invoiceNumber ?? o.orderNumber}`,
    lines: buildLines(signed),
  };
}

/** The payment took money toward the order (`paymentBreakdown`'s rule). */
export function paymentCounts(p: OrderPaymentSnapshot): boolean {
  return (
    !p.deletedAt &&
    (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status) &&
    p.verification !== 'disputed'
  );
}

function paymentEntry(
  o: OrderSnapshot,
  p: OrderPaymentSnapshot,
  tz: string,
): DesiredEntry | null {
  if (!paymentCounts(p)) return null;
  // RX-31: a bill put on account took no money: the invoice's Debtors debit
  // is the customer's receivable, and a customer receipt clears it.
  if (p.method === ON_ACCOUNT_TENDER) return null;
  const amount = dec(p.amount);
  const tip = dec(paymentTip(p));
  if (!amount.plus(tip).isPositive()) return null;
  return {
    sourceType: 'sales_payment',
    sourceId: p.id,
    currency: o.currency,
    documentDate: formatDateOnlyInTz(p.clientCapturedAt ?? p.createdAt, tz),
    narration: `Receipt ${p.paymentNumber} for ${o.invoiceNumber ?? o.orderNumber}`,
    lines: buildLines([
      { account: paymentMethodAccount(p.method), amount: amount.plus(tip) },
      {
        account: templateAccount('debtors'),
        amount: amount.negated(),
        ...customerParty(o),
      },
      { account: templateAccount('tips_payable'), amount: tip.negated() },
    ]),
  };
}

/**
 * The weights a credit note's taxable value and tax are split by: the
 * returned lines' own slabs for a line return (ORD-4), else the invoice's.
 */
function creditWeights(
  s: InvoiceStructure,
  ret: OrderReturnSnapshot | undefined,
): { taxable: Map<string, Dec>; tax: Map<string, Dec> } {
  if (ret && ret.lines.length > 0) {
    const taxable = new Map<string, Dec>();
    const tax = new Map<string, Dec>();
    let ok = true;
    for (const line of ret.lines) {
      const slab = s.slabs.get(rateOf(line.taxRate));
      if (!slab) {
        ok = false;
        break;
      }
      const lineTaxable = dec(line.taxableValue);
      const lineTax = dec(line.taxValue);
      const slabTaxable = [...slab.taxable.values()].reduce(
        (a, b) => a.plus(b),
        ZERO(),
      );
      const slabTax = [...slab.tax.values()].reduce(
        (a, b) => a.plus(b),
        ZERO(),
      );
      for (const [code, v] of slab.taxable) {
        if (slabTaxable.isPositive())
          add(taxable, code, lineTaxable.times(v).dividedBy(slabTaxable));
      }
      for (const [code, v] of slab.tax) {
        if (slabTax.isPositive())
          add(tax, code, lineTax.times(v).dividedBy(slabTax));
      }
    }
    if (ok) return { taxable, tax };
  }
  // The note's taxable value never includes an untaxed charge.
  return {
    taxable: new Map([...s.taxable].filter(([code]) => !s.untaxed.has(code))),
    tax: s.tax,
  };
}

function refundEntry(
  o: OrderSnapshot,
  p: OrderPaymentSnapshot,
  r: OrderRefundSnapshot,
  tz: string,
  s: InvoiceStructure,
): DesiredEntry | null {
  if (r.status !== 'completed') return null;
  const amount = dec(r.amount);
  if (!amount.isPositive()) return null;
  const leaves = refundMethodAccount(r.method, p.method);
  const signed: SignedLine[] = [
    {
      account: leaves,
      amount: amount.negated(),
      // RX-31: a refund back onto the account lowers the customer's party
      // balance in Sundry debtors.
      ...(leaves.code === 'debtors' && customerParty(o)),
    },
  ];
  const note = isInvoiced(o)
    ? creditNoteFor(
        {
          id: r.id,
          amount: r.amount,
          creditNoteAmount: r.creditNoteAmount,
          creditNoteNumber: r.creditNoteNumber,
          creditNoteTaxable: r.creditNoteTaxable,
          creditNoteTax: r.creditNoteTax,
          refundedAt: r.refundedAt,
          payment: {
            order: {
              id: o.id,
              orderNumber: o.orderNumber,
              invoiceNumber: o.invoiceNumber,
              pricing: o.pricing,
              channel: o.channel ?? null,
            },
          },
        },
        tz,
      )
    : null;
  let covered = ZERO();
  if (note) {
    const ret = o.returns.find((x) => x.refundIds.includes(r.id));
    const w = creditWeights(s, ret);
    const fallbackSales = salesAccount(null);
    const taxable = allocate(
      dec(note.taxableValue),
      w.taxable,
      fallbackSales.code,
    );
    for (const [code, v] of taxable) {
      const salesHead = s.accounts.get(code) ?? fallbackSales;
      signed.push({ account: salesReturnsAccount(salesHead), amount: v });
    }
    for (const [name, value] of Object.entries(note.components)) {
      const own = new Map(
        [...w.tax].filter(([code]) => s.taxComponent.get(code) === name),
      );
      const fallbackTax = outputTaxAccount(name, null);
      for (const [code, v] of allocate(dec(value), own, fallbackTax.code)) {
        signed.push({
          account: s.accounts.get(code) ?? fallbackTax,
          amount: v,
        });
      }
    }
    const noteTax = Object.values(note.components).reduce(
      (a, v) => a.plus(dec(v)),
      ZERO(),
    );
    // The note's tax with no component split (a flat order): one head.
    const unsplit = dec(note.totalTax).minus(noteTax);
    if (!unsplit.isZero())
      signed.push({ account: outputTaxAccount('TAX', null), amount: unsplit });
    const value = dec(note.value);
    let residual = value
      .minus(dec(note.taxableValue))
      .minus(dec(note.totalTax));
    // The untaxed charges' share of the note (a delivery fee outside the
    // tax: `creditNoteFor` leaves it outside the taxable value), pro rata.
    const untaxedTotal = [...s.untaxed.values()].reduce(
      (a, v) => a.plus(v),
      ZERO(),
    );
    if (untaxedTotal.isPositive() && s.total.isPositive()) {
      const ratio = Prisma.Decimal.min(1, value.dividedBy(s.total));
      const share = paisa(untaxedTotal.times(ratio));
      for (const [code, v] of allocate(share, s.untaxed, 'delivery_charges')) {
        signed.push({
          account: s.accounts.get(code) ?? templateAccount('delivery_charges'),
          amount: v,
        });
      }
      residual = residual.minus(share);
    }
    if (s.flatSales) {
      // No breakdown: the note's value less its tax is all sales back.
      signed.push({
        account: salesReturnsAccount(s.flatSales),
        amount: residual,
      });
    } else {
      signed.push(roundOff(residual, `credit note ${r.id}`));
    }
    covered = value;
  }
  // Anything beyond the credit note returns an advance or an overpayment.
  signed.push({
    account: templateAccount('debtors'),
    amount: amount.minus(covered),
    ...customerParty(o),
  });
  const isCredit = r.method === 'exchange_credit';
  const doc = o.invoiceNumber ?? o.orderNumber;
  return {
    sourceType: isCredit ? 'return_credit' : 'refund',
    sourceId: r.id,
    currency: o.currency,
    documentDate: formatDateOnlyInTz(r.refundedAt, tz),
    narration: `${isCredit ? 'Return credit' : 'Refund'} on ${doc}${r.creditNoteNumber ? `, credit note ${r.creditNoteNumber}` : ''}`,
    lines: buildLines(signed),
  };
}

/** Every entry the order should have now, in document order. */
export function projectOrder(
  o: OrderSnapshot,
  timeZone: string,
): DesiredEntry[] {
  // A payment always carries its order's currency; a mismatch would split
  // Debtors across currencies, so it is refused (the unit backs off).
  for (const p of o.payments) {
    if (p.currency && p.currency !== o.currency) {
      throw new Error(
        `LEDGER_CURRENCY_MISMATCH: payment ${p.id} is ${p.currency}, order ${o.id} is ${o.currency}`,
      );
    }
  }
  const s = invoiceStructure(o.pricing, { ecom: o.taxRegime === 'ecom_9_5' });
  const out: DesiredEntry[] = [];
  const inv = invoiceEntry(o, timeZone, s);
  if (inv) out.push(inv);
  for (const p of o.payments) {
    const pay = paymentEntry(o, p, timeZone);
    if (pay) out.push(pay);
    for (const r of p.refundRecords) {
      const ref = refundEntry(o, p, r, timeZone, s);
      if (ref) out.push(ref);
    }
  }
  return out.filter((e) => e.lines.length > 0);
}

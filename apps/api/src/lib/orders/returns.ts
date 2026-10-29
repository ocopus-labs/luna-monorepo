import type { Prisma } from '@prisma/client';
import { netLineAmount } from '@ocopus/domain';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';

/**
 * ORD-4: line returns with server-computed amounts (foundations plan §4,
 * retail-plan §2.3).
 *
 * Two halves:
 *  - pure money: what each order line was sold for (`orderLineValues`),
 *    what returning `qty` of it is worth (`returnValueFor`) and how a return's
 *    value is spread over the order's payments (`allocateReturnRefund`);
 *  - the port the returns module records the money through
 *    (`RETURN_REFUNDS`), provided by the payment module, so the returns code
 *    never imports the payment module (same pattern as ORD-3's
 *    `INSTANT_SALE_PAYMENTS`).
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** What one order line was charged, from the order's stored pricing. */
export interface OrderLineValue {
  lineId: string;
  name: string;
  menuItemId: string | null;
  /** CAT-9: the variant the line sold (absent = none). */
  variantId?: string;
  /** CAT-9: the variant as sold (`M / Navy`), for screens and slips. */
  variantLabel?: string;
  /** Units on the line. */
  quantity: number;
  /** The rate the line was charged at, percent. */
  taxRate: number;
  /** Taxable value after its share of the order discount (and service charge). */
  taxable: number;
  /** Tax charged on that taxable value. */
  tax: number;
  /** taxable + tax. */
  total: number;
}

interface LineJson {
  id?: unknown;
  name?: unknown;
  menuItemId?: unknown;
  variantId?: unknown;
  variant?: { label?: unknown } | null;
  quantity?: unknown;
  totalPrice?: unknown;
  taxRate?: unknown;
  status?: unknown;
  /** RX-20: `{ type, value, amount }`; the line sold for `totalPrice` less it. */
  lineDiscount?: { type?: unknown; value?: unknown } | null;
  /** RX-21: what schemes took off the line (`{ id, name, amount }[]`). */
  promotions?: Array<{ id?: unknown; name?: unknown; amount?: unknown }> | null;
}

interface PricingJson {
  discountAmount?: unknown;
  pointsDiscount?: unknown;
  serviceCharge?: unknown;
  taxAmount?: unknown;
  deliveryFeeTax?: unknown;
  taxBreakdown?: {
    items?: Array<{
      itemId?: unknown;
      taxableValue?: unknown;
      taxRate?: unknown;
      totalTax?: unknown;
    }>;
  } | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Split `amount` across `weights` pro-rata, exact to the paisa (the same rule
 * `priceOrder` allocates the order discount and service charge with: the
 * rounding drift goes on the last positive weight).
 */
export function allocatePro(
  amount: number,
  weights: readonly number[],
): number[] {
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (!(totalWeight > 0) || amount === 0) return weights.map(() => 0);
  const shares = weights.map((w) => round2((amount * w) / totalWeight));
  const drift = round2(amount - shares.reduce((s, v) => s + v, 0));
  if (drift !== 0) {
    let last = weights.length - 1;
    while (last > 0 && !(weights[last] > 0)) last -= 1;
    shares[last] = round2(shares[last] + drift);
  }
  return shares;
}

/**
 * Every live (not cancelled) line's sold value, read from what the order
 * stored when it was priced, never from the menu or the client:
 *
 *  - with a per-line tax breakdown (every order priced under a tax regime):
 *    the line's `taxableValue` (its amount less its share of the order
 *    discount and loyalty points, plus its share of the service charge) and
 *    its `totalTax`, exactly as invoiced;
 *  - without one (flat rate, no tax, orders priced before per-line tax): the
 *    discount, points and service charge are allocated pro-rata to the line
 *    amounts as `priceOrder` does, and the order's item tax (`taxAmount` less
 *    any delivery-fee tax) pro-rata to those taxable values, so the lines
 *    always add up to the invoice.
 *
 * The delivery fee (and its tax) belongs to no line and is never returned
 * through a line.
 */
export function orderLineValues(
  items: unknown,
  pricing: unknown,
): Map<string, OrderLineValue> {
  const lines = (Array.isArray(items) ? (items as LineJson[]) : []).filter(
    (l) => typeof l?.id === 'string' && l.status !== 'cancelled',
  );
  const p = (pricing ?? {}) as PricingJson;
  const breakdown = new Map(
    (p.taxBreakdown?.items ?? [])
      .filter((i) => typeof i?.itemId === 'string')
      .map((i) => [i.itemId as string, i]),
  );
  const out = new Map<string, OrderLineValue>();
  const base = (l: LineJson) => ({
    lineId: l.id as string,
    name: typeof l.name === 'string' ? l.name : 'Item',
    menuItemId: typeof l.menuItemId === 'string' ? l.menuItemId : null,
    ...(typeof l.variantId === 'string' && { variantId: l.variantId }),
    ...(typeof l.variant?.label === 'string' && {
      variantLabel: l.variant.label,
    }),
    quantity: Math.max(0, Math.floor(num(l.quantity))),
  });

  if (lines.length > 0 && lines.every((l) => breakdown.has(l.id as string))) {
    for (const l of lines) {
      const b = breakdown.get(l.id as string);
      const taxable = round2(Math.max(0, num(b.taxableValue)));
      const tax = round2(Math.max(0, num(b.totalTax)));
      out.set(l.id as string, {
        ...base(l),
        taxRate: num(b.taxRate),
        taxable,
        tax,
        total: round2(taxable + tax),
      });
    }
    return out;
  }

  // RX-20: each line net of its own discount, as `priceOrder` priced it
  // (RX-21: and of its schemes' shares, the line discount on what they left).
  const amounts = lines.map((l) =>
    netLineAmount({
      totalPrice: num(l.totalPrice),
      lineDiscount: l.lineDiscount,
      promotions: l.promotions,
    }),
  );
  const subtotal = round2(amounts.reduce((s, a) => s + a, 0));
  const off = Math.min(
    subtotal,
    round2(
      Math.max(0, num(p.discountAmount)) + Math.max(0, num(p.pointsDiscount)),
    ),
  );
  const discountShares = allocatePro(off, amounts);
  const chargeShares = allocatePro(Math.max(0, num(p.serviceCharge)), amounts);
  const taxable = amounts.map((a, i) =>
    round2(Math.max(0, a - discountShares[i] + chargeShares[i])),
  );
  const itemTax = round2(
    Math.max(0, num(p.taxAmount) - Math.max(0, num(p.deliveryFeeTax))),
  );
  const taxShares = allocatePro(itemTax, taxable);
  lines.forEach((l, i) => {
    out.set(l.id as string, {
      ...base(l),
      taxRate: num(l.taxRate),
      taxable: taxable[i],
      tax: taxShares[i],
      total: round2(taxable[i] + taxShares[i]),
    });
  });
  return out;
}

/** What a line has had returned so far (Σ its `sales_return_lines`). */
export interface ReturnedSoFar {
  quantity: number;
  taxable: number;
  tax: number;
}

export const NOTHING_RETURNED: ReturnedSoFar = {
  quantity: 0,
  taxable: 0,
  tax: 0,
};

/**
 * The value of returning `qty` more units of `line`: its taxable value and
 * tax × qty / line quantity, each to the paisa. The return that takes the
 * line's last units gets exactly what is left (line value − everything
 * returned before), so a line returned piece by piece adds up to what it
 * was sold for, never a paisa more or less.
 */
export function returnValueFor(
  line: OrderLineValue,
  qty: number,
  prior: ReturnedSoFar = NOTHING_RETURNED,
): { taxable: number; tax: number; total: number } {
  if (!(line.quantity > 0) || !(qty > 0))
    return { taxable: 0, tax: 0, total: 0 };
  const last = prior.quantity + qty >= line.quantity;
  const taxable = last
    ? round2(Math.max(0, line.taxable - prior.taxable))
    : round2((line.taxable * qty) / line.quantity);
  const tax = last
    ? round2(Math.max(0, line.tax - prior.tax))
    : round2((line.tax * qty) / line.quantity);
  return { taxable, tax, total: round2(taxable + tax) };
}

/** A payment of the order and the money it still holds towards it. */
export interface RefundablePayment {
  id: string;
  held: number;
}

/**
 * Spread `amount` over the payments, largest holding first (ties by id, so
 * the split is deterministic). Null when the payments together hold less
 * than `amount` (an over-refund).
 */
export function allocateReturnRefund(
  amount: number,
  payments: readonly RefundablePayment[],
): Array<{ paymentId: string; amount: number }> | null {
  let left = round2(amount);
  const out: Array<{ paymentId: string; amount: number }> = [];
  const sorted = [...payments]
    .filter((p) => p.held > 0.004)
    .sort(
      (a, b) => b.held - a.held || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  for (const p of sorted) {
    if (left <= 0.004) break;
    const take = round2(Math.min(left, p.held));
    if (take <= 0) continue;
    out.push({ paymentId: p.id, amount: take });
    left = round2(left - take);
  }
  return left > 0.004 ? null : out;
}

/**
 * Like `allocateReturnRefund`, but spends the `preferred` payments (largest
 * first) before any of `others`: a return refunded to its original tenders
 * goes to the payments that can be refunded in the transaction (cash, card on
 * a terminal, UPI) before an online gateway payment. Null on an over-refund.
 */
export function allocateReturnRefundPreferring(
  amount: number,
  preferred: readonly RefundablePayment[],
  others: readonly RefundablePayment[],
): Array<{ paymentId: string; amount: number }> | null {
  const firstHeld = round2(
    preferred.reduce((s, p) => s + Math.max(0, p.held), 0),
  );
  const fromFirst = round2(Math.min(round2(amount), firstHeld));
  const first = allocateReturnRefund(fromFirst, preferred);
  const rest = allocateReturnRefund(round2(amount - fromFirst), others);
  return first && rest ? [...first, ...rest] : null;
}

// ── The port ────────────────────────────────────────────────────────────

/**
 * How a return's value goes back. ORD-5 `exchange_credit`: no money out; the
 * value becomes return credit on the return (credit notes still issued),
 * spent on a new sale with the `return_credit` tender (`return-credit.ts`).
 */
export const RETURN_REFUND_METHODS = [
  'original',
  'cash',
  'other',
  'exchange_credit',
  // RX-48: no money out; the value goes to the bill's customer's store
  // credit wallet (the credit notes are still issued). Needs a customer.
  'store_credit',
] as const;
export type ReturnRefundMethod = (typeof RETURN_REFUND_METHODS)[number];

export const RETURN_REFUNDS = Symbol('RETURN_REFUNDS');

/** The order as the caller read it under its lock. */
export interface ReturnOrderRef {
  id: string;
  businessId: string;
  orderNumber: string;
  paymentStatus: string;
  invoiceNumber: string | null;
  invoicedAt: Date | null;
  pricing: unknown;
  discountsApplied?: unknown;
}

export interface ReturnRefundRequest {
  businessId: string;
  staffId: string;
  orderId: string;
  order: ReturnOrderRef;
  /** The `sales_returns` row id: the source of its stock movements. */
  returnId: string;
  /** Server-computed value to give back (= taxable + tax). */
  amount: number;
  /** The returned lines' taxable value and tax: the credit notes' own split. */
  taxable: number;
  tax: number;
  refundMethod: ReturnRefundMethod;
  reason?: string;
  /** Lines going back on the shelf. */
  restock: ReadonlyArray<{ orderLineId: string; qty: number }>;
  context?: { ipAddress?: string; userAgent?: string };
}

export interface ReturnRefundRecord {
  refundId: string;
  paymentId: string;
  amount: number;
  method: string;
  creditNoteNumber: string | null;
  creditNoteFinancialYear: string | null;
}

export interface ReturnRefundOutcome {
  refunds: ReturnRefundRecord[];
  orderPaymentStatus: string;
  drawerRecorded?: boolean;
  /** How a non-cash payment handed back in cash was paid (QA P2-13), else null. */
  cashForNonCash: string | null;
  stockStates: CatalogStockStateChange[];
  /**
   * ORD-5: Σ the refunds given as return credit (`exchange_credit`), which
   * the return holds as `credit_amount` / `credit_balance`. 0 when all of it
   * went back as money.
   */
  creditAmount: number;
  /**
   * RX-48: Σ the refunds that went to a store credit wallet (`store_credit`:
   * a return settled to the wallet, and wallet payments given back to the
   * wallet they were spent from). The return's settlement reads this.
   */
  walletAmount?: number;
  /**
   * CH-FX3: the part of `walletAmount` credited to the bill's customer's
   * wallet as the return's own statement line (money payments settled to
   * the wallet; wallet payments restored to their own wallet are not in
   * it). Sent with `walletBalanceAfter`, which is that wallet's balance.
   */
  walletCreditedAmount?: number;
  /** RX-48: the bill's customer's wallet balance after the return credited it. */
  walletBalanceAfter?: number;
}

export interface ReturnRefunds {
  /**
   * Refund `amount` over the order's payments (largest holding first), one
   * refund per payment touched and one GST credit note for the whole return
   * (on the first refund; QA-F1 RCP-5), cash out of the drawer, stock back,
   * loyalty and coupon settled: all in `tx`, under the caller's order lock.
   */
  refundReturnTx(
    tx: Prisma.TransactionClient,
    req: ReturnRefundRequest,
  ): Promise<ReturnRefundOutcome>;
  /** After the commit: order screens, stock availability, a drawer warning. */
  afterReturn(
    businessId: string,
    orderId: string,
    outcome: ReturnRefundOutcome,
  ): Promise<{ code: 'CASH_NOT_IN_DRAWER'; message: string } | undefined>;
}

/**
 * `GET …/orders/by-invoice`: the order id carrying a tax invoice number in a
 * business (404 when none). Provided by the returns module, so the order
 * controller doesn't import it.
 */
export const ORDER_INVOICE_LOOKUP = Symbol('ORDER_INVOICE_LOOKUP');

export interface OrderInvoiceLookup {
  orderIdByInvoice(businessId: string, invoiceNumber: string): Promise<string>;
}

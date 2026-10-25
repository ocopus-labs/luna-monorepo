import { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES, creditNoteValue } from 'src/lib/payments';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { ZERO, dec, money, orderTax, orderTaxableValue } from './tax-value';

/**
 * Credit notes for tax reporting. Orders are reported at their invoice value
 * (paid, partially refunded or refunded); every COMPLETED refund in the
 * period is a credit note against its order's invoice, dated by when it was
 * refunded (D2: a September sale refunded in October reduces October). Its
 * taxable value and tax are pro-rata to the invoice, split across components
 * (CGST/SGST/IGST/VAT…) the same way.
 *
 *   net tax liability = tax on invoices − tax on credit notes
 */

export interface CreditNoteRow {
  refundId: string;
  refundedAt: string;
  /** `YYYY-MM-DD` in the business timezone: the credit note's date. */
  refundDate: string;
  orderId: string;
  /** The original invoice the note is against. */
  invoiceNumber: string;
  /**
   * The note's own number from the credit-note series (`INV2627/C000012`).
   * Null for refunds completed before numbering existed (or with no invoice
   * number on the order); those were never renumbered.
   */
  creditNoteNumber: string | null;
  /** AG-04: the app of a refunded app order (its Table 14(b) row). */
  channel?: string;
  /** Credit-note value (tax inclusive). */
  value: number;
  taxableValue: number;
  totalTax: number;
  components: Record<string, number>;
}

export interface CreditNoteSummary {
  count: number;
  value: number;
  taxableValue: number;
  totalTax: number;
  componentTotals: Record<string, number>;
  notes: CreditNoteRow[];
}

interface RefundWithOrder {
  id: string;
  amount: unknown;
  creditNoteAmount?: unknown;
  creditNoteNumber?: string | null;
  /** ORD-4: a line return's note carries its own; null = pro-rata. */
  creditNoteTaxable?: unknown;
  creditNoteTax?: unknown;
  refundedAt: Date;
  payment: {
    order: {
      id: string;
      orderNumber: string;
      invoiceNumber: string | null;
      pricing: unknown;
      channel?: string | null;
    };
  };
}

/**
 * One credit note: its value is the refund's credit-note value; its taxable
 * value and tax are the invoice's (BE-FIN-06: taxable after discount, service
 * charge included) pro-rata to value / invoice total, each component the same
 * way. Anything outside the taxable value (a delivery fee) stays outside.
 * ORD-4: a line return's note carries the returned lines' own taxable value
 * and tax (`creditNoteTaxable` / `creditNoteTax`), used as they are; its
 * tax is split over the invoice's components in their proportions.
 */
export function creditNoteFor(
  refund: RefundWithOrder,
  timeZone = 'UTC',
): CreditNoteRow | null {
  const value = dec(creditNoteValue(refund));
  if (!value.greaterThan(0)) return null;
  const order = refund.payment.order;
  const pricing = (order.pricing ?? {}) as { total?: unknown };
  const total = dec(pricing.total);
  const ratio = total.greaterThan(0)
    ? Prisma.Decimal.min(1, value.dividedBy(total))
    : ZERO();
  const tax = orderTax(order.pricing);
  const own = refund.creditNoteTax != null && refund.creditNoteTaxable != null;
  const totalTax = own
    ? money(dec(refund.creditNoteTax))
    : money(tax.total.times(ratio));
  // The share of each component: pro-rata to the note's part of the
  // invoice's tax (its own tax ÷ invoice tax, or the value ratio).
  const componentRatio = own
    ? tax.total.greaterThan(0)
      ? dec(totalTax).dividedBy(tax.total)
      : ZERO()
    : ratio;
  // Each component pro-rata, rounded; any rounding paisa goes to the last one
  // so CGST + SGST always equals the credit note's tax.
  const components: Record<string, number> = {};
  const names = Object.keys(tax.components);
  let allocated = ZERO();
  names.forEach((name, i) => {
    const share =
      i === names.length - 1
        ? dec(totalTax).minus(allocated)
        : dec(money(tax.components[name].times(componentRatio)));
    components[name] = money(share);
    allocated = allocated.plus(share);
  });
  const refundedAt = new Date(refund.refundedAt);
  return {
    refundId: refund.id,
    refundedAt: refundedAt.toISOString(),
    refundDate: formatDateOnlyInTz(refundedAt, timeZone),
    orderId: order.id,
    invoiceNumber: order.invoiceNumber || order.orderNumber,
    creditNoteNumber: refund.creditNoteNumber ?? null,
    ...(order.channel && { channel: order.channel }),
    value: money(value),
    taxableValue: own
      ? money(dec(refund.creditNoteTaxable))
      : money(orderTaxableValue(order.pricing).times(ratio)),
    totalTax,
    components,
  };
}

export function summariseCreditNotes(
  refunds: RefundWithOrder[],
  timeZone = 'UTC',
): CreditNoteSummary {
  const notes = refunds
    .map((r) => creditNoteFor(r, timeZone))
    .filter((n): n is CreditNoteRow => n !== null);
  const componentTotals: Record<string, Prisma.Decimal> = {};
  let value = ZERO();
  let taxableValue = ZERO();
  let totalTax = ZERO();
  for (const n of notes) {
    value = value.plus(dec(n.value));
    taxableValue = taxableValue.plus(dec(n.taxableValue));
    totalTax = totalTax.plus(dec(n.totalTax));
    for (const [k, v] of Object.entries(n.components)) {
      componentTotals[k] = (componentTotals[k] ?? ZERO()).plus(dec(v));
    }
  }
  return {
    count: notes.length,
    value: money(value),
    taxableValue: money(taxableValue),
    totalTax: money(totalTax),
    componentTotals: Object.fromEntries(
      Object.entries(componentTotals).map(([k, v]) => [k, money(v)]),
    ),
    notes,
  };
}

export interface CreditNoteWindow {
  start: Date;
  end: Date;
  timeZone?: string;
  currency?: string;
  taxRegime?: 'regular' | 'ecom_9_5';
}

/**
 * The refunds that are this business's credit notes in the window: the one
 * filter the GST summary, the tax export and GSTR-1 (RX-26) share, so they
 * always count the same notes.
 */
export function creditNoteWhere(businessId: string, range: CreditNoteWindow) {
  const ecom = range.taxRegime === 'ecom_9_5';
  return {
    businessId,
    status: 'completed',
    refundedAt: { gte: range.start, lt: range.end },
    // Only invoiced orders get credit notes: a refunded deposit on an order
    // that was never fully paid (and so never invoiced) is not one.
    payment: {
      businessId,
      order: {
        businessId,
        deletedAt: null,
        ...(range.currency ? { currency: range.currency } : {}),
        taxRegime: ecom ? 'ecom_9_5' : { not: 'ecom_9_5' },
        OR: [
          { invoiceNumber: { not: null } },
          { paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] } },
        ],
      },
    },
  } satisfies Prisma.RefundWhereInput;
}

/** The refund columns a credit note is computed from (`creditNoteFor`). */
export const CREDIT_NOTE_REFUND_SELECT = {
  id: true,
  amount: true,
  creditNoteAmount: true,
  creditNoteNumber: true,
  creditNoteTaxable: true,
  creditNoteTax: true,
  refundedAt: true,
} as const;

/**
 * Completed refunds of this business refunded within `[start, end)` (a
 * `FinanceRange`: `end` is midnight after the last day, business timezone).
 *
 * AG-04: refunds of app orders under s.9(5) are not GST credit notes (the
 * restaurant charged no GST and issued no tax invoice); they are left out
 * by default, and `taxRegime: 'ecom_9_5'` loads only them, for the Table
 * 14(b) net value.
 */
export async function loadCreditNotes(
  prisma: { refund: Pick<Prisma.TransactionClient['refund'], 'findMany'> },
  businessId: string,
  range: CreditNoteWindow,
): Promise<CreditNoteSummary> {
  const refunds = await prisma.refund.findMany({
    where: creditNoteWhere(businessId, range),
    orderBy: { refundedAt: 'asc' },
    select: {
      ...CREDIT_NOTE_REFUND_SELECT,
      payment: {
        select: {
          order: {
            select: {
              id: true,
              orderNumber: true,
              invoiceNumber: true,
              pricing: true,
              channel: true,
            },
          },
        },
      },
    },
  });
  return summariseCreditNotes(refunds, range.timeZone ?? 'UTC');
}

/**
 * How to present a net tax figure. Negative (more tax credited back than
 * invoiced in the period) is an adjustment carried forward to the next
 * return, not a payable; the number itself is never clamped.
 */
export function netTaxLiabilityLabel(
  net: number,
): 'payable' | 'adjustment carried forward' {
  return net < 0 ? 'adjustment carried forward' : 'payable';
}

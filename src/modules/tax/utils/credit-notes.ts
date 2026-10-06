import type { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES, creditNoteValue } from 'src/lib/payments';

/**
 * Credit notes for tax reporting. Orders are reported at their invoice value
 * (paid, partially refunded or refunded); every COMPLETED refund in the
 * period is a credit note against its order's invoice, dated by when it was
 * refunded. Its tax portion is pro-rata to the invoice (tax / total), split
 * across components (CGST/SGST/IGST/VAT…) the same way.
 *
 *   net tax liability = tax on invoices − tax on credit notes
 */

export interface CreditNoteRow {
  refundId: string;
  refundedAt: string;
  orderId: string;
  invoiceNumber: string;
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

const round = (v: number) => Math.round(v * 100) / 100;

interface RefundWithOrder {
  id: string;
  amount: unknown;
  creditNoteAmount?: unknown;
  refundedAt: Date;
  payment: {
    order: {
      id: string;
      orderNumber: string;
      invoiceNumber: string | null;
      pricing: unknown;
    };
  };
}

export function creditNoteFor(refund: RefundWithOrder): CreditNoteRow | null {
  const value = creditNoteValue(refund);
  if (!(value > 0)) return null;
  const order = refund.payment.order;
  const pricing = (order.pricing ?? {}) as {
    total?: number;
    taxAmount?: number;
    taxBreakdown?: { componentTotals?: Record<string, number> };
  };
  const total = Number(pricing.total ?? 0);
  const ratio = total > 0 ? Math.min(1, value / total) : 0;
  const totalTax = round(Number(pricing.taxAmount ?? 0) * ratio);
  const components: Record<string, number> = {};
  for (const [name, amount] of Object.entries(
    pricing.taxBreakdown?.componentTotals ?? {},
  )) {
    components[name] = round(Number(amount) * ratio);
  }
  return {
    refundId: refund.id,
    refundedAt: new Date(refund.refundedAt).toISOString(),
    orderId: order.id,
    invoiceNumber: order.invoiceNumber || order.orderNumber,
    value,
    taxableValue: round(value - totalTax),
    totalTax,
    components,
  };
}

export function summariseCreditNotes(
  refunds: RefundWithOrder[],
): CreditNoteSummary {
  const notes = refunds
    .map(creditNoteFor)
    .filter((n): n is CreditNoteRow => n !== null);
  const componentTotals: Record<string, number> = {};
  for (const n of notes) {
    for (const [k, v] of Object.entries(n.components)) {
      componentTotals[k] = round((componentTotals[k] ?? 0) + v);
    }
  }
  return {
    count: notes.length,
    value: round(notes.reduce((s, n) => s + n.value, 0)),
    taxableValue: round(notes.reduce((s, n) => s + n.taxableValue, 0)),
    totalTax: round(notes.reduce((s, n) => s + n.totalTax, 0)),
    componentTotals,
    notes,
  };
}

/** Completed refunds of this business refunded within [from, to]. */
export async function loadCreditNotes(
  prisma: { refund: Pick<Prisma.TransactionClient['refund'], 'findMany'> },
  restaurantId: string,
  from: Date,
  to: Date,
): Promise<CreditNoteSummary> {
  const refunds = await prisma.refund.findMany({
    where: {
      restaurantId,
      status: 'completed',
      refundedAt: { gte: from, lte: to },
      // Only invoiced orders get credit notes: a refunded deposit on an order
      // that was never fully paid (and so never invoiced) is not one.
      payment: {
        order: {
          OR: [
            { invoiceNumber: { not: null } },
            { paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] } },
          ],
        },
      },
    },
    orderBy: { refundedAt: 'asc' },
    select: {
      id: true,
      amount: true,
      creditNoteAmount: true,
      refundedAt: true,
      payment: {
        select: {
          order: {
            select: {
              id: true,
              orderNumber: true,
              invoiceNumber: true,
              pricing: true,
            },
          },
        },
      },
    },
  });
  return summariseCreditNotes(refunds);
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

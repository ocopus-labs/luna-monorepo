import { NotFoundException } from '@nestjs/common';
import type { BusinessId, PaymentId, RefundStatus } from '@ocopus/domain';
import { clampServicePage } from 'src/lib/common/utils/pagination.util';
import { SETTLED_PAYMENT_STATUSES } from 'src/lib/payments';
import type { PaymentRefundListResponseDto } from '../dto/payment-finance.dto';
import { toMinorUnits } from '../payment-summary';
import type { RefundDb } from './refund.types';

export interface RefundFigures {
  refundedAmount: number;
  pendingRefundAmount: number;
  refundableAmount: number;
}

export const NO_REFUNDS: RefundFigures = {
  refundedAmount: 0,
  pendingRefundAmount: 0,
  refundableAmount: 0,
};

/** A payment row the figures are read for. */
export interface FiguredPayment {
  id: string;
  amount: unknown;
  status: string;
}

/** Per payment, completed and pending refunds in minor units. */
type MinorRefunds = Map<string, { done: number; pending: number }>;

async function refundedMinor(
  prisma: RefundDb,
  businessId: BusinessId,
  ids: string[],
): Promise<MinorRefunds> {
  const grouped = ids.length
    ? await prisma.refund.groupBy({
        by: ['paymentId', 'status'],
        where: {
          businessId,
          paymentId: { in: ids },
          status: { in: ['completed', 'pending'] },
        },
        _sum: { amount: true },
      })
    : [];
  const minor: MinorRefunds = new Map();
  for (const g of grouped) {
    const cur = minor.get(g.paymentId) ?? { done: 0, pending: 0 };
    const m = toMinorUnits(g._sum.amount);
    if (g.status === 'pending') cur.pending += m;
    else cur.done += m;
    minor.set(g.paymentId, cur);
  }
  return minor;
}

function figuresOf(
  p: FiguredPayment,
  m: { done: number; pending: number },
): RefundFigures {
  const holds = (SETTLED_PAYMENT_STATUSES as readonly string[]).includes(
    p.status,
  );
  const refundable = holds
    ? Math.max(0, toMinorUnits(p.amount) - m.done - m.pending)
    : 0;
  return {
    refundedAmount: m.done / 100,
    pendingRefundAmount: m.pending / 100,
    // D4: a pending gateway refund blocks every other refund on it.
    refundableAmount: m.pending > 0 ? 0 : refundable / 100,
  };
}

/**
 * Refund figures per payment from the `Refund` rows (BE-FIN-25): completed,
 * pending (gateway outcome unknown), and what may still be refunded. One
 * grouped query for the whole page, tenant-scoped.
 */
export async function refundFigures(
  prisma: RefundDb,
  businessId: BusinessId,
  payments: ReadonlyArray<FiguredPayment>,
): Promise<Map<string, RefundFigures>> {
  const minor = await refundedMinor(
    prisma,
    businessId,
    payments.map((p) => p.id),
  );
  const out = new Map<string, RefundFigures>();
  for (const p of payments) {
    out.set(p.id, figuresOf(p, minor.get(p.id) ?? { done: 0, pending: 0 }));
  }
  return out;
}

/** A page of a payment's refunds. */
export interface RefundListQuery {
  businessId: BusinessId;
  paymentId: PaymentId;
  limit?: number;
  offset?: number;
}

/** The page of a refunds list (`GET …/payments/:id/refunds`). */
export type RefundListPage = Pick<RefundListQuery, 'limit' | 'offset'>;

/** Who refunded, by name (FIN-FR-13: "14:20 by Asha"). */
async function refunderNames(
  prisma: RefundDb,
  refundedBy: string[],
): Promise<Map<string, string | null>> {
  // The ids come from this business's own refund rows.
  const ids = [...new Set(refundedBy.filter(Boolean))];
  const users = ids.length
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      })
    : [];
  return new Map(users.map((u) => [u.id, u.name ?? null]));
}

/** `GET …/payments/:id/refunds`: the refunds of one payment, newest first. */
export async function getRefunds(
  prisma: RefundDb,
  query: RefundListQuery,
): Promise<PaymentRefundListResponseDto> {
  const { businessId, paymentId } = query;
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
    select: {
      id: true,
      currency: true,
      order: { select: { invoiceNumber: true } },
    },
  });
  if (!payment) {
    throw new NotFoundException('Payment not found');
  }

  // CH-FX3: `limit: 0` reads as 1 (the route's rule), not as 50.
  const page = clampServicePage(query.limit, query.offset);
  const [rows, total] = await Promise.all([
    prisma.refund.findMany({
      where: { paymentId, businessId },
      orderBy: { refundedAt: 'desc' },
      take: page.limit,
      skip: page.offset,
      select: {
        id: true,
        paymentId: true,
        amount: true,
        reason: true,
        method: true,
        status: true,
        gateway: true,
        failureReason: true,
        refundedBy: true,
        refundedAt: true,
        createdAt: true,
        creditNoteNumber: true,
      },
    }),
    prisma.refund.count({
      where: { paymentId, businessId },
    }),
  ]);
  const names = await refunderNames(
    prisma,
    rows.map((r) => r.refundedBy),
  );
  const invoiceNumber = payment.order?.invoiceNumber ?? null;

  return {
    refunds: rows.map((r) => ({
      ...r,
      status: r.status as RefundStatus,
      amount: toMinorUnits(r.amount) / 100,
      refundedByName: names.get(r.refundedBy) ?? null,
      creditNoteNumber: r.creditNoteNumber ?? null,
      invoiceNumber: r.creditNoteNumber ? invoiceNumber : null,
    })),
    total,
    currency: payment.currency,
  };
}

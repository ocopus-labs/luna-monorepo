import { BadRequestException } from '@nestjs/common';
import type {
  BusinessId,
  OrderId,
  PaymentRowStatus,
  UserId,
} from '@ocopus/domain';
import {
  businessFinanceContext,
  financeDayRange,
  parseOptionalFinanceRange,
} from 'src/lib/common';
import { clampServicePage } from 'src/lib/common/utils/pagination.util';
import { paymentTip } from 'src/lib/payments';
import type { PaymentListResponseDto } from '../dto/payment-finance.dto';
import { toMinorUnits } from '../payment-summary';
import { NO_REFUNDS, type RefundFigures } from '../refunds';
import {
  paymentFilterWhere,
  rangeWindow,
  withStatus,
  type PaymentFilterSpec,
} from './payment-filters';
import type {
  ListWindow,
  PaymentListQuery,
  PaymentQueryDeps,
} from './queries.types';

type PaymentListRow = PaymentListResponseDto['payments'][number];
type StatusCounts = PaymentListResponseDto['counts'];

/** The list's columns, as read from the payments table. */
interface ListedPayment {
  id: string;
  orderId: OrderId;
  orderNumber: string;
  paymentNumber: string;
  amount: unknown;
  currency: string;
  method: string;
  status: string;
  gateway: string | null;
  gatewayPaymentId: string | null;
  idempotencyKey: string | null;
  customerInfo: unknown;
  receipt: unknown;
  tipAmount: unknown;
  processedAt: Date | null;
  createdAt: Date;
  processor: { id: string; name: string | null } | null;
  verification?: string | null;
  order?: { dailyNumber: number | null; invoiceNumber: string | null } | null;
}

/** The filter spec and, for STAFF, the own-shift window it came from. */
interface ListScope {
  spec: PaymentFilterSpec;
  window?: ListWindow;
}

/** Initials only ("Rohit Kushwaha" → "R. K."), for the STAFF view. */
export function maskName(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) return null;
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .map((w) => `${Array.from(w)[0]?.toUpperCase() ?? ''}.`)
    .join(' ');
}

/**
 * The STAFF own-shift window (D12, PRD 03 POS-FR-74): from the caller's
 * open clock-in, else the business day.
 */
async function ownShiftWindow(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  userId: UserId,
  timeZone: string,
): Promise<ListWindow> {
  const shift = await deps.prisma.staffShift.findFirst({
    where: { businessId, userId, status: 'active' },
    orderBy: { clockInAt: 'desc' },
    select: { clockInAt: true },
  });
  if (shift) return { start: shift.clockInAt, end: null, source: 'shift' };
  const day = financeDayRange(timeZone);
  return { start: day.start, end: day.end, source: 'business_day' };
}

/**
 * `scope: 'own_shift'` forces the caller's own payments in their shift
 * window; otherwise the optional date range.
 */
async function listScope(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  options: PaymentListQuery,
  timeZone: string,
): Promise<ListScope> {
  if (options.scope !== 'own_shift') {
    const range = parseOptionalFinanceRange(options.from, options.to, timeZone);
    return {
      spec: {
        businessId,
        createdAt: rangeWindow(range),
        method: options.method,
      },
    };
  }
  if (!options.actorId) {
    throw new BadRequestException('own_shift needs a signed-in member');
  }
  const window = await ownShiftWindow(
    deps,
    businessId,
    options.actorId,
    timeZone,
  );
  const createdAt = {
    gte: window.start,
    ...(window.end && { lt: window.end }),
  };
  return {
    spec: {
      businessId,
      processedBy: options.actorId,
      createdAt,
      method: options.method,
    },
    window,
  };
}

/** Every status's count over the unfiltered base (the tabs' badges). */
function statusCounts(
  byStatus: ReadonlyArray<{ status: string; _count: { _all: number } }>,
): StatusCounts {
  const counts = {
    all: 0,
    pending: 0,
    completed: 0,
    failed: 0,
    refunded: 0,
    partially_refunded: 0,
    cancelled: 0,
  };
  for (const g of byStatus) {
    const n = g._count._all;
    counts.all += n;
    if (g.status in counts) counts[g.status as keyof typeof counts] += n;
  }
  return counts;
}

function customerNameOf(customerInfo: unknown): string | null {
  const info = (customerInfo ?? {}) as { name?: unknown };
  return typeof info.name === 'string' && info.name.trim()
    ? info.name.trim()
    : null;
}

/** The receipt's reference, hidden from the STAFF view. */
function transactionReferenceOf(
  receipt: unknown,
  masked: boolean,
): string | null {
  const r = (receipt ?? {}) as { transactionReference?: unknown };
  return !masked && typeof r.transactionReference === 'string'
    ? r.transactionReference
    : null;
}

function isSelfReport(idempotencyKey: string | null): boolean {
  return (
    typeof idempotencyKey === 'string' &&
    idempotencyKey.startsWith('self-report:')
  );
}

/** One list row; the STAFF view masks the customer and gateway ids. */
function toListRow(
  p: ListedPayment,
  masked: boolean,
  figures: RefundFigures | undefined,
): PaymentListRow {
  const name = customerNameOf(p.customerInfo);
  return {
    id: p.id,
    orderId: p.orderId,
    orderNumber: p.orderNumber,
    paymentNumber: p.paymentNumber,
    amount: toMinorUnits(p.amount) / 100,
    // QA P0-5: the tip on top, never in `amount`.
    tipAmount: paymentTip(p),
    currency: p.currency,
    method: p.method,
    status: p.status as PaymentRowStatus,
    selfReport: isSelfReport(p.idempotencyKey),
    gateway: p.gateway ?? null,
    gatewayPaymentId: masked ? null : (p.gatewayPaymentId ?? null),
    transactionReference: transactionReferenceOf(p.receipt, masked),
    customerName: masked ? maskName(name) : name,
    processedBy: p.processor
      ? { id: p.processor.id, name: p.processor.name ?? null }
      : null,
    processedAt: p.processedAt ?? null,
    createdAt: p.createdAt,
    // UI-4d: what staff call the order ("#23") and its tax invoice, and an
    // offline UPI's check state (`unverified` = still to verify).
    dailyNumber: p.order?.dailyNumber ?? null,
    invoiceNumber: p.order?.invoiceNumber ?? null,
    verification: p.verification ?? null,
    ...(figures ?? NO_REFUNDS),
  };
}

/**
 * Payment list for the finance page (BE-FIN-04, -05, -25). The range is two
 * inclusive business-timezone dates; `scope: 'own_shift'` forces the
 * caller's own payments in their shift window and masks customers.
 */
export async function getPayments(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  options: PaymentListQuery,
): Promise<PaymentListResponseDto> {
  const { timeZone, currency } = await businessFinanceContext(
    deps.prisma,
    businessId,
  );
  const { spec, window } = await listScope(deps, businessId, options, timeZone);
  const base = paymentFilterWhere(spec);
  const where = withStatus(base, options.status);
  // CH-FX3: `limit: 0` reads as 1 (the route's rule), not as 50.
  const page = clampServicePage(options.limit, options.offset);
  const [rows, total, byStatus] = await Promise.all([
    deps.prisma.payment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: page.limit,
      skip: page.offset,
      select: {
        id: true,
        orderId: true,
        orderNumber: true,
        paymentNumber: true,
        amount: true,
        currency: true,
        method: true,
        status: true,
        gateway: true,
        gatewayPaymentId: true,
        idempotencyKey: true,
        customerInfo: true,
        receipt: true,
        tipAmount: true,
        processedAt: true,
        createdAt: true,
        processor: { select: { id: true, name: true } },
        verification: true,
        order: { select: { dailyNumber: true, invoiceNumber: true } },
      },
    }),
    deps.prisma.payment.count({ where }),
    deps.prisma.payment.groupBy({
      by: ['status'],
      where: base,
      _count: { _all: true },
    }),
  ]);
  const figures = await deps.refundFigures(businessId, rows);
  const masked = options.scope === 'own_shift';
  return {
    payments: rows.map((p) => toListRow(p, masked, figures.get(p.id))),
    total,
    counts: statusCounts(byStatus),
    currency,
    ...(options.scope && { scope: options.scope }),
    ...(window && { window }),
  };
}

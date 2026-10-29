import type { Payment } from '@prisma/client';
import {
  clearGatewayAttempts,
  supersedePendingSelfReport,
} from 'src/lib/payments';
import type { PaymentTxDeps, Tx } from './payment-tx.types';
import type { SplitPaymentRequest } from './split-payment';
import {
  orderAuditTrail,
  settlementInvoiceNumber,
  writeOrderSettlement,
  type AuditTrailEntry,
  type OrderSettlement,
} from './order-settlement';

/** What a split leaves on its order once every leg is written. */
export interface SplitSettlement extends Omit<OrderSettlement, 'businessId'> {
  payments: Payment[];
  total: number;
}

/** The split's methods, in the order the legs were given. */
function splitMethods(req: SplitPaymentRequest): string[] {
  return req.dto.payments.map((p) => p.method);
}

/** The order's audit trail with the split's status change appended. */
function splitAuditTrail(
  req: SplitPaymentRequest,
  s: SplitSettlement,
  invoiceNumber: string | undefined,
): AuditTrailEntry[] {
  const trail = orderAuditTrail(s.order);
  trail.push({
    action: 'order.payment_received',
    performedBy: req.staffId,
    performedAt: new Date().toISOString(),
    details: {
      type: 'split',
      paymentCount: s.payments.length,
      totalAmount: s.total,
      methods: splitMethods(req),
      newPaymentStatus: s.newPaymentStatus,
      remainingBalance: s.newBalance,
      ...(invoiceNumber && { invoiceNumber }),
    },
  });
  return trail;
}

/**
 * A paid order can't also have an open "I paid" self-report or an unarmed
 * gateway attempt. QA P2-8: the settling split earns the loyalty points.
 */
async function closeSettledSplit(
  deps: PaymentTxDeps,
  tx: Tx,
  req: SplitPaymentRequest,
  s: SplitSettlement,
): Promise<void> {
  const { businessId, dto } = req;
  await supersedePendingSelfReport(tx, businessId, dto.orderId);
  await clearGatewayAttempts(tx, businessId, dto.orderId);
  await deps.earnOnSettlement(tx, businessId, s.order);
}

async function writeSplitAudit(
  tx: Tx,
  req: SplitPaymentRequest,
  s: SplitSettlement,
): Promise<void> {
  const { businessId, staffId, dto, context } = req;
  await tx.auditLog.create({
    data: {
      businessId,
      userId: staffId,
      action: 'payment.split',
      resource: 'payment',
      resourceId: dto.orderId,
      details: {
        orderNumber: s.order.orderNumber,
        paymentCount: s.payments.length,
        totalAmount: s.total,
        methods: splitMethods(req),
      },
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
    },
  });
}

/**
 * The split's epilogue, in its transaction: the invoice number when it
 * settles the bill, one order update and the rollup, the settled order's
 * close (self-report, gateway attempts, loyalty), then the audit row.
 */
export async function settleSplitOrder(
  deps: PaymentTxDeps,
  tx: Tx,
  req: SplitPaymentRequest,
  s: SplitSettlement,
): Promise<void> {
  const settlement: OrderSettlement = { ...s, businessId: req.businessId };
  const invoiceNumber = await settlementInvoiceNumber(deps, tx, settlement);
  const auditTrail = splitAuditTrail(req, s, invoiceNumber);
  await writeOrderSettlement(tx, settlement, auditTrail, invoiceNumber);
  if (s.newPaymentStatus === 'paid') {
    await closeSettledSplit(deps, tx, req, s);
  }
  await writeSplitAudit(tx, req, s);
}

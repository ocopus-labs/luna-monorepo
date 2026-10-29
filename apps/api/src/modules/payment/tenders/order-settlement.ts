import type { BusinessId } from '@ocopus/domain';
import type { Order } from '@prisma/client';
import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import { invoicedAtStamp, supplyTimeStamp } from 'src/lib/payments';
import type { PaymentTxDeps, Tx } from './payment-tx.types';

/** The order a split or a confirmed self-report leaves behind. */
export interface OrderSettlement {
  businessId: BusinessId;
  order: Order;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
}

/** An order audit-trail entry (the stored JSON array's element). */
export type AuditTrailEntry = Record<string, unknown>;

/** The order's stored audit trail, as the array it is appended to. */
export function orderAuditTrail(order: Order): AuditTrailEntry[] {
  return (order.auditTrail as unknown as AuditTrailEntry[]) || [];
}

/**
 * Invoice number for an order that this money settles (ORD-24), in the same
 * transaction; none while it stays part-paid.
 */
export async function settlementInvoiceNumber(
  deps: PaymentTxDeps,
  tx: Tx,
  s: OrderSettlement,
): Promise<string | undefined> {
  return s.newPaymentStatus === 'paid'
    ? await deps.assignInvoiceNumber(tx, s.businessId, s.order)
    : undefined;
}

/**
 * One order update (balance, status, audit trail, the invoice number and
 * its tax point), then the rollup. OFF-05a: an earlier offline payment
 * dates the supply. The rollup (BE-ANA-10): this bill may have been
 * invoiced now; same transaction, savepointed, so it never blocks the
 * payment.
 */
export async function writeOrderSettlement(
  tx: Tx,
  s: OrderSettlement,
  auditTrail: AuditTrailEntry[],
  invoiceNumber: string | undefined,
): Promise<void> {
  const { businessId, order } = s;
  const invoiced = invoicedAtStamp(s.newPaymentStatus, order);
  await tx.order.updateMany({
    where: { id: order.id, businessId },
    data: {
      balanceDue: s.newBalance,
      paymentStatus: s.newPaymentStatus,
      auditTrail: auditTrail as unknown as object[],
      ...(invoiceNumber && { invoiceNumber }),
      ...invoiced,
      ...(await supplyTimeStamp(tx, { id: order.id, businessId }, invoiced)),
    },
  });
  await markOrderSalesDays(tx, businessId, [order.id]);
}

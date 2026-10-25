import type { Prisma } from '@prisma/client';
import { formatAckDate } from './einvoice-print';

/**
 * RX-25: what a printed tax invoice (thermal receipt, PDF, the receipt API)
 * shows for its e-way bill. Shared by the order, receipt and tax modules,
 * so it lives here rather than in one of them.
 */
export interface EwayBillPrint {
  /** The portal's 12-digit number. */
  number: string;
  /** India time, `25-10-2026 15:18`. */
  date: string | null;
  /** India time; null while only Part-A exists. */
  validUntil: string | null;
}

/**
 * What an invoice prints for its e-way bill: the number, date and validity
 * while the bill stands (`generated`, or a cancellation not yet confirmed).
 * A cancelled bill prints nothing; an old simulated number never prints; a
 * 12-digit number on the order with no row prints alone. Tenant-scoped by
 * `businessId`.
 */
export async function ewayBillPrintFor(
  prisma: Pick<Prisma.TransactionClient, 'ewayBillDocument'>,
  businessId: string,
  order: { id: string; ewayBillNumber: string | null },
): Promise<EwayBillPrint | null> {
  const onOrder =
    order.ewayBillNumber && /^\d{12}$/.test(order.ewayBillNumber)
      ? order.ewayBillNumber
      : null;
  if (!onOrder) return null;
  const doc = await prisma.ewayBillDocument.findFirst({
    where: { businessId, sourceKind: 'order', sourceId: order.id },
    select: { status: true, ewbNo: true, ewbDate: true, validUntil: true },
  });
  if (doc && doc.status !== 'generated' && doc.status !== 'cancel_requested')
    return null;
  if (doc && doc.ewbNo !== onOrder) return null;
  return {
    number: onOrder,
    date: formatAckDate(doc?.ewbDate ?? null),
    validUntil: formatAckDate(doc?.validUntil ?? null),
  };
}

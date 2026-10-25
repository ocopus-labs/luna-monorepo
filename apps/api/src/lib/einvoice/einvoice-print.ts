import type { Prisma } from '@prisma/client';
import { openText } from 'src/lib/crypto/contact-seal';

/**
 * RX-24: what a printed tax invoice (thermal receipt, PDF, the receipt API)
 * shows for its IRP e-invoice. Shared by the order, receipt and tax modules,
 * so it lives here rather than in one of them.
 */

/** What a printed invoice shows for its e-invoice. */
export interface EinvoicePrint {
  irn: string;
  ackNo: string | null;
  /** India time, `25-10-2026 15:18`. */
  ackDate: string | null;
  /** The IRP's signed QR (a JWT), printed as a QR code. Null = IRN only. */
  signedQrCode: string | null;
}

/** `25-10-2026 15:18` in India time. */
export function formatAckDate(at: Date | null): string | null {
  if (!at) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('day')}-${get('month')}-${get('year')} ${get('hour')}:${get('minute')}`;
}

/**
 * What an invoice prints for its e-invoice: the IRN, acknowledgement and the
 * signed QR (decrypted) while the IRN stands (`generated`, or a cancellation
 * not yet confirmed). A cancelled IRN prints nothing; an IRN recorded before
 * RX-24 (no row) prints the IRN alone. Tenant-scoped by `businessId`.
 */
export async function einvoicePrintFor(
  prisma: Pick<Prisma.TransactionClient, 'einvoiceDocument'>,
  businessId: string,
  order: { id: string; irn: string | null; einvoiceStatus: string | null },
): Promise<EinvoicePrint | null> {
  if (!order.irn || order.einvoiceStatus === 'cancelled') return null;
  const doc = await prisma.einvoiceDocument.findFirst({
    where: { businessId, sourceKind: 'order', sourceId: order.id },
    select: {
      status: true,
      irn: true,
      ackNo: true,
      ackDate: true,
      signedQrCode: true,
    },
  });
  if (doc && doc.status !== 'generated' && doc.status !== 'cancel_requested')
    return null;
  if (doc && doc.irn && doc.irn !== order.irn) return null;
  return {
    irn: order.irn,
    ackNo: doc?.ackNo ?? null,
    ackDate: formatAckDate(doc?.ackDate ?? null),
    signedQrCode: doc?.signedQrCode ? openText(doc.signedQrCode) : null,
  };
}

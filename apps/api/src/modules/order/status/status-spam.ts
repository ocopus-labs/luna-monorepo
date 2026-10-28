// CH-5b: BE-OO-29, reject as spam blocks the device and phone (hashed) and
// may pause QR ordering on the table, in the status change's transaction.
import { openContact } from 'src/lib/crypto';
import { recordQrSpamReject } from 'src/lib/qr-abuse';
import type {
  Tx,
  WrittenStatusStep,
} from '../interfaces/order-status.interface';

const spamFromQr = (step: WrittenStatusStep) =>
  step.req.spamReject && step.existing.orderSource === 'customer_qr';

/** Sealed at rest (compliance PR-2): the spam block hashes it. */
function guestPhone(customerInfo: unknown): string | null {
  const info = openContact(customerInfo) as { phone?: unknown };
  return typeof info.phone === 'string' ? info.phone : null;
}

/** Records a QR spam reject; true when it paused the table's QR ordering. */
export async function recordSpamReject(
  tx: Tx,
  step: WrittenStatusStep,
): Promise<boolean> {
  if (!spamFromQr(step)) return false;
  const { req, existing } = step;
  const { paused } = await recordQrSpamReject(tx, {
    businessId: req.businessId,
    orderId: req.orderId,
    tableId: existing.tableId,
    deviceHash: existing.qrDeviceHash ?? null,
    phone: guestPhone(existing.customerInfo),
    staffId: req.auditUserId,
  });
  // CH-FX1: only a table's QR ordering pauses, so the `table.qr_paused` row
  // always names one; with no table there is nothing paused to record.
  if (!paused || !existing.tableId) return false;
  await tx.auditLog.create({
    data: {
      businessId: req.businessId,
      userId: req.auditUserId,
      action: 'table.qr_paused',
      resource: 'table',
      resourceId: existing.tableId,
      details: {
        reason: 'spam_rejects',
        orderNumber: existing.orderNumber,
      } as object,
    },
  });
  return true;
}

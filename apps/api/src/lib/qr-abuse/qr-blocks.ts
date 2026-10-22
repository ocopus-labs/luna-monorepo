import type { Prisma } from '@prisma/client';
import { normalizePhone } from 'src/lib/common/utils/phone.util';
import {
  QR_BLOCK_DAYS,
  QR_SPAM_PAUSE_COUNT,
  QR_SPAM_PAUSE_WINDOW_MS,
  qrAbuseHash,
} from './qr-abuse';

type BlockDb = Pick<Prisma.TransactionClient, 'qrBlock'>;

/** The hash a phone is blocked under: canonical form, then `qrAbuseHash`. */
export function qrPhoneHash(phone: string): string {
  return qrAbuseHash('phone', normalizePhone(phone) ?? phone);
}

/**
 * Whether this device or phone is blocked from QR ordering at this business
 * (BE-OO-29): a live (unexpired) spam block on either hash.
 */
export async function isQrBlocked(
  db: BlockDb,
  restaurantId: string,
  hashes: { deviceHash?: string | null; phoneHash?: string | null },
  now = new Date(),
): Promise<boolean> {
  const or: Prisma.QrBlockWhereInput[] = [];
  if (hashes.deviceHash)
    or.push({ kind: 'device', valueHash: hashes.deviceHash });
  if (hashes.phoneHash) or.push({ kind: 'phone', valueHash: hashes.phoneHash });
  if (or.length === 0) return false;
  const hit = await db.qrBlock.findFirst({
    where: { restaurantId, expiresAt: { gt: now }, OR: or },
    select: { id: true },
  });
  return hit !== null;
}

/**
 * CX11: a staff "reject as spam" of an online booking request, inside the
 * reject's transaction: blocks the request's device hash and phone (hashed)
 * at this business for 30 days, the same list QR ordering and online
 * bookings read (an existing block is renewed). No table pause: a booking
 * has no table to pause.
 */
export async function recordBookingSpamBlock(
  tx: BlockDb,
  p: {
    restaurantId: string;
    deviceHash: string | null;
    phone: string | null;
    staffId: string | null;
    now?: Date;
  },
): Promise<number> {
  const now = p.now ?? new Date();
  const expiresAt = new Date(now.getTime() + QR_BLOCK_DAYS * 86_400_000);
  const blocks: Array<{ kind: 'device' | 'phone'; valueHash: string }> = [];
  if (p.deviceHash) blocks.push({ kind: 'device', valueHash: p.deviceHash });
  if (p.phone) blocks.push({ kind: 'phone', valueHash: qrPhoneHash(p.phone) });
  for (const b of blocks) {
    await tx.qrBlock.upsert({
      where: {
        restaurantId_kind_valueHash: {
          restaurantId: p.restaurantId,
          kind: b.kind,
          valueHash: b.valueHash,
        },
      },
      create: {
        restaurantId: p.restaurantId,
        kind: b.kind,
        valueHash: b.valueHash,
        orderId: null,
        createdBy: p.staffId,
        expiresAt,
      },
      update: { createdBy: p.staffId, expiresAt },
    });
  }
  return blocks.length;
}

type SpamTx = Pick<Prisma.TransactionClient, 'qrBlock' | 'order' | 'table'>;

/**
 * A staff "reject as spam" (BE-OO-29), inside the reject's transaction:
 *  - blocks the order's device hash and its phone (hashed) at this business
 *    for 30 days (an existing block is renewed);
 *  - the third spam reject on one table within an hour pauses QR ordering on
 *    that table (`qrPausedAt`) until staff resume it.
 * The order being rejected must already carry `timestamps.rejectedAsSpam`.
 * Returns whether this reject paused the table.
 */
export async function recordQrSpamReject(
  tx: SpamTx,
  p: {
    restaurantId: string;
    orderId: string;
    tableId: string | null;
    deviceHash: string | null;
    phone: string | null;
    staffId: string | null;
    now?: Date;
  },
): Promise<{ paused: boolean }> {
  const now = p.now ?? new Date();
  const expiresAt = new Date(now.getTime() + QR_BLOCK_DAYS * 86_400_000);
  const blocks: Array<{ kind: 'device' | 'phone'; valueHash: string }> = [];
  if (p.deviceHash) blocks.push({ kind: 'device', valueHash: p.deviceHash });
  if (p.phone) blocks.push({ kind: 'phone', valueHash: qrPhoneHash(p.phone) });
  for (const b of blocks) {
    await tx.qrBlock.upsert({
      where: {
        restaurantId_kind_valueHash: {
          restaurantId: p.restaurantId,
          kind: b.kind,
          valueHash: b.valueHash,
        },
      },
      create: {
        restaurantId: p.restaurantId,
        kind: b.kind,
        valueHash: b.valueHash,
        orderId: p.orderId,
        createdBy: p.staffId,
        expiresAt,
      },
      update: { orderId: p.orderId, createdBy: p.staffId, expiresAt },
    });
  }

  if (!p.tableId) return { paused: false };
  const since = new Date(now.getTime() - QR_SPAM_PAUSE_WINDOW_MS);
  const recent = await tx.order.findMany({
    where: {
      restaurantId: p.restaurantId,
      tableId: p.tableId,
      orderSource: 'customer_qr',
      status: 'cancelled',
      updatedAt: { gte: since },
    },
    select: { id: true, timestamps: true },
    take: 50,
  });
  const spam = recent.filter((o) => {
    const ts = (o.timestamps ?? {}) as {
      rejectedAsSpam?: unknown;
      rejectedAt?: unknown;
    };
    return (
      ts.rejectedAsSpam === true &&
      typeof ts.rejectedAt === 'string' &&
      new Date(ts.rejectedAt).getTime() >= since.getTime()
    );
  });
  // The order being rejected is in the same transaction, so it counts.
  const count = spam.some((o) => o.id === p.orderId)
    ? spam.length
    : spam.length + 1;
  if (count < QR_SPAM_PAUSE_COUNT) return { paused: false };
  const paused = await tx.table.updateMany({
    where: { id: p.tableId, restaurantId: p.restaurantId, qrPausedAt: null },
    data: { qrPausedAt: now },
  });
  return { paused: paused.count === 1 };
}

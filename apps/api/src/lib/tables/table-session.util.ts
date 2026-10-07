import { timingSafeEqual } from 'crypto';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TABLE_STATUSES, type TableStatus } from '@ocopus/domain';
import { generateTablePin } from 'src/lib/qr-abuse/qr-abuse';

/** Where a session came from; stored on `currentSession.source`. */
export type TableSessionSource =
  'manual' | 'order' | 'reservation' | 'waitlist';

export interface TableSessionSeed {
  source: TableSessionSource;
  staffId: string | null;
  staffName: string | null;
  /** Absent for a party seated before ordering (waitlist, reservation; BE-TBL-06). */
  orderId?: string | null;
  orderNumber?: string | null;
  customerCount?: number | null;
  /** The booking this session seated (BE-TBL-01). */
  reservationId?: string | null;
  /** The waitlist entry this session seated (BE-TBL-06). */
  waitlistEntryId?: string | null;
}

type TableTx = Pick<Prisma.TransactionClient, 'table'>;

const REFUSAL: Record<string, string> = {
  [TABLE_STATUSES.OCCUPIED]: 'Table is already occupied',
  [TABLE_STATUSES.RESERVED]: 'Table is reserved for a booking',
  [TABLE_STATUSES.MAINTENANCE]: 'Table is under maintenance',
  [TABLE_STATUSES.OUT_OF_SERVICE]: 'Table is out of service',
  [TABLE_STATUSES.AVAILABLE]: 'Table is available',
};

/** 409 `TABLE_NOT_AVAILABLE` with the table's current status. */
export function tableNotAvailable(status: string): ConflictException {
  return new ConflictException({
    code: 'TABLE_NOT_AVAILABLE',
    message: REFUSAL[status] ?? `Table is ${status}`,
    details: { status },
  });
}

/** The JSON written to `tables.current_session` (only defined keys). */
export function buildTableSession(
  seed: TableSessionSeed,
  startedAt = new Date().toISOString(),
): Record<string, unknown> {
  const session: Record<string, unknown> = {
    startedAt,
    source: seed.source,
    staffId: seed.staffId,
    staffName: seed.staffName,
    // BE-OO-26: every session gets its QR PIN (used only when the business
    // turns `ordering.qrTablePin` on; staff reads only).
    qrPin: generateTablePin(),
  };
  if (seed.orderId) session.orderId = seed.orderId;
  if (seed.orderNumber) session.orderNumber = seed.orderNumber;
  if (seed.customerCount != null) session.customerCount = seed.customerCount;
  if (seed.reservationId) session.reservationId = seed.reservationId;
  if (seed.waitlistEntryId) session.waitlistEntryId = seed.waitlistEntryId;
  return session;
}

/**
 * Seat a party: the table becomes `occupied` with a fresh session.
 *
 * The write is conditional on the status just read, so two hosts seating the
 * same table can't both win: the loser gets 409 `TABLE_NOT_AVAILABLE` and,
 * when called inside a transaction, its other writes roll back with it.
 * Tenant-scoped on every query.
 */
export async function startTableSession(
  tx: TableTx,
  p: {
    restaurantId: string;
    tableId: string;
    /** Statuses the table may be seated from. */
    allowed: readonly TableStatus[];
    seed: TableSessionSeed;
  },
): Promise<{ previousStatus: TableStatus; session: Record<string, unknown> }> {
  const table = await tx.table.findFirst({
    where: { id: p.tableId, restaurantId: p.restaurantId },
    select: { id: true, status: true },
  });
  if (!table) throw new NotFoundException('Table not found');

  const previousStatus = table.status as TableStatus;
  if (!p.allowed.includes(previousStatus)) {
    throw tableNotAvailable(previousStatus);
  }

  const session = buildTableSession(p.seed);
  const seated = await tx.table.updateMany({
    where: {
      id: p.tableId,
      restaurantId: p.restaurantId,
      status: previousStatus,
    },
    data: {
      status: TABLE_STATUSES.OCCUPIED,
      currentSession: session as Prisma.InputJsonValue,
    },
  });
  if (seated.count !== 1) {
    // Someone else moved it between the read and the write.
    const now = await tx.table.findFirst({
      where: { id: p.tableId, restaurantId: p.restaurantId },
      select: { status: true },
    });
    throw tableNotAvailable(now?.status ?? TABLE_STATUSES.OCCUPIED);
  }

  return { previousStatus, session };
}

/**
 * A QR order must carry the table's current QR token once the table has one
 * (BE-TBL-05): after a rotate, the old printed code gets 403
 * `TABLE_QR_INVALID`. Tables whose code predates tokens (null) accept any.
 */
export function assertTableQrToken(
  expected: string | null | undefined,
  provided: string | null | undefined,
): void {
  if (!expected) return;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided ?? '');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new ForbiddenException({
      code: 'TABLE_QR_INVALID',
      message:
        'This table QR code is no longer valid. Scan the code on the table again.',
    });
  }
}

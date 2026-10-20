import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Prisma, Table } from '@prisma/client';
import { ACCEPTED_OPEN_ORDER_STATUSES, TABLE_STATUSES } from '@ocopus/domain';
import {
  QR_HOUR_MS,
  QR_PENDING_PER_TABLE,
  QR_PIN_MAX_ATTEMPTS,
  QR_PIN_MAX_TABLE_ATTEMPTS,
  QR_PIN_TABLE_WINDOW_MS,
  QR_PIN_WINDOW_MS,
  tableSessionKey,
  QR_FAR_FROM_STORE_KM,
  QR_REJECTED_LOOKBACK_MS,
  businessCoordinates,
  distanceKm,
  isQrBlocked,
  qrHourlyCaps,
  type LatLng,
  type QrCounterStore,
  type QrRiskFlag,
} from 'src/lib/qr-abuse';
import { ensureTableQrPin } from 'src/lib/tables/table-qr-pin';
import { currentSessionScope } from 'src/lib/tables/table-release.util';

/**
 * QR anti-abuse checks for `placeCustomerOrder` (BE-OO-25..30). A table QR
 * is not a secret, so a valid QR proves nothing about who is at the table:
 * the order is gated on the table being seated, optionally on the session
 * PIN, capped per table / device / phone, and carries hints for staff.
 * Location is only ever a hint.
 */

type GuardDb = Pick<Prisma.TransactionClient, 'order' | 'table' | 'qrBlock'>;

/** Orders that end a table's use: anything else is still open on it. */
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

/** Never says which: a blocked device and a blocked phone look the same. */
export function qrOrderingBlocked(): ForbiddenException {
  return new ForbiddenException({
    code: 'QR_ORDERING_BLOCKED',
    message: 'Ordering is unavailable, please ask staff.',
  });
}

export function tableQrPaused(): ConflictException {
  return new ConflictException({
    code: 'TABLE_QR_PAUSED',
    message: 'Ordering is unavailable, please ask staff.',
  });
}

export function tableNotSeated(): ConflictException {
  return new ConflictException({
    code: 'TABLE_NOT_SEATED',
    message: 'Ask a staff member to seat you, then order from this table.',
  });
}

function tooMany(body: { code: string; message: string }): HttpException {
  return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
}

const pinLocked = () =>
  tooMany({
    code: 'TABLE_PIN_LOCKED',
    message:
      'Too many wrong PINs. Ask a staff member for help, or try again in a few minutes.',
  });

/**
 * Whether the table is seated (BE-OO-25): `occupied` through the tables
 * flow (a session, or set by hand), or an order open on it that staff have
 * taken (a QR order still waiting for approval doesn't seat a table).
 */
export async function isTableSeated(
  db: GuardDb,
  restaurantId: string,
  table: Pick<Table, 'id' | 'status'>,
): Promise<boolean> {
  if (table.status === TABLE_STATUSES.OCCUPIED) return true;
  const open = await db.order.findFirst({
    where: {
      restaurantId,
      tableId: table.id,
      deletedAt: null,
      status: { notIn: [...CLOSED_ORDER_STATUSES, 'pending_approval'] },
    },
    select: { id: true },
  });
  return open !== null;
}

/** Device hashes that already entered this session's PIN. */
export function pinVerifiedDevices(session: unknown): string[] {
  const list = (session as { qrPinDevices?: unknown } | null)?.qrPinDevices;
  return Array.isArray(list)
    ? list.filter((x): x is string => typeof x === 'string')
    : [];
}

const MAX_REMEMBERED_DEVICES = 50;

/**
 * BE-OO-26: the table PIN, once per device per session. Returns without
 * effect when the table has no session (no session, no PIN). A device that
 * got it right is remembered on the session (`qrPinDevices`, hashes only),
 * which ends with the session. The PIN is never logged or returned.
 */
export async function assertTablePin(
  db: GuardDb,
  store: QrCounterStore,
  p: {
    restaurantId: string;
    tableId: string;
    deviceHash: string;
    tablePin?: string;
  },
): Promise<void> {
  const pin = await ensureTableQrPin(db, p.restaurantId, p.tableId);
  if (!pin) return;
  const table = await db.table.findFirst({
    where: { id: p.tableId, restaurantId: p.restaurantId },
    select: { currentSession: true, updatedAt: true },
  });
  if (pinVerifiedDevices(table?.currentSession).includes(p.deviceHash)) return;

  const attemptsKey = `pin:${p.restaurantId}:${p.tableId}:${p.deviceHash}`;
  // Every device at this table, this session: survives a rotated device id.
  const tableKey = `pin-table:${p.restaurantId}:${p.tableId}:${tableSessionKey(
    table?.currentSession,
  )}`;
  const used = await store.get(attemptsKey);
  const usedAtTable = await store.get(tableKey);
  if (
    (used !== null && used >= QR_PIN_MAX_ATTEMPTS) ||
    (usedAtTable !== null && usedAtTable >= QR_PIN_MAX_TABLE_ATTEMPTS)
  ) {
    throw pinLocked();
  }
  if (!p.tablePin) {
    throw new BadRequestException({
      code: 'TABLE_PIN_REQUIRED',
      message: 'Enter the table PIN. Ask a staff member for it.',
    });
  }
  if (p.tablePin !== pin) {
    // Five wrong tries are answered; the next request is locked out.
    const n = await store.incr(attemptsKey, QR_PIN_WINDOW_MS);
    await store.incr(tableKey, QR_PIN_TABLE_WINDOW_MS);
    throw new BadRequestException({
      code: 'TABLE_PIN_INVALID',
      message: 'That PIN is not right. Check it with a staff member.',
      details: {
        attemptsLeft: n === null ? null : Math.max(0, QR_PIN_MAX_ATTEMPTS - n),
      },
    });
  }

  // Remember this device for the session. Conditional on the row not having
  // changed since the read; losing that race only means asking again.
  const session = (table?.currentSession ?? {}) as Record<string, unknown>;
  const devices = [...pinVerifiedDevices(session), p.deviceHash].slice(
    -MAX_REMEMBERED_DEVICES,
  );
  if (table) {
    await db.table.updateMany({
      where: {
        id: p.tableId,
        restaurantId: p.restaurantId,
        status: TABLE_STATUSES.OCCUPIED,
        updatedAt: table.updatedAt,
      },
      data: {
        currentSession: {
          ...session,
          qrPinDevices: devices,
        },
      },
    });
  }
}

/** Whether this device still has to enter the PIN (for the info route). */
export async function pinStillRequired(
  db: GuardDb,
  restaurantId: string,
  tableId: string,
  deviceHash: string,
): Promise<boolean> {
  const pin = await ensureTableQrPin(db, restaurantId, tableId);
  if (!pin) return false;
  const table = await db.table.findFirst({
    where: { id: tableId, restaurantId },
    select: { currentSession: true },
  });
  return !pinVerifiedDevices(table?.currentSession).includes(deviceHash);
}

/**
 * QA P2-10: staff already accepted this table's party: a table-QR order of
 * the party seated now is open (accepted, not closed). Scoped to the
 * current table session (`currentSessionScope`), so a bill left open from
 * an earlier party doesn't wave a new party's first order through. A table
 * with no session start never counts (its orders all wait for staff).
 */
export async function tableHasAcceptedParty(
  db: GuardDb,
  restaurantId: string,
  table: Pick<Table, 'id' | 'currentSession'>,
): Promise<boolean> {
  const scope = currentSessionScope(table.currentSession);
  // No session start: we can't tell this party from an earlier one, so
  // every order waits for staff.
  if (!scope) return false;
  const accepted = await db.order.findFirst({
    where: {
      restaurantId,
      tableId: table.id,
      orderSource: 'customer_qr',
      status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
      deletedAt: null,
      ...scope,
    },
    select: { id: true },
  });
  return accepted !== null;
}

const deviceKey = (restaurantId: string, hash: string) =>
  `dev:${restaurantId}:${hash}`;
const phoneKey = (restaurantId: string, hash: string) =>
  `ph:${restaurantId}:${hash}`;

/**
 * BE-OO-27: at most 2 QR orders waiting for approval per table, and the
 * hourly caps per device and per phone (Redis; a missing Redis allows).
 */
export async function assertQrLimits(
  db: GuardDb,
  store: QrCounterStore,
  p: {
    restaurantId: string;
    tableId: string;
    deviceHash: string;
    phoneHash: string;
  },
): Promise<void> {
  const pending = await db.order.count({
    where: {
      restaurantId: p.restaurantId,
      tableId: p.tableId,
      orderSource: 'customer_qr',
      status: 'pending_approval',
      deletedAt: null,
    },
  });
  if (pending >= QR_PENDING_PER_TABLE) {
    throw new ConflictException({
      code: 'TABLE_PENDING_LIMIT',
      message:
        'This table already has orders waiting for the restaurant. Wait for staff to accept one, then order again.',
      details: { pending, limit: QR_PENDING_PER_TABLE },
    });
  }
  const caps = qrHourlyCaps();
  const byDevice = await store.get(deviceKey(p.restaurantId, p.deviceHash));
  if (byDevice !== null && byDevice >= caps.device) {
    throw tooMany({
      code: 'QR_DEVICE_LIMIT',
      message: 'Too many orders from this device. Please ask a staff member.',
    });
  }
  const byPhone = await store.get(phoneKey(p.restaurantId, p.phoneHash));
  if (byPhone !== null && byPhone >= caps.phone) {
    throw tooMany({
      code: 'QR_PHONE_LIMIT',
      message:
        'Too many orders from this phone number. Please ask a staff member.',
    });
  }
}

/** Count a placed QR order against its device and phone caps. */
export async function countQrOrder(
  store: QrCounterStore,
  p: { restaurantId: string; deviceHash: string; phoneHash: string },
): Promise<void> {
  await store.incr(deviceKey(p.restaurantId, p.deviceHash), QR_HOUR_MS);
  await store.incr(phoneKey(p.restaurantId, p.phoneHash), QR_HOUR_MS);
}

/** BE-OO-29 gates, before anything else about the order is looked at. */
export async function assertNotBlockedOrPaused(
  db: GuardDb,
  p: {
    restaurantId: string;
    table: Pick<Table, 'qrPausedAt'>;
    deviceHash: string;
    phoneHash: string;
  },
): Promise<void> {
  if (
    await isQrBlocked(db, p.restaurantId, {
      deviceHash: p.deviceHash,
      phoneHash: p.phoneHash,
    })
  ) {
    throw qrOrderingBlocked();
  }
  if (p.table.qrPausedAt) throw tableQrPaused();
}

/**
 * BE-OO-28: hints for staff on the approval card. They never block.
 *  - firstOrderOnTable: no other order on this table in its current session
 *    (or, with no session, no open order on it).
 *  - newDevice: no earlier QR order at this business from this device (or
 *    the device id was minted on this request).
 *  - farFromStore: the diner volunteered a location and it is over 1 km from
 *    the business's pin.
 *  - repeatRejectedDevice: staff rejected an order from this device here in
 *    the last 7 days.
 *  - tableNotSeated: nobody had seated the table when the order came in
 *    (only possible with `qrRequireSeated` off, BE-OO-25). Accepting it
 *    seats the table.
 */
export async function computeQrRiskFlags(
  db: GuardDb,
  p: {
    restaurantId: string;
    table: Pick<Table, 'id' | 'currentSession'>;
    deviceHash: string;
    deviceMinted: boolean;
    location?: LatLng;
    businessAddress: unknown;
    /** `isTableSeated` at place; omitted = seated (no flag). */
    seated?: boolean;
    now?: Date;
  },
): Promise<QrRiskFlag[]> {
  const now = p.now ?? new Date();
  const flags: QrRiskFlag[] = [];

  const startedAt = (p.table.currentSession as { startedAt?: unknown } | null)
    ?.startedAt;
  const since =
    typeof startedAt === 'string' && !Number.isNaN(Date.parse(startedAt))
      ? new Date(startedAt)
      : null;
  const others = await db.order.count({
    where: {
      restaurantId: p.restaurantId,
      tableId: p.table.id,
      deletedAt: null,
      ...(since
        ? { createdAt: { gte: since } }
        : { status: { notIn: CLOSED_ORDER_STATUSES } }),
    },
  });
  if (others === 0) flags.push('firstOrderOnTable');

  const seenBefore = p.deviceMinted
    ? null
    : await db.order.findFirst({
        where: { restaurantId: p.restaurantId, qrDeviceHash: p.deviceHash },
        select: { id: true },
      });
  if (!seenBefore) flags.push('newDevice');

  const store = businessCoordinates(p.businessAddress);
  if (
    p.location &&
    store &&
    distanceKm(p.location, store) > QR_FAR_FROM_STORE_KM
  ) {
    flags.push('farFromStore');
  }

  if (!p.deviceMinted) {
    const rejected = await db.order.findMany({
      where: {
        restaurantId: p.restaurantId,
        qrDeviceHash: p.deviceHash,
        status: 'cancelled',
        updatedAt: { gte: new Date(now.getTime() - QR_REJECTED_LOOKBACK_MS) },
      },
      select: { timestamps: true },
      take: 20,
    });
    if (
      rejected.some(
        (o) => !!(o.timestamps as { rejectedAt?: unknown } | null)?.rejectedAt,
      )
    ) {
      flags.push('repeatRejectedDevice');
    }
  }

  if (p.seated === false) flags.push('tableNotSeated');
  return flags;
}

/**
 * BE-QR-03: a table-QR order is paid at the end, so no payment starts on it
 * before staff accept it (nothing to refund if they reject it). The tracker
 * hides the pay buttons until then; this is the server-side rule for every
 * public route that starts a payment (UPI QR, Dodo, Razorpay, Stripe).
 */
export function assertQrOrderPayable(order: {
  orderSource?: string | null;
  status: string;
}): void {
  if (
    order.orderSource === 'customer_qr' &&
    order.status === 'pending_approval'
  ) {
    throw new ConflictException({
      code: 'QR_ORDER_NOT_ACCEPTED',
      message:
        'The restaurant hasn’t accepted this order yet. You can pay once it’s accepted, or at the end.',
    });
  }
}

import type { BusinessId, OrderId } from '@ocopus/domain';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import { roundMoney } from 'src/lib/payments';
import { foldUpiAgeing, upiAgeingSql, type UpiAgeingRow } from './upi-ageing';
import type {
  UpiVerificationFilter,
  UpiVerificationListResponseDto,
} from '../dto';
import type { VerificationDeps } from './verification.types';

/** The payment fields a to-verify row is built from. */
interface UpiToVerifyRow {
  id: string;
  orderId: OrderId;
  orderNumber: string;
  amount: unknown;
  currency: string;
  clientCapturedAt: Date | null;
  createdAt: Date;
  receipt: unknown;
  verification: string | null;
  order: { offlineRef: string | null; offlineDeviceId: string | null } | null;
}

type UpiToVerifyItem = UpiVerificationListResponseDto['items'][number];

/** An offline UPI payment still to check (the open count's filter). */
export const UNVERIFIED_UPI = {
  deletedAt: null,
  method: 'upi',
  verification: 'unverified',
} as const;

/** The offline UPI payments in one verification state, and the open count. */
function readUpiRows(
  deps: VerificationDeps,
  businessId: BusinessId,
  status: UpiVerificationFilter,
): Promise<[UpiToVerifyRow[], number]> {
  return Promise.all([
    deps.prisma.payment.findMany({
      where: {
        businessId,
        deletedAt: null,
        method: 'upi',
        verification: status,
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        orderId: true,
        orderNumber: true,
        amount: true,
        currency: true,
        clientCapturedAt: true,
        createdAt: true,
        receipt: true,
        verification: true,
        order: {
          select: { offlineRef: true, offlineDeviceId: true },
        },
      },
    }),
    deps.prisma.payment.count({
      where: { businessId, ...UNVERIFIED_UPI },
    }),
  ]);
}

/** The names of the devices that captured these rows (this business only). */
async function deviceNames(
  deps: VerificationDeps,
  businessId: BusinessId,
  rows: UpiToVerifyRow[],
): Promise<Map<string, string>> {
  const deviceIds = [
    ...new Set(
      rows.map((r) => r.order?.offlineDeviceId).filter((v): v is string => !!v),
    ),
  ];
  const devices = deviceIds.length
    ? await deps.prisma.device.findMany({
        where: { id: { in: deviceIds }, businessId },
        select: { id: true, name: true },
      })
    : [];
  return new Map(devices.map((d) => [d.id, d.name]));
}

function upiReferenceOf(receipt: unknown): string | null {
  const r = (receipt ?? {}) as { upiReference?: unknown };
  return typeof r.upiReference === 'string' ? r.upiReference : null;
}

function deviceNameOf(
  r: UpiToVerifyRow,
  names: Map<string, string>,
): string | null {
  return r.order?.offlineDeviceId
    ? (names.get(r.order.offlineDeviceId) ?? null)
    : null;
}

function toUpiItem(
  r: UpiToVerifyRow,
  names: Map<string, string>,
): UpiToVerifyItem {
  return {
    paymentId: r.id,
    orderId: r.orderId,
    orderNumber: r.orderNumber,
    offlineRef: r.order?.offlineRef ?? null,
    amount: roundMoney(Number(r.amount) || 0),
    currency: r.currency,
    capturedAt: r.clientCapturedAt?.toISOString() ?? null,
    recordedAt: r.createdAt.toISOString(),
    upiReference: upiReferenceOf(r.receipt),
    verification: r.verification as UpiVerificationFilter,
    deviceName: deviceNameOf(r, names),
  };
}

/** UI-4d: every unverified offline UPI by days waiting, per currency. */
async function upiAgeing(deps: VerificationDeps, businessId: BusinessId) {
  const { timeZone } = await businessFinanceContext(deps.prisma, businessId);
  const rows = await deps.prisma.$queryRaw<UpiAgeingRow[]>(
    upiAgeingSql(businessId, timeZone),
  );
  return foldUpiAgeing(rows);
}

/**
 * UPI payments a till recorded offline, newest first (200): by default
 * the unverified ones a manager still has to check against the bank or
 * the soundbox. MANAGER+ (the rows carry amounts).
 */
export async function listUpiToVerify(
  deps: VerificationDeps,
  businessId: BusinessId,
  status: UpiVerificationFilter,
): Promise<UpiVerificationListResponseDto> {
  const [[rows, openCount], ageing] = await Promise.all([
    readUpiRows(deps, businessId, status),
    upiAgeing(deps, businessId),
  ]);
  const names = await deviceNames(deps, businessId, rows);
  return {
    openCount,
    ageing,
    items: rows.map((r) => toUpiItem(r, names)),
  };
}

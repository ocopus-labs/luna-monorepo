import type { BusinessId, OrderId } from '@ocopus/domain';
import type { Prisma, Table } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { generateOrderNumber, requestFingerprint } from 'src/lib/common';
import type { DailyNumber } from 'src/lib/common/utils/daily-number.util';
import { sealContact } from 'src/lib/crypto';
import type { QrCounterStore } from 'src/lib/qr-abuse';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from 'src/modules/order';
import { publicOrderItems, publicOrderPricing } from './customer-cart-pricing';
import type { CustomerPlaceOrderDto } from './dto';
import type { OrderingSettings } from './interfaces';
import { DEFAULT_ORDERING_SETTINGS } from './interfaces';
import type { QrRiskFlag } from 'src/lib/qr-abuse';

/**
 * The QR table place (`CustomerOrderService.placeCustomerOrder`) as named
 * steps (CH-2): the pure parts live here, the reads and the transaction stay
 * on the service. Nothing in this file touches the database.
 */

/** The business's QR ordering settings over the defaults (no legacy strip). */
export function qrOrderingOf(settings: unknown): OrderingSettings {
  return {
    ...DEFAULT_ORDERING_SETTINGS,
    ...((settings as Record<string, unknown>)?.ordering as
      Partial<OrderingSettings> | undefined),
  };
}

/**
 * The idempotency fingerprint of a QR place (BE-01), or null without a key.
 * The cart, not the hints: a retry may re-read the location or carry the
 * PIN, and neither should reach the stored fingerprint (PII review). The UI
 * language isn't the order either: a retry after a switch replays.
 */
export function qrPlaceFingerprint(dto: CustomerPlaceOrderDto): string | null {
  if (!dto.idempotencyKey) return null;
  const fingerprinted: Record<string, unknown> = { ...dto };
  delete fingerprinted.location;
  delete fingerprinted.tablePin;
  delete fingerprinted.locale;
  return requestFingerprint(fingerprinted);
}

/** The new order's number, time and tracking token, minted together. */
export interface QrPlaceStamp {
  orderNumber: string;
  now: string;
  trackingToken: string;
}

export function mintQrPlaceStamp(): QrPlaceStamp {
  return {
    orderNumber: generateOrderNumber(),
    now: new Date().toISOString(),
    trackingToken: uuidv4(),
  };
}

/** Everything the QR order transaction writes, resolved and priced. */
export interface QrOrderWrite {
  businessId: BusinessId;
  currency: string;
  dto: CustomerPlaceOrderDto;
  fingerprint: string | null;
  customerId: string;
  tableId: string;
  stamp: QrPlaceStamp;
  orderItems: OrderItem[];
  pricing: OrderPricing;
  deviceHash: string;
  riskFlags: QrRiskFlag[];
}

/** The order's own trail: one `order.create` by the customer. */
function qrCreateTrail(now: string, itemCount: number): OrderAuditEntry[] {
  return [
    {
      action: 'order.create',
      performedBy: 'customer',
      performedAt: now,
      details: {
        orderType: 'dine_in',
        orderSource: 'customer_qr',
        itemCount,
        // The guest is the order's customer (customerId); their name is
        // not copied into the trail (compliance PR-1).
      },
    },
  ];
}

/** The `orders` row a QR place inserts (status `pending_approval`). */
export function qrOrderCreateData(
  w: QrOrderWrite,
  daily: DailyNumber,
): Prisma.OrderUncheckedCreateInput {
  const { dto, stamp } = w;
  const timestamps: OrderTimestamps = { placedAt: stamp.now };
  return {
    orderNumber: stamp.orderNumber,
    dailyNumber: daily.dailyNumber,
    businessDay: daily.businessDay,
    businessId: w.businessId,
    currency: w.currency,
    idempotencyKey: dto.idempotencyKey ?? null,
    idempotencyHash: w.fingerprint,
    customerId: w.customerId,
    tableId: w.tableId,
    tableNumber: dto.tableNumber,
    staffId: null,
    staffName: null,
    orderSource: 'customer_qr',
    orderType: 'dine_in',
    // The indexed column the track routes look up; the JSON copy stays for
    // older readers.
    trackingToken: stamp.trackingToken,
    // Phone sealed at rest (compliance PR-2).
    customerInfo: sealContact(
      {
        name: dto.customerName,
        phone: dto.customerPhone,
        trackingToken: stamp.trackingToken,
        // i18n PR 4: the checkout language (not PII), for later messages;
        // absent from older clients.
        ...(dto.locale && { locale: dto.locale }),
      },
      { untrusted: true },
    ) as object,
    items: w.orderItems as unknown as object[],
    pricing: w.pricing as unknown as object,
    discountsApplied: [],
    paymentStatus: 'pending',
    balanceDue: w.pricing.total,
    status: 'pending_approval',
    priority: 'normal',
    timestamps: timestamps as unknown as object,
    auditTrail: qrCreateTrail(
      stamp.now,
      w.orderItems.length,
    ) as unknown as object[],
    qrDeviceHash: w.deviceHash,
    riskFlags: w.riskFlags,
    // BE-QR-01: the column stays until a later drop; never true now.
    prepayRequired: false,
  };
}

/** The tenant audit row for a QR place: ids, never the guest's name. */
export function qrCreateAuditLog(
  w: QrOrderWrite,
  orderId: OrderId,
): Prisma.AuditLogUncheckedCreateInput {
  return {
    businessId: w.businessId,
    userId: null,
    action: 'order.create',
    resource: 'order',
    resourceId: orderId,
    details: {
      orderNumber: w.stamp.orderNumber,
      orderSource: 'customer_qr',
      // An id, never the guest's name: audit rows outlive customer erasure
      // (compliance PR-1).
      customerId: w.customerId,
      tableNumber: w.dto.tableNumber,
      total: w.pricing.total,
    } as object,
  };
}

/** The order fields the guest sees after placing (and on a replay). */
interface PlacedOrderRow {
  id: string;
  orderNumber: string;
  dailyNumber?: number | null;
  status: string;
  paymentStatus: string;
  items: unknown;
  pricing: unknown;
  tableNumber: string | null;
  createdAt: Date;
}

/** The guest's view of a placed QR order: no PII, no staff fields. */
export function publicPlacedOrder(order: PlacedOrderRow) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    dailyNumber: order.dailyNumber ?? null,
    status: order.status,
    paymentStatus: order.paymentStatus,
    items: publicOrderItems(order.items),
    pricing: publicOrderPricing(order.pricing),
    tableNumber: order.tableNumber,
    createdAt: order.createdAt,
  };
}

/**
 * What a QR place answers: the guest's view of the order and its tracking
 * token; `idempotentReplay` when a retry returned the order already placed
 * (BE-01). An interface on purpose: the OpenAPI plugin documents the place
 * route's 201 from this return type as a plain object.
 */
export interface QrPlaceResponse {
  order: ReturnType<typeof publicPlacedOrder>;
  trackingToken: string;
  idempotentReplay?: true;
}

/** What the table and anti-abuse guard established for a QR place. */
export interface QrTableGuard {
  businessId: BusinessId;
  deviceHash: string;
  phoneHash: string;
  table: Table;
  qrStore: QrCounterStore;
  /** `isTableSeated` at place (BE-OO-25), for the risk hints. */
  seated: boolean;
  /** QA P2-10: staff already accepted this table's party. */
  acceptedParty: boolean;
}

/**
 * QA P2-10: a later round from an accepted table is accepted at once, unless
 * staff rejected this device lately (and only when accepting is wired).
 */
export function qrRoundMayAutoAccept(
  acceptedParty: boolean,
  canAccept: boolean,
  riskFlags: readonly QrRiskFlag[],
): boolean {
  if (!acceptedParty || !canAccept) return false;
  return !riskFlags.includes('repeatRejectedDevice');
}

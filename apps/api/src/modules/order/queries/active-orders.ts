// CH-10: open orders for the till, the approval prompt and the kitchen
// (OrderService.getActiveOrders, unchanged): the read, then one of three
// views (a station's lines, the kitchen's lines, everything).
import type { BusinessId } from '@ocopus/domain';
import { isKitchenLine } from '@ocopus/domain';
import type { KitchenStation } from '@prisma/client';
import { presentOrdersContact } from 'src/lib/crypto';
import type { PrismaService } from 'src/modules/prisma';
import { ORDER_LIST_OMIT } from '../config/order.config';
import type { OrderItem } from '../interfaces';
import { withListRelations } from './list-relations';

/** `getActiveOrders`' options. */
export interface ActiveOrdersOptions {
  excludePendingApproval?: boolean;
}

/** The station fields its view reads. */
type StationRouting = Pick<
  KitchenStation,
  'name' | 'displayColor' | 'categoryIds'
>;

const KITCHEN_STATUSES = ['active', 'preparing', 'ready', 'serving'];
const TILL_STATUSES = [...KITCHEN_STATUSES, 'pending_approval'];

function linesOf(order: { items: unknown }): OrderItem[] {
  return order.items as unknown as OrderItem[];
}

function inStation(item: OrderItem, station: StationRouting): boolean {
  return !!item.categoryId && station.categoryIds.includes(item.categoryId);
}

/** Ready to serve wins over routing: those lines reach no station. */
function stationLine(item: OrderItem, station: StationRouting): boolean {
  if (!isKitchenLine(item) || item.status === 'ready') return false;
  return inStation(item, station);
}

/** A kitchen line still to go out at another station (or none). */
function pendingElsewhere(item: OrderItem, station: StationRouting): boolean {
  if (!isKitchenLine(item) || item.status === 'served') return false;
  return !inStation(item, station);
}

/** The order narrowed to the station's lines, or null when it has none. */
function stationOrder<T extends { items: unknown }>(
  order: T,
  station: StationRouting,
) {
  const items = linesOf(order);
  const stationItems = items.filter((item) => stationLine(item, station));
  if (stationItems.length === 0) return null;
  const otherPendingItems = items.filter((item) =>
    pendingElsewhere(item, station),
  ).length;
  return {
    ...order,
    items: stationItems as unknown as T['items'],
    _stationMeta: {
      stationName: station.name,
      stationColor: station.displayColor,
      stationItemCount: stationItems.length,
      otherPendingItems,
    },
  };
}

/**
 * The kitchen screen without a station: kitchen lines only, and an order
 * with none (only ready-to-serve lines) isn't the kitchen's at all.
 */
function kitchenOrder<T extends { items: unknown }>(order: T): T[] {
  const items = linesOf(order);
  if (!items.some((item) => item.readyToServe)) return [order];
  const kitchenItems = items.filter((item) => !item.readyToServe);
  if (!kitchenItems.some(isKitchenLine)) return [];
  return [{ ...order, items: kitchenItems as unknown as T['items'] }];
}

async function stationView<T extends { items: unknown }>(
  prisma: PrismaService,
  businessId: BusinessId,
  stationId: string,
  orders: T[],
) {
  const station = await prisma.kitchenStation.findFirst({
    where: { id: stationId, businessId, isActive: true },
  });
  if (!station) return { orders: [] };
  return {
    orders: orders.map((order) => stationOrder(order, station)).filter(Boolean),
  };
}

/**
 * Open orders, newest first. `pending_approval` orders are included for the
 * POS and the approval prompt, and left out for kitchen screens (BE-ORD-05):
 * when `excludePendingApproval` is set or a `stationId` is given. Kitchen
 * screens also leave out an order refunded in full (CQ-23, CE-4).
 */
export async function activeOrders(
  prisma: PrismaService,
  businessId: BusinessId,
  stationId?: string,
  opts?: ActiveOrdersOptions,
) {
  const kitchenView = !!stationId || opts?.excludePendingApproval === true;
  const found = await prisma.order.findMany({
    where: {
      businessId,
      status: { in: kitchenView ? KITCHEN_STATUSES : TILL_STATUSES },
      deletedAt: null,
      // CQ-23 (CE-4): a bill refunded in full was undone: the kitchen
      // doesn't make it (the till still shows it, to cancel or close).
      ...(kitchenView && { paymentStatus: { not: 'refunded' } }),
    },
    orderBy: { createdAt: 'desc' },
    omit: ORDER_LIST_OMIT,
  });
  const rows = await withListRelations(prisma, businessId, found);
  // Contact masked before any branch (compliance PR-2).
  const orders = presentOrdersContact(rows);
  if (stationId) return stationView(prisma, businessId, stationId, orders);
  if (kitchenView) return { orders: orders.flatMap(kitchenOrder) };
  return { orders };
}

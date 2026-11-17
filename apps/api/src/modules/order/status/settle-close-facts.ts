// CH-10: what `closesOnSettle` needs beyond status and balance
// (OrderService.settleCloseFacts / deliveryUnderWay). CQ-23: plus the lines
// and the kitchen screen for a takeaway-like order.
import type { BusinessId, OrderId, ReadinessItem } from '@ocopus/domain';
import {
  closesItselfWhenPaid,
  closesOnSettle,
  deliveryHoldsOrder,
  hasBalanceDue,
  kitchenDoneWith,
  type SettleCloseFacts,
} from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import {
  businessFeatureGranted,
  loadGuestFeatureState,
} from 'src/lib/billing/guest-feature';
import type { EntitlementPrisma } from 'src/lib/billing/entitlement';
import type { OrderTimestamps } from '../interfaces';

/** The order fields the close facts read. */
export interface SettleCloseOrder {
  id: string;
  orderType: string | null;
  tableId: string | null;
  timestamps: unknown;
  invoicedAt: Date | null;
  suppliedAt: Date | null;
  createdAt: Date;
  /** CQ-23: the status and lines tell whether the kitchen is done with it. */
  status?: string;
  items?: unknown;
}

type SettleCloseDb = Pick<
  Prisma.TransactionClient,
  'table' | 'delivery' | 'business'
> &
  EntitlementPrisma;

/**
 * CQ-23 (PD-14): the business runs a kitchen screen: the KDS is switched on
 * AND its plan grants it (the rule `FeatureAccessGuard` applies). Read from
 * the database (no cache): only a paid order still waiting on its kitchen
 * asks.
 */
export async function kitchenDisplayInUse(
  db: Pick<Prisma.TransactionClient, 'business'> & EntitlementPrisma,
  businessId: BusinessId,
): Promise<boolean> {
  // Switched off: no plan read needed.
  const toggles = await db.business.findUnique({
    where: { id: businessId },
    select: { enabledFeatures: true },
  });
  if (!toggles?.enabledFeatures?.includes('kds')) return false;
  const state = await loadGuestFeatureState(
    null,
    db as Parameters<typeof loadGuestFeatureState>[1],
    businessId,
  );
  return businessFeatureGranted(state, 'kds');
}

/**
 * CQ-23: the lines and, for a takeaway-like order the kitchen isn't done
 * with yet, whether a kitchen screen will ever be (`closesOnSettle`).
 */
async function kitchenFacts(
  db: SettleCloseDb,
  businessId: BusinessId,
  order: SettleCloseOrder,
): Promise<Pick<SettleCloseFacts, 'items' | 'kitchenDisplay'>> {
  if (!closesItselfWhenPaid(order)) return {};
  const items = linesOf(order);
  if (!items) return {};
  if (kitchenDoneWith({ status: order.status ?? '', items })) return { items };
  return {
    items,
    kitchenDisplay: await kitchenDisplayInUse(db, businessId),
  };
}

/** The order's lines, when it carries them with its status. */
function linesOf(order: SettleCloseOrder): ReadinessItem[] | null {
  if (!order.status) return null;
  return Array.isArray(order.items) ? (order.items as ReadinessItem[]) : null;
}

/**
 * QA P0-1 / CQ-23: whether a settled order closes now (`closesOnSettle`
 * with the facts above); paid in full first, so an order with money due
 * never reads its table, delivery or kitchen screen.
 */
export async function closesNow(
  db: SettleCloseDb,
  businessId: BusinessId,
  order: SettleCloseOrder & { status: string; balanceDue: unknown },
): Promise<boolean> {
  const balanceDue = Number(order.balanceDue);
  if (hasBalanceDue(balanceDue)) return false;
  return closesOnSettle({
    status: order.status,
    balanceDue,
    ...(await settleCloseFacts(db, businessId, order)),
  });
}

/** A table's current session, as stored. */
interface TableSession {
  startedAt?: unknown;
  orderId?: unknown;
}

/** QA-5: the order's delivery holds it open (`deliveryHoldsOrder`). */
export async function deliveryUnderWay(
  db: Pick<Prisma.TransactionClient, 'delivery'>,
  businessId: BusinessId,
  orderId: OrderId,
): Promise<boolean> {
  const delivery = await db.delivery.findFirst({
    where: { orderId, businessId },
    select: { status: true, resolution: true },
  });
  return deliveryHoldsOrder(delivery?.status, delivery?.resolution);
}

function timeOf(v: unknown): number {
  return typeof v === 'string' ? new Date(v).getTime() : NaN;
}

/**
 * Whether the table's session is this order's party: the session names it,
 * the order can't be dated, or it was placed after the session started.
 * Null when the session can't be dated (assume the party is still there).
 */
function sessionIsOurs(
  session: TableSession,
  order: SettleCloseOrder,
): boolean | null {
  const started = timeOf(session.startedAt);
  if (!Number.isFinite(started)) return null;
  if (session.orderId === order.id) return true;
  const created =
    order.createdAt instanceof Date ? order.createdAt.getTime() : NaN;
  return !Number.isFinite(created) || created >= started;
}

/** A dine-in order's party left: the session ended, or a new party started one. */
async function partyLeft(
  db: SettleCloseDb,
  businessId: BusinessId,
  order: SettleCloseOrder & { tableId: string },
): Promise<boolean> {
  const table = await db.table.findFirst({
    where: { id: order.tableId, businessId },
    select: { currentSession: true },
  });
  const session = (table?.currentSession ?? null) as TableSession | null;
  if (!session) return true;
  return sessionIsOurs(session, order) === false;
}

function seatedAtTable(
  order: SettleCloseOrder,
): order is SettleCloseOrder & { tableId: string } {
  return order.orderType === 'dine_in' && !!order.tableId;
}

/**
 * What `closesOnSettle` needs beyond status and balance (QA-1 follow-up):
 * the order's type and table, when the kitchen was done and when it became
 * fully paid (the time of supply when earlier, else the invoice date), and
 * whether its party has left the table (the session ended, or a new party
 * started one). Only a dine-in order at a table reads the table.
 */
export async function settleCloseFacts(
  db: SettleCloseDb,
  businessId: BusinessId,
  order: SettleCloseOrder,
): Promise<SettleCloseFacts> {
  const facts: SettleCloseFacts = {
    orderType: order.orderType,
    tableId: order.tableId,
    kitchenDoneAt:
      ((order.timestamps ?? {}) as OrderTimestamps).servingAt ?? null,
    settledAt: order.suppliedAt ?? order.invoicedAt ?? null,
  };
  // QA-5: a delivery the rider has (or a failure staff haven't decided)
  // keeps a settled order open; delivered closes it.
  if (order.orderType === 'delivery') {
    return {
      ...facts,
      deliveryUnderWay: await deliveryUnderWay(db, businessId, order.id),
    };
  }
  if (!seatedAtTable(order)) {
    return { ...facts, ...(await kitchenFacts(db, businessId, order)) };
  }
  return (await partyLeft(db, businessId, order))
    ? { ...facts, partyLeft: true }
    : facts;
}

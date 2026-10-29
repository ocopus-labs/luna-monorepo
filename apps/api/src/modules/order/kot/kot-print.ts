// CH-10: a KOT print or reprint (OrderService.printKot / reprintKot /
// recordKotPrint, unchanged): the locked stamp and audit, then the server's
// KOT payload (the order's own kitchen lines, never the client cart).
import type { BusinessId } from '@ocopus/domain';
import { isKitchenLine } from '@ocopus/domain';
import {
  loadMenuNameTranslations,
  withLineTranslations,
} from 'src/lib/menu/menu-name-translations';
import type { OrderKotExtras } from 'src/lib/orders/order-lifecycle';
import type { OrderItem } from '../interfaces';
import type { KotPrintRequest } from '../interfaces/order-call-options.interface';
import type {
  KotPrintMoment,
  OrderKotDeps,
} from '../interfaces/order-kot.interface';
import type { LockedOrder } from '../interfaces/order-status.interface';
import { stampKotPrint } from './kot-stamp';

/** The payload's extras and lines, read after the commit. */
interface KotPayloadParts {
  order: LockedOrder;
  isReprint: boolean;
  now: string;
  extras: OrderKotExtras;
  items: OrderItem[];
}

/** Offline: the device's print time, else its capture time; online: now. */
function kotMoment(req: KotPrintRequest): KotPrintMoment {
  const now = new Date().toISOString();
  const { offline, kot } = req;
  const devicePrint = offline && kot?.printedAt;
  const printedAt = devicePrint || (offline?.capturedAt.toISOString() ?? now);
  return { now, printedAt, offline, kot };
}

/**
 * BE-OO-26: with table PINs on, the KOT carries the session PIN so the
 * server can hand it to the diners at the table (staff route only; the
 * table pack's `kotExtras`, ORD-2). A KOT replayed from a device was
 * printed already: no PIN to hand out.
 */
function kotExtras(
  deps: OrderKotDeps,
  req: KotPrintRequest,
  order: LockedOrder,
): Promise<OrderKotExtras> {
  if (req.offline) return Promise.resolve({});
  return deps.lifecycle.kotExtras({ businessId: req.businessId, order });
}

/** Each kitchen line with the menu's Hindi / Marathi name (i18n PR 4). */
async function translatedKitchenLines(
  deps: OrderKotDeps,
  businessId: BusinessId,
  order: LockedOrder,
): Promise<OrderItem[]> {
  const kitchenLines = (order.items as unknown as OrderItem[]).filter(
    isKitchenLine,
  );
  const kitchenNames = await loadMenuNameTranslations(
    deps.prisma,
    businessId,
    kitchenLines.filter((l) => !l.translations).map((l) => l.menuItemId),
  );
  return withLineTranslations(kitchenLines, kitchenNames);
}

function kotPayload(parts: KotPayloadParts) {
  const { order, isReprint, now } = parts;
  return {
    message: isReprint ? 'KOT reprint logged' : 'KOT print logged',
    kot: {
      orderNumber: order.orderNumber,
      dailyNumber: order.dailyNumber ?? null,
      tableNumber: order.tableNumber,
      ...parts.extras,
      staffName: order.staffName,
      orderType: order.orderType,
      // AG-03: "SWIGGY #4521" on the ticket header (null on other orders).
      orderSource: order.orderSource,
      channel: order.channel ?? null,
      externalOrderId: order.externalOrderId ?? null,
      // Kitchen lines only: ready-to-serve lines are handed over at the
      // till and never reach the kitchen, on the first print or a reprint.
      // Each carries the menu's Hindi / Marathi name (i18n PR 4) so a
      // printer in that language prints it.
      items: parts.items,
      createdAt: order.createdAt,
      printedAt: now,
      ...(isReprint && { reprintedAt: now }),
      isReprint,
    },
  };
}

/**
 * Audit a KOT print under the order row lock (the audit trail is JSON
 * read-modify-write) and return the server's KOT payload: the order's own
 * non-cancelled lines, never the client cart. Offline (a KOT the till
 * printed locally, §3.2 `order.kot`): the print time and the lines are the
 * device's, and only those lines are stamped.
 */
export async function recordKotPrint(req: KotPrintRequest, deps: OrderKotDeps) {
  const { businessId, orderId, staffId, offline } = req;
  const moment = kotMoment(req);
  const { order, isReprint } = await deps.withLockedOrder(
    businessId,
    orderId,
    (tx, existing) =>
      stampKotPrint(tx, existing, {
        businessId,
        orderId,
        staffId,
        reprint: req.reprint,
        moment,
      }),
    offline,
  );
  const extras = await kotExtras(deps, req, order);
  const items = await translatedKitchenLines(deps, businessId, order);
  return kotPayload({ order, isReprint, now: moment.now, extras, items });
}

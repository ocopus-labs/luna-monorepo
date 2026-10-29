// CH-10: the locked half of a KOT print (OrderService.recordKotPrint,
// unchanged): refuse an order with nothing for the kitchen, stamp the lines
// the ticket carried, append the audit entry, one write.
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isKitchenLine, orderUsesKitchen } from '@ocopus/domain';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  KotAuditFacts,
  KotPrintMoment,
} from '../interfaces/order-kot.interface';
import type { LockedOrder, Tx } from '../interfaces/order-status.interface';

type StampedLine = OrderItem & { kotPrintedAt?: string };

/** What the locked write answers. */
export interface KotStampResult {
  order: LockedOrder;
  isReprint: boolean;
}

/** The locked write's request. */
export interface KotStampRequest {
  businessId: BusinessId;
  orderId: OrderId;
  staffId: UserId;
  /** The caller asked for a reprint (`reprintKot`). */
  reprint: boolean;
  moment: KotPrintMoment;
}

/**
 * Only ready-to-serve lines (a water bottle), or a type with no kitchen
 * (ORD-1: counter, service): there is no ticket to print, so nothing is
 * logged either.
 */
function assertKitchenTicket(order: LockedOrder, items: OrderItem[]): void {
  if (orderUsesKitchen(order.orderType) && items.some(isKitchenLine)) return;
  throw new BadRequestException('Nothing on this order goes to the kitchen.');
}

function printedBefore(trail: readonly OrderAuditEntry[]): boolean {
  return trail.some(
    (e) =>
      e.action === 'order.kot_printed' || e.action === 'order.kot_reprinted',
  );
}

/** Offline, only the lines the device's ticket listed. */
function ticketLines(items: OrderItem[], moment: KotPrintMoment): OrderItem[] {
  const ids = moment.offline && moment.kot?.lineIds;
  const wanted = ids ? new Set(ids) : null;
  return items.filter(
    (i) =>
      isKitchenLine(i) &&
      i.status !== 'cancelled' &&
      (!wanted || wanted.has(i.id)),
  );
}

/** Stamp `kotPrintedAt` on lines that have none; whether any changed. */
function stampLines(lines: readonly OrderItem[], printedAt: string): boolean {
  let stamped = false;
  for (const line of lines as StampedLine[]) {
    if (!line.kotPrintedAt) {
      line.kotPrintedAt = printedAt;
      stamped = true;
    }
  }
  return stamped;
}

function kotAuditEntry(facts: KotAuditFacts): OrderAuditEntry {
  const { moment, lines } = facts;
  const { offline, printedAt } = moment;
  return {
    action: facts.reprint ? 'order.kot_reprinted' : 'order.kot_printed',
    performedBy: facts.staffId,
    performedAt: offline ? printedAt : moment.now,
    details: {
      lineIds: lines.map((i) => i.id),
      ...(offline && {
        source: offline.online ? 'online' : 'offline',
        printedAt,
      }),
    },
  };
}

/**
 * Inside the order's lock: the kitchen lines the ticket carried are stamped
 * `kotPrintedAt` (OFF-03a), so a later void knows they went to the kitchen,
 * and the print is audited (a print after an earlier one is a reprint, so
 * two tills can't both claim the first print).
 */
export async function stampKotPrint(
  tx: Tx,
  existing: LockedOrder,
  req: KotStampRequest,
): Promise<KotStampResult> {
  const items = existing.items as unknown as OrderItem[];
  assertKitchenTicket(existing, items);
  const auditTrail = (existing.auditTrail ??
    []) as unknown as OrderAuditEntry[];
  const reprint = req.reprint || printedBefore(auditTrail);
  const lines = ticketLines(items, req.moment);
  const stamped = stampLines(lines, req.moment.printedAt);
  auditTrail.push(
    kotAuditEntry({ reprint, staffId: req.staffId, moment: req.moment, lines }),
  );
  await tx.order.updateMany({
    where: { id: req.orderId, businessId: req.businessId },
    data: {
      ...(stamped && { items: items as unknown as object[] }),
      auditTrail: auditTrail as unknown as Prisma.InputJsonValue[],
    },
  });
  return { order: existing, isReprint: reprint };
}

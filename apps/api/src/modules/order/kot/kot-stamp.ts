// CH-10: the locked half of a KOT print (OrderService.recordKotPrint):
// refuse an order with nothing for the kitchen, stamp the lines the ticket
// carried, append the audit entry, one write. CQ-2: a print with new kitchen
// lines is the next round and carries only those lines; a reprint carries all.
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  isKitchenLine,
  latestKotRound,
  orderUsesKitchen,
} from '@ocopus/domain';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  KotAuditFacts,
  KotPrintMoment,
} from '../interfaces/order-kot.interface';
import type { LockedOrder, Tx } from '../interfaces/order-status.interface';

/** What the locked write answers. */
export interface KotStampResult {
  order: LockedOrder;
  isReprint: boolean;
  /** The lines this ticket carries (the payload prints only these). */
  lineIds: string[];
  /** CQ-2: the order's KOT round this ticket belongs to (1 = the first). */
  round: number;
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

/**
 * A KOT print logged before lines were stamped (no `lineIds`): which lines it
 * carried is unknown, so every unstamped line counts as sent (the old rule:
 * any later print is a reprint).
 */
function legacyWholeOrderPrint(trail: readonly OrderAuditEntry[]): boolean {
  return trail.some(
    (e) =>
      (e.action === 'order.kot_printed' ||
        e.action === 'order.kot_reprinted') &&
      !Array.isArray((e.details as { lineIds?: unknown } | undefined)?.lineIds),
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

/** Stamp `kotPrintedAt` and the round on lines that went to the kitchen for the first time. */
function stampLines(
  lines: readonly OrderItem[],
  printedAt: string,
  round: number,
): void {
  for (const line of lines) {
    line.kotPrintedAt = printedAt;
    line.kotRound = round;
  }
}

/**
 * What the ticket is: lines with no `kotPrintedAt` are new to the kitchen.
 * With new lines and no reprint asked, a print (the next round) of only
 * those; asked for a reprint, or nothing new, a reprint of every line. An
 * offline print carries the device's lines whatever they are (it printed
 * them already).
 */
function ticketPlan(
  candidates: OrderItem[],
  req: KotStampRequest,
  legacy: boolean,
) {
  const fresh = legacy ? [] : unprinted(candidates);
  const reprint = req.reprint || fresh.length === 0;
  const printed = reprint || req.moment.offline ? candidates : fresh;
  // Unstamped lines a legacy print (or a reprint) carries are stamped too.
  return { reprint, printed, toStamp: unprinted(printed) };
}

const unprinted = (lines: OrderItem[]): OrderItem[] =>
  lines.filter((l) => !l.kotPrintedAt);

/** The ticket's round: the latest after stamping, at least the first. */
const ticketRound = (items: readonly OrderItem[]): number =>
  Math.max(1, latestKotRound(items));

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
 * Inside the order's lock: the kitchen lines new to the kitchen are stamped
 * `kotPrintedAt` (OFF-03a), so a later void knows they went to the kitchen,
 * and `kotRound` (CQ-2), and the print is audited. A print with nothing new
 * is a reprint, so two tills can't both claim the same first print.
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
  const candidates = ticketLines(items, req.moment);
  const legacy = legacyWholeOrderPrint(auditTrail);
  const { reprint, printed, toStamp } = ticketPlan(candidates, req, legacy);
  stampLines(toStamp, req.moment.printedAt, latestKotRound(items) + 1);
  auditTrail.push(
    kotAuditEntry({
      reprint,
      staffId: req.staffId,
      moment: req.moment,
      lines: printed,
    }),
  );
  await tx.order.updateMany({
    where: { id: req.orderId, businessId: req.businessId },
    data: {
      ...(toStamp.length > 0 && { items: items as unknown as object[] }),
      auditTrail: auditTrail as unknown as Prisma.InputJsonValue[],
    },
  });
  return {
    order: existing,
    isReprint: reprint,
    lineIds: printed.map((l) => l.id),
    round: ticketRound(items),
  };
}

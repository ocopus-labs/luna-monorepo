import { Prisma } from '@prisma/client';
import { ALTERATION_OPEN_STATUSES } from '@ocopus/domain';
import type { AlterationListQueryDto } from './dto/alteration.dto';

/**
 * RX-49: the `where` pieces of the alteration board / list read (CS-1b moved
 * them out of the service). Every piece is ANDed after `listScope`, which
 * carries the `businessId`.
 */

type Where = Prisma.AlterationTicketWhereInput;

const openStatuses = () => [...ALTERATION_OPEN_STATUSES] as string[];

function tailorFilter(tailor: string | undefined): Where {
  if (tailor === 'external') return { tailorName: { not: null } };
  if (tailor === 'none') return { tailorUserId: null, tailorName: null };
  return tailor ? { tailorUserId: tailor } : {};
}

/** The business, and the customer / order / tailor asked for. */
export function listScope(
  businessId: string,
  query: AlterationListQueryDto,
): Where {
  return {
    businessId,
    ...(query.customerId && { customerId: query.customerId }),
    ...(query.orderId && {
      OR: [{ orderId: query.orderId }, { chargeOrderId: query.orderId }],
    }),
    ...tailorFilter(query.tailor),
  };
}

/**
 * An order's or a customer's tickets: all of them. The board: the open ones
 * plus the collections since `since`.
 */
export function boardFilter(query: AlterationListQueryDto, since: Date): Where {
  if (query.orderId || query.customerId) return {};
  return {
    OR: [
      { status: { in: openStatuses() } },
      { status: 'collected', collectedAt: { gte: since } },
    ],
  };
}

/** Open tickets due on the business's today. */
export const dueTodayFilter = (todayDate: Date): Where => ({
  status: { in: openStatuses() },
  dueDate: todayDate,
});

/** Open tickets due before the business's today. */
export const overdueFilter = (todayDate: Date): Where => ({
  status: { in: openStatuses() },
  dueDate: { lt: todayDate },
});

function dueFilter(query: AlterationListQueryDto, todayDate: Date): Where {
  if (query.due === 'today') return dueTodayFilter(todayDate);
  if (query.due === 'overdue') return overdueFilter(todayDate);
  return {};
}

/** The rows' `where`: scope, board, then the status and due chips. */
export function listWhere(
  scope: Where,
  board: Where,
  query: AlterationListQueryDto,
  todayDate: Date,
): Where {
  return {
    AND: [
      scope,
      board,
      query.status ? { status: query.status } : {},
      dueFilter(query, todayDate),
    ],
  };
}

/** Tickets per column from a `groupBy` on status. */
export function columnCounts(
  grouped: { status: string; _count: { _all: number } }[],
) {
  const counts = { received: 0, in_progress: 0, ready: 0, collected: 0 };
  for (const g of grouped.filter((row) => row.status in counts)) {
    counts[g.status as keyof typeof counts] = g._count._all;
  }
  return counts;
}

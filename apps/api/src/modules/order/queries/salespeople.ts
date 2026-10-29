// CH-10: RX-20's salespeople reads (OrderService.getSalespeople and
// salespeopleNames, unchanged): first names through this business's
// memberships, never an email, role or rate.
import type { BusinessId, UserId } from '@ocopus/domain';
import { firstNameOf, salespeopleOf } from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { PrismaService } from 'src/modules/prisma';
import { SELLING_ROLES } from '../config/order.config';

/** The order fields that name who sold on it. */
export interface SoldByOrder {
  salesStaffId?: string | null;
  items?: unknown;
}

/** A team member row as the picker reads it. */
interface TeamRow {
  userId: UserId;
  status: string;
  role: string;
  user: { name: string | null } | null;
}

/**
 * RX-20: the first names of everyone who sold on the order (`salespeopleOf`:
 * the order's salesperson, then each line's own), read through this
 * business's memberships (a former member still prints). No read when the
 * order names nobody.
 */
export async function salespeopleNames(
  prisma: PrismaService,
  businessId: BusinessId,
  order: SoldByOrder,
): Promise<string[]> {
  const ids = salespeopleOf({
    salesStaffId: order.salesStaffId,
    items: Array.isArray(order.items)
      ? (order.items as { soldBy?: unknown; status?: unknown }[])
      : [],
  });
  if (ids.length === 0) return [];
  const rows = await prisma.businessUser.findMany({
    where: { businessId, userId: { in: ids } },
    select: { userId: true, user: { select: { name: true } } },
  });
  const byId = new Map(rows.map((r) => [r.userId, firstNameOf(r.user?.name)]));
  return ids.map((id) => byId.get(id)).filter((n): n is string => !!n);
}

/**
 * QA POS-8: at a chain outlet the owner of record is the brand's owner (HQ),
 * not someone at the counter; a single shop's owner does sell.
 */
function sells(row: TeamRow, ownerSells: boolean): boolean {
  if (!SELLING_ROLES.has(row.role)) return false;
  return ownerSells || row.role !== USER_ROLES.RESTAURANT_OWNER;
}

function salesperson(row: TeamRow, ownerSells: boolean) {
  return {
    userId: row.userId,
    firstName: firstNameOf(row.user?.name),
    // QA POS-8: the full name tells two Rahuls apart at the till.
    name: row.user?.name?.trim() || firstNameOf(row.user?.name),
    sells: sells(row, ownerSells),
    active: row.status === 'active',
  };
}

/**
 * RX-20: the team as the till's salesperson picker and the orders filter
 * see it: user ids, first names (`firstNameOf`) and whether each is on the
 * team today (the till offers only those), never an email, role or rate.
 * Former members stay listed so past sales keep their seller's name.
 */
export async function teamSalespeople(
  prisma: PrismaService,
  businessId: BusinessId,
) {
  const [rows, business] = await Promise.all([
    prisma.businessUser.findMany({
      where: { businessId },
      select: {
        userId: true,
        status: true,
        role: true,
        user: { select: { name: true } },
      },
      orderBy: { joinedAt: 'asc' },
      take: 1000,
    }),
    prisma.business.findUnique({
      where: { id: businessId },
      select: { franchiseId: true },
    }),
  ]);
  const ownerSells = !business?.franchiseId;
  return {
    salespeople: rows.map((r) => salesperson(r, ownerSells)),
  };
}

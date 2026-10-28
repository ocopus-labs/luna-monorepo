// CH-10: RX-20's salespeople on an order (OrderService.resolveSalespeople /
// namesSalesperson, unchanged): checked against this business's active team
// in one tenant-scoped read that also loads each one's commission rate.
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CommissionRate } from 'src/lib/commission';
import type {
  SalespeopleOnOrder,
  SalespersonMember,
} from '../interfaces/order-service.interface';

/** Who the sale names: its salesperson and each line's seller. */
export interface SalespeopleNamed {
  salesStaffId?: string | null;
  items: ReadonlyArray<{ soldBy?: string | null }>;
}

/** The order fields that can name a salesperson. */
export interface SalespersonFields {
  salesStaffId?: string | null;
  items?: unknown;
}

export type SalespeopleDb = Pick<Prisma.TransactionClient, 'businessUser'>;

/** A member's commission rate row. */
interface RateRow {
  commissionType: string | null;
  commissionValue: Prisma.Decimal | number | null;
}

/** A member's own rate, or null when none is set. */
export function memberRate(row: RateRow): CommissionRate | null {
  if (!row.commissionType || row.commissionValue == null) return null;
  return {
    type: row.commissionType as CommissionRate['type'],
    value: Number(row.commissionValue),
  };
}

function namedIds(dto: SalespeopleNamed): string[] {
  const named = [dto.salesStaffId, ...dto.items.map((i) => i.soldBy)].filter(
    (id): id is string => typeof id === 'string' && id !== '',
  );
  return [...new Set(named)];
}

async function activeMembers(
  db: SalespeopleDb,
  businessId: string,
  ids: string[],
): Promise<Map<string, SalespersonMember>> {
  const rows = await db.businessUser.findMany({
    where: { businessId, userId: { in: ids }, status: 'active' },
    select: {
      id: true,
      userId: true,
      commissionType: true,
      commissionValue: true,
    },
  });
  return new Map<string, SalespersonMember>(
    rows.map((r) => [r.userId, { memberId: r.id, rate: memberRate(r) }]),
  );
}

/**
 * RX-20: the sale's salesperson and each line's seller (team members' user
 * ids), checked against this business's active team in one tenant-scoped
 * read, which also loads each one's commission rate. Null (no read) when
 * nobody is named, which is every order a restaurant places. Online an id
 * that isn't an active member here is a 400 `SALESPERSON_INVALID`; a sale
 * synced from offline keeps going without that salesperson (no
 * commission), recorded on the audit trail.
 */
export async function resolveSalespeople(
  db: SalespeopleDb,
  businessId: string,
  dto: SalespeopleNamed,
  lenient: boolean,
): Promise<SalespeopleOnOrder | null> {
  const ids = namedIds(dto);
  if (ids.length === 0) return null;
  const members = await activeMembers(db, businessId, ids);
  const dropped = ids.filter((id) => !members.has(id));
  if (dropped.length && !lenient) {
    throw new BadRequestException({
      code: 'SALESPERSON_INVALID',
      message: 'That salesperson isn’t an active member of this team.',
      details: { userId: dropped[0] },
    });
  }
  const keep = (id: string | null | undefined) =>
    id && members.has(id) ? id : null;
  return {
    salesStaffId: keep(dto.salesStaffId),
    soldBy: dto.items.map((i) => keep(i.soldBy)),
    members,
    dropped,
  };
}

/** RX-20: whether an order names a salesperson (the sale's, or any line's). */
export function namesSalesperson(order: SalespersonFields): boolean {
  if (order.salesStaffId) return true;
  if (!Array.isArray(order.items)) return false;
  return (order.items as { soldBy?: unknown }[]).some(
    (i) => typeof i.soldBy === 'string' && i.soldBy !== '',
  );
}

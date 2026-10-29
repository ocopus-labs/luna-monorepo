// CH-10: the `table` and `staff` of listed orders (OrderService.withListRelations,
// unchanged): read only when some row has one, the tables tenant-scoped.
import type { BusinessId, UserId } from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';
import { ORDER_TABLE_SELECT } from 'src/lib/tables/table-projection';

/** The order columns the relations are looked up by. */
export interface ListRelationKeys {
  tableId: string | null;
  staffId: UserId | null;
}

type ListTable = Prisma.TableGetPayload<{ select: typeof ORDER_TABLE_SELECT }>;
type ListStaff = { id: string; name: string; email: string };

/** A listed order with its table (display fields) and staff member. */
export type WithListRelations<T> = T & {
  table: ListTable | null;
  staff: ListStaff | null;
};

function distinctIds<T extends ListRelationKeys>(
  rows: readonly T[],
  key: keyof ListRelationKeys,
): string[] {
  return [...new Set(rows.map((r) => r[key]).filter((v): v is string => !!v))];
}

function readTables(
  prisma: PrismaService,
  businessId: BusinessId,
  tableIds: string[],
): Promise<ListTable[]> {
  if (!tableIds.length) return Promise.resolve([] as ListTable[]);
  return prisma.table.findMany({
    where: { id: { in: tableIds }, businessId },
    select: ORDER_TABLE_SELECT,
  });
}

function readStaff(
  prisma: PrismaService,
  staffIds: string[],
): Promise<ListStaff[]> {
  if (!staffIds.length) return Promise.resolve([] as ListStaff[]);
  return prisma.user.findMany({
    where: { id: { in: staffIds } },
    select: { id: true, name: true, email: true },
  });
}

/**
 * The `table` (display fields) and `staff` of listed orders, as the old
 * `include` returned them, but read only when some row has one (perf PR 2:
 * Prisma issued both relation queries even for an all-takeaway page) and
 * the tables tenant-scoped.
 */
export async function withListRelations<T extends ListRelationKeys>(
  prisma: PrismaService,
  businessId: BusinessId,
  rows: T[],
): Promise<Array<WithListRelations<T>>> {
  const [tables, staff] = await Promise.all([
    readTables(prisma, businessId, distinctIds(rows, 'tableId')),
    readStaff(prisma, distinctIds(rows, 'staffId')),
  ]);
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const staffById = new Map(staff.map((u) => [u.id, u]));
  return rows.map((r) => ({
    ...r,
    table: (r.tableId && tableById.get(r.tableId)) || null,
    staff: (r.staffId && staffById.get(r.staffId)) || null,
  }));
}

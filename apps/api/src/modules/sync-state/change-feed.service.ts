import { BadRequestException, GoneException, Injectable } from '@nestjs/common';
import {
  CHANGE_FEED_PAGE_LIMIT,
  compareChangeCursors,
  decodeChangeCursor,
  encodeChangeCursor,
  toPersistedOrder,
  toPersistedTable,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { minCursor, readChanges, type ChangeRow } from 'src/lib/sync';
import { ORDER_TABLE_SELECT, presentTable } from 'src/lib/tables';
import type {
  ChangeFeedEntryDto,
  ChangeFeedResponseDto,
} from './dto/change-feed.dto';

const cursorInvalid = () =>
  new BadRequestException({
    code: 'CHANGES_CURSOR_INVALID',
    message:
      'Missing or unknown change cursor. Start again from sync-state.changes.cursor.',
  });

const expired = () =>
  new GoneException({
    code: 'CHANGES_CURSOR_EXPIRED',
    message:
      'These changes are too old to replay. Reload everything, then continue from the new cursor.',
  });

/** The staff member on an order: who took it, never their email. */
const ORDER_STAFF_SELECT = { id: true, name: true } as const;

/**
 * OFF-02a (offline-write-brief §5.3–5.4): the POS change feed.
 *
 * Every read is scoped by the business id `BusinessAccessGuard` authorised:
 * the change rows by `restaurant_id`, and the inlined rows (orders, tables,
 * stock states) by `restaurantId` again, so an id in another business's log
 * can never pull that business's row. Inlined rows go through the same
 * projections a device store uses (`toPersistedOrder`, the staff table
 * allow-list then `toPersistedTable`): no customer contact data, tracking
 * token, QR secret, session PIN, payments or audit trail.
 */
@Injectable()
export class ChangeFeedService {
  constructor(private readonly prisma: PrismaService) {}

  async read(
    businessId: string,
    role: string | null | undefined,
    since: string | undefined,
    limit: number = CHANGE_FEED_PAGE_LIMIT,
  ): Promise<ChangeFeedResponseDto> {
    const after = decodeChangeCursor(since);
    if (!after || since === undefined) throw cursorInvalid();
    const pageSize = Math.min(Math.max(1, limit), CHANGE_FEED_PAGE_LIMIT);

    const oldest = await minCursor(this.prisma);
    if (compareChangeCursors(since, oldest) < 0) {
      throw expired();
    }

    const { rows, xmin } = await readChanges(
      this.prisma,
      businessId,
      after,
      pageSize + 1,
    );
    // The retention sweep may have deleted rows above `since` between the
    // watermark check and the read: never hand out a page with a hole.
    if (compareChangeCursors(since, await minCursor(this.prisma)) < 0) {
      throw expired();
    }
    const more = rows.length > pageSize;
    const page = more ? rows.slice(0, pageSize) : rows;

    let cursor = since;
    const last = page[page.length - 1];
    if (last) cursor = encodeChangeCursor(last.xid, last.id);
    // Nothing else of this business committed before the snapshot xmin, so
    // the cursor may move to it: an idle business's cursor keeps up with
    // the head (and away from expiry).
    if (!more) {
      const head = encodeChangeCursor(xmin, 0);
      if (compareChangeCursors(head, cursor) > 0) cursor = head;
    }

    return {
      cursor,
      more,
      changes: await this.withData(businessId, role, coalesce(page)),
    };
  }

  /** Inline the current state of orders, tables and stock states. */
  private async withData(
    businessId: string,
    role: string | null | undefined,
    changes: ChangeRow[],
  ): Promise<ChangeFeedEntryDto[]> {
    const ids = (entity: ChangeRow['entity']) =>
      changes
        .filter((c) => c.entity === entity && c.op === 'upsert')
        .map((c) => c.entityId);
    const orderIds = ids('order');
    const tableIds = ids('table');
    const stockKeys = ids('stock')
      .map(parseStockKey)
      .filter((k): k is { menuItemId: string; optionId: string } => !!k);

    const [orders, tables, stock] = await Promise.all([
      when(orderIds.length > 0, () =>
        this.prisma.order.findMany({
          where: { restaurantId: businessId, id: { in: orderIds } },
          include: {
            table: { select: ORDER_TABLE_SELECT },
            staff: { select: ORDER_STAFF_SELECT },
          },
        }),
      ),
      when(tableIds.length > 0, () =>
        this.prisma.table.findMany({
          where: { restaurantId: businessId, id: { in: tableIds } },
        }),
      ),
      when(stockKeys.length > 0, () =>
        this.prisma.catalogStockState.findMany({
          where: { restaurantId: businessId, OR: stockKeys },
          select: {
            menuItemId: true,
            optionId: true,
            state: true,
            portions: true,
          },
        }),
      ),
    ]);

    const orderById = new Map(orders.map((o) => [o.id, o]));
    const tableById = new Map(tables.map((t) => [t.id, t]));
    const stockByKey = new Map(
      stock.map((s) => [`${s.menuItemId}:${s.optionId}`, s]),
    );

    return changes.map((c): ChangeFeedEntryDto => {
      const entry: ChangeFeedEntryDto = {
        entity: c.entity,
        entityId: c.entityId,
        op: c.op,
        version: Number(c.version),
      };
      if (c.op !== 'upsert') return entry;
      if (c.entity === 'order') {
        const order = orderById.get(c.entityId);
        // Gone or soft-deleted since: the device drops it.
        if (!order || order.deletedAt) return { ...entry, op: 'delete' };
        return {
          ...entry,
          data: toPersistedOrder(
            JSON.parse(JSON.stringify(order)) as Record<string, unknown>,
          ),
        };
      }
      if (c.entity === 'table') {
        const table = tableById.get(c.entityId);
        if (!table) return { ...entry, op: 'delete' };
        return {
          ...entry,
          data: toPersistedTable(
            presentTable(
              JSON.parse(JSON.stringify(table)) as Record<string, unknown>,
              role,
            ),
          ),
        };
      }
      if (c.entity === 'stock') {
        const s = stockByKey.get(c.entityId);
        if (!s) return { ...entry, op: 'delete' };
        return {
          ...entry,
          data: {
            menuItemId: s.menuItemId,
            optionId: s.optionId,
            state: s.state,
            portions: Number(s.portions),
          },
        };
      }
      return entry;
    });
  }
}

/** Run `read` only when there is something to read. */
async function when<T>(cond: boolean, read: () => Promise<T[]>): Promise<T[]> {
  return cond ? read() : [];
}

/** `<menuItemId>:<optionId>` → its parts (option may be empty). */
export function parseStockKey(
  key: string,
): { menuItemId: string; optionId: string } | null {
  const at = key.indexOf(':');
  if (at <= 0) return null;
  return { menuItemId: key.slice(0, at), optionId: key.slice(at + 1) };
}

/**
 * One entry per (entity, entityId): the newest row wins and takes the place
 * of the newest occurrence, so the page stays in commit order.
 */
export function coalesce(rows: readonly ChangeRow[]): ChangeRow[] {
  const latest = new Map<string, number>();
  rows.forEach((r, i) => latest.set(`${r.entity}\u0000${r.entityId}`, i));
  return rows.filter(
    (r, i) => latest.get(`${r.entity}\u0000${r.entityId}`) === i,
  );
}

// CH-10: one order by id or number (OrderService.getOrderById /
// getOrderByNumber, unchanged): one read, contact masked, every audit
// entry's actor and approver named.
import type { BusinessId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { presentOrderContact } from 'src/lib/crypto';
import type { PrismaService } from 'src/modules/prisma';
import { ORDER_TABLE_SELECT } from 'src/lib/tables/table-projection';
import { NON_USER_ACTORS } from '../config/order.config';

type AuditEntry = Record<string, unknown>;

/** Which order: by id or by its number (always within the business). */
export type OrderLookup = { id: string } | { orderNumber: string };

/** The approver of a discount or void (online PIN, remote or offline device PIN). */
function approverOf(e: AuditEntry | undefined): string | undefined {
  const d = e?.details as AuditEntry | undefined;
  const v = d?.approvedBy ?? d?.discountApprovedBy;
  return typeof v === 'string' ? v : undefined;
}

function isUserId(v: unknown): v is string {
  return typeof v === 'string' && !(v.toLowerCase() in NON_USER_ACTORS);
}

function actorIds(entries: AuditEntry[]): string[] {
  const ids = entries
    .flatMap((e) => [e?.performedBy, approverOf(e)])
    .filter(isUserId);
  return [...new Set(ids)];
}

async function userNames(
  prisma: PrismaService,
  ids: string[],
): Promise<Map<string, string>> {
  const users = ids.length
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      })
    : [];
  return new Map(users.map((u) => [u.id, u.name]));
}

function namedEntry(e: AuditEntry, names: Map<string, string>) {
  const by = typeof e?.performedBy === 'string' ? e.performedBy : '';
  const fixed = NON_USER_ACTORS[by.toLowerCase()];
  const approver = approverOf(e);
  return {
    ...e,
    ...(approver && {
      details: {
        ...(e.details as AuditEntry),
        approvedByName: names.get(approver) || null,
      },
    }),
    performedByName: fixed ?? (names.get(by) || null),
  };
}

/**
 * BE-ORD-04: give every `auditTrail` entry a display name for its actor, so
 * no client renders a raw user id. Users are looked up by the ids found in
 * this (already tenant-scoped) order only. The approver of a discount or
 * void is named too (OFF-07), never shown as a raw id.
 */
export async function withAuditActorNames<
  T extends { auditTrail: Prisma.JsonValue[] },
>(prisma: PrismaService, order: T): Promise<T> {
  const entries = (order.auditTrail ?? []) as unknown as AuditEntry[];
  const names = await userNames(prisma, actorIds(entries));
  const auditTrail = entries.map((e) => namedEntry(e, names));
  return { ...order, auditTrail: auditTrail as unknown as T['auditTrail'] };
}

/** The order (with table, staff and payments) by id or number, or 404. */
export async function orderDetail(
  prisma: PrismaService,
  businessId: BusinessId,
  lookup: OrderLookup,
) {
  const order = await prisma.order.findFirst({
    where: { ...lookup, businessId, deletedAt: null },
    include: {
      table: { select: ORDER_TABLE_SELECT },
      staff: {
        select: { id: true, name: true, email: true },
      },
      payments: true,
    },
  });
  if (!order) {
    throw new NotFoundException('Order not found');
  }
  return {
    order: presentOrderContact(await withAuditActorNames(prisma, order)),
  };
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { OFFLINE_FLAGS, type OfflineFlag } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  ResolveSyncReviewResponseDto,
  SyncReviewDetailDto,
  SyncReviewItemDto,
  SyncReviewListResponseDto,
} from './dto';

/**
 * Orders › Offline review (OFF-04, offline-write-brief §4.8, §12.4,
 * BE-OFF-09): the orders the offline sync committed with flags (re-priced,
 * sold while 86'd, cash over the bill, late cash, over the plan, a broken
 * chain, a suspect clock, …), the devices' chain state and the commands a
 * device couldn't get through (stuck). A manager acknowledges the flags; a
 * flag a later command adds re-opens the order.
 *
 * Every query is scoped by `restaurantId`. Names come from this business's
 * members and devices only, so an id from another tenant resolves to nothing.
 * Customer data is never read: the queue is about the sale, not the guest.
 */

const DAY_MS = 86_400_000;
const MAX_DAYS = 30;
/** Flagged orders scanned per request (newest first). */
const SCAN_LIMIT = 1_000;
/** Items answered per request. */
const PAGE_LIMIT = 200;
/** A command is stuck from its third server failure (§3.7). */
const STUCK_ATTEMPTS = 3;

const KNOWN_FLAGS = new Set<string>(OFFLINE_FLAGS);
const flagsOf = (v: readonly string[] | null | undefined): OfflineFlag[] =>
  [...new Set((v ?? []).filter((f) => KNOWN_FLAGS.has(f)))].sort() as OfflineFlag[];

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/** Numbers only from an audit row's `notes` (prices and counts, never text). */
export function reviewFigures(notes: unknown): Record<string, number> | undefined {
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return undefined;
  const out: Record<string, number> = {};
  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (Object.keys(out).length >= 12) return;
      if (!/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(k)) continue;
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.round(v * 100) / 100;
      else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1) {
        walk(v as Record<string, unknown>, key, depth + 1);
      }
    }
  };
  walk(notes as Record<string, unknown>, '', 0);
  return Object.keys(out).length ? out : undefined;
}

@Injectable()
export class SyncReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    businessId: string,
    query: { status?: 'open' | 'resolved'; days?: number },
    now: Date = new Date(),
  ): Promise<SyncReviewListResponseDto> {
    const status = query.status ?? 'open';
    const days = Math.min(Math.max(Math.trunc(query.days ?? MAX_DAYS), 1), MAX_DAYS);
    const since = new Date(now.getTime() - days * DAY_MS);

    const rows = await this.prisma.order.findMany({
      where: {
        restaurantId: businessId,
        deletedAt: null,
        createdAt: { gte: since },
        NOT: { offlineFlags: { isEmpty: true } },
      },
      select: {
        id: true,
        orderNumber: true,
        dailyNumber: true,
        offlineRef: true,
        callLabel: true,
        status: true,
        paymentStatus: true,
        pricing: true,
        balanceDue: true,
        clientCapturedAt: true,
        createdAt: true,
        offlineDeviceId: true,
        offlineFlags: true,
        offlineReviewedFlags: true,
        offlineReviewedAt: true,
        offlineReviewedBy: true,
      },
      orderBy: { createdAt: 'desc' },
      take: SCAN_LIMIT,
    });

    // A flag raised again after the manager acknowledged it (a second
    // re-price, another over-payment) re-opens the order: the commands that
    // flagged it since `offlineReviewedAt` say so in their audit rows.
    const reviewedRows = rows.filter((r) => r.offlineReviewedAt);
    const since2 = reviewedRows.reduce<Date | null>(
      (min, r) => (!min || r.offlineReviewedAt! < min ? r.offlineReviewedAt! : min),
      null,
    );
    const later = since2
      ? await this.prisma.auditLog.findMany({
          where: {
            restaurantId: businessId,
            action: 'sync.command_applied',
            resource: 'order',
            resourceId: { in: reviewedRows.map((r) => r.id) },
            createdAt: { gt: since2 },
          },
          select: { resourceId: true, createdAt: true, details: true },
          take: 5_000,
        })
      : [];
    const raisedAgain = new Map<string, Set<OfflineFlag>>();
    const reviewedAt = new Map(reviewedRows.map((r) => [r.id, r.offlineReviewedAt!]));
    for (const a of later) {
      const at = a.resourceId ? reviewedAt.get(a.resourceId) : undefined;
      if (!a.resourceId || !at || a.createdAt <= at) continue;
      const d = a.details as Record<string, unknown> | null;
      const flags = flagsOf(Array.isArray(d?.flags) ? (d.flags as string[]) : []);
      if (!flags.length) continue;
      const set = raisedAgain.get(a.resourceId) ?? new Set<OfflineFlag>();
      for (const f of flags) set.add(f);
      raisedAgain.set(a.resourceId, set);
    }

    const withOpen = rows.map((r) => {
      const flags = flagsOf(r.offlineFlags);
      const reviewed = new Set(r.offlineReviewedFlags ?? []);
      const again = raisedAgain.get(r.id) ?? new Set<OfflineFlag>();
      return {
        row: r,
        flags,
        open: flags.filter((f) => !reviewed.has(f) || again.has(f)),
      };
    });
    const openCount = withOpen.filter((r) => r.open.length > 0).length;
    const picked = withOpen
      .filter((r) => (status === 'open' ? r.open.length > 0 : r.open.length === 0))
      .slice(0, PAGE_LIMIT);
    const orderIds = picked.map((p) => p.row.id);

    const [commands, audits, devices, syncStates, failures] = await Promise.all([
      orderIds.length
        ? this.prisma.syncCommand.findMany({
            where: { restaurantId: businessId, orderId: { in: orderIds } },
            select: {
              orderId: true,
              kind: true,
              deviceId: true,
              actorUserId: true,
              capturedAt: true,
            },
            orderBy: { capturedAt: 'asc' },
          })
        : [],
      orderIds.length
        ? this.prisma.auditLog.findMany({
            where: {
              restaurantId: businessId,
              action: 'sync.command_applied',
              resource: 'order',
              resourceId: { in: orderIds },
            },
            select: { resourceId: true, details: true },
            orderBy: { createdAt: 'asc' },
            take: 2_000,
          })
        : [],
      this.prisma.device.findMany({
        where: {
          OR: [
            { restaurantId: businessId, kind: 'shared' },
            // OFF-04b: an owner's or manager's own device that was granted
            // offline selling here (its grants are scoped to this business).
            {
              kind: 'personal',
              offlineGrants: { some: { restaurantId: businessId } },
            },
          ],
        },
        select: {
          id: true,
          name: true,
          kind: true,
          lastSeenAt: true,
          revokedAt: true,
        },
      }),
      this.prisma.deviceSyncState.findMany({
        where: { restaurantId: businessId },
        select: { deviceId: true, lastSeq: true, chainBrokenAt: true, updatedAt: true },
      }),
      this.prisma.syncCommandFailure.findMany({
        where: { restaurantId: businessId, attempts: { gte: STUCK_ATTEMPTS } },
        select: {
          commandId: true,
          deviceId: true,
          kind: true,
          attempts: true,
          lastAt: true,
        },
        orderBy: { lastAt: 'desc' },
        take: 100,
      }),
    ]);

    const deviceName = new Map(devices.map((d) => [d.id, d.name]));
    // Who captured the order: its create command, else the first command on it.
    const creator = new Map<
      string,
      { deviceId: string; actorUserId: string; create: boolean }
    >();
    for (const c of commands) {
      if (!c.orderId) continue;
      const known = creator.get(c.orderId);
      const create = c.kind === 'order.create';
      if (!known || (create && !known.create)) {
        creator.set(c.orderId, { deviceId: c.deviceId, actorUserId: c.actorUserId, create });
      }
    }
    const userIds = new Set<string>();
    for (const p of picked) {
      const by = creator.get(p.row.id)?.actorUserId;
      if (by) userIds.add(by);
      if (p.row.offlineReviewedBy) userIds.add(p.row.offlineReviewedBy);
    }
    const members = userIds.size
      ? await this.prisma.businessUser.findMany({
          where: { restaurantId: businessId, userId: { in: [...userIds] } },
          select: { userId: true, user: { select: { name: true } } },
        })
      : [];
    const memberName = new Map(members.map((m) => [m.userId, m.user?.name ?? null]));

    const details = new Map<string, SyncReviewDetailDto[]>();
    for (const a of audits) {
      const d = a.details as Record<string, unknown> | null;
      const flags = flagsOf(Array.isArray(d?.flags) ? (d.flags as string[]) : []);
      if (!a.resourceId || flags.length === 0) continue;
      const list = details.get(a.resourceId) ?? [];
      if (list.length >= 20) continue;
      const figures = reviewFigures(d?.notes);
      list.push({
        kind: typeof d?.kind === 'string' ? d.kind.slice(0, 40) : 'unknown',
        capturedAt: typeof d?.capturedAt === 'string' ? d.capturedAt : '',
        flags,
        ...(figures && { figures }),
      });
      details.set(a.resourceId, list);
    }

    const items: SyncReviewItemDto[] = picked.map(({ row, flags, open }) => {
      const made = creator.get(row.id);
      const deviceId = row.offlineDeviceId ?? made?.deviceId ?? null;
      return {
        orderId: row.id,
        orderNumber: row.orderNumber,
        dailyNumber: row.dailyNumber ?? null,
        offlineRef: row.offlineRef ?? null,
        callLabel: row.callLabel ?? null,
        status: row.status,
        paymentStatus: row.paymentStatus,
        total: num((row.pricing as { total?: unknown } | null)?.total),
        balanceDue: num(row.balanceDue),
        capturedAt: row.clientCapturedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        deviceId,
        deviceName: deviceId ? (deviceName.get(deviceId) ?? null) : null,
        actorName: made ? (memberName.get(made.actorUserId) ?? null) : null,
        openFlags: open,
        flags,
        reviewedAt: row.offlineReviewedAt?.toISOString() ?? null,
        reviewedByName: row.offlineReviewedBy
          ? (memberName.get(row.offlineReviewedBy) ?? null)
          : null,
        details: details.get(row.id) ?? [],
      };
    });

    const stateOf = new Map(syncStates.map((s) => [s.deviceId, s]));
    return {
      items,
      open: openCount,
      devices: devices
        // A personal device is listed only once it synced here (OFF-04b).
        .filter(
          (d) =>
            (!d.revokedAt || stateOf.has(d.id)) &&
            (d.kind !== 'personal' || stateOf.has(d.id)),
        )
        .map((d) => {
          const s = stateOf.get(d.id);
          return {
            deviceId: d.id,
            name: d.name,
            // A personal device's last use is account-wide (other
            // businesses too): this business sees only its own last sync.
            lastSeenAt:
              d.kind === 'personal'
                ? null
                : (d.lastSeenAt?.toISOString() ?? null),
            lastSeq: s?.lastSeq ?? null,
            chainBrokenAt: s?.chainBrokenAt?.toISOString() ?? null,
            lastSyncAt: s?.updatedAt?.toISOString() ?? null,
          };
        }),
      stuck: failures.map((f) => ({
        commandId: f.commandId,
        deviceId: f.deviceId,
        deviceName: deviceName.get(f.deviceId) ?? null,
        kind: f.kind,
        attempts: f.attempts,
        lastAt: f.lastAt.toISOString(),
      })),
    };
  }

  /**
   * Acknowledge flags on one order. Only flags the order carries are kept
   * (the list is merged, never shrunk); audited with the manager's id. An
   * order of another business, or one with no offline flags, is a 404.
   */
  async resolve(
    businessId: string,
    orderId: string,
    flags: readonly string[],
    userId: string,
    ctx: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<ResolveSyncReviewResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, restaurantId: businessId, deletedAt: null },
        select: { id: true, offlineFlags: true, offlineReviewedFlags: true },
      });
      const carried = flagsOf(order?.offlineFlags);
      if (!order || carried.length === 0) {
        throw new NotFoundException({
          code: 'OFFLINE_REVIEW_NOT_FOUND',
          message: 'This order has nothing to review.',
        });
      }
      const asked = new Set(flags);
      const acknowledged = carried.filter((f) => asked.has(f));
      if (acknowledged.length === 0) {
        // Nothing the order carries: no write, no audit row.
        const reviewed = flagsOf(order.offlineReviewedFlags);
        return {
          orderId: order.id,
          reviewedFlags: reviewed,
          openFlags: carried.filter((f) => !reviewed.includes(f)),
          reviewedAt: new Date().toISOString(),
        };
      }
      const at = new Date();
      // Merged in SQL, so two managers acknowledging different flags at once
      // both count (a read-merge-write at READ COMMITTED would drop one).
      // `offline_reviewed_at` moves: a flag raised again after it re-opens
      // the order (see `list`).
      const updated = await tx.$queryRaw<{ offline_reviewed_flags: string[] }[]>`
        UPDATE "orders"
        SET "offline_reviewed_flags" = (
              SELECT COALESCE(array_agg(DISTINCT f ORDER BY f), ARRAY[]::text[])
              FROM unnest("offline_reviewed_flags" || ${acknowledged}::text[]) AS f
            ),
            "offline_reviewed_at" = ${at},
            "offline_reviewed_by" = ${userId}
        WHERE "id" = ${order.id} AND "restaurant_id" = ${businessId}
        RETURNING "offline_reviewed_flags"
      `;
      const reviewed = flagsOf(updated[0]?.offline_reviewed_flags ?? acknowledged);
      const added = acknowledged.filter((f) => !(order.offlineReviewedFlags ?? []).includes(f));
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'sync.review_resolved',
          resource: 'order',
          resourceId: order.id,
          details: { flags: acknowledged, newly: added },
          ...(ctx.ipAddress && { ipAddress: ctx.ipAddress }),
          ...(ctx.userAgent && { userAgent: ctx.userAgent }),
        },
      });
      return {
        orderId: order.id,
        reviewedFlags: reviewed,
        openFlags: carried.filter((f) => !reviewed.includes(f)),
        reviewedAt: at.toISOString(),
      };
    });
  }
}

import type { Prisma } from '@prisma/client';
import type {
  OfflineApproval,
  OfflineCaps,
  OfflineCommandFields,
  OfflineCommandKind,
  OfflineFlag,
  OfflineGrantClaims,
  OfflineGrantStaff,
} from '@ocopus/domain';

/**
 * What a service method needs to know when it applies an offline command
 * (OFF-03a, offline-write-brief §3.6 step 5). The sync endpoint builds it
 * from a verified command; nothing in it ever comes from a plain HTTP body.
 *
 * The method does its normal work with the extra rules the sync path allows
 * (client-minted ids, price-book pricing, commit-and-flag instead of refuse)
 * and calls {@link OfflineContext.commit} **inside its own transaction**, so
 * the `sync_commands` row that makes the command exactly-once commits or
 * rolls back with the effect (CLAUDE.md money-path rule).
 */
export interface OfflineContext {
  commandId: string;
  kind: OfflineCommandKind;
  deviceId: string;
  /** LAN-01: the hub that relayed it (`via`); absent when sent directly. */
  viaDeviceId?: string;
  seq: number;
  /** SHA-256 hex of the command's signing input. */
  hash: string;
  prevHash: string;
  capturedAt: Date;
  /** The cited grant id, or `'online'`. */
  grantId: string;
  /** Captured while online: online rules apply (no grant caps). */
  online: boolean;
  /** The person who captured it, as the server resolved them. */
  actor: { userId: string; name: string; role: string };
  /** Their grant entry (offline only). */
  grantStaff?: OfflineGrantStaff;
  /** The grant's signed claims and issue time (offline only). */
  grant?: { claims: OfflineGrantClaims; issuedAt: Date; expiresAt: Date };
  menuRevision: number;
  fields: OfflineCommandFields;
  approval?: OfflineApproval;
  /**
   * The approver when `approval` checked out at replay (a MANAGER+ member at
   * capture, in the cited grant with `approveOffline`). Absent = no usable
   * approval: the actor's own caps apply.
   */
  approver?: { userId: string; caps: OfflineCaps };
  /**
   * OFF-07: `approval` named someone in the grant who may approve but who was
   * no longer a manager (or member) at capture: an honest device that had not
   * heard yet. A void after the KOT or a cancel the device already made then
   * stands, flagged; any other refused approval leaves those refused.
   */
  approvalStale?: boolean;
  /** Flags for the review queue, added by the service as it applies. */
  flags: Set<OfflineFlag>;
  /** Details for the audit row (both figures of a re-price, …). */
  notes: Record<string, unknown>;
  /** The command was already in effect (a void of a cancelled line…): `replayed`. */
  noop: boolean;
  /** A per-device, per-grant cap this command counts against. */
  cap?: { bucket: OfflineCapBucket; amount: number };
  /**
   * ORD-3: the takings of an offline instant sale whose row's cap columns
   * already hold its discount above STAFF: stored in `result.takings` and
   * counted in the `cash` bucket by {@link offlineCapUsed}.
   */
  takings?: number;
  /**
   * OFF-06: what the till typed for an offline card or UPI payment, already
   * checked (`offlineTenderDetailsError`): the card's last 4 and approval
   * code, a UPI reference. Never more card data.
   */
  tender?: { cardLast4?: string; approvalCode?: string; upiReference?: string };
  /**
   * OFF-06 (§4.1 fallback): run inside the payment's transaction, after the
   * order is locked and before the payment is applied (the write-off of a
   * bill re-priced up that the device saw paid in full).
   */
  beforePayment?: (tx: Prisma.TransactionClient) => Promise<void>;
  /**
   * OFF-06 (§4.1): per submitted line, the price-book unit price the device
   * charged when the server charges more (`priceLinesForSync.underCharged`).
   */
  underCharged?: Map<number, number>;
  /** Set once committed: what was stored and is answered. */
  result?: OfflineCommandResult;
  commit(
    tx: Prisma.TransactionClient,
    refs: { orderId?: string | null; paymentId?: string | null },
  ): Promise<OfflineCommandResult>;
}

/**
 * `cash` is the offline takings bucket: cash + card terminal + UPI (OFF-06,
 * brief §8.1 `cashPerPeriod`); the name predates card and UPI offline.
 */
export type OfflineCapBucket = 'cash' | 'discount_above_staff';

/** What a finished command answers (stored in `sync_commands.result`). */
export interface OfflineCommandResult {
  outcome: 'applied' | 'applied_with_flags' | 'replayed';
  refs: {
    orderId?: string;
    orderNumber?: string;
    dailyNumber?: number;
    paymentId?: string;
    invoiceNumber?: string;
  };
  server?: {
    total: number;
    balanceDue: number;
    paymentStatus: string;
    status: string;
  };
  flags: OfflineFlag[];
  /** ORD-3: offline takings counted in the `cash` bucket (see `takings`). */
  takings?: number;
}

export interface OfflineContextInit {
  businessId: string;
  commandId: string;
  kind: OfflineCommandKind;
  deviceId: string;
  viaDeviceId?: string;
  seq: number;
  hash: string;
  prevHash: string;
  capturedAt: Date;
  grantId: string;
  online: boolean;
  actor: { userId: string; name: string; role: string };
  grantStaff?: OfflineGrantStaff;
  grant?: { claims: OfflineGrantClaims; issuedAt: Date; expiresAt: Date };
  menuRevision: number;
  fields: OfflineCommandFields;
  approval?: OfflineApproval;
  approver?: { userId: string; caps: OfflineCaps };
  approvalStale?: boolean;
  /** Flags the sync layer already knows (chain_broken, clock_suspect). */
  flags?: OfflineFlag[];
}

/**
 * How much of a per-device cap this offline period already used: the sum of
 * the amounts of commands this device recorded under the same grant (the
 * grant in force during an outage is the offline period, §8.1, §9).
 */
export async function offlineCapUsed(
  db: {
    syncCommand: Pick<
      Prisma.TransactionClient['syncCommand'],
      'aggregate' | 'findMany'
    >;
  },
  businessId: string,
  ctx: Pick<OfflineContext, 'deviceId' | 'grantId'>,
  bucket: OfflineCapBucket,
): Promise<number> {
  const where = {
    businessId,
    deviceId: ctx.deviceId,
    grantId: ctx.grantId,
  };
  const agg = await db.syncCommand.aggregate({
    where: { ...where, capBucket: bucket },
    _sum: { capAmount: true },
  });
  const counted = Number(agg._sum.capAmount ?? 0);
  if (bucket !== 'cash') return counted;
  // ORD-3: instant sales whose row holds a discount cap carry their takings
  // in `result.takings` (one offline period: a handful of rows).
  const discounted = await db.syncCommand.findMany({
    where: {
      ...where,
      capBucket: 'discount_above_staff',
      kind: 'order.create',
    },
    select: { result: true },
  });
  const takings = discounted.reduce(
    (sum, r) => sum + num((r.result as { takings?: unknown } | null)?.takings),
    0,
  );
  return Math.round((counted + takings) * 100) / 100;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Build the context. `commit` writes, in the caller's transaction: the
 * order's offline flags (merged, never removed), the `sync_commands` row
 * (its primary key is the exactly-once guard: a concurrent duplicate fails
 * the insert and rolls the whole effect back) and one audit row with the
 * capture facts (§13.5). Every write is scoped by `businessId`.
 */
export function createOfflineContext(init: OfflineContextInit): OfflineContext {
  const ctx: OfflineContext = {
    commandId: init.commandId,
    kind: init.kind,
    deviceId: init.deviceId,
    ...(init.viaDeviceId && { viaDeviceId: init.viaDeviceId }),
    seq: init.seq,
    hash: init.hash,
    prevHash: init.prevHash,
    capturedAt: init.capturedAt,
    grantId: init.grantId,
    online: init.online,
    actor: init.actor,
    ...(init.grantStaff && { grantStaff: init.grantStaff }),
    ...(init.grant && { grant: init.grant }),
    menuRevision: init.menuRevision,
    fields: init.fields,
    ...(init.approval && { approval: init.approval }),
    ...(init.approver && { approver: init.approver }),
    ...(init.approvalStale && { approvalStale: true }),
    flags: new Set(init.flags ?? []),
    notes: {},
    noop: false,
    async commit(tx, refs) {
      if (ctx.result) {
        throw new Error('Offline command committed twice');
      }
      const businessId = init.businessId;
      const orderId = refs.orderId ?? null;
      const flags = [...ctx.flags].sort();
      if (orderId && flags.length > 0) {
        await tx.$executeRaw`
          UPDATE "orders"
          SET "offline_flags" = (
            SELECT COALESCE(array_agg(DISTINCT f ORDER BY f), ARRAY[]::text[])
            FROM unnest("offline_flags" || ${flags}::text[]) AS f
          )
          WHERE "id" = ${orderId} AND "business_id" = ${businessId}
        `;
      }
      const order = orderId
        ? await tx.order.findFirst({
            where: { id: orderId, businessId },
            select: {
              id: true,
              orderNumber: true,
              dailyNumber: true,
              invoiceNumber: true,
              pricing: true,
              balanceDue: true,
              paymentStatus: true,
              status: true,
            },
          })
        : null;
      const outcome: OfflineCommandResult['outcome'] = ctx.noop
        ? 'replayed'
        : flags.length > 0
          ? 'applied_with_flags'
          : 'applied';
      const result: OfflineCommandResult = {
        outcome,
        refs: {
          ...(order && {
            orderId: order.id,
            orderNumber: order.orderNumber,
            ...(order.dailyNumber != null && {
              dailyNumber: order.dailyNumber,
            }),
            ...(order.invoiceNumber && { invoiceNumber: order.invoiceNumber }),
          }),
          ...(refs.paymentId && { paymentId: refs.paymentId }),
        },
        ...(order && {
          server: {
            total: num((order.pricing as { total?: unknown } | null)?.total),
            balanceDue: num(order.balanceDue),
            paymentStatus: order.paymentStatus,
            status: order.status,
          },
        }),
        flags,
        ...(ctx.takings !== undefined && { takings: ctx.takings }),
      };
      await tx.syncCommand.create({
        data: {
          businessId,
          commandId: ctx.commandId,
          deviceId: ctx.deviceId,
          seq: ctx.seq,
          hash: ctx.hash,
          prevHash: ctx.prevHash,
          kind: ctx.kind,
          grantId: ctx.grantId,
          actorUserId: ctx.actor.userId,
          outcome,
          orderId,
          ...(ctx.cap && {
            capBucket: ctx.cap.bucket,
            capAmount: ctx.cap.amount,
          }),
          result: result as unknown as Prisma.InputJsonValue,
          capturedAt: ctx.capturedAt,
          ...(ctx.viaDeviceId && { viaDeviceId: ctx.viaDeviceId }),
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: ctx.actor.userId,
          action: 'sync.command_applied',
          resource: orderId ? 'order' : 'device',
          resourceId: orderId ?? ctx.deviceId,
          details: {
            source: ctx.online ? 'online' : 'offline',
            kind: ctx.kind,
            commandId: ctx.commandId,
            deviceId: ctx.deviceId,
            ...(ctx.viaDeviceId && { via: ctx.viaDeviceId }),
            seq: ctx.seq,
            grantId: ctx.grantId,
            capturedAt: ctx.capturedAt.toISOString(),
            outcome,
            ...(flags.length > 0 && { flags }),
            // Only an approver the server verified (in the grant, MANAGER+,
            // active at capture); a claim it refused is kept apart.
            ...(ctx.approver && {
              approval: 'offline_device_pin',
              approvedBy: ctx.approver.userId,
            }),
            ...(ctx.approval &&
              !ctx.approver && {
                approvalRefused: true,
              }),
            ...(Object.keys(ctx.notes).length > 0 && { notes: ctx.notes }),
          } as Prisma.InputJsonValue,
        },
      });
      ctx.result = result;
      return result;
    },
  };
  return ctx;
}

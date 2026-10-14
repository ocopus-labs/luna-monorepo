import { Prisma } from '@prisma/client';
import {
  CHANGE_CURSOR_ZERO,
  encodeChangeCursor,
  type ChangeEntity,
  type ChangeOp,
} from '@ocopus/domain';

/**
 * The POS change log (OFF-02a, offline-write-brief §5.2–5.3).
 *
 * Writes: row entities (orders, tables, floor areas, stock states, members,
 * settings sections) are recorded by AFTER triggers in the database
 * (migration `20261116100000_change_feed`), so every writer — payments,
 * settlement, QR, cron expiry — records them in its own transaction without
 * knowing about the feed. Logical entities without a row of their own (the
 * menu revision) call {@link recordChange} inside the writing transaction.
 *
 * Reads: {@link readChanges} orders by (xid, id) and returns only rows of
 * transactions older than the reader's snapshot xmin. Any transaction that
 * commits later has an xid >= that xmin, so it sorts after every row already
 * returned, and a lower-id row that commits after a higher-id one is never
 * skipped (the commit-order problem of a plain `id > cursor` read).
 */

type RawClient = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;

export interface ChangeRecord {
  restaurantId: string;
  entity: ChangeEntity;
  entityId: string;
  op: ChangeOp;
  version: number | bigint;
}

/**
 * Record a change. Call it with the transaction client of the write it
 * describes, so the row commits (or rolls back) with that write.
 */
export async function recordChange(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  change: ChangeRecord,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (${change.restaurantId}, ${change.entity}, ${change.entityId}, ${change.op}, ${BigInt(change.version)})
  `;
}

export interface ChangeRow {
  id: bigint;
  xid: string;
  entity: ChangeEntity;
  entityId: string;
  op: ChangeOp;
  version: bigint;
}

interface RawChangeRow {
  id: bigint;
  xid: string;
  entity: string;
  entity_id: string;
  op: string;
  version: bigint;
}

/**
 * Up to `limit` committed changes of one business after `(xid, id)`, in
 * (xid, id) order, plus the snapshot xmin of the read (the safe head).
 * Tenant-scoped: `restaurant_id` is always the authorised business.
 */
export async function readChanges(
  db: RawClient,
  restaurantId: string,
  after: { xid: string; id: string },
  limit: number,
): Promise<{ rows: ChangeRow[]; xmin: string }> {
  // One statement, so the rows and the xmin come from the same snapshot.
  const raw = await db.$queryRaw<(RawChangeRow & { xmin: string })[]>`
    WITH snap AS (SELECT pg_snapshot_xmin(pg_current_snapshot()) AS xmin)
    SELECT c."id", c."xid"::text AS "xid", c."entity", c."entity_id", c."op",
           c."version", snap.xmin::text AS "xmin"
    FROM snap
    LEFT JOIN LATERAL (
      SELECT * FROM "change_log"
      WHERE "restaurant_id" = ${restaurantId}
        AND ("xid", "id") > (${after.xid}::xid8, ${after.id}::bigint)
        AND "xid" < snap.xmin
      ORDER BY "xid", "id"
      LIMIT ${limit}
    ) c ON TRUE
  `;
  const xmin = raw[0]?.xmin ?? '0';
  const rows = raw
    .filter((r) => r.id !== null && r.id !== undefined)
    .map((r) => ({
      id: BigInt(r.id),
      xid: r.xid,
      entity: r.entity as ChangeEntity,
      entityId: r.entity_id,
      op: r.op as ChangeOp,
      version: BigInt(r.version),
    }));
  return { rows, xmin };
}

/**
 * The feed's head for a device that has just (re)fetched every family: the
 * reader's snapshot xmin. Every transaction that commits later sorts after it.
 */
export async function headCursor(db: RawClient): Promise<string> {
  const [row] = await db.$queryRaw<{ xmin: string }[]>`
    SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS "xmin"
  `;
  return encodeChangeCursor(row?.xmin ?? '0', 0);
}

/**
 * The oldest cursor still served: the newest row the retention job deleted.
 * A cursor below it may have missed rows (410). Zero before the first prune.
 */
export async function minCursor(db: RawClient): Promise<string> {
  const [row] = await db.$queryRaw<{ xid: string; row_id: bigint }[]>`
    SELECT "xid"::text AS "xid", "row_id" FROM "change_log_watermark" WHERE "id" = 1
  `;
  return row ? encodeChangeCursor(row.xid, row.row_id) : CHANGE_CURSOR_ZERO;
}

/**
 * Delete up to `batch` rows written before `cutoff`, moving the watermark to
 * the newest deleted (xid, id) in the same statement (so a cursor that could
 * have missed a deleted row is refused from the moment it is gone). Returns
 * how many rows went. Platform-wide by design: retention is not a tenant
 * request and touches nothing but expired feed rows.
 */
export async function pruneChangeLog(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  cutoff: Date,
  batch: number,
): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    WITH victims AS (
      SELECT "id" FROM "change_log" WHERE "created_at" < ${cutoff} LIMIT ${batch}
    ),
    gone AS (
      DELETE FROM "change_log" c USING victims v WHERE c."id" = v."id"
      RETURNING c."xid", c."id"
    ),
    top AS (
      SELECT "xid", "id" FROM gone ORDER BY "xid" DESC, "id" DESC LIMIT 1
    ),
    mark AS (
      INSERT INTO "change_log_watermark" ("id", "xid", "row_id", "pruned_at")
      SELECT 1, "xid", "id", now() FROM top
      ON CONFLICT ("id") DO UPDATE
        SET "xid" = EXCLUDED."xid", "row_id" = EXCLUDED."row_id", "pruned_at" = EXCLUDED."pruned_at"
        WHERE ("change_log_watermark"."xid", "change_log_watermark"."row_id")
            < (EXCLUDED."xid", EXCLUDED."row_id")
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM gone)::int AS "n"
  `;
  return row?.n ?? 0;
}

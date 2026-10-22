import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * CX8 backfill: the visit ratings guests sent from the tracker before
 * `business_reviews` existed (`orders.feedback` JSON `{ rating, comment,
 * submittedAt }`) become `business_reviews` rows: `source = 'backfill'`,
 * **private** (the guest never chose to publish), the guest's account when
 * the order was linked to one, the time they sent it.
 *
 * A move, not a copy: in the same statement each copied order's
 * `orders.feedback` is cleared, so a re-run can't bring back a review the
 * guest later deleted or retention removed (pii-boundary audit). Idempotent
 * and resumable: an order that already has a review is skipped (`NOT EXISTS`
 * + `ON CONFLICT (order_id) DO NOTHING`), rows go in batches of short
 * statements, and an interrupted run is simply started again. A rating that
 * isn't a whole number from 1 to 5 is left alone (its JSON stays). Raw SQL
 * so `updated_at` on orders is not bumped. Platform-wide by design: a
 * one-off data move, never a tenant request. Returns counts only.
 */
export interface ReviewBackfillResult {
  /** Orders with feedback and no review yet, before the run. */
  due: number;
  inserted: number;
  batches: number;
  dryRun: boolean;
}

type Db = Pick<PrismaService, '$executeRaw' | '$queryRaw'>;

const DUE = Prisma.sql`o."deleted_at" IS NULL
  AND o."feedback" IS NOT NULL
  AND jsonb_typeof(o."feedback") = 'object'
  AND (o."feedback"->>'rating') IN ('1', '2', '3', '4', '5')
  AND NOT EXISTS (SELECT 1 FROM "business_reviews" b WHERE b."order_id" = o."id")`;

export async function backfillBusinessReviews(
  db: Db,
  opts: { batchSize?: number; maxBatches?: number; dryRun?: boolean } = {},
): Promise<ReviewBackfillResult> {
  const batchSize = Math.max(1, Math.min(opts.batchSize ?? 500, 5000));
  const maxBatches = Math.max(1, opts.maxBatches ?? 10_000);
  const dryRun = !!opts.dryRun;
  const rows = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "orders" o WHERE ${DUE}`;
  const due = Number(rows[0]?.n ?? 0);
  if (dryRun || due === 0) return { due, inserted: 0, batches: 0, dryRun };

  let inserted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    // One statement: insert the reviews, then clear the JSON they came from
    // (a move, not a copy), so a later run, or a guest who deletes the
    // review, can never bring the old words back.
    const n = await db.$executeRaw`
      WITH moved AS (
        INSERT INTO "business_reviews" (
          "id", "restaurant_id", "order_id", "end_customer_id", "rating", "text",
          "visibility", "source", "created_at", "updated_at")
        SELECT gen_random_uuid()::text, o."restaurant_id", o."id", c."end_customer_id",
          (o."feedback"->>'rating')::int,
          NULLIF(btrim(left(o."feedback"->>'comment', 1000)), ''),
          'private', 'backfill',
          CASE WHEN (o."feedback"->>'submittedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}'
            THEN ((o."feedback"->>'submittedAt')::timestamptz AT TIME ZONE 'UTC')
            ELSE o."updated_at" END,
          CURRENT_TIMESTAMP
        FROM "orders" o
        LEFT JOIN "customers" c
          ON c."id" = o."customer_id" AND c."restaurant_id" = o."restaurant_id"
        WHERE ${DUE}
        ORDER BY o."id"
        LIMIT ${batchSize}
        ON CONFLICT ("order_id") DO NOTHING
        RETURNING "order_id", "restaurant_id")
      UPDATE "orders" o SET "feedback" = NULL
      FROM moved m
      WHERE o."id" = m."order_id" AND o."restaurant_id" = m."restaurant_id"`;
    batches++;
    inserted += n;
    if (n < batchSize) break;
  }
  return { due, inserted, batches, dryRun };
}

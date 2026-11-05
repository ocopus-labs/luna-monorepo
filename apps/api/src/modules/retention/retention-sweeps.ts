import { Prisma } from '@prisma/client';
import {
  CATALOG_JSON_DROP_MIGRATION,
  RETENTION,
  TEAM_MEMBER_REMOVED,
} from '@ocopus/domain';
import {
  CONTACT_ONLY_KEYS_SQL,
  GUEST_COPY_KEYS_SQL,
  invoiceTermCutoff,
  statutoryInvoiceSql,
  utcTimestamp,
} from 'src/lib/retention';
import type { PrismaService } from 'src/modules/prisma';
import {
  daysBefore,
  type SweepOptions,
  type SweepResult,
} from './retention.config';

/**
 * The table-level retention sweeps (compliance PR-3), one function per row of
 * `RETENTION_POLICY` that a single statement can enforce. Each takes `now`
 * (tests move it) and `SweepOptions`, works in batches of short statements
 * (no long transaction holds a pool connection), is idempotent (a row it
 * already handled no longer matches), and returns counts only.
 *
 * Raw SQL on purpose: the redactions must not bump `updated_at` (Prisma's
 * `@updatedAt` is client-side), which time-window checks and the change feed
 * read. Platform-wide by design: retention is a policy over every tenant's
 * expired rows, never a tenant request, and each statement touches only rows
 * past their term.
 */

type Db = Pick<PrismaService, '$executeRaw' | '$queryRaw'>;

interface BatchOutcome {
  due: number;
  affected: number;
  batches: number;
  capped: boolean;
}

/** Count, then (unless a dry run) repeat `step` until it moves less than a batch. */
export async function runBatched(
  opts: SweepOptions,
  count: () => Promise<number>,
  step: (limit: number) => Promise<number>,
): Promise<BatchOutcome> {
  const due = await count();
  if (opts.dryRun || due === 0) {
    return { due, affected: 0, batches: 0, capped: false };
  }
  let affected = 0;
  let batches = 0;
  let last = 0;
  while (batches < opts.maxBatches) {
    last = await step(opts.batchSize);
    batches++;
    affected += last;
    if (last < opts.batchSize) break;
  }
  return {
    due,
    affected,
    batches,
    capped: batches >= opts.maxBatches && last >= opts.batchSize,
  };
}

async function countOf(db: Db, sql: Prisma.Sql): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>(sql);
  return Number(rows[0]?.n ?? 0);
}

const result = (
  sweep: SweepResult['sweep'],
  opts: SweepOptions,
  o: BatchOutcome,
  detail?: Record<string, number>,
): SweepResult => ({
  sweep,
  dryRun: opts.dryRun,
  ...o,
  ...(detail && { detail }),
});

// ── Staff sessions: deleted 30 days after expiry ─────────────────────────

export async function sweepStaffSessions(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.staffSessionDays));
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "session" WHERE "expiresAt" < ${cut}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "session" WHERE "id" IN (
        SELECT "id" FROM "session" WHERE "expiresAt" < ${cut} LIMIT ${limit})`,
  );
  return result('staff-sessions', opts, o);
}

// ── Notification logs: deleted after 90 days ─────────────────────────────

export async function sweepNotificationLogs(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.notificationLogDays));
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "notification_logs" WHERE "created_at" < ${cut}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "notification_logs" WHERE "id" IN (
        SELECT "id" FROM "notification_logs" WHERE "created_at" < ${cut} LIMIT ${limit})`,
  );
  return result('notification-logs', opts, o);
}

// ── Receipt recipients: redacted after 90 days ───────────────────────────

/** What a redacted receipt recipient reads (the column is NOT NULL). */
export const REDACTED = 'REDACTED';

export async function sweepReceiptRecipients(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.receiptRecipientDays));
  const due = Prisma.sql`"created_at" < ${cut} AND "recipient" <> ${REDACTED}`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "receipt_deliveries" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "receipt_deliveries" SET "recipient" = ${REDACTED}
      WHERE "id" IN (SELECT "id" FROM "receipt_deliveries" WHERE ${due} LIMIT ${limit})`,
  );
  return result('receipt-recipients', opts, o);
}

// ── Delivery contact: redacted 90 days after delivery ────────────────────
// (CX5: the rider's point and link are cleared at the end already; the sweep
// also catches any row that ended before that rule.)

export async function sweepDeliveryContacts(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.deliveryContactDays));
  // A finished delivery (delivered, failed or cancelled), timed from the
  // delivery or, when it never arrived, its last change.
  const due = Prisma.sql`"status" IN ('delivered', 'failed', 'cancelled')
    AND COALESCE("delivered_at", "updated_at") < ${cut}
    AND ("customer_phone" <> ${REDACTED} OR "customer_address" <> ${REDACTED}
         OR "customer_name" IS NOT NULL OR "latitude" IS NOT NULL
         OR "longitude" IS NOT NULL OR "notes" IS NOT NULL
         OR "rider_lat" IS NOT NULL OR "rider_token" IS NOT NULL
         OR "failed_reason" IS NOT NULL)`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "deliveries" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "deliveries" SET "customer_phone" = ${REDACTED},
        "customer_address" = ${REDACTED}, "customer_name" = NULL,
        "latitude" = NULL, "longitude" = NULL, "notes" = NULL,
        "rider_lat" = NULL, "rider_lng" = NULL, "rider_located_at" = NULL,
        "rider_token" = NULL, "rider_token_expires_at" = NULL, "failed_reason" = NULL
      WHERE "id" IN (SELECT "id" FROM "deliveries" WHERE ${due} LIMIT ${limit})`,
  );
  // CX5: a delivery that never ended keeps no rider point or link past a
  // day (the link expires after 24 h anyway; the guest view hides a point
  // older than 2 minutes).
  if (!opts.dryRun) {
    await db.$executeRaw`
      UPDATE "deliveries" SET "rider_lat" = NULL, "rider_lng" = NULL,
        "rider_located_at" = NULL
      WHERE "rider_located_at" < ${utcTimestamp(daysBefore(now, 1))}`;
  }
  return result('delivery-contacts', opts, o);
}

// ── Reservation and waitlist contact: redacted 180 days after the date ──

/** The name a booking keeps once its contact details are removed. */
export const RETAINED_GUEST_NAME = 'Guest';

export async function sweepBookingContacts(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cutDate = daysBefore(now, RETENTION.bookingContactDays);
  const cut = utcTimestamp(cutDate);
  // reservation_date is the outlet's YYYY-MM-DD; comparing to the UTC date
  // is at most a day out on a 180-day term.
  const day = cutDate.toISOString().slice(0, 10);
  const shared = Prisma.sql`"customer_phone" IS NOT NULL OR "phone_index" IS NOT NULL
    OR "notes" IS NOT NULL OR "customer_name" <> ${RETAINED_GUEST_NAME}`;
  // CX11: an online booking's staff reason (free text to the guest) and
  // language go too. `end_customer_id` stays: the booking is in the guest's
  // own account history, and their account erasure redacts it.
  const resDue = Prisma.sql`"reservation_date" < ${day} AND (${shared}
    OR "customer_email" IS NOT NULL OR "special_requests" IS NOT NULL
    OR "cancellation_reason" IS NOT NULL OR "locale" IS NOT NULL)`;
  const waitDue = Prisma.sql`COALESCE("seated_at", "joined_at") < ${cut} AND (${shared})`;

  const res = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "reservations" WHERE ${resDue}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "reservations" SET "customer_name" = ${RETAINED_GUEST_NAME},
        "customer_phone" = NULL, "customer_email" = NULL, "phone_index" = NULL,
        "notes" = NULL, "special_requests" = NULL,
        "cancellation_reason" = NULL, "locale" = NULL
      WHERE "id" IN (SELECT "id" FROM "reservations" WHERE ${resDue} LIMIT ${limit})`,
  );
  const wait = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "waitlist_entries" WHERE ${waitDue}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "waitlist_entries" SET "customer_name" = ${RETAINED_GUEST_NAME},
        "customer_phone" = NULL, "phone_index" = NULL, "notes" = NULL
      WHERE "id" IN (SELECT "id" FROM "waitlist_entries" WHERE ${waitDue} LIMIT ${limit})`,
  );
  return result(
    'booking-contacts',
    opts,
    {
      due: res.due + wait.due,
      affected: res.affected + wait.affected,
      batches: res.batches + wait.batches,
      capped: res.capped || wait.capped,
    },
    {
      reservations: res.affected,
      waitlist: wait.affected,
      reservationsDue: res.due,
      waitlistDue: wait.due,
    },
  );
}

// ── Guest contact copies on orders and payments: redacted after 3 years ─

/**
 * An order's (or payment's, through its order) guest copy older than
 * `orderGuestContactDays` loses the phone, email and their indexes. It also
 * loses the name, the address, the delivery address and (payments) the
 * billing address, unless its invoice is statutory (`statutoryInvoiceSql`:
 * ₹50,000+ B2C or a buyer GSTIN) and still inside the invoice term, in which
 * case those stay until the term ends and the next run removes them.
 * Delivery notes always go. Totals, items, tax lines and invoice numbers are
 * never touched.
 */
export async function sweepOrderGuestContacts(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.orderGuestContactDays));
  const statutory = statutoryInvoiceSql(invoiceTermCutoff(now), 'o');

  const orderDue = Prisma.sql`o."created_at" < ${cut}
    AND jsonb_typeof(o."customer_info") = 'object'
    AND (o."customer_info" ?| ${CONTACT_ONLY_KEYS_SQL}
         OR o."delivery_notes" IS NOT NULL
         OR (NOT ${statutory} AND (o."customer_info" ?| ${GUEST_COPY_KEYS_SQL}
                                   OR o."delivery_address" IS NOT NULL)))`;
  const orders = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "orders" o WHERE ${orderDue}`,
      ),
    (limit) => db.$executeRaw`
      WITH due AS (
        SELECT o."id", ${statutory} AS keep FROM "orders" o WHERE ${orderDue} LIMIT ${limit})
      UPDATE "orders" t SET
        "customer_info" = CASE WHEN due.keep
          THEN t."customer_info" - ${CONTACT_ONLY_KEYS_SQL}
          ELSE t."customer_info" - ${GUEST_COPY_KEYS_SQL} END,
        "delivery_address" = CASE WHEN due.keep THEN t."delivery_address" ELSE NULL END,
        "delivery_notes" = NULL
      FROM due WHERE t."id" = due."id"`,
  );

  const paymentDue = Prisma.sql`p."created_at" < ${cut}
    AND jsonb_typeof(p."customer_info") = 'object'
    AND (p."customer_info" ?| ${CONTACT_ONLY_KEYS_SQL}
         OR (NOT ${statutory} AND (p."customer_info" ?| ${GUEST_COPY_KEYS_SQL}
                                   OR p."billing_address" IS NOT NULL)))`;
  const fromPayments = Prisma.sql`"payments" p JOIN "orders" o
    ON o."id" = p."order_id" AND o."business_id" = p."business_id"`;
  const payments = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM ${fromPayments} WHERE ${paymentDue}`,
      ),
    (limit) => db.$executeRaw`
      WITH due AS (
        SELECT p."id", ${statutory} AS keep FROM ${fromPayments} WHERE ${paymentDue} LIMIT ${limit})
      UPDATE "payments" t SET
        "customer_info" = CASE WHEN due.keep
          THEN t."customer_info" - ${CONTACT_ONLY_KEYS_SQL}
          ELSE t."customer_info" - ${GUEST_COPY_KEYS_SQL} END,
        "billing_address" = CASE WHEN due.keep THEN t."billing_address" ELSE NULL END
      FROM due WHERE t."id" = due."id"`,
  );

  return result(
    'order-guest-contacts',
    opts,
    {
      due: orders.due + payments.due,
      affected: orders.affected + payments.affected,
      batches: orders.batches + payments.batches,
      capped: orders.capped || payments.capped,
    },
    {
      orders: orders.affected,
      payments: payments.affected,
      ordersDue: orders.due,
      paymentsDue: payments.due,
    },
  );
}

// ── Daily-summary recipients of departed members: 30 days after leaving ─

export async function sweepDepartedRecipients(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.departedRecipientDays));
  // Departed: no membership of that business other than a removed one, not
  // its owner, and the last removal (or, with no row at all, the recipient's
  // creation) is past the term.
  const due = Prisma.sql`NOT EXISTS (
      SELECT 1 FROM "business_users" bu
      WHERE bu."business_id" = nr."business_id" AND bu."user_id" = nr."user_id"
        AND bu."status" <> ${TEAM_MEMBER_REMOVED})
    AND NOT EXISTS (
      SELECT 1 FROM "businesses" r
      WHERE r."id" = nr."business_id" AND r."owner_id" = nr."user_id")
    AND COALESCE((
      SELECT max(COALESCE(bu."removed_at", bu."deactivated_at", bu."updated_at"))
      FROM "business_users" bu
      WHERE bu."business_id" = nr."business_id" AND bu."user_id" = nr."user_id"
    ), nr."created_at") < ${cut}`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "notification_recipients" nr WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "notification_recipients" WHERE "id" IN (
        SELECT nr."id" FROM "notification_recipients" nr WHERE ${due} LIMIT ${limit})`,
  );
  return result('departed-recipients', opts, o);
}

// ── Consent records: while the account exists, then 3 years ──────────────

export async function sweepConsentRecords(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.consentProofYears * 365));
  // A record of an erased account, 3 years after the erasure; a cookie
  // consent with no account, 3 years after it was given.
  const due = Prisma.sql`(c."user_id" IS NULL AND c."created_at" < ${cut})
    OR EXISTS (SELECT 1 FROM "users" u WHERE u."id" = c."user_id"
               AND u."anonymized_at" IS NOT NULL AND u."anonymized_at" < ${cut})`;
  const records = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "consent_records" c WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "consent_records" WHERE "id" IN (
        SELECT c."id" FROM "consent_records" c WHERE ${due} LIMIT ${limit})`,
  );
  // Assistant agreements of an erased account: erasure deletes them since
  // compliance PR-3; this catches accounts erased before that.
  const agentDue = Prisma.sql`EXISTS (SELECT 1 FROM "users" u WHERE u."id" = a."user_id"
    AND u."anonymized_at" IS NOT NULL)`;
  const agent = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "agent_consents" a WHERE ${agentDue}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "agent_consents" WHERE "id" IN (
        SELECT a."id" FROM "agent_consents" a WHERE ${agentDue} LIMIT ${limit})`,
  );
  return result(
    'consent-records',
    opts,
    {
      due: records.due + agent.due,
      affected: records.affected + agent.affected,
      batches: records.batches + agent.batches,
      capped: records.capped || agent.capped,
    },
    { consentRecords: records.affected, agentConsents: agent.affected },
  );
}

// ── Audit logs: kept ≥ 1 year, purged after 2 unless on legal hold ──────

/**
 * Deletes, per business, the sealed prefix of its audit chain older than
 * `auditPurgeDays`, through `audit_chain_purge` (compliance PR-6): the only
 * sanctioned delete. It removes whole sealed segments from the start of the
 * chain and moves the chain head's anchor, so `audit_chain_verify` still
 * passes on what remains; the append-only trigger refuses any row inside the
 * one-year term, failing that business's purge rather than leaving a hole.
 * A business with `legal_hold_until` in the future is skipped.
 */
export async function sweepAuditLogs(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  if (RETENTION.auditPurgeDays < RETENTION.auditMinDays) {
    throw new Error('auditPurgeDays is inside the audit minimum term');
  }
  const cutDate = daysBefore(now, RETENTION.auditPurgeDays);
  const cut = utcTimestamp(cutDate);
  const nowTs = utcTimestamp(now);
  const businesses = await db.$queryRaw<{ id: string; n: number }[]>`
    SELECT a."business_id" AS id, count(*)::int AS n
    FROM "audit_logs" a JOIN "businesses" r ON r."id" = a."business_id"
    WHERE a."created_at" < ${cut} AND a."chain_seq" IS NOT NULL
      AND (r."legal_hold_until" IS NULL OR r."legal_hold_until" <= ${nowTs})
    GROUP BY a."business_id"
    ORDER BY a."business_id"
    LIMIT ${opts.maxBatches}`;
  const due = businesses.reduce((s, b) => s + Number(b.n), 0);
  if (opts.dryRun || businesses.length === 0) {
    return result(
      'audit-logs',
      opts,
      { due, affected: 0, batches: 0, capped: false },
      {
        businesses: businesses.length,
      },
    );
  }
  let affected = 0;
  let failed = 0;
  for (const b of businesses) {
    try {
      const rows = await db.$queryRaw<{ n: number }[]>`
        SELECT "audit_chain_purge"(${b.id}, ${cut}) AS n`;
      affected += Number(rows[0]?.n ?? 0);
    } catch {
      failed++;
    }
  }
  return result(
    'audit-logs',
    opts,
    {
      due,
      affected,
      batches: businesses.length,
      capped: businesses.length >= opts.maxBatches,
    },
    { businesses: businesses.length, failed },
  );
}

// ── Guest reviews: deleted 3 years after written / last edited (CX8) ─────
// Visit reviews, dish ratings, and the pre-CX8 `orders.feedback` JSON.

export async function sweepGuestReviews(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(daysBefore(now, RETENTION.guestReviewYears * 365));
  const visit = Prisma.sql`COALESCE("edited_at", "created_at") < ${cut}`;
  // Created, not updated: a hide or a re-rate must not restart the term.
  const dish = Prisma.sql`"created_at" < ${cut}`;
  // The pre-CX8 copy of a visit review on the order itself.
  const legacy = Prisma.sql`"feedback" IS NOT NULL AND "created_at" < ${cut}`;
  const visits = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "business_reviews" WHERE ${visit}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "business_reviews" WHERE "id" IN (
        SELECT "id" FROM "business_reviews" WHERE ${visit} LIMIT ${limit})`,
  );
  const dishes = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "menu_item_reviews" WHERE ${dish}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "menu_item_reviews" WHERE "id" IN (
        SELECT "id" FROM "menu_item_reviews" WHERE ${dish} LIMIT ${limit})`,
  );
  const feedback = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "orders" WHERE ${legacy}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "orders" SET "feedback" = NULL WHERE "id" IN (
        SELECT "id" FROM "orders" WHERE ${legacy} LIMIT ${limit})`,
  );
  return result(
    'guest-reviews',
    opts,
    {
      due: visits.due + dishes.due + feedback.due,
      affected: visits.affected + dishes.affected + feedback.affected,
      batches: visits.batches + dishes.batches + feedback.batches,
      capped: visits.capped || dishes.capped || feedback.capped,
    },
    {
      visits: visits.affected,
      dishes: dishes.affected,
      orderFeedback: feedback.affected,
    },
  );
}

// ── Private delivery ratings: deleted after 2 years (CX8) ────────────────

export async function sweepDeliveryFeedback(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = utcTimestamp(
    daysBefore(now, RETENTION.deliveryFeedbackYears * 365),
  );
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "delivery_feedback" WHERE "created_at" < ${cut}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "delivery_feedback" WHERE "id" IN (
        SELECT "id" FROM "delivery_feedback" WHERE "created_at" < ${cut} LIMIT ${limit})`,
  );
  return result('delivery-feedback', opts, o);
}

// ── Guest push subscriptions: 180 days idle, or 30 days after the order (CX10) ──

export async function sweepGuestPush(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const idle = utcTimestamp(daysBefore(now, RETENTION.guestPushIdleDays));
  const ended = utcTimestamp(daysBefore(now, RETENTION.guestPushOrderEndDays));
  // An account's browser: unused for 180 days. One following an order by its
  // link: 30 days after that order ended (its last update), or idle as above.
  const due = Prisma.sql`
    s."last_used_at" < ${idle}
    OR (s."order_id" IS NOT NULL
        AND o."status" IN ('completed', 'cancelled', 'refunded')
        AND o."updated_at" < ${ended})`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "guest_push_subscriptions" s
          LEFT JOIN "orders" o ON o."id" = s."order_id" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "guest_push_subscriptions" WHERE "id" IN (
        SELECT s."id" FROM "guest_push_subscriptions" s
        LEFT JOIN "orders" o ON o."id" = s."order_id"
        WHERE ${due} LIMIT ${limit})`,
  );
  return result('guest-push', opts, o);
}

// ── Online booking trackers: token and device hash cleared 60 days after the date (CX11) ──

export async function sweepBookingTrackers(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  // reservation_date is the outlet's YYYY-MM-DD; a day out at most on 60 days.
  const day = daysBefore(now, RETENTION.bookingTrackerDays)
    .toISOString()
    .slice(0, 10);
  const due = Prisma.sql`"reservation_date" < ${day}
    AND ("tracking_token" IS NOT NULL OR "device_hash" IS NOT NULL)`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "reservations" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "reservations" SET "tracking_token" = NULL, "device_hash" = NULL
      WHERE "id" IN (SELECT "id" FROM "reservations" WHERE ${due} LIMIT ${limit})`,
  );
  return result('booking-trackers', opts, o);
}

// ── Catalog backfill leftovers: deleted 30 days after CAT-7b ─────────────

/**
 * `catalog_backfill_leftovers` (CAT-2 audit rows, no personal data) are
 * deleted `catalogBackfillLeftoverDays` after the old menu JSON column was
 * dropped. The clock starts when the CAT-7b migration was recorded in
 * `_prisma_migrations` (`finished_at`), so on a database where CAT-7b isn't
 * applied yet, or was applied less than 30 days ago, nothing is due.
 */
export async function sweepCatalogLeftovers(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  // `finished_at` is a timestamptz: compare with an explicit UTC instant.
  const cut = daysBefore(
    now,
    RETENTION.catalogBackfillLeftoverDays,
  ).toISOString();
  const due = Prisma.sql`EXISTS (
    SELECT 1 FROM "_prisma_migrations"
    WHERE "migration_name" = ${CATALOG_JSON_DROP_MIGRATION}
      AND "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
      AND "finished_at" < ${cut}::timestamptz)`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "catalog_backfill_leftovers" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "catalog_backfill_leftovers" WHERE "id" IN (
        SELECT "id" FROM "catalog_backfill_leftovers" WHERE ${due} LIMIT ${limit})`,
  );
  return result('catalog-leftovers', opts, o);
}

// ── Alteration details: measurements and notes cleared a year after (RX-49) ──

/**
 * `alteration_tickets.measurements` / `notes` (sealed; a customer's body
 * measurements and staff's free text) are cleared `alterationDetailDays`
 * after the ticket was collected or cancelled, or after its due date when
 * the garment was never collected. The ticket row (work, dates, the sale
 * and customer ids) stays with the sale.
 */
export async function sweepAlterationDetails(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  // timestamptz columns: compare with an explicit UTC instant. A garment
  // never collected counts from its due date (a business date).
  const cutAt = daysBefore(now, RETENTION.alterationDetailDays);
  const cut = cutAt.toISOString();
  const cutDay = cut.slice(0, 10);
  const due = Prisma.sql`(
      ("status" IN ('collected', 'cancelled')
        AND COALESCE("collected_at", "cancelled_at") < ${cut}::timestamptz)
      OR ("status" IN ('received', 'in_progress', 'ready')
        AND "due_date" < ${cutDay}::date))
    AND ("measurements" IS NOT NULL OR "notes" IS NOT NULL)`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "alteration_tickets" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "alteration_tickets" SET "measurements" = NULL, "notes" = NULL
      WHERE "id" IN (SELECT "id" FROM "alteration_tickets" WHERE ${due} LIMIT ${limit})`,
  );
  return result('alteration-details', opts, o);
}

// ── Statement links: deleted 90 days after they stop working (RX-69) ─────

/**
 * `customer_statement_links` (a customer's dues statement link: the token
 * hash, its expiry and when it was opened) are deleted
 * `statementLinkDays` after the link stopped working: its expiry, or its
 * revocation (replaced, cleared, erased, merged) if that came first.
 * `receivable_reminders.link_id` is `ON DELETE SET NULL`: the log keeps
 * its row.
 */
export async function sweepStatementLinks(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cut = daysBefore(now, RETENTION.statementLinkDays).toISOString();
  const due = Prisma.sql`LEAST(coalesce("revoked_at", "expires_at"), "expires_at") < ${cut}::timestamptz`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "customer_statement_links" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      DELETE FROM "customer_statement_links" WHERE "id" IN (
        SELECT "id" FROM "customer_statement_links" WHERE ${due} LIMIT ${limit})`,
  );
  return result('statement-links', opts, o);
}

// ── Estimate details: walk-in names, notes and links cleared (RX-70) ──

/**
 * `estimates.walk_in_name` / `notes` (sealed: a walk-in's name, staff's free
 * text) and the public link (`share_token_hash`, `share_expires_at`) are
 * cleared `estimateDetailDays` after the estimate's validity date (a
 * business date). The estimate row (number, lines, totals, the order it
 * became) stays.
 */
export async function sweepEstimateDetails(
  db: Db,
  now: Date,
  opts: SweepOptions,
): Promise<SweepResult> {
  const cutDay = daysBefore(now, RETENTION.estimateDetailDays)
    .toISOString()
    .slice(0, 10);
  const due = Prisma.sql`"valid_until" < ${cutDay}::date
    AND ("walk_in_name" IS NOT NULL OR "notes" IS NOT NULL OR "share_token_hash" IS NOT NULL)`;
  const o = await runBatched(
    opts,
    () =>
      countOf(
        db,
        Prisma.sql`SELECT count(*)::int AS n FROM "estimates" WHERE ${due}`,
      ),
    (limit) => db.$executeRaw`
      UPDATE "estimates" SET "walk_in_name" = NULL, "notes" = NULL,
        "share_token_hash" = NULL, "share_expires_at" = NULL
      WHERE "id" IN (SELECT "id" FROM "estimates" WHERE ${due} LIMIT ${limit})`,
  );
  return result('estimate-details', opts, o);
}

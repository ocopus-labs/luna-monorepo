import { Prisma } from '@prisma/client';
import { isAccountingDocType, type AccountingDocType } from '@ocopus/domain';

/**
 * RX-28: "this document's money may have changed, re-project it". The lane E
 * documents (orders, payments, refunds, returns, expenses) are projected
 * from their **current state**, not from a diff: the projector reads the
 * document, builds the journal entries it should have, compares them with
 * what is posted and posts reversals + fresh entries for any difference
 * (`modules/ledger`). So a lane E document keeps one outbox row (version 1)
 * that is simply re-armed (`projected_at = NULL`) on every change, instead
 * of a growing version count its writers would have to track.
 *
 * Inside the document's own transaction, after the write, so the row is
 * re-armed if and only if the change commits. A row the projector is
 * working on is locked by it: the re-arm waits for that commit, then sees
 * `projected_at` set and clears it, so a change made during a projection is
 * never lost. Already pending = no write (no lock churn on the hot path),
 * but `ON CONFLICT … DO UPDATE` still locks the conflicting row even when
 * its WHERE is false: that lock is what orders a writer after a projection
 * in flight (and the projector locks the document before the row, as every
 * writer does, so the two never deadlock).
 *
 * Lanes A and S keep `enqueueAccounting` with explicit versions; the
 * projector treats both the same way (a row only says "look again").
 */
export interface AccountingTouchRef {
  businessId: string;
  docType: AccountingDocType;
  docIds: readonly string[];
}

type RawClient = {
  $executeRaw: (
    query: Prisma.Sql,
  ) => Prisma.PrismaPromise<number> | Promise<number>;
};

/** The upsert, for callers that fold it into a statement of their own. */
export function touchAccountingSql(ref: AccountingTouchRef): Prisma.Sql {
  if (!isAccountingDocType(ref.docType)) {
    throw new Error(`Unknown accounting document type: ${String(ref.docType)}`);
  }
  // Sorted: two writers re-arming several rows lock them in one order.
  const ids = [...new Set(ref.docIds.filter(Boolean))].sort();
  if (!ref.businessId || ids.length === 0) {
    throw new Error('An accounting touch needs a business and document ids');
  }
  return Prisma.sql`
    INSERT INTO accounting_outbox (id, business_id, doc_type, doc_id, version)
    SELECT gen_random_uuid()::text, ${ref.businessId}, ${ref.docType}, d.id, 1
    FROM unnest(${ids}::text[]) AS d(id)
    ON CONFLICT (business_id, doc_type, doc_id, version)
    DO UPDATE SET projected_at = NULL
    WHERE accounting_outbox.projected_at IS NOT NULL`;
}

/**
 * Re-arm the outbox row of each document (one statement). A client without
 * `$executeRaw` (a unit-test double) is a no-op, as `markOrderSalesDays`.
 */
export async function touchAccounting(
  tx: unknown,
  ref: AccountingTouchRef,
): Promise<void> {
  if (ref.docIds.filter(Boolean).length === 0) return;
  const run = (tx as Partial<RawClient> | null | undefined)?.$executeRaw;
  if (typeof run !== 'function') return;
  await Promise.resolve(run.call(tx, touchAccountingSql(ref)));
}

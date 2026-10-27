import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { deleteTestAuditRows } from './audit-maintenance';

/**
 * Cleanup for the FND-0a golden nets (pos_test only): every row any table
 * holds for the test businesses, found by its `business_id` column rather
 * than a hand-kept list, so a new side-effect table can't leak rows. Tables
 * are retried until a pass deletes nothing (FK order), audit rows go through
 * `deleteTestAuditRows`, then the businesses themselves.
 */

const SKIP = new Set(['audit_logs', 'businesses']);

async function tenantTables(prisma: PrismaService): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public'
       AND c.column_name = 'business_id'
       AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name`;
  return rows.map((r) => r.table_name).filter((t) => !SKIP.has(t));
}

function assertTestDb(): void {
  if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('golden cleanup refuses any database but pos_test');
  }
}

/** Rows left per table for these businesses (empty = clean). */
export async function rowsLeft(
  prisma: PrismaService,
  businessIds: string[],
): Promise<Record<string, number>> {
  assertTestDb();
  const left: Record<string, number> = {};
  for (const table of [...(await tenantTables(prisma)), 'audit_logs']) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE business_id = ANY($1::text[])`,
      businessIds,
    );
    if (n > 0) left[table] = n;
  }
  const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM "businesses" WHERE id = ANY($1::text[])`,
    businessIds,
  );
  if (n > 0) left.businesses = n;
  return left;
}

/** Delete everything the test businesses own, then the businesses. */
export async function purgeBusinesses(
  prisma: PrismaService,
  businessIds: string[],
): Promise<void> {
  assertTestDb();
  const tables = await tenantTables(prisma);
  // The journal is append-only and a period lock only moves forward (RX-45):
  // both are lifted for this one transaction (pos_test only), so the sweep
  // below doesn't retry them pass after pass.
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.ledger_maintenance', 'on', true) AS on`,
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_lines WHERE business_id = ANY($1::text[])`,
      businessIds,
    ),
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_entries WHERE business_id = ANY($1::text[])`,
      businessIds,
    ),
    prisma.$executeRawUnsafe(
      `DELETE FROM ledger_period_locks WHERE business_id = ANY($1::text[])`,
      businessIds,
    ),
  ]);
  // Deleting catalog/table rows writes change-feed rows (triggers): sweep
  // twice, the second pass taking what the first one's deletes wrote.
  let pending = [...tables, ...tables];
  for (let pass = 0; pass < 6 && pending.length > 0; pass++) {
    const failed: string[] = [];
    for (const table of pending) {
      try {
        await prisma.$executeRawUnsafe(
          `DELETE FROM "${table}" WHERE business_id = ANY($1::text[])`,
          businessIds,
        );
      } catch {
        failed.push(table);
      }
    }
    pending = failed;
  }
  await deleteTestAuditRows(prisma, businessIds);
  await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
}

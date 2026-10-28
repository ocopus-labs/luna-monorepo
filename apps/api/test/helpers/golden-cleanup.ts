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

/**
 * CH-6b: the tenant tables children first, from the database's own foreign
 * keys, so a row is deleted before the row it points at (`recipe_lines`
 * before `inventory_items`: that FK is NO ACTION, and the alphabetical
 * sweep hit it on every pass). Tables in a cycle keep their place and are
 * left to the retry passes.
 */
async function childrenFirst(
  prisma: PrismaService,
  tables: string[],
): Promise<string[]> {
  const edges = await prisma.$queryRaw<{ child: string; parent: string }[]>`
    SELECT DISTINCT con.conrelid::regclass::text AS child,
                    con.confrelid::regclass::text AS parent
      FROM pg_constraint con
     WHERE con.contype = 'f'
       AND con.connamespace = 'public'::regnamespace
       AND con.conrelid <> con.confrelid`;
  const unquote = (t: string) => t.replace(/"/g, '');
  const wanted = new Set(tables);
  const children = new Map<string, Set<string>>();
  for (const { child, parent } of edges) {
    const [c, p] = [unquote(child), unquote(parent)];
    if (!wanted.has(c) || !wanted.has(p)) continue;
    const set = children.get(p) ?? new Set<string>();
    set.add(c);
    children.set(p, set);
  }
  const ordered: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (table: string) => {
    if (state.has(table)) return;
    state.set(table, 'visiting');
    for (const child of children.get(table) ?? []) visit(child);
    state.set(table, 'done');
    ordered.push(table);
  };
  for (const table of tables) visit(table);
  return ordered;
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
  const tables = await childrenFirst(prisma, await tenantTables(prisma));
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
  if (pending.length > 0) {
    // Say so instead of leaving rows in pos_test silently.
    console.warn(
      `golden cleanup: rows left in ${[...new Set(pending)].join(', ')}`,
    );
  }
  await deleteTestAuditRows(prisma, businessIds);
  await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
}

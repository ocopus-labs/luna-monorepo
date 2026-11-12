/**
 * Delete exactly what a seed made: its outlets (every row any tenant table
 * holds for them, found by `business_id`), its franchise (every row found by
 * `franchise_id`, the brand catalog among them) and, when asked, its seeded
 * people. Callers check the target database first (`guard.ts`); the
 * append-only guards (`luna.audit_maintenance`, `luna.ledger_maintenance`)
 * are lifted for one transaction each, for these ids only.
 *
 * Kept on purpose: `platform_audit_logs` rows (the coverage grants' platform
 * audit). They are one hash chain for the whole platform, so deleting a row
 * would break Admin › Verify integrity; they carry ids only.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { foreignKeyDeleteOrder } from 'src/lib/common/utils/fk-delete-order.util';

/** Which rows: `column = ANY(ids)`. */
interface Scope {
  column: 'business_id' | 'franchise_id';
  ids: string[];
}

interface Edge {
  child: string;
  parent: string;
  on_delete: string;
}

interface DeletePlan {
  /** Children first (a cycle keeps the input order). */
  order: string[];
  /** The set's tables whose rows block deleting a table's rows. */
  blockers: Map<string, string[]>;
}

/** Append-only tables a generic sweep must not try (handled explicitly). */
const NO_PURGE = new Set([
  'audit_logs',
  'platform_audit_logs',
  'franchise_audit_logs',
  'journal_entries',
  'journal_lines',
  // RX-45: deleted with the journal, under maintenance.
  'ledger_period_locks',
  'businesses',
  'franchises',
]);

/** Referenced tables last (fewer FK retries). */
const LATE = [
  'inventory_items',
  'suppliers',
  'customers',
  'recipes',
  'catalogs',
  'business_users',
  'franchise_users',
];

const BLOCKING = new Set(['a', 'r']);

async function tablesWith(
  prisma: PrismaService,
  scope: Scope,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = ${scope.column}
       AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name`;
  return rows
    .map((r) => r.table_name)
    .filter((t) => !NO_PURGE.has(t))
    .sort((a, b) => LATE.indexOf(a) - LATE.indexOf(b));
}

const foreignKeys = (prisma: PrismaService) =>
  prisma.$queryRaw<Edge[]>`
    SELECT cc.relname AS child, pc.relname AS parent,
           con.confdeltype::text AS on_delete
      FROM pg_constraint con
      JOIN pg_class cc ON cc.oid = con.conrelid
      JOIN pg_class pc ON pc.oid = con.confrelid
     WHERE con.contype = 'f'
       AND con.connamespace = 'public'::regnamespace`;

/** parent → children, for the edges `keep` accepts (no self-references). */
function childrenBy(
  edges: Edge[],
  keep: (e: Edge) => boolean,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of edges.filter((x) => x.child !== x.parent && keep(x))) {
    out.set(e.parent, [...(out.get(e.parent) ?? []), e.child]);
  }
  return out;
}

/**
 * What blocks deleting each table's rows: its NO ACTION / RESTRICT
 * children, and those of every table its cascades would delete.
 */
function blockersOf(tables: string[], edges: Edge[]): Map<string, string[]> {
  const direct = childrenBy(edges, (e) => BLOCKING.has(e.on_delete));
  const cascades = childrenBy(edges, (e) => e.on_delete === 'c');
  const reach = (t: string, seen: Set<string>): string[] => {
    if (seen.has(t)) return [];
    seen.add(t);
    const below = (cascades.get(t) ?? []).flatMap((c) => reach(c, seen));
    return [...(direct.get(t) ?? []), ...below];
  };
  const inSet = new Set(tables);
  const out = new Map<string, string[]>();
  for (const t of tables) {
    const b = [...new Set(reach(t, new Set()))].filter(
      (c) => c !== t && inSet.has(c),
    );
    if (b.length) out.set(t, b);
  }
  return out;
}

async function deletePlan(
  prisma: PrismaService,
  tables: string[],
): Promise<DeletePlan> {
  const edges = await foreignKeys(prisma);
  const order = foreignKeyDeleteOrder(
    tables,
    edges.map((e) => ({
      child: e.child,
      parent: e.parent,
      onDelete: e.on_delete,
    })),
  );
  return { order, blockers: blockersOf(tables, edges) };
}

async function countOf(
  prisma: PrismaService,
  table: string,
  scope: Scope,
): Promise<number> {
  const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM "${table}" WHERE ${scope.column} = ANY($1::text[])`,
    scope.ids,
  );
  return n;
}

/** Does one of `blockers` still hold rows in scope? */
async function blocked(
  prisma: PrismaService,
  blockers: string[],
  scope: Scope,
): Promise<boolean> {
  for (const child of blockers) {
    if ((await countOf(prisma, child, scope)) > 0) return true;
  }
  return false;
}

/** Try to clear one table; false when it has to wait or failed. */
async function clearTable(
  prisma: PrismaService,
  step: { table: string; blockers: string[]; force: boolean },
  scope: Scope,
): Promise<boolean> {
  if ((await countOf(prisma, step.table, scope)) === 0) return true;
  if (!step.force && (await blocked(prisma, step.blockers, scope))) {
    return false;
  }
  try {
    await prisma.$executeRawUnsafe(
      `DELETE FROM "${step.table}" WHERE ${scope.column} = ANY($1::text[])`,
      scope.ids,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete the scope's rows from each table. A table whose blocking children
 * still hold rows waits for a later pass, so no DELETE trips a foreign key
 * (and logs an error); when a pass can't move (a real cycle) the next one
 * deletes anyway and retries what fails.
 */
async function sweep(
  prisma: PrismaService,
  plan: DeletePlan,
  scope: Scope,
): Promise<void> {
  let pending = [...plan.order];
  let force = false;
  for (let pass = 0; pass < 12 && pending.length > 0; pass++) {
    const left: string[] = [];
    for (const table of pending) {
      const blockers = plan.blockers.get(table) ?? [];
      const done = await clearTable(prisma, { table, blockers, force }, scope);
      if (!done) left.push(table);
    }
    force = left.length === pending.length;
    pending = left;
  }
  if (pending.length) {
    throw new Error(`purge: could not clear ${pending.join(', ')}`);
  }
}

/**
 * Append-only audit rows and their hash-chain heads, whole chains only
 * (`business:<id>`, `franchise:<id>`), under maintenance for one
 * transaction.
 */
async function deleteAuditChains(
  prisma: PrismaService,
  rows: Prisma.PrismaPromise<unknown>,
  chainKeys: string[],
): Promise<void> {
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.audit_maintenance', 'on', true)`,
    rows,
    prisma.auditChainHead.deleteMany({
      where: { chainKey: { in: chainKeys } },
    }),
  ]);
}

/** The outlets' journal and period locks (append-only; maintenance). */
export async function deleteJournal(
  prisma: PrismaService,
  ids: string[],
  opts: { locks?: boolean } = {},
): Promise<void> {
  const tables = [
    'journal_lines',
    'journal_entries',
    ...(opts.locks ? ['ledger_period_locks'] : []),
  ];
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.ledger_maintenance', 'on', true)`,
    ...tables.map((t) =>
      prisma.$executeRawUnsafe(
        `DELETE FROM ${t} WHERE business_id = ANY($1::text[])`,
        ids,
      ),
    ),
  ]);
}

/**
 * Every row any tenant table holds for these outlets, children first, the
 * journal and audit rows under maintenance, then the outlets themselves.
 */
export async function purgeOutlets(
  prisma: PrismaService,
  ids: string[],
): Promise<void> {
  if (!ids.length) return;
  const scope: Scope = { column: 'business_id', ids };
  const plan = await deletePlan(prisma, await tablesWith(prisma, scope));
  await deleteJournal(prisma, ids, { locks: true });
  await sweep(prisma, plan, scope);
  await deleteAuditChains(
    prisma,
    prisma.auditLog.deleteMany({ where: { businessId: { in: ids } } }),
    ids.map((id) => `business:${id}`),
  );
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  // Delete triggers log what they removed (`change_log` 'delete' rows for
  // the sync feed): a second sweep takes those too.
  await sweep(prisma, plan, scope);
}

/** Every row a table holds for the franchise, its audit rows, then it. */
export async function purgeFranchise(
  prisma: PrismaService,
  franchiseId: string,
): Promise<void> {
  const scope: Scope = { column: 'franchise_id', ids: [franchiseId] };
  const plan = await deletePlan(prisma, await tablesWith(prisma, scope));
  await sweep(prisma, plan, scope);
  await deleteAuditChains(
    prisma,
    prisma.franchiseAuditLog.deleteMany({ where: { franchiseId } }),
    [`franchise:${franchiseId}`],
  );
  await prisma.franchise.deleteMany({ where: { id: franchiseId } });
}

/**
 * Seeded people only: `ids` that also match the email fence, run after
 * their outlets and franchise are gone. A seeded person someone has since
 * added to another business or franchise is kept (that membership isn't
 * ours to delete); the rest lose their sessions and credentials, then go.
 */
export async function purgeUsers(
  prisma: PrismaService,
  ids: string[],
  emailFence: (email: string) => boolean,
): Promise<{ deleted: number; kept: number }> {
  const rows = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      email: true,
      _count: { select: { businessUsers: true, franchiseUsers: true } },
    },
  });
  const fenced = rows.filter((u) => emailFence(u.email));
  const own = fenced
    .filter((u) => u._count.businessUsers + u._count.franchiseUsers === 0)
    .map((u) => u.id);
  if (own.length) {
    await prisma.session.deleteMany({ where: { userId: { in: own } } });
    await prisma.account.deleteMany({ where: { userId: { in: own } } });
    await prisma.user.deleteMany({ where: { id: { in: own } } });
  }
  return { deleted: own.length, kept: fenced.length - own.length };
}

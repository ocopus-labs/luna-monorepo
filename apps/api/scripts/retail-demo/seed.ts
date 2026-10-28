/**
 * RX-15: the retail demo seed v2 (retail-erp-plan §6 Lane C, retail-plan
 * §2.6). Builds "Trendz Fashion" on **pos_test only**: a brand with a
 * central warehouse and 8 stores on two GSTINs, a team, a ~430-SKU apparel
 * catalog, purchases, transfers and 30 days of sales, through the real
 * services wherever there is one:
 *
 * - catalog: the warehouse's styles go through the RX-13 generator
 *   (`MenuVariantGenerateService.generate`: size × colour, SKU pattern,
 *   internal EAN-13, stock link); each store's catalog is a copy of it with
 *   the same item and variant ids and codes (what the brand catalog copy
 *   does, F3/F7), stock-linked by the generator's `linkStockInTx`;
 * - buying: `SupplierService`, `PurchaseOrderService` (create → send →
 *   owner approval → GRN by PO with supplier invoice and freight) and
 *   `GoodsReceiptService.createDirect`;
 * - moving stock: `TransferService` (request → approve → dispatch →
 *   receive, delivery challans, a discrepancy, one in transit);
 * - selling: `OrderService.createOrder` instant sales with tenders
 *   (`PaymentService`), line discounts, schemes (order discount with a
 *   code), salesperson, customers (`CustomerService`, encrypted PII), B2B
 *   invoices (buyer GSTIN, e-invoice pending), `ReturnsService` returns and
 *   exchanges, `CashDrawerService` open/close per day;
 * - `sales_daily` via `recomputeSalesDay`, coverage via `runCoverageGrants`.
 *
 * Rows the services have no input for are written directly: users (with a
 * Better Auth credential), the franchise and its members, the outlet rows
 * (as every real-DB golden does). History is made by running each day's
 * work now and then moving that work's timestamps back to the day it
 * belongs to (`shiftWindow`): every timestamp written in the window, in
 * every tenant table except the append-only audit/journal tables, moves by
 * the same offset, so a bill, its payments, its stock movements and its
 * credit notes stay together. Tables with no `created_at` follow the column
 * that dates their row (`ROW_TIME`: the GRN and transfer receipts, which
 * date the books' stock postings).
 *
 * The books are built last (`rebuildDemoBooks`): the journal is append-only
 * and never shifted, so anything a running API's 15 s projector posted while
 * the seed was still moving documents back in time is thrown away and the
 * whole journal re-projected from the final documents. A fresh seed
 * reconciles: Stock in hand equals the stock ledger at every month end and a
 * dry-run rebuild finds nothing to re-post (the month-close checklist).
 */
import { hashPassword as betterAuthHash } from 'better-auth/crypto';
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { runCoverageGrants } from 'src/lib/billing/franchise-coverage-grants';
import { recomputeSalesDay } from 'src/lib/reporting/rollup';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { foreignKeyDeleteOrder } from 'src/lib/common/utils/fk-delete-order.util';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { TransferService, loadInventoryFlags } from 'src/modules/inventory';
import {
  GoodsReceiptService,
  PurchaseOrderService,
  SupplierService,
} from 'src/modules/purchase-order';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { CustomerService } from 'src/modules/customer/customer.service';
import { CustomerConsentService } from 'src/modules/customer/customer-consent.service';
import { EinvoiceDeadlineService } from 'src/modules/tax/einvoice/einvoice-deadline.service';
import { LedgerProjector } from 'src/modules/ledger';
import { pendingPostings } from 'src/modules/ledger/books-figures';
import { goldenServices } from '../../test/helpers/golden-services';
import { seedCatalogFromBlob } from '../../test/helpers/seed-catalog';
import {
  deleteTestAuditRows,
  deleteTestFranchiseAuditRows,
} from '../../test/helpers/audit-maintenance';
import {
  ACCOUNTANT,
  AREA_MANAGERS,
  B2B_BUYERS,
  CATEGORIES,
  DEMO_PREFIX,
  DEMO_SEED_VERSION,
  FRANCHISE,
  HISTORY_DAYS,
  OUTLETS,
  OWNER,
  STYLES,
  SUPPLIERS,
  TZ,
  allUsers,
  axesOf,
  baseMenu,
  demoId,
  loadStyles,
  styleVariantCount,
  outletId,
  outletSlug,
  outletTeam,
  rng,
  sizeWeight,
  userId,
  type DemoOutlet,
  type DemoStyle,
  type DemoUser,
  type Rng,
} from './data';

// ── Guard ────────────────────────────────────────────────────────────────

/** The database a URL names (`postgres://…/<db>?…`). */
export function databaseName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    return null;
  }
}

/** Throws unless DATABASE_URL names exactly `pos_test`. Never prints the URL. */
export function assertDemoDatabase(url = process.env.DATABASE_URL): void {
  const direct = process.env.DIRECT_DATABASE_URL;
  if (direct && databaseName(direct) !== 'pos_test') {
    throw new Error(
      'seed-retail-demo: DIRECT_DATABASE_URL is set to another database; unset it.',
    );
  }
  const db = databaseName(url);
  if (db === 'pos') {
    throw new Error('seed-retail-demo refuses the dev database `pos`.');
  }
  if (db !== 'pos_test') {
    throw new Error(
      `seed-retail-demo runs only against a database named pos_test (got ${db === null ? 'no valid DATABASE_URL' : 'another database'}).`,
    );
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const STORES = OUTLETS.filter((o) => o.kind === 'store');
const DC = OUTLETS.find((o) => o.kind === 'warehouse');
const MH_STORES = STORES.filter((o) => o.gstin === DC.gstin);
const ALL_IDS = OUTLETS.map((o) => outletId(o.key));
const OPEN_ALL_DAY = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((d) => [d, { open: '00:00', close: '23:59', isClosed: false }]),
);
const STORE_HOURS = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((d) => [d, { open: '10:30', close: '21:30', isClosed: false }]),
);

const round2 = (n: number) => Math.round(n * 100) / 100;
const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) =>
    xs.slice(i * n, i * n + n),
  );

/** `YYYY-MM-DD` of `daysAgo` on the IST clock. */
const dayKey = (daysAgo: number, now = new Date()) =>
  formatDateOnlyInTz(new Date(now.getTime() - daysAgo * DAY_MS), TZ);
/** An instant on day `key` at `hh:mm` IST. */
const istAt = (key: string, hh: number, mm = 0) =>
  new Date(
    `${key}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`,
  );

async function pool<T>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const t = items[i++];
      await fn(t);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

/** Tables never touched by the time shift (append-only or rebuilt). */
const NO_SHIFT = new Set([
  'audit_logs',
  'franchise_audit_logs',
  'platform_audit_logs',
  'journal_entries',
  'journal_lines',
  // RX-45: a lock only moves forward (trigger).
  'ledger_period_locks',
  'customer_consent_events',
  'sales_daily',
  'sales_daily_days',
  'sales_daily_items',
  'sales_daily_events',
]);
/** Date (not timestamp) columns that follow their row's shift, by days. */
const SHIFT_DATES: Record<string, string[]> = {
  stock_transfers: ['challan_date'],
  einvoice_documents: ['doc_date'],
};

/**
 * Tables with no `created_at` whose rows are a day's work all the same, by
 * the column that dates the row. Left behind, a receipt books its stock on
 * the day the seed ran while the stock ledger has it on its history day
 * (the month close then reports a stock difference).
 */
export const ROW_TIME: Record<string, string> = {
  purchase_receipts: 'received_at',
  stock_transfer_receipts: 'received_at',
};

/** `rowTime` picks the rows a window moves (`created_at` unless `ROW_TIME`). */
type ShiftPlan = Array<{ table: string; columns: string[]; rowTime: string }>;

async function shiftPlan(prisma: PrismaService): Promise<ShiftPlan> {
  const rows = await prisma.$queryRaw<
    { table_name: string; column_name: string }[]
  >`
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
       AND c.data_type LIKE 'timestamp%'
       AND EXISTS (SELECT 1 FROM information_schema.columns b
                    WHERE b.table_schema = 'public' AND b.table_name = c.table_name
                      AND b.column_name = 'business_id')
       AND (c.table_name = ANY(${Object.keys(ROW_TIME)}::text[])
            OR EXISTS (SELECT 1 FROM information_schema.columns b
                    WHERE b.table_schema = 'public' AND b.table_name = c.table_name
                      AND b.column_name = 'created_at'))
     ORDER BY 1, 2`;
  return planFromColumns(rows);
}

/** The shift plan from (table, timestamp column) rows: pure, for the spec. */
export function planFromColumns(
  rows: Array<{ table_name: string; column_name: string }>,
): ShiftPlan {
  const by = new Map<string, string[]>();
  for (const r of rows) {
    if (NO_SHIFT.has(r.table_name)) continue;
    by.set(r.table_name, [...(by.get(r.table_name) ?? []), r.column_name]);
  }
  return [...by].map(([table, columns]) => ({
    table,
    columns,
    rowTime: ROW_TIME[table] ?? 'created_at',
  }));
}

/**
 * Move every row our outlets created in [from, to] (and each of its
 * timestamps that falls in that window) by `deltaMs`.
 */
async function shiftWindow(
  prisma: PrismaService,
  plan: ShiftPlan,
  from: Date,
  to: Date,
  deltaMs: number,
): Promise<void> {
  const delta = `${Math.round(deltaMs)} milliseconds`;
  const days = Math.round(deltaMs / DAY_MS);
  for (const { table, columns, rowTime } of plan) {
    const sets = columns.map(
      (c) =>
        `"${c}" = CASE WHEN "${c}" BETWEEN $2 AND $3 THEN "${c}" + $4::interval ELSE "${c}" END`,
    );
    for (const d of SHIFT_DATES[table] ?? []) {
      sets.push(`"${d}" = "${d}" + ${days}`);
    }
    await prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET ${sets.join(', ')}
        WHERE business_id = ANY($1::text[]) AND "${rowTime}" BETWEEN $2 AND $3`,
      ALL_IDS,
      from,
      to,
      delta,
    );
  }
}

/** Run `fn` now, then move what it wrote to `target` (its start lands there). */
async function atTime(
  prisma: PrismaService,
  plan: ShiftPlan,
  target: Date,
  fn: () => Promise<void>,
): Promise<void> {
  const from = new Date(Date.now() - 5);
  await fn();
  const to = new Date(Date.now() + 5);
  await shiftWindow(prisma, plan, from, to, target.getTime() - from.getTime());
}

// ── Seed ─────────────────────────────────────────────────────────────────

export interface SeedOptions {
  /** Delete the demo tenants first, then seed. */
  reset?: boolean;
  /** Parallel outlets while selling (default 4). */
  concurrency?: number;
  /**
   * RX-41 load test: top each outlet's catalog up to this many variants
   * with filler styles (`loadStyles`); unset = the demo's ~350.
   */
  variants?: number;
  log?: (line: string) => void;
}

export interface SeedSummary {
  seeded: boolean;
  seconds: number;
  counts: Record<string, number>;
}

/** The demo password (pos_test only): `RETAIL_DEMO_PASSWORD`, else the documented one. */
export const demoPassword = () =>
  process.env.RETAIL_DEMO_PASSWORD?.trim() || 'Trendz@Demo2026';

interface Variant {
  id: string;
  itemId: string;
  name: string;
  styleIdx: number;
  size?: string;
  colour: string;
  sku: string;
  price: number;
  mrp: number;
}

interface Bill {
  orderId: string;
  lines: Array<{ id: string; variantId: string; qty: number }>;
  b2b: boolean;
  returned: boolean;
}

type Svc = ReturnType<typeof services>;

function services(prisma: PrismaService) {
  const s = goldenServices(prisma);
  const emitter = {
    emit: () => true,
    emitAsync: () => Promise.resolve([]),
  } as never;
  const suppliers = new SupplierService(prisma);
  return {
    ...s,
    gen: new MenuVariantGenerateService(
      prisma,
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      s.stock,
      emitter,
    ),
    reader: new CatalogReader(prisma),
    suppliers,
    pos: new PurchaseOrderService(prisma, s.stock, emitter, suppliers),
    grn: new GoodsReceiptService(prisma, s.stock, emitter, suppliers),
    transfers: new TransferService(prisma, s.stock, emitter, new PdfService()),
    returns: new ReturnsService(prisma, s.payments),
    customers: new CustomerService(prisma, new CustomerConsentService(prisma)),
    audit: new AuditLogService(prisma),
    einvoice: new EinvoiceDeadlineService(prisma, s.tax),
  };
}

const actor = (u: DemoUser, role: string) => ({
  userId: userId(u),
  name: u.name,
  role,
});

/** Is a complete seed of this version already there? */
async function seededVersion(
  prisma: PrismaService,
): Promise<{ version: number; variants: number } | null> {
  const f = await prisma.franchise.findUnique({
    where: { id: FRANCHISE.id },
    select: { settings: true },
  });
  const seed = (
    f?.settings as {
      demoSeed?: { version?: number; variants?: number };
    } | null
  )?.demoSeed;
  if (!seed?.version) return null;
  const n = await prisma.business.count({ where: { id: { in: ALL_IDS } } });
  return n === ALL_IDS.length
    ? { version: seed.version, variants: seed.variants ?? 0 }
    : null;
}

/** Append-only tables a purge must not try (their rows go with the helpers). */
const NO_PURGE = new Set([
  'audit_logs',
  'platform_audit_logs',
  'franchise_audit_logs',
  'journal_entries',
  'journal_lines',
  // RX-45: deleted with the journal, under maintenance.
  'ledger_period_locks',
  'businesses',
]);

/**
 * Every row any tenant table holds for these outlets (found by its
 * `business_id` column, as the golden cleanup does), then their audit rows
 * and the outlets themselves.
 *
 * QA TOOL-1: tables are cleared in foreign-key order read from
 * `pg_constraint` (children first), and the journal goes first under
 * `luna.ledger_maintenance` (its lines hold `ledger_accounts` with NO ACTION
 * and are append-only), so rows the UI added after seeding (bills, purchase
 * returns, debit notes, manual journals) no longer fail and log FK errors.
 * The retry passes stay only as a fallback for an FK cycle.
 */
async function purgeOutlets(
  prisma: PrismaService,
  ids: string[],
): Promise<void> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'business_id'
       AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name`;
  // Referenced tables last (fewer FK retries).
  const late = [
    'inventory_items',
    'suppliers',
    'customers',
    'recipes',
    'catalogs',
    'business_users',
  ];
  const named = rows
    .map((r) => r.table_name)
    .filter((t) => !NO_PURGE.has(t))
    .sort((a, b) => late.indexOf(a) - late.indexOf(b));
  const edges = await prisma.$queryRaw<
    { child: string; parent: string; on_delete: string }[]
  >`
    SELECT cc.relname AS child, pc.relname AS parent,
           con.confdeltype::text AS on_delete
      FROM pg_constraint con
      JOIN pg_class cc ON cc.oid = con.conrelid
      JOIN pg_class pc ON pc.oid = con.confrelid
     WHERE con.contype = 'f'
       AND con.connamespace = 'public'::regnamespace`;
  const tables = foreignKeyDeleteOrder(
    named,
    edges.map((e) => ({
      child: e.child,
      parent: e.parent,
      onDelete: e.on_delete,
    })),
  );
  // The journal first: append-only (lifted for this transaction, pos_test
  // only) and the one thing that holds ledger accounts.
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.ledger_maintenance', 'on', true)`,
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_lines WHERE business_id = ANY($1::text[])`,
      ids,
    ),
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_entries WHERE business_id = ANY($1::text[])`,
      ids,
    ),
    // RX-45: a period lock only moves forward outside maintenance.
    prisma.$executeRawUnsafe(
      `DELETE FROM ledger_period_locks WHERE business_id = ANY($1::text[])`,
      ids,
    ),
  ]);
  let pending = [...tables];
  for (let pass = 0; pass < 6 && pending.length > 0; pass++) {
    const failed: string[] = [];
    for (const table of pending) {
      // A savepoint-free probe: skip tables with nothing to delete.
      const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${table}" WHERE business_id = ANY($1::text[])`,
        ids,
      );
      if (n === 0) continue;
      try {
        await prisma.$executeRawUnsafe(
          `DELETE FROM "${table}" WHERE business_id = ANY($1::text[])`,
          ids,
        );
      } catch {
        failed.push(table);
      }
    }
    pending = failed;
  }
  await deleteTestAuditRows(prisma, ids);
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
}

/**
 * Delete exactly the demo's tenants: the outlets with our ids (and slugs),
 * the franchise with our id, their audit rows and brand catalog. Users are
 * kept (re-used by the next seed) unless `users` is set.
 */
export async function purgeRetailDemo(
  prisma: PrismaService,
  opts: { users?: boolean } = {},
): Promise<void> {
  assertDemoDatabase();
  const own = await prisma.business.findMany({
    where: {
      id: { in: ALL_IDS },
      slug: { startsWith: `${DEMO_PREFIX}-` },
    },
    select: { id: true },
  });
  if (own.length) {
    await purgeOutlets(
      prisma,
      own.map((b) => b.id),
    );
  }
  const franchise = await prisma.franchise.findUnique({
    where: { id: FRANCHISE.id },
    select: { id: true, slug: true },
  });
  if (franchise && franchise.slug === FRANCHISE.slug) {
    await deleteTestFranchiseAuditRows(prisma, [FRANCHISE.id]);
    await prisma.$executeRaw`DELETE FROM catalogs WHERE franchise_id = ${FRANCHISE.id}`;
    await prisma.franchise.delete({ where: { id: FRANCHISE.id } });
  }
  if (opts.users) {
    const ids = allUsers().map(userId);
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.account.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({
      where: { id: { in: ids }, email: { endsWith: '@example.test' } },
    });
  }
}

export async function seedRetailDemo(
  prisma: PrismaService,
  opts: SeedOptions = {},
): Promise<SeedSummary> {
  assertDemoDatabase();
  const log = opts.log ?? (() => undefined);
  const started = Date.now();
  const existing = await seededVersion(prisma);
  const realVariants = STYLES.reduce((a, st) => a + styleVariantCount(st), 0);
  const extra = loadStyles(opts.variants ?? 0, realVariants);
  if (
    existing?.version === DEMO_SEED_VERSION &&
    existing.variants === extra.length &&
    !opts.reset
  ) {
    log(
      'Trendz demo already seeded (version matches); nothing to do. Use --reset to rebuild.',
    );
    return {
      seeded: false,
      seconds: (Date.now() - started) / 1000,
      counts: await demoCounts(prisma),
    };
  }
  if (existing !== null || opts.reset) log('removing the previous Trendz demo');
  await purgeRetailDemo(prisma);

  const svc = services(prisma);
  const plan = await shiftPlan(prisma);
  const now = new Date();
  const r = rng(20261031);
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const lap = (what: string) =>
    log(`${what} (${((Date.now() - started) / 1000).toFixed(1)} s)`);

  await seedPeople(prisma, now);
  lap('team, brand and outlets');
  const variants = await seedCatalog(prisma, svc, extra);
  lap(
    `catalog: ${STYLES.length + extra.length} styles, ${
      variants.length + extra.reduce((a, st) => a + styleVariantCount(st), 0)
    } variants per outlet`,
  );
  await seedPurchasing(prisma, svc, plan, variants, now);
  lap('suppliers, purchase orders and goods receipts');
  await seedInitialTransfers(prisma, svc, plan, variants, now, r);
  lap('opening transfers to the stores');
  const customers = await seedCustomers(prisma, svc);
  lap('customers');
  await seedSales(
    prisma,
    svc,
    plan,
    variants,
    customers,
    now,
    r,
    concurrency,
    lap,
  );
  await seedLaterTransfers(prisma, svc, plan, variants, now);
  lap('later transfers');

  for (const o of STORES) {
    const id = outletId(o.key);
    await recomputeDays(prisma, id, now);
    // The daily e-invoice pass: B2B invoices in the window become pending.
    await svc.einvoice.classify(id, {
      taxPointFrom: new Date(now.getTime() - (HISTORY_DAYS + 2) * DAY_MS),
    });
  }
  lap('sales_daily and e-invoice pass');
  await rebuildDemoBooks(prisma);
  lap('books');
  // Real opening hours now the seeding (at any hour) is done.
  for (const o of STORES) {
    const b = await prisma.business.findUniqueOrThrow({
      where: { id: outletId(o.key) },
      select: { settings: true },
    });
    await prisma.business.update({
      where: { id: outletId(o.key) },
      data: {
        settings: {
          ...(b.settings as object),
          businessHours: STORE_HOURS,
        },
      },
    });
  }
  await prisma.franchise.update({
    where: { id: FRANCHISE.id },
    data: {
      settings: {
        demoSeed: {
          version: DEMO_SEED_VERSION,
          variants: extra.length,
          seededAt: now.toISOString(),
          historyFrom: dayKey(HISTORY_DAYS, now),
        },
      },
    },
  });
  return {
    seeded: true,
    seconds: (Date.now() - started) / 1000,
    counts: await demoCounts(prisma),
  };
}

/**
 * Build the demo's books from its final documents. The journal is append-only
 * and not shifted, so postings a running API made mid-seed (dated before
 * their documents moved back) would not match; they go (pos_test only, under
 * `luna.ledger_maintenance`, as the purge does), every outlet is re-projected,
 * and the outbox is drained so the close checklist has nothing waiting.
 * Projection is idempotent, so a poller racing this lands on the same books.
 */
async function rebuildDemoBooks(prisma: PrismaService): Promise<void> {
  assertDemoDatabase();
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.ledger_maintenance', 'on', true)`,
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_lines WHERE business_id = ANY($1::text[])`,
      ALL_IDS,
    ),
    prisma.$executeRawUnsafe(
      `DELETE FROM journal_entries WHERE business_id = ANY($1::text[])`,
      ALL_IDS,
    ),
  ]);
  // Rows a poller failed mid-seed (e.g. reversing an entry deleted above)
  // back off; this drain takes them now.
  await prisma.$executeRawUnsafe(
    `UPDATE accounting_outbox SET next_attempt_at = NULL
      WHERE business_id = ANY($1::text[]) AND projected_at IS NULL`,
    ALL_IDS,
  );
  const projector = new LedgerProjector(prisma);
  for (const id of ALL_IDS) {
    await projector.rebuildBusiness(id, { apply: true });
    for (let pass = 0; pass < 50; pass++) {
      const t = await projector.drain(500, { businessId: id });
      if (t.units === 0 && t.failed === 0) break;
    }
    const left = await pendingPostings(prisma, id);
    if (left.pending + left.failing > 0) {
      throw new Error(
        `retail demo: ${left.pending + left.failing} document(s) of outlet ${id} did not post to the books`,
      );
    }
  }
}

async function recomputeDays(
  prisma: PrismaService,
  businessId: string,
  now: Date,
) {
  for (let d = HISTORY_DAYS + 12; d >= 1; d--) {
    await prisma.$transaction((tx) =>
      recomputeSalesDay(tx as never, businessId, dayKey(d, now), TZ),
    );
  }
}

// ── People, brand, outlets ───────────────────────────────────────────────

/** Better Auth's own scrypt hash, as sign-up stores it. */
const hashPassword = betterAuthHash as unknown as (
  p: string,
) => Promise<string>;

async function seedPeople(prisma: PrismaService, now: Date): Promise<void> {
  const hash = await hashPassword(demoPassword());
  for (const u of allUsers()) {
    const id = userId(u);
    await prisma.user.upsert({
      where: { id },
      create: { id, email: u.email, name: u.name, emailVerified: true },
      update: { name: u.name, emailVerified: true },
    });
    await prisma.account.upsert({
      where: { userId_providerId: { userId: id, providerId: 'credential' } },
      create: {
        id: demoId(`account:${u.key}`),
        accountId: id,
        providerId: 'credential',
        userId: id,
        password: hash,
      },
      update: { password: hash },
    });
  }
  const ownerId = userId(OWNER);
  await prisma.franchise.create({
    data: {
      id: FRANCHISE.id,
      name: FRANCHISE.name,
      slug: FRANCHISE.slug,
      ownerId,
      description: 'Demo clothing chain (pos_test seed, RX-15)',
      createdAt: new Date(now.getTime() - 60 * DAY_MS),
    },
  });
  await prisma.franchiseUser.create({
    data: {
      franchiseId: FRANCHISE.id,
      userId: ownerId,
      role: 'franchise_owner',
      status: 'active',
    },
  });

  const joined = new Date(now.getTime() - 50 * DAY_MS);
  for (const o of OUTLETS) {
    const id = outletId(o.key);
    await prisma.business.create({
      data: {
        id,
        name: o.name,
        slug: outletSlug(o.key),
        type: 'retail',
        timezone: TZ,
        currency: 'INR',
        ownerId,
        createdAt: new Date(now.getTime() - 60 * DAY_MS),
        address: {
          street: o.street,
          city: o.city,
          state: o.state,
          postalCode: o.postalCode,
          country: 'IN',
        },
        contact: {
          phone: `+9190000${String(20000 + OUTLETS.indexOf(o)).padStart(5, '0')}`,
          email: `${DEMO_PREFIX}.${o.key.replace(/-/g, '')}@example.test`,
        },
        businessInfo: { legalName: 'Trendz Fashion Retail Pvt Ltd' },
        enabledFeatures: [
          'pos',
          'orders',
          'customers',
          'analytics',
          'menu',
          'inventory',
          'team',
          'expenses',
          'purchasing',
          'stock-transfers',
          'einvoice',
          // QA ACC-1 / HQ-1: Books for the accountant, and brand offers that
          // actually apply at the till (Enterprise coverage allows both; a
          // warehouse never sells, so it gets no Promotions).
          'accounting-ledgers',
          ...(o.kind === 'store' ? ['promotions'] : []),
        ],
        // QA DSH-3: live outlets with 30 days of sales, so setup is done.
        onboardingCompletedAt: joined,
        franchiseId: FRANCHISE.id,
        franchiseRelation: 'company',
        franchiseJoinedAt: joined,
        businessKind: o.kind,
        settings: {
          businessHours: OPEN_ALL_DAY,
          tax: {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: o.gstin,
            regionCode: o.gstin.slice(0, 2),
            defaultTaxRate: 5,
            invoicePrefix: o.prefix,
            financialYearStart: 4,
            // Tags are MRP-inclusive (TAX-2); the apparel slab is TAX-1.
            pricesIncludeTax: true,
            // A chain over ₹10 crore: B2B invoices need an IRN in 30 days.
            gstConfig: {
              eInvoiceEnabled: true,
              einvoice: { aatoBand: '10cr_plus' },
            },
          },
          inventory: {
            deductFromSales: true,
            poApprovalThreshold: 150000,
            receiptCostTolerancePct: 2,
          },
          staffReturnLimit: 3000,
        },
      },
    });
    const team = outletTeam(o);
    await prisma.businessUser.createMany({
      data: [
        { businessId: id, userId: ownerId, role: 'restaurant_owner' },
        { businessId: id, userId: userId(ACCOUNTANT), role: 'accountant' },
        { businessId: id, userId: userId(team.manager), role: 'manager' },
        ...team.cashiers.map((c) => ({
          businessId: id,
          userId: userId(c),
          role: 'staff',
          commissionType: 'percentage',
          commissionValue: 1,
        })),
      ],
    });
  }
  // Area managers: MANAGER at their outlets through the franchise (RX-34).
  for (const area of ['mumbai', 'west'] as const) {
    const u = AREA_MANAGERS[area];
    const fu = await prisma.franchiseUser.create({
      data: {
        franchiseId: FRANCHISE.id,
        userId: userId(u),
        role: 'area_manager',
        status: 'active',
      },
    });
    await prisma.franchiseUserOutlet.createMany({
      data: OUTLETS.filter((o) => o.area === area).map((o) => ({
        franchiseId: FRANCHISE.id,
        franchiseUserId: fu.id,
        businessId: outletId(o.key),
      })),
    });
  }
  // RX-36: every outlet on Enterprise coverage (the pilot comp grant).
  const report = await runCoverageGrants(prisma, {
    apply: true,
    pilotFranchiseIds: [FRANCHISE.id],
    onlyFranchiseIds: [FRANCHISE.id],
    now,
  });
  if (report.failed.length) {
    throw new Error(
      `coverage grants failed for ${report.failed.length} outlets`,
    );
  }
}

// ── Catalog ──────────────────────────────────────────────────────────────

async function seedCatalog(
  prisma: PrismaService,
  svc: Svc,
  extra: DemoStyle[] = [],
): Promise<Variant[]> {
  const ownerId = userId(OWNER);
  const dc = outletId(DC.key);
  const base = baseMenu(extra);
  const head = await seedCatalogFromBlob(prisma, dc, base);
  await recordMenuRevision(prisma, dc, head.revision, base);
  // RX-13: each style's matrix through the generator, stock-linked.
  for (const st of [...STYLES, ...extra]) {
    await svc.gen.generate(
      dc,
      st.id,
      {
        axes: axesOf(st),
        skuPattern: st.sizes ? '{style}-{colour}-{size}' : '{style}-{colour}',
        barcode: 'internal',
        styleCode: st.style,
        price: st.price,
        mrp: st.mrp,
        stockLink: true,
      } as never,
      ownerId,
    );
  }
  const menu = await svc.reader.menu(dc);
  // Each store: the same catalog (ids, SKUs, EAN-13s), its own stock items.
  const blob = {
    categories: menu.categories,
    items: menu.items,
    modifierGroups: menu.modifierGroups ?? [],
    groups: menu.groups ?? [],
  };
  const catName = new Map<string, string>(
    CATEGORIES.map((c) => [c.id, c.name]),
  );
  for (const o of STORES) {
    const id = outletId(o.key);
    const h = await seedCatalogFromBlob(prisma, id, blob);
    await recordMenuRevision(prisma, id, h.revision, blob);
    const flags = await loadInventoryFlags(prisma, id);
    // Stock items in batches of styles (one transaction for 20k variants
    // outlasts any sane timeout), then one recompute.
    for (let i = 0; i < menu.items.length; i += 20) {
      await prisma.$transaction(
        async (tx) => {
          for (const item of menu.items.slice(i, i + 20)) {
            await svc.gen.linkStockInTx(
              tx,
              id,
              item,
              catName.get(item.categoryId) ?? 'Retail',
              ownerId,
            );
          }
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
    }
    await prisma.$transaction(
      async (tx) => {
        await svc.stock.recompute(
          tx,
          id,
          { all: true },
          flags.settings.lowPortionThreshold,
        );
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  }
  const out: Variant[] = [];
  for (const item of menu.items) {
    const styleIdx = STYLES.findIndex((x) => x.id === item.id);
    // Load styles (RX-41) stay out of the history: never bought or sold.
    if (styleIdx < 0) continue;
    for (const v of item.variants ?? []) {
      out.push({
        id: v.id,
        itemId: item.id,
        name: item.name,
        styleIdx,
        size: v.values.size,
        colour: v.values.colour,
        sku: v.sku ?? '',
        price: v.price ?? item.price,
        mrp: v.mrp ?? item.mrp ?? item.price,
      });
    }
  }
  return out;
}

// ── Purchasing ───────────────────────────────────────────────────────────

const unitCost = (v: Variant) => Math.round(v.price * 0.42);
/** Lines per PO / GRN (the API allows 200). */
const PO_LINES = 60;
const debug = (s: string) => {
  if (process.env.RETAIL_DEMO_DEBUG) console.log(`    ${s}`);
};

async function seedPurchasing(
  prisma: PrismaService,
  svc: Svc,
  plan: ShiftPlan,
  variants: Variant[],
  now: Date,
): Promise<void> {
  const dc = outletId(DC.key);
  const dcMgr = actor(outletTeam(DC).manager, 'manager');
  const owner = actor(OWNER, 'restaurant_owner');
  const supplierIds: Record<string, string> = {};
  const orderDay = dayKey(HISTORY_DAYS + 12, now);
  const invoiceDay = dayKey(HISTORY_DAYS + 9, now);

  await atTime(prisma, plan, istAt(orderDay, 11), async () => {
    for (const [key, sp] of Object.entries(SUPPLIERS)) {
      const created = await svc.suppliers.create(
        dc,
        {
          name: sp.name,
          code: sp.code,
          stateCode: sp.stateCode,
          taxId: sp.gstin,
          city: sp.city,
          pincode: sp.pincode,
          address: sp.address,
          creditDays: sp.creditDays,
          paymentTerms: `Net ${sp.creditDays}`,
          contactPerson: 'Accounts desk',
          phone: `+9190000${String(30000 + Object.keys(supplierIds).length).padStart(5, '0')}`,
        },
        dcMgr,
      );
      supplierIds[key] = created.id;
    }
  });

  // One PO per supplier per 150 lines, received at the DC three days later.
  const pos: Array<{
    id: string;
    lines: Variant[];
    supplier: string;
    partial: boolean;
  }> = [];
  await atTime(prisma, plan, istAt(orderDay, 12), async () => {
    for (const key of Object.keys(SUPPLIERS)) {
      const lines = variants.filter((v) => STYLES[v.styleIdx].supplier === key);
      for (const [i, part] of chunk(lines, PO_LINES).entries()) {
        const t0 = Date.now();
        const { purchaseOrder } = await svc.pos.create(
          dc,
          {
            supplierId: supplierIds[key],
            orderDate: orderDay,
            expectedDate: invoiceDay,
            notes: 'Season opening stock',
            items: part.map((v) => ({
              catalogItemId: v.itemId,
              variantId: v.id,
              quantity: Math.max(6, Math.round(30 * sizeWeight(v.size))),
              unitPrice: unitCost(v),
            })),
            idempotencyKey: `trendz-po-${key}-${i}`,
          },
          dcMgr,
        );
        const sent = await svc.pos.markSent(dc, purchaseOrder.id, dcMgr);
        if (sent.status === 'pending_approval') {
          await svc.pos.approve(dc, purchaseOrder.id, owner);
        }
        pos.push({
          id: purchaseOrder.id,
          lines: part,
          supplier: key,
          partial: false,
        });
        debug(`PO ${key}-${i} ${part.length} lines ${Date.now() - t0} ms`);
      }
    }
    // A top-up PO still awaiting delivery (sent, nothing received).
    const top = variants
      .filter((v) => STYLES[v.styleIdx].id === 'tz-oxford')
      .slice(0, 12);
    const { purchaseOrder } = await svc.pos.create(
      dc,
      {
        supplierId: supplierIds.mumbai,
        orderDate: orderDay,
        notes: 'Oxford shirt re-order',
        items: top.map((v) => ({
          catalogItemId: v.itemId,
          variantId: v.id,
          quantity: 20,
          unitPrice: unitCost(v),
        })),
        idempotencyKey: 'trendz-po-oxford-topup',
      },
      dcMgr,
    );
    await svc.pos.markSent(dc, purchaseOrder.id, dcMgr);
  });
  // The last PO arrives short: partially received, the rest still open.
  pos[pos.length - 1].partial = true;

  await atTime(prisma, plan, istAt(invoiceDay, 15), async () => {
    for (const [n, po] of pos.entries()) {
      const full = await svc.pos.findById(dc, po.id, true);
      const items = full.lines.map((l, i) => ({
        purchaseOrderItemId: l.id,
        receivedQuantity:
          po.partial && i % 3 === 0
            ? Math.floor(Number(l.qtyBase) * 0.5)
            : Number(l.qtyBase),
        ...(n === 0 && i === 1 ? { damagedQuantity: 1 } : {}),
      }));
      const t1 = Date.now();
      await svc.pos.receiveItems(
        dc,
        po.id,
        {
          items: items.filter((x) => x.receivedQuantity > 0),
          supplierInvoiceNo: `${SUPPLIERS[po.supplier as keyof typeof SUPPLIERS].code}/26-27/${1040 + n}`,
          supplierInvoiceDate: invoiceDay,
          freightAmount: 1500 + n * 250,
          landedBasis: 'value',
          idempotencyKey: `trendz-grn-${n}`,
        } as never,
        dcMgr,
      );
      debug(`GRN ${n} ${items.length} lines ${Date.now() - t1} ms`);
    }
    // A direct GRN (no PO): socks bought locally.
    const socks = variants.filter((v) => STYLES[v.styleIdx].id === 'tz-socks');
    await svc.grn.createDirect(
      dc,
      {
        supplierId: supplierIds.mumbai,
        supplierInvoiceNo: 'MGH/26-27/0991',
        supplierInvoiceDate: invoiceDay,
        lines: socks.map((v) => ({
          catalogItemId: v.itemId,
          variantId: v.id,
          quantity: 24,
          unitCost: 150,
        })),
        idempotencyKey: 'trendz-grn-direct-socks',
      },
      dcMgr,
    );
  });

  // Ahmedabad (Gujarat GSTIN) can't take MH transfers: it buys from Surat.
  const amd = outletId('ahmedabad');
  const amdMgr = actor(
    outletTeam(OUTLETS.find((o) => o.key === 'ahmedabad')).manager,
    'manager',
  );
  await atTime(prisma, plan, istAt(invoiceDay, 17), async () => {
    const sp = SUPPLIERS.surat;
    const supplier = await svc.suppliers.create(
      amd,
      {
        name: sp.name,
        code: sp.code,
        stateCode: sp.stateCode,
        taxId: sp.gstin,
        city: sp.city,
        pincode: sp.pincode,
        address: sp.address,
        creditDays: sp.creditDays,
      },
      amdMgr,
    );
    for (const [i, part] of chunk(variants, PO_LINES).entries()) {
      await svc.grn.createDirect(
        amd,
        {
          supplierId: supplier.id,
          supplierInvoiceNo: `SSE/26-27/A${200 + i}`,
          supplierInvoiceDate: invoiceDay,
          freightAmount: 800,
          landedBasis: 'value',
          lines: part.map((v) => ({
            catalogItemId: v.itemId,
            variantId: v.id,
            quantity: Math.max(1, Math.round(4 * sizeWeight(v.size))),
            unitCost: unitCost(v),
          })),
          idempotencyKey: `trendz-amd-grn-${i}`,
        } as never,
        // Opening stock over the receipt approval limit: the owner receives it.
        owner,
      );
    }
  });
}

// ── Transfers ────────────────────────────────────────────────────────────

async function transfer(
  svc: Svc,
  from: DemoOutlet,
  to: DemoOutlet,
  lines: Array<{ v: Variant; qty: number }>,
  key: string,
  stage: 'requested' | 'in_transit' | 'received' | 'discrepancy',
  note?: string,
): Promise<void> {
  const src = outletId(from.key);
  const dst = outletId(to.key);
  const dstMgr = actor(outletTeam(to).manager, 'manager');
  const srcMgr = actor(outletTeam(from).manager, 'manager');
  const { transfer: t } = await svc.transfers.create(
    dst,
    {
      fromBusinessId: src,
      toBusinessId: dst,
      lines: lines.map((l) => ({
        catalogItemId: l.v.itemId,
        variantId: l.v.id,
        qty: l.qty,
      })),
      note,
      idempotencyKey: `${key}-req`,
    },
    dstMgr,
  );
  if (stage === 'requested') return;
  await svc.transfers.approve(
    src,
    t.id,
    { idempotencyKey: `${key}-ap` },
    srcMgr,
  );
  await svc.transfers.dispatch(
    src,
    t.id,
    { idempotencyKey: `${key}-dis` },
    srcMgr,
  );
  if (stage === 'in_transit') return;
  const sent = (await svc.transfers.get(dst, t.id, 'manager')).lines;
  await svc.transfers.receive(
    dst,
    t.id,
    {
      idempotencyKey: `${key}-rcv`,
      close: true,
      lines: sent
        .map((l, i) => {
          const qty = Number(l.qtySent);
          if (stage === 'discrepancy' && i === 0) {
            // One damaged in the carton.
            return { lineId: l.id, qtyReceived: qty - 1, qtyDamaged: 1 };
          }
          if (stage === 'discrepancy' && i === 1) {
            // One short.
            return { lineId: l.id, qtyReceived: qty - 1 };
          }
          return { lineId: l.id, qtyReceived: qty };
        })
        .filter((x) => x.qtyReceived > 0 || (x.qtyDamaged ?? 0) > 0),
    },
    dstMgr,
  );
}

async function seedInitialTransfers(
  prisma: PrismaService,
  svc: Svc,
  plan: ShiftPlan,
  variants: Variant[],
  now: Date,
  r: Rng,
): Promise<void> {
  const day = dayKey(HISTORY_DAYS + 6, now);
  // What the DC holds, less two of each kept back for later top-ups.
  const left = await stockByVariant(prisma, outletId(DC.key));
  await atTime(prisma, plan, istAt(day, 10), async () => {
    for (const store of MH_STORES) {
      const lines = variants
        .map((v) => {
          const want = Math.max(
            1,
            Math.round(
              3.4 * sizeWeight(v.size) * store.weight + r.next() * 0.6,
            ),
          );
          const qty = Math.min(want, Math.max(0, (left.get(v.id) ?? 0) - 2));
          left.set(v.id, (left.get(v.id) ?? 0) - qty);
          return { v, qty };
        })
        .filter((l) => l.qty > 0);
      for (const [i, part] of chunk(lines, 200).entries()) {
        await transfer(
          svc,
          DC,
          store,
          part,
          `trendz-open-${store.key}-${i}`,
          'received',
          'Season opening stock',
        );
      }
    }
  });
}

async function seedLaterTransfers(
  prisma: PrismaService,
  svc: Svc,
  plan: ShiftPlan,
  variants: Variant[],
  now: Date,
): Promise<void> {
  const of = (k: string) => OUTLETS.find((o) => o.key === k);
  const style = (id: string) =>
    variants.filter((v) => STYLES[v.styleIdx].id === id);
  // Received with a damaged and a short line (Bandra, 6 days ago).
  await atTime(prisma, plan, istAt(dayKey(6, now), 9, 30), async () => {
    await transfer(
      svc,
      DC,
      of('bandra'),
      style('tz-anarkali').map((v) => ({ v, qty: 2 })),
      'trendz-later-bandra',
      'discrepancy',
      'Anarkali top-up',
    );
  });
  // Store to store: Pune FC Road sends kurtas to Phoenix (10 days ago).
  await atTime(prisma, plan, istAt(dayKey(10, now), 18), async () => {
    await transfer(
      svc,
      of('pune-fc'),
      of('pune-phoenix'),
      style('tz-kurta')
        .filter((v) => v.size === 'M' || v.size === 'L')
        .map((v) => ({ v, qty: 1 })),
      'trendz-later-pune',
      'received',
      'Weekend demand at Phoenix',
    );
  });
  // On the road to Andheri today; Thane's request awaits the DC.
  await transfer(
    svc,
    DC,
    of('andheri'),
    style('tz-oxford').map((v) => ({ v, qty: 2 })),
    'trendz-later-andheri',
    'in_transit',
    'Oxford shirts for the weekend',
  );
  await transfer(
    svc,
    DC,
    of('thane'),
    style('tz-jeans').map((v) => ({ v, qty: 2 })),
    'trendz-later-thane',
    'requested',
    'Jeans running low',
  );
}

// ── Customers ────────────────────────────────────────────────────────────

const CUSTOMER_FIRST = [
  'Aditi',
  'Rohit',
  'Sana',
  'Varun',
  'Nisha',
  'Kunal',
  'Ishita',
  'Aman',
  'Tanvi',
  'Gaurav',
  'Riya',
  'Sahil',
  'Pallavi',
  'Dev',
  'Naina',
  'Kabir',
  'Mitali',
  'Akash',
  'Shreya',
  'Vivek',
];
const CUSTOMER_LAST = [
  'Sharma',
  'Kapoor',
  'Naik',
  'Bhatt',
  'Gupta',
  'Menon',
  'Sawant',
  'Trivedi',
];

async function seedCustomers(
  prisma: PrismaService,
  svc: Svc,
): Promise<Map<string, { retail: string[]; b2b: string[] }>> {
  const out = new Map<string, { retail: string[]; b2b: string[] }>();
  for (const [si, o] of STORES.entries()) {
    const id = outletId(o.key);
    const viewer = { userId: userId(outletTeam(o).manager), role: 'manager' };
    const retail: string[] = [];
    for (let i = 0; i < 24; i++) {
      const c = await svc.customers.create(
        id,
        {
          name: `${CUSTOMER_FIRST[(i + si) % CUSTOMER_FIRST.length]} ${CUSTOMER_LAST[(i * 3 + si) % CUSTOMER_LAST.length]}`,
          // +91 90000 0xxxx: a made-up test range, unique per outlet.
          phone: `+9190000${String(si * 100 + i).padStart(5, '0')}`,
          tags: i % 5 === 0 ? ['vip'] : [],
        },
        viewer,
      );
      retail.push((c.customer as { id: string }).id);
    }
    const b2b: string[] = [];
    for (const b of B2B_BUYERS.filter((x) => x.outlet === o.key)) {
      const c = await svc.customers.create(
        id,
        {
          name: b.name,
          phone: b.phone,
          taxId: b.gstin,
          address: { ...b.address },
          tags: ['b2b'],
        },
        viewer,
      );
      b2b.push((c.customer as { id: string }).id);
    }
    out.set(o.key, { retail, b2b });
  }
  void prisma;
  return out;
}

// ── Sales ────────────────────────────────────────────────────────────────

async function stockByVariant(
  prisma: PrismaService,
  businessId: string,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ option_id: string; stock: string }[]>`
    SELECT r.option_id, i.stock_base::text AS stock
      FROM recipes r
      JOIN recipe_lines l ON l.recipe_id = r.id AND l.business_id = r.business_id
      JOIN inventory_items i ON i.id = l.inventory_item_id
     WHERE r.business_id = ${businessId} AND r.owner_type = 'catalog_option'`;
  return new Map(rows.map((x) => [x.option_id, Number(x.stock)]));
}

interface StoreState {
  outlet: DemoOutlet;
  id: string;
  stock: Map<string, number>;
  bills: Bill[];
  quota: unknown;
  customers: { retail: string[]; b2b: string[] };
}

const PAY_PROFILE = [
  'upi',
  'upi',
  'upi',
  'upi',
  'upi',
  'card',
  'card',
  'card',
  'cash',
  'cash',
  'split',
] as const;

async function seedSales(
  prisma: PrismaService,
  svc: Svc,
  plan: ShiftPlan,
  variants: Variant[],
  customers: Map<string, { retail: string[]; b2b: string[] }>,
  now: Date,
  r: Rng,
  concurrency: number,
  lap: (s: string) => void,
): Promise<void> {
  const states: StoreState[] = [];
  for (const o of STORES) {
    const id = outletId(o.key);
    states.push({
      outlet: o,
      id,
      stock: await stockByVariant(prisma, id),
      bills: [],
      quota: orderQuotaHintOf(await resolveEntitlement(prisma, id, now), now),
      customers: customers.get(o.key),
    });
  }
  // One RNG per store per day, so parallel stores stay deterministic.
  for (let d = HISTORY_DAYS; d >= 0; d--) {
    const key = dayKey(d, now);
    const weekday = istAt(key, 12).getUTCDay();
    const factor =
      weekday === 0 || weekday === 6 ? 1.5 : weekday === 5 ? 1.15 : 1;
    const work = async () => {
      await pool(states, concurrency, async (st) => {
        const sr = rng(20261031 + d * 97 + STORES.indexOf(st.outlet) * 7919);
        await sellDay(svc, st, variants, sr, d, factor);
      });
    };
    if (d === 0) {
      // Today, live; spread over opening hours so far when the store is open.
      const from = new Date(Date.now() - 5);
      await work();
      const open = istAt(key, 10, 30);
      const until = Date.now() - 10 * 60_000;
      if (until > open.getTime() + 30 * 60_000) {
        await spreadOrders(prisma, key, from, from, until);
      }
    } else {
      const from = new Date(Date.now() - 5);
      await work();
      const to = new Date(Date.now() + 5);
      const target = istAt(key, 10, 30);
      await shiftWindow(
        prisma,
        plan,
        from,
        to,
        target.getTime() - from.getTime(),
      );
      await spreadOrders(
        prisma,
        key,
        from,
        target,
        istAt(key, 21, 15).getTime(),
      );
    }
    if (d % 10 === 0) lap(`sales: day -${d} done`);
  }
  void r;
}

/** Spread the day's bills over opening hours (10:30–21:15 IST) per outlet. */
async function spreadOrders(
  prisma: PrismaService,
  key: string,
  realFrom: Date,
  target: Date,
  closeMs: number,
): Promise<void> {
  const open = istAt(key, 10, 30).getTime();
  const span = closeMs - open;
  const lo = target;
  const hi = new Date(target.getTime() + 3 * 3600_000);
  void realFrom;
  const orders = await prisma.order.findMany({
    where: { businessId: { in: ALL_IDS }, createdAt: { gte: lo, lte: hi } },
    select: { id: true, businessId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const by = new Map<string, typeof orders>();
  for (const o of orders)
    by.set(o.businessId, [...(by.get(o.businessId) ?? []), o]);
  const moves: Array<{ id: string; ms: number }> = [];
  for (const list of by.values()) {
    list.forEach((o, i) => {
      const at = open + Math.round(((i + 0.5) / list.length) * span);
      moves.push({ id: o.id, ms: at - o.createdAt.getTime() });
    });
  }
  if (!moves.length) return;
  const values = Prisma.join(
    moves.map(
      (m) => Prisma.sql`(${m.id}::text, ${`${m.ms} milliseconds`}::interval)`,
    ),
  );
  await prisma.$executeRaw`
    UPDATE orders o SET
      created_at = o.created_at + m.d,
      updated_at = o.updated_at + m.d,
      invoiced_at = o.invoiced_at + m.d,
      supplied_at = o.supplied_at + m.d,
      actual_completion_time = o.actual_completion_time + m.d
      FROM (VALUES ${values}) AS m(id, d)
     WHERE o.id = m.id`;
  await prisma.$executeRaw`
    UPDATE payments p SET
      created_at = p.created_at + m.d,
      updated_at = p.updated_at + m.d
      FROM (VALUES ${values}) AS m(id, d)
     WHERE p.order_id = m.id`;
  // The day's drawers closed at closing time.
  await prisma.$executeRaw`
    UPDATE cash_drawer_sessions SET closed_at = ${istAt(key, 21, 40)}
     WHERE business_id = ANY(${ALL_IDS}::text[]) AND status = 'closed'
       AND opened_at BETWEEN ${lo} AND ${hi}`;
}

async function sellDay(
  svc: Svc,
  st: StoreState,
  variants: Variant[],
  r: Rng,
  daysAgo: number,
  factor: number,
): Promise<void> {
  const team = outletTeam(st.outlet);
  const cashier = r.pick(team.cashiers);
  await svc.drawers.openDrawer(st.id, userId(cashier), {
    openingAmount: 2000,
  });
  const base = 7 * st.outlet.weight * factor * (daysAgo === 0 ? 0.5 : 1);
  const n = Math.max(2, Math.round(base + (r.next() - 0.5) * 4));
  for (let i = 0; i < n; i++) {
    await sellOne(svc, st, variants, r, team);
  }
  // ~3% of bills come back: a return for cash or an exchange.
  if (st.bills.length > 20 && r.chance(0.3)) {
    await returnOne(svc, st, variants, r, team, r.chance(0.45));
  }
  // B2B: every ~9 days per buyer.
  if (
    st.customers.b2b.length &&
    (daysAgo + STORES.indexOf(st.outlet)) % 9 === 3
  ) {
    await sellB2b(svc, st, variants, r, team);
  }
  if (daysAgo > 0) {
    const cur = await svc.drawers.getCurrentSession(st.id);
    const expected = Number(
      (cur as { session?: { expectedAmount?: number | string } }).session
        ?.expectedAmount ?? 2000,
    );
    await svc.drawers.closeDrawer(
      st.id,
      userId(cashier),
      { actualAmount: round2(expected) },
      { role: 'staff' },
    );
  }
}

function pickLines(
  st: StoreState,
  variants: Variant[],
  r: Rng,
  count: number,
): Variant[] {
  const out: Variant[] = [];
  for (let tries = 0; out.length < count && tries < 40; tries++) {
    const v = r.pick(variants);
    if ((st.stock.get(v.id) ?? 0) < 1 || out.some((x) => x.id === v.id))
      continue;
    out.push(v);
  }
  return out;
}

function tenders(
  r: Rng,
  total: number,
  forceUpi = false,
): Array<Record<string, unknown>> {
  const kind = forceUpi ? 'upi' : r.pick(PAY_PROFILE);
  if (kind === 'cash') {
    return [
      {
        method: 'cash',
        amount: total,
        cashReceived: Math.ceil(total / 100) * 100,
      },
    ];
  }
  if (kind === 'split' && total > 600) {
    const cash = Math.min(500, Math.floor(total / 2));
    return [
      { method: 'cash', amount: cash, cashReceived: cash },
      { method: 'upi', amount: round2(total - cash) },
    ];
  }
  if (kind === 'card') {
    return [
      {
        method: 'card',
        amount: total,
        transactionReference: `TZ${r.int(100000, 999999)}`,
      },
    ];
  }
  return [{ method: 'upi', amount: total }];
}

async function placeSale(
  svc: Svc,
  st: StoreState,
  r: Rng,
  team: ReturnType<typeof outletTeam>,
  lines: Array<{ v: Variant; qty: number; discountPct?: number }>,
  extra: {
    customerId?: string;
    scheme?: boolean;
    payments?: (total: number) => Array<Record<string, unknown>>;
    asManager?: boolean;
  } = {},
): Promise<Bill | null> {
  const cashier = r.pick(team.cashiers);
  const items = lines.map((l) => ({
    menuItemId: l.v.itemId,
    variantId: l.v.id,
    name: l.v.name,
    quantity: l.qty,
    basePrice: l.v.price,
    ...(l.discountPct
      ? { discount: { type: 'percentage', value: l.discountPct } }
      : {}),
  }));
  const manager =
    extra.asManager || extra.scheme || lines.some((l) => l.discountPct);
  const by = manager ? team.manager : cashier;
  const role = manager ? 'manager' : 'staff';
  const salesStaffId = r.chance(0.75)
    ? userId(r.pick(team.cashiers))
    : undefined;
  const dto: Record<string, unknown> = {
    orderType: 'counter',
    items,
    ...(salesStaffId ? { salesStaffId } : {}),
    ...(extra.customerId ? { customerId: extra.customerId } : {}),
    ...(extra.scheme
      ? {
          discount: {
            type: 'percentage',
            value: 10,
            code: 'FESTIVE10',
            reason: 'Festive sale scheme',
          },
        }
      : {}),
  };
  let total: number;
  const discounted = !!extra.scheme || lines.some((l) => l.discountPct);
  if (discounted) {
    // The server's price after the discounts (quote without the customer).
    const { customerId: _c, ...priced } = dto;
    void _c;
    const quote = await svc.orders.quoteOrder(st.id, priced as never, {
      role,
      userId: userId(by),
    });
    total = round2((quote as { pricing: { total: number } }).pricing.total);
  } else {
    total = round2(lines.reduce((a, l) => a + l.v.price * l.qty, 0));
  }
  const pays = extra.payments ? extra.payments(total) : tenders(r, total);
  const res = (await svc.orders.createOrder(
    st.id,
    userId(by),
    by.name,
    {
      ...dto,
      idempotencyKey: `trendz-${st.outlet.key}-${r.int(1, 2 ** 30)}-${st.bills.length}`,
      settle: { payments: pays },
    } as never,
    { actorRole: role, quota: st.quota } as never,
  )) as unknown as {
    order: {
      id: string;
      items: Array<{ id: string; variantId?: string; quantity: number }>;
    };
  };
  for (const l of lines)
    st.stock.set(l.v.id, (st.stock.get(l.v.id) ?? 0) - l.qty);
  const bill: Bill = {
    orderId: res.order.id,
    lines: res.order.items.map((x) => ({
      id: x.id,
      variantId: x.variantId ?? '',
      qty: x.quantity,
    })),
    b2b: false,
    returned: false,
  };
  st.bills.push(bill);
  return bill;
}

async function sellOne(
  svc: Svc,
  st: StoreState,
  variants: Variant[],
  r: Rng,
  team: ReturnType<typeof outletTeam>,
): Promise<void> {
  const count = r.chance(0.55) ? 1 : r.chance(0.7) ? 2 : 3;
  const picked = pickLines(st, variants, r, count);
  if (!picked.length) return;
  const lineDiscount = r.chance(0.15);
  await placeSale(
    svc,
    st,
    r,
    team,
    picked.map((v, i) => ({
      v,
      qty: 1,
      ...(lineDiscount && i === 0 ? { discountPct: r.pick([10, 15, 20]) } : {}),
    })),
    {
      customerId: r.chance(0.3) ? r.pick(st.customers.retail) : undefined,
      scheme: !lineDiscount && r.chance(0.1),
    },
  );
}

async function sellB2b(
  svc: Svc,
  st: StoreState,
  variants: Variant[],
  r: Rng,
  team: ReturnType<typeof outletTeam>,
): Promise<void> {
  // Uniform order: polos / tees / shirts in the sizes the store holds.
  const pool = variants.filter(
    (v) =>
      ['tz-polo', 'tz-tee', 'tz-oxford'].includes(STYLES[v.styleIdx].id) &&
      (st.stock.get(v.id) ?? 0) >= 2,
  );
  const lines = [] as Array<{ v: Variant; qty: number }>;
  for (const v of pool) {
    if (lines.length >= 6) break;
    if (r.chance(0.5))
      lines.push({ v, qty: Math.min(st.stock.get(v.id) ?? 0, r.int(2, 4)) });
  }
  if (!lines.length) return;
  const bill = await placeSale(svc, st, r, team, lines, {
    customerId: r.pick(st.customers.b2b),
    asManager: true,
    payments: (total) => [
      {
        method: 'card',
        amount: total,
        transactionReference: `TZB${r.int(10000, 99999)}`,
      },
    ],
  });
  if (bill) bill.b2b = true;
}

async function returnOne(
  svc: Svc,
  st: StoreState,
  variants: Variant[],
  r: Rng,
  team: ReturnType<typeof outletTeam>,
  exchange: boolean,
): Promise<void> {
  const candidates = st.bills.filter((b) => !b.b2b && !b.returned).slice(0, -3);
  if (!candidates.length) return;
  const bill = candidates[Math.floor(r.next() * candidates.length)];
  const line = bill.lines[0];
  const v = variants.find((x) => x.id === line.variantId);
  if (!v) return;
  bill.returned = true;
  const res = (await svc.returns.createReturn(
    st.id,
    userId(team.manager),
    {
      orderId: bill.orderId,
      lines: [{ orderLineId: line.id, qty: 1, restock: true }],
      refundMethod: exchange ? 'exchange_credit' : 'cash',
      reason: exchange
        ? 'Size exchange'
        : r.pick(['Did not fit', 'Colour not as expected', 'Changed mind']),
      idempotencyKey: `trendz-ret-${bill.orderId}`,
    } as never,
    undefined,
    { role: 'manager' },
  )) as {
    salesReturn: { id: string; creditBalance?: string; totalValue: string };
  };
  st.stock.set(v.id, (st.stock.get(v.id) ?? 0) + 1);
  if (!exchange) return;
  // The same style in another size (same tag): the credit pays for it.
  const swap = variants.find(
    (x) =>
      x.itemId === v.itemId &&
      x.id !== v.id &&
      x.price === v.price &&
      (st.stock.get(x.id) ?? 0) > 0,
  );
  const credit = Number(
    res.salesReturn.creditBalance ?? res.salesReturn.totalValue,
  );
  if (!swap || credit <= 0) return;
  const swapBill = await placeSale(svc, st, r, team, [{ v: swap, qty: 1 }], {
    asManager: true,
    payments: (total) =>
      total > credit
        ? [
            {
              method: 'return_credit',
              amount: credit,
              returnCreditId: res.salesReturn.id,
            },
            { method: 'upi', amount: round2(total - credit) },
          ]
        : [
            {
              method: 'return_credit',
              amount: total,
              returnCreditId: res.salesReturn.id,
            },
          ],
  });
  // Paid with return credit: not returned again in this demo.
  if (swapBill) swapBill.returned = true;
}

// ── Counts ───────────────────────────────────────────────────────────────

export async function demoCounts(
  prisma: PrismaService,
): Promise<Record<string, number>> {
  const ids = ALL_IDS;
  const [
    outlets,
    staff,
    variants,
    stockItems,
    suppliers,
    purchaseOrders,
    receipts,
    transfers,
    orders,
    b2b,
    returns,
    customers,
    drawerSessions,
  ] = await Promise.all([
    prisma.business.count({ where: { id: { in: ids } } }),
    prisma.businessUser.count({ where: { businessId: { in: ids } } }),
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM catalog_variants v JOIN catalogs c ON c.id = v.catalog_id
       WHERE c.business_id = ANY(${ids}::text[])`.then((x) => x[0].n),
    prisma.inventoryItem.count({ where: { businessId: { in: ids } } }),
    prisma.supplier.count({ where: { businessId: { in: ids } } }),
    prisma.purchaseOrder.count({ where: { businessId: { in: ids } } }),
    prisma.purchaseReceipt.count({ where: { businessId: { in: ids } } }),
    prisma.stockTransfer.count({ where: { createdInBusinessId: { in: ids } } }),
    prisma.order.count({ where: { businessId: { in: ids } } }),
    prisma.order.count({
      where: { businessId: { in: ids }, einvoiceStatus: { not: null } },
    }),
    prisma.salesReturn.count({ where: { businessId: { in: ids } } }),
    prisma.customer.count({ where: { businessId: { in: ids } } }),
    prisma.cashDrawerSession.count({ where: { businessId: { in: ids } } }),
  ]);
  return {
    outlets,
    users: allUsers().length,
    staff,
    variants,
    stockItems,
    suppliers,
    purchaseOrders,
    receipts,
    transfers,
    orders,
    b2bInvoices: b2b,
    returns,
    customers,
    drawerSessions,
  };
}

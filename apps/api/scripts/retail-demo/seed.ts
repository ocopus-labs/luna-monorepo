/**
 * RX-15: the retail demo seed (retail-erp-plan §6 Lane C, retail-plan §2.6),
 * and (brand-seed) the same seed for an owner's own brand. One seed, two
 * specs (`spec.ts`): "Trendz Fashion" on **pos_test only** (`data.ts`), and
 * the brand seed (`brand-data.ts`, `brand-plan.ts`), owned by an existing
 * account. Both build a clothing chain with a central warehouse, a team, an
 * apparel catalog, purchases, transfers and a sales history, through the
 * real services wherever there is one:
 *
 * - people, brand, outlets (`people.ts`): written directly, as every
 *   real-DB golden does; coverage via `runCoverageGrants`;
 * - catalog: Trendz's per-outlet copy (`catalog.ts`, RX-13 generator), the
 *   brand's CAT-8 brand catalog (`brand-catalog.ts`);
 * - buying (`purchasing.ts`), moving stock (`transfers.ts`), customers
 *   (`customers.ts`, encrypted PII), selling (`sales.ts`);
 * - the brand's ERP extras (`extras.ts`): bills, vendor payments, a debit
 *   note, central buying, gift vouchers, store credit, on account,
 *   alterations, points, schemes, expenses, a closed month;
 * - `sales_daily` via `recomputeSalesDay`.
 *
 * History is made by running each day's work now and moving it back
 * (`time-shift.ts`). The books are built last (`rebuildBooks`): the journal
 * is append-only and never shifted, so anything a running API posted while
 * the seed was moving documents back in time is thrown away and the whole
 * journal re-projected from the final documents. A fresh seed reconciles:
 * Stock in hand equals the stock ledger at every month end and a dry-run
 * rebuild finds nothing to re-post (the month-close checklist).
 */
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { recomputeSalesDay } from 'src/lib/reporting/rollup';
import { LedgerProjector } from 'src/modules/ledger';
import { pendingPostings } from 'src/modules/ledger/books-figures';
import { TRENDZ, loadStyles, rng } from './data';
import { assertDemoDatabase } from './guard';
import { DAY_MS, shiftPlan, type ShiftPlan } from './time-shift';
import {
  deleteJournal,
  purgeFranchise,
  purgeOutlets,
  purgeUsers,
} from './purge';
import {
  ctxDay,
  oid,
  services,
  type Ctx,
  type SeedOptions,
  type SeedRun,
  type SeedSummary,
} from './context';
import { openStoreHours, seedPeople } from './people';
import { seedCatalog } from './catalog';
import { seedBrandCatalog } from './brand-catalog';
import { seedPurchasing } from './purchasing';
import {
  queueReplenishment,
  seedInitialTransfers,
  seedLaterTransfers,
} from './transfers';
import { seedCustomers } from './customers';
import { seedSales } from './sales';
import {
  outletIdOf,
  seededUsers,
  styleVariantCount,
  userIdOf,
  type DemoSpec,
  type DemoStyle,
} from './spec';

export { assertDemoDatabase, databaseName } from './guard';
export { ROW_TIME, planFromColumns } from './time-shift';
export { atTime, ctxDay, stockByVariant, variantsOf } from './context';
export type {
  Bill,
  Ctx,
  CustomerMap,
  SeedExtras,
  SeedOptions,
  SeedRun,
  SeedSummary,
  Shop,
  StoreState,
  Variant,
} from './context';

/** The demo password (pos_test only): `RETAIL_DEMO_PASSWORD`, else the documented one. */
export const demoPassword = () =>
  process.env.RETAIL_DEMO_PASSWORD?.trim() || 'Trendz@Demo2026';

function trendzRun(): SeedRun {
  if (!('seeded' in TRENDZ.owner)) throw new Error('Trendz seeds its owner');
  const owner = TRENDZ.owner.seeded;
  return {
    spec: TRENDZ,
    owner: { ...owner, id: userIdOf(TRENDZ, owner) },
    password: () => demoPassword(),
    guard: () => assertDemoDatabase(),
  };
}

const outletIds = (spec: DemoSpec) =>
  spec.outlets.map((o) => outletIdOf(spec, o.key));

// ── Purge ────────────────────────────────────────────────────────────────

interface DemoSeedMark {
  version?: number;
  variants?: number;
  complete?: boolean;
}

/** Is a complete seed of this version already there? */
async function seededVersion(
  prisma: PrismaService,
  spec: DemoSpec,
): Promise<{ version: number; variants: number } | null> {
  const f = await prisma.franchise.findUnique({
    where: { id: spec.franchise.id },
    select: { settings: true },
  });
  const seed = (f?.settings as { demoSeed?: DemoSeedMark } | null)?.demoSeed;
  if (!seed?.version || seed.complete === false) return null;
  const ids = outletIds(spec);
  const n = await prisma.business.count({ where: { id: { in: ids } } });
  if (n !== ids.length) return null;
  return { version: seed.version, variants: seed.variants ?? 0 };
}

/** RX-15: delete exactly the Trendz demo (`users`: its demo team too). */
export async function purgeRetailDemo(
  prisma: PrismaService,
  opts: { users?: boolean } = {},
): Promise<void> {
  await purgeSeed(prisma, trendzRun(), opts);
}

/** The spec's outlet ids that no longer have an outlet row. */
async function orphanIds(
  prisma: PrismaService,
  spec: DemoSpec,
): Promise<string[]> {
  const ids = outletIds(spec);
  const rows = await prisma.business.findMany({
    where: { id: { in: ids } },
    select: { id: true },
  });
  const present = new Set(rows.map((b) => b.id));
  return ids.filter((id) => !present.has(id));
}

/** The spec's outlets that are really its own: id, slug prefix and marker. */
async function ownOutlets(
  prisma: PrismaService,
  spec: DemoSpec,
): Promise<string[]> {
  const rows = await prisma.business.findMany({
    where: {
      id: { in: outletIds(spec) },
      slug: { startsWith: `${spec.prefix}-` },
    },
    select: { id: true, settings: true },
  });
  const ours = (settings: unknown) => {
    const by = (settings as { seededBy?: string } | null)?.seededBy;
    // RX-15 outlets seeded before the marker existed carry none.
    return by === spec.marker || (by === undefined && spec === TRENDZ);
  };
  return rows.filter((b) => ours(b.settings)).map((b) => b.id);
}

async function purgeOwnFranchise(
  prisma: PrismaService,
  spec: DemoSpec,
): Promise<boolean> {
  const franchise = await prisma.franchise.findUnique({
    where: { id: spec.franchise.id },
    select: { slug: true },
  });
  if (franchise?.slug !== spec.franchise.slug) return false;
  await purgeFranchise(prisma, spec.franchise.id);
  return true;
}

export interface PurgeOptions {
  users?: boolean;
  emailFence?: (email: string) => boolean;
}

/**
 * Delete exactly a seed's tenants: the outlets with its ids AND slugs AND
 * marker (and rows left under its ids whose outlet row is already gone: a
 * purge stopped half way; nobody else can hold those ids), the franchise
 * with its id AND slug, their audit rows and brand catalog; with `users`,
 * its seeded people (never a pre-existing owner).
 */
export async function purgeSeed(
  prisma: PrismaService,
  run: Pick<SeedRun, 'spec' | 'guard'>,
  opts: PurgeOptions = {},
): Promise<{
  outlets: number;
  franchise: boolean;
  users: number;
  kept: number;
}> {
  run.guard();
  const { spec } = run;
  const own = await ownOutlets(prisma, spec);
  const sweep = [...own, ...(await orphanIds(prisma, spec))];
  if (sweep.length) await purgeOutlets(prisma, sweep);
  const franchise = await purgeOwnFranchise(prisma, spec);
  const users = opts.users
    ? await purgeUsers(
        prisma,
        seededUsers(spec).map((u) => userIdOf(spec, u)),
        opts.emailFence ?? ((e: string) => e.endsWith('@example.test')),
      )
    : { deleted: 0, kept: 0 };
  return {
    outlets: own.length,
    franchise,
    users: users.deleted,
    kept: users.kept,
  };
}

// ── Seed ─────────────────────────────────────────────────────────────────

/** RX-15: the Trendz demo (pos_test only). */
export async function seedRetailDemo(
  prisma: PrismaService,
  opts: SeedOptions = {},
): Promise<SeedSummary> {
  return seedChain(prisma, trendzRun(), opts);
}

/** Build `ctx` for a run. */
export function contextOf(
  prisma: PrismaService,
  run: SeedRun,
  setup: { plan: ShiftPlan; log: (l: string) => void },
): Ctx {
  const { spec } = run;
  const started = Date.now();
  return {
    prisma,
    spec,
    run,
    svc: services(prisma),
    plan: setup.plan,
    now: new Date(),
    ids: outletIds(spec),
    stores: spec.outlets.filter((o) => o.kind === 'store'),
    dc: spec.outlets.find((o) => o.kind === 'warehouse'),
    owner: run.owner,
    guard: run.guard,
    lap: (what) =>
      setup.log(`${what} (${((Date.now() - started) / 1000).toFixed(1)} s)`),
    dayHooks: new Map(),
    quoteAll: false,
  };
}

/** RX-41 filler styles (Trendz only). */
function fillerStyles(spec: DemoSpec, variants?: number): DemoStyle[] {
  if (spec !== TRENDZ) return [];
  const real = spec.styles.reduce((a, s) => a + styleVariantCount(s), 0);
  return loadStyles(variants ?? 0, real);
}

/** Seed `run` (idempotent: a complete seed of the same version is kept). */
export async function seedChain(
  prisma: PrismaService,
  run: SeedRun,
  opts: SeedOptions = {},
): Promise<SeedSummary> {
  run.guard();
  const { spec } = run;
  const log = opts.log ?? (() => undefined);
  const started = Date.now();
  const extra = fillerStyles(spec, opts.variants);
  const existing = await seededVersion(prisma, spec);
  const same =
    existing?.version === spec.version && existing.variants === extra.length;
  if (same && !opts.reset) {
    log(`${spec.label} already seeded (version matches); nothing to do.`);
  } else {
    if (existing !== null || opts.reset)
      log(`removing the previous ${spec.label}`);
    await purgeSeed(prisma, run);
    const ctx = contextOf(prisma, run, { plan: await shiftPlan(prisma), log });
    await buildChain(ctx, { extra, concurrency: opts.concurrency });
  }
  return {
    seeded: !same || !!opts.reset,
    seconds: (Date.now() - started) / 1000,
    counts: await seedCounts(prisma, spec, outletIds(spec)),
  };
}

async function buildChain(
  ctx: Ctx,
  opts: { extra: DemoStyle[]; concurrency?: number },
): Promise<void> {
  const { spec } = ctx;
  await seedPeople(ctx);
  ctx.lap('team, brand and outlets');
  const variants =
    spec.catalog === 'brand'
      ? await seedBrandCatalog(ctx)
      : await seedCatalog(ctx, opts.extra);
  ctx.lap(
    `catalog: ${spec.styles.length + opts.extra.length} styles, ${variants.length} variants per outlet`,
  );
  await seedPurchasing(ctx, variants);
  ctx.lap('suppliers, purchase orders and goods receipts');
  await seedInitialTransfers(ctx, variants, rng(spec.rngSeed));
  ctx.lap('opening transfers to the stores');
  const customers = await seedCustomers(ctx);
  ctx.lap('customers');
  queueReplenishment(ctx, variants);
  await ctx.run.extras?.prepare(ctx, variants, customers);
  await seedSales(ctx, {
    variants,
    customers,
    concurrency: Math.max(1, opts.concurrency ?? 4),
  });
  await seedLaterTransfers(ctx, variants);
  ctx.lap('later transfers');
  await rollUpDays(ctx);
  ctx.lap('sales_daily and e-invoice pass');
  await rebuildBooks(ctx);
  ctx.lap('books');
  await ctx.run.extras?.finish(ctx);
  await openStoreHours(ctx);
  await markComplete(ctx, opts.extra.length);
}

/** `sales_daily` for every day, then the daily e-invoice pass. */
async function rollUpDays(ctx: Ctx): Promise<void> {
  for (const o of ctx.stores) {
    const id = oid(ctx, o.key);
    for (let d = ctx.spec.historyDays + 12; d >= 1; d--) {
      await ctx.prisma.$transaction((tx) =>
        recomputeSalesDay(tx as never, id, ctxDay(ctx, d), ctx.spec.tz),
      );
    }
    // B2B invoices in the window become pending.
    await ctx.svc.einvoice.classify(id, {
      taxPointFrom: new Date(
        ctx.now.getTime() - (ctx.spec.historyDays + 2) * DAY_MS,
      ),
    });
  }
}

async function markComplete(ctx: Ctx, variants: number): Promise<void> {
  await ctx.prisma.franchise.update({
    where: { id: ctx.spec.franchise.id },
    data: {
      settings: {
        seededBy: ctx.spec.marker,
        demoSeed: {
          version: ctx.spec.version,
          variants,
          complete: true,
          seededAt: ctx.now.toISOString(),
          historyFrom: ctxDay(ctx, ctx.spec.historyDays),
        },
      },
    },
  });
}

/**
 * Build the books from the final documents. The journal is append-only
 * and not shifted, so postings a running API made mid-seed (dated before
 * their documents moved back) would not match; they go (under
 * `luna.ledger_maintenance`, as the purge does), every outlet is
 * re-projected, and the outbox is drained so the close checklist has
 * nothing waiting. Projection is idempotent, so a poller racing this lands
 * on the same books.
 */
export async function rebuildBooks(ctx: Ctx): Promise<void> {
  ctx.guard();
  await deleteJournal(ctx.prisma, ctx.ids);
  // Rows a poller failed mid-seed (e.g. reversing an entry deleted above)
  // back off; this drain takes them now.
  await ctx.prisma.$executeRawUnsafe(
    `UPDATE accounting_outbox SET next_attempt_at = NULL
      WHERE business_id = ANY($1::text[]) AND projected_at IS NULL`,
    ctx.ids,
  );
  const projector = new LedgerProjector(ctx.prisma);
  for (const id of ctx.ids) {
    await projector.rebuildBusiness(id, { apply: true });
    for (let pass = 0; pass < 50; pass++) {
      const t = await projector.drain(500, { businessId: id });
      if (t.units === 0 && t.failed === 0) break;
    }
    const left = await pendingPostings(ctx.prisma, id);
    if (left.pending + left.failing > 0) {
      throw new Error(
        `${ctx.spec.label}: ${left.pending + left.failing} document(s) of outlet ${id} did not post to the books`,
      );
    }
  }
}

// ── Counts ───────────────────────────────────────────────────────────────

/** RX-15: the Trendz demo's counts. */
export async function demoCounts(
  prisma: PrismaService,
): Promise<Record<string, number>> {
  return seedCounts(prisma, TRENDZ, outletIds(TRENDZ));
}

export async function seedCounts(
  prisma: PrismaService,
  spec: DemoSpec,
  ids: string[],
): Promise<Record<string, number>> {
  const scoped = { where: { businessId: { in: ids } } };
  const [variants] = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM catalog_variants v JOIN catalogs c ON c.id = v.catalog_id
     WHERE c.business_id = ANY(${ids}::text[]) OR c.franchise_id = ${spec.franchise.id}`);
  const entries = await Promise.all([
    prisma.business.count({ where: { id: { in: ids } } }),
    prisma.user.count({
      where: { id: { in: seededUsers(spec).map((u) => userIdOf(spec, u)) } },
    }),
    prisma.businessUser.count(scoped),
    Promise.resolve(variants.n),
    prisma.inventoryItem.count(scoped),
    prisma.supplier.count(scoped),
    prisma.purchaseOrder.count(scoped),
    prisma.purchaseReceipt.count(scoped),
    prisma.stockTransfer.count({ where: { createdInBusinessId: { in: ids } } }),
    prisma.order.count(scoped),
    prisma.order.count({
      where: { businessId: { in: ids }, einvoiceStatus: { not: null } },
    }),
    prisma.salesReturn.count(scoped),
    prisma.customer.count(scoped),
    prisma.cashDrawerSession.count(scoped),
  ]);
  const keys = [
    'outlets',
    'users',
    'staff',
    'variants',
    'stockItems',
    'suppliers',
    'purchaseOrders',
    'receipts',
    'transfers',
    'orders',
    'b2bInvoices',
    'returns',
    'customers',
    'drawerSessions',
  ];
  return Object.fromEntries(keys.map((k, i) => [k, entries[i]]));
}

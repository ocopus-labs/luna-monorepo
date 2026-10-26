/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB benchmark: narrowing after expects */
// Catalog write scale benchmark (retail-erp-plan §6 Lane C, after RX-17),
// against a REAL database (pos_test), through the real Menu services.
//
// One throwaway business with CATWRITE_BENCH_VARIANTS variants (default
// 3,000; 20,000 for the retail-scale run), built through the real variant
// generator (200 stock-linked variants per style). Reported:
//   - variant edit / item edit / bulk price (10 items) / generator (one more
//     style): median wall time and median head-lock hold (from the head row
//     `FOR UPDATE` returning to COMMIT returning, per transaction);
//   - POST orders and GET menu (cold reader) issued WHILE a variant edit
//     runs, against the same calls with nothing running.
//
// Opt-in twice (it writes thousands of rows): pos_test AND CATWRITE_BENCH=1.
//
//   . /d/ocopus/tmp-inv/testdb/use-test-db.sh
//   CATWRITE_BENCH=1 CATWRITE_BENCH_VARIANTS=20000 pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-write-bench.e2e-spec.ts --forceExit
//
// CATWRITE_PROFILE=1 writes a CPU profile of the variant edits to
// $TMPDIR/catwrite-edits.cpuprofile and prints the top self-time frames.
import { randomBytes, randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Session } from 'inspector/promises';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import * as priceBooks from 'src/lib/sync/price-book';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  CatalogReader,
  CatalogRepository,
  catalogWriteStats,
} from 'src/modules/catalog';
import { AuditLogService } from 'src/lib/common';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled =
  /\/pos_test(\?|$)/.test(url) && process.env.CATWRITE_BENCH === '1';
const d = enabled ? describe : describe.skip;
const TARGET = Number(process.env.CATWRITE_BENCH_VARIANTS ?? 3000);
const RUNS = Number(process.env.CATWRITE_BENCH_RUNS ?? 9);

const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((day) => [day, { open: '00:00', close: '23:59', isClosed: false }]),
);

const shopMenu = (styles: number) => ({
  categories: [
    { id: 'c-wear', name: 'Menswear', requiresKitchen: false, isActive: true },
  ],
  items: [
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `g-plain-${i}`,
      categoryId: 'c-wear',
      name: `Plain ${i}`,
      price: 499,
      isAvailable: true,
    })),
    ...Array.from({ length: styles + 1 }, (_, s) => ({
      id: `g-style-${s}`,
      categoryId: 'c-wear',
      name: `Style ${s}`,
      price: 999,
      taxCode: '6109',
      customTaxRate: 5,
      isAvailable: true,
    })),
  ],
  modifierGroups: [],
  groups: [],
});

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))]
    : NaN;
};
const r1 = (n: number) => +n.toFixed(1);

/**
 * Head-lock hold per transaction: from the head row's `FOR UPDATE OF h`
 * returning to the transaction's COMMIT / ROLLBACK returning, per pg client.
 */
async function lockTimer() {
  const { Client } = await import('pg');
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const orig = Client.prototype.query;
  const held = new WeakMap<object, number>();
  let holds: number[] = [];
  const stmts = new Map<string, number>();
  Client.prototype.query = function (this: object, ...args: unknown[]) {
    const first = args[0] as string | { text?: string };
    const text = String(typeof first === 'string' ? first : first?.text);
    const isLock = /FOR UPDATE OF h/.test(text);
    const isEnd = /^\s*(COMMIT|ROLLBACK)\b/i.test(text);
    const t0 = performance.now();
    const done = () => {
      if (process.env.CATWRITE_STMT === '1') {
        const k = text.replace(/\s+/g, ' ').slice(0, 110);
        stmts.set(k, (stmts.get(k) ?? 0) + performance.now() - t0);
      }
      if (isLock && !held.has(this)) held.set(this, performance.now());
      if (isEnd && held.has(this)) {
        holds.push(performance.now() - held.get(this)!);
        held.delete(this);
      }
    };
    const cb = args[args.length - 1];
    if (typeof cb === 'function') {
      args[args.length - 1] = (...x: unknown[]) => {
        done();
        return (cb as (...a: unknown[]) => unknown)(...x);
      };
    }
    const r: unknown = (orig as (...a: unknown[]) => unknown).apply(this, args);
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      void (r as Promise<unknown>).then(done, () => undefined);
    }
    return r as ReturnType<typeof orig>;
  } as typeof Client.prototype.query;
  return {
    take: () => {
      const out = holds;
      holds = [];
      return out;
    },
    statements: (n: number) => {
      const top = [...stmts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([q, ms]) => `${(ms / n).toFixed(2).padStart(8)} ms  ${q}`);
      stmts.clear();
      return top.join(String.fromCharCode(10));
    },
    restore: () => {
      Client.prototype.query = orig;
    },
  };
}

d('catalog write scale benchmark on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let gen: MenuVariantGenerateService;
  let variants: MenuVariantService;
  let locks: Awaited<ReturnType<typeof lockTimer>>;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const biz = randomUUID();
  const perf: Record<string, number | string> = {};
  const styles = Math.max(1, Math.ceil(TARGET / 200));
  let profile: Session | undefined;

  const generate = (style: number) =>
    gen.generate(
      biz,
      `g-style-${style}`,
      {
        axes: [
          {
            key: 'colour',
            label: 'Colour',
            values: Array.from({ length: 20 }, (_, i) => `Col${i}`),
          },
          {
            key: 'size',
            label: 'Size',
            values: Array.from({ length: 10 }, (_, i) => `Sz${i}`),
          },
        ],
        styleCode: `W${style}-${run}`,
        barcode: 'internal',
        stockLink: true,
      },
      ownerId,
    );

  /** Median wall time and median lock hold of `runs` calls of `f(k)`. */
  const timed = async (
    name: string,
    runs: number,
    f: (k: number) => Promise<unknown>,
  ) => {
    const ms: number[] = [];
    locks.take();
    for (let k = 0; k < runs; k++) {
      const t0 = performance.now();
      await f(k);
      ms.push(performance.now() - t0);
    }
    const holds = locks.take();
    if (process.env.CATWRITE_STMT === '1' && name !== 'variant edit') {
      process.stdout.write(
        `CATWRITE statements per ${name}:
${locks.statements(runs)}
`,
      );
    }
    perf[`${name} median ms`] = r1(pct(ms, 0.5));
    perf[`${name} p95 ms`] = r1(pct(ms, 0.95));
    perf[`${name} lock hold median ms`] = r1(pct(holds, 0.5));
    perf[`${name} lock holds / call`] = r1(holds.length / runs);
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    const emitter = { emit: () => true } as never;
    gen = new MenuVariantGenerateService(
      prisma,
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      s.stock,
      emitter,
    );
    variants = new MenuVariantService(
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      new AuditLogService(prisma),
      emitter,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `catw-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: biz,
        name: `CATW ${run}`,
        slug: `catw-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
          inventory: { deductFromSales: true },
        },
      },
    });
    await prisma.businessUser.create({
      data: { businessId: biz, userId: ownerId, role: 'restaurant_owner' },
    });
    const blob = shopMenu(styles);
    const head = await seedCatalogFromBlob(prisma, biz, blob);
    await recordMenuRevision(prisma, biz, head.revision, blob);
    locks = await lockTimer();
    const gens: number[] = [];
    for (let i = 0; i < styles; i++) {
      const t0 = performance.now();
      await generate(i);
      gens.push(performance.now() - t0);
    }
    perf['build ms'] = Math.round(gens.reduce((a, b) => a + b, 0));
    perf['generator first style ms'] = Math.round(gens[0]);
    perf['generator last style ms'] = Math.round(gens[gens.length - 1]);
    locks.take();
    for (const t of [
      'catalog_items',
      'catalog_variants',
      'catalog_variant_values',
      'catalog_codes',
      'catalog_stock_state',
      'inventory_items',
      'recipes',
      'recipe_lines',
      'menu_revisions',
    ]) {
      await prisma.$executeRawUnsafe(`ANALYZE ${t}`);
    }
    perf.variants = await prisma.catalogVariant.count({
      where: { item: { catalog: { businessId: biz } } },
    });
  }, 3_600_000);

  afterAll(async () => {
    if (!prisma) return;
    locks?.restore();
    perf['narrowed writes'] = catalogWriteStats.narrowed;
    perf['narrowed fallbacks'] = catalogWriteStats.fallbacks;
    perf['narrowed relocks'] = catalogWriteStats.relocks;
    process.stdout.write(
      `CATWRITE bench (${TARGET}): ${JSON.stringify(perf, null, 1)}\n`,
    );
    await purgeBusinesses(prisma, [biz]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [biz])).toEqual({});
    await prisma.$disconnect();
  }, 600_000);

  it('single writes, bulk writes and lock hold', async () => {
    const style = await s.menu.getItemById(biz, 'g-style-0');
    const vs = style.variants!;
    // Warm-up.
    for (let k = 0; k < 2; k++) {
      await variants.updateVariant(
        biz,
        'g-style-0',
        vs[100 + k].id,
        { price: 900 + k } as never,
        ownerId,
      );
    }
    if (process.env.CATWRITE_PROFILE === '1') {
      profile = new Session();
      profile.connect();
      await profile.post('Profiler.enable');
      await profile.post('Profiler.start');
    }
    locks.statements(1);
    await timed('variant edit', RUNS, (k) =>
      variants.updateVariant(
        biz,
        'g-style-0',
        vs[k].id,
        { price: 1100 + k } as never,
        ownerId,
      ),
    );
    if (process.env.CATWRITE_STMT === '1') {
      process.stdout.write(
        `CATWRITE statements per variant edit:
${locks.statements(RUNS)}
`,
      );
    }
    if (profile) {
      const { profile: prof } = await profile.post('Profiler.stop');
      const file = join(tmpdir(), 'catwrite-edits.cpuprofile');
      writeFileSync(file, JSON.stringify(prof));
      profile.disconnect();
      const self = new Map<string, number>();
      const byId = new Map(prof.nodes.map((n) => [n.id, n]));
      const dt = prof.timeDeltas ?? [];
      (prof.samples ?? []).forEach((id, i) => {
        const cf = byId.get(id)!.callFrame;
        const key = `${cf.functionName || '(anon)'} ${cf.url.split(/[\\/]/).slice(-2).join('/')}:${cf.lineNumber + 1}`;
        self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0));
      });
      const top = [...self.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 40)
        .map(
          ([k, us]) => `${(us / 1000 / RUNS).toFixed(1).padStart(8)} ms  ${k}`,
        );
      process.stdout.write(
        `CATWRITE profile per edit (${file}):\n${top.join('\n')}\n`,
      );
    }
    await timed('item edit', RUNS, (k) =>
      s.menu.updateItem(
        biz,
        `g-plain-${k % 20}`,
        { price: 500 + k } as never,
        ownerId,
      ),
    );
    await timed('bulk price 10 items', Math.max(3, Math.floor(RUNS / 2)), (k) =>
      s.menu.bulkUpdatePrices(
        biz,
        ownerId,
        Array.from({ length: 10 }, (_, i) => ({
          itemId: `g-plain-${i}`,
          newPrice: 600 + k * 10 + i,
        })),
      ),
    );
    await timed('generator (200 variants)', 1, () => generate(styles));
    // RX-17b: the full write path (kill switch on), 3 item edits.
    process.env.CATALOG_NARROW_WRITES = 'off';
    try {
      await timed('item edit (full write)', 3, (k) =>
        s.menu.updateItem(
          biz,
          `g-plain-${k % 20}`,
          { price: 700 + k } as never,
          ownerId,
        ),
      );
    } finally {
      delete process.env.CATALOG_NARROW_WRITES;
    }
  }, 1_800_000);

  it('price book storage and reads', async () => {
    // RX-17b: what every revision written by the edits above stored, and
    // what reading a book back costs (head, and the revision 5 before it).
    const [size] = await prisma.$queryRaw<
      { n: number; avg: number; total: number; deltas: number; dmax: number }[]
    >`SELECT count(*)::int AS n, avg(pg_column_size(pricing))::float8 AS avg,
             sum(pg_column_size(pricing))::float8 AS total,
             (count(*) FILTER (WHERE pricing->>'v' = '3'))::int AS deltas,
             COALESCE(max(pg_column_size(pricing)) FILTER (WHERE pricing->>'v' = '3'), 0)::float8 AS dmax
        FROM menu_revisions WHERE business_id = ${biz}`;
    perf['price book rows'] = size.n;
    perf['price book v3 delta rows'] = size.deltas;
    perf['price book v3 delta max stored bytes'] = Math.round(size.dmax);
    perf['price book stored bytes / revision (avg)'] = Math.round(size.avg);
    perf['price book stored bytes (all revisions)'] = Math.round(size.total);
    const head = await prisma.catalogHead.findFirst({
      where: { businessId: biz },
      select: { revision: true },
    });
    const read = async (revision: number) => {
      const r = (priceBooks as Record<string, unknown>).readPriceBook as
        ((db: unknown, b: string, r: number) => Promise<unknown>) | undefined;
      if (r) return r(prisma, biz, revision);
      const row = await prisma.menuRevision.findUnique({
        where: { businessId_revision: { businessId: biz, revision } },
      });
      return row?.pricing;
    };
    for (const [name, rev] of [
      ['price book read (head)', head!.revision],
      ['price book read (head - 5)', head!.revision - 5],
    ] as const) {
      await read(rev);
      const ms: number[] = [];
      for (let k = 0; k < RUNS; k++) {
        const t0 = performance.now();
        expect(await read(rev)).toBeTruthy();
        ms.push(performance.now() - t0);
      }
      perf[`${name} median ms`] = r1(pct(ms, 0.5));
    }
  }, 1_800_000);

  it('POST orders and GET menu while a variant edit runs', async () => {
    const style = await s.menu.getItemById(biz, 'g-style-0');
    const v = style.variants![123];
    const stock = (await gen.variantStock(biz, 'g-style-0')).find(
      (x) => x.variantId === v.id,
    )!;
    await prisma.inventoryItem.update({
      where: { id: stock.inventoryItemId },
      data: { stockBase: 100000, currentStock: 100000 },
    });
    await s.stock.recompute(
      prisma as never,
      biz,
      { inventoryItemIds: [stock.inventoryItemId] },
      0,
    );
    const quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, biz, new Date()),
      new Date(),
    );
    let n = 0;
    const order = () =>
      s.orders.createOrder(
        biz,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `catw-${run}-${n++}`,
          items: [
            {
              menuItemId: 'g-style-0',
              variantId: v.id,
              name: 'Style 0',
              quantity: 1,
              basePrice: 999,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner', quota },
      );
    const coldMenu = () => new CatalogReader(prisma).menu(biz);
    for (let k = 0; k < 3; k++) await order();
    const base: number[] = [];
    const baseMenu: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      let t0 = performance.now();
      await order();
      base.push(performance.now() - t0);
      t0 = performance.now();
      await coldMenu();
      baseMenu.push(performance.now() - t0);
    }
    const during: number[] = [];
    const duringMenu: number[] = [];
    for (let k = 0; k < Math.max(6, RUNS); k++) {
      let writing = true;
      const w = variants
        .updateVariant(
          biz,
          'g-style-0',
          style.variants![150 + k].id,
          { price: 1300 + k } as never,
          ownerId,
        )
        .finally(() => {
          writing = false;
        });
      // Even rounds: orders back to back for as long as the write runs
      // (the API process is shared: the write's CPU delays them). Odd
      // rounds: one cold menu read started inside the write.
      const o = (async () => {
        await new Promise((r) => setTimeout(r, 2));
        while (writing && k % 2 === 0) {
          const t0 = performance.now();
          await order();
          during.push(performance.now() - t0);
        }
      })();
      const m = (async () => {
        await new Promise((r) => setTimeout(r, 2));
        if (!writing || k % 2 === 0) return;
        const t0 = performance.now();
        await coldMenu();
        duringMenu.push(performance.now() - t0);
      })();
      const diag =
        process.env.CATWRITE_DIAG === '1'
          ? (async () => {
              await new Promise((r) => setTimeout(r, 25));
              const rows = await prisma.$queryRawUnsafe<unknown[]>(
                `SELECT a.pid, a.wait_event_type, a.wait_event, pg_blocking_pids(a.pid) AS blockers,
                        left(regexp_replace(a.query, '\\s+', ' ', 'g'), 160) AS q,
                        (SELECT left(regexp_replace(b.query, '\\s+', ' ', 'g'), 160) FROM pg_stat_activity b
                          WHERE b.pid = (pg_blocking_pids(a.pid))[1]) AS blocker_q
                   FROM pg_stat_activity a
                  WHERE a.datname = current_database() AND a.wait_event_type = 'Lock'`,
              );
              process.stdout.write(`CATWRITE diag: ${JSON.stringify(rows)}\n`);
            })()
          : Promise.resolve();
      await Promise.all([w, o, m, diag]);
    }
    perf['POST orders idle median ms'] = r1(pct(base, 0.5));
    const idle: number[] = [];
    for (let k = 0; k < 40; k++) {
      const t0 = performance.now();
      await order();
      idle.push(performance.now() - t0);
    }
    perf['POST orders idle (40) median ms'] = r1(pct(idle, 0.5));
    perf['POST orders idle (40) p95 ms'] = r1(pct(idle, 0.95));
    perf['POST orders during edit median ms'] = r1(pct(during, 0.5));
    perf['POST orders during edit p95 ms'] = r1(pct(during, 0.95));
    perf['POST orders during edit max ms'] = r1(Math.max(...during));
    perf['POST orders during edit count'] = during.length;
    perf['GET menu cold idle median ms'] = r1(pct(baseMenu, 0.5));
    perf['GET menu cold during edit median ms'] = r1(pct(duringMenu, 0.5));
  }, 1_800_000);
});

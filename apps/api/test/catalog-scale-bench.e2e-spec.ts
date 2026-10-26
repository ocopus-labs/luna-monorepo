/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB benchmark: narrowing after expects */
// RX-17 benchmark (retail-erp-plan §6 Lane C, CAT-10a), against a REAL
// database (pos_test), through the real Menu, Order and inventory services.
//
// Two throwaway businesses with the same shape of item (one style of 200
// stock-linked variants is sold): a SMALL catalog (that one style + a few
// plain items) and a LARGE one (RX17_BENCH_VARIANTS variants, default 3,000;
// 20,000 for the retail-scale run). Reported, per catalog:
//   - GET menu cold (fresh reader) and warm, statements, JSON size;
//   - delta catalog (`changes?since=`) after one variant price edit;
//   - POST orders with one variant line: statements, median / p95 of N runs.
// The plan's budget (CAT-7a/RX-17): POST orders at 3k variants ≤ +20 % of
// the small catalog. Asserted with a loose ceiling only (machine noise).
//
// Opt-in twice (it writes thousands of rows): pos_test AND RX17_BENCH=1.
//
//   . /d/ocopus/tmp-inv/testdb/use-test-db.sh
//   RX17_BENCH=1 RX17_BENCH_VARIANTS=20000 pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-scale-bench.e2e-spec.ts --forceExit
//
// RX17_PROFILE=1 also writes a CPU profile of the large catalog's order
// loops to $TMPDIR/rx17-orders-<small|large>.cpuprofile (the top self-time frames are
// printed).
import { randomBytes, randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Session } from 'inspector/promises';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  CatalogReader,
  CatalogRepository,
  changedItemIds,
} from 'src/modules/catalog';
import {
  applyCatalogDelta,
  compareMenuItems,
  type CatalogDeltaChanges,
} from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url) && process.env.RX17_BENCH === '1';
const d = enabled ? describe : describe.skip;
const TARGET = Number(process.env.RX17_BENCH_VARIANTS ?? 3000);
const RUNS = Number(process.env.RX17_BENCH_RUNS ?? 21);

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
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `g-plain-${i}`,
      categoryId: 'c-wear',
      name: `Plain ${i}`,
      price: 499,
      isAvailable: true,
    })),
    ...Array.from({ length: styles }, (_, s) => ({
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
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
};

/**
 * RX17_STMT=1: client-side latency per statement text (incl. the wire),
 * attributed to the tag set when it was issued.
 */
async function statementTimer() {
  const { Client } = await import('pg');
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const orig = Client.prototype.query;
  const acc = new Map<string, Map<string, number>>();
  let tag = '';
  const add = (t: string, text: string, ms: number) => {
    const m = acc.get(t) ?? new Map<string, number>();
    m.set(text, (m.get(text) ?? 0) + ms);
    acc.set(t, m);
  };
  Client.prototype.query = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as string | { text?: string };
    const text = String(typeof first === 'string' ? first : first?.text)
      .replace(/\s+/g, ' ')
      .slice(0, Number(process.env.RX17_STMT_LEN ?? 90));
    const t0 = performance.now();
    const at = tag;
    const cb = args[args.length - 1];
    if (typeof cb === 'function') {
      args[args.length - 1] = (...x: unknown[]) => {
        add(at, text, performance.now() - t0);
        return (cb as (...a: unknown[]) => unknown)(...x);
      };
    }
    const r = (orig as (...a: unknown[]) => unknown).apply(this, args);
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      void (r as Promise<unknown>).then(
        () => add(at, text, performance.now() - t0),
        () => undefined,
      );
    }
    return r;
  } as typeof Client.prototype.query;
  return {
    setTag: (t: string) => {
      tag = t;
    },
    report: (n: number) => {
      Client.prototype.query = orig;
      for (const [t, m] of acc) {
        const sum = [...m.values()].reduce((x, y) => x + y, 0) / n;
        const top = [...m.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([q, v]) => `${(v / n).toFixed(2).padStart(7)} ms  ${q}`);
        const head = `RX-17 statements ${t}: ${sum.toFixed(1)} ms/order`;
        process.stdout.write([head, ...top, ''].join(String.fromCharCode(10)));
      }
    },
  };
}

d('RX-17 catalog scale benchmark on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let gen: MenuVariantGenerateService;
  let variants: MenuVariantService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const small = randomUUID();
  const large = randomUUID();
  const perf: Record<string, Record<string, number | string>> = {};
  const orders: Partial<
    Record<'small' | 'large', (k: number) => Promise<unknown>>
  > = {};

  const mkBusiness = async (id: string, tag: string) => {
    await prisma.business.create({
      data: {
        id,
        name: `RX17 ${tag} ${run}`,
        slug: `rx17-${tag}-${run}`,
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
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  };

  const build = async (id: string, tag: string, styles: number) => {
    await mkBusiness(id, tag);
    const blob = shopMenu(styles);
    const menu = await seedCatalogFromBlob(prisma, id, blob);
    await recordMenuRevision(prisma, id, menu.revision, blob);
    const colours = Array.from({ length: 20 }, (_, i) => `Col${i}`);
    const sizes = Array.from({ length: 10 }, (_, i) => `Sz${i}`);
    const t0 = performance.now();
    for (let i = 0; i < styles; i++) {
      await gen.generate(
        id,
        `g-style-${i}`,
        {
          axes: [
            { key: 'colour', label: 'Colour', values: colours },
            { key: 'size', label: 'Size', values: sizes },
          ],
          styleCode: `B${tag[0]}${i}-${run}`,
          barcode: 'internal',
          stockLink: true,
        },
        ownerId,
      );
    }
    return performance.now() - t0;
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
      data: { id: ownerId, email: `rx17-${run}@example.test`, name: 'Owner' },
    });
    const styles = Math.max(1, Math.ceil(TARGET / 200));
    perf.small = { buildMs: Math.round(await build(small, 'small', 1)) };
    perf.large = { buildMs: Math.round(await build(large, 'large', styles)) };
    // Steady state: the build just inserted thousands of rows; without fresh
    // statistics the planner can pick a scan for a business it thinks is
    // empty (seen: the sale's recipe lookup at 14 ms instead of 0.7 ms
    // until autovacuum analysed). A catalog that grew normally has them.
    for (const t of [
      'recipes',
      'recipe_lines',
      'inventory_items',
      'catalog_items',
      'catalog_variants',
      'catalog_variant_values',
      'catalog_codes',
      'catalog_stock_state',
      'menu_revisions',
    ]) {
      await prisma.$executeRawUnsafe(`ANALYZE ${t}`);
    }
  }, 3_600_000);

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`RX-17 bench: ${JSON.stringify(perf, null, 1)}\n`);
    await purgeBusinesses(prisma, [small, large]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [small, large])).toEqual({});
    await prisma.$disconnect();
  }, 600_000);

  const measure = async (
    id: string,
    tag: 'small' | 'large',
    profile = false,
  ) => {
    const p = perf[tag];
    p.variants = await prisma.catalogVariant.count({
      where: { item: { catalog: { businessId: id } } },
    });

    // GET menu: cold (fresh reader, empty cache) and warm.
    let t0 = performance.now();
    await new CatalogReader(prisma).menu(id);
    p['GET menu cold ms'] = Math.round(performance.now() - t0);
    await s.menu.getMenu(id);
    t0 = performance.now();
    const { result: menu, count } = await countQueries(() =>
      s.menu.getMenu(id),
    );
    p['GET menu warm ms'] = +(performance.now() - t0).toFixed(1);
    p['GET menu warm statements'] = count;
    p['menu JSON KB'] = Math.round(JSON.stringify(menu).length / 1024);

    // The order: one variant line of style 0 (200 variants, stock-linked).
    const style = await s.menu.getItemById(id, 'g-style-0');
    const v = style.variants![123];
    const stock = (await gen.variantStock(id, 'g-style-0')).find(
      (x) => x.variantId === v.id,
    )!;
    await prisma.inventoryItem.update({
      where: { id: stock.inventoryItemId },
      data: { stockBase: 100000, currentStock: 100000 },
    });
    await s.stock.recompute(
      prisma as never,
      id,
      { inventoryItemIds: [stock.inventoryItemId] },
      0,
    );
    const quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, id, new Date()),
      new Date(),
    );
    const order = (k: number) =>
      s.orders.createOrder(
        id,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `rx17-${run}-${tag}-${k}`,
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
    // Warm-up (JIT, caches), then measured runs.
    for (let k = 0; k < 3; k++) await order(-1 - k);
    let session: Session | undefined;
    if (profile) {
      session = new Session();
      session.connect();
      await session.post('Profiler.enable');
      await session.post('Profiler.start');
    }
    const ms: number[] = [];
    let statements = 0;
    for (let k = 0; k < RUNS; k++) {
      t0 = performance.now();
      const { count: c } = await countQueries(() => order(k));
      ms.push(performance.now() - t0);
      statements = c;
    }
    if (session) {
      const { profile: prof } = await session.post('Profiler.stop');
      const file = join(tmpdir(), `rx17-orders-${tag}.cpuprofile`);
      writeFileSync(file, JSON.stringify(prof));
      session.disconnect();
      // Top self-time frames.
      const self = new Map<string, number>();
      const byId = new Map(prof.nodes.map((n) => [n.id, n]));
      const dt = prof.timeDeltas ?? [];
      (prof.samples ?? []).forEach((id, i) => {
        const n = byId.get(id)!;
        const cf = n.callFrame;
        const key = `${cf.functionName || '(anon)'} ${cf.url.split(/[\\/]/).slice(-2).join('/')}:${cf.lineNumber + 1}`;
        self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0));
      });
      const top = [...self.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30)
        .map(([k, us]) => `${(us / 1000).toFixed(1).padStart(8)} ms  ${k}`);
      process.stdout.write(`RX-17 profile (${file}):\n${top.join('\n')}\n`);
    }
    p['POST orders statements'] = statements;
    p['POST orders median ms'] = +pct(ms, 0.5).toFixed(1);
    p['POST orders p95 ms'] = +pct(ms, 0.95).toFixed(1);

    // Delta: one variant price edit, then the change set since the revision
    // before it; applied to the held menu it equals the fresh menu.
    const held = JSON.parse(JSON.stringify(await s.menu.getMenu(id))) as {
      revision: number;
      items: unknown[];
    };
    t0 = performance.now();
    await variants.updateVariant(
      id,
      'g-style-0',
      style.variants![5].id,
      { price: 1111 } as never,
      ownerId,
    );
    p['variant edit (write) ms'] = Math.round(performance.now() - t0);
    const editTimes: number[] = [];
    for (let k = 0; k < 5; k++) {
      t0 = performance.now();
      await variants.updateVariant(
        id,
        'g-style-0',
        style.variants![10 + k].id,
        { price: 1200 + k } as never,
        ownerId,
      );
      editTimes.push(performance.now() - t0);
    }
    p['variant edit (write) median ms'] = Math.round(pct(editTimes, 0.5));
    const fresh = JSON.parse(JSON.stringify(await s.menu.getMenu(id))) as {
      items: unknown[];
    };
    // The writer's added work: the effective-menu item diff (RX-17).
    t0 = performance.now();
    changedItemIds(held, fresh);
    p['changedItemIds (full menu, pure) ms'] = +(
      performance.now() - t0
    ).toFixed(1);
    const times: number[] = [];
    let delta: unknown;
    let dc = 0;
    for (let k = 0; k < 5; k++) {
      t0 = performance.now();
      const r = await countQueries(() =>
        s.menu.getCatalogChanges(id, held.revision),
      );
      times.push(performance.now() - t0);
      delta = r.result;
      dc = r.count;
    }
    p['delta (6 revisions, 2 items) median ms'] = +pct(times, 0.5).toFixed(1);
    p['delta statements'] = dc;
    p['delta JSON KB'] = +(JSON.stringify(delta).length / 1024).toFixed(1);
    const applied = applyCatalogDelta(
      held,
      JSON.parse(JSON.stringify(delta)) as CatalogDeltaChanges,
    );
    const sort = (m: { items: unknown[] }) =>
      [...m.items].sort(compareMenuItems);
    expect(sort(applied)).toEqual(sort(fresh));
    orders[tag] = order;
    return { ms, statements };
  };

  it('small catalog', async () => {
    await measure(small, 'small', process.env.RX17_PROFILE === '1');
  }, 600_000);

  it('large catalog (POST orders ≤ +20 % of small, reported)', async () => {
    const { statements } = await measure(
      large,
      'large',
      process.env.RX17_PROFILE === '1',
    );
    expect(statements).toBe(perf.small['POST orders statements']);
    const ratio =
      Number(perf.large['POST orders median ms']) /
      Number(perf.small['POST orders median ms']);
    perf.large['POST orders median vs small'] = +ratio.toFixed(2);
    // Loose: a regression guard, the recorded numbers are the benchmark.
    expect(ratio).toBeLessThan(2);
  }, 1_800_000);

  it('interleaved POST orders (small, large alternately: same machine noise)', async () => {
    const a: number[] = [];
    const b: number[] = [];
    const timer =
      process.env.RX17_STMT === '1' ? await statementTimer() : undefined;
    for (let k = 0; k < RUNS; k++) {
      timer?.setTag('small');
      let t = performance.now();
      await orders.small!(5000 + k);
      a.push(performance.now() - t);
      timer?.setTag('large');
      t = performance.now();
      await orders.large!(5000 + k);
      b.push(performance.now() - t);
    }
    timer?.report(RUNS);
    perf.interleaved = {
      runs: RUNS,
      'small median ms': +pct(a, 0.5).toFixed(1),
      'large median ms': +pct(b, 0.5).toFixed(1),
      'small p95 ms': +pct(a, 0.95).toFixed(1),
      'large p95 ms': +pct(b, 0.95).toFixed(1),
      'large vs small (median)': +(pct(b, 0.5) / pct(a, 0.5)).toFixed(2),
    };
  }, 1_800_000);
});

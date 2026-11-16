// RX-37 HQ reporting at chain scale (retail-erp-plan §6 RX-37: "50 outlets
// ≤ 2 s"), against a REAL database (pos_test): 50 outlets × 20,000 stock
// items (1M rows), 30 rolled-up days of sales each, a brand catalog of
// 20,000 styles. Prints each endpoint's wall time and statement count, and
// fails above the budget. It writes ~1M rows, so it runs only on demand:
//
//   HQ_PERF=1 DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/hq-perf.e2e-spec.ts
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { HqReportingService } from 'src/modules/franchise';
import { coverOutlets } from './helpers/franchise-coverage';
import { purgeBusinesses } from './helpers/golden-cleanup';

/** Joined (and, as ML-1 needs, created) at `iso`. */
const joinedSince = (iso: string) => ({
  franchiseJoinedAt: new Date(iso),
  createdAt: new Date(iso),
});

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url) && process.env.HQ_PERF === '1';
const d = enabled ? describe : describe.skip;

const OUTLETS = 50;
const SKUS = 20_000;
const BUDGET_MS = 2_000;

d('RX-37 HQ at 50 outlets × 20k SKUs on pos_test', () => {
  jest.setTimeout(900_000);
  let prisma: PrismaService;
  let hq: HqReportingService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const ids = Array.from({ length: OUTLETS }, () => randomUUID());
  let statements = 0;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    hq = new HqReportingService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `hqp-${run}@example.test`, name: 'HQ' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Perf ${run}`,
        slug: `hqp-${run}`,
        ownerId,
      },
    });
    await prisma.franchiseUser.create({
      data: {
        franchiseId,
        userId: ownerId,
        role: 'franchise_owner',
        status: 'active',
      },
    });
    await prisma.business.createMany({
      data: ids.map((id, i) => ({
        id,
        name: `Outlet ${String(i).padStart(2, '0')} ${run}`,
        slug: `hqp-${i}-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        franchiseId,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        ...joinedSince('2026-01-01T00:00:00Z'),
      })),
    });
    await coverOutlets(prisma, ids);
    for (const id of ids) {
      await prisma.$executeRaw`
        INSERT INTO inventory_items (id, business_id, name, sku, category, current_stock,
               minimum_stock, unit, cost_per_unit, total_value, kind, base_unit, display_unit,
               stock_base, avg_cost_base, updated_at)
        SELECT gen_random_uuid()::text, ${id}, 'Item ' || g, 'SKU-' || lpad(g::text, 6, '0'),
               'retail', 0, 0, 'piece', 0, 0, 'retail', 'pc', 'piece',
               (g % 37), 100 + (g % 400), now()
          FROM generate_series(1, ${SKUS}) g`;
      // Every brand style linked to its stock item (base recipe, one line).
      await prisma.$executeRaw`
        INSERT INTO recipes (id, business_id, owner_type, menu_item_id, mode, updated_at)
        SELECT gen_random_uuid()::text, ${id}, 'catalog_item', 'm-' || g, 'base', now()
          FROM generate_series(1, ${SKUS}) g`;
      await prisma.$executeRaw`
        INSERT INTO recipe_lines (id, business_id, recipe_id, inventory_item_id, qty, unit, qty_base)
        SELECT gen_random_uuid()::text, ${id}, r.id, i.id, 1, 'pc', 1
          FROM recipes r
          JOIN inventory_items i
            ON i.business_id = r.business_id
           AND i.sku = 'SKU-' || lpad(substr(r.menu_item_id, 3), 6, '0')
         WHERE r.business_id = ${id}`;
      // 30 closed, computed days of sales (rolled up).
      await prisma.$executeRaw`
        INSERT INTO sales_daily (business_id, business_day, currency, order_source,
               invoice_count, invoice_value, taxable_value, tax)
        SELECT ${id}, (current_date - g), 'INR', 'pos', 40, 40000, 38000, 2000
          FROM generate_series(1, 30) g`;
      await prisma.$executeRaw`
        INSERT INTO sales_daily_days (business_id, business_day, time_zone, computed_at)
        SELECT ${id}, (current_date - g), 'Asia/Kolkata', now()
          FROM generate_series(1, 30) g`;
      await prisma.$executeRaw`
        INSERT INTO sales_daily_items (business_id, business_day, currency, item_key,
               category_key, menu_item_id, last_name, last_at, quantity, item_value)
        SELECT ${id}, (current_date - d), 'INR', 'm-' || g, '', 'm-' || g, 'Style ' || g,
               now(), (g % 7) + 1, ((g % 7) + 1) * 999
          FROM generate_series(1, 30) d, generate_series(1, 200) g`;
    }
    const catalogId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO catalogs (id, franchise_id, currency, price_policy, locked_fields, updated_at)
      VALUES (${catalogId}, ${franchiseId}, 'INR', 'free', '{}'::text[], now())`;
    await prisma.$executeRaw`
      INSERT INTO catalog_categories (catalog_id, id, name, updated_at)
      VALUES (${catalogId}, 'c-1', 'All', now())`;
    await prisma.$executeRaw`
      INSERT INTO catalog_items (catalog_id, id, category_id, name, price, updated_at)
      SELECT ${catalogId}, 'm-' || g, 'c-1', 'Style ' || lpad(g::text, 6, '0'), 999, now()
        FROM generate_series(1, ${SKUS}) g`;
    await prisma.$executeRawUnsafe('ANALYZE inventory_items');
    await prisma.$executeRawUnsafe('ANALYZE sales_daily_items');
    await prisma.$executeRawUnsafe('ANALYZE recipes');
    await prisma.$executeRawUnsafe('ANALYZE recipe_lines');

    // Count statements through the client.
    const raw = prisma.$queryRaw.bind(prisma);
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = (
      ...args: Parameters<typeof raw>
    ) => {
      statements += 1;
      return raw(...args);
    };
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$executeRaw`DELETE FROM catalogs WHERE franchise_id = ${franchiseId}`;
    await purgeBusinesses(prisma, ids);
    await prisma.franchiseUser.deleteMany({ where: { franchiseId } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const timed = async (label: string, fn: () => Promise<unknown>) => {
    await fn(); // warm (plans, pool)
    statements = 0;
    const t0 = Date.now();
    await fn();
    const ms = Date.now() - t0;
    console.log(`${label}: ${ms} ms, ${statements} raw statements`);
    expect(ms).toBeLessThan(BUDGET_MS);
  };

  it('stock by SKU: first page (with whole-outlet totals) and a later page', async () => {
    await timed('stock sku p1', () =>
      hq.stock(franchiseId, ownerId, { by: 'sku' }),
    );
    await timed('stock sku p2', () =>
      hq.stock(franchiseId, ownerId, { by: 'sku', after: 'SKU-010000' }),
    );
    await timed('stock sku search', () =>
      hq.stock(franchiseId, ownerId, { by: 'sku', q: '0199' }),
    );
  });

  it('stock by style, with variants', async () => {
    await timed('stock style p1', () =>
      hq.stock(franchiseId, ownerId, { by: 'style', variants: true }),
    );
  });

  it('sales, trend, top items, compare and today over a month', async () => {
    const month = { period: 'month' };
    await timed('today', () => hq.today(franchiseId, ownerId));
    await timed('sales month', () => hq.sales(franchiseId, ownerId, month));
    await timed('trend month', () => hq.trend(franchiseId, ownerId, month));
    await timed('top-items month', () =>
      hq.topItems(franchiseId, ownerId, month),
    );
    await timed('compare month', () => hq.compare(franchiseId, ownerId, month));
  });
});

// RX-43 HQ transfers / purchasing / stock health at chain scale
// (retail-erp-plan §6 RX-43, the RX-37 budget: "50 outlets ≤ 2 s"), against
// a REAL database (pos_test): 50 outlets, each with 2,000 stock items (200
// on reorder rules), 400 transfers with 5 lines (to the next outlet), 400
// purchase orders, 300 direct receipts with 3 lines, 40 suppliers and 300
// posted bills. Prints each endpoint's wall time and statement count, and
// fails above the budget. It writes ~250k rows, so it runs only on demand:
//
//   HQ_PERF=1 DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/hq-oversight-perf.e2e-spec.ts
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { HqOversightService } from 'src/modules/franchise';
import { ReplenishmentService } from 'src/modules/replenishment';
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
const ITEMS = 2_000;
const BUDGET_MS = 2_000;

d('RX-43 HQ oversight at 50 outlets on pos_test', () => {
  jest.setTimeout(900_000);
  let prisma: PrismaService;
  let hq: HqOversightService;
  let replenish: ReplenishmentService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const ids = Array.from({ length: OUTLETS }, () => randomUUID());
  let statements = 0;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    hq = new HqOversightService(prisma);
    replenish = new ReplenishmentService(prisma, {} as never, {} as never);
    // A run that was killed leaves its brand behind: clear it first.
    const stale = await prisma.franchise.findMany({
      where: { slug: { startsWith: 'hqo-' } },
      select: { id: true, ownerId: true },
    });
    for (const f of stale) {
      const bs = await prisma.business.findMany({
        where: { franchiseId: f.id },
        select: { id: true },
      });
      await purgeBusinesses(
        prisma,
        bs.map((b) => b.id),
      );
      await prisma.franchiseUser.deleteMany({ where: { franchiseId: f.id } });
      await prisma.franchise.deleteMany({ where: { id: f.id } });
      await prisma.user.deleteMany({ where: { id: f.ownerId } });
    }
    await prisma.user.create({
      data: { id: ownerId, email: `hqo-${run}@example.test`, name: 'HQ' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Perf ${run}`,
        slug: `hqo-${run}`,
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
        slug: `hqo-${i}-${run}`,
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
    for (const [i, id] of ids.entries()) {
      const next = ids[(i + 1) % OUTLETS];
      await prisma.$executeRaw`
        INSERT INTO inventory_items (id, business_id, name, sku, category, current_stock,
               minimum_stock, unit, cost_per_unit, total_value, kind, base_unit, display_unit,
               stock_base, avg_cost_base, updated_at)
        SELECT ${id} || '-i' || g, ${id}, 'Item ' || g, 'SKU-' || lpad(g::text, 6, '0'),
               'retail', 0, 0, 'piece', 0, 0, 'retail', 'pc', 'piece',
               (g % 37) - 3, 100 + (g % 400), now()
          FROM generate_series(1, ${ITEMS}) g`;
      await prisma.$executeRaw`
        INSERT INTO auto_reorder_rules (id, business_id, inventory_item_id, reorder_point,
               reorder_quantity, max_level, mode, source)
        SELECT gen_random_uuid()::text, ${id}, ${id} || '-i' || g, 10, 5, 30,
               CASE WHEN g % 2 = 0 THEN 'velocity' ELSE 'fixed' END, 'supplier'
          FROM generate_series(1, 200) g`;
      await prisma.$executeRaw`
        INSERT INTO stock_transfers (id, business_id, to_business_id, status,
               created_in_business_id, create_key, create_hash, created_by, created_at,
               dispatched_at, challan_number, closed_at, value_sent, value_received,
               value_short, updated_at)
        SELECT ${id} || '-t' || g, ${id}, ${next},
               (ARRAY['requested','approved','in_transit','received','cancelled'])[1 + g % 5],
               ${id}, 'k' || g, 'h', ${ownerId}, now() - (g || ' hours')::interval,
               CASE WHEN g % 5 IN (2, 3) THEN now() - (g || ' hours')::interval END,
               CASE WHEN g % 5 IN (2, 3) THEN 'T' || g END,
               CASE WHEN g % 5 = 3 THEN now() - ((g / 2) || ' hours')::interval END,
               CASE WHEN g % 5 IN (2, 3) THEN 500 ELSE 0 END,
               CASE WHEN g % 5 = 3 THEN 450 ELSE 0 END,
               CASE WHEN g % 5 = 3 THEN 50 ELSE 0 END,
               now()
          FROM generate_series(1, 400) g`;
      await prisma.$executeRaw`
        INSERT INTO stock_transfer_lines (id, business_id, transfer_id, line_no, from_item_id,
               sku, name, base_unit, qty_requested_base, qty_sent_base, unit_cost_base,
               qty_received_base, qty_short_base)
        SELECT gen_random_uuid()::text, ${id}, ${id} || '-t' || g, n, ${id} || '-i' || n,
               'SKU-' || lpad(n::text, 6, '0'), 'Item ' || n, 'pc', 2, 2, 50,
               CASE WHEN g % 5 = 3 THEN 1 ELSE 0 END,
               CASE WHEN g % 5 = 3 THEN 1 ELSE 0 END
          FROM generate_series(1, 400) g, generate_series(1, 5) n`;
      await prisma.$executeRaw`
        INSERT INTO suppliers (id, business_id, name, name_key, created_by, opening_balance,
               opening_balance_on, opening_balance_currency, credit_days)
        SELECT ${id} || '-s' || g, ${id}, 'Supplier ' || g, 'supplier ' || g, ${ownerId},
               CASE WHEN g % 4 = 0 THEN 1000 ELSE 0 END,
               CASE WHEN g % 4 = 0 THEN current_date - 40 END,
               CASE WHEN g % 4 = 0 THEN 'INR' END, 30
          FROM generate_series(1, 40) g`;
      await prisma.$executeRaw`
        INSERT INTO purchase_orders (id, business_id, supplier_id, number, order_number,
               status, order_date, expected_date, total_amount, taxable_amount, created_by,
               updated_at)
        SELECT gen_random_uuid()::text, ${id}, ${id} || '-s' || (1 + g % 40), g, 'PO-' || g,
               (ARRAY['draft','pending_approval','sent','partially_received','received','cancelled'])[1 + g % 6],
               current_date - (g % 60), current_date - (g % 60) + 7, 1000, 1000, ${ownerId}, now()
          FROM generate_series(1, 400) g`;
      await prisma.$executeRaw`
        INSERT INTO purchase_receipts (id, business_id, kind, number, supplier_id,
               received_by, goods_value, landed_value, freight_amount, received_at)
        SELECT ${id} || '-r' || g, ${id}, 'direct', g, ${id} || '-s' || (1 + g % 40),
               ${ownerId}, 300, 350, 50, now() - (g || ' hours')::interval
          FROM generate_series(1, 300) g`;
      await prisma.$executeRaw`
        INSERT INTO purchase_receipt_lines (id, business_id, receipt_id, inventory_item_id,
               qty, qty_base, unit_cost, unit_cost_base, value, received_total_base,
               variance_pct, verdict, billed_qty)
        SELECT gen_random_uuid()::text, ${id}, ${id} || '-r' || g, ${id} || '-i' || n,
               10, 10, 10, 10, 100, 10, 0, 'within',
               CASE WHEN g % 3 = 0 THEN 10 ELSE 0 END
          FROM generate_series(1, 300) g, generate_series(1, 3) n`;
      await prisma.$executeRaw`
        INSERT INTO purchase_bills (id, business_id, number, supplier_id, supplier_invoice_no,
               supplier_invoice_key, supplier_invoice_date, financial_year, due_date,
               credit_days, status, match_status, taxable_amount, total_amount, grn_value,
               variance_amount, revalued_amount, paid_amount, created_by, posted_at, updated_at)
        SELECT gen_random_uuid()::text, ${id}, g, ${id} || '-s' || (1 + g % 40),
               'INV-' || g, 'INV-' || g, current_date - (g % 120), '2026-27',
               current_date - (g % 120) + 30, 30, 'posted', 'matched', 1000, 1000, 1000,
               0, 0, CASE WHEN g % 3 = 0 THEN 1000 ELSE 250 END, ${ownerId}, now(), now()
          FROM generate_series(1, 300) g`;
    }
    for (const t of [
      'inventory_items',
      'auto_reorder_rules',
      'stock_transfers',
      'stock_transfer_lines',
      'suppliers',
      'purchase_orders',
      'purchase_receipts',
      'purchase_receipt_lines',
      'purchase_bills',
    ]) {
      await prisma.$executeRawUnsafe(`ANALYZE ${t}`);
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- counting wrapper
    const raw = prisma.$queryRaw.bind(prisma);
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = (
      ...args: Parameters<typeof raw>
    ) => {
      statements += 1;
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- counting wrapper
      return raw(...args);
    };
  });

  afterAll(async () => {
    if (!prisma) return;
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
    const out = await fn();
    const ms = Date.now() - t0;
    console.log(`${label}: ${ms} ms, ${statements} raw statements`);
    expect(ms).toBeLessThan(BUDGET_MS);
    return out;
  };

  it('transfers: open list, in transit, discrepancies over 92 days', async () => {
    const open = (await timed('transfers open', () =>
      hq.transfers(franchiseId, ownerId, {}),
    )) as Awaited<ReturnType<HqOversightService['transfers']>>;
    expect(open.outlets).toHaveLength(OUTLETS);
    expect(open.summary.inTransit).toBe(OUTLETS * 80);
    await timed('transfers discrepancy 92d', () =>
      hq.transfers(franchiseId, ownerId, { state: 'discrepancy', days: 92 }),
    );
  });

  it('purchasing', async () => {
    const p = (await timed('purchasing', () =>
      hq.purchasing(franchiseId, ownerId, {}),
    )) as Awaited<ReturnType<HqOversightService['purchasing']>>;
    expect(p.outlets).toHaveLength(OUTLETS);
    // Every receipt still has its freight to bill; a third have all goods billed.
    expect(p.outlets[0].receiptsToBill).toBe(300);
  });

  it('stock health', async () => {
    const h = (await timed('stock health', () =>
      replenish.hqStockHealth(franchiseId, ownerId),
    )) as Awaited<ReturnType<ReplenishmentService['hqStockHealth']>>;
    expect(h.outlets).toHaveLength(OUTLETS);
    expect(h.outlets[0].rules).toBe(200);
  });
});

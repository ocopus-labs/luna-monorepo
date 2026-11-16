// RX-44 HQ profit and loss at chain scale (retail-erp-plan §6 RX-44, the
// RX-37 budget: "50 outlets ≤ 2 s"), against a REAL database (pos_test):
// 50 outlets, each with 3,000 sale entries (5 lines: cash, sales, output
// tax, cost of goods sold, stock) over the last 92 days, 60 expense entries
// and 40 branch transfer invoices to the next outlet (with their stock
// transfer rows, so the eliminations run on real joins). ~165k entries and
// ~770k lines. Prints each read's wall time and statement count, and fails
// above the budget. On demand only:
//
//   HQ_PERF=1 DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/hq-pnl-perf.e2e-spec.ts
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { HqPnlService } from 'src/modules/franchise';
import { LedgerService } from 'src/modules/ledger';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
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
const SALES = 3_000;
const TRANSFERS = 40;
const BUDGET_MS = 2_000;
const TZ = 'Asia/Kolkata';

const HEADS: Array<[string, string, string, string]> = [
  ['cash', 'Cash in hand', 'asset', 'cash'],
  ['inventory', 'Stock in hand', 'asset', 'stock_in_hand'],
  ['sales.gst.5', 'Sales @ 5%', 'income', 'sales'],
  ['tax.output.cgst.2.5', 'Output CGST @ 2.5%', 'liability', 'duties_taxes'],
  ['cogs', 'Cost of goods sold', 'expense', 'direct_expenses'],
  ['expense.cat.rent', 'Rent', 'expense', 'indirect_expenses'],
  ['sales.branch_transfer', 'Branch transfer sales', 'income', 'sales'],
];

d('RX-44 HQ P&L at 50 outlets on pos_test', () => {
  jest.setTimeout(1_800_000);
  let prisma: PrismaService;
  let hq: HqPnlService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const ids = Array.from({ length: OUTLETS }, () => randomUUID());
  let statements = 0;
  const today = formatDateOnlyInTz(new Date(), TZ);

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    hq = new HqPnlService(prisma);
    const stale = await prisma.franchise.findMany({
      where: { slug: { startsWith: 'hqpl-' } },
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
      data: { id: ownerId, email: `hqpl-${run}@example.test`, name: 'HQ' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `PL ${run}`,
        slug: `hqpl-${run}`,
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
        slug: `hqpl-${i}-${run}`,
        type: 'retail',
        timezone: TZ,
        currency: 'INR',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        franchiseId,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        ...joinedSince('2025-01-01T00:00:00Z'),
      })),
    });
    await coverOutlets(prisma, ids);

    for (const [i, id] of ids.entries()) {
      const next = ids[(i + 1) % OUTLETS];
      for (const [code, name, type, group] of HEADS) {
        await prisma.$executeRaw`
          INSERT INTO ledger_accounts (id, business_id, code, name, type, group_code)
          VALUES (${`${id}-${code}`}, ${id}, ${code}, ${name}, ${type}, ${group})`;
      }
      const acc = (code: string) => `${id}-${code}`;
      await prisma.$transaction([
        // Sales: Dr cash 105, Cr sales 100, Cr tax 5; Dr COGS 60, Cr stock 60.
        prisma.$executeRaw`
          INSERT INTO journal_entries (id, business_id, currency, entry_date, document_date,
                 kind, source_type, source_id, unit_key, narration)
          SELECT ${id} || '-s' || g, ${id}, 'INR',
                 ${today}::date - (g % 92), ${today}::date - (g % 92),
                 'posting', 'sales_invoice', ${id} || '-o' || g, 'order:' || ${id} || '-o' || g,
                 'Invoice ' || g
            FROM generate_series(1, ${SALES}) g`,
        prisma.$executeRaw`
          INSERT INTO journal_lines (id, entry_id, business_id, account_id, line_no, debit, credit)
          SELECT gen_random_uuid()::text, ${id} || '-s' || g, ${id}, x.acc, x.n, x.dr, x.cr
            FROM generate_series(1, ${SALES}) g,
                 (VALUES (${acc('cash')}, 1, 105.00, 0.00),
                         (${acc('sales.gst.5')}, 2, 0.00, 100.00),
                         (${acc('tax.output.cgst.2.5')}, 3, 0.00, 5.00),
                         (${acc('cogs')}, 4, 60.00, 0.00),
                         (${acc('inventory')}, 5, 0.00, 60.00)) AS x(acc, n, dr, cr)`,
        // Expenses: rent 1,000 every day and a half.
        prisma.$executeRaw`
          INSERT INTO journal_entries (id, business_id, currency, entry_date, document_date,
                 kind, source_type, source_id, unit_key, narration)
          SELECT ${id} || '-e' || g, ${id}, 'INR',
                 ${today}::date - (g * 3 / 2), ${today}::date - (g * 3 / 2),
                 'posting', 'expense', ${id} || '-x' || g, 'expense:' || ${id} || '-x' || g, 'Rent'
            FROM generate_series(1, 60) g`,
        prisma.$executeRaw`
          INSERT INTO journal_lines (id, entry_id, business_id, account_id, line_no, debit, credit)
          SELECT gen_random_uuid()::text, ${id} || '-e' || g, ${id}, x.acc, x.n, x.dr, x.cr
            FROM generate_series(1, 60) g,
                 (VALUES (${acc('expense.cat.rent')}, 1, 1000.00, 0.00),
                         (${acc('cash')}, 2, 0.00, 1000.00)) AS x(acc, n, dr, cr)`,
        // Branch transfer invoices to the next outlet (source side).
        prisma.$executeRaw`
          INSERT INTO stock_transfers (id, business_id, to_business_id, status,
                 created_in_business_id, create_key, create_hash, created_by, created_at,
                 dispatched_at, document_kind, invoice_number, value_sent, updated_at)
          SELECT ${id} || '-t' || g, ${id}, ${next}, 'in_transit', ${id}, 'k' || g, 'h',
                 ${ownerId}, now(), now(), 'invoice', 'B' || g, 500, now()
            FROM generate_series(1, ${TRANSFERS}) g`,
        prisma.$executeRaw`
          INSERT INTO journal_entries (id, business_id, currency, entry_date, document_date,
                 kind, source_type, source_id, unit_key, narration)
          SELECT ${id} || '-ti' || g, ${id}, 'INR',
                 ${today}::date - (g % 30), ${today}::date - (g % 30),
                 'posting', 'transfer_invoice', ${id} || '-t' || g, 'transfer:' || ${id} || '-t' || g,
                 'Branch transfer invoice B' || g
            FROM generate_series(1, ${TRANSFERS}) g`,
        prisma.$executeRaw`
          INSERT INTO journal_lines (id, entry_id, business_id, account_id, line_no, debit, credit)
          SELECT gen_random_uuid()::text, ${id} || '-ti' || g, ${id}, x.acc, x.n, x.dr, x.cr
            FROM generate_series(1, ${TRANSFERS}) g,
                 (VALUES (${acc('cash')}, 1, 550.00, 0.00),
                         (${acc('sales.branch_transfer')}, 2, 0.00, 550.00),
                         (${acc('cogs')}, 3, 500.00, 0.00),
                         (${acc('inventory')}, 4, 0.00, 500.00)) AS x(acc, n, dr, cr)`,
      ]);
    }
    for (const t of [
      'journal_entries',
      'journal_lines',
      'ledger_accounts',
      'stock_transfers',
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

  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    await fn(); // warm (plans, pool)
    statements = 0;
    const t0 = Date.now();
    const out = await fn();
    const ms = Date.now() - t0;
    console.log(`${label}: ${ms} ms, ${statements} raw statements`);
    expect(ms).toBeLessThan(BUDGET_MS);
    return out;
  };

  it('this month, every outlet, eliminations between neighbours', async () => {
    const r = await timed('hq p&l month', () =>
      hq.profitAndLoss(franchiseId, ownerId, {}),
    );
    expect(r.outlets).toHaveLength(OUTLETS);
    const [c] = r.currencies;
    // Every transfer's other outlet is a column: all eliminated.
    expect(
      c.rows.find((x) => x.key === 'sales.branch_transfer')?.consolidated,
    ).toBe('0.00');
  });

  it('92 days against the previous 92 days', async () => {
    const from = formatDateOnlyInTz(new Date(Date.now() - 91 * 86_400_000), TZ);
    const r = await timed('hq p&l 92d vs previous', () =>
      hq.profitAndLoss(franchiseId, ownerId, {
        from,
        to: today,
        compare: 'previous',
      }),
    );
    // Parity at scale: an outlet's column = its own Books P&L.
    const own = await new LedgerService(prisma).profitAndLoss(ids[7], {
      from,
      to: today,
    });
    const col = r.outlets.find((o) => o.businessId === ids[7]);
    expect(col?.totals?.netProfit).toBe(own.netProfit.toFixed(2));
    expect(col?.totals?.revenue).toBe(own.totals.revenue.toFixed(2));
  });
});

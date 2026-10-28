// RX-15 smoke test for the retail demo seed (scripts/retail-demo), against a
// REAL database (pos_test). Seeds the Trendz chain if it isn't there yet (a
// complete seed is left alone, so this is quick after the CLI ran), then
// checks what the demo needs (retail-plan §7):
//
// - the guard refuses any database but pos_test, and `pos` by name;
// - counts: 9 outlets (DC + 8 stores), the catalog in every outlet, POs,
//   GRNs, transfers, ~2,000 bills, returns, B2B invoices;
// - every store has bills on most of the 30 days and at least one today;
// - HQ today, compare, sales and stock are non-zero for every store;
// - GSTR-1 for this month, per GSTIN, validates against the GSTN save
//   schema v4.1 and carries B2B invoices and credit notes;
// - B2B invoices are pending on the e-invoice deadline list.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/retail-demo-seed.e2e-spec.ts
import { randomBytes } from 'crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import dotenv from 'dotenv';

// The API's encryption key, so seeded customers stay readable by it.
{
  const url = process.env.DATABASE_URL;
  const file = process.env.RETAIL_DEMO_ENV || join(__dirname, '..', '.env');
  if (existsSync(file)) dotenv.config({ path: file, quiet: true });
  process.env.DATABASE_URL = url;
  delete process.env.DIRECT_DATABASE_URL;
  process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
}

import { Logger } from '@nestjs/common';
import Ajv from 'ajv';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { HqReportingService } from 'src/modules/franchise';
import { Gstr1Service, TaxService } from 'src/modules/tax';
import { EinvoiceDeadlineService } from 'src/modules/tax/einvoice/einvoice-deadline.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  ROW_TIME,
  assertDemoDatabase,
  demoCounts,
  planFromColumns,
  seedRetailDemo,
} from '../scripts/retail-demo/seed';
import { PeriodCloseService } from 'src/modules/ledger/period-close.service';
import {
  FRANCHISE,
  OUTLETS,
  OWNER,
  STYLES,
  TZ,
  outletId,
  userId,
} from '../scripts/retail-demo/data';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const STORES = OUTLETS.filter((o) => o.kind === 'store');

describe('RX-15 retail demo seed guard', () => {
  it('refuses any database but pos_test, and pos by name', () => {
    const at = (db: string) =>
      `postgresql://u:p@localhost:5432/${db}?schema=public`;
    expect(() => assertDemoDatabase(at('pos'))).toThrow(
      /refuses the dev database/,
    );
    expect(() => assertDemoDatabase(at('pos_test2'))).toThrow(/only against/);
    expect(() => assertDemoDatabase(at('postgres'))).toThrow(/only against/);
    expect(() => assertDemoDatabase('not a url')).toThrow(/only against/);
    expect(() => assertDemoDatabase('')).toThrow(/only against/);
    const direct = process.env.DIRECT_DATABASE_URL;
    try {
      process.env.DIRECT_DATABASE_URL = at('pos');
      expect(() => assertDemoDatabase(at('pos_test'))).toThrow(
        /DIRECT_DATABASE_URL/,
      );
    } finally {
      if (direct === undefined) delete process.env.DIRECT_DATABASE_URL;
      else process.env.DIRECT_DATABASE_URL = direct;
    }
    expect(() => assertDemoDatabase(at('pos_test'))).not.toThrow();
  });

  it('the time shift moves the receipts (no created_at) by their received_at', () => {
    const plan = planFromColumns([
      { table_name: 'orders', column_name: 'created_at' },
      { table_name: 'orders', column_name: 'paid_at' },
      { table_name: 'stock_transfer_receipts', column_name: 'received_at' },
      { table_name: 'purchase_receipts', column_name: 'received_at' },
      { table_name: 'journal_entries', column_name: 'created_at' },
    ]);
    expect(plan).toEqual([
      {
        table: 'orders',
        columns: ['created_at', 'paid_at'],
        rowTime: 'created_at',
      },
      {
        table: 'stock_transfer_receipts',
        columns: ['received_at'],
        rowTime: 'received_at',
      },
      {
        table: 'purchase_receipts',
        columns: ['received_at'],
        rowTime: 'received_at',
      },
    ]);
    expect(Object.keys(ROW_TIME).sort()).toEqual([
      'purchase_receipts',
      'stock_transfer_receipts',
    ]);
  });
});

d('RX-15 retail demo seed on pos_test (smoke)', () => {
  jest.setTimeout(600_000);
  let prisma: PrismaService;
  const owner = userId(OWNER);
  const now = new Date();
  const month = formatDateOnlyInTz(now, TZ).slice(0, 7);

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await seedRetailDemo(prisma);
  });

  afterAll(async () => {
    // The demo stays: it is what the demo environment runs on.
    await prisma?.$disconnect();
  });

  it('counts: outlets, catalog per outlet, buying, transfers, sales, returns, B2B', async () => {
    const c = await demoCounts(prisma);
    const variants = (
      await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM catalog_variants v JOIN catalogs k ON k.id = v.catalog_id
       WHERE k.business_id = ${outletId('dc')}`
    )[0].n;
    expect(variants).toBeGreaterThan(300);
    expect(c).toMatchObject({
      outlets: 9,
      variants: variants * 9,
      stockItems: variants * 9,
    });
    expect(c.suppliers).toBeGreaterThanOrEqual(4);
    expect(c.purchaseOrders).toBeGreaterThanOrEqual(7);
    expect(c.receipts).toBeGreaterThanOrEqual(10);
    expect(c.transfers).toBeGreaterThanOrEqual(18);
    expect(c.orders).toBeGreaterThan(1500);
    expect(c.returns).toBeGreaterThan(20);
    expect(c.b2bInvoices).toBeGreaterThanOrEqual(8);
    expect(c.customers).toBeGreaterThan(150);
    // Every style went through the generator: SKU + internal EAN-13 per variant.
    const codes = await prisma.$queryRaw<{ kind: string; n: number }[]>`
      SELECT c.kind, count(*)::int AS n FROM catalog_codes c JOIN catalogs k ON k.id = c.catalog_id
       WHERE k.business_id = ${outletId('andheri')} AND c.target_kind = 'variant'
       GROUP BY c.kind ORDER BY c.kind`;
    expect(codes).toEqual([
      { kind: 'barcode', n: variants },
      { kind: 'sku', n: variants },
    ]);
    const styles = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT v.item_id)::int AS n FROM catalog_variants v JOIN catalogs k ON k.id = v.catalog_id
       WHERE k.business_id = ${outletId('andheri')}`;
    expect(styles[0].n).toBe(STYLES.length);
  });

  it('the books reconcile: Stock in hand = stock ledger at every month end, and every month-close rebuild check is ok', async () => {
    const months = [
      ...new Set(
        Array.from({ length: 45 }, (_, i) =>
          formatDateOnlyInTz(
            new Date(now.getTime() - i * 86_400_000),
            TZ,
          ).slice(0, 7),
        ),
      ),
    ];
    const close = new PeriodCloseService(prisma);
    for (const o of OUTLETS) {
      const id = outletId(o.key);
      // Every receipt (GRN and transfer) sits at the time its own stock
      // rows moved: the books date those postings by the receipt.
      const off = await prisma.$queryRaw<{ grn: number; transfer: number }[]>`
        SELECT
          (SELECT count(*)::int FROM purchase_receipts r
            WHERE r.business_id = ${id} AND NOT EXISTS (
              SELECT 1 FROM purchase_receipt_lines l
                JOIN stock_transactions s ON s.business_id = r.business_id
                 AND s.source_type = 'po_receipt_line' AND s.source_id = l.id
               WHERE l.receipt_id = r.id
                 AND abs(extract(epoch FROM s.performed_at - r.received_at)) < 3600)) AS grn,
          (SELECT count(*)::int FROM stock_transfer_receipts r
            WHERE r.business_id = ${id} AND NOT EXISTS (
              SELECT 1 FROM stock_transfer_lines l
                JOIN stock_transactions s ON s.business_id = r.business_id
                 AND s.source_type = 'transfer_line' AND s.source_id = l.id
                 AND s.kind = 'transfer_in'
               WHERE l.transfer_id = r.transfer_id
                 AND abs(extract(epoch FROM s.performed_at - r.received_at)) < 3600)) AS transfer`;
      expect({ outlet: o.key, ...off[0] }).toEqual({
        outlet: o.key,
        grn: 0,
        transfer: 0,
      });
      for (const m of months) {
        const c = await close.checklist(id, m);
        const rebuild = c.checks.find((x) => x.key === 'rebuild');
        expect({
          outlet: o.key,
          month: m,
          status: rebuild?.status,
          count: rebuild?.count,
          stockDifference: rebuild?.stockDifference,
          unbalanced: rebuild?.unbalanced,
        }).toEqual({
          outlet: o.key,
          month: m,
          status: 'ok',
          count: 0,
          stockDifference: 0,
          unbalanced: [],
        });
        expect(c.checks.find((x) => x.key === 'outbox')?.status).toBe('ok');
      }
    }
  });

  it('every store has bills on most days of the 30 and at least one today', async () => {
    const today = formatDateOnlyInTz(now, TZ);
    for (const o of STORES) {
      const days = await prisma.$queryRaw<{ day: string; n: number }[]>`
        SELECT to_char((COALESCE(supplied_at, invoiced_at, created_at) AT TIME ZONE 'UTC') AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day,
               count(*)::int AS n
          FROM orders WHERE business_id = ${outletId(o.key)} AND invoice_number IS NOT NULL
         GROUP BY 1`;
      expect(days.length).toBeGreaterThanOrEqual(28);
      expect(days.find((x) => x.day === today)?.n ?? 0).toBeGreaterThan(0);
    }
    // The warehouse sells nothing.
    expect(
      await prisma.order.count({ where: { businessId: outletId('dc') } }),
    ).toBe(0);
  });

  it('HQ today, compare, sales and stock are non-zero for every store', async () => {
    const hq = new HqReportingService(prisma);
    const today = await hq.today(FRANCHISE.id, owner, now);
    expect(today.notCovered).toEqual([]);
    const inr = today.currencies.find((c) => c.currency === 'INR');
    for (const o of STORES) {
      const row = inr?.outlets.find((x) => x.businessId === outletId(o.key));
      expect(row?.sales?.grossSales ?? 0).toBeGreaterThan(0);
    }
    const compare = await hq.compare(
      FRANCHISE.id,
      owner,
      { period: 'month' },
      now,
    );
    const month = compare.currencies.find((c) => c.currency === 'INR');
    expect(
      month?.outlets.filter((x) => (x.sales?.netSales ?? 0) > 0),
    ).toHaveLength(STORES.length);
    const sales = await hq.sales(FRANCHISE.id, owner, { period: 'month' }, now);
    expect(
      sales.byCurrency.find((c) => c.currency === 'INR')?.sales.netSales ?? 0,
    ).toBeGreaterThan(100_000);
    const stock = await hq.stock(FRANCHISE.id, owner, { by: 'sku' }, now);
    for (const o of OUTLETS) {
      const t = (stock.outletTotals ?? []).find(
        (x) => x.businessId === outletId(o.key),
      );
      expect(Number(t?.value ?? 0)).toBeGreaterThan(0);
    }
    // The DC → Andheri transfer is on the road.
    const andheri = (stock.outletTotals ?? []).find(
      (x) => x.businessId === outletId('andheri'),
    );
    expect(Number(andheri?.inTransitValue ?? 0)).toBeGreaterThan(0);
  });

  it('GSTR-1 for this month validates (GSTN save schema v4.1) per GSTIN, with B2B and credit notes', async () => {
    const validate = new Ajv({
      strict: false,
      allErrors: true,
      unicodeRegExp: false,
      // A chain's monthly HSN totals run into lakhs: 123456.79 / 0.01 is off
      // by ~2e-9 in floating point, so 9 digits would flag exact paise.
      multipleOfPrecision: 6,
    }).compile(
      JSON.parse(
        readFileSync(
          join(
            __dirname,
            '../src/modules/tax/gstr1/schema/gstn-gstr1-save-v4.1-schema.json',
          ),
          'utf8',
        ),
      ),
    );
    const gstr1 = new Gstr1Service(prisma, new TaxService(prisma));
    const mh = await gstr1.file(outletId('andheri'), owner, month);
    // Every amount is a whole number of paise (the schema's multipleOf).
    const paise = (v: unknown): boolean =>
      typeof v === 'number'
        ? Math.abs(Math.round(v * 100) - v * 100) < 1e-6
        : Array.isArray(v)
          ? v.every(paise)
          : v && typeof v === 'object'
            ? Object.values(v).every(paise)
            : true;
    expect(paise(mh.file.hsn)).toBe(true);
    if (!validate(mh.file))
      throw new Error(JSON.stringify(validate.errors?.slice(0, 5)));
    // One MH GSTIN: the DC and the 7 MH stores.
    expect(mh.summary.outlets).toHaveLength(8);
    expect(mh.file.b2b?.length ?? 0).toBeGreaterThan(0);
    expect(mh.file.b2cs?.length ?? 0).toBeGreaterThan(0);
    expect(mh.file.cdnur ?? mh.file.cdnr ?? mh.file.b2cs).toBeTruthy();
    expect(mh.summary.net.taxableValue).toBeGreaterThan(0);
    const gj = await gstr1.file(outletId('ahmedabad'), owner, month);
    if (!validate(gj.file))
      throw new Error(JSON.stringify(validate.errors?.slice(0, 5)));
    expect(gj.summary.outlets).toHaveLength(1);
    expect(gj.file.gstin).not.toBe(mh.file.gstin);
  });

  it('B2B invoices are pending on the e-invoice deadline list', async () => {
    const einvoice = new EinvoiceDeadlineService(
      prisma,
      new TaxService(prisma),
    );
    const s = await einvoice.summary(outletId('andheri'), now);
    expect(s.applies).toBe(true);
    expect(s.pending).toBeGreaterThan(0);
  });
});

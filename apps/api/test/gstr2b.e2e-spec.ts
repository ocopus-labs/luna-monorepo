// RX-50: GSTR-2B import + ITC reconciliation against a REAL database
// (pos_test), through the real Gstr2bService, Gstr1Service and TaxService.
//
//  - Import: the portal JSON (API 4.1 fixture) is stored under the acting
//    outlet; the same file again changes nothing; another GSTIN's file and
//    another month are refused.
//  - Scope: the owner's two outlets on the GSTIN reconcile as one; a manager
//    of one outlet gets only it; another owner's outlet on the same GSTIN is
//    never read (its bill stays "in 2B, not in Luna"), and the import made
//    by an outlet outside their scope is invisible to them.
//  - Verdicts: matched, amounts differ, in 2B not in Luna, in Luna not in
//    2B, ITC not available, ISD/imports not tracked.
//  - Audit rows counts-only; no log line names a supplier.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/gstr2b.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { TenantContext } from 'src/lib/tenant';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { Gstr1Service } from 'src/modules/tax/gstr1/gstr1.service';
import { Gstr2bService } from 'src/modules/tax/gstr2b/gstr2b.service';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

// The fixture's recipient GSTIN and suppliers.
const G = '27AAACL1234A1Z9';
const OTHER_G = '29AAACL1234A1Z5';
const SUNRISE = '27AAPFU0939F1ZV';
const RANGOLI = '29AAACR5055K1Z3';
const PERIOD = '2026-08';

const fixture = readFileSync(
  join(__dirname, '../src/modules/tax/gstr2b/fixtures/gstr2b-v4-082026.json'),
);

d('RX-50 GSTR-2B import + reconciliation on pos_test', () => {
  let prisma: PrismaService;
  let svc: Gstr2bService;
  const logs: string[] = [];
  const run = randomUUID().slice(0, 8);
  const owner = randomUUID();
  const manager = randomUUID();
  const otherOwner = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const elsewhere = randomUUID();
  const businesses = [a, b, c, elsewhere];
  const bills: Record<string, string> = {};
  let seq = 0;

  async function business(id: string, ownerId: string, gstin: string) {
    await prisma.business.create({
      data: {
        id,
        name: `RX50 ${id.slice(0, 4)} ${run}`,
        slug: `rx50-${id.slice(0, 8)}-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'inventory'],
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: gstin,
            legalName: 'Kapda House Private Limited',
            regionCode: gstin.slice(0, 2),
            defaultTaxRate: 5,
            invoicePrefix: `R${++seq}`,
            financialYearStart: 4,
          },
        },
      },
    });
    await prisma.businessUser.create({
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  }

  /** A posted bill straight into the table (totals only; RX-05 makes real ones). */
  async function bill(
    key: string,
    businessId: string,
    supplierGstin: string,
    invoiceNo: string,
    invoiceDate: string,
    t: { taxable: number; igst?: number; cgst?: number; sgst?: number },
  ) {
    const n = ++seq;
    const supplier = await prisma.supplier.create({
      data: {
        businessId,
        name: `Supplier ${n}`,
        nameKey: `supplier ${n} ${run}`,
        taxId: supplierGstin,
        createdBy: owner,
      } as never,
    });
    const igst = t.igst ?? 0;
    const cgst = t.cgst ?? 0;
    const sgst = t.sgst ?? 0;
    const created = await prisma.purchaseBill.create({
      data: {
        businessId,
        number: n,
        supplierId: supplier.id,
        supplierInvoiceNo: invoiceNo,
        supplierInvoiceKey: invoiceNo.toUpperCase().replace(/\s+/g, ''),
        supplierInvoiceDate: new Date(`${invoiceDate}T00:00:00Z`),
        financialYear: '2026-27',
        dueDate: new Date(`${invoiceDate}T00:00:00Z`),
        supplierGstin,
        supplierStateCode: supplierGstin.slice(0, 2),
        placeOfSupply: '27',
        supplyType: igst > 0 ? 'inter' : 'intra',
        status: 'posted',
        matchStatus: 'matched',
        taxableAmount: t.taxable,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: igst,
        totalAmount: t.taxable + cgst + sgst + igst,
        itcCgst: cgst,
        itcSgst: sgst,
        itcIgst: igst,
        grnValue: t.taxable,
        createdBy: owner,
        postedAt: new Date(`${invoiceDate}T06:00:00Z`),
        createdAt: new Date(`${invoiceDate}T06:00:00Z`),
      } as never,
    });
    bills[key] = created.id;
  }

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map(String).join(' '));
        });
    }
    prisma = new PrismaService();
    await prisma.$connect();
    svc = new Gstr2bService(
      prisma,
      new Gstr1Service(prisma, new TaxService(prisma)),
    );
    for (const [id, name] of [
      [owner, 'Owner'],
      [manager, 'Manager'],
      [otherOwner, 'Other owner'],
    ]) {
      await prisma.user.create({
        data: { id, email: `rx50-${id.slice(0, 8)}@example.test`, name },
      });
    }
    await business(a, owner, G);
    await business(b, owner, G);
    await business(c, otherOwner, G);
    await business(elsewhere, owner, OTHER_G);
    await prisma.businessUser.create({
      data: { businessId: a, userId: manager, role: 'manager' },
    });
    // A: the supplier's invoice as booked (number formatted differently).
    await bill('match', a, SUNRISE, 'ST-26-27-118', '2026-08-05', {
      taxable: 10000,
      cgst: 900,
      sgst: 900,
    });
    // B: IGST ₹10 more than the supplier reported.
    await bill('differ', b, RANGOLI, 'RF/2041', '2026-08-12', {
      taxable: 10000,
      igst: 1810,
    });
    // A: booked in August, not in the statement.
    await bill('lunaOnly', a, SUNRISE, 'ST/26-27/0999', '2026-08-28', {
      taxable: 2000,
      cgst: 180,
      sgst: 180,
    });
    // C (another owner, same GSTIN): never read for owner/manager.
    await bill('foreign', c, SUNRISE, 'ST/26-27/0131', '2026-08-20', {
      taxable: 500,
      cgst: 45,
      sgst: 45,
    });
  });

  afterAll(async () => {
    if (prisma) {
      await purgeBusinesses(prisma, businesses);
      await prisma.user.deleteMany({
        where: { id: { in: [owner, manager, otherOwner] } },
      });
      await prisma.$disconnect();
    }
    jest.restoreAllMocks();
  });

  it('refuses a statement for another GSTIN', async () => {
    await expect(
      svc.importFiles(elsewhere, owner, [{ buffer: fixture }], undefined),
    ).rejects.toMatchObject({
      response: { code: 'GSTR_2B_GSTIN_MISMATCH' },
    });
    expect(
      await prisma.gstr2bImport.count({ where: { businessId: elsewhere } }),
    ).toBe(0);
  });

  it('refuses another month than the one picked', async () => {
    await expect(
      svc.importFiles(a, owner, [{ buffer: fixture }], '2026-09'),
    ).rejects.toMatchObject({ response: { code: 'GSTR_2B_PERIOD_MISMATCH' } });
  });

  it('imports the statement under the acting outlet, once', async () => {
    const res = await svc.importFiles(a, owner, [{ buffer: fixture }], PERIOD);
    expect(res).toMatchObject({
      gstin: G,
      period: PERIOD,
      version: '4.1',
      rowCount: 12,
      skippedCount: 1,
      unchanged: false,
      replaced: false,
    });
    const imp = await prisma.gstr2bImport.findFirstOrThrow({
      where: { id: res.importId },
    });
    expect(imp.businessId).toBe(a);
    expect(
      await prisma.gstr2bRow.count({
        where: { importId: imp.id, businessId: a },
      }),
    ).toBe(12);

    const again = await svc.importFiles(
      a,
      owner,
      [{ buffer: fixture }],
      PERIOD,
    );
    expect(again).toMatchObject({ importId: res.importId, unchanged: true });
    expect(await prisma.gstr2bImport.count({ where: { businessId: a } })).toBe(
      1,
    );

    const audit = await prisma.auditLog.findMany({
      where: { businessId: a, action: 'finance.gstr2b.import' },
    });
    expect(audit).toHaveLength(1);
    const text = JSON.stringify(audit[0].details);
    expect(text).not.toContain('SUNRISE');
    expect(text).not.toContain(SUNRISE);
  });

  it('the owner reconciles both outlets (from either), never another owner’s', async () => {
    const s = await svc.summary(b, owner, PERIOD, undefined);
    expect(s.imported).toMatchObject({ outletId: a, rowCount: 12 });
    expect(s.outlets.map((o) => o.id).sort()).toEqual([a, b].sort());
    // Another owner's outlet is never even counted (RX-23).
    expect(s.outletsNotIncluded).toBe(0);

    const byNo = (no: string) => s.rows.find((r) => r.docNumber === no);
    expect(byNo('ST/26-27/0118')).toMatchObject({
      status: 'matched',
      document: { kind: 'bill', id: bills.match, outletId: a },
    });
    expect(byNo('RF-2041')).toMatchObject({
      status: 'mismatch',
      differences: ['igst'],
      document: { id: bills.differ, outletId: b },
    });
    expect(byNo('RF-2041').difference.igst.toNumber()).toBe(-10);
    // C's bill is another owner's: never read.
    expect(byNo('ST/26-27/0131')).toMatchObject({
      status: 'missing_in_books',
      document: null,
    });
    expect(byNo('RF-2050')).toMatchObject({
      status: 'itc_not_available',
      itcReason: 'place_of_supply',
    });
    expect(byNo('GT/550')).toMatchObject({
      status: 'itc_not_available',
      itcReason: 'ims_rejected',
    });
    expect(byNo('ST/26-27/0999')).toMatchObject({
      status: 'missing_in_2b',
      source: 'books',
      document: { id: bills.lunaOnly },
    });
    expect(
      s.rows.filter((r) => r.status === 'not_tracked').map((r) => r.section),
    ).toEqual(expect.arrayContaining(['isd', 'impg', 'impgsez']));
    expect(s.rows.some((r) => r.document?.outletId === c)).toBe(false);
  });

  it('a manager of one outlet gets only it', async () => {
    const s = await svc.summary(a, manager, PERIOD, undefined);
    expect(s.outlets.map((o) => o.id)).toEqual([a]);
    expect(s.outletsNotIncluded).toBe(1);
    // B's bill isn't in their scope: the supplier's invoice has no Luna side.
    expect(s.rows.find((r) => r.docNumber === 'RF-2041')).toMatchObject({
      status: 'missing_in_books',
      document: null,
    });
    // A tolerance of ₹10 doesn't bring back what isn't read.
    const wide = await svc.summary(a, manager, PERIOD, 10);
    expect(wide.tolerance).toBe(10);
  });

  it('the tolerance turns a ₹10 IGST gap into a match for the owner', async () => {
    const s = await svc.summary(a, owner, PERIOD, 10);
    expect(s.rows.find((r) => r.docNumber === 'RF-2041').status).toBe(
      'matched',
    );
  });

  it('another owner on the GSTIN never sees the import made by an outlet outside their scope', async () => {
    const s = await svc.summary(c, otherOwner, PERIOD, undefined);
    expect(s.imported).toBeNull();
    expect(s.rows).toEqual([]);
    const list = await svc.listImports(c, otherOwner);
    expect(list.imports).toEqual([]);
  });

  it('lists the imported months and exports the CSV with counts-only audit rows', async () => {
    const list = await svc.listImports(b, owner);
    expect(list).toMatchObject({
      gstin: G,
      imports: [{ period: PERIOD, outletId: a }],
    });
    const { csv, filename } = await svc.csv(a, owner, PERIOD, undefined);
    expect(filename).toBe(`GSTR2B_RECON_${G}_082026.csv`);
    expect(csv.split('\n')[0]).toContain('Status');
    expect(csv).toContain('In Luna, not in GSTR-2B');
    const audits = await prisma.auditLog.findMany({
      where: {
        businessId: { in: [a, b] },
        action: 'finance.gstr2b_reconciliation.export',
      },
    });
    expect(audits.map((x) => x.businessId).sort()).toEqual([a, b].sort());
    expect(JSON.stringify(audits.map((x) => x.details))).not.toContain(SUNRISE);
  });

  it('runs cleanly with tenant isolation enforced (the cross-outlet reads are deliberate)', async () => {
    const before = process.env.TENANT_ISOLATION_ENFORCE;
    process.env.TENANT_ISOLATION_ENFORCE = 'true';
    const strict = new PrismaService();
    try {
      await strict.$connect();
      const strictSvc = new Gstr2bService(
        strict,
        new Gstr1Service(strict, new TaxService(strict)),
      );
      const seen = logs.length;
      // From B: the import lives under A, the bills under A and B.
      await TenantContext.run({ businessId: b }, async () => {
        const s = await strictSvc.summary(b, owner, PERIOD, undefined);
        expect(s.imported?.outletId).toBe(a);
        expect(
          s.rows.find((r) => r.docNumber === 'ST/26-27/0118')?.status,
        ).toBe('matched');
        await strictSvc.listImports(b, owner);
        await strictSvc.csv(b, owner, PERIOD, undefined);
        // A re-import from B writes under B only.
        const res = await strictSvc.importFiles(
          b,
          owner,
          [{ buffer: fixture }],
          PERIOD,
        );
        const imp = await strict.gstr2bImport.findFirstOrThrow({
          where: { id: res.importId },
        });
        expect(imp.businessId).toBe(b);
      });
      const fresh = logs.slice(seen);
      expect(fresh.filter((l) => /cross-tenant/i.test(l))).toEqual([]);
    } finally {
      await strict.$disconnect();
      if (before === undefined) delete process.env.TENANT_ISOLATION_ENFORCE;
      else process.env.TENANT_ISOLATION_ENFORCE = before;
    }
  });

  it('no log line names a supplier', () => {
    const all = logs.join('\n');
    expect(all).not.toContain('SUNRISE');
    expect(all).not.toContain(SUNRISE);
    expect(all).not.toContain(RANGOLI);
  });
});

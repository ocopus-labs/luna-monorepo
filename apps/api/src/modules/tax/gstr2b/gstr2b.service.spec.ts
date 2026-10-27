import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantContext } from 'src/lib/tenant';
import {
  Gstr2bService,
  clampTolerance,
  gstr2bReconCsv,
} from './gstr2b.service';

/**
 * RX-50 service rules: the file must be the business's GSTIN (and the month
 * picked); an import writes only the acting business's rows with a
 * counts-only audit row; the same files again change nothing; the
 * reconciliation reads only GSTR-1's outlets (never another GSTIN's
 * businesses), each query on one outlet's id inside `runCrossTenant`. The
 * real-DB runs are test/gstr2b.e2e-spec.ts and test/golden-erp.
 */

const GSTIN = '27AAACL1234A1Z9';
const S1 = '27AAPFU0939F1ZV';
const D = (v: number | string) => new Prisma.Decimal(v);
const file = (name: string) => ({
  buffer: readFileSync(join(__dirname, 'fixtures', name)),
});
const V4 = 'gstr2b-v4-082026.json';

function setup(
  opts: {
    outlets?: string[];
    existing?: { id: string; fileHash: string } | null;
    imp?: object | null;
    rows?: object[];
    bills?: object[];
    transfers?: object[];
    gstin?: string;
  } = {},
) {
  const outletIds = opts.outlets ?? ['b1'];
  const scope = {
    gstin: opts.gstin ?? GSTIN,
    aatoBand: null,
    outlets: outletIds.map((id) => ({
      id,
      name: `Outlet ${id}`,
      type: 'retail',
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      settings: {},
    })),
    notIncluded: 1,
  };
  const calls: Record<string, Array<{ where: Record<string, unknown> }>> = {
    bills: [],
    notes: [],
    transfers: [],
    importFind: [],
    rows: [],
  };
  const tx = {
    gstr2bImport: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'imp-new' }),
    },
    gstr2bRow: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    gstr2bImport: {
      findFirst: jest.fn((a: { where: Record<string, unknown> }) => {
        calls.importFind.push(a);
        // The acting business's own earlier import (import path).
        if (typeof a.where.businessId === 'string') {
          return Promise.resolve(opts.existing ?? null);
        }
        return Promise.resolve(opts.imp ?? null);
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    gstr2bRow: {
      findMany: jest.fn((a: { where: Record<string, unknown> }) => {
        calls.rows.push(a);
        return Promise.resolve(a.where.importId ? (opts.rows ?? []) : []);
      }),
    },
    purchaseBill: {
      findMany: jest.fn((a: { where: Record<string, unknown> }) => {
        calls.bills.push(a);
        return Promise.resolve(
          a.where.businessId === 'b1' ? (opts.bills ?? []) : [],
        );
      }),
    },
    purchaseReturn: {
      findMany: jest.fn((a: { where: Record<string, unknown> }) => {
        calls.notes.push(a);
        return Promise.resolve([]);
      }),
    },
    stockTransfer: {
      findMany: jest.fn((a: { where: Record<string, unknown> }) => {
        calls.transfers.push(a);
        return Promise.resolve(
          a.where.toBusinessId === 'b1' ? (opts.transfers ?? []) : [],
        );
      }),
    },
    business: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const gstr1 = { scope: jest.fn().mockResolvedValue(scope) };
  const service = new Gstr2bService(prisma as never, gstr1 as never);
  return { service, prisma, tx, gstr1, calls };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  return 'none';
};

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('RX-50 Gstr2bService.importFiles', () => {
  it('refuses another GSTIN, another month, and an unreadable file', async () => {
    const other = setup({ gstin: '29AAACL1234A1Z5' });
    expect(
      await codeOf(
        other.service.importFiles('b1', 'u1', [file(V4)], undefined),
      ),
    ).toBe('GSTR_2B_GSTIN_MISMATCH');
    expect(other.tx.gstr2bRow.createMany).not.toHaveBeenCalled();

    const s = setup();
    expect(
      await codeOf(s.service.importFiles('b1', 'u1', [file(V4)], '2026-07')),
    ).toBe('GSTR_2B_PERIOD_MISMATCH');
    expect(
      await codeOf(
        s.service.importFiles(
          'b1',
          'u1',
          [{ buffer: Buffer.from('{') }],
          undefined,
        ),
      ),
    ).toBe('GSTR_2B_IMPORT_UNREADABLE');
    expect(await codeOf(s.service.importFiles('b1', 'u1', [], undefined))).toBe(
      'GSTR_2B_IMPORT_UNREADABLE',
    );
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('writes only the acting business’s rows and a counts-only audit row', async () => {
    const s = setup({ existing: { id: 'imp-old', fileHash: 'x' } });
    const res = await s.service.importFiles('b1', 'u1', [file(V4)], '2026-08');
    expect(res).toMatchObject({
      importId: 'imp-new',
      gstin: GSTIN,
      period: '2026-08',
      version: '4.1',
      rowCount: 12,
      skippedCount: 1,
      unchanged: false,
      replaced: true,
    });
    expect(s.tx.gstr2bImport.deleteMany).toHaveBeenCalledWith({
      where: { businessId: 'b1', gstin: GSTIN, period: '2026-08' },
    });
    const rows = s.tx.gstr2bRow.createMany.mock.calls.flatMap(
      (c: [{ data: Array<{ businessId: string; importId: string }> }]) =>
        c[0].data,
    );
    expect(rows).toHaveLength(12);
    expect(
      rows.every((r) => r.businessId === 'b1' && r.importId === 'imp-new'),
    ).toBe(true);
    const audit = (
      s.tx.auditLog.create.mock.calls as unknown as Array<
        [{ data: { action: string; details: object; businessId: string } }]
      >
    )[0][0];
    expect(audit.data.action).toBe('finance.gstr2b.import');
    expect(audit.data.businessId).toBe('b1');
    const text = JSON.stringify(audit.data.details);
    expect(text).not.toContain('SUNRISE');
    expect(text).not.toContain(S1);
    expect(audit.data.details).toMatchObject({ rows: 12, format: 'json' });
  });

  it('changes nothing for the same files again', async () => {
    const s = setup();
    await s.service.importFiles('b1', 'u1', [file(V4)], undefined);
    const hash = (
      s.tx.gstr2bImport.create.mock.calls as unknown as Array<
        [{ data: { fileHash: string } }]
      >
    )[0][0].data.fileHash;
    const again = setup({ existing: { id: 'imp-old', fileHash: hash } });
    const res = await again.service.importFiles(
      'b1',
      'u1',
      [file(V4)],
      undefined,
    );
    expect(res).toMatchObject({ importId: 'imp-old', unchanged: true });
    expect(again.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a double click that loses the race answers unchanged, not a 500', async () => {
    const first = setup();
    await first.service.importFiles('b1', 'u1', [file(V4)], undefined);
    const hash = (
      first.tx.gstr2bImport.create.mock.calls as unknown as Array<
        [{ data: { fileHash: string } }]
      >
    )[0][0].data.fileHash;
    const s = setup();
    s.tx.gstr2bImport.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    s.prisma.gstr2bImport.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'imp-winner', fileHash: hash });
    const res = await s.service.importFiles('b1', 'u1', [file(V4)], undefined);
    expect(res).toMatchObject({ importId: 'imp-winner', unchanged: true });
    expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe('RX-50 Gstr2bService books side', () => {
  const imp = {
    id: 'imp-1',
    businessId: 'b1',
    gstin: GSTIN,
    period: '2026-08',
    version: '4.1',
    generatedOn: null,
    createdAt: new Date('2026-09-15T10:00:00Z'),
    rowCount: 0,
    skippedCount: 0,
    fileCount: 1,
  };
  const bill = (no: string, invoiceDay: string, postedAt: string) => ({
    id: `bill-${no}`,
    number: 1,
    supplierInvoiceNo: no,
    supplierInvoiceDate: new Date(`${invoiceDay}T00:00:00Z`),
    supplierGstin: S1,
    taxableAmount: D(100),
    cgstAmount: D(9),
    sgstAmount: D(9),
    igstAmount: D(0),
    postedAt: new Date(postedAt),
    createdAt: new Date(postedAt),
    supplier: { name: 'Sunrise Textiles' },
  });

  it('counts a bill in the later of its invoice and posting month (IST)', async () => {
    const s = setup({
      imp,
      bills: [
        // Invoiced in July, posted in August: August's.
        bill('JUL-POSTED-AUG', '2026-07-28', '2026-08-02T05:00:00Z'),
        // Posted 31 Aug 19:00 UTC = 1 Sept IST: September's.
        bill('LATE-NIGHT', '2026-08-30', '2026-08-31T19:00:00Z'),
      ],
    });
    const summary = await s.service.summary('b1', 'u1', '2026-08', undefined);
    expect(
      summary.rows.map((r) => [r.docNumber, r.status, r.document?.claimPeriod]),
    ).toEqual([['JUL-POSTED-AUG', 'missing_in_2b', '2026-08']]);
  });

  it('a transfer with a short credit note is two documents at the gross heads', async () => {
    const s = setup({
      imp,
      transfers: [
        {
          id: 't1',
          businessId: 'b9',
          gstin: '29AAACL1234A1Z5',
          invoiceNumber: 'INV2627/B000004',
          invoiceDate: new Date('2026-08-10T00:00:00Z'),
          taxableValue: D(5000),
          cgstAmount: D(0),
          sgstAmount: D(0),
          igstAmount: D(900),
          // Booked 31 Aug 20:00 UTC = 1 Sept IST: September's GSTR-3B.
          itcBookedAt: new Date('2026-08-31T20:00:00Z'),
          creditNoteNumber: 'INV2627/BC00001',
          creditNoteDate: new Date('2026-08-31T00:00:00Z'),
          creditNoteTaxable: D(500),
          creditNoteCgst: D(0),
          creditNoteSgst: D(0),
          creditNoteIgst: D(90),
          itcIgst: D(810),
        },
      ],
    });
    // In September (where it is claimed) both are Luna-only, at gross heads.
    const sep = await s.service.summary('b1', 'u1', '2026-09', undefined);
    expect(
      sep.rows.map((r) => [
        r.document?.kind,
        r.docNumber,
        r.books?.igst.toNumber(),
        r.books?.taxable.toNumber(),
      ]),
    ).toEqual([
      ['transfer_invoice', 'INV2627/B000004', 900, 5000],
      ['transfer_credit_note', 'INV2627/BC00001', 90, 500],
    ]);
    // Not August's business.
    const aug = await s.service.summary('b1', 'u1', '2026-08', undefined);
    expect(aug.rows).toEqual([]);
  });
});

describe('RX-50 Gstr2bService.summary', () => {
  const imp = {
    id: 'imp-1',
    businessId: 'b2',
    gstin: GSTIN,
    period: '2026-08',
    version: '4.1',
    generatedOn: new Date('2026-09-14T00:00:00Z'),
    createdAt: new Date('2026-09-15T10:00:00Z'),
    rowCount: 1,
    skippedCount: 0,
    fileCount: 1,
  };
  const row = {
    id: 'r1',
    section: 'b2b',
    rejected: false,
    supplierGstin: S1,
    supplierName: 'SUNRISE TEXTILES',
    supplierPeriod: '082026',
    supplierFiledOn: new Date('2026-09-11T00:00:00Z'),
    docType: 'INV',
    docNumber: 'ST/26-27/0118',
    docKey: 'ST2627118',
    docDate: new Date('2026-08-05T00:00:00Z'),
    originalDocNumber: null,
    originalDocKey: null,
    originalDocDate: null,
    taxableValue: D(10000),
    igst: D(0),
    cgst: D(900),
    sgst: D(900),
    cess: D(0),
    itcAvailable: true,
    itcReason: null,
  };
  const bill = {
    id: 'bill-1',
    number: 7,
    supplierInvoiceNo: 'ST-26-27-118',
    supplierInvoiceDate: new Date('2026-08-05T00:00:00Z'),
    supplierGstin: S1,
    taxableAmount: D(10000),
    cgstAmount: D(900),
    sgstAmount: D(900),
    igstAmount: D(0),
    postedAt: new Date('2026-08-06T05:00:00Z'),
    createdAt: new Date('2026-08-06T05:00:00Z'),
    supplier: { name: 'Sunrise Textiles' },
  };

  it('reads only GSTR-1’s outlets, each query on one outlet, cross-tenant', async () => {
    const spy = jest.spyOn(TenantContext, 'runCrossTenant');
    const s = setup({ outlets: ['b1', 'b2'], imp, rows: [row], bills: [bill] });
    const summary = await s.service.summary('b1', 'u1', '2026-08', undefined);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();

    // The import is looked up among the scope's outlets only.
    expect(s.calls.importFind[0].where).toMatchObject({
      businessId: { in: ['b1', 'b2'] },
      gstin: GSTIN,
      period: '2026-08',
    });
    // Its rows under the importing outlet.
    expect(s.calls.rows[0].where).toEqual({
      businessId: 'b2',
      importId: 'imp-1',
    });
    for (const c of s.calls.bills)
      expect(['b1', 'b2']).toContain(c.where.businessId);
    for (const c of s.calls.notes)
      expect(['b1', 'b2']).toContain(c.where.businessId);
    for (const c of s.calls.transfers) {
      expect(['b1', 'b2']).toContain(c.where.toBusinessId);
      expect(c.where.toGstin).toBe(GSTIN);
    }
    expect(s.calls.bills).toHaveLength(2);

    expect(summary).toMatchObject({
      gstin: GSTIN,
      period: '2026-08',
      tolerance: 1,
      imported: { id: 'imp-1', outletId: 'b2', outletName: 'Outlet b2' },
      outletsNotIncluded: 1,
    });
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0]).toMatchObject({
      status: 'matched',
      document: {
        kind: 'bill',
        id: 'bill-1',
        reference: 'PB-0007',
        outletId: 'b1',
      },
    });
  });

  it('shows nothing to compare before a statement is imported', async () => {
    const s = setup({ bills: [bill] });
    const summary = await s.service.summary('b1', 'u1', '2026-08', 5);
    expect(summary.imported).toBeNull();
    expect(summary.rows).toEqual([]);
    expect(summary.tolerance).toBe(5);
  });

  it('refuses a bad month', async () => {
    const s = setup();
    expect(
      await codeOf(s.service.summary('b1', 'u1', '2026-13', undefined)),
    ).toBe('GSTR1_PERIOD_INVALID');
    expect(s.gstr1.scope).not.toHaveBeenCalled();
  });

  it('writes one counts-only export audit row per outlet for the CSV', async () => {
    const s = setup({ outlets: ['b1', 'b2'], imp, rows: [row], bills: [bill] });
    const { csv, filename } = await s.service.csv(
      'b1',
      'u1',
      '2026-08',
      undefined,
    );
    expect(filename).toBe(`GSTR2B_RECON_${GSTIN}_082026.csv`);
    expect(csv).toContain('Matched');
    expect(csv).toContain('PB-0007');
    const audits = s.prisma.auditLog.create.mock.calls.map(
      (
        c: [{ data: { businessId: string; action: string; details: object } }],
      ) => c[0].data,
    );
    expect(audits.map((a) => a.businessId)).toEqual(['b1', 'b2']);
    expect(audits[0].action).toBe('finance.gstr2b_reconciliation.export');
    expect(JSON.stringify(audits)).not.toContain('SUNRISE');
  });
});

describe('RX-50 helpers', () => {
  it('clamps the tolerance', () => {
    expect(clampTolerance(undefined)).toBe(1);
    expect(clampTolerance(-3)).toBe(0);
    expect(clampTolerance(500)).toBe(100);
    expect(clampTolerance(2.345)).toBe(2.35);
  });

  it('neutralises formula cells in the CSV', () => {
    const csv = gstr2bReconCsv([
      {
        status: 'missing_in_books',
        source: 'gstr2b',
        section: 'b2b',
        supplierGstin: S1,
        supplierName: '=HYPERLINK("x")',
        docType: 'INV',
        docNumber: '+1',
        docDate: '2026-08-05',
        originalDocNumber: null,
        supplierPeriod: null,
        supplierFiledOn: null,
        gstr2b: null,
        books: null,
        difference: null,
        differences: [],
        itcAvailable: true,
        itcReason: null,
        matchedBy: null,
        document: null,
        otherPeriod: null,
      },
    ]);
    expect(csv).not.toMatch(/,=HYPERLINK/);
    expect(csv).not.toMatch(/,\+1,/);
  });
});

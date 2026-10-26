import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { gstinCheckCharacter } from '@ocopus/domain';
import { Gstr3bService, lapseAfterDeadline } from './gstr3b.service';
import { zeroTax } from './gstr3b-builder';

/**
 * RX-27 service rules: which documents count in the month (a bill: the later
 * of its invoice date and its posting day; a debit note: its date; a
 * transfer: the day its ITC was booked), every read filtered on one of
 * GSTR-1's outlets, suppliers only in the register, counts-only audit rows.
 * The real-DB runs are test/golden-erp and test/golden-hq.
 */

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const SUPPLIER = gstin('27AABCS1234M1Z');
const D = (v: number | string) => new Prisma.Decimal(v);

const NET = {
  taxableValue: 0,
  igst: 0,
  cgst: 0,
  sgst: 0,
  cess: 0,
  totalTax: 0,
};

function bill(over: object = {}) {
  return {
    number: 1,
    supplierInvoiceNo: 'SUP/1',
    supplierInvoiceDate: new Date('2026-10-05T00:00:00Z'),
    supplierGstin: SUPPLIER,
    supplierStateCode: '27',
    supplyType: 'intra',
    taxableAmount: D(1000),
    cgstAmount: D(25),
    sgstAmount: D(25),
    igstAmount: D(0),
    postedAt: new Date('2026-10-06T05:00:00Z'),
    createdAt: new Date('2026-10-06T05:00:00Z'),
    supplier: { name: 'Pune Textiles' },
    lines: [
      {
        gstRate: D(5),
        taxableValue: D(1000),
        cgstAmount: D(25),
        sgstAmount: D(25),
        igstAmount: D(0),
        itcEligible: true,
        itcBlockReason: null,
      },
    ],
    ...over,
  };
}

function setup(opts: {
  bills?: object[];
  notes?: object[];
  transfers?: object[];
  outlets?: string[];
}) {
  const outlets = (opts.outlets ?? ['b1']).map((id) => ({
    id,
    name: `Outlet ${id}`,
    type: 'retail',
    timeZone: 'Asia/Kolkata',
    currency: 'INR',
    settings: {},
  }));
  const calls: Record<string, Array<{ where: Record<string, unknown> }>> = {
    bills: [],
    notes: [],
    transfers: [],
  };
  const audit: Array<{ data: { businessId: string; details: object } }> = [];
  const prisma = {
    purchaseBill: {
      findMany: jest.fn((a: { where: { businessId: string } }) => {
        calls.bills.push(a);
        return Promise.resolve(
          a.where.businessId === 'b1' ? (opts.bills ?? []) : [],
        );
      }),
    },
    purchaseReturn: {
      findMany: jest.fn((a: { where: { businessId: string } }) => {
        calls.notes.push(a);
        return Promise.resolve(
          a.where.businessId === 'b1' ? (opts.notes ?? []) : [],
        );
      }),
    },
    stockTransfer: {
      findMany: jest.fn((a: { where: { toBusinessId: string } }) => {
        calls.transfers.push(a);
        return Promise.resolve(
          a.where.toBusinessId === 'b1' ? (opts.transfers ?? []) : [],
        );
      }),
    },
    business: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'src', name: 'Ahmedabad warehouse' }]),
    },
    auditLog: {
      create: jest.fn(
        (a: { data: { businessId: string; details: object } }) => {
          audit.push(a);
          return Promise.resolve({});
        },
      ),
    },
  };
  const gstr1 = {
    build: jest.fn().mockResolvedValue({
      file: { gstin: G, fp: '102026', version: 'GST3.2.4', hash: 'hash' },
      scope: { gstin: G, aatoBand: null, outlets, notIncluded: 1 },
      summary: {
        period: '2026-10',
        fp: '102026',
        net: NET,
        ecoNetValue: 0,
        problems: [],
        outletsNotIncluded: 1,
      },
    }),
  };
  const svc = new Gstr3bService(prisma as never, gstr1 as never);
  return { svc, prisma, calls, audit, gstr1 };
}

describe('Gstr3bService (RX-27)', () => {
  it('builds on GSTR-1 (same scope, same period checks) and reads each outlet by its own id', async () => {
    const { svc, calls, gstr1 } = setup({ outlets: ['b1', 'b2'] });
    const s = await svc.summary('b1', 'u1', '2026-10');
    expect(gstr1.build).toHaveBeenCalledWith('b1', 'u1', '2026-10');
    expect(calls.bills.map((c) => c.where.businessId)).toEqual(['b1', 'b2']);
    expect(calls.notes.map((c) => c.where.businessId)).toEqual(['b1', 'b2']);
    expect(calls.transfers.map((c) => c.where.toBusinessId)).toEqual([
      'b1',
      'b2',
    ]);
    expect(calls.bills[0].where).toMatchObject({ status: 'posted' });
    // Only transfer invoices addressed to this registration.
    expect(calls.transfers[0].where).toMatchObject({ toGstin: G });
    expect(s.outletsNotIncluded).toBe(1);
    expect(s.outlets.map((o) => o.id)).toEqual(['b1', 'b2']);
  });

  it('a bill counts in the later of its invoice month and its posting month', async () => {
    const { svc } = setup({
      bills: [
        bill(), // Oct invoice, posted Oct → Oct
        bill({
          number: 2,
          // Sept invoice entered in Oct → Oct (never back into a filed month).
          supplierInvoiceDate: new Date('2026-09-28T00:00:00Z'),
          postedAt: new Date('2026-10-02T05:00:00Z'),
        }),
        bill({
          number: 3,
          // Oct invoice posted in Nov (after 18:30 UTC on 31 Oct = 1 Nov IST) → Nov.
          supplierInvoiceDate: new Date('2026-10-30T00:00:00Z'),
          postedAt: new Date('2026-10-31T19:00:00Z'),
        }),
      ],
    });
    const s = await svc.summary('b1', 'u1', '2026-10');
    expect(s.outlets[0].bills).toBe(2);
    expect(s.table4.available.allOther).toEqual({
      igst: 0,
      cgst: 50,
      sgst: 50,
      cess: 0,
    });
  });

  it('debit notes reverse in 4B(2); transfer invoices received add their booked ITC', async () => {
    const { svc } = setup({
      bills: [bill()],
      notes: [
        {
          debitNoteNumber: 'INV2627/D000001',
          debitNoteDate: new Date('2026-10-10T00:00:00Z'),
          supplierGstin: SUPPLIER,
          supplierStateCode: '27',
          supplyType: 'intra',
          againstInvoiceNo: 'SUP/1',
          againstInvoiceDate: new Date('2026-10-05T00:00:00Z'),
          taxableAmount: D(100),
          cgstAmount: D('2.5'),
          sgstAmount: D('2.5'),
          igstAmount: D(0),
          itcReversalCgst: D('2.5'),
          itcReversalSgst: D('2.5'),
          itcReversalIgst: D(0),
          supplier: { name: 'Pune Textiles' },
        },
      ],
      transfers: [
        {
          businessId: 'src',
          invoiceNumber: 'GJ2627/B000001',
          invoiceDate: new Date('2026-10-08T00:00:00Z'),
          gstin: gstin('24AAPFU0939F1Z'),
          supplyType: 'inter',
          taxableValue: D(60000),
          cgstAmount: D(0),
          sgstAmount: D(0),
          igstAmount: D(3000),
          creditNoteTaxable: D(2000),
          itcCgst: D(0),
          itcSgst: D(0),
          itcIgst: D(2900),
          itcBookedAt: new Date('2026-10-09T06:00:00Z'),
        },
      ],
    });
    const s = await svc.summary('b1', 'u1', '2026-10');
    expect(s.table4.available.allOther).toEqual({
      igst: 2900,
      cgst: 25,
      sgst: 25,
      cess: 0,
    });
    expect(s.table4.reversed.others).toEqual({
      igst: 0,
      cgst: 2.5,
      sgst: 2.5,
      cess: 0,
    });
    expect(s.table4.net).toEqual({
      igst: 2900,
      cgst: 22.5,
      sgst: 22.5,
      cess: 0,
    });
    expect(s.outlets[0]).toMatchObject({
      bills: 1,
      debitNotes: 1,
      transfersIn: 1,
    });
  });

  it('PII: the summary and the reference JSON carry no supplier; the register does; audit rows hold counts only', async () => {
    const { svc, audit } = setup({ bills: [bill()] });
    const s = await svc.summary('b1', 'u1', '2026-10');
    expect(JSON.stringify(s)).not.toContain(SUPPLIER);
    expect(JSON.stringify(s)).not.toContain('Pune Textiles');
    const file = await svc.file('b1', 'u1', '2026-10');
    expect(JSON.stringify(file.file)).not.toContain(SUPPLIER);
    expect(file.filename).toBe(`GSTR3B_${G}_102026_reference.json`);
    const reg = await svc.registerCsv('b1', 'u1', '2026-10');
    expect(reg.csv).toContain(SUPPLIER);
    expect(reg.filename).toBe(`ITC_REGISTER_${G}_102026.csv`);
    expect(audit.map((a) => a.data.businessId)).toEqual(['b1', 'b1']);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(SUPPLIER);
    expect(text).not.toContain('Pune Textiles');
    expect(audit[1].data.details).toMatchObject({
      kind: 'itc_register',
      rows: 1,
      format: 'csv',
    });
  });

  it('logs counts only when the outward side does not reconcile', async () => {
    const { svc, gstr1 } = setup({ bills: [bill()] });
    const built = (await gstr1.build()) as { summary: { net: object } };
    gstr1.build.mockResolvedValueOnce({
      ...built,
      summary: { ...built.summary, net: { ...NET, cgst: 1, totalTax: 1 } },
    });
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const s = await svc.summary('b1', 'u1', '2026-10');
    expect(s.reconciliation.matches).toBe(false);
    expect(warn).toHaveBeenCalled();
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(SUPPLIER);
    expect(logged).not.toContain('Pune Textiles');
    warn.mockRestore();
  });

  it('s.16(4): a bill counting in November after its FY (filed after 30 Nov) has lapsed', () => {
    const lapsed = lapseAfterDeadline(
      {
        parts: [
          { treatment: 'eligible', reason: null, tax: zeroTax() },
          { treatment: 'blocked_17_5', reason: 's17_5_csr', tax: zeroTax() },
          { treatment: 'not_itc', reason: 'no_supplier_gstin', tax: zeroTax() },
        ],
        nilInward: D(0),
      },
      '2026-03-15',
      '2026-11-10',
    );
    expect(lapsed.parts.map((p) => p.treatment)).toEqual([
      'lapsed_16_4',
      'lapsed_16_4',
      'not_itc',
    ]);
    // October (filed by 20 Nov) is still in time.
    expect(
      lapseAfterDeadline(
        {
          parts: [{ treatment: 'eligible', reason: null, tax: zeroTax() }],
          nilInward: D(0),
        },
        '2026-03-15',
        '2026-10-31',
      ).parts[0].treatment,
    ).toBe('eligible');
  });

  it('a November return reports the lapsed bill in 4D(2), not 4A(5)', async () => {
    const { svc, gstr1 } = setup({
      bills: [
        bill({
          supplierInvoiceDate: new Date('2026-03-15T00:00:00Z'),
          postedAt: new Date('2026-11-10T05:00:00Z'),
          createdAt: new Date('2026-11-10T05:00:00Z'),
        }),
      ],
    });
    const built = (await gstr1.build()) as {
      summary: Record<string, unknown>;
    };
    gstr1.build.mockResolvedValueOnce({
      ...built,
      summary: { ...built.summary, period: '2026-11', fp: '112026' },
    });
    const s = await svc.summary('b1', 'u1', '2026-11');
    expect(s.outlets[0].bills).toBe(1);
    expect(s.table4.available.allOther).toEqual({
      igst: 0,
      cgst: 0,
      sgst: 0,
      cess: 0,
    });
    expect(s.table4.ineligible.section16_4).toEqual({
      igst: 0,
      cgst: 25,
      sgst: 25,
      cess: 0,
    });
  });
});

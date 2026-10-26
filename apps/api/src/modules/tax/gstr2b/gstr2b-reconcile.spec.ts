import { Prisma } from '@prisma/client';
import { gstr2bInvoiceKey } from '@ocopus/domain';
import {
  docKeyOf,
  reconTotals,
  reconcileGstr2b,
  statementItc,
  type BooksDoc,
  type ReconHeads,
  type StatementDoc,
} from './gstr2b-reconcile';

const S1 = '27AAPFU0939F1ZV';
const S2 = '29AAACR5055K1Z3';
const SIB = '29AAACL1234A1Z5';

const h = (
  taxable: number,
  igst: number,
  cgst: number,
  sgst: number,
  cess = 0,
): ReconHeads => ({
  taxable: new Prisma.Decimal(taxable),
  igst: new Prisma.Decimal(igst),
  cgst: new Prisma.Decimal(cgst),
  sgst: new Prisma.Decimal(sgst),
  cess: new Prisma.Decimal(cess),
});

let n = 0;
const st = (o: Partial<StatementDoc>): StatementDoc => {
  const docNumber = o.docNumber ?? `INV-${++n}`;
  return {
    id: `r${++n}`,
    section: 'b2b',
    rejected: false,
    supplierGstin: S1,
    supplierName: 'Sunrise',
    supplierPeriod: '082026',
    supplierFiledOn: '2026-09-11',
    docType: 'INV',
    docNumber,
    docKey: gstr2bInvoiceKey(docNumber),
    docDate: '2026-08-05',
    originalDocNumber: null,
    originalDocKey: null,
    originalDocDate: null,
    heads: h(10000, 0, 900, 900),
    itcAvailable: true,
    itcReason: null,
    ...o,
  };
};
const bk = (o: Partial<BooksDoc>): BooksDoc => ({
  kind: 'bill',
  id: `b${++n}`,
  outletId: 'o1',
  outletName: 'MG Road',
  reference: `PB-${String(++n).padStart(4, '0')}`,
  supplierGstin: S1,
  supplierName: 'Sunrise',
  docNumber: 'INV-X',
  docDate: '2026-08-05',
  claimPeriod: '2026-08',
  heads: h(10000, 0, 900, 900),
  ...o,
});

const run = (
  statement: StatementDoc[],
  books: BooksDoc[],
  extra: { tolerance?: number; otherPeriods?: Map<string, string> } = {},
) =>
  reconcileGstr2b({
    period: '2026-08',
    tolerance: extra.tolerance ?? 1,
    statement,
    books,
    otherPeriods: extra.otherPeriods,
  });

describe('RX-50 reconcileGstr2b', () => {
  it('matches a bill by supplier, FY and a loosely normalised number', () => {
    const rows = run(
      [st({ docNumber: 'ST/26-27/0118' })],
      [bk({ docNumber: 'st-26-27-118' })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'matched',
      matchedBy: 'number',
      differences: [],
      document: { kind: 'bill', outletId: 'o1' },
    });
  });

  it('matches within the tolerance, and calls a larger gap a mismatch', () => {
    const within = run(
      [st({ docNumber: 'A1', heads: h(10000.8, 0, 900.5, 900.5) })],
      [bk({ docNumber: 'A1' })],
    );
    expect(within[0].status).toBe('matched');
    const beyond = run(
      [st({ docNumber: 'A1', heads: h(10000, 0, 902, 900) })],
      [bk({ docNumber: 'A1' })],
    );
    expect(beyond[0]).toMatchObject({
      status: 'mismatch',
      differences: ['cgst'],
    });
    expect(beyond[0].difference.cgst.toNumber()).toBe(2);
    // Zero tolerance: the paisa counts.
    expect(
      run(
        [st({ docNumber: 'A1', heads: h(10000.01, 0, 900, 900) })],
        [bk({ docNumber: 'A1' })],
        { tolerance: 0 },
      )[0].status,
    ).toBe('mismatch');
  });

  it('flags IGST reported where Luna has CGST+SGST', () => {
    const rows = run(
      [st({ docNumber: 'A2', heads: h(10000, 1800, 0, 0) })],
      [bk({ docNumber: 'A2' })],
    );
    expect(rows[0]).toMatchObject({
      status: 'mismatch',
      differences: ['igst', 'cgst', 'sgst'],
    });
  });

  it('flags another date in the same year', () => {
    const rows = run(
      [st({ docNumber: 'A3', docDate: '2026-08-06' })],
      [bk({ docNumber: 'A3', docDate: '2026-08-05' })],
    );
    expect(rows[0]).toMatchObject({
      status: 'mismatch',
      differences: ['date'],
    });
  });

  it('never matches the same number in another financial year', () => {
    const rows = run(
      [st({ docNumber: '118', docDate: '2026-08-05' })],
      [
        bk({
          docNumber: '118',
          docDate: '2025-08-05',
          claimPeriod: '2025-08',
        }),
      ],
    );
    expect(rows.map((r) => r.status)).toEqual(['missing_in_books']);
  });

  it('never matches another supplier with the same number', () => {
    const rows = run(
      [st({ docNumber: '118' })],
      [bk({ docNumber: '118', supplierGstin: S2 })],
    );
    expect(rows.map((r) => r.status).sort()).toEqual([
      'missing_in_2b',
      'missing_in_books',
    ]);
  });

  it('matches an amendment on the number it amends', () => {
    const rows = run(
      [
        st({
          section: 'b2ba',
          docNumber: 'SB/77A',
          originalDocNumber: 'SB/77',
          originalDocKey: 'SB77',
          originalDocDate: '2026-07-28',
          docDate: '2026-07-28',
        }),
      ],
      [
        bk({
          docNumber: 'SB-77',
          docDate: '2026-07-28',
          claimPeriod: '2026-07',
        }),
      ],
    );
    expect(rows[0]).toMatchObject({
      status: 'matched',
      matchedBy: 'amended_number',
    });
  });

  it('matches a supplier credit note to a debit note by amount', () => {
    const rows = run(
      [
        st({
          section: 'cdnr',
          docType: 'CN',
          docNumber: 'SC/009',
          docDate: '2026-08-25',
          heads: h(1000, 0, 90, 90),
        }),
      ],
      [
        bk({
          kind: 'debit_note',
          docNumber: 'INV2627/D000001',
          reference: 'INV2627/D000001',
          docDate: '2026-08-20',
          heads: h(1000, 0, 90, 90),
        }),
        bk({
          kind: 'debit_note',
          docNumber: 'INV2627/D000002',
          reference: 'INV2627/D000002',
          docDate: '2026-08-21',
          heads: h(400, 0, 36, 36),
        }),
      ],
    );
    const cn = rows.find((r) => r.source === 'gstr2b');
    expect(cn).toMatchObject({
      status: 'matched',
      matchedBy: 'amount',
      document: { kind: 'debit_note', reference: 'INV2627/D000001' },
    });
    // The other debit note is still waiting for its credit note.
    expect(rows.filter((r) => r.status === 'missing_in_2b')).toHaveLength(1);
  });

  it('matches a transfer invoice and its credit note by the sender’s numbers', () => {
    const rows = run(
      [
        st({
          supplierGstin: SIB,
          docNumber: 'INV2627/B000004',
          heads: h(5000, 900, 0, 0),
        }),
        st({
          section: 'cdnr',
          docType: 'CN',
          supplierGstin: SIB,
          docNumber: 'INV2627/BC00001',
          heads: h(500, 90, 0, 0),
        }),
      ],
      [
        bk({
          kind: 'transfer_invoice',
          supplierGstin: SIB,
          docNumber: 'INV2627/B000004',
          heads: h(5000, 900, 0, 0),
        }),
        bk({
          kind: 'transfer_credit_note',
          supplierGstin: SIB,
          docNumber: 'INV2627/BC00001',
          heads: h(500, 90, 0, 0),
        }),
      ],
    );
    expect(rows.map((r) => [r.status, r.document?.kind])).toEqual([
      ['matched', 'transfer_invoice'],
      ['matched', 'transfer_credit_note'],
    ]);
  });

  it('reports ITC not available even when Luna has the bill', () => {
    const rows = run(
      [
        st({
          docNumber: 'P1',
          itcAvailable: false,
          itcReason: 'place_of_supply',
        }),
        st({
          docNumber: 'R1',
          rejected: true,
          itcAvailable: false,
          itcReason: 'ims_rejected',
        }),
      ],
      [bk({ docNumber: 'P1' })],
    );
    expect(rows.map((r) => [r.status, r.matchedBy])).toEqual([
      ['itc_not_available', 'number'],
      ['itc_not_available', null],
    ]);
  });

  it('marks ISD documents and imports not tracked', () => {
    const rows = run(
      [
        st({ section: 'isd', docType: 'ISDI', docNumber: 'ISD/1' }),
        st({
          section: 'impg',
          docType: 'BOE',
          supplierGstin: null,
          docNumber: '7712345',
        }),
      ],
      [],
    );
    expect(rows.map((r) => r.status)).toEqual(['not_tracked', 'not_tracked']);
  });

  it('lists Luna documents claimed this month that the statement lacks', () => {
    const otherKey = docKeyOf(
      S1,
      'INV',
      '2026-08-30',
      gstr2bInvoiceKey('LATE-1'),
    );
    const rows = run(
      [],
      [
        bk({ docNumber: 'LATE-1', docDate: '2026-08-30' }),
        bk({ docNumber: 'NEVER-1' }),
        // Claimed in another month: not this month's business.
        bk({ docNumber: 'OLD-1', claimPeriod: '2026-07' }),
      ],
      { otherPeriods: new Map([[otherKey, '2026-09']]) },
    );
    expect(rows.map((r) => [r.status, r.docNumber, r.otherPeriod])).toEqual([
      ['missing_in_2b', 'LATE-1', '2026-09'],
      ['missing_in_2b', 'NEVER-1', null],
    ]);
  });

  it('matches each Luna document once', () => {
    const rows = run(
      [st({ docNumber: 'D1' }), st({ docNumber: 'D-1' })],
      [bk({ docNumber: 'D1' })],
    );
    expect(rows.map((r) => r.status)).toEqual(['matched', 'missing_in_books']);
  });

  it('totals per verdict, credit notes negative, and the statement ITC', () => {
    const rows = run(
      [
        st({ docNumber: 'T1' }),
        st({
          section: 'cdnr',
          docType: 'CN',
          docNumber: 'C1',
          heads: h(1000, 0, 90, 90),
        }),
        st({ docNumber: 'T2', itcAvailable: false, itcReason: 'other' }),
      ],
      [bk({ docNumber: 'T1' })],
    );
    const totals = reconTotals(rows);
    const matched = totals.find((t) => t.status === 'matched');
    expect(matched.count).toBe(1);
    expect(matched.gstr2b.cgst.toNumber()).toBe(900);
    const missing = totals.find((t) => t.status === 'missing_in_books');
    expect(missing.gstr2b.taxable.toNumber()).toBe(-1000);
    const itc = statementItc(rows);
    expect([itc.taxable, itc.cgst, itc.sgst].map((d) => d.toNumber())).toEqual([
      0, 810, 810,
    ]);
  });

  it('leaves amendments out of the statement ITC (the portal counts only the change)', () => {
    const rows = run(
      [
        st({ docNumber: 'O1' }),
        st({
          section: 'b2ba',
          docNumber: 'A1A',
          originalDocNumber: 'A1',
          originalDocKey: 'A1',
          originalDocDate: '2026-07-01',
          heads: h(10500, 0, 950, 950),
        }),
        st({
          section: 'cdnra',
          docType: 'CN',
          docNumber: 'C9A',
          heads: h(100, 0, 9, 9),
        }),
      ],
      [],
    );
    expect(statementItc(rows).cgst.toNumber()).toBe(900);
  });

  it('pairs credit notes with the closest debit notes, whatever the order', () => {
    const cn = (no: string, date: string, cgst: number) =>
      st({
        section: 'cdnr',
        docType: 'CN',
        docNumber: no,
        docDate: date,
        heads: h(1000, 0, cgst, cgst),
      });
    const dn = (ref: string, date: string, cgst: number) =>
      bk({
        kind: 'debit_note',
        docNumber: ref,
        reference: ref,
        docDate: date,
        heads: h(1000, 0, cgst, cgst),
      });
    const rows = run(
      [cn('CN1', '2026-08-02', 100), cn('CN2', '2026-08-03', 100.5)],
      [dn('DN-A', '2026-08-01', 100.5), dn('DN-B', '2026-08-01', 100)],
    );
    expect(
      rows
        .filter((r) => r.source === 'gstr2b')
        .map((r) => [r.docNumber, r.document?.reference]),
    ).toEqual([
      ['CN1', 'DN-B'],
      ['CN2', 'DN-A'],
    ]);
  });

  it('matches an April credit note to a March debit note (the year before)', () => {
    const rows = run(
      [
        st({
          section: 'cdnr',
          docType: 'CN',
          docNumber: 'CN-APR',
          docDate: '2026-04-03',
          heads: h(1000, 0, 90, 90),
        }),
      ],
      [
        bk({
          kind: 'debit_note',
          docNumber: 'D-MAR',
          docDate: '2026-03-28',
          claimPeriod: '2026-03',
          heads: h(1000, 0, 90, 90),
        }),
      ],
    );
    expect(rows.map((r) => r.status)).toEqual(['matched']);
  });

  it('never calls cess a difference (Luna records none)', () => {
    const rows = run(
      [st({ docNumber: 'CS1', heads: h(10000, 0, 900, 900, 1200) })],
      [bk({ docNumber: 'CS1' })],
    );
    expect(rows[0]).toMatchObject({ status: 'matched', differences: [] });
    expect(rows[0].difference.cess.toNumber()).toBe(1200);
  });

  it('totals a Luna-only debit note and an ISD credit note negative', () => {
    const rows = run(
      [
        st({
          section: 'isd',
          docType: 'ISDC',
          docNumber: 'ISDC1',
          heads: h(0, 0, 50, 50),
        }),
      ],
      [bk({ kind: 'debit_note', docNumber: 'DN9', heads: h(300, 0, 27, 27) })],
    );
    const totals = reconTotals(rows);
    expect(
      totals.find((t) => t.status === 'missing_in_2b').books.taxable.toNumber(),
    ).toBe(-300);
    expect(
      totals.find((t) => t.status === 'not_tracked').gstr2b.cgst.toNumber(),
    ).toBe(-50);
  });
});

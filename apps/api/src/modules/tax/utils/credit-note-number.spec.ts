import {
  assignCreditNoteNumberInTx,
  creditNoteDue,
  issueGstNoteNumberInTx,
} from './credit-note-number';

/**
 * Credit-note numbers (CGST Rule 53): own series per business, FY and kind,
 * FY of the refund date in the business time zone, atomic increment.
 */

type Counter = {
  businessId: string;
  financialYear: string;
  kind: string;
  lastNumber: number;
};

function fakeTx(
  restaurant: { settings: unknown; timezone: string | null } | null = {
    settings: {
      tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
    },
    timezone: 'Asia/Kolkata',
  },
) {
  const counters: Counter[] = [];
  const sql: string[] = [];
  const tx = {
    business: { findUnique: jest.fn().mockResolvedValue(restaurant) },
    $queryRawUnsafe: jest.fn(
      async (
        text: string,
        businessId: string,
        financialYear: string,
        kind: string,
      ) => {
        sql.push(text);
        // Yield first so concurrent callers interleave, as they would on the wire.
        await Promise.resolve();
        let row = counters.find(
          (c) =>
            c.businessId === businessId &&
            c.financialYear === financialYear &&
            c.kind === kind,
        );
        if (row) row.lastNumber += 1;
        else
          counters.push(
            (row = { businessId, financialYear, kind, lastNumber: 1 }),
          );
        return [{ last_number: row.lastNumber }];
      },
    ),
  };
  return { tx, counters, sql };
}

const invoiced = (at: Date, over: Record<string, unknown> = {}) => ({
  invoiceNumber: 'INV/2026-27/0007',
  creditNoteAmount: 40,
  at,
  ...over,
});

describe('assignCreditNoteNumberInTx', () => {
  it('issues consecutive compact note numbers from the credit-note series', async () => {
    const { tx, counters } = fakeTx();
    const at = new Date('2026-10-12T06:00:00Z');
    const a = await assignCreditNoteNumberInTx(tx as any, 'r-1', invoiced(at));
    const b = await assignCreditNoteNumberInTx(tx as any, 'r-1', invoiced(at));
    expect(a).toEqual({ number: 'INV2627/C000001', financialYear: '2026-27' });
    expect(b).toEqual({ number: 'INV2627/C000002', financialYear: '2026-27' });
    expect(counters).toEqual([
      {
        businessId: 'r-1',
        financialYear: '2026-27',
        kind: 'credit_note',
        lastNumber: 2,
      },
    ]);
  });

  it('a note never equals an invoice number of the same year', async () => {
    const { tx } = fakeTx();
    const n = await assignCreditNoteNumberInTx(
      tx as any,
      'r-1',
      invoiced(new Date('2026-10-12T06:00:00Z')),
    );
    expect(n.number).toMatch(/^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/);
    expect(n.number).toContain('/C');
  });

  it('uses the FY of the refund date in the business time zone, not the invoice FY', async () => {
    const { tx, counters } = fakeTx();
    // 31 March 23:50 IST: still FY 2026-27.
    const before = await assignCreditNoteNumberInTx(
      tx as any,
      'r-1',
      invoiced(new Date('2027-03-31T18:20:00Z')),
    );
    // 1 April 00:10 IST (UTC still says 31 March): FY 2027-28, a new counter,
    // although the invoice it credits is from 2026-27.
    const after = await assignCreditNoteNumberInTx(
      tx as any,
      'r-1',
      invoiced(new Date('2027-03-31T18:40:00Z')),
    );
    expect(before).toEqual({
      number: 'INV2627/C000001',
      financialYear: '2026-27',
    });
    expect(after).toEqual({
      number: 'INV2728/C000001',
      financialYear: '2027-28',
    });
    expect(counters.map((c) => [c.financialYear, c.lastNumber])).toEqual([
      ['2026-27', 1],
      ['2027-28', 1],
    ]);
  });

  it('a business on UTC turns over at 05:30 IST (why the timezone backfill exists)', async () => {
    const { tx } = fakeTx({
      settings: {
        tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
      },
      timezone: 'UTC',
    });
    const n = await assignCreditNoteNumberInTx(
      tx as any,
      'r-1',
      invoiced(new Date('2027-03-31T18:40:00Z')),
    );
    expect(n.financialYear).toBe('2026-27');
  });

  it('keeps one counter per business', async () => {
    const { tx, counters } = fakeTx();
    const at = new Date('2026-10-12T06:00:00Z');
    await assignCreditNoteNumberInTx(tx as any, 'r-1', invoiced(at));
    const other = await assignCreditNoteNumberInTx(
      tx as any,
      'r-2',
      invoiced(at),
    );
    expect(other?.number).toBe('INV2627/C000001');
    expect(counters).toHaveLength(2);
  });

  it('concurrent refunds get distinct consecutive numbers (one atomic upsert-increment each)', async () => {
    const { tx, sql } = fakeTx();
    const at = new Date('2026-10-12T06:00:00Z');
    const issued = await Promise.all(
      Array.from({ length: 25 }, () =>
        assignCreditNoteNumberInTx(tx as any, 'r-1', invoiced(at)),
      ),
    );
    const numbers = issued.map((n) => n.number).sort();
    expect(new Set(numbers).size).toBe(25);
    expect(numbers[0]).toBe('INV2627/C000001');
    expect(numbers[24]).toBe('INV2627/C000025');
    // The increment is a single INSERT … ON CONFLICT DO UPDATE … RETURNING,
    // never a read followed by a write.
    expect(
      sql.every((s) =>
        /INSERT INTO "gst_note_counters"[\s\S]*ON CONFLICT[\s\S]*DO UPDATE[\s\S]*RETURNING/.test(
          s,
        ),
      ),
    ).toBe(true);
  });

  it('issues nothing for an order with no invoice number', async () => {
    const { tx, counters } = fakeTx();
    for (const invoiceNumber of [null, undefined, '']) {
      await expect(
        assignCreditNoteNumberInTx(
          tx as any,
          'r-1',
          invoiced(new Date(), { invoiceNumber }),
        ),
      ).resolves.toBeNull();
    }
    expect(counters).toHaveLength(0);
    expect(tx.business.findUnique).not.toHaveBeenCalled();
  });

  it('issues nothing for a refund with no credit-note value (surplus/overpayment only)', async () => {
    const { tx, counters } = fakeTx();
    await expect(
      assignCreditNoteNumberInTx(
        tx as any,
        'r-1',
        invoiced(new Date(), { creditNoteAmount: 0 }),
      ),
    ).resolves.toBeNull();
    expect(counters).toHaveLength(0);
  });

  it('issues even when tax was turned off after the invoice', async () => {
    const { tx } = fakeTx({
      settings: {
        tax: { enabled: false, invoicePrefix: 'KOL', financialYearStart: 4 },
      },
      timezone: 'Asia/Kolkata',
    });
    const n = await assignCreditNoteNumberInTx(
      tx as any,
      'r-1',
      invoiced(new Date('2026-10-12T06:00:00Z')),
    );
    expect(n.number).toBe('KOL2627/C000001');
  });

  it('creditNoteDue', () => {
    expect(
      creditNoteDue({ invoiceNumber: 'INV/2026-27/0001', creditNoteAmount: 1 }),
    ).toBe(true);
    expect(creditNoteDue({ invoiceNumber: null, creditNoteAmount: 1 })).toBe(
      false,
    );
    expect(
      creditNoteDue({ invoiceNumber: 'INV/2026-27/0001', creditNoteAmount: 0 }),
    ).toBe(false);
  });
});

// RX-06: purchase-return debit notes take the same counter rules in their own
// series: gap-free per business and FY, the FY of the issue date in the
// business time zone.
describe('issueGstNoteNumberInTx (debit notes)', () => {
  it('numbers debit notes apart from credit notes, consecutively', async () => {
    const { tx, counters } = fakeTx();
    const at = new Date('2026-10-26T06:00:00Z');
    const d1 = await issueGstNoteNumberInTx(tx as any, 'r-1', 'debit_note', at);
    const c1 = await assignCreditNoteNumberInTx(tx as any, 'r-1', invoiced(at));
    const d2 = await issueGstNoteNumberInTx(tx as any, 'r-1', 'debit_note', at);
    expect([d1?.number, c1?.number, d2?.number]).toEqual([
      'INV2627/D000001',
      'INV2627/C000001',
      'INV2627/D000002',
    ]);
    expect(counters.map((c) => [c.kind, c.lastNumber])).toEqual([
      ['debit_note', 2],
      ['credit_note', 1],
    ]);
  });

  it('turns over at midnight on 31 March in the business time zone', async () => {
    const { tx } = fakeTx();
    const before = await issueGstNoteNumberInTx(
      tx as any,
      'r-1',
      'debit_note',
      new Date('2027-03-31T18:20:00Z'),
    );
    const after = await issueGstNoteNumberInTx(
      tx as any,
      'r-1',
      'debit_note',
      new Date('2027-03-31T18:40:00Z'),
    );
    expect(before).toEqual({
      number: 'INV2627/D000001',
      financialYear: '2026-27',
    });
    expect(after).toEqual({
      number: 'INV2728/D000001',
      financialYear: '2027-28',
    });
  });
});

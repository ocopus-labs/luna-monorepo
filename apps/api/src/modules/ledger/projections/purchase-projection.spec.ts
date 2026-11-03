import { Prisma } from '@prisma/client';
import { totals, type DesiredEntry } from '../journal-math';
import {
  grniShares,
  projectDebitNote,
  projectGoodsReceipt,
  projectPurchaseBill,
  projectSupplierOpening,
  projectVendorPayment,
  type DebitNoteSnapshot,
  type PurchaseBillSnapshot,
} from './purchase-projection';

const TZ = 'Asia/Kolkata';
const CTX = { currency: 'INR', timeZone: TZ };
const D = (v: string | number) => new Prisma.Decimal(v);

/** Net (debit − credit) per account code (+ party), as strings. */
function net(entries: DesiredEntry[], party = false): Record<string, string> {
  const m = new Map<string, Prisma.Decimal>();
  for (const e of entries) {
    for (const l of e.lines) {
      const k =
        party && l.partyId ? `${l.account.code}@${l.partyId}` : l.account.code;
      m.set(k, (m.get(k) ?? D(0)).plus(l.debit).minus(l.credit));
    }
  }
  return Object.fromEntries([...m].map(([k, v]) => [k, v.toFixed(2)]));
}

function balanced(entries: DesiredEntry[]) {
  for (const e of entries) {
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
  }
}

describe('projectGoodsReceipt (RX-29)', () => {
  const grn = {
    id: 'r1',
    number: 1,
    supplierId: 's1',
    receivedAt: new Date('2026-10-20T20:00:00Z'), // 21 Oct in IST
    landedValue: '10780.00',
    lines: [
      { id: 'l1', value: '6000.00', landedCost: '468.00' },
      { id: 'l2', value: '4000.00', landedCost: '312.00' },
    ],
    stockRows: [
      { sourceId: 'l1', value: '6468.00' },
      { sourceId: 'l2', value: '4312.01' }, // the paisa the WAC row rounded
    ],
  };

  it('Dr stock (the rows) / Cr GRNI (supplier) at landed value; the rounding paisa to variance', () => {
    const e = projectGoodsReceipt(grn, CTX);
    balanced(e);
    expect(e[0].documentDate).toBe('2026-10-21');
    expect(e[0].sourceType).toBe('goods_receipt');
    expect(net(e, true)).toEqual({
      inventory: '10780.01',
      'grni@s1': '-10780.00',
      purchase_price_variance: '-0.01',
    });
  });

  it('an untracked line (no stock row) goes to Purchases (not stocked)', () => {
    const e = projectGoodsReceipt(
      { ...grn, stockRows: [{ sourceId: 'l1', value: '6468.00' }] },
      CTX,
    );
    expect(net(e)).toEqual({
      inventory: '6468.00',
      'purchases.non_stock': '4312.00',
      grni: '-10780.00',
    });
  });

  it('nothing received posts nothing; a missing receipt posts nothing', () => {
    expect(
      projectGoodsReceipt(
        { ...grn, landedValue: 0, lines: [], stockRows: [] },
        CTX,
      ),
    ).toEqual([]);
    expect(projectGoodsReceipt(null, CTX)).toEqual([]);
  });
});

describe('grniShares (RX-29)', () => {
  it('each bill clears its GRN value; the one completing the line clears the rest', () => {
    // 3 × ₹33.333 = ₹100.00 received, billed 1 + 1 + 1.
    const s = grniShares({ qty: 3, value: '100.00' }, [
      { id: 'a', matchedQty: 1, grnValue: '33.33' },
      { id: 'b', matchedQty: 1, grnValue: '33.33' },
      { id: 'c', matchedQty: 1, grnValue: '33.33' },
    ]);
    expect([...s.values()].map((v) => v.toFixed(2))).toEqual([
      '33.33',
      '33.33',
      '33.34',
    ]);
  });

  it('a line still open clears only what was billed', () => {
    const s = grniShares({ qty: 10, value: '1000.00' }, [
      { id: 'a', matchedQty: 4, grnValue: '400.00' },
    ]);
    expect(s.get('a').toFixed(2)).toBe('400.00');
  });

  it('a later line matching nothing (over-billed qty) clears nothing more', () => {
    const s = grniShares({ qty: 2, value: '200.00' }, [
      { id: 'a', matchedQty: 2, grnValue: '200.00' },
      { id: 'b', matchedQty: 0, grnValue: '0' },
    ]);
    expect(s.get('b').toFixed(2)).toBe('0.00');
  });

  it('property: a line billed in random parts clears exactly its value', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 300; run++) {
      const qty = 1 + Math.floor(rnd() * 40);
      const price = D(Math.floor(rnd() * 100000) / 1000);
      const value = D(qty)
        .mul(price)
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      const parts: Array<{ id: string; matchedQty: number; grnValue: string }> =
        [];
      let left = qty;
      let i = 0;
      while (left > 0) {
        const q = Math.min(left, 1 + Math.floor(rnd() * qty));
        parts.push({
          id: `p${i++}`,
          matchedQty: q,
          grnValue: D(q)
            .mul(price)
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
            .toFixed(2),
        });
        left -= q;
      }
      const sum = [...grniShares({ qty, value }, parts).values()].reduce(
        (s, v) => s.plus(v),
        D(0),
      );
      expect(sum.toFixed(2)).toBe(value.toFixed(2));
    }
  });
});

describe('projectPurchaseBill (RX-29)', () => {
  const bill: PurchaseBillSnapshot = {
    id: 'b1',
    number: 1,
    supplierId: 's1',
    status: 'posted',
    supplierInvoiceNo: 'SI-77',
    supplierInvoiceDate: new Date('2026-10-22T00:00:00Z'),
    taxableAmount: '10920.00',
    roundOff: '0.40',
    totalAmount: '12366.00',
    lines: [
      // goods: 6000 at GRN, billed 6120 (price +2 %), all still on hand.
      {
        id: 'g1',
        kind: 'goods',
        taxableValue: '6120.00',
        gstRate: 18,
        cgstAmount: '550.80',
        sgstAmount: '550.80',
        igstAmount: 0,
        itcEligible: true,
        grnValue: '6000.00',
      },
      // goods: 4000 at GRN, billed 4000, ITC blocked (s.17(5)).
      {
        id: 'g2',
        kind: 'goods',
        taxableValue: '4000.00',
        gstRate: 5,
        cgstAmount: '100.00',
        sgstAmount: '100.00',
        igstAmount: 0,
        itcEligible: false,
        grnValue: '4000.00',
      },
      // the GRN's ₹780 charges, billed at ₹800.
      {
        id: 'c1',
        kind: 'charges',
        taxableValue: '800.00',
        gstRate: 18,
        cgstAmount: '72.00',
        sgstAmount: '72.00',
        igstAmount: 0,
        itcEligible: true,
        grnValue: '780.00',
      },
    ],
    grni: new Map(),
    revalueRows: [{ value: '120.00' }],
  };

  it('clears GRNI, revalues stock by its rows, variance takes the rest; ITC by head and rate; Cr the supplier', () => {
    const e = projectPurchaseBill(bill, CTX);
    balanced(e);
    expect(e[0].documentDate).toBe('2026-10-22');
    expect(net(e, true)).toEqual({
      'grni@s1': '10780.00',
      inventory: '120.00',
      purchase_price_variance: '20.00',
      'tax.input.cgst.9': '622.80',
      'tax.input.sgst.9': '622.80',
      gst_not_claimable: '200.00',
      round_off: '0.40',
      'creditors@s1': '-12366.00',
    });
  });

  it('a revaluation posted on the invoice day (business time) stays in the bill’s one entry', () => {
    // 2026-10-22 23:30 IST = 18:00 UTC: still the invoice day in Kolkata.
    const e = projectPurchaseBill(
      {
        ...bill,
        revalueRows: [
          { value: '120.00', performedAt: new Date('2026-10-22T18:00:00Z') },
        ],
      },
      CTX,
    );
    expect(e).toHaveLength(1);
    expect(net(e).inventory).toBe('120.00');
  });

  it('a bill posted after its invoice date revalues stock on the posting day: Stock in hand follows the stock ledger', () => {
    // Invoice 22 Oct, entered 2 Nov 10:00 IST.
    const e = projectPurchaseBill(
      {
        ...bill,
        revalueRows: [
          { value: '100.00', performedAt: new Date('2026-11-02T04:30:00Z') },
          { value: '20.00', performedAt: new Date('2026-11-02T04:30:00Z') },
        ],
      },
      CTX,
    );
    balanced(e);
    expect(e.map((x) => x.documentDate)).toEqual(['2026-10-22', '2026-11-02']);
    // The bill on its invoice date: the stock's share parked on Stock
    // revaluation pending (an asset, so the month's profit is unchanged);
    // the supplier, the variance and ITC as in the one-entry bill.
    expect(net([e[0]], true)).toEqual({
      'grni@s1': '10780.00',
      stock_revaluation_pending: '120.00',
      purchase_price_variance: '20.00',
      'tax.input.cgst.9': '622.80',
      'tax.input.sgst.9': '622.80',
      gst_not_claimable: '200.00',
      round_off: '0.40',
      'creditors@s1': '-12366.00',
    });
    // The revaluation on the day the stock ledger moved, same source.
    expect(e[1]).toMatchObject({
      sourceType: 'purchase_bill',
      sourceId: 'b1',
    });
    expect(net([e[1]])).toEqual({
      inventory: '120.00',
      stock_revaluation_pending: '-120.00',
    });
    // Over both entries the books are what the one-entry bill posts.
    const { stock_revaluation_pending: cleared, ...rest } = net(e, true);
    expect(cleared).toBe('0.00');
    expect(rest).toEqual(net(projectPurchaseBill(bill, CTX), true));
  });

  it('a negative revaluation on a later day credits stock that day', () => {
    const e = projectPurchaseBill(
      {
        ...bill,
        revalueRows: [
          { value: '-30.00', performedAt: new Date('2026-11-05T06:00:00Z') },
        ],
      },
      CTX,
    );
    balanced(e);
    expect(e[1].documentDate).toBe('2026-11-05');
    expect(net([e[1]])).toEqual({
      inventory: '-30.00',
      stock_revaluation_pending: '30.00',
    });
    expect(net([e[0]]).stock_revaluation_pending).toBe('-30.00');
  });

  it('rows on the invoice day and on a later day split by day; midnight in the business time zone starts the next day', () => {
    const e = projectPurchaseBill(
      {
        ...bill,
        revalueRows: [
          // 22 Oct 23:59 IST: the invoice day.
          { value: '70.00', performedAt: new Date('2026-10-22T18:29:00Z') },
          // 23 Oct 00:00 IST: the next day.
          { value: '50.00', performedAt: new Date('2026-10-22T18:30:00Z') },
        ],
      },
      CTX,
    );
    balanced(e);
    expect(e.map((x) => x.documentDate)).toEqual(['2026-10-22', '2026-10-23']);
    expect(net([e[0]])).toMatchObject({
      inventory: '70.00',
      stock_revaluation_pending: '50.00',
      purchase_price_variance: '20.00',
    });
    expect(net([e[1]])).toEqual({
      inventory: '50.00',
      stock_revaluation_pending: '-50.00',
    });
  });

  it('uses the GRNI share the projector worked out (the paisa a split line left)', () => {
    const e = projectPurchaseBill(
      { ...bill, grni: new Map([['g1', D('6000.01')]]) },
      CTX,
    );
    const n = net(e);
    expect(n.grni).toBe('10780.01');
    expect(n.purchase_price_variance).toBe('19.99');
  });

  it('IGST at the slab rate', () => {
    const e = projectPurchaseBill(
      {
        ...bill,
        roundOff: 0,
        totalAmount: '7221.60',
        lines: [
          {
            ...bill.lines[0],
            cgstAmount: 0,
            sgstAmount: 0,
            igstAmount: '1101.60',
          },
        ],
        revalueRows: [],
      },
      CTX,
    );
    expect(net(e)['tax.input.igst.18']).toBe('1101.60');
  });

  it('held or cancelled bills post nothing', () => {
    expect(projectPurchaseBill({ ...bill, status: 'held' }, CTX)).toEqual([]);
    expect(projectPurchaseBill({ ...bill, status: 'cancelled' }, CTX)).toEqual(
      [],
    );
    expect(projectPurchaseBill(null, CTX)).toEqual([]);
  });

  it('a total more than ₹1 off its lines refuses to post (backs off)', () => {
    expect(() =>
      projectPurchaseBill({ ...bill, totalAmount: '13300.00' }, CTX),
    ).toThrow(/LEDGER_ROUND_OFF_TOO_LARGE/);
  });
});

describe('projectDebitNote (RX-29)', () => {
  const note: DebitNoteSnapshot = {
    id: 'n1',
    supplierId: 's1',
    debitNoteNumber: 'INV2627/D000001',
    debitNoteDate: new Date('2026-10-25T00:00:00Z'),
    totalAmount: '1416.00',
    lines: [
      {
        gstRate: 18,
        cgstAmount: '108.00',
        sgstAmount: '108.00',
        igstAmount: 0,
        itcReversed: true,
      },
    ],
    // ₹1,200 note value, stock left at ₹1,293.60 (landed incl. freight share).
    stockRows: [{ value: '-1293.60' }],
  };

  it('Dr supplier, Cr stock at stock value, Cr input tax reversed, variance the rest', () => {
    const e = projectDebitNote(note, CTX);
    balanced(e);
    expect(net(e, true)).toEqual({
      'creditors@s1': '1416.00',
      inventory: '-1293.60',
      'tax.input.cgst.9': '-108.00',
      'tax.input.sgst.9': '-108.00',
      purchase_price_variance: '93.60',
    });
  });

  it('a blocked line reverses no ITC: its tax comes off GST not claimable', () => {
    const e = projectDebitNote(
      { ...note, lines: [{ ...note.lines[0], itcReversed: false }] },
      CTX,
    );
    expect(net(e).gst_not_claimable).toBe('-216.00');
    expect(net(e)['tax.input.cgst.9']).toBeUndefined();
  });

  it('a damaged line moves no stock: its whole value reverses the variance account', () => {
    const e = projectDebitNote({ ...note, stockRows: [] }, CTX);
    expect(net(e).purchase_price_variance).toBe('-1200.00');
  });

  it('a no-bill return at WAC with no GST', () => {
    const e = projectDebitNote(
      {
        ...note,
        totalAmount: '500.00',
        lines: [],
        stockRows: [{ value: '-500.00' }],
      },
      CTX,
    );
    expect(net(e, true)).toEqual({
      'creditors@s1': '500.00',
      inventory: '-500.00',
    });
  });
});

describe('projectVendorPayment / projectSupplierOpening (RX-29)', () => {
  const pay = {
    id: 'p1',
    number: 3,
    supplierId: 's1',
    paidOn: new Date('2026-10-26T00:00:00Z'),
    paidFrom: 'bank',
    amount: '10000.00',
    currency: 'INR',
  };

  it('RX-07b: a voided payment wants no entry (the projector reverses its posting)', () => {
    expect(
      projectVendorPayment(
        { ...pay, voidedAt: new Date('2026-10-27T05:00:00Z') },
        CTX,
      ),
    ).toEqual([]);
    expect(projectVendorPayment({ ...pay, voidedAt: null }, CTX)).toHaveLength(
      1,
    );
  });

  it('Dr the supplier, Cr the money account it was paid from', () => {
    for (const [paidFrom, head] of [
      ['bank', 'bank'],
      ['cash_drawer', 'cash'],
      ['cash_in_hand', 'cash'],
    ]) {
      const e = projectVendorPayment({ ...pay, paidFrom }, CTX);
      balanced(e);
      expect(net(e, true)).toEqual({
        'creditors@s1': '10000.00',
        [head]: '-10000.00',
      });
      expect(e[0].narration).toBe('Supplier payment VP-0003');
    }
  });

  it('a payment or opening in another currency than the business refuses to post', () => {
    expect(() =>
      projectVendorPayment({ ...pay, currency: 'USD' }, CTX),
    ).toThrow(/LEDGER_CURRENCY_MISMATCH/);
    expect(() =>
      projectSupplierOpening(
        {
          id: 's1',
          openingBalance: '10.00',
          openingBalanceOn: null,
          openingBalanceCurrency: 'USD',
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
        CTX,
      ),
    ).toThrow(/LEDGER_CURRENCY_MISMATCH/);
  });

  it('opening payable: Cr the supplier on its as-of date; zero or gone posts nothing', () => {
    const s = {
      id: 's1',
      openingBalance: '2500.00',
      openingBalanceOn: new Date('2026-04-01T00:00:00Z'),
      openingBalanceCurrency: 'INR',
      createdAt: new Date('2026-10-01T00:00:00Z'),
    };
    const e = projectSupplierOpening(s, CTX);
    expect(e[0].documentDate).toBe('2026-04-01');
    expect(net(e, true)).toEqual({
      opening_balance: '2500.00',
      'creditors@s1': '-2500.00',
    });
    // A negative opening (the supplier owes us) is a debit.
    expect(
      net(
        projectSupplierOpening({ ...s, openingBalance: '-100.00' }, CTX),
        true,
      )['creditors@s1'],
    ).toBe('100.00');
    expect(projectSupplierOpening({ ...s, openingBalance: 0 }, CTX)).toEqual(
      [],
    );
    expect(projectSupplierOpening(null, CTX)).toEqual([]);
  });
});

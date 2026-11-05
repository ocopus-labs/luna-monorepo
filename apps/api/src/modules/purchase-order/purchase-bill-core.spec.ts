// Purchase bills on the money path (RX-05, retail-ERP plan §6 lane A): the
// 3-way match (PO price ↔ GRN quantity ↔ bill) with tolerance, GST heads per
// line per head, ITC eligibility (s.16 and s.17(5)), and the price variance
// split between stock value and the variance account. Pure: no db.
import { Prisma } from '@prisma/client';
import {
  billInvoiceDateOf,
  computeBill,
  dueDateOf,
  invoiceNoOf,
  itcTimeBarredOn,
  priceVerdict,
  refUnitPriceOf,
  splitVariance,
  type BillContext,
  type ChargesSource,
  type GoodsSource,
  type ItemOnHand,
} from './purchase-bill-core';

const D = (v: string | number) => new Prisma.Decimal(v);

const CTX: BillContext = {
  gst: true,
  supplyType: 'intra',
  supplierRegistered: true,
  claimsItc: true,
  itcTimeBarred: false,
  qtyTolerancePct: D(0),
  priceTolerancePct: D(2),
  defaultTaxRate: 5,
};

function goods(over: Partial<GoodsSource> = {}): GoodsSource {
  return {
    receiptId: 'r1',
    receiptLineId: 'rl1',
    inventoryItemId: 'kurta-m',
    description: 'Kurta M',
    unit: 'piece',
    qty: D(20),
    qtyBase: D(20),
    billedQty: D(0),
    grnUnitCost: D(900),
    refUnitPrice: D(900),
    gstRate: D(5),
    hsnCode: '6205',
    ...over,
  };
}

const map = <T extends { receiptLineId?: string; receiptId: string }>(
  rows: T[],
  key: 'receiptLineId' | 'receiptId',
) => new Map(rows.map((r) => [r[key] as string, r]));

const noCharges = new Map<string, ChargesSource>();

function bill(
  lines: Parameters<typeof computeBill>[1],
  sources: GoodsSource[] = [goods()],
  ctx: BillContext = CTX,
  charges: Map<string, ChargesSource> = noCharges,
  roundOff?: number,
) {
  return computeBill(
    ctx,
    lines,
    map(sources, 'receiptLineId') as Map<string, GoodsSource>,
    charges,
    roundOff,
  );
}

describe('purchase bill: tax heads', () => {
  it('intra-state: CGST and SGST each rounded half-up per line, equal', () => {
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 333.33 }],
      [goods({ refUnitPrice: D(333.33), grnUnitCost: D(333.33) })],
    );
    // 333.33 × 5 % ÷ 2 = 8.33325 → 8.33 each.
    expect(b.lines[0]).toMatchObject({
      cgst: D('8.33'),
      sgst: D('8.33'),
      igst: D(0),
    });
    expect(b.totals.total.toFixed(2)).toBe('349.99');
  });

  it('inter-state: IGST only', () => {
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 900 }],
      [goods()],
      { ...CTX, supplyType: 'inter' },
    );
    expect(b.totals).toMatchObject({ cgst: D(0), sgst: D(0), igst: D(900) });
    expect(b.totals.total.toFixed(2)).toBe('18900.00');
  });

  it('a business not on GST pays no tax and claims none', () => {
    const b = bill(
      [
        {
          kind: 'goods',
          receiptLineId: 'rl1',
          quantity: 20,
          unitPrice: 900,
          gstRate: 18,
        },
      ],
      [goods()],
      { ...CTX, gst: false, supplyType: null },
    );
    expect(b.lines[0]).toMatchObject({
      gstRate: D(0),
      itcEligible: false,
      itcBlockReason: 'not_on_gst',
    });
    expect(b.totals.total.toFixed(2)).toBe('18000.00');
  });

  it('an unregistered supplier charges no GST: no tax by default, a rate is refused', () => {
    const ctx = { ...CTX, supplierRegistered: false };
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 900 }],
      [goods()],
      ctx,
    );
    expect(b.lines[0]).toMatchObject({
      gstRate: D(0),
      cgst: D(0),
      itcBlockReason: 'no_supplier_gstin',
    });
    expect(b.totals.total.toFixed(2)).toBe('18000.00');
    expect(() =>
      bill(
        [
          {
            kind: 'goods',
            receiptLineId: 'rl1',
            quantity: 20,
            unitPrice: 900,
            gstRate: 5,
          },
        ],
        [goods()],
        ctx,
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: { index: 0, reason: 'unregistered_gst' },
        }),
      }),
    );
  });

  it('the PO line rate is the default; a rate that is no GST rate is refused', () => {
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 100 }],
      [goods({ gstRate: D(12), refUnitPrice: D(100), grnUnitCost: D(100) })],
    );
    expect(b.lines[0].gstRate.toFixed(2)).toBe('12.00');
    expect(() =>
      bill([
        {
          kind: 'goods',
          receiptLineId: 'rl1',
          quantity: 1,
          unitPrice: 900,
          gstRate: 7,
        },
      ]),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PURCHASE_BILL_LINE_INVALID',
        }),
      }),
    );
  });

  it('round-off within ±₹1 joins the total; more is refused', () => {
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 333.33 }],
      [goods({ refUnitPrice: D(333.33), grnUnitCost: D(333.33) })],
      CTX,
      noCharges,
      0.01,
    );
    expect(b.totals.total.toFixed(2)).toBe('350.00');
    expect(() =>
      bill(
        [{ kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 900 }],
        [goods()],
        CTX,
        noCharges,
        1.5,
      ),
    ).toThrow();
  });
});

describe('purchase bill: ITC', () => {
  const line = {
    kind: 'goods' as const,
    receiptLineId: 'rl1',
    quantity: 20,
    unitPrice: 900,
  };

  it('claimable by head when eligible; blocked tax totals the rest', () => {
    const b = bill(
      [
        line,
        {
          kind: 'goods',
          receiptLineId: 'rl2',
          quantity: 10,
          unitPrice: 900,
          itcEligible: false,
          itcBlockReason: 's17_5_personal_use',
        },
      ],
      [goods(), goods({ receiptLineId: 'rl2', inventoryItemId: 'kurta-l' })],
    );
    expect(b.totals).toMatchObject({
      itcCgst: D(450),
      itcSgst: D(450),
      itcIgst: D(0),
      itcBlocked: D(450),
    });
    expect(b.lines[1]).toMatchObject({
      itcEligible: false,
      itcBlockReason: 's17_5_personal_use',
    });
    expect(
      b.totals.itcCgst
        .add(b.totals.itcSgst)
        .add(b.totals.itcIgst)
        .add(b.totals.itcBlocked),
    ).toEqual(b.totals.cgst.add(b.totals.sgst).add(b.totals.igst));
  });

  it('not eligible without a reason is refused', () => {
    expect(() => bill([{ ...line, itcEligible: false }])).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PURCHASE_BILL_ITC_REASON_REQUIRED',
        }),
      }),
    );
    // A server-only reason can't be picked by a person.
    expect(() =>
      bill([{ ...line, itcEligible: false, itcBlockReason: 'time_barred' }]),
    ).toThrow();
  });

  it('no supplier GSTIN (s.16(2)(a)) and past the s.16(4) deadline block every line', () => {
    expect(
      bill([line], [goods()], { ...CTX, supplierRegistered: false }).lines[0]
        .itcBlockReason,
    ).toBe('no_supplier_gstin');
    const barred = bill([line], [goods()], { ...CTX, itcTimeBarred: true });
    expect(barred.lines[0].itcBlockReason).toBe('time_barred');
    expect(barred.totals.itcBlocked.toFixed(2)).toBe('900.00');
  });

  it('a food business on the 5 % restaurant rate claims no ITC: every line blocked as no_itc_scheme, tax kept on the bill', () => {
    // Paneer from a registered dairy for a restaurant (restaurant service at
    // 5 % is on condition that no ITC is taken): the GST is still on the
    // bill (the supplier charged it), none of it is claimable.
    const paneer = goods({
      inventoryItemId: 'paneer',
      description: 'Paneer',
      unit: 'kg',
      qty: D(10),
      qtyBase: D(10000),
      grnUnitCost: D(360),
      refUnitPrice: D(360),
      gstRate: D(5),
      hsnCode: '0406',
    });
    const food = { ...CTX, claimsItc: false };
    const b = bill([{ ...line, unitPrice: 360, quantity: 10 }], [paneer], food);
    expect(b.lines[0].itcEligible).toBe(false);
    expect(b.lines[0].itcBlockReason).toBe('no_itc_scheme');
    expect(b.totals.itcCgst.toFixed(2)).toBe('0.00');
    expect(b.totals.itcSgst.toFixed(2)).toBe('0.00');
    expect(b.totals.itcBlocked.toFixed(2)).toBe('180.00');
    expect(b.totals.cgst.add(b.totals.sgst).toFixed(2)).toBe('180.00');
    // Not on GST still wins (nothing was charged to claim).
    expect(
      bill([line], [goods()], { ...food, gst: false }).lines[0].itcBlockReason,
    ).toBe('not_on_gst');
    // The same bill for a restaurant in specified premises (18 % with ITC).
    const claimed = bill(
      [{ ...line, unitPrice: 360, quantity: 10 }],
      [paneer],
      CTX,
    );
    expect(claimed.lines[0].itcEligible).toBe(true);
    expect(claimed.totals.itcBlocked.toFixed(2)).toBe('0.00');
  });

  it('the deadline is 30 November after the financial year, in the business time zone', () => {
    const tz = 'Asia/Kolkata';
    expect(
      itcTimeBarredOn('2025-06-01', tz, new Date('2026-11-30T18:00:00Z')),
    ).toBe(false); // 30 Nov 23:30 IST
    expect(
      itcTimeBarredOn('2025-06-01', tz, new Date('2026-11-30T18:31:00Z')),
    ).toBe(true); // 1 Dec IST
    expect(
      itcTimeBarredOn('2026-03-31', tz, new Date('2026-11-30T10:00:00Z')),
    ).toBe(false);
  });
});

describe('purchase bill: 3-way match', () => {
  it('partial billing of a GRN is within; the rest stays billable', () => {
    const b = bill([
      { kind: 'goods', receiptLineId: 'rl1', quantity: 12, unitPrice: 900 },
    ]);
    expect(b.matchStatus).toBe('matched');
    expect(b.lines[0]).toMatchObject({
      matchedQty: D(12),
      matchStatus: 'matched',
    });
    const rest = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 8, unitPrice: 900 }],
      [goods({ billedQty: D(12) })],
    );
    expect(rest.matchStatus).toBe('matched');
  });

  it('billing more than the GRN left is held, unless within the qty tolerance', () => {
    const over = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 9, unitPrice: 900 }],
      [goods({ billedQty: D(12) })],
    );
    expect(over.lines[0]).toMatchObject({
      matchStatus: 'qty_over',
      matchedQty: D(8),
    });
    expect(over.matchStatus).toBe('mismatch');
    // 5 % of 20 = 1 piece allowance.
    const tol = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 9, unitPrice: 900 }],
      [goods({ billedQty: D(12) })],
      {
        ...CTX,
        qtyTolerancePct: D(5),
      },
    );
    expect(tol.lines[0].matchStatus).toBe('matched');
  });

  it('the qty allowance is shared: a later bill can’t reuse what an earlier one took', () => {
    const ctx = { ...CTX, qtyTolerancePct: D(2) };
    // 100 received, 2 % = 2 more. Bill A took 102; bill B for 2 more is over.
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 2, unitPrice: 900 }],
      [goods({ qty: D(100), qtyBase: D(100), billedQty: D(102) })],
      ctx,
    );
    expect(b.lines[0]).toMatchObject({
      matchStatus: 'qty_over',
      matchedQty: D(0),
    });
    const first = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 102, unitPrice: 900 }],
      [goods({ qty: D(100), qtyBase: D(100) })],
      ctx,
    );
    expect(first.lines[0].matchStatus).toBe('matched');
  });

  it('price outside ±tolerance of the reference is price_over / price_under', () => {
    const at = (p: number) =>
      bill([
        { kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: p },
      ]).lines[0].matchStatus;
    expect(at(918)).toBe('matched');
    expect(at(918.01)).toBe('price_over');
    expect(at(882)).toBe('matched');
    expect(at(881.99)).toBe('price_under');
    const both = bill([
      { kind: 'goods', receiptLineId: 'rl1', quantity: 21, unitPrice: 950 },
    ]);
    expect(both.lines[0].matchStatus).toBe('qty_and_price');
  });

  it('the reference is the PO price, or the GRN price after an owner override or without a PO', () => {
    expect(refUnitPriceOf(D(950), D(900), false)).toEqual(D(900));
    expect(refUnitPriceOf(D(950), D(900), true)).toEqual(D(950));
    expect(refUnitPriceOf(D(950), null, false)).toEqual(D(950));
    expect(priceVerdict(D(100), D(100), D(0))).toBe('within');
  });

  it('charges match the GRN charges with the price tolerance; freight the GRN never had holds the bill', () => {
    const charges = new Map<string, ChargesSource>([
      [
        'r1',
        {
          receiptId: 'r1',
          grnNumber: 'GRN-0001',
          charges: D(780),
          billed: false,
        },
      ],
      [
        'r2',
        {
          receiptId: 'r2',
          grnNumber: 'GRN-0002',
          charges: D(0),
          billed: false,
        },
      ],
    ]);
    const ok = bill(
      [
        { kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 900 },
        { kind: 'charges', receiptId: 'r1', unitPrice: 780 },
      ],
      [goods()],
      CTX,
      charges,
    );
    expect(ok.matchStatus).toBe('matched');
    // The charges line takes the bill's highest goods rate by default.
    expect(ok.lines[1]).toMatchObject({
      gstRate: D(5),
      grnValue: D(780),
      variance: D(0),
    });
    const extra = bill(
      [{ kind: 'charges', receiptId: 'r2', unitPrice: 50 }],
      [],
      CTX,
      charges,
    );
    expect(extra.lines[0].matchStatus).toBe('price_over');
    expect(extra.matchStatus).toBe('mismatch');
  });

  it('refuses unknown, duplicate and already-billed sources', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as { response: { details: { reason: string } } }).response
          .details.reason;
      }
      return 'none';
    };
    expect(
      code(() =>
        bill([
          { kind: 'goods', receiptLineId: 'nope', quantity: 1, unitPrice: 1 },
        ]),
      ),
    ).toBe('unknown');
    expect(
      code(() =>
        bill([
          { kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 900 },
          { kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 900 },
        ]),
      ),
    ).toBe('duplicate');
    const billed = new Map<string, ChargesSource>([
      [
        'r1',
        {
          receiptId: 'r1',
          grnNumber: 'GRN-0001',
          charges: D(10),
          billed: true,
        },
      ],
    ]);
    expect(
      code(() =>
        bill(
          [{ kind: 'charges', receiptId: 'r1', unitPrice: 10 }],
          [],
          CTX,
          billed,
        ),
      ),
    ).toBe('charges_billed');
    expect(
      code(() => bill([{ kind: 'goods', quantity: 1, unitPrice: 1 }])),
    ).toBe('source');
  });
});

describe('purchase bill: price variance split', () => {
  const onHand = (stock: number, avg: number, track = true): ItemOnHand => ({
    stockBase: D(stock),
    avgCostBase: D(avg),
    trackStock: track,
  });

  it('all on hand: the price variance goes into stock value', () => {
    const b = bill([
      { kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 910 },
    ]);
    expect(b.lines[0].variance.toFixed(2)).toBe('200.00');
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(25, 922)]]));
    expect(s.lines[0]).toEqual({ revalued: D(200), varianceAccount: D(0) });
  });

  it('part sold: only the on-hand share is revalued, the rest to the variance account', () => {
    const b = bill([
      { kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 910 },
    ]);
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(5, 930)]]));
    // 200 × 5 / 20.
    expect(s.lines[0].revalued.toFixed(2)).toBe('50.00');
    expect(s.lines[0].varianceAccount.toFixed(2)).toBe('150.00');
    const none = splitVariance(b.lines, new Map([['kurta-m', onHand(0, 930)]]));
    expect(none.lines[0]).toEqual({ revalued: D(0), varianceAccount: D(200) });
  });

  it('quantity billed beyond the GRN never enters stock', () => {
    const b = bill([
      { kind: 'goods', receiptLineId: 'rl1', quantity: 22, unitPrice: 900 },
    ]);
    expect(b.lines[0]).toMatchObject({
      variance: D(1800),
      qtyVariance: D(1800),
    });
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(100, 900)]]));
    expect(s.lines[0]).toEqual({ revalued: D(0), varianceAccount: D(1800) });
  });

  it('two lines of one item share what is on hand, in line order', () => {
    const b = bill(
      [
        { kind: 'goods', receiptLineId: 'rl1', quantity: 10, unitPrice: 910 },
        { kind: 'goods', receiptLineId: 'rl2', quantity: 10, unitPrice: 910 },
      ],
      [
        goods({ qty: D(10), qtyBase: D(10) }),
        goods({
          receiptId: 'r2',
          receiptLineId: 'rl2',
          qty: D(10),
          qtyBase: D(10),
        }),
      ],
    );
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(12, 900)]]));
    expect(s.lines.map((l) => l.revalued.toFixed(2))).toEqual([
      '100.00',
      '20.00',
    ]);
    expect(s.revalued.add(s.varianceAccount)).toEqual(b.totals.variance);
  });

  it('two credits on one item are capped against the exact value left (3 on hand at 50)', () => {
    const b = bill(
      [
        { kind: 'goods', receiptLineId: 'rl1', quantity: 1, unitPrice: 30 },
        { kind: 'goods', receiptLineId: 'rl2', quantity: 2, unitPrice: 1 },
      ],
      [
        goods({
          qty: D(1),
          qtyBase: D(1),
          grnUnitCost: D(50),
          refUnitPrice: D(30),
        }),
        goods({
          receiptId: 'r2',
          receiptLineId: 'rl2',
          qty: D(2),
          qtyBase: D(2),
          grnUnitCost: D(100),
          refUnitPrice: D(1),
        }),
      ],
    );
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(3, 50)]]));
    // −20 then −198 wanted, but only 130 of value is left after the first.
    expect(s.lines.map((l) => l.revalued.toFixed(2))).toEqual([
      '-20.00',
      '-130.00',
    ]);
    expect(s.revalued.toFixed(2)).toBe('-150.00');
    expect(s.revalued.add(s.varianceAccount)).toEqual(b.totals.variance);
  });

  it('a credit never takes stock value below zero; untracked items and charges go to the account', () => {
    const b = bill(
      [{ kind: 'goods', receiptLineId: 'rl1', quantity: 20, unitPrice: 100 }],
      [goods({ refUnitPrice: D(100) })],
    );
    // variance −16,000 but only 2 × 900 = 1,800 of stock value.
    const s = splitVariance(b.lines, new Map([['kurta-m', onHand(2, 900)]]));
    expect(s.lines[0].revalued.toFixed(2)).toBe('-1600.00');
    const capped = splitVariance(
      b.lines,
      new Map([['kurta-m', onHand(2, 10)]]),
    );
    expect(capped.lines[0].revalued.toFixed(2)).toBe('-20.00');
    const untracked = splitVariance(
      b.lines,
      new Map([['kurta-m', onHand(20, 900, false)]]),
    );
    expect(untracked.lines[0].revalued.toFixed(2)).toBe('0.00');
    const ch = splitVariance(
      [
        {
          kind: 'charges',
          inventoryItemId: null,
          variance: D(25),
          qtyVariance: D(0),
          matchedQtyBase: D(0),
        },
      ],
      new Map(),
    );
    expect(ch.lines[0]).toEqual({ revalued: D(0), varianceAccount: D(25) });
  });

  it('property: revalued + account = variance exactly, per line and in total', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 300; run++) {
      const qty = Math.round(rnd() * 500 * 1000) / 1000 + 0.001;
      const billed = Math.round(rnd() * qty * 1000) / 1000;
      const price = Math.round(rnd() * 5000 * 10000) / 10000;
      const grn = Math.round(rnd() * 5000 * 10000) / 10000;
      const b = bill(
        [
          {
            kind: 'goods',
            receiptLineId: 'rl1',
            quantity: Math.round(rnd() * qty * 1.5 * 1000) / 1000 + 0.001,
            unitPrice: price,
          },
        ],
        [
          goods({
            qty: D(qty),
            qtyBase: D(qty).mul(1000),
            billedQty: D(billed),
            grnUnitCost: D(grn),
            refUnitPrice: D(grn),
          }),
        ],
      );
      const s = splitVariance(
        b.lines,
        new Map([
          [
            'kurta-m',
            onHand(
              Math.round(rnd() * 600000) / 1000,
              Math.round(rnd() * 5 * 1e6) / 1e6,
            ),
          ],
        ]),
      );
      expect(s.lines[0].revalued.add(s.lines[0].varianceAccount)).toEqual(
        b.lines[0].variance,
      );
      expect(s.revalued.add(s.varianceAccount)).toEqual(b.totals.variance);
      expect(s.lines[0].revalued.decimalPlaces()).toBeLessThanOrEqual(2);
    }
  });
});

describe('purchase bill: invoice and dates', () => {
  it('needs an invoice number and a real, not-future date', () => {
    expect(invoiceNoOf('  PT/118 ')).toBe('PT/118');
    expect(() => invoiceNoOf('  ')).toThrow();
    const now = new Date('2026-10-26T06:00:00Z');
    expect(billInvoiceDateOf('2026-10-26', 'Asia/Kolkata', now).key).toBe(
      '2026-10-26',
    );
    expect(() =>
      billInvoiceDateOf('2026-10-27', 'Asia/Kolkata', now),
    ).toThrow();
    expect(() =>
      billInvoiceDateOf('2026-02-30', 'Asia/Kolkata', now),
    ).toThrow();
  });

  it('falls due after the supplier’s credit days', () => {
    const d = new Date('2026-10-20T00:00:00.000Z');
    expect(dueDateOf(d, 30).toISOString().slice(0, 10)).toBe('2026-11-19');
    expect(dueDateOf(d, 0).toISOString().slice(0, 10)).toBe('2026-10-20');
  });
});

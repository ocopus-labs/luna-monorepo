// RX-06 purchase returns: the pure arithmetic. Caps (from stock ≤ matched −
// returned; damaged ≤ charged-for damaged − returned), tax heads reversed in
// proportion with the emptying return taking the exact rest, ITC reversal
// only on claimed lines, the cost basis (landed cost + the bill's
// revaluation share, the rest to the variance account), floors, the WAC of
// what stays, returns without a bill at the moving average and no GST.
import { Prisma } from '@prisma/client';
import {
  computeBillReturn,
  computeStockReturn,
  returnableOf,
  type BillLineSource,
  type ReturnItemOnHand,
  type StockItemSource,
} from './purchase-return-core';

const D = (v: string | number) => new Prisma.Decimal(v);

/** Golden-erp PB-0001's kurta M line: 20 @ 910 on GRN 900 + ₹30 freight/pc, revalued +200. */
function line(over: Partial<BillLineSource> = {}): BillLineSource {
  return {
    billLineId: 'bl-m',
    receiptLineId: 'rl-m',
    inventoryItemId: 'kurta-m',
    description: 'Kurta M',
    hsnCode: '6205',
    unit: 'piece',
    qty: D(20),
    matchedQty: D(20),
    factor: D(1),
    unitPrice: D(910),
    grnUnitCost: D(900),
    landedUnitCostBase: D('930.000000'),
    taxable: D('18200.00'),
    gstRate: D(5),
    cgst: D('455.00'),
    sgst: D('455.00'),
    igst: D(0),
    itcEligible: true,
    revalued: D('200.00'),
    returnedStockQty: D(0),
    returnedDamagedQty: D(0),
    returnedTaxable: D(0),
    returnedCgst: D(0),
    returnedSgst: D(0),
    returnedIgst: D(0),
    returnedRevalued: D(0),
    receiptDamagedQty: D(0),
    receiptReturnedDamagedQty: D(0),
    ...over,
  };
}

const onHand = (
  stock: number | string,
  avg: number | string,
  trackStock = true,
): ReturnItemOnHand => ({
  stockBase: D(stock),
  avgCostBase: D(avg),
  trackStock,
});

const lines = (...ls: BillLineSource[]) =>
  new Map(ls.map((l) => [l.billLineId, l]));
const items = (entries: Record<string, ReturnItemOnHand>) =>
  new Map(Object.entries(entries));

describe('computeBillReturn: value, heads and ITC', () => {
  it('golden-erp: 3 of 20 kurta M back at 910 + 5 % (CGST + SGST), ITC reversed', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(25, '944') }),
    );
    const [l] = r.lines;
    expect(l).toMatchObject({ source: 'stock', itcReversed: true });
    expect(l.taxable.toFixed(2)).toBe('2730.00');
    expect([l.cgst.toFixed(2), l.sgst.toFixed(2), l.igst.toFixed(2)]).toEqual([
      '68.25',
      '68.25',
      '0.00',
    ]);
    // 3 × 930 landed + 3 × ₹10 of the bill's revaluation.
    expect(l.revaluationReversed.toFixed(2)).toBe('30.00');
    expect(l.stockValue.toFixed(2)).toBe('2820.00');
    // The freight on the returned pieces isn't recovered.
    expect(l.varianceAccount.toFixed(2)).toBe('-90.00');
    expect(r.totals.total.toFixed(2)).toBe('2866.50');
    expect(
      [r.totals.itcCgst, r.totals.itcSgst, r.totals.itcIgst].map(String),
    ).toEqual(['68.25', '68.25', '0']);
  });

  it('IGST bill: the note reverses IGST only', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 4 }],
      lines(line({ cgst: D(0), sgst: D(0), igst: D('910.00') })),
      items({ 'kurta-m': onHand(20, 930) }),
    );
    expect(r.totals.igst.toFixed(2)).toBe('182.00');
    expect(r.totals.cgst.toFixed(2)).toBe('0.00');
    expect(r.totals.itcIgst.toFixed(2)).toBe('182.00');
  });

  it('a blocked line reverses no ITC (the tax is still on the note)', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 2 }],
      lines(line({ itcEligible: false })),
      items({ 'kurta-m': onHand(20, 930) }),
    );
    expect(r.totals.cgst.toFixed(2)).toBe('45.50');
    expect(r.lines[0].itcReversed).toBe(false);
    expect(r.totals.itcCgst.toFixed(2)).toBe('0.00');
  });

  it('a line returned in parts sums to the bill line to the paisa', () => {
    // 3 @ 33.33 = 99.99, 5 % → 2.50 + 2.50 (rounded per head on the bill).
    let l = line({
      qty: D(3),
      matchedQty: D(3),
      unitPrice: D('33.33'),
      grnUnitCost: D('33.33'),
      landedUnitCostBase: D('33.33'),
      taxable: D('99.99'),
      cgst: D('2.50'),
      sgst: D('2.50'),
      revalued: D(0),
    });
    const parts = [];
    for (let i = 0; i < 3; i++) {
      const r = computeBillReturn(
        [{ billLineId: 'bl-m', quantity: 1 }],
        lines(l),
        items({ 'kurta-m': onHand(10, '33.33') }),
      );
      const p = r.lines[0];
      parts.push(p);
      l = {
        ...l,
        returnedStockQty: l.returnedStockQty.add(1),
        returnedTaxable: l.returnedTaxable.add(p.taxable),
        returnedCgst: l.returnedCgst.add(p.cgst),
        returnedSgst: l.returnedSgst.add(p.sgst),
      };
    }
    const sum = (k: 'taxable' | 'cgst' | 'sgst') =>
      parts.reduce((s, p) => s.add(p[k]), D(0)).toFixed(2);
    expect([sum('taxable'), sum('cgst'), sum('sgst')]).toEqual([
      '99.99',
      '2.50',
      '2.50',
    ]);
  });

  it('a 400-run property: any split of a line sums exactly to it', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 400; run++) {
      const qty = 1 + Math.floor(rnd() * 30);
      const price = D((1 + rnd() * 2000).toFixed(4));
      const taxable = price.mul(qty).toDecimalPlaces(2);
      const head = taxable.mul('0.025').toDecimalPlaces(2);
      let l = line({
        qty: D(qty),
        matchedQty: D(qty),
        unitPrice: price,
        grnUnitCost: price,
        landedUnitCostBase: price,
        taxable,
        cgst: head,
        sgst: head,
        revalued: D(0),
      });
      let left = qty;
      let taxed = D(0);
      let cg = D(0);
      while (left > 0) {
        const q = Math.min(left, 1 + Math.floor(rnd() * 5));
        const r = computeBillReturn(
          [{ billLineId: 'bl-m', quantity: q }],
          lines(l),
          items({ 'kurta-m': onHand(1000, price.toString()) }),
        );
        const p = r.lines[0];
        expect(p.taxable.gte(0) && p.cgst.gte(0)).toBe(true);
        taxed = taxed.add(p.taxable);
        cg = cg.add(p.cgst);
        l = {
          ...l,
          returnedStockQty: l.returnedStockQty.add(q),
          returnedTaxable: l.returnedTaxable.add(p.taxable),
          returnedCgst: l.returnedCgst.add(p.cgst),
          returnedSgst: l.returnedSgst.add(p.sgst),
        };
        left -= q;
      }
      expect(taxed.toFixed(2)).toBe(taxable.toFixed(2));
      expect(cg.toFixed(2)).toBe(head.toFixed(2));
    }
  });
});

describe('computeBillReturn: caps', () => {
  it('from stock: never more than matched − already returned', () => {
    const l = line({ returnedStockQty: D(17) });
    expect(returnableOf(l).stock.toFixed(3)).toBe('3.000');
    expect(() =>
      computeBillReturn(
        [{ billLineId: 'bl-m', quantity: 4 }],
        lines(l),
        items({ 'kurta-m': onHand(25, 944) }),
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PURCHASE_RETURN_QTY_EXCEEDED',
          details: { index: 0, source: 'stock', returnable: '3.000' },
        }),
      }),
    );
  });

  it('over-billed quantity never entered stock: it can’t go back from stock', () => {
    // The bill charged 7 for 6 received (+1 damaged).
    const l = line({
      qty: D(7),
      matchedQty: D(6),
      receiptDamagedQty: D(1),
      revalued: D(0),
    });
    expect(returnableOf(l)).toEqual({ stock: D(6), damaged: D(1) });
    expect(() =>
      computeBillReturn(
        [{ billLineId: 'bl-m', quantity: 7 }],
        lines(l),
        items({ 'kurta-m': onHand(20, 930) }),
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PURCHASE_RETURN_QTY_EXCEEDED',
        }),
      }),
    );
  });

  it('damaged: only pieces the bill charged for and the receipt recorded, less returned', () => {
    // Billed 8 for 6 good + 1 damaged: 2 charged beyond, 1 recorded damaged.
    const l = line({ qty: D(8), matchedQty: D(6), receiptDamagedQty: D(1) });
    expect(returnableOf(l).damaged.toFixed(3)).toBe('1.000');
    // A bill that didn't charge for the damaged piece has nothing to return.
    expect(
      returnableOf(
        line({ qty: D(6), matchedQty: D(6), receiptDamagedQty: D(1) }),
      ).damaged.toFixed(3),
    ).toBe('0.000');
    // Already returned on an earlier note.
    expect(
      returnableOf({ ...l, receiptReturnedDamagedQty: D(1) }).damaged.toFixed(
        3,
      ),
    ).toBe('0.000');
  });

  it('a damaged line moves no stock: its whole value reverses the variance account', () => {
    const l = line({
      qty: D(7),
      matchedQty: D(6),
      receiptDamagedQty: D(1),
      taxable: D('6300.00'),
      unitPrice: D(900),
      cgst: D('157.50'),
      sgst: D('157.50'),
      revalued: D(0),
    });
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', source: 'damaged', quantity: 1 }],
      lines(l),
      items({ 'kurta-m': onHand(6, 930) }),
    );
    expect(r.lines[0]).toMatchObject({ source: 'damaged' });
    expect(r.lines[0].stockValue.toFixed(2)).toBe('0.00');
    expect(r.lines[0].varianceAccount.toFixed(2)).toBe('900.00');
    expect(r.totals.cgst.toFixed(2)).toBe('22.50');
  });

  it('stock and damaged of one line in one return see each other', () => {
    const l = line({
      qty: D(7),
      matchedQty: D(6),
      receiptDamagedQty: D(1),
      taxable: D('6300.00'),
      unitPrice: D(900),
      grnUnitCost: D(900),
      cgst: D('157.50'),
      sgst: D('157.50'),
      revalued: D(0),
    });
    const r = computeBillReturn(
      [
        { billLineId: 'bl-m', source: 'stock', quantity: 6 },
        { billLineId: 'bl-m', source: 'damaged', quantity: 1 },
      ],
      lines(l),
      items({ 'kurta-m': onHand(6, 930) }),
    );
    // The second empties the line: the heads sum to the bill line's.
    expect(r.totals.taxable.toFixed(2)).toBe('6300.00');
    expect(r.totals.cgst.toFixed(2)).toBe('157.50');
  });

  it('refuses the same source twice, an unknown line, nothing, and more than on hand', () => {
    const run = (inputs: Parameters<typeof computeBillReturn>[0], stock = 25) =>
      computeBillReturn(
        inputs,
        lines(line()),
        items({ 'kurta-m': onHand(stock, 944) }),
      );
    const reason = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (
          e as { response: { code: string; details?: { reason?: string } } }
        ).response;
      }
      return null;
    };
    expect(
      reason(() =>
        run([
          { billLineId: 'bl-m', quantity: 1 },
          { billLineId: 'bl-m', quantity: 1 },
        ]),
      )?.details?.reason,
    ).toBe('duplicate');
    expect(
      reason(() => run([{ billLineId: 'x', quantity: 1 }]))?.details?.reason,
    ).toBe('unknown');
    expect(
      reason(() => run([{ billLineId: 'bl-m', quantity: 0 }]))?.details?.reason,
    ).toBe('nothing');
    expect(
      reason(() => run([{ billLineId: 'bl-m', quantity: 3 }], 2))?.code,
    ).toBe('STOCK_WOULD_GO_NEGATIVE');
  });
});

describe('computeBillReturn: cost basis and the bill’s revaluation', () => {
  it('the return that empties the matched quantity takes the exact rest of the revaluation', () => {
    // golden-erp PB-0002: 5 @ 950 on a direct GRN at 880 + ₹10 freight/pc, revalued +350.
    const l = line({
      qty: D(5),
      matchedQty: D(5),
      unitPrice: D(950),
      grnUnitCost: D(880),
      landedUnitCostBase: D('890.000000'),
      taxable: D('4750.00'),
      cgst: D('118.75'),
      sgst: D('118.75'),
      revalued: D('350.00'),
    });
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 5 }],
      lines(l),
      items({ 'kurta-m': onHand(22, '944.545455') }),
    );
    expect(r.lines[0].revaluationReversed.toFixed(2)).toBe('350.00');
    expect(r.lines[0].stockValue.toFixed(2)).toBe('4800.00');
    expect(r.lines[0].varianceAccount.toFixed(2)).toBe('-50.00');
  });

  it('nothing revalued (all sold before the bill): stock leaves at landed cost, the price part reverses the account', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 4 }],
      lines(line({ revalued: D(0) })),
      items({ 'kurta-m': onHand(10, 900) }),
    );
    expect(r.lines[0].revaluationReversed.toFixed(2)).toBe('0.00');
    expect(r.lines[0].stockValue.toFixed(2)).toBe('3720.00');
    expect(r.lines[0].varianceAccount.toFixed(2)).toBe('-80.00');
  });

  it('part revalued: the revalued pieces go back first, never more than the line’s revaluation', () => {
    // 4 of 20 were on hand when the bill posted: +40.
    const l = line({ revalued: D('40.00') });
    const first = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 6 }],
      lines(l),
      items({ 'kurta-m': onHand(10, 934) }),
    );
    expect(first.lines[0].revaluationReversed.toFixed(2)).toBe('40.00');
    const second = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 2 }],
      lines({
        ...l,
        returnedStockQty: D(6),
        returnedRevalued: D('40.00'),
      }),
      items({ 'kurta-m': onHand(4, 930) }),
    );
    expect(second.lines[0].revaluationReversed.toFixed(2)).toBe('0.00');
  });

  it('a negative revaluation (bill below the receipt) is taken back with its sign', () => {
    const l = line({
      unitPrice: D(890),
      taxable: D('17800.00'),
      revalued: D('-200.00'),
    });
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(l),
      items({ 'kurta-m': onHand(20, 920) }),
    );
    expect(r.lines[0].revaluationReversed.toFixed(2)).toBe('-30.00');
    expect(r.lines[0].stockValue.toFixed(2)).toBe('2760.00');
  });

  it('emptying the item takes its whole value; never more than the stock holds', () => {
    // On hand 3 @ 905 (blended lower): the 3 leave at 2715, not 2820.
    const all = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(3, 905) }),
    );
    expect(all.lines[0].stockValue.toFixed(2)).toBe('2715.00');
    expect(all.lines[0].varianceAccount.toFixed(2)).toBe('15.00');
    // 3 of 4 on hand, stock worth only ₹100: capped at the value.
    const capped = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(4, 25) }),
    );
    expect(capped.lines[0].stockValue.toFixed(2)).toBe('100.00');
  });

  it('an item that doesn’t track stock moves nothing: all to the variance account', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(0, 0, false) }),
    );
    expect(r.lines[0].stockValue.toFixed(2)).toBe('0.00');
    expect(r.lines[0].varianceAccount.toFixed(2)).toBe('2730.00');
  });

  it('the weighted average of what stays (golden-erp: 25 @ 944 less 2,820 → 22 @ 944.545455)', () => {
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(25, 944) }),
    );
    const left = D(25 * 944).sub(r.lines[0].stockValue);
    expect(left.div(22).toDecimalPlaces(6).toFixed(6)).toBe('944.545455');
  });
});

describe('computeStockReturn (no bill)', () => {
  const item = (over: Partial<StockItemSource> = {}): StockItemSource => ({
    inventoryItemId: 'kurta-l',
    name: 'Kurta L',
    unit: 'piece',
    factor: D(1),
    ...onHand(10, 918),
    ...over,
  });

  it('at the moving average, no GST, nothing to the variance account', () => {
    const r = computeStockReturn(
      [{ inventoryItemId: 'kurta-l', quantity: 1 }],
      new Map([['kurta-l', item()]]),
    );
    expect(r.totals.taxable.toFixed(2)).toBe('918.00');
    expect(r.totals.total.toFixed(2)).toBe('918.00');
    expect(r.totals.cgst.toFixed(2)).toBe('0.00');
    expect(r.lines[0].unitPrice.toFixed(4)).toBe('918.0000');
    expect(r.lines[0].varianceAccount.toFixed(2)).toBe('0.00');
  });

  it('the return that empties the item takes its whole value (6 dp average)', () => {
    const r = computeStockReturn(
      [{ inventoryItemId: 'kurta-l', quantity: 3 }],
      new Map([
        ['kurta-l', item({ stockBase: D(3), avgCostBase: D('333.333333') })],
      ]),
    );
    expect(r.totals.taxable.toFixed(2)).toBe('1000.00');
  });

  it('display units convert to base (2 kg of a gram item)', () => {
    const r = computeStockReturn(
      [{ inventoryItemId: 'kurta-l', quantity: 2 }],
      new Map([
        [
          'kurta-l',
          item({
            unit: 'kg',
            factor: D(1000),
            stockBase: D(5000),
            avgCostBase: D('0.4'),
          }),
        ],
      ]),
    );
    expect(r.lines[0].qtyBase.toFixed(3)).toBe('2000.000');
    expect(r.totals.taxable.toFixed(2)).toBe('800.00');
  });

  it('refuses untracked items, unknown items, duplicates and more than on hand', () => {
    const map = new Map([['kurta-l', item()]]);
    expect(() =>
      computeStockReturn(
        [{ inventoryItemId: 'kurta-l', quantity: 1 }],
        new Map([['kurta-l', item({ trackStock: false })]]),
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: { index: 0, reason: 'untracked' },
        }),
      }),
    );
    expect(() =>
      computeStockReturn([{ inventoryItemId: 'nope', quantity: 1 }], map),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'PURCHASE_RETURN_LINE_INVALID',
        }),
      }),
    );
    expect(() =>
      computeStockReturn(
        [
          { inventoryItemId: 'kurta-l', quantity: 1 },
          { inventoryItemId: 'kurta-l', quantity: 1 },
        ],
        map,
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: { index: 1, reason: 'duplicate' },
        }),
      }),
    );
    expect(() =>
      computeStockReturn([{ inventoryItemId: 'kurta-l', quantity: 11 }], map),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'STOCK_WOULD_GO_NEGATIVE' }),
      }),
    );
  });
});

describe('computeBillReturn: review follow-ups', () => {
  it('two bill lines of one item share the on-hand pool; the second empties it at its whole value', () => {
    const a = line({ billLineId: 'bl-a', receiptLineId: 'rl-a' });
    const b = line({
      billLineId: 'bl-b',
      receiptLineId: 'rl-b',
      revalued: D(0),
    });
    const r = computeBillReturn(
      [
        { billLineId: 'bl-a', quantity: 3 },
        { billLineId: 'bl-b', quantity: 2 },
      ],
      lines(a, b),
      // 5 on hand worth 4,700: the first takes 2,820, the second the 1,880 left.
      items({ 'kurta-m': onHand(5, 940) }),
    );
    expect(r.lines.map((l) => l.stockValue.toFixed(2))).toEqual([
      '2820.00',
      '1880.00',
    ]);
    expect(r.totals.stockValue.toFixed(2)).toBe('4700.00');
  });

  it('a floor that takes less out of stock takes that much less of the revaluation back', () => {
    // 3 of 4 on hand, the stock worth ₹2,000: wanted 2,820 (incl. 30 of
    // revaluation), capped at 2,000; nothing of the revaluation left stock.
    const r = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(4, 500) }),
    );
    expect(r.lines[0].stockValue.toFixed(2)).toBe('2000.00');
    expect(r.lines[0].revaluationReversed.toFixed(2)).toBe('0.00');
    // A small cut keeps the rest of the share.
    const s = computeBillReturn(
      [{ billLineId: 'bl-m', quantity: 3 }],
      lines(line()),
      items({ 'kurta-m': onHand(4, '702.5') }),
    );
    expect(s.lines[0].stockValue.toFixed(2)).toBe('2810.00');
    expect(s.lines[0].revaluationReversed.toFixed(2)).toBe('20.00');
  });

  it('a return worth nothing is refused with its own reason', () => {
    expect(() =>
      computeStockReturn(
        [{ inventoryItemId: 'free', quantity: 1 }],
        new Map([
          [
            'free',
            {
              inventoryItemId: 'free',
              name: 'Sample',
              unit: 'piece',
              factor: D(1),
              ...onHand(5, 0),
            },
          ],
        ]),
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          details: { index: 0, reason: 'zero_value' },
        }),
      }),
    );
  });
});

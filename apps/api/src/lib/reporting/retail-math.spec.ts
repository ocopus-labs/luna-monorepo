import {
  abcClassify,
  ageBucketIndex,
  ageBucketKeys,
  annualise,
  compareSizes,
  daysBetween,
  fifoAgeing,
  gmroi,
  parseAbc,
  parseAgeEdges,
  sellThrough,
  sizeCurve,
} from './retail-math';

/**
 * RX-46 retail report arithmetic, every expected figure worked out by hand
 * in the comment beside it.
 */
describe('sellThrough', () => {
  it('is sold ÷ (opening + received)', () => {
    // 24 / (10 + 30) = 0.6
    expect(sellThrough({ opening: 10, received: 30, sold: 24 })).toBe(0.6);
  });
  it('counts a negative opening as zero', () => {
    // 6 / (0 + 10) = 0.6, not 6 / 5
    expect(sellThrough({ opening: -5, received: 10, sold: 6 })).toBe(0.6);
  });
  it('rounds to 4 dp', () => {
    // 1 / 3 = 0.33333 → 0.3333
    expect(sellThrough({ opening: 3, received: 0, sold: 1 })).toBe(0.3333);
  });
  it('is null when nothing was available', () => {
    expect(sellThrough({ opening: 0, received: 0, sold: 0 })).toBeNull();
    expect(sellThrough({ opening: -2, received: 0, sold: 1 })).toBeNull();
  });
});

describe('ageing buckets', () => {
  it('parses edges and names buckets', () => {
    expect(parseAgeEdges(undefined)).toEqual([30, 60, 90, 180, 365]);
    expect(parseAgeEdges('15,45')).toEqual([15, 45]);
    expect(parseAgeEdges('60,30')).toBeNull();
    expect(parseAgeEdges('0,30')).toBeNull();
    expect(parseAgeEdges('a')).toBeNull();
    // CS-1 characterization: blanks, equal edges, too many, too long.
    expect(parseAgeEdges('  ')).toEqual([30, 60, 90, 180, 365]);
    expect(parseAgeEdges(' 7 , 14 ')).toEqual([7, 14]);
    expect(parseAgeEdges('30,30')).toBeNull();
    expect(parseAgeEdges('1,2,3,4,5,6,7,8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseAgeEdges('1,2,3,4,5,6,7,8,9')).toBeNull();
    expect(parseAgeEdges('10000')).toBeNull();
    expect(parseAgeEdges('30,')).toBeNull();
    expect(ageBucketKeys([30, 60, 90])).toEqual([
      '0-30',
      '31-60',
      '61-90',
      '91+',
    ]);
  });
  it('puts an age in the first bucket whose edge it does not pass', () => {
    const e = [30, 60, 90];
    expect(ageBucketIndex(0, e)).toBe(0);
    expect(ageBucketIndex(30, e)).toBe(0);
    expect(ageBucketIndex(31, e)).toBe(1);
    expect(ageBucketIndex(90, e)).toBe(2);
    expect(ageBucketIndex(91, e)).toBe(3);
  });
  it('counts whole calendar days', () => {
    expect(daysBetween('2026-10-20', '2026-10-27')).toBe(7);
    expect(daysBetween('2026-09-10', '2026-10-27')).toBe(47); // 20 + 27
    expect(daysBetween('2026-06-01', '2026-10-27')).toBe(148); // 29+31+31+30+27
    expect(daysBetween('2026-10-28', '2026-10-27')).toBe(0);
  });
});

describe('fifoAgeing', () => {
  const today = '2026-10-27';
  const edges = [30, 60, 90, 180, 365];

  it('fills the newest receipts first and values each bucket at WAC', () => {
    // On hand 12 at WAC 100.333333; receipts newest first: 5 (7 days),
    // 4 (47 days), 10 (148 days). FIFO keeps 5 + 4 + 3 of the oldest 10.
    // Values: 5 × 100.333333 = 501.67, 4 × = 401.33, 3 × = 301.00;
    // Σ 1204.00 = round(12 × 100.333333, 2).
    const a = fifoAgeing(
      {
        onHand: 12,
        avgCost: '100.333333',
        receiptsNewestFirst: [
          { day: '2026-10-20', qty: 5 },
          { day: '2026-09-10', qty: 4 },
          { day: '2026-06-01', qty: 10 },
        ],
      },
      today,
      edges,
    );
    expect(a.qty.map(Number)).toEqual([5, 4, 0, 3, 0, 0]);
    expect(a.value.map((v) => v.toFixed(2))).toEqual([
      '501.67',
      '401.33',
      '0.00',
      '301.00',
      '0.00',
      '0.00',
    ]);
    expect(Number(a.unknownQty)).toBe(0);
    expect(a.oldestDays).toBe(148);
  });

  it('puts the rounding remainder on the biggest bucket so the item adds up', () => {
    // 3 units at 33.333333: buckets 33.33 each = 99.99, valuation
    // round(99.999999) = 100.00, so the first (largest, tied) bucket gets
    // the 0.01.
    const a = fifoAgeing(
      {
        onHand: 3,
        avgCost: '33.333333',
        receiptsNewestFirst: [
          { day: '2026-10-27', qty: 1 },
          { day: '2026-09-15', qty: 1 },
          { day: '2026-08-01', qty: 1 },
        ],
      },
      today,
      edges,
    );
    expect(a.value.map((v) => v.toFixed(2)).slice(0, 3)).toEqual([
      '33.34',
      '33.33',
      '33.33',
    ]);
    const sum = a.value.reduce((t, v) => t.plus(v), a.unknownValue);
    expect(sum.toFixed(2)).toBe('100.00');
  });

  it('calls on-hand older than every receipt "no receipt on record"', () => {
    // 10 on hand, one receipt of 3: 7 have no receipt date.
    const a = fifoAgeing(
      {
        onHand: 10,
        avgCost: 50,
        receiptsNewestFirst: [{ day: '2026-10-01', qty: 3 }],
      },
      today,
      edges,
    );
    expect(Number(a.qty[0])).toBe(3); // 26 days
    expect(Number(a.unknownQty)).toBe(7);
    expect(a.unknownValue.toFixed(2)).toBe('350.00');
  });

  it('gives nothing for stock at or below zero', () => {
    const a = fifoAgeing(
      {
        onHand: -4,
        avgCost: 50,
        receiptsNewestFirst: [{ day: '2026-10-01', qty: 3 }],
      },
      today,
      edges,
    );
    expect(a.qty.every((q) => q.isZero())).toBe(true);
    expect(a.unknownQty.isZero()).toBe(true);
    expect(a.oldestDays).toBeNull();
  });

  // CS-1 characterization of where the rounding remainder goes.
  it('puts the remainder on the first biggest bucket, not an earlier smaller one', () => {
    // 1 + 3 + 3 units at 0.335 (0, 42 and 118 days): 0.34 + 1.01 + 1.01 =
    // 2.36, valuation round(2.345) = 2.35 → −0.01 on the first 1.01 bucket.
    const a = fifoAgeing(
      {
        onHand: 7,
        avgCost: '0.335',
        receiptsNewestFirst: [
          { day: '2026-10-27', qty: 1 },
          { day: '2026-09-15', qty: 3 },
          { day: '2026-07-01', qty: 3 },
        ],
      },
      today,
      edges,
    );
    expect(a.value.map((v) => v.toFixed(2)).slice(0, 4)).toEqual([
      '0.34',
      '1.00',
      '0.00',
      '1.01',
    ]);
    expect(a.unknownValue.toFixed(2)).toBe('0.00');
  });

  it('puts the remainder on "unknown" when it is the biggest', () => {
    // 1 unit with a receipt, 3 without, at 0.335: 0.34 + 1.01 = 1.35;
    // valuation round(1.34) = 1.34 → −0.01 on unknown (the biggest).
    const a = fifoAgeing(
      {
        onHand: 4,
        avgCost: '0.335',
        receiptsNewestFirst: [{ day: '2026-10-27', qty: 1 }],
      },
      today,
      edges,
    );
    expect(a.value[0].toFixed(2)).toBe('0.34');
    expect(a.unknownValue.toFixed(2)).toBe('1.00');
  });

  it('gives a tie with "unknown" to the first bucket holding units', () => {
    // 1 unit in the first bucket, 1 with no receipt, at 0.335: 0.34 + 0.34
    // = 0.68; valuation round(0.67) = 0.67 → −0.01 on the tied bucket.
    const a = fifoAgeing(
      {
        onHand: 2,
        avgCost: '0.335',
        receiptsNewestFirst: [{ day: '2026-10-27', qty: 1 }],
      },
      today,
      edges,
    );
    expect(a.value[0].toFixed(2)).toBe('0.33');
    expect(a.unknownValue.toFixed(2)).toBe('0.34');
  });
});

describe('abcClassify', () => {
  it('classes by cumulative share before the row (80/15/5)', () => {
    // Total 100. Before-shares: 0, .50, .80, .90, .95, .98
    // → A, A, B (.80 is not < .80), B, C (.95 is not < .95), C.
    const out = abcClassify([
      { key: 'd', value: 5 },
      { key: 'a', value: 50 },
      { key: 'f', value: 2 },
      { key: 'b', value: 30 },
      { key: 'e', value: 3 },
      { key: 'c', value: 10 },
    ]);
    expect(out.map((x) => `${x.key}${x.abc}`)).toEqual([
      'aA',
      'bA',
      'cB',
      'dB',
      'eC',
      'fC',
    ]);
    expect(out.map((x) => x.share)).toEqual([0.5, 0.3, 0.1, 0.05, 0.03, 0.02]);
    expect(out.map((x) => x.cumulative)).toEqual([
      0.5, 0.8, 0.9, 0.95, 0.98, 1,
    ]);
    expect(out.map((x) => x.rank)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('gives the row that crosses a threshold the higher class', () => {
    // 70, 20, 10: before-shares 0, .70, .90 → A, A, B.
    const out = abcClassify([
      { key: 'x', value: 70 },
      { key: 'y', value: 20 },
      { key: 'z', value: 10 },
    ]);
    expect(out.map((x) => x.abc)).toEqual(['A', 'A', 'B']);
  });

  it('puts zero and negative rows in C with no share; ties sort by key', () => {
    // Positive base = 100 (the −20 margin row is not part of it).
    const out = abcClassify([
      { key: 'loss', value: -20 },
      { key: 'b', value: 50 },
      { key: 'a', value: 50 },
      { key: 'zero', value: 0 },
    ]);
    expect(out.map((x) => `${x.key}${x.abc}`)).toEqual([
      'aA',
      'bA',
      'zeroC',
      'lossC',
    ]);
    expect(out[3].share).toBe(0);
    expect(out[1].cumulative).toBe(1);
  });

  it('takes custom thresholds and refuses impossible ones', () => {
    expect(parseAbc(undefined, undefined)).toEqual({ a: 80, b: 15 });
    expect(parseAbc('70', '20')).toEqual({ a: 70, b: 20 });
    expect(parseAbc('90', '20')).toBeNull();
    expect(parseAbc('0', '20')).toBeNull();
    // 70/20/10 on 50/30/10/5/3/2: before .80 is ≥ .70 → B; .90 is not < .90 → C.
    const out = abcClassify(
      [50, 30, 10, 5, 3, 2].map((v, i) => ({ key: `k${i}`, value: v })),
      { a: 70, b: 20 },
    );
    expect(out.map((x) => x.abc)).toEqual(['A', 'A', 'B', 'C', 'C', 'C']);
  });
});

describe('gmroi', () => {
  it('is margin ÷ the mean of opening and closing stock at cost', () => {
    // Margin 10,000 − 6,000 = 4,000; average (8,000 + 12,000) / 2 = 10,000;
    // GMROI 0.4; margin 40 % of sales; 30-day period × 365/30 = 4.8667.
    const g = gmroi({
      revenue: 10000,
      cogs: 6000,
      openingValue: 8000,
      closingValue: 12000,
    });
    expect(g.margin.toFixed(2)).toBe('4000.00');
    expect(g.averageInventory.toFixed(2)).toBe('10000.00');
    expect(g.gmroi).toBe(0.4);
    expect(g.marginPct).toBe(0.4);
    expect(annualise(g.gmroi, 30)).toBe(4.8667);
  });
  it('is null without stock or sales', () => {
    const g = gmroi({ revenue: 0, cogs: 0, openingValue: 0, closingValue: 0 });
    expect(g.gmroi).toBeNull();
    expect(g.marginPct).toBeNull();
    expect(annualise(null, 30)).toBeNull();
  });
  it('treats a negative stock value as zero in the average', () => {
    // (0 + 300) / 2 = 150; margin 30 → 0.2
    const g = gmroi({
      revenue: 130,
      cogs: 100,
      openingValue: -50,
      closingValue: 300,
    });
    expect(g.averageInventory.toFixed(2)).toBe('150.00');
    expect(g.gmroi).toBe(0.2);
  });
});

describe('sizeCurve', () => {
  it('orders sizes on the ladder and compares sold vs stock shares', () => {
    // Sold 20: S 5 (25 %), M 10 (50 %), L 5 (25 %).
    // Stock 20: S 10 (50 %), M 5 (25 %), L 5 (25 %).
    // Gap = stock − sold: S +25, M −25, L 0.
    const rows = sizeCurve([
      { size: 'M', sold: 10, onHand: 5 },
      { size: 'L', sold: 5, onHand: 5 },
      { size: 'S', sold: 5, onHand: 10 },
    ]);
    expect(rows.map((r) => r.size)).toEqual(['S', 'M', 'L']);
    expect(rows.map((r) => r.soldShare)).toEqual([0.25, 0.5, 0.25]);
    expect(rows.map((r) => r.stockShare)).toEqual([0.5, 0.25, 0.25]);
    expect(rows.map((r) => r.gapPts)).toEqual([25, -25, 0]);
  });
  it('counts negative on-hand as zero in the stock share', () => {
    // Stock base = 4 (−2 → 0): S 0 %, M 100 %.
    const rows = sizeCurve([
      { size: 'S', sold: 1, onHand: -2 },
      { size: 'M', sold: 1, onHand: 4 },
    ]);
    expect(rows.map((r) => r.stockShare)).toEqual([0, 1]);
    expect(rows[0].onHand).toBe(-2);
  });
  it('has null shares when nothing sold', () => {
    const [r] = sizeCurve([{ size: 'M', sold: 0, onHand: 3 }]);
    expect(r.soldShare).toBeNull();
    expect(r.gapPts).toBeNull();
  });
  it('sorts ladder, then numeric, then by variant order', () => {
    const sizes = [
      { size: '32' },
      { size: 'Free', order: 9 },
      { size: 'XL' },
      { size: '28' },
      { size: 'xs' },
      { size: 'One', order: 2 },
    ].sort(compareSizes);
    expect(sizes.map((s) => s.size)).toEqual([
      'xs',
      'XL',
      '28',
      '32',
      'One',
      'Free',
    ]);
  });
});

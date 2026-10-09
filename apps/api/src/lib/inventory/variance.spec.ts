// The tolerance model (inventory-brief §9.1–9.3): worked examples A, B and D
// reproduced to the gram and the paisa from seeded ledgers.
import { resolveTolerance } from '@ocopus/domain';
import {
  evaluateCountLine,
  expectedAt,
  theoreticalUsage,
  toleranceBand,
  variancePctOfUsage,
  type LedgerRowLite,
} from './variance';

const at = (iso: string) => new Date(iso);
const row = (kind: string, qtyBase: string, iso: string): LedgerRowLite => ({
  kind,
  qtyBase,
  performedAt: at(iso),
});

describe('example A: Paneer, outside tolerance', () => {
  // Last count 1 Oct: 5,000 g. Received 9,850 g. Sales 60 × 120 g, 20 × 100 g,
  // 15 add-ons × 30 g = 9,650 g. Waste 200 g. Expected 5,000 g, counted 4,780.
  const lastCount = at('2026-10-01T22:00:00+05:30');
  const countedAt = at('2026-10-08T23:00:00+05:30');
  const rows: LedgerRowLite[] = [
    row('count_variance', '0', '2026-10-01T22:00:00+05:30'),
    row('receive', '9850', '2026-10-08T09:00:00+05:30'),
    ...Array.from({ length: 60 }, (_, i) =>
      row('sale', '-120', `2026-10-0${2 + (i % 6)}T13:00:00+05:30`),
    ),
    ...Array.from({ length: 20 }, () =>
      row('sale', '-100', '2026-10-05T20:00:00+05:30'),
    ),
    ...Array.from({ length: 15 }, () =>
      row('sale', '-30', '2026-10-06T20:00:00+05:30'),
    ),
    row('waste', '-200', '2026-10-07T11:00:00+05:30'),
    // A sale after the shelf was counted: not part of the gap (D20).
    row('sale', '-120', '2026-10-08T23:30:00+05:30'),
  ];
  // On hand now = 5,000 + 9,850 − 9,650 − 200 − 120 (the late sale).
  const stockNow = '4880';
  const tol = resolveTolerance(
    { category: 'dairy', baseUnit: 'g', kind: 'raw' },
    null,
  );

  it('expected 5,000 g at counted_at, usage 9,650 g, band 193 g, −220 g outside, −₹81.84', () => {
    const r = evaluateCountLine({
      stockNowBase: stockNow,
      rows,
      countedAt,
      lastCountedAt: lastCount,
      countedBase: '4780',
      tolerancePct: tol.pct,
      toleranceAbsBase: tol.absBase,
      avgCostBase: '0.372',
    });
    expect(tol).toMatchObject({ pct: '2', absBase: '50', group: 'dairy' });
    expect(r.expectedBase.toFixed(3)).toBe('5000.000');
    expect(r.usageBase.toFixed(3)).toBe('9650.000');
    expect(r.bandBase.toFixed(3)).toBe('193.000');
    expect(r.varianceBase.toFixed(3)).toBe('-220.000');
    expect(r.withinTolerance).toBe(false);
    expect(r.varianceValue.toFixed(2)).toBe('-81.84');
  });
});

describe('example B: Onion, within tolerance (yield applied)', () => {
  // 18,000 g usable at 90 % yield → the sale rows carry 20,000 g gross.
  const lastCount = at('2026-10-01T22:00:00+05:30');
  const countedAt = at('2026-10-08T22:00:00+05:30');
  const rows: LedgerRowLite[] = [
    row('receive', '20350', '2026-10-02T09:00:00+05:30'),
    ...Array.from({ length: 180 }, () =>
      // 100 g net ÷ 0.9 = 111.111 g per row; 180 rows = 19,999.98 g, so the
      // last rows carry the remainder exactly like per-line rounding does.
      row('sale', '-111.111', '2026-10-04T13:00:00+05:30'),
    ),
    row('sale', '-0.020', '2026-10-04T13:00:00+05:30'),
  ];

  it('usage 20,000 g gross, band 600 g, −350 g within, −₹14.00 absorbed', () => {
    const tol = resolveTolerance(
      { category: 'vegetables', baseUnit: 'g', kind: 'raw' },
      null,
    );
    const r = evaluateCountLine({
      stockNowBase: '6000',
      rows,
      countedAt,
      lastCountedAt: lastCount,
      countedBase: '5650',
      tolerancePct: tol.pct,
      toleranceAbsBase: tol.absBase,
      avgCostBase: '0.040',
    });
    expect(r.usageBase.toFixed(3)).toBe('20000.000');
    expect(r.expectedBase.toFixed(3)).toBe('6000.000');
    expect(r.bandBase.toFixed(3)).toBe('600.000');
    expect(r.varianceBase.toFixed(3)).toBe('-350.000');
    expect(r.withinTolerance).toBe(true);
    expect(r.varianceValue.toFixed(2)).toBe('-14.00');
  });
});

describe('example D: count item, zero band', () => {
  it('Coke cans 46 → 44: −2 pc outside, −₹56.00', () => {
    // A can is in `beverages`, but counted in pieces: the band is 0.
    const tol = resolveTolerance(
      { category: 'beverages', baseUnit: 'pc', kind: 'retail' },
      null,
    );
    expect(tol).toMatchObject({ pct: '0', absBase: '0', group: 'count_items' });
    const r = evaluateCountLine({
      stockNowBase: '46',
      rows: [row('sale', '-2', '2026-10-05T12:00:00Z')],
      countedAt: at('2026-10-08T12:00:00Z'),
      lastCountedAt: at('2026-10-01T12:00:00Z'),
      countedBase: '44',
      tolerancePct: tol.pct,
      toleranceAbsBase: tol.absBase,
      avgCostBase: '28.00',
    });
    expect(r.expectedBase.toFixed(3)).toBe('46.000');
    expect(r.bandBase.toFixed(3)).toBe('0.000');
    expect(r.varianceBase.toFixed(3)).toBe('-2.000');
    expect(r.withinTolerance).toBe(false);
    expect(r.varianceValue.toFixed(2)).toBe('-56.00');
  });
});

describe('band, usage and expected', () => {
  it('no usage since the last count → only the absolute band (§9.1)', () => {
    expect(toleranceBand('0', '2', '50').toFixed(3)).toBe('50.000');
    expect(toleranceBand('-30', '2', '50').toFixed(3)).toBe('50.000');
  });

  it('a variance exactly on the band is within', () => {
    const r = evaluateCountLine({
      stockNowBase: '1000',
      rows: [],
      countedAt: at('2026-10-08T12:00:00Z'),
      lastCountedAt: null,
      countedBase: '950',
      tolerancePct: '2',
      toleranceAbsBase: '50',
      avgCostBase: '1',
    });
    expect(r.withinTolerance).toBe(true);
  });

  it('a positive variance (more on the shelf) is valued positive', () => {
    const r = evaluateCountLine({
      stockNowBase: '1000',
      rows: [],
      countedAt: at('2026-10-08T12:00:00Z'),
      lastCountedAt: null,
      countedBase: '1300',
      tolerancePct: '2',
      toleranceAbsBase: '50',
      avgCostBase: '0.5',
    });
    expect(r.varianceBase.toFixed(3)).toBe('300.000');
    expect(r.varianceValue.toFixed(2)).toBe('150.00');
    expect(r.withinTolerance).toBe(false);
  });

  it('usage only counts sale rows in (last count, counted_at]', () => {
    const rows = [
      row('sale', '-100', '2026-09-30T12:00:00Z'),
      row('sale', '-40', '2026-10-02T12:00:00Z'),
      row('sale_reversal', '10', '2026-10-03T12:00:00Z'),
      row('waste', '-500', '2026-10-03T12:00:00Z'),
      row('sale', '-60', '2026-10-09T12:00:00Z'),
    ];
    expect(
      theoreticalUsage(
        rows,
        at('2026-10-01T00:00:00Z'),
        at('2026-10-08T00:00:00Z'),
      ).toFixed(3),
    ).toBe('30.000');
  });

  it('expected backs out every movement after counted_at', () => {
    expect(
      expectedAt(
        '700',
        [
          row('receive', '500', '2026-10-08T13:00:00Z'),
          row('sale', '-200', '2026-10-08T14:00:00Z'),
          row('sale', '-50', '2026-10-08T11:00:00Z'),
        ],
        at('2026-10-08T12:00:00Z'),
      ).toFixed(3),
    ).toBe('400.000');
  });

  it('an item override wins over the business setting, which wins over §9.2', () => {
    expect(
      resolveTolerance(
        { category: 'meat', baseUnit: 'g', tolerancePct: '1.5' },
        { tolerances: { meat: { pct: 4, absBase: 80 } } },
      ),
    ).toMatchObject({ pct: '1.5', absBase: '80', source: 'item' });
    expect(
      resolveTolerance(
        { category: 'meat', baseUnit: 'g' },
        { tolerances: { meat: { pct: 4, absBase: 80 } } },
      ),
    ).toMatchObject({ pct: '4', absBase: '80', source: 'business' });
    expect(
      resolveTolerance(
        { category: 'gravy', baseUnit: 'ml', kind: 'prep' },
        null,
      ),
    ).toMatchObject({ pct: '3', absBase: '100', group: 'prep' });
  });

  it('variance as a % of usage', () => {
    expect(variancePctOfUsage('-220', '9650')?.toFixed(1)).toBe('-2.3');
    expect(variancePctOfUsage('-2', '0')).toBeNull();
  });
});

describe('corrections and opening counts', () => {
  it('expectedAt backs out movements after counted_at, but not corrections (count_variance, adjust)', () => {
    const rows = [
      row('sale', '-100', '2026-10-08T13:00:00Z'),
      row('receive', '500', '2026-10-08T14:00:00Z'),
      // Another count of the same shelf, and a manual set-to-shelf.
      row('count_variance', '-200', '2026-10-08T15:00:00Z'),
      row('adjust', '-50', '2026-10-08T16:00:00Z'),
    ];
    // 1,000 − (−100 + 500): the corrections already describe the shelf.
    expect(
      expectedAt('1000', rows, at('2026-10-08T12:00:00Z')).toFixed(3),
    ).toBe('600.000');
  });

  it('two counts of one item: the earlier count, posted second, finds no variance', () => {
    // Shelf 4,800 at T1; 100 sold; count at T2 found 4,700 and posted −200.
    const rows = [
      row('sale', '-100', '2026-10-08T15:00:00Z'),
      row('count_variance', '-200', '2026-10-09T09:00:00Z'),
    ];
    const r = evaluateCountLine({
      stockNowBase: '4700',
      rows,
      countedAt: at('2026-10-08T14:00:00Z'),
      lastCountedAt: at('2026-10-08T16:00:00Z'),
      countedBase: '4800',
      tolerancePct: '2',
      toleranceAbsBase: '50',
      avgCostBase: '0.5',
    });
    expect(r.expectedBase.toFixed(3)).toBe('4800.000');
    expect(r.varianceBase.toFixed(3)).toBe('0.000');
  });

  it('never counted: a year of sales does not widen the band (usage 0, absolute only)', () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      row(
        'sale',
        '-10000',
        new Date(Date.UTC(2025, 10, 1) + i * 6 * 86_400_000).toISOString(),
      ),
    );
    const r = evaluateCountLine({
      stockNowBase: '20000',
      rows,
      countedAt: at('2026-10-08T17:30:00Z'),
      lastCountedAt: null,
      countedBase: '11000',
      tolerancePct: '2',
      toleranceAbsBase: '50',
      avgCostBase: '0.372',
    });
    expect(r.usageBase.toFixed(3)).toBe('0.000');
    expect(r.bandBase.toFixed(3)).toBe('50.000');
    expect(r.varianceBase.toFixed(3)).toBe('-9000.000');
    expect(r.withinTolerance).toBe(false);
    expect(r.varianceValue.toFixed(2)).toBe('-3348.00');
  });
});

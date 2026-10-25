import { Prisma } from '@prisma/client';
import {
  allocateLandedCost,
  exceedsReceiptCost,
  landedUnitCostBase,
  receiptCostCeilingOf,
} from './receiving';

const sum = (xs: Prisma.Decimal[]) =>
  xs.reduce((s, x) => s.add(x), new Prisma.Decimal(0)).toFixed(2);

describe('landed cost allocation (RX-04)', () => {
  it('by value: shares follow the line values and sum to the charges', () => {
    const shares = allocateLandedCost(
      [
        { value: '6000.00', qty: '20' },
        { value: '3000.00', qty: '10' },
        { value: '1000.00', qty: '5' },
      ],
      '500',
      'value',
    )!;
    expect(shares.map((s) => s.toFixed(2))).toEqual([
      '300.00',
      '150.00',
      '50.00',
    ]);
    expect(sum(shares)).toBe('500.00');
  });

  it('by quantity', () => {
    const shares = allocateLandedCost(
      [
        { value: '9000.00', qty: '1' },
        { value: '10.00', qty: '3' },
      ],
      '100',
      'qty',
    )!;
    expect(shares.map((s) => s.toFixed(2))).toEqual(['25.00', '75.00']);
  });

  it('rounding: ₹100 over three equal lines is 33.34 + 33.33 + 33.33 (largest remainder, ties to the first)', () => {
    const shares = allocateLandedCost(
      [
        { value: '10', qty: '1' },
        { value: '10', qty: '1' },
        { value: '10', qty: '1' },
      ],
      '100',
      'value',
    )!;
    expect(shares.map((s) => s.toFixed(2))).toEqual([
      '33.34',
      '33.33',
      '33.33',
    ]);
    expect(sum(shares)).toBe('100.00');
  });

  it('awkward values always sum to the paisa', () => {
    const lines = [
      { value: '1234.57', qty: '7' },
      { value: '0.01', qty: '1' },
      { value: '999.99', qty: '13' },
      { value: '333.33', qty: '2' },
      { value: '17.10', qty: '1' },
    ];
    for (const charges of ['0.01', '0.05', '99.99', '1234.56', '777.77']) {
      for (const basis of ['value', 'qty'] as const) {
        expect(sum(allocateLandedCost(lines, charges, basis)!)).toBe(
          new Prisma.Decimal(charges).toFixed(2),
        );
      }
    }
  });

  it('a line with nothing stocked carries nothing; free goods fall back to quantity', () => {
    const shares = allocateLandedCost(
      [
        { value: '500', qty: '0' },
        { value: '500', qty: '5' },
      ],
      '40',
      'value',
    )!;
    expect(shares.map((s) => s.toFixed(2))).toEqual(['0.00', '40.00']);
    const free = allocateLandedCost(
      [
        { value: '0', qty: '1' },
        { value: '0', qty: '3' },
      ],
      '40',
      'value',
    )!;
    expect(free.map((s) => s.toFixed(2))).toEqual(['10.00', '30.00']);
  });

  it('no charges → zeros; charges with nothing to carry them → null', () => {
    expect(
      allocateLandedCost([{ value: '10', qty: '1' }], '0', 'value')!.map((s) =>
        s.toFixed(2),
      ),
    ).toEqual(['0.00']);
    expect(
      allocateLandedCost([{ value: '10', qty: '0' }], '5', 'value'),
    ).toBeNull();
    expect(allocateLandedCost([], '5', 'qty')).toBeNull();
  });

  it('landed unit cost per base unit: (value + share) / qtyBase, 6 dp', () => {
    expect(landedUnitCostBase('6000.00', '300.00', '20').toFixed(6)).toBe(
      '315.000000',
    );
    expect(landedUnitCostBase('100.00', '33.34', '3').toFixed(6)).toBe(
      '44.446667',
    );
    expect(landedUnitCostBase('100.00', '0', '0').toFixed(6)).toBe('0.000000');
  });
});

describe('receipt-cost guard (RX-04)', () => {
  it('the ceiling is the approved price plus the tolerance, 4 dp', () => {
    expect(receiptCostCeilingOf('450', '2').toFixed(4)).toBe('459.0000');
    expect(receiptCostCeilingOf('10.3333', '2.5').toFixed(4)).toBe('10.5916');
  });

  it('at the ceiling is fine; a paisa above is not', () => {
    expect(exceedsReceiptCost('459', '450', '2')).toBe(false);
    expect(exceedsReceiptCost('459.0001', '450', '2')).toBe(true);
    expect(exceedsReceiptCost('450.01', '450', '0')).toBe(true);
    expect(exceedsReceiptCost('400', '450', '0')).toBe(false);
  });
});

describe('landed cost allocation: property (RX-04 review)', () => {
  it('random weights and charges up to the cap always sum exactly, every share ≥ 0', () => {
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 300; run++) {
      const n = 1 + Math.floor(rnd() * 12);
      const lines = Array.from({ length: n }, () => ({
        value: (rnd() * 1e9).toFixed(2),
        qty: (rnd() < 0.1 ? 0 : rnd() * 1e5).toFixed(3),
      }));
      const charges = (rnd() * 1e8).toFixed(2);
      for (const basis of ['value', 'qty'] as const) {
        const shares = allocateLandedCost(lines, charges, basis);
        if (!shares) continue;
        expect(sum(shares)).toBe(new Prisma.Decimal(charges).toFixed(2));
        expect(shares.every((s) => s.gte(0))).toBe(true);
      }
    }
  });
});

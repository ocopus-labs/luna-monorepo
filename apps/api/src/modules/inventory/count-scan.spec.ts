// RX-12 pure parts: the typed + scanned invariant, zone take-backs, the gross
// variance the approval threshold judges, and the scan replay match.
import { Prisma } from '@prisma/client';
import {
  countedFrom,
  grossVarianceValue,
  needsOwnerApproval,
  sameScan,
  scanFactorBase,
  typedPartOf,
  zoneAfter,
} from './count-scan';

const D = (v: string | number) => new Prisma.Decimal(v);

describe('typedPartOf / countedFrom', () => {
  it('typed = counted − scanned when an entry was typed', () => {
    expect(
      typedPartOf({
        countedBase: '7',
        countedEntry: [{ unit: 'pc', qty: '2' }],
        scannedBase: '5',
      })?.toFixed(),
    ).toBe('2');
  });
  it('no entry (scans only, or nothing) → null', () => {
    expect(
      typedPartOf({ countedBase: '5', countedEntry: null, scannedBase: '5' }),
    ).toBeNull();
    expect(
      typedPartOf({ countedBase: null, countedEntry: [], scannedBase: '0' }),
    ).toBeNull();
  });
  it('a typed zero is a count of zero, not "not counted"', () => {
    expect(countedFrom(D(0), D(0))?.toFixed()).toBe('0');
  });
  it('neither typed nor scanned → not counted (null)', () => {
    expect(countedFrom(null, D(0))).toBeNull();
  });
  it('typed + scanned', () => {
    expect(countedFrom(D('2.5'), D(4))?.toFixed()).toBe('6.5');
    expect(countedFrom(null, D(4))?.toFixed()).toBe('4');
  });
});

describe('zoneAfter', () => {
  it('a take-back within the zone', () => {
    expect(zoneAfter(D(3), D(-3))?.toFixed()).toBe('0');
  });
  it('below zero → null', () => {
    expect(zoneAfter(D(2), D(-3))).toBeNull();
  });
});

describe('grossVarianceValue / needsOwnerApproval', () => {
  it('sums absolute values, skipping uncounted lines', () => {
    expect(
      grossVarianceValue([
        '-900.00',
        '900.00',
        null,
        undefined,
        D('12.5'),
      ]).toFixed(2),
    ).toBe('1812.50');
  });
  it('0 = off; strictly above the threshold', () => {
    expect(needsOwnerApproval(D(1_000_000), 0)).toBe(false);
    expect(needsOwnerApproval(D(1000), 1000)).toBe(false);
    expect(needsOwnerApproval(D('1000.01'), 1000)).toBe(true);
  });
});

describe('scanFactorBase', () => {
  it('a piece item: one scan = 1', () => {
    expect(scanFactorBase({ baseUnit: 'pc', units: [] })?.toFixed()).toBe('1');
  });
  it("a weighed item: its count unit's factor, else null", () => {
    expect(
      scanFactorBase({
        baseUnit: 'g',
        units: [{ factorBase: '500', isCountDefault: true }],
      })?.toFixed(),
    ).toBe('500');
    expect(
      scanFactorBase({
        baseUnit: 'g',
        units: [{ factorBase: '500', isCountDefault: false }],
      }),
    ).toBeNull();
  });
});

describe('sameScan', () => {
  const prior = {
    code: 'KUR-M',
    inventoryItemId: 'kurta-m',
    qty: 1,
    zone: 'A',
  };
  it('same code, quantity and zone', () => {
    expect(
      sameScan(prior, {
        code: 'KUR-M',
        inventoryItemId: null,
        qty: 1,
        zone: 'A',
      }),
    ).toBe(true);
  });
  it('any difference is another body', () => {
    expect(
      sameScan(prior, {
        code: 'KUR-M',
        inventoryItemId: null,
        qty: 2,
        zone: 'A',
      }),
    ).toBe(false);
    expect(
      sameScan(prior, {
        code: 'KUR-M',
        inventoryItemId: null,
        qty: 1,
        zone: 'B',
      }),
    ).toBe(false);
    expect(
      sameScan(prior, {
        code: 'KUR-L',
        inventoryItemId: null,
        qty: 1,
        zone: 'A',
      }),
    ).toBe(false);
  });
  it('a take-back by item matches only a code-less scan of that item', () => {
    const back = { code: null, inventoryItemId: 'kurta-m', qty: -1, zone: '' };
    expect(
      sameScan(back, {
        code: null,
        inventoryItemId: 'kurta-m',
        qty: -1,
        zone: '',
      }),
    ).toBe(true);
    expect(
      sameScan(back, {
        code: null,
        inventoryItemId: 'kurta-l',
        qty: -1,
        zone: '',
      }),
    ).toBe(false);
  });
});

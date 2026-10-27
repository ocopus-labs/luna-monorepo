import { describe, expect, it } from 'vitest';
import {
  BRAND_SUPPLIER_MANAGED_FIELDS,
  ERROR_CODES,
  ERROR_CODE_LANE_BLOCKS,
  allocationStep,
  centralPoAllocationState,
  milliToQty,
  qtyToMilli,
  splitAvailable,
  transferLineCarries,
} from '../src/index';

const w = (key: string, want: number, order: number) => ({ key, want: want * 1000, order });
const asUnits = (m: Map<string, number>) =>
  Object.fromEntries([...m].map(([k, v]) => [k, v / 1000]));

describe('RX-51 central PO allocation math', () => {
  it('milli round-trips 3 dp quantities', () => {
    expect(qtyToMilli('12.345')).toBe(12345);
    expect(qtyToMilli(0.1 + 0.2)).toBe(300);
    expect(milliToQty(12345)).toBe('12.345');
    expect(milliToQty(5)).toBe('0.005');
    expect(milliToQty(-1500)).toBe('-1.500');
  });

  it('enough received: every branch gets what it wants', () => {
    const out = splitAvailable(100_000, [w('a', 40, 0), w('b', 30, 1), w('c', 0, 2)]);
    expect(asUnits(out)).toEqual({ a: 40, b: 30, c: 0 });
  });

  it('short receipt: pro rata to want in whole pieces, largest remainder', () => {
    // 50 of 100 wanted: 30/20/50 → 15/10/25 exactly.
    expect(asUnits(splitAvailable(50_000, [w('a', 30, 0), w('b', 20, 1), w('c', 50, 2)]))).toEqual({
      a: 15,
      b: 10,
      c: 25,
    });
    // 10 over 3 equal wants: 3.33 each → 4/3/3, the extra piece to the first listed.
    expect(asUnits(splitAvailable(10_000, [w('a', 5, 0), w('b', 5, 1), w('c', 5, 2)]))).toEqual({
      a: 4,
      b: 3,
      c: 3,
    });
    // Ties go by listing order, not by key.
    expect(asUnits(splitAvailable(1_000, [w('z', 2, 0), w('a', 2, 1)]))).toEqual({ z: 1, a: 0 });
  });

  it('the shares always add up to what is available and never exceed a want', () => {
    for (let avail = 0; avail <= 37; avail++) {
      const wants = [w('a', 7, 0), w('b', 13, 1), w('c', 1, 2), w('d', 19, 3)];
      const out = splitAvailable(avail * 1000, wants);
      const sum = [...out.values()].reduce((s, v) => s + v, 0);
      expect(sum).toBe(Math.min(avail, 40) * 1000);
      for (const x of wants) expect(out.get(x.key)!).toBeLessThanOrEqual(x.want);
    }
  });

  it('fractional quantities split in thousandths', () => {
    expect(allocationStep(2500, [w('a', 2, 0)])).toBe(1);
    expect(allocationStep(2000, [w('a', 2, 0)])).toBe(1000);
    const out = splitAvailable(2500, [
      { key: 'a', want: 2000, order: 0 },
      { key: 'b', want: 2000, order: 1 },
    ]);
    expect([...out.values()].reduce((s, v) => s + v, 0)).toBe(2500);
    expect(out.get('a')).toBe(1250);
  });

  it('nothing available or nothing wanted gives zero to all', () => {
    expect(asUnits(splitAvailable(0, [w('a', 5, 0)]))).toEqual({ a: 0 });
    expect(asUnits(splitAvailable(5000, [w('a', 0, 0)]))).toEqual({ a: 0 });
  });

  it('allocation state from line × branch figures', () => {
    expect(centralPoAllocationState([])).toBe('none');
    expect(centralPoAllocationState([{ allocated: 5, onTransfer: 0 }])).toBe('allocated');
    expect(
      centralPoAllocationState([
        { allocated: 5, onTransfer: 5 },
        { allocated: 5, onTransfer: 1 },
      ]),
    ).toBe('partly_sent');
    expect(centralPoAllocationState([{ allocated: 5, onTransfer: 9 }])).toBe('sent');
  });

  it('a transfer line carries requested before dispatch, sent after, nothing cancelled', () => {
    expect(transferLineCarries('approved', 10, null)).toBe(10);
    expect(transferLineCarries('requested', 10, null)).toBe(10);
    expect(transferLineCarries('in_transit', 10, 8)).toBe(8);
    expect(transferLineCarries('received', 10, 8)).toBe(8);
    expect(transferLineCarries('cancelled', 10, 8)).toBe(0);
  });

  it('error codes sit in lane A prefixes; brand-managed fields are fixed', () => {
    const laneA = ERROR_CODE_LANE_BLOCKS.find((b) => b.lane === 'A')!;
    for (const code of [
      'SUPPLIER_BRAND_MANAGED',
      'SUPPLIER_BRAND_NOT_FOUND',
      'PO_ALLOCATION_NOT_WAREHOUSE',
      'PO_ALLOCATION_CLOSED',
      'PO_ALLOCATION_INVALID',
      'PO_ALLOCATION_BELOW_SENT',
      'PO_ALLOCATION_NOTHING_TO_SEND',
      'PO_ALLOCATION_BUSY',
      'PO_ALLOCATION_STOCK_LINK_CHANGED',
    ]) {
      expect(Object.hasOwn(ERROR_CODES, code)).toBe(true);
      expect(laneA.prefixes.some((p) => code.startsWith(p))).toBe(true);
    }
    expect(BRAND_SUPPLIER_MANAGED_FIELDS).not.toContain('notes');
    expect(BRAND_SUPPLIER_MANAGED_FIELDS).not.toContain('openingBalance');
  });
});

import { Prisma } from '@prisma/client';
import {
  dailyDemand,
  inboundTransferQtyBase,
  openPoQtyBase,
  ruleLevels,
  stockPosition,
  suggestedBaseQty,
  toDisplayQtyUp,
} from './replenishment-math';

const d = (v: string | number) => new Prisma.Decimal(v);
const f3 = (v: Prisma.Decimal | null) => (v == null ? null : v.toFixed(3));

describe('RX-47 replenishment math', () => {
  describe('ruleLevels', () => {
    it('fixed: the stored point and max', () => {
      const l = ruleLevels({
        mode: 'fixed',
        reorderPointBase: d(5),
        maxLevelBase: d(20),
        dailyDemandBase: d(3),
        leadTimeDays: 7,
        coverDays: 14,
      });
      expect([f3(l.min), f3(l.max)]).toEqual(['5.000', '20.000']);
    });

    it('fixed without a max: max is null', () => {
      const l = ruleLevels({
        mode: 'fixed',
        reorderPointBase: d(5),
        maxLevelBase: null,
        dailyDemandBase: d(3),
        leadTimeDays: 7,
        coverDays: 14,
      });
      expect(l.max).toBeNull();
    });

    it('velocity: min = safety + daily × lead, max = min + daily × cover', () => {
      const l = ruleLevels({
        mode: 'velocity',
        reorderPointBase: d(2),
        maxLevelBase: d(999),
        dailyDemandBase: d('1.5'),
        leadTimeDays: 4,
        coverDays: 10,
      });
      expect([f3(l.min), f3(l.max)]).toEqual(['8.000', '23.000']);
    });

    it('velocity with no demand: min = max = safety stock', () => {
      const l = ruleLevels({
        mode: 'velocity',
        reorderPointBase: d(3),
        maxLevelBase: null,
        dailyDemandBase: d(0),
        leadTimeDays: 7,
        coverDays: 14,
      });
      expect([f3(l.min), f3(l.max)]).toEqual(['3.000', '3.000']);
    });
  });

  describe('stockPosition', () => {
    it('on hand + on order + inbound − promised to other branches', () => {
      expect(
        stockPosition({
          onHand: d(4),
          onOrder: d(10),
          inbound: d(3),
          committed: d(6),
        }).toFixed(3),
      ).toBe('11.000');
    });
  });

  describe('suggestedBaseQty', () => {
    const levels = { min: d(5), max: d(20) };
    it('nothing while the position is above min', () => {
      expect(suggestedBaseQty(d('5.001'), levels, d(1)).toFixed(3)).toBe(
        '0.000',
      );
    });
    it('at min: up to max', () => {
      expect(suggestedBaseQty(d(5), levels, d(1)).toFixed(3)).toBe('15.000');
    });
    it('up to max, but at least the minimum order', () => {
      expect(suggestedBaseQty(d(4), levels, d(24)).toFixed(3)).toBe('24.000');
    });
    it('a negative position (promised more than held) orders the gap too', () => {
      expect(suggestedBaseQty(d(-3), levels, d(0)).toFixed(3)).toBe('23.000');
    });
    it('no max: the reorder quantity', () => {
      expect(
        suggestedBaseQty(d(2), { min: d(5), max: null }, d(12)).toFixed(3),
      ).toBe('12.000');
    });
    it('no max and no reorder quantity: nothing', () => {
      expect(
        suggestedBaseQty(d(2), { min: d(5), max: null }, d(0)).toFixed(3),
      ).toBe('0.000');
    });
  });

  describe('toDisplayQtyUp', () => {
    it('pieces round up to whole display units', () => {
      expect(toDisplayQtyUp(d('13.2'), d(1), true).toFixed(3)).toBe('14.000');
      // 13 pc in boxes of 6 → 3 boxes.
      expect(toDisplayQtyUp(d(13), d(6), true).toFixed(3)).toBe('3.000');
    });
    it('weights round up to 3 dp', () => {
      expect(toDisplayQtyUp(d('1234.1'), d(1000), false).toFixed(3)).toBe(
        '1.235',
      );
    });
    it('never below zero', () => {
      expect(toDisplayQtyUp(d(-4), d(1), true).toFixed(3)).toBe('0.000');
    });
  });

  describe('dailyDemand', () => {
    it('net outflow over the window', () => {
      expect(dailyDemand(d(56), 28).toFixed(3)).toBe('2.000');
    });
    it('returns exceeding sales count as no demand', () => {
      expect(dailyDemand(d(-5), 28).toFixed(3)).toBe('0.000');
    });
  });

  describe('open quantities', () => {
    it('PO line: ordered − received, never negative', () => {
      expect(openPoQtyBase(d(10), d(4)).toFixed(3)).toBe('6.000');
      expect(openPoQtyBase(d(10), d(12)).toFixed(3)).toBe('0.000');
    });

    it('transfer line: all asked before dispatch, sent − received − damaged after', () => {
      const line = {
        qtyRequestedBase: d(10),
        qtySentBase: d(8),
        qtyReceivedBase: d(3),
        qtyDamagedBase: d(1),
      };
      expect(
        inboundTransferQtyBase({ ...line, status: 'requested' }).toFixed(3),
      ).toBe('10.000');
      expect(
        inboundTransferQtyBase({ ...line, status: 'approved' }).toFixed(3),
      ).toBe('10.000');
      expect(
        inboundTransferQtyBase({
          ...line,
          status: 'partially_received',
        }).toFixed(3),
      ).toBe('4.000');
      expect(
        inboundTransferQtyBase({ ...line, status: 'received' }).toFixed(3),
      ).toBe('0.000');
      expect(
        inboundTransferQtyBase({ ...line, status: 'cancelled' }).toFixed(3),
      ).toBe('0.000');
    });
  });
});

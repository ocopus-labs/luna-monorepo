import { describe, expect, it } from 'vitest';
import { allocationStateLabel, allocationStateTone, splitEvenly } from './central-po';

describe('RX-51 central PO helpers', () => {
  it('splits a line evenly in whole units, the rest to the first branches', () => {
    expect(splitEvenly(10, 3)).toEqual([4, 3, 3]);
    expect(splitEvenly(9, 3)).toEqual([3, 3, 3]);
    expect(splitEvenly(2, 3)).toEqual([1, 1, 0]);
    expect(splitEvenly(1.5, 2)).toEqual([0.75, 0.75]);
    expect(splitEvenly(5, 0)).toEqual([]);
    expect(splitEvenly(0, 2)).toEqual([0, 0]);
  });

  it('labels and tones every allocation state', () => {
    for (const s of ['none', 'allocated', 'partly_sent', 'sent']) {
      expect(allocationStateLabel(s).length).toBeGreaterThan(0);
    }
    expect(allocationStateTone('sent')).toBe('success');
    expect(allocationStateTone('partly_sent')).toBe('warning');
    expect(allocationStateTone('none')).toBe('neutral');
  });
});

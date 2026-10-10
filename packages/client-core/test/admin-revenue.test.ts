import { describe, expect, it } from 'vitest';
import {
  announcementState,
  countDelta,
  movementSides,
  percentText,
} from '../src/admin/revenue';

describe('admin revenue helpers (pa10–pa16)', () => {
  it('splits movement into added and lost, transfers on their side', () => {
    expect(
      movementSides({
        newPaise: 100,
        expansionPaise: 50,
        reactivationPaise: 25,
        contractionPaise: 10,
        churnPaise: 40,
        transfersPaise: 0,
        netNewPaise: 125,
      }),
    ).toEqual({ gained: 175, lost: 50 });
  });

  it('a rate of nobody is a dash, never NaN', () => {
    expect(percentText(null)).toBe('—');
    expect(percentText(Number.NaN)).toBe('—');
    expect(percentText(0.0425)).toBe('4.3%');
    expect(percentText(1.0876)).toBe('108.8%');
  });

  it('count deltas: "new" from zero, a multiple past 999 %', () => {
    expect(countDelta(120, 100)).toBe('+20 (+20%)');
    expect(countDelta(80, 100)).toBe('−20 (−20%)');
    expect(countDelta(5, 0)).toBe('New');
    expect(countDelta(0, 0)).toBe('No change');
    expect(countDelta(1015, 1)).toBe('+1,014 (1,015×)');
  });

  it('announcement state from publish flag and window', () => {
    const now = new Date('2026-10-11T10:00:00Z');
    expect(announcementState({ isActive: false, publishAt: null, expiresAt: null }, now)).toBe('draft');
    expect(announcementState({ isActive: true, publishAt: '2026-10-20T00:00:00Z', expiresAt: null }, now)).toBe('scheduled');
    expect(announcementState({ isActive: true, publishAt: null, expiresAt: '2026-10-01T00:00:00Z' }, now)).toBe('ended');
    expect(announcementState({ isActive: true, publishAt: null, expiresAt: null }, now)).toBe('live');
  });
});

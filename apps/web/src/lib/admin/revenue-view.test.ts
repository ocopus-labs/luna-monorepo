import { describe, expect, it } from 'vitest';
import type { MrrMonth } from '@ocopus/client-core';
import { movementSteps, preRevenue } from './revenue-view';

const month = (over: Partial<MrrMonth> = {}): MrrMonth =>
  ({
    month: '2026-10',
    start: '2026-09-30T18:30:00.000Z',
    end: '2026-10-31T18:30:00.000Z',
    partial: false,
    mrrStartPaise: 100_000,
    mrrEndPaise: 129_900,
    payingStart: 2,
    payingEnd: 3,
    movement: {
      newPaise: 49_900,
      expansionPaise: 0,
      contractionPaise: 0,
      churnPaise: 20_000,
      reactivationPaise: 0,
      transfersPaise: 0,
      netNewPaise: 29_900,
    },
    ...over,
  }) as MrrMonth;

describe('movementSteps', () => {
  it('goes from the 1st to the month end through the non-zero steps', () => {
    const steps = movementSteps(month(), 'October');
    expect(steps.map((s) => [s.id, s.value, s.display])).toEqual([
      ['start', 1000, '₹1,000.00'],
      ['new', 499, '+₹499.00'],
      ['churn', -200, '−₹200.00'],
      ['end', 1299, '₹1,299.00'],
    ]);
    expect(steps[2]?.runningDisplay).toBe('₹1,299.00');
  });

  it('hatches the steps of the month still running and calls the end "Now"', () => {
    const steps = movementSteps(month({ partial: true }), 'November');
    expect(steps[1]?.pending).toBe(true);
    expect(steps.at(-1)?.label).toBe('Now');
  });
});

describe('movementSteps parity', () => {
  it('every step on, a transfer out: the last running figure is the month end', () => {
    const m = month({
      mrrStartPaise: 200_000,
      mrrEndPaise: 200_000 + 50_000 + 10_000 + 5_000 - 7_000 - 3_000 - 20_000,
      movement: {
        newPaise: 50_000,
        expansionPaise: 10_000,
        reactivationPaise: 5_000,
        transfersPaise: -7_000,
        contractionPaise: 3_000,
        churnPaise: 20_000,
        netNewPaise: 35_000,
      },
    });
    const steps = movementSteps(m, 'October');
    expect(steps.map((s) => s.id)).toEqual([
      'start',
      'new',
      'expansion',
      'reactivation',
      'transfers',
      'contraction',
      'churn',
      'end',
    ]);
    expect(steps.find((s) => s.id === 'contraction')?.display).toBe('−₹30.00');
    expect(steps.find((s) => s.id === 'transfers')?.display).toBe('−₹70.00');
    expect(steps.at(-2)?.runningDisplay).toBe(steps.at(-1)?.display);
  });

  it('a month with no movement is the 1st and the end only', () => {
    const still = month({
      mrrEndPaise: 100_000,
      movement: {
        newPaise: 0,
        expansionPaise: 0,
        contractionPaise: 0,
        churnPaise: 0,
        reactivationPaise: 0,
        transfersPaise: 0,
        netNewPaise: 0,
      },
    });
    expect(movementSteps(still, 'October').map((s) => s.id)).toEqual(['start', 'end']);
  });
});

describe('preRevenue', () => {
  it('is true only when no month had MRR and nobody pays now', () => {
    const zero = month({
      mrrStartPaise: 0,
      mrrEndPaise: 0,
      payingStart: 0,
      payingEnd: 0,
    });
    expect(preRevenue([zero, zero], 0)).toBe(true);
    expect(preRevenue([zero, month()], 0)).toBe(false);
    expect(preRevenue([zero], 1)).toBe(false);
  });
});

import {
  PLAN_MOVED_CAUSE,
  arpbPaise,
  churnBetween,
  istMonthKey,
  istMonthWindow,
  monthKeys,
  movementBetween,
  mrrAt,
  replayLedger,
  shiftMonthKey,
  trialConversion,
  type LedgerEvent,
} from './metrics';

/** `2026-10-05 12:00 IST` style instants. */
const ist = (day: string, time = '12:00') =>
  new Date(`${day}T${time}:00+05:30`);

let seq = 0;
function ev(
  business: string,
  after: number,
  at: Date,
  extra: Partial<LedgerEvent> = {},
): LedgerEvent {
  seq++;
  return {
    id: `e${String(seq).padStart(4, '0')}`,
    restaurantId: business,
    subscriptionId: `sub-${business}`,
    mrrAfterPaise: after,
    occurredAt: at,
    createdAt: new Date(at.getTime() + 1000),
    cause: 'subscription.active',
    ...extra,
  };
}

/**
 * The hand-counted month (platform-admin brief §17 phase C "churn on a
 * seeded month matches a hand count"). October 2026, IST:
 *
 * | Business | Before Oct | In October | 31 Oct |
 * |---|---|---|---|
 * | A | 1,000 | expands to 2,500 (5th) | 2,500 |
 * | B | 2,000 | cancels (10th) | 0 — churned |
 * | C | 1,500 | lapses (3rd), returns (20th) | 1,500 — not churned |
 * | D | — | new 999 (7th), cancels (25th) | 0 — not in the cohort |
 * | E | 3,000 | contracts to 2,000 (12th) | 2,000 |
 * | F→G | 500 on F | plan moved to G (15th) | 500 on G — not churned |
 * | H | 700, churned in Sep | reactivates 700 (18th) | 700 |
 * | I | — | new 1,200 at exactly 1 Oct 00:00 IST | 1,200 |
 */
function seededOctober(): LedgerEvent[] {
  seq = 0;
  const move = ist('2026-10-15', '09:00');
  return [
    ev('A', 1000, ist('2026-09-02')),
    ev('B', 2000, ist('2026-09-03')),
    ev('C', 1500, ist('2026-09-04')),
    ev('E', 3000, ist('2026-08-10')),
    ev('F', 500, ist('2026-09-05')),
    ev('H', 700, ist('2026-08-01')),
    ev('H', 0, ist('2026-09-20'), { cause: 'subscription.cancelled' }),
    ev('I', 1200, ist('2026-10-01', '00:00')),
    ev('C', 0, ist('2026-10-03'), { cause: 'subscription.on_hold' }),
    ev('A', 2500, ist('2026-10-05')),
    ev('D', 999, ist('2026-10-07')),
    ev('B', 0, ist('2026-10-10'), { cause: 'subscription.cancelled' }),
    ev('E', 2000, ist('2026-10-12')),
    ev('F', 0, move, { cause: PLAN_MOVED_CAUSE, subscriptionId: 'sub-F' }),
    ev('G', 500, move, { cause: PLAN_MOVED_CAUSE, subscriptionId: 'sub-F' }),
    ev('H', 700, ist('2026-10-18')),
    ev('C', 1500, ist('2026-10-20')),
    ev('D', 0, ist('2026-10-25'), { cause: 'subscription.cancelled' }),
    // November, outside the window.
    ev('A', 0, ist('2026-11-02'), { cause: 'subscription.cancelled' }),
  ];
}

describe('IST months', () => {
  it('a month is [1st 00:00 IST, next 1st 00:00 IST)', () => {
    const w = istMonthWindow('2026-10');
    expect(w.start.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(w.end.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(istMonthWindow('2026-12').end.toISOString()).toBe(
      '2026-12-31T18:30:00.000Z',
    );
  });

  it('keys an instant by its IST month, not UTC', () => {
    // 30 Sep 19:00 UTC is already 1 Oct in India.
    expect(istMonthKey(new Date('2026-09-30T19:00:00Z'))).toBe('2026-10');
    expect(istMonthKey(new Date('2026-09-30T18:29:59Z'))).toBe('2026-09');
  });

  it('lists and shifts month keys across a year', () => {
    expect(monthKeys('2026-11', '2027-02')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
    expect(shiftMonthKey('2026-01', -1)).toBe('2025-12');
    expect(shiftMonthKey('2026-10', -11)).toBe('2025-11');
  });
});

describe('MRR and movement (P1–P3)', () => {
  it('matches the hand count for October', () => {
    const r = replayLedger(seededOctober());
    const { start, end } = istMonthWindow('2026-10');
    expect(mrrAt(r, start)).toEqual({ mrrPaise: 8000, payingBusinesses: 5 });
    expect(mrrAt(r, end)).toEqual({ mrrPaise: 8400, payingBusinesses: 6 });
    expect(movementBetween(r, start, end)).toEqual({
      new: 999 + 1200,
      expansion: 1500,
      contraction: 1000,
      churn: 2000 + 1500 + 999,
      reactivation: 1500 + 700,
      transfers: 0,
      netNew: 400,
    });
  });

  it('parity: MRR(b) − MRR(a) = net new, for every month', () => {
    const r = replayLedger(seededOctober());
    for (const key of monthKeys('2026-07', '2026-12')) {
      const { start, end } = istMonthWindow(key);
      const net = movementBetween(r, start, end).netNew;
      expect(mrrAt(r, end).mrrPaise - mrrAt(r, start).mrrPaise).toBe(net);
    }
  });

  it('parity holds on a random ledger with out-of-order writes and shared instants', () => {
    let s = 42;
    const rnd = () => {
      s = (s * 1103515245 + 12345) % 2 ** 31;
      return s / 2 ** 31;
    };
    const base = ist('2026-01-01', '00:00').getTime();
    const events: LedgerEvent[] = [];
    for (let i = 0; i < 600; i++) {
      const at = new Date(
        base +
          Math.floor(rnd() * 300) * 86_400_000 +
          (rnd() < 0.2 ? 0 : 3_600_000),
      );
      const amount = rnd() < 0.3 ? 0 : Math.round(rnd() * 5000) * 100;
      events.push({
        id: `r${i}`,
        restaurantId: `b${Math.floor(rnd() * 25)}`,
        subscriptionId: null,
        mrrAfterPaise: amount,
        occurredAt: at,
        // Written in a different order from when it happened.
        createdAt: new Date(base + Math.floor(rnd() * 1e9)),
        cause: 'x',
      });
    }
    const r = replayLedger(events);
    const cuts = [0, 17, 45, 90, 91, 150, 299, 400].map(
      (d) => new Date(base + d * 86_400_000),
    );
    for (let i = 0; i < cuts.length; i++) {
      for (let j = i; j < cuts.length; j++) {
        const net = movementBetween(r, cuts[i], cuts[j]).netNew;
        expect(mrrAt(r, cuts[j]).mrrPaise - mrrAt(r, cuts[i]).mrrPaise).toBe(
          net,
        );
      }
    }
  });

  it('replays an out-of-order write so movement follows time, not insertion', () => {
    seq = 0;
    // Expansion to 3,000 was applied before the 1,000 activation it follows.
    const late = ev('Z', 1000, ist('2026-10-02'), {
      createdAt: ist('2026-10-09'),
    });
    const early = ev('Z', 3000, ist('2026-10-04'), {
      createdAt: ist('2026-10-05'),
    });
    const r = replayLedger([early, late]);
    expect(r.map((e) => [e.before, e.after, e.kind])).toEqual([
      [0, 1000, 'new'],
      [1000, 3000, 'expansion'],
    ]);
  });

  it('a returning business is reactivation, not new', () => {
    seq = 0;
    const r = replayLedger([
      ev('R', 500, ist('2026-01-05')),
      ev('R', 0, ist('2026-02-05')),
      ev('R', 900, ist('2026-03-05')),
    ]);
    expect(r.map((e) => e.kind)).toEqual(['new', 'churn', 'reactivation']);
  });

  it('ARPB is MRR ÷ paying to the paisa, and — with nobody paying', () => {
    expect(arpbPaise(8400, 6)).toBe(1400);
    expect(arpbPaise(1000, 3)).toBe(333);
    expect(arpbPaise(0, 0)).toBeNull();
  });
});

describe('churn and retention (P4–P6)', () => {
  it('matches the hand count for October', () => {
    const r = replayLedger(seededOctober());
    const { start, end } = istMonthWindow('2026-10');
    const c = churnBetween(r, start, end);
    expect(c.payingAtStart).toBe(5);
    expect(c.mrrStartPaise).toBe(8000);
    // Only B: C came back, D was never in the cohort, F moved to G.
    expect(c.churned.map((x) => x.business)).toEqual(['B']);
    expect(c.churned[0]).toMatchObject({
      mrrStartPaise: 2000,
      churnedAt: ist('2026-10-10'),
    });
    expect(c.logoChurnRate).toBeCloseTo(1 / 5, 10);
    // P5 counts the start cohort only: B 2,000 + C 1,500 churn, E 1,000
    // contraction. D (new and gone inside October) is not in it.
    expect(c.startCohortLossPaise).toBe(4500);
    expect(c.grossMrrChurnRate).toBeCloseTo(4500 / 8000, 10);
    // Cohort at the end: A 2,500 + B 0 + C 1,500 + E 2,000 + F→G 500.
    expect(c.netMrrRetention).toBeCloseTo(6500 / 8000, 10);
    // …which is (start + expansion + reactivation − contraction − churn) of the cohort.
    expect((8000 + 1500 + 1500 - 1000 - (2000 + 1500)) / 8000).toBeCloseTo(
      c.netMrrRetention,
      10,
    );
  });

  it('nobody paying at the start: rates are null, never NaN', () => {
    seq = 0;
    const r = replayLedger([ev('N', 1000, ist('2026-10-10'))]);
    const { start, end } = istMonthWindow('2026-10');
    const c = churnBetween(r, start, end);
    expect(c.logoChurnRate).toBeNull();
    expect(c.grossMrrChurnRate).toBeNull();
    expect(c.netMrrRetention).toBeNull();
    expect(c.payingAtEnd).toBe(1);
  });
});

describe('trial conversion (P8)', () => {
  it('counts a purchase during the trial or within 7 days after; undecided trials stay out of the rate', () => {
    seq = 0;
    const r = replayLedger([
      ev('T1', 999, ist('2026-10-05')), // bought during the trial
      ev('T2', 999, ist('2026-10-16')), // 6 days after its trial ended
      ev('T3', 999, ist('2026-10-25')), // 15 days after: too late
      ev('T5', 999, ist('2026-10-27')), // already bought, but its 7 days aren't up
    ]);
    const trials = [
      {
        restaurantId: 'T1',
        trialStart: ist('2026-09-25'),
        trialEnd: ist('2026-10-09'),
      },
      {
        restaurantId: 'T2',
        trialStart: ist('2026-09-26'),
        trialEnd: ist('2026-10-10'),
      },
      {
        restaurantId: 'T3',
        trialStart: ist('2026-09-26'),
        trialEnd: ist('2026-10-10'),
      },
      {
        restaurantId: 'T4',
        trialStart: ist('2026-10-14'),
        trialEnd: ist('2026-10-28'),
      },
      {
        restaurantId: 'T5',
        trialStart: ist('2026-10-15'),
        trialEnd: ist('2026-10-29'),
      },
    ];
    const c = trialConversion(trials, r, ist('2026-10-31'));
    // T4 (no purchase yet) and T5 (bought) are both pending: an early win
    // doesn't count before an early loss could.
    expect(c).toEqual({
      ended: 5,
      decided: 3,
      converted: 2,
      pending: 2,
      rate: 2 / 3,
    });
  });

  it('with every trial still inside its 7 days the rate is null, not 100 %', () => {
    seq = 0;
    const r = replayLedger([ev('W', 999, ist('2026-10-20'))]);
    const c = trialConversion(
      [
        {
          restaurantId: 'W',
          trialStart: ist('2026-10-06'),
          trialEnd: ist('2026-10-20'),
        },
      ],
      r,
      ist('2026-10-21'),
    );
    expect(c).toMatchObject({ decided: 0, pending: 1, rate: null });
  });
});

import {
  branchOrder,
  centralPoFigures,
  centralPoPlan,
  figuresState,
  planCell,
  shortSettlement,
  type CoreAllocation,
  type CoreLine,
  type CoreTransfer,
} from './central-po-core';

/**
 * RX-51 central buying, the pure half: what each branch is owed on a
 * warehouse PO line, what "Create transfers" sends now, and what a short
 * receipt takes off. These tests go through `centralPoFigures` →
 * `centralPoPlan` (the path the service executes), with concrete numbers
 * whose answer is known by hand, so a change to the carry rules, the
 * largest-remainder split or the tie-break fails here. The raw
 * `splitAvailable` maths has its own vitest suite in packages/domain.
 *
 * Quantities are integer thousandths of the base unit: `q(15)` = 15 pcs.
 */

const q = (n: number) => Math.round(n * 1000);

const line = (over: Partial<CoreLine> = {}): CoreLine => ({
  id: 'L1',
  ordered: q(100),
  received: 0,
  closed: false,
  sortOrder: 0,
  ...over,
});

const alloc = (
  toBusinessId: string,
  qty: number,
  sortOrder: number,
  over: Partial<CoreAllocation> = {},
): CoreAllocation => ({
  itemId: 'L1',
  toBusinessId,
  qty: q(qty),
  short: 0,
  sortOrder,
  ...over,
});

const transfer = (
  toBusinessId: string,
  status: string,
  requested: number,
  over: {
    sent?: number | null;
    received?: number;
    runKey?: string;
    itemId?: string;
  } = {},
): CoreTransfer => ({
  transferId: `t-${toBusinessId}-${status}-${requested}`,
  toBusinessId,
  status,
  runKey: over.runKey ?? 'run-1',
  lines: [
    {
      itemId: over.itemId ?? 'L1',
      requested: q(requested),
      sent: over.sent == null ? null : q(over.sent),
      received: q(over.received ?? 0),
    },
  ],
});

/** The plan as plain numbers (pcs) per branch for one line. */
function sendNow(
  lines: CoreLine[],
  allocations: CoreAllocation[],
  transfers: CoreTransfer[] = [],
  opts: { excludeRunKey?: string } = {},
) {
  const figures = centralPoFigures(lines, allocations, transfers, opts);
  const plan = centralPoPlan(figures, branchOrder(allocations));
  return { figures, plan };
}

const ABC = () => [alloc('A', 30, 0), alloc('B', 20, 1), alloc('C', 50, 2)];

describe('central-po-core (RX-51)', () => {
  describe('full receipt', () => {
    it('gives every branch exactly its allocation', () => {
      const { plan, figures } = sendNow([line({ received: q(100) })], ABC());
      expect(planCell(plan, 'L1', 'A')).toBe(q(30));
      expect(planCell(plan, 'L1', 'B')).toBe(q(20));
      expect(planCell(plan, 'L1', 'C')).toBe(q(50));
      expect(figures[0].available).toBe(q(100));
      expect(figures[0].allocated).toBe(q(100));
    });

    it('an unallocated remainder stays at the warehouse (never handed out)', () => {
      const { plan } = sendNow(
        [line({ received: q(100) })],
        [alloc('A', 30, 0), alloc('B', 20, 1)],
      );
      expect(planCell(plan, 'L1', 'A')).toBe(q(30));
      expect(planCell(plan, 'L1', 'B')).toBe(q(20));
      expect([...plan.keys()]).toEqual(['A', 'B']);
    });

    it('nothing received → nothing to send (an empty plan)', () => {
      const { plan } = sendNow([line({ received: 0 })], ABC());
      expect(plan.size).toBe(0);
    });
  });

  describe('short receipt: pro rata, largest remainder in whole units', () => {
    it('50 received vs 30/20/50 allocated → 15/10/25', () => {
      const { plan } = sendNow([line({ received: q(50) })], ABC());
      expect(planCell(plan, 'L1', 'A')).toBe(q(15));
      expect(planCell(plan, 'L1', 'B')).toBe(q(10));
      expect(planCell(plan, 'L1', 'C')).toBe(q(25));
    });

    it('10 received vs 5/5/5 → 4/3/3: the first-listed branch gets the extra piece', () => {
      const allocs = [alloc('A', 5, 0), alloc('B', 5, 1), alloc('C', 5, 2)];
      const { plan } = sendNow(
        [line({ ordered: q(15), received: q(10) })],
        allocs,
      );
      expect(planCell(plan, 'L1', 'A')).toBe(q(4));
      expect(planCell(plan, 'L1', 'B')).toBe(q(3));
      expect(planCell(plan, 'L1', 'C')).toBe(q(3));
    });

    it('the tie goes by listing order (sortOrder), not by branch id', () => {
      // "z" is listed first, so it — not "a" — wins the odd piece.
      const allocs = [alloc('z', 5, 0), alloc('a', 5, 1), alloc('m', 5, 2)];
      const { plan } = sendNow(
        [line({ ordered: q(15), received: q(10) })],
        allocs,
      );
      expect(planCell(plan, 'L1', 'z')).toBe(q(4));
      expect(planCell(plan, 'L1', 'a')).toBe(q(3));
      expect(planCell(plan, 'L1', 'm')).toBe(q(3));
    });

    it('whole pieces are never split into fractions', () => {
      // 7 over 3/3/3: 2.333 each in exact maths; whole units give 3/2/2.
      const allocs = [alloc('A', 3, 0), alloc('B', 3, 1), alloc('C', 3, 2)];
      const { plan } = sendNow(
        [line({ ordered: q(9), received: q(7) })],
        allocs,
      );
      const got = ['A', 'B', 'C'].map((b) => planCell(plan, 'L1', b));
      expect(got).toEqual([q(3), q(2), q(2)]);
      for (const g of got) expect(g % 1000).toBe(0);
    });

    it('a fractional quantity splits in thousandths', () => {
      const allocs = [alloc('A', 1, 0), alloc('B', 1, 1)];
      const { plan } = sendNow(
        [line({ ordered: q(2), received: q(1.5) })],
        allocs,
      );
      expect(planCell(plan, 'L1', 'A')).toBe(q(0.75));
      expect(planCell(plan, 'L1', 'B')).toBe(q(0.75));
    });

    it('a second GRN tops up only what is still wanted', () => {
      const lines1 = [line({ received: q(50) })];
      const first = sendNow(lines1, ABC());
      // The first run made transfers for 15/10/25 (approved, not dispatched).
      const made = ['A', 'B', 'C'].map((b) =>
        transfer(b, 'approved', planCell(first.plan, 'L1', b) / 1000),
      );
      // The rest of the order arrives.
      const second = sendNow([line({ received: q(100) })], ABC(), made);
      expect(second.figures[0].available).toBe(q(50));
      expect(planCell(second.plan, 'L1', 'A')).toBe(q(15));
      expect(planCell(second.plan, 'L1', 'B')).toBe(q(10));
      expect(planCell(second.plan, 'L1', 'C')).toBe(q(25));
      // Both runs together give exactly the allocation.
      for (const [b, want] of [
        ['A', 30],
        ['B', 20],
        ['C', 50],
      ] as const) {
        expect(
          planCell(first.plan, 'L1', b) + planCell(second.plan, 'L1', b),
        ).toBe(q(want));
      }
    });

    it('a partial second GRN is split again on the remaining want', () => {
      const made = [
        transfer('A', 'approved', 15),
        transfer('B', 'approved', 10),
        transfer('C', 'approved', 25),
      ];
      // 60 received in total: 10 more, over wants 15/10/25 → 3/2/5.
      const { plan } = sendNow([line({ received: q(60) })], ABC(), made);
      expect(planCell(plan, 'L1', 'A')).toBe(q(3));
      expect(planCell(plan, 'L1', 'B')).toBe(q(2));
      expect(planCell(plan, 'L1', 'C')).toBe(q(5));
    });
  });

  describe('what a transfer carries', () => {
    it('a cancelled transfer carries nothing: the quantity is free again', () => {
      const { figures, plan } = sendNow(
        [line({ received: q(30) })],
        [alloc('A', 30, 0)],
        [transfer('A', 'cancelled', 30)],
      );
      const c = figures[0].cells.get('A');
      expect(c.onTransfer).toBe(0);
      expect(c.want).toBe(q(30));
      expect(figures[0].available).toBe(q(30));
      expect(planCell(plan, 'L1', 'A')).toBe(q(30));
    });

    it('a pending transfer carries its requested quantity', () => {
      const { figures, plan } = sendNow(
        [line({ received: q(30) })],
        [alloc('A', 30, 0)],
        [transfer('A', 'requested', 12)],
      );
      const c = figures[0].cells.get('A');
      expect(c.onTransfer).toBe(q(12));
      expect(c.dispatched).toBe(0);
      expect(c.want).toBe(q(18));
      expect(figures[0].available).toBe(q(18));
      expect(planCell(plan, 'L1', 'A')).toBe(q(18));
    });

    it.each(['in_transit', 'partially_received', 'received'])(
      'a %s transfer carries the sent quantity, not the requested one',
      (status) => {
        const { figures } = sendNow(
          [line({ received: q(30) })],
          [alloc('A', 30, 0)],
          [transfer('A', status, 30, { sent: 20, received: 5 })],
        );
        const c = figures[0].cells.get('A');
        expect(c.onTransfer).toBe(q(20));
        expect(c.dispatched).toBe(q(20));
        expect(c.received).toBe(q(5));
        expect(c.want).toBe(q(10));
        expect(figures[0].available).toBe(q(10));
      },
    );

    it('a transfer line for another PO line does not count here', () => {
      const { figures } = sendNow(
        [line({ received: q(30) })],
        [alloc('A', 30, 0)],
        [transfer('A', 'approved', 30, { itemId: 'L2' })],
      );
      expect(figures[0].cells.get('A').onTransfer).toBe(0);
      expect(figures[0].available).toBe(q(30));
    });

    it('want never goes below zero when a transfer carries more than allocated', () => {
      const { figures } = sendNow(
        [line({ received: q(30) })],
        [alloc('A', 10, 0)],
        [transfer('A', 'in_transit', 15, { sent: 15 })],
      );
      expect(figures[0].cells.get('A').want).toBe(0);
    });
  });

  describe('a retried run (excludeRunKey)', () => {
    it('plans exactly what its first attempt planned', () => {
      const lines = [line({ received: q(50) })];
      const first = sendNow(lines, ABC());
      // The first attempt created A and B before it died.
      const made = ['A', 'B'].map((b) =>
        transfer(b, 'approved', planCell(first.plan, 'L1', b) / 1000, {
          runKey: 'run-1',
        }),
      );
      const retry = sendNow(lines, ABC(), made, { excludeRunKey: 'run-1' });
      expect(retry.plan).toEqual(first.plan);
      // Without excluding the run, its own transfers would count against
      // the 50 received and C would get less than its first-attempt share.
      const naive = sendNow(lines, ABC(), made);
      expect(naive.figures[0].available).toBe(q(25));
      expect(planCell(naive.plan, 'L1', 'C')).toBeLessThan(q(25));
      expect(naive.plan).not.toEqual(first.plan);
    });

    it('only that run is excluded: another run still carries its quantity', () => {
      const lines = [line({ received: q(50) })];
      const made = [transfer('A', 'approved', 15, { runKey: 'run-0' })];
      const { figures } = sendNow(lines, ABC(), made, {
        excludeRunKey: 'run-1',
      });
      expect(figures[0].cells.get('A').onTransfer).toBe(q(15));
      expect(figures[0].available).toBe(q(35));
    });
  });

  describe('shortSettlement', () => {
    const shipped = () => [
      transfer('A', 'approved', 15),
      transfer('B', 'approved', 10),
      transfer('C', 'approved', 25),
    ];

    it('a closed line with nothing left to send takes the unmet want off as short', () => {
      const { figures } = sendNow(
        [line({ received: q(50), closed: true })],
        ABC(),
        shipped(),
      );
      expect(figures[0].available).toBe(0);
      expect(shortSettlement(figures)).toEqual([
        { itemId: 'L1', toBusinessId: 'A', qty: q(15), addShort: q(15) },
        { itemId: 'L1', toBusinessId: 'B', qty: q(10), addShort: q(10) },
        { itemId: 'L1', toBusinessId: 'C', qty: q(25), addShort: q(25) },
      ]);
    });

    it('settles allocation down to exactly what is on transfer', () => {
      const { figures } = sendNow(
        [line({ received: q(50), closed: true })],
        ABC(),
        shipped(),
      );
      for (const s of shortSettlement(figures)) {
        const c = figures[0].cells.get(s.toBusinessId);
        expect(s.qty).toBe(c.onTransfer);
        expect(s.qty + s.addShort).toBe(c.allocated);
      }
    });

    it('an open line is never settled (more goods may still come)', () => {
      const { figures } = sendNow(
        [line({ received: q(50), closed: false })],
        ABC(),
        shipped(),
      );
      expect(shortSettlement(figures)).toEqual([]);
    });

    it('a closed line with stock still waiting to be sent is not settled', () => {
      const { figures } = sendNow(
        [line({ received: q(50), closed: true })],
        ABC(),
      );
      expect(figures[0].available).toBe(q(50));
      expect(shortSettlement(figures)).toEqual([]);
    });

    it('a branch whose want is met is left alone', () => {
      const { figures } = sendNow(
        [line({ received: q(45), closed: true })],
        [alloc('A', 30, 0), alloc('B', 20, 1)],
        [transfer('A', 'approved', 30), transfer('B', 'approved', 15)],
      );
      // A got all 30; B got 15 of 20 (5 short).
      expect(shortSettlement(figures)).toEqual([
        { itemId: 'L1', toBusinessId: 'B', qty: q(15), addShort: q(5) },
      ]);
    });
  });

  describe('figuresState', () => {
    it('none / allocated / partly_sent / sent', () => {
      const l = [line({ received: q(100) })];
      expect(figuresState(centralPoFigures(l, [], []))).toBe('none');
      expect(figuresState(centralPoFigures(l, ABC(), []))).toBe('allocated');
      expect(
        figuresState(
          centralPoFigures(l, ABC(), [transfer('A', 'approved', 30)]),
        ),
      ).toBe('partly_sent');
      expect(
        figuresState(
          centralPoFigures(l, ABC(), [
            transfer('A', 'approved', 30),
            transfer('B', 'in_transit', 20, { sent: 20 }),
            transfer('C', 'received', 50, { sent: 50, received: 50 }),
          ]),
        ),
      ).toBe('sent');
    });

    it('a cancelled transfer does not count as sent', () => {
      const l = [line({ received: q(100) })];
      expect(
        figuresState(
          centralPoFigures(
            l,
            [alloc('A', 30, 0)],
            [transfer('A', 'cancelled', 30)],
          ),
        ),
      ).toBe('allocated');
    });
  });

  describe('branchOrder', () => {
    it('lowest sortOrder per branch, then id; transfer-only branches last', () => {
      const allocs = [
        alloc('B', 1, 1),
        alloc('A', 1, 2),
        alloc('A', 1, 0, { itemId: 'L2' }),
        alloc('C', 1, 1),
      ];
      expect(branchOrder(allocs, [transfer('X', 'approved', 1)])).toEqual([
        'A',
        'B',
        'C',
        'X',
      ]);
    });
  });
});

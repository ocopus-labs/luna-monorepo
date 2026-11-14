import {
  planReconcile,
  snapshotOf,
  VOID_AFTER_PREP,
  type PlannedRow,
  type PostedRow,
  type ReconcileLine,
} from './reconcile';
import { dec } from './units';

/**
 * The deduction lifecycle (inventory-brief §8) as pure ledger deltas. The
 * order-path integration is in order-inventory.spec.ts.
 */

const snap = snapshotOf(
  [
    {
      inventoryItemId: 'paneer',
      qtyBase: dec('120'),
      recipeId: 'r1',
      recipeVersion: 1,
    },
    {
      inventoryItemId: 'onion',
      qtyBase: dec('111.111111'),
      recipeId: 'r1',
      recipeVersion: 1,
    },
  ],
  new Date('2026-10-09T10:00:00Z'),
);

const lineOf = (over: Partial<ReconcileLine> = {}): ReconcileLine => ({
  id: 'L1',
  quantity: 2,
  consumes: true,
  wastedAfterPrep: false,
  snapshot: snap,
  ...over,
});

/** Turn planned rows into posted rows (what the ledger now holds). */
const post = (rows: PlannedRow[]): PostedRow[] =>
  rows.map((r) => ({
    orderLineId: r.orderLineId,
    inventoryItemId: r.inventoryItemId,
    kind: r.kind,
    reasonCode: r.reasonCode,
    qtyBase: r.qtyBase,
  }));

const net = (rows: PostedRow[], item: string) =>
  rows
    .filter((r) => r.inventoryItemId === item)
    .reduce((s, r) => s.add(dec(r.qtyBase)), dec(0))
    .toFixed(3);

const on = { allowNewConsumption: true };

describe('planReconcile (BE-INV-07)', () => {
  it('a committed line posts a sale per ingredient, rounded on the line total', () => {
    const rows = planReconcile([lineOf()], [], on);
    expect(
      rows.map((r) => [r.kind, r.inventoryItemId, r.qtyBase.toFixed(3)]),
    ).toEqual([
      ['sale', 'paneer', '-240.000'],
      ['sale', 'onion', '-222.222'],
    ]);
    expect(rows[0]).toMatchObject({
      recipeId: 'r1',
      recipeVersion: 1,
      reasonCode: null,
    });
  });

  it('is idempotent: a second run posts nothing', () => {
    const first = post(planReconcile([lineOf()], [], on));
    expect(planReconcile([lineOf()], first, on)).toEqual([]);
  });

  it('a quantity change posts only the difference, both ways', () => {
    const ledger = post(planReconcile([lineOf()], [], on));
    const up = planReconcile([lineOf({ quantity: 3 })], ledger, on);
    expect(up.map((r) => [r.kind, r.qtyBase.toFixed(3)])).toEqual([
      ['sale', '-120.000'],
      ['sale', '-111.111'],
    ]);
    const all = [...ledger, ...post(up)];
    const down = planReconcile([lineOf({ quantity: 1 })], all, on);
    expect(down.map((r) => [r.kind, r.qtyBase.toFixed(3)])).toEqual([
      ['sale_reversal', '240.000'],
      ['sale_reversal', '222.222'],
    ]);
    expect(net([...all, ...post(down)], 'paneer')).toBe('-120.000');
  });

  it('cancel while pending returns the stock', () => {
    const ledger = post(planReconcile([lineOf()], [], on));
    const rows = planReconcile([lineOf({ consumes: false })], ledger, on);
    expect(rows.every((r) => r.kind === 'sale_reversal')).toBe(true);
    expect(net([...ledger, ...post(rows)], 'paneer')).toBe('0.000');
  });

  it('cancel after prep: stock unchanged, booked as void_after_prep waste', () => {
    const ledger = post(planReconcile([lineOf()], [], on));
    const rows = planReconcile(
      [lineOf({ consumes: false, wastedAfterPrep: true })],
      ledger,
      on,
    );
    expect(
      rows.map((r) => [
        r.kind,
        r.inventoryItemId,
        r.qtyBase.toFixed(3),
        r.reasonCode,
      ]),
    ).toEqual([
      ['sale_reversal', 'paneer', '240.000', null],
      ['waste', 'paneer', '-240.000', VOID_AFTER_PREP],
      ['sale_reversal', 'onion', '222.222', null],
      ['waste', 'onion', '-222.222', VOID_AFTER_PREP],
    ]);
    const after = [...ledger, ...post(rows)];
    expect(net(after, 'paneer')).toBe('-240.000');
    // ... and it stays that way.
    expect(
      planReconcile(
        [lineOf({ consumes: false, wastedAfterPrep: true })],
        after,
        on,
      ),
    ).toEqual([]);
  });

  it('a line with no recipe (empty snapshot) posts nothing', () => {
    expect(
      planReconcile([lineOf({ snapshot: { parts: [], at: snap.at } })], [], on),
    ).toEqual([]);
  });

  it('a pending (not yet accepted) order consumes nothing', () => {
    expect(planReconcile([lineOf({ consumes: false })], [], on)).toEqual([]);
  });

  it('with consumption off, takes nothing new but still reverses (BE-INV-32)', () => {
    const off = { allowNewConsumption: false };
    expect(planReconcile([lineOf()], [], off)).toEqual([]);
    const ledger = post(planReconcile([lineOf()], [], on));
    expect(planReconcile([lineOf({ quantity: 5 })], ledger, off)).toEqual([]);
    const cancel = planReconcile([lineOf({ consumes: false })], ledger, off);
    expect(net([...ledger, ...post(cancel)], 'paneer')).toBe('0.000');
  });

  it('carries the stock override onto the rows', () => {
    const rows = planReconcile([lineOf({ stockOverride: true })], [], on);
    expect(rows.every((r) => r.stockOverride)).toBe(true);
  });

  it('keeps the version pinned on the snapshot, whatever the recipe says now', () => {
    const v1 = post(planReconcile([lineOf()], [], on));
    const rows = planReconcile([lineOf({ quantity: 3 })], v1, on);
    expect(rows.every((r) => r.recipeVersion === 1)).toBe(true);
  });
});

describe('planReconcile with refund restocks (BE-INV-19)', () => {
  // 3 bottles of water, 1 pc each; a refund put 1 back on the shelf.
  const bottles = snapshotOf(
    [
      {
        inventoryItemId: 'water',
        qtyBase: dec('1'),
        recipeId: 'r-w',
        recipeVersion: 1,
      },
    ],
    new Date('2026-10-09T10:00:00Z'),
  );
  const line = (over: Partial<ReconcileLine> = {}): ReconcileLine => ({
    id: 'LW',
    quantity: 3,
    consumes: true,
    wastedAfterPrep: false,
    snapshot: bottles,
    ...over,
  });
  const ledger = (): PostedRow[] => [
    ...post(planReconcile([line()], [], on)),
    {
      orderLineId: 'LW',
      inventoryItemId: 'water',
      kind: 'return_restock',
      reasonCode: null,
      qtyBase: dec('1'),
    },
  ];
  const kinds = (rows: PlannedRow[]) =>
    rows.map((r) => [r.kind, r.qtyBase.toFixed(3), r.reasonCode]);

  it('a restock alone changes nothing: the line still consumes 3', () => {
    expect(planReconcile([line()], ledger(), on)).toEqual([]);
  });

  it('sold 3, restocked 1, line cancelled → reversal +2 only (the restocked one never comes back twice)', () => {
    const before = ledger();
    const rows = planReconcile([line({ consumes: false })], before, on);
    expect(kinds(rows)).toEqual([['sale_reversal', '2.000', null]]);
    const after = [...before, ...post(rows)];
    // Stock is whole again: −3 sold + 1 restocked + 2 reversed.
    expect(net(after, 'water')).toBe('0.000');
    expect(planReconcile([line({ consumes: false })], after, on)).toEqual([]);
  });

  it('restocked 1, then quantity 3 → 2 → reversal +1 (2 returned in all: billed 2, refunded 1)', () => {
    const before = ledger();
    const rows = planReconcile([line({ quantity: 2 })], before, on);
    expect(kinds(rows)).toEqual([['sale_reversal', '1.000', null]]);
    const after = [...before, ...post(rows)];
    expect(net(after, 'water')).toBe('-1.000');
    expect(planReconcile([line({ quantity: 2 })], after, on)).toEqual([]);
  });

  it('a quantity cut below what was restocked never un-sells the restocked unit', () => {
    const rows = planReconcile([line({ quantity: 0 })], ledger(), on);
    // desiredSale = min(0, −1) = −1: only 2 come back.
    expect(kinds(rows)).toEqual([['sale_reversal', '2.000', null]]);
  });

  it('cancelled after prep with 1 restocked → reversal +2 and waste −2; re-running posts nothing', () => {
    const before = ledger();
    const cancelled = line({ consumes: false, wastedAfterPrep: true });
    const rows = planReconcile([cancelled], before, on);
    expect(kinds(rows).sort()).toEqual([
      ['sale_reversal', '2.000', null],
      ['waste', '-2.000', VOID_AFTER_PREP],
    ]);
    const after = [...before, ...post(rows)];
    // On hand: −3 + 1 + 2 − 2 = −2, the two that were really used.
    expect(net(after, 'water')).toBe('-2.000');
    expect(planReconcile([cancelled], after, on)).toEqual([]);
  });

  it('feature off: the cancel still returns only the unrestocked units', () => {
    const rows = planReconcile([line({ consumes: false })], ledger(), {
      allowNewConsumption: false,
    });
    expect(kinds(rows)).toEqual([['sale_reversal', '2.000', null]]);
  });
});

describe('CQ-8: a partial void (1 of 4 cancelled after the KOT)', () => {
  const four = lineOf({ quantity: 4 });
  const sold = post(planReconcile([four], [], on));
  const kitchen = (part: Partial<ReconcileLine>) => [
    lineOf({ quantity: 3 }),
    lineOf({
      id: 'L1-part',
      quantity: 1,
      consumes: false,
      splitFrom: 'L1',
      ...part,
    }),
  ];

  it('started by the kitchen: the line gives 1 back and the part books 1 as waste (net stock still 4 used)', () => {
    const rows = planReconcile(kitchen({ wastedAfterPrep: true }), sold, on);
    expect(
      rows.map((r) => [
        r.orderLineId,
        r.inventoryItemId,
        r.kind,
        r.qtyBase.toFixed(3),
      ]),
    ).toEqual([
      ['L1', 'paneer', 'sale_reversal', '120.000'],
      ['L1', 'onion', 'sale_reversal', '111.111'],
      ['L1-part', 'paneer', 'waste', '-120.000'],
      ['L1-part', 'onion', 'waste', '-111.111'],
    ]);
    expect(rows.find((r) => r.kind === 'waste')?.reasonCode).toBe(
      VOID_AFTER_PREP,
    );
    const all = [...sold, ...post(rows)];
    expect(net(all, 'paneer')).toBe('-480.000');
    // Reconciling again changes nothing.
    expect(planReconcile(kitchen({ wastedAfterPrep: true }), all, on)).toEqual(
      [],
    );
  });

  it('not started: the unit goes back on the shelf, no waste', () => {
    const rows = planReconcile(kitchen({ wastedAfterPrep: false }), sold, on);
    expect(
      rows.every((r) => r.orderLineId === 'L1' && r.kind === 'sale_reversal'),
    ).toBe(true);
    expect(net([...sold, ...post(rows)], 'paneer')).toBe('-360.000');
  });

  it('a line that never posted a sale: the part books no waste either', () => {
    expect(
      planReconcile(kitchen({ wastedAfterPrep: true }), [], {
        allowNewConsumption: false,
      }),
    ).toEqual([]);
  });

  it('the rest cancelled after prep too: everything the line used is waste, once', () => {
    const first = [
      ...sold,
      ...post(planReconcile(kitchen({ wastedAfterPrep: true }), sold, on)),
    ];
    const later = [
      lineOf({ quantity: 3, consumes: false, wastedAfterPrep: true }),
      lineOf({
        id: 'L1-part',
        quantity: 1,
        consumes: false,
        wastedAfterPrep: true,
        splitFrom: 'L1',
      }),
    ];
    const all = [...first, ...post(planReconcile(later, first, on))];
    const waste = all
      .filter((r) => r.inventoryItemId === 'paneer' && r.kind === 'waste')
      .reduce((s, r) => s.add(dec(r.qtyBase)), dec(0));
    expect(waste.toFixed(3)).toBe('-480.000');
    expect(net(all, 'paneer')).toBe('-480.000');
  });
});

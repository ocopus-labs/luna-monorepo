/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- loose jest mocks */
// RX-17: the stock gate of an order reads only the states its lines can
// name (their items, combo components to MAX_RECIPE_DEPTH, options on the
// item and library options), not every state of the business. Verdicts are
// the same as with the whole table; the read is narrowed and tenant-scoped.
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MAX_RECIPE_DEPTH } from '@ocopus/domain';
import { inventoryFlagsOf } from './inventory-flags';
import {
  StockAvailabilityService,
  lineStateKeys,
  stateKeysWhere,
  type SellableLine,
  type SellableMenuItem,
  type StockStateEntry,
} from './stock-availability.service';
import { matches } from '../../../test/helpers/fake-stock-db';

const B = 'b-1';
const flags = inventoryFlagsOf({
  enabledFeatures: ['inventory'],
  settings: {
    inventory: { availability: { pos: 'warn', qr: 'block', online: 'block' } },
  },
});

type Row = {
  businessId: string;
  menuItemId: string;
  optionId: string;
  state: string;
};

function gate(rows: Row[]) {
  const findMany = jest.fn(({ where }: any) =>
    Promise.resolve(
      rows
        .filter((r) => matches(r, where))
        .map((r) => ({
          ...r,
          portions: new Prisma.Decimal(0),
          limitingItemId: 'ing-1',
        })),
    ),
  );
  const prisma = { catalogStockState: { findMany } } as never;
  return { service: new StockAvailabilityService(prisma), findMany };
}

const line = (
  menuItemId: string,
  optionIds: string[] = [],
  lineIndex = 0,
): SellableLine => ({ lineIndex, menuItemId, name: menuItemId, optionIds });

const out = (menuItemId: string, optionId = '', businessId = B): Row => ({
  businessId,
  menuItemId,
  optionId,
  state: 'out',
});

const noMenu = new Map<string, SellableMenuItem>();

/** The same rows read whole: what the gate decided before RX-17. */
async function verdictWhole(
  rows: Row[],
  lines: SellableLine[],
  menu: ReadonlyMap<string, SellableMenuItem>,
) {
  const g = gate(rows);
  // The whole table, whatever keys the gate asks for.
  const whole = StockAvailabilityService.prototype.statesFor.bind(
    g.service,
  ) as (b: string) => Promise<Map<string, StockStateEntry>>;
  Object.assign(g.service, { statesFor: (b: string) => whole(b) });
  return g.service
    .checkLines(B, 'qr', lines, menu, flags)
    .then(() => 'ok')
    .catch((e: ConflictException) => JSON.stringify(e.getResponse()));
}

async function verdictNarrow(
  rows: Row[],
  lines: SellableLine[],
  menu: ReadonlyMap<string, SellableMenuItem>,
) {
  return gate(rows)
    .service.checkLines(B, 'qr', lines, menu, flags)
    .then(() => 'ok')
    .catch((e: ConflictException) => JSON.stringify(e.getResponse()));
}

describe('lineStateKeys', () => {
  it('lines, options and combo components to MAX_RECIPE_DEPTH', () => {
    const chain = new Map<string, SellableMenuItem>();
    for (let d = 0; d <= MAX_RECIPE_DEPTH + 1; d++)
      chain.set(`c${d}`, {
        id: `c${d}`,
        isCombo: true,
        comboComponents: [{ menuItemId: `c${d + 1}` }],
      });
    const keys = lineStateKeys(
      [line('c0', ['o-1']), line('m-2', ['v-9', 'o-1'], 1)],
      chain,
    );
    const depthIds = Array.from(
      { length: MAX_RECIPE_DEPTH + 1 },
      (_, d) => `c${d}`,
    );
    expect([...keys.menuItemIds].sort()).toEqual([...depthIds, 'm-2'].sort());
    expect([...keys.optionIds].sort()).toEqual(['o-1', 'v-9']);
  });

  it('where: business-scoped, item rows with their options or own state, library options', () => {
    expect(
      stateKeysWhere(B, { menuItemIds: ['m-1'], optionIds: ['v-1'] }),
    ).toEqual({
      businessId: B,
      OR: [
        { menuItemId: { in: ['m-1'] }, optionId: { in: ['v-1', ''] } },
        { menuItemId: '', optionId: { in: ['v-1'] } },
      ],
    });
    expect(stateKeysWhere(B, { menuItemIds: ['m-1'], optionIds: [] })).toEqual({
      businessId: B,
      OR: [{ menuItemId: { in: ['m-1'] }, optionId: { in: [''] } }],
    });
  });
});

describe('StockAvailabilityService.checkLines: narrowed read (RX-17)', () => {
  // A 3k-variant catalog where most variants are out (0 pcs) plus the cases
  // the gate must still see.
  const crowd = Array.from({ length: 3000 }, (_, i) =>
    out(`m-style-${i % 15}`, `v-${i}`),
  );
  const combo = new Map<string, SellableMenuItem>([
    [
      'm-combo',
      {
        id: 'm-combo',
        isCombo: true,
        comboComponents: [{ menuItemId: 'm-x' }],
      },
    ],
  ]);
  const cases: Array<[string, Row[], SellableLine[], typeof noMenu]> = [
    [
      'an in-stock variant among out siblings',
      crowd,
      [line('m-style-3', ['v-1'])],
      noMenu,
    ],
    ['the sold variant is out', crowd, [line('m-style-3', ['v-3'])], noMenu],
    ['the item itself is out', [...crowd, out('m-a')], [line('m-a')], noMenu],
    ['a combo component is out', [out('m-x')], [line('m-combo')], combo],
    [
      'an option on the item is out',
      [out('m-a', 'o-1')],
      [line('m-a', ['o-1'])],
      noMenu,
    ],
    [
      'a library option is out',
      [out('', 'o-lib')],
      [line('m-a', ['o-lib'])],
      noMenu,
    ],
    ['another item out only', [out('m-b')], [line('m-a')], noMenu],
    [
      "another business's state is ignored",
      [out('m-a', '', 'b-2')],
      [line('m-a')],
      noMenu,
    ],
  ];

  it.each(cases)(
    '%s: same verdict as the whole table',
    async (_n, rows, lines, menu) => {
      expect(await verdictNarrow(rows, lines, menu)).toBe(
        await verdictWhole(rows, lines, menu),
      );
    },
  );

  it('reads only the lines’ rows, scoped to the business', async () => {
    const g = gate(crowd);
    await g.service.checkLines(
      B,
      'qr',
      [line('m-style-3', ['v-1'])],
      noMenu,
      flags,
    );
    expect(g.findMany).toHaveBeenCalledTimes(1);
    const [{ where }] = g.findMany.mock.calls[0];
    expect(where.businessId).toBe(B);
    const read = await g.findMany.mock.results[0].value;
    // v-1 is m-style-1's, so nothing of m-style-3's 200 out rows but none
    // named: only its own-state and v-1 rows could match.
    expect(read.length).toBeLessThanOrEqual(2);
  });

  it('the out cases are refused (the parity above is not vacuous)', async () => {
    for (const [, rows, lines, menu] of cases.slice(1, 6))
      expect(await verdictNarrow(rows, lines, menu)).toContain(
        'ITEM_OUT_OF_STOCK',
      );
    expect(
      await verdictNarrow(...([cases[0][1], cases[0][2], noMenu] as const)),
    ).toBe('ok');
  });

  it('with the gate off nothing is read', async () => {
    const g = gate(crowd);
    await g.service.checkLines(
      B,
      'qr',
      [line('m-a')],
      noMenu,
      inventoryFlagsOf({ enabledFeatures: [], settings: {} }),
    );
    expect(g.findMany).not.toHaveBeenCalled();
  });
});

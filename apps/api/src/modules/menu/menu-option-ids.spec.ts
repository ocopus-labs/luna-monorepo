import { reconcileItemModifiers, reconcileOptionIds } from './menu-option-ids';

let n = 0;
const mint = () => `minted-${++n}`;

describe('reconcileOptionIds (BE-04)', () => {
  const existing = [
    { id: 'a', name: 'Small' },
    { id: 'b', name: 'Large' },
  ];

  it('keeps ids by id, then by name, and mints only for new options', () => {
    const out = reconcileOptionIds(
      existing,
      [
        { id: 'b', name: 'Large (renamed)' },
        { name: '  small ' },
        { name: 'Medium' },
      ],
      new Set(),
      mint,
    );
    expect(out.map((o) => o.id)).toEqual([
      'b',
      'a',
      expect.stringMatching(/^minted-/),
    ]);
  });

  it('never lets one existing id serve two incoming options', () => {
    const out = reconcileOptionIds(
      existing,
      [
        { id: 'a', name: 'Small' },
        { id: 'a', name: 'Small copy' },
      ],
      new Set(),
      mint,
    );
    expect(out[0].id).toBe('a');
    expect(out[1].id).not.toBe('a');
  });

  it('refuses a client id already used elsewhere in the menu', () => {
    const out = reconcileOptionIds(
      [],
      [
        { id: 'other-items-option', name: 'Cheese' },
        { id: 'fresh-ok', name: 'Ham' },
      ],
      new Set(['other-items-option']),
      mint,
    );
    expect(out[0].id).toMatch(/^minted-/);
    expect(out[1].id).toBe('fresh-ok');
  });

  it('item modifiers: ids stay unique across sizes and add-ons', () => {
    const out = reconcileItemModifiers(
      undefined,
      {
        sizes: [{ id: 'x', name: 'Large', price: 1, sortOrder: 1 }],
        addOns: [{ id: 'x', name: 'Cheese', price: 1, sortOrder: 1 }],
        removals: ['Onion'],
      },
      new Set(),
      mint,
    );
    expect(out!.sizes![0].id).toBe('x');
    expect(out!.addOns![0].id).not.toBe('x');
    expect(out!.removals).toEqual(['Onion']);
  });
});

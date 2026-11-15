import { describe, expect, it } from 'vitest';
import type { CatalogOption } from '@ocopus/client-core';
import { itemOptionRows, optionsText } from './item-options';

const o = (name: string, price: string, sortOrder: number): CatalogOption => ({
  id: name,
  name,
  price,
  isDefault: false,
  sortOrder,
});

describe('item options on the item page (CQ-20)', () => {
  it('names each option with what it adds, in order', () => {
    expect(optionsText([o('Full', '280.00', 2), o('Half', '0.00', 1)], 'INR')).toBe(
      'Half · Full +₹280',
    );
  });

  it('a cheaper size says so', () => {
    expect(optionsText([o('Half', '-150', 1)], 'INR')).toBe('Half −₹150');
  });

  it('lists only the non-empty lists, sizes first', () => {
    const rows = itemOptionRows(
      {
        modifiers: {
          sizes: [o('Small', '0', 1)],
          spiceLevels: [],
          addOns: [o('Extra shot', '40', 1), o('Oat milk', '50', 2)],
          removals: ['Sugar'],
        },
      },
      'INR',
    );
    expect(rows).toEqual([
      { key: 'sizes', text: 'Small' },
      { key: 'addOns', text: 'Extra shot +₹40 · Oat milk +₹50' },
      { key: 'removals', text: 'Sugar' },
    ]);
  });
});

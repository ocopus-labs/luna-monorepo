import { describe, expect, it } from 'vitest';
import { countEdits } from './edit-count';

const opt = (name: string, price = '0', id?: string) => ({
  ...(id && { id }),
  name,
  price,
  isDefault: false,
});

describe('countEdits (CQ-20, A-30)', () => {
  it('nothing changed is 0', () => {
    const d = { name: 'Tea', modifiers: { sizes: [opt('S', '0', 'o1')], removals: ['ice'] } };
    expect(countEdits(d, structuredClone(d))).toBe(0);
  });

  it('a changed field is one edit each', () => {
    expect(countEdits({ name: 'Tea', price: '10' }, { name: 'Chai', price: '12' })).toBe(2);
  });

  it('five new options are five changes, not one (the café report)', () => {
    const was = { name: 'Cappuccino', modifiers: { sizes: [], addOns: [], removals: [] } };
    const now = {
      name: 'Cappuccino',
      modifiers: {
        sizes: [opt('Small'), opt('Medium', '30'), opt('Large', '60')],
        addOns: [opt('Extra shot', '40'), opt('Oat milk', '50')],
        removals: [],
      },
    };
    expect(countEdits(was, now)).toBe(5);
  });

  it('a renamed option is one edit, however many of its fields changed', () => {
    const was = { addOns: [opt('Cheese', '30', 'a1')] };
    const now = { addOns: [opt('Extra cheese', '40', 'a1')] };
    expect(countEdits(was, now)).toBe(1);
  });

  it('removing the first saved row is one edit, not a shift of the rest', () => {
    const was = { addOns: [opt('A', '1', 'a'), opt('B', '2', 'b'), opt('C', '3', 'c')] };
    const now = { addOns: [opt('B', '2', 'b'), opt('C', '3', 'c')] };
    expect(countEdits(was, now)).toBe(1);
  });

  it('plain lists count added and removed values', () => {
    expect(countEdits({ removals: ['onion'] }, { removals: ['onion', 'garlic', 'ice'] })).toBe(2);
    expect(countEdits({ ids: ['g1', 'g2'] }, { ids: ['g1'] })).toBe(1);
  });

  it('a key that appears or goes away is one edit', () => {
    expect(countEdits({ translations: undefined }, { translations: { hi: { name: 'चाय' } } })).toBe(
      1,
    );
    expect(countEdits({ a: 1 }, {})).toBe(1);
  });
});

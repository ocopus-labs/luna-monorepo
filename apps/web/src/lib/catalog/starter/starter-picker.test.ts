import { describe, expect, it } from 'vitest';
import { starterEntry, starterPack } from '@ocopus/domain/starter-library';
import {
  groupEntries,
  pickState,
  starterGroups,
  starterMatches,
  starterPicks,
  starterPreview,
  togglePicks,
} from './starter-picker';

const kirana = starterPack('kirana')!;
const entry = (id: string) => starterEntry(id)!;

describe('starter picker', () => {
  it('searches English, Hindi and Marathi names and the HSN', () => {
    const atta = entry('kirana.atta-5kg').item;
    expect(starterMatches(atta, 'ATTA')).toBe(true);
    expect(starterMatches(atta, 'गेहूं')).toBe(true);
    expect(starterMatches(atta, 'गव्हाचे')).toBe(true);
    expect(starterMatches(atta, '1101')).toBe(true);
    expect(starterMatches(atta, 'ghee')).toBe(false);
    expect(starterMatches(atta, '  ')).toBe(true);
  });

  it('groups a pack by category, filtered, dropping empty categories', () => {
    expect(starterGroups(kirana).map((g) => g.category.key)).toEqual(
      kirana.categories.map((c) => c.key),
    );
    const dal = starterGroups(kirana, { query: 'dal' });
    expect(dal.map((g) => g.category.key)).toEqual(['staples']);
    expect(dal[0]!.items.every((i) => /dal/i.test(i.name))).toBe(true);
    expect(starterGroups(kirana, { category: 'dairy' }).map((g) => g.category.key)).toEqual([
      'dairy',
    ]);
    expect(starterGroups(kirana, { query: 'caviar' })).toEqual([]);
  });

  it('select all picks exactly the items shown and reports its state', () => {
    const picked = new Set<string>();
    const [staples] = starterGroups(kirana, { query: 'dal' });
    expect(pickState(staples!.items, picked)).toBe('none');
    togglePicks(picked, staples!.items, true);
    expect(pickState(staples!.items, picked)).toBe('all');
    picked.delete(staples!.items[0]!.id);
    expect(pickState(staples!.items, picked)).toBe('some');
    togglePicks(picked, staples!.items, false);
    expect(picked.size).toBe(0);
  });

  it('sends ids and positive prices only; a blank or zero price is left out', () => {
    expect(
      starterPicks(['kirana.atta-5kg', 'kirana.salt-1kg', 'kirana.tea-250g', 'kirana.ghee-1l'], {
        'kirana.atta-5kg': '₹ 1,310.50',
        'kirana.salt-1kg': '',
        'kirana.tea-250g': '0',
      }),
    ).toEqual([
      { id: 'kirana.atta-5kg', price: 1310.5 },
      { id: 'kirana.salt-1kg' },
      { id: 'kirana.tea-250g' },
      { id: 'kirana.ghee-1l' },
    ]);
  });

  it('previews items, categories, prices and the variants sizes make', () => {
    const picks = [
      'kirana.atta-5kg',
      'kirana.ghee-1l',
      'apparel.men-tshirt',
      'apparel.men-jeans',
    ].map(entry);
    expect(starterPreview(picks, { 'kirana.atta-5kg': '310' })).toEqual({
      items: 4,
      categories: 3,
      priced: 1,
      unpriced: 3,
      // T-shirt S–XXL (5) + jeans waist 28–40 (7).
      variants: 12,
    });
    expect(groupEntries(picks).map((g) => [g.key, g.entries.length])).toEqual([
      ['kirana.staples', 1],
      ['kirana.oils', 1],
      ['apparel.men', 2],
    ]);
  });
});

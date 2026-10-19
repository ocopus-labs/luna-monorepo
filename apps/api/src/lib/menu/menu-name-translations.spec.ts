import {
  loadMenuNameTranslations,
  withLineTranslations,
} from './menu-name-translations';

describe('menu name translations on tickets (i18n PR 4)', () => {
  it('reads only this business, only the asked items, names only', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([
      { id: 'i1', translations: { hi: { name: 'पनीर', description: 'x' } } },
      { id: 'i2', translations: { fr: { name: 'nope' } } },
    ]);
    const names = await loadMenuNameTranslations(
      { $queryRaw } as never,
      'biz-1',
      ['i1', 'i2', 'i1'],
    );
    expect(names.get('i1')).toEqual({ hi: { name: 'पनीर' } });
    expect(names.has('i2')).toBe(false);
    const calls = $queryRaw.mock.calls as unknown as [
      { strings: string[]; values: unknown[] },
    ][];
    const sql = calls[0][0];
    expect(sql.strings.join('?')).toContain('m.restaurant_id = ?');
    expect(sql.values).toEqual(['biz-1', 'i1', 'i2']);
  });

  it('asks nothing for no items and never throws', async () => {
    const $queryRaw = jest.fn().mockRejectedValue(new Error('db down'));
    expect(
      (await loadMenuNameTranslations({ $queryRaw } as never, 'b', [])).size,
    ).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();
    expect(
      (await loadMenuNameTranslations({ $queryRaw } as never, 'b', ['i1']))
        .size,
    ).toBe(0);
    expect(
      (await loadMenuNameTranslations({} as never, 'b', ['i1'])).size,
    ).toBe(0);
  });

  it('fills only lines without names and never touches amounts', () => {
    const names = new Map([['i1', { mr: { name: 'पनीर' } }]]);
    const own = {
      menuItemId: 'i1',
      totalPrice: 120,
      translations: { hi: { name: 'खुद' } },
    };
    const bare = { menuItemId: 'i1', totalPrice: 120, quantity: 2 };
    const other = { menuItemId: 'i9', totalPrice: 50 };
    const out = withLineTranslations([own, bare, other], names);
    expect(out[0]).toBe(own);
    expect(out[1]).toEqual({ ...bare, translations: { mr: { name: 'पनीर' } } });
    expect(out[2]).toBe(other);
    expect(bare).not.toHaveProperty('translations');
  });
});

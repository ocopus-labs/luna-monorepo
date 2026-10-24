import type { Prisma } from '@prisma/client';
import { isCatalogScoped } from 'src/modules/catalog';
import {
  loadMenuNameTranslations,
  withLineTranslations,
} from './menu-name-translations';

describe('menu name translations on tickets (i18n PR 4)', () => {
  it('reads only this business, only the asked items, names only (CAT-5: catalog rows)', async () => {
    const item = (id: string, translations: unknown) => ({
      catalogId: 'cat-1',
      id,
      categoryId: 'c1',
      name: id,
      translations,
      price: '10',
      isCombo: false,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const $queryRaw = jest.fn().mockResolvedValue([
      {
        head: {
          revision: 3,
          menuVersion: '1',
          lastPublished: null,
          stale: false,
          stamp: 's',
        },
        json: null,
        rows: {
          items: [
            item('i1', { hi: { name: 'पनीर', description: 'x' } }),
            item('i2', { fr: { name: 'nope' } }),
          ],
        },
        overrides: [],
      },
    ]);
    const names = await loadMenuNameTranslations(
      { $queryRaw } as never,
      'biz-1',
      ['i1', 'i2', 'i1'],
    );
    expect(names.get('i1')).toEqual({ hi: { name: 'पनीर' } });
    expect(names.has('i2')).toBe(false);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    const sql = ($queryRaw.mock.calls as unknown[][])[0][0] as Prisma.Sql;
    expect(isCatalogScoped(sql)).toBe(true);
    expect(sql.sql).toContain('t.id = ANY(');
    expect(sql.values[0]).toBe('biz-1');
    expect(sql.values).toContainEqual(['i1', 'i2']);
  });

  it('CATALOG_READS=json reads the compat copy in the same statement', async () => {
    const saved = process.env.CATALOG_READS;
    process.env.CATALOG_READS = 'json';
    try {
      const $queryRaw = jest.fn().mockResolvedValue([
        {
          head: {
            revision: 1,
            menuVersion: '1',
            lastPublished: null,
            stale: true,
          },
          json: {
            items: [
              { id: 'i1', name: 'P', translations: { mr: { name: 'पनीर' } } },
              { id: 'i9', name: 'Q', translations: { mr: { name: 'नको' } } },
            ],
          },
          rows: null,
          overrides: null,
        },
      ]);
      const names = await loadMenuNameTranslations(
        { $queryRaw } as never,
        'biz-1',
        ['i1'],
      );
      expect([...names.keys()]).toEqual(['i1']);
      const sql = (($queryRaw.mock.calls as unknown[][])[0][0] as Prisma.Sql)
        .sql;
      expect(sql).toMatch(/TRUE AS stale/);
    } finally {
      if (saved === undefined) delete process.env.CATALOG_READS;
      else process.env.CATALOG_READS = saved;
    }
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

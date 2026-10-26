import {
  RECIPE_PAGE_SIZE,
  allRecipesPaged,
  loadCatalogRecipes,
  loadStockRecipes,
} from './recipe-book';

// RX-41: a business-wide recipe read (scope null) pages by id, so a retail
// outlet with 20k+ stock-linked variants never builds an include `IN (…)`
// past Postgres' bind-parameter limit (Prisma P2029).

interface PageArg {
  where: { businessId?: string; id?: { gt: string } };
  take?: number;
  orderBy?: { id: 'asc' };
}
const argsOf = (fn: jest.Mock<unknown, [PageArg]>) =>
  fn.mock.calls.map(([arg]) => arg);

const ids = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${String(from + i).padStart(6, '0')}`,
  }));

describe('allRecipesPaged', () => {
  it('reads one page when the business has fewer recipes than a page', async () => {
    const read = jest.fn().mockResolvedValueOnce(ids(3));
    const out = await allRecipesPaged(read);
    expect(out).toHaveLength(3);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({
      where: {},
      orderBy: { id: 'asc' },
      take: RECIPE_PAGE_SIZE,
    });
  });

  it('keeps reading after the last id until a short page', async () => {
    const first = ids(RECIPE_PAGE_SIZE);
    const second = ids(RECIPE_PAGE_SIZE, RECIPE_PAGE_SIZE);
    const third = ids(7, 2 * RECIPE_PAGE_SIZE);
    const read = jest
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(third);
    const out = await allRecipesPaged(read);
    expect(out).toHaveLength(2 * RECIPE_PAGE_SIZE + 7);
    expect(read).toHaveBeenCalledTimes(3);
    expect(argsOf(read)[1].where).toEqual({
      id: { gt: first[first.length - 1].id },
    });
    expect(argsOf(read)[2].where).toEqual({
      id: { gt: second[second.length - 1].id },
    });
  });

  it('an exact multiple of the page size ends on the empty page', async () => {
    const read = jest
      .fn()
      .mockResolvedValueOnce(ids(RECIPE_PAGE_SIZE))
      .mockResolvedValueOnce([]);
    expect(await allRecipesPaged(read)).toHaveLength(RECIPE_PAGE_SIZE);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('business-wide loaders page and stay tenant-scoped', () => {
  for (const [name, load] of [
    ['loadStockRecipes', loadStockRecipes],
    ['loadCatalogRecipes', loadCatalogRecipes],
  ] as const) {
    it(`${name}(null) pages with businessId on every page`, async () => {
      const findMany = jest
        .fn()
        .mockResolvedValueOnce(ids(RECIPE_PAGE_SIZE))
        .mockResolvedValueOnce(ids(2, RECIPE_PAGE_SIZE));
      const out = await load({ recipe: { findMany } } as never, 'biz-1', null);
      expect(out).toHaveLength(RECIPE_PAGE_SIZE + 2);
      expect(findMany).toHaveBeenCalledTimes(2);
      for (const arg of argsOf(findMany)) {
        expect(arg.where.businessId).toBe('biz-1');
        expect(arg.take).toBe(RECIPE_PAGE_SIZE);
        expect(arg.orderBy).toEqual({ id: 'asc' });
      }
      expect(argsOf(findMany)[1].where.id).toEqual({
        gt: `r${String(RECIPE_PAGE_SIZE - 1).padStart(6, '0')}`,
      });
    });

    it(`${name} with a scope stays one unpaged read`, async () => {
      const findMany = jest.fn().mockResolvedValueOnce([]);
      await load({ recipe: { findMany } } as never, 'biz-1', {
        menuItemIds: ['item-1'],
        optionIds: [],
      });
      expect(findMany).toHaveBeenCalledTimes(1);
      expect(argsOf(findMany)[0].take).toBeUndefined();
      expect(argsOf(findMany)[0].where.businessId).toBe('biz-1');
    });
  }
});

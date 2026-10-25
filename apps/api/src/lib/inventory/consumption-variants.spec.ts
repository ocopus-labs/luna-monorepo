import {
  consumptionPerUnit,
  optionIdsOf,
  type RecipeBook,
} from './consumption';

// CAT-9: a variant's stock link is an option recipe keyed by the variant id
// (usually `replace`: 1 pc of the variant's own stock item), so a line of a
// variant draws that variant's stock, never another variant's or the item's
// base recipe. Restock (void, refund, return) replays the pinned draw.

const line = (inventoryItemId: string) => ({
  inventoryItemId,
  qtyBase: 1,
  yieldPct: 100,
  trackStock: true,
});
const BOOK: RecipeBook = {
  base: (id) =>
    id === 'tee'
      ? { id: 'r-base', version: 1, mode: 'base', lines: [line('generic-tee')] }
      : undefined,
  option: (itemId, optionId) =>
    itemId === 'tee' && optionId === 'v-m'
      ? { id: 'r-m', version: 1, mode: 'replace', lines: [line('stock-tee-m')] }
      : itemId === 'tee' && optionId === 'v-xl'
        ? {
            id: 'r-xl',
            version: 2,
            mode: 'replace',
            lines: [line('stock-tee-xl')],
          }
        : undefined,
};

const draw = (variantId?: string) =>
  consumptionPerUnit(
    { menuItemId: 'tee', optionIds: optionIdsOf(undefined, variantId) },
    new Map(),
    BOOK,
  ).map((p) => [p.inventoryItemId, p.qtyBase.toString(), p.recipeId]);

describe('stock per variant (CAT-9)', () => {
  it("draws 1 pc of the variant's own stock item", () => {
    expect(draw('v-m')).toEqual([['stock-tee-m', '1', 'r-m']]);
    expect(draw('v-xl')).toEqual([['stock-tee-xl', '1', 'r-xl']]);
  });

  it('a variant without a stock link falls back to the item recipe', () => {
    expect(draw('v-s')).toEqual([['generic-tee', '1', 'r-base']]);
  });
});

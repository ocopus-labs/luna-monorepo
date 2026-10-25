import { describe, expect, it } from 'vitest';
import {
  applyBulkPrice,
  bulkPriceUpdates,
  catalogKeys,
  categoryBody,
  categoryDraft,
  categoryPatch,
  createItemBody,
  droppedFields,
  duplicateDraft,
  emptyItemDraft,
  itemDraft,
  modifierGroupBody,
  modifierGroupDraft,
  moneyFromApi,
  parseCatalogCategories,
  parseCatalogItem,
  parseCatalogItemPage,
  parseModifierGroups,
  parsePosLayout,
  updateItemPatch,
  type CatalogItem,
} from '../src';

const apiItem = {
  id: 'item-1',
  name: 'Masala dosa',
  description: 'Crisp, with potato',
  price: 120,
  categoryId: 'cat-1',
  isAvailable: true,
  isVegetarian: true,
  isCombo: false,
  preparationTime: 12,
  sortOrder: 2,
  barcode: '8901234567890',
  taxCode: '996331',
  customTaxRate: 5,
  modifiers: {
    sizes: [
      { id: 'sz-2', name: 'Large', price: 40, sortOrder: 1 },
      { id: 'sz-1', name: 'Regular', price: 0, isDefault: true, sortOrder: 0 },
    ],
    addOns: [{ id: 'ao-1', name: 'Extra chutney', price: 15.5, sortOrder: 0 }],
    removals: ['Onion'],
  },
};

describe('parsers', () => {
  it('reads an item with money as decimal strings and options in order', () => {
    const item = parseCatalogItem({ message: 'ok', item: apiItem });
    expect(item.price).toBe('120.00');
    expect(item.isVegetarian).toBe(true);
    expect(item.modifiers.sizes.map((s) => s.id)).toEqual(['sz-1', 'sz-2']);
    expect(item.modifiers.addOns[0]?.price).toBe('15.50');
    expect(item.modifierGroupIds).toEqual([]);
    expect(item.foodCost).toBeNull();
  });
  it('a missing veg flag is "not marked", not non-veg', () => {
    expect(parseCatalogItem({ ...apiItem, isVegetarian: undefined }).isVegetarian).toBeNull();
  });
  it('pages keep the server total', () => {
    const page = parseCatalogItemPage({ items: [apiItem, { bad: true }], total: 57 });
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(57);
  });
  it('categories sort by sortOrder; item count unknown until the API says', () => {
    const cats = parseCatalogCategories({
      categories: [
        { id: 'b', name: 'Mains', sortOrder: 2 },
        { id: 'a', name: 'Starters', sortOrder: 1, isActive: false },
      ],
    });
    expect(cats.map((c) => c.name)).toEqual(['Starters', 'Mains']);
    expect(cats[0]?.isActive).toBe(false);
    expect(cats[0]?.itemCount).toBeNull();
  });
  it('modifier groups and the POS layout', () => {
    const [g] = parseModifierGroups({
      modifierGroups: [
        {
          id: 'g1',
          name: 'Sauce',
          required: true,
          multiSelect: true,
          minSelections: 1,
          options: [{ id: 'o1', name: 'Mint', price: 0 }],
        },
      ],
    });
    expect(g?.maxSelections).toBeNull();
    expect(
      parsePosLayout({
        tabs: [
          { id: 't2', type: 'group', referenceId: 'q1', sortOrder: 1 },
          { id: 't1', type: 'category', referenceId: 'c1', sortOrder: 0 },
          { id: 'tx', type: 'other', referenceId: 'x' },
        ],
      }).map((t) => t.id),
    ).toEqual(['t1', 't2']);
  });
  it('moneyFromApi never invents a value', () => {
    expect(moneyFromApi('abc')).toBeNull();
    expect(moneyFromApi(99)).toBe('99.00');
    expect(moneyFromApi(5, 0)).toBe('5');
  });
});

describe('item requests (CAT-FR-11, -12, -15)', () => {
  const item: CatalogItem = parseCatalogItem(apiItem);

  it('create sends every set field and no option ids it made up', () => {
    const draft = {
      ...emptyItemDraft('cat-1'),
      name: '  Idli  ',
      price: '60.50',
      foodType: 'veg' as const,
      barcode: 'X1',
      modifiers: {
        sizes: [{ name: 'Large', price: '10', isDefault: false }],
        spiceLevels: [],
        addOns: [],
        removals: [],
      },
    };
    const body = createItemBody(draft);
    expect(body).toMatchObject({
      name: 'Idli',
      price: 60.5,
      categoryId: 'cat-1',
      isVegetarian: true,
      barcode: 'X1',
    });
    expect(body.modifiers?.sizes?.[0]).toEqual({
      name: 'Large',
      price: 10,
      isDefault: false,
      sortOrder: 0,
    });
    expect('description' in body).toBe(false);
    expect('modifierGroupIds' in body).toBe(false);
  });

  it('an untouched edit sends nothing', () => {
    const draft = itemDraft(item);
    expect(updateItemPatch(draft, itemDraft(item))).toEqual({});
  });

  it('clearing a field sends null; untouched fields are absent', () => {
    const original = itemDraft(item);
    const patch = updateItemPatch(original, { ...original, barcode: '', description: ' ' });
    expect(patch).toEqual({ barcode: null, description: null });
  });

  it('RX-13: SKU and style code are edited like the barcode (trimmed, blank clears)', () => {
    const original = itemDraft({ ...item, sku: 'DJ-1', styleCode: null });
    expect(original.sku).toBe('DJ-1');
    expect(original.styleCode).toBe('');
    expect(updateItemPatch(original, { ...original, sku: '', styleCode: ' DJ-24 ' })).toEqual({
      sku: null,
      styleCode: 'DJ-24',
    });
    expect(duplicateDraft({ ...item, sku: 'DJ-1', styleCode: 'DJ-24' })).toMatchObject({
      sku: '',
      styleCode: 'DJ-24',
    });
  });

  it('removing the image sends image: null', () => {
    const original = { ...itemDraft(item), image: 'https://res.cloudinary.com/x/a.webp' };
    expect(updateItemPatch(original, { ...original, image: null })).toEqual({ image: null });
  });

  it('repricing an option keeps its id (BE-04)', () => {
    const original = itemDraft(item);
    const sizes = original.modifiers.sizes.map((s) =>
      s.name === 'Large' ? { ...s, price: '45' } : s,
    );
    const patch = updateItemPatch(original, {
      ...original,
      modifiers: { ...original.modifiers, sizes },
    });
    expect(patch.modifiers?.sizes?.map((s) => s.id)).toEqual(['sz-1', 'sz-2']);
    expect(patch.modifiers?.sizes?.[1]?.price).toBe(45);
  });

  it('clearing every option sends empty lists, not null', () => {
    const original = itemDraft(item);
    const patch = updateItemPatch(original, {
      ...original,
      modifiers: { sizes: [], spiceLevels: [], addOns: [], removals: [] },
    });
    expect(patch.modifiers).toEqual({ sizes: [], spiceLevels: [], addOns: [], removals: [] });
  });

  it('modifier groups are only sent once the API stores them', () => {
    const original = itemDraft(item);
    const next = { ...original, modifierGroupIds: ['g2', 'g1'] };
    expect(updateItemPatch(original, next)).toEqual({});
    expect(updateItemPatch(original, next, { modifierGroups: true })).toEqual({
      modifierGroupIds: ['g2', 'g1'],
    });
  });

  it('duplicate: " (Copy)", no barcode, no option ids (CAT-FR-14)', () => {
    const copy = duplicateDraft(item);
    expect(copy.name).toBe('Masala dosa (Copy)');
    expect(copy.barcode).toBe('');
    expect(copy.preparationTime).toBe('12');
    expect(copy.modifiers.sizes.every((s) => s.id === undefined)).toBe(true);
  });

  it('marks combo components that were deleted elsewhere', () => {
    const combo = parseCatalogItem({
      ...apiItem,
      isCombo: true,
      comboComponents: [
        { menuItemId: 'a', name: 'Tea', quantity: 1 },
        { menuItemId: 'gone', name: 'Bun', quantity: 2 },
      ],
    });
    const draft = itemDraft(combo, new Set(['a']));
    expect(draft.comboComponents.map((c) => c.deleted ?? false)).toEqual([false, true]);
  });

  it('reports fields the server dropped (GAPS-42)', () => {
    const sent = { barcode: 'NEW', isCombo: true, comboComponents: [] };
    expect(droppedFields(sent, item)).toEqual(['combo', 'barcode']);
    expect(droppedFields({ barcode: '8901234567890' }, item)).toEqual([]);
  });
});

describe('categories and modifier groups', () => {
  it('category diff clears the description with null', () => {
    const original = categoryDraft({
      id: 'c',
      name: 'Starters',
      description: 'Small plates',
      image: null,
      sortOrder: 0,
      isActive: true,
      requiresKitchen: true,
      itemCount: null,
    });
    expect(categoryPatch(original, { ...original, description: '' })).toEqual({
      description: null,
    });
    expect(categoryBody({ ...original, name: ' Snacks ' }).name).toBe('Snacks');
  });

  it('a pick-one group sends max 1; multi keeps its limits and option ids', () => {
    const draft = modifierGroupDraft(null);
    expect(
      modifierGroupBody({ ...draft, name: 'Bread', options: [{ name: 'Naan', price: '0', isDefault: true }] }),
    ).toMatchObject({ multiSelect: false, minSelections: 0, maxSelections: 1 });
    const multi = modifierGroupBody({
      name: 'Sauces',
      required: true,
      multiSelect: true,
      minSelections: '1',
      maxSelections: '2',
      options: [
        { id: 'o1', name: 'Mint', price: '0', isDefault: false },
        { name: 'Garlic', price: '10.5', isDefault: false },
      ],
    });
    expect(multi).toMatchObject({ minSelections: 1, maxSelections: 2 });
    expect(multi.options.map((o) => o.id)).toEqual(['o1', undefined]);
  });
});

describe('bulk price (CAT-FR-25)', () => {
  it('10 % on ₹99 is ₹108.90', () => {
    expect(applyBulkPrice('99.00', { kind: 'percent', percent: '10' }, 'INR')).toBe('108.90');
  });
  it('rounds half-up to the minor unit and floors at 0', () => {
    expect(applyBulkPrice('0.05', { kind: 'percent', percent: '10' }, 'INR')).toBe('0.06');
    expect(applyBulkPrice('50', { kind: 'percent', percent: '-150' }, 'INR')).toBe('0.00');
    expect(applyBulkPrice('99.99', { kind: 'percent', percent: '12.5' }, 'INR')).toBe('112.49');
  });
  it('uses a 0-decimal currency minor unit (code stays generic)', () => {
    expect(applyBulkPrice('99', { kind: 'percent', percent: '10' }, 'JPY')).toBe('109');
  });
  it('sends only rows whose price changes', () => {
    const rows = [
      { id: 'a', price: '100.00' },
      { id: 'b', price: '250.00' },
    ];
    expect(bulkPriceUpdates(rows, { kind: 'set', price: '100' }, 'INR')).toEqual([
      { itemId: 'b', oldPrice: '250.00', newPrice: '100.00' },
    ]);
  });
});

describe('keys', () => {
  it('every catalog key is under the business, so switching drops them', () => {
    expect(catalogKeys.items('b1', { limit: 50, offset: 0 }).slice(0, 3)).toEqual([
      'biz',
      'b1',
      'catalog',
    ]);
    expect(catalogKeys.menu('b1')).toEqual(['biz', 'b1', 'menu']);
  });
});

import { describe, expect, it } from 'vitest';
import { emptyItemDraft, type ProductSuggestion } from '@ocopus/client-core';
import {
  applySuggestion,
  clearSuggestion,
  creditLine,
  keepsSuggestedPhoto,
  matchCategory,
  suggestedName,
} from './product-suggestion';

const PHOTO =
  'https://images.openfoodfacts.org/images/products/301/762/042/2003/front_en.879.400.jpg';
const nutella: ProductSuggestion = {
  source: 'open_food_facts',
  sourceName: 'Open Food Facts',
  name: 'Nutella',
  brand: 'Nutella, Ferrero',
  quantity: '400 g e',
  netQuantity: { value: '400', unit: 'g', text: '400 g' },
  categoryHint: 'Sweet spreads',
  categoryTerms: ['Sweet spreads', 'Spreads', 'Breakfasts'],
  imageUrl: PHOTO,
  credit: {
    text: 'Open Food Facts contributors',
    license: 'CC BY-SA',
    url: 'https://world.openfoodfacts.org/product/3017620422003',
  },
};
const categories = [
  { id: 'c-bev', name: 'Beverages' },
  { id: 'c-spread', name: 'Spreads' },
  { id: 'c-break', name: 'Breakfast' },
];

describe('suggestedName', () => {
  it('adds the size the name lacks', () => {
    expect(suggestedName(nutella)).toBe('Nutella 400 g');
  });
  it('leads with the brand when the name lacks it, and keeps a size it has', () => {
    expect(
      suggestedName({
        ...nutella,
        name: 'Noodles Masala 70 g',
        brand: 'Maggi',
        netQuantity: { value: '70', unit: 'g', text: '70 g' },
      }),
    ).toBe('Maggi Noodles Masala 70 g');
  });
  it('no size when the quantity is not a weight or volume', () => {
    expect(suggestedName({ ...nutella, netQuantity: null })).toBe('Nutella');
  });
});

describe('matchCategory', () => {
  it('matches an existing category only, most specific term first', () => {
    expect(matchCategory(nutella, categories)).toBe('c-spread');
    expect(matchCategory(nutella, [{ id: 'x', name: 'Sweet spreads' }, ...categories])).toBe('x');
  });
  it('null when none fits (never creates one)', () => {
    expect(matchCategory(nutella, [{ id: 'c-bev', name: 'Beverages' }])).toBeNull();
  });
});

describe('applySuggestion / clearSuggestion', () => {
  it('prefills the empty fields and the photo, then clears them', () => {
    const draft = emptyItemDraft();
    draft.barcode = '3017620422003';
    const applied = applySuggestion(draft, '3017620422003', nutella, categories);

    expect(draft.name).toBe('Nutella 400 g');
    expect(draft.description).toBe('Nutella, Ferrero');
    expect(draft.categoryId).toBe('c-spread');
    expect(draft.image).toBe(PHOTO);
    expect(keepsSuggestedPhoto(draft, applied)).toBe(true);
    expect(creditLine(nutella)).toBe('Open Food Facts contributors, CC BY-SA');

    clearSuggestion(draft, applied);
    expect(draft).toMatchObject({ name: '', description: '', categoryId: '', image: null });
    expect(draft.barcode).toBe('3017620422003');
    expect(keepsSuggestedPhoto(draft, applied)).toBe(false);
  });

  it('never overwrites what the person typed, before or after', () => {
    const draft = emptyItemDraft('c-break');
    draft.name = 'Hazelnut spread';
    const applied = applySuggestion(draft, '3017620422003', nutella, categories);
    expect(draft.name).toBe('Hazelnut spread');
    expect(draft.categoryId).toBe('c-break');
    expect(applied.filled).not.toHaveProperty('name');

    draft.description = 'Our best seller';
    clearSuggestion(draft, applied);
    expect(draft.description).toBe('Our best seller');
    expect(draft.name).toBe('Hazelnut spread');
    expect(draft.image).toBeNull();
  });

  it('a replaced photo is no longer the suggested one', () => {
    const draft = emptyItemDraft();
    const applied = applySuggestion(draft, '3017620422003', nutella, categories);
    draft.image = 'https://res.cloudinary.com/demo/image/upload/v1/catalog-images/own.webp';
    expect(keepsSuggestedPhoto(draft, applied)).toBe(false);
  });
});

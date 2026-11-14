import { describe, expect, it } from 'vitest';
import {
  categoryDraftSchema,
  fieldErrors,
  menuItemDraftSchema,
  modifierGroupDraftSchema,
  moneyString,
  type MenuItemDraft,
  type ModifierGroupDraft,
} from '../src';

const item = (over: Partial<MenuItemDraft> = {}): MenuItemDraft => ({
  name: 'Paneer tikka',
  description: '',
  categoryId: 'cat-1',
  price: '240',
  foodType: 'veg',
  isVegan: false,
  isGlutenFree: false,
  isAvailable: true,
  kitchen: 'inherit',
  preparationTime: '',
  image: null,
  taxCode: '',
  taxCategory: '',
  customTaxRate: '',
  barcode: '',
  isCombo: false,
  comboComponents: [],
  modifiers: { sizes: [], spiceLevels: [], addOns: [], removals: [] },
  modifierGroupIds: [],
  ...over,
});

const errorsOf = (schema: { safeParse: (v: unknown) => { success: boolean; error?: unknown } }, value: unknown) => {
  const result = schema.safeParse(value);
  return result.success ? {} : fieldErrors(result.error as never);
};

describe('moneyString (CAT-FR-10, decimal-safe)', () => {
  const inr = moneyString();
  it.each(['0', '99', '108.9', '108.90', '123456.50'])('accepts %s', (v) => {
    expect(inr.safeParse(v).success).toBe(true);
  });
  it.each([
    ['', 'Enter a price.'],
    ['  ', 'Enter a price.'],
    ['NaN', 'Enter an amount like 120 or 120.50.'],
    ['-5', "Can't be below 0."],
    ['-', "Can't be below 0."],
    ['1,200', 'Enter an amount like 120 or 120.50.'],
    ['12.345', 'Use at most 2 decimal places.'],
    ['10000000', 'That amount is too large.'],
  ])('refuses %j', (v, message) => {
    const r = inr.safeParse(v);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(message);
  });
  it('follows a 0-decimal currency (the code stays generic)', () => {
    const jpy = moneyString({ minorDigits: 0 });
    expect(jpy.safeParse('500').success).toBe(true);
    expect(jpy.safeParse('500.5').error?.issues[0]?.message).toBe(
      'This currency has no decimal places.',
    );
  });
});

describe('menuItemDraftSchema: one schema for create and edit (GAPS-41)', () => {
  it('takes the ready-to-serve override as inherit / ready / prep only', () => {
    const schema = menuItemDraftSchema();
    for (const kitchen of ['inherit', 'ready', 'prep'] as const) {
      expect(schema.safeParse(item({ kitchen })).success).toBe(true);
    }
    expect(schema.safeParse(item({ kitchen: 'maybe' as never })).success).toBe(false);
  });
  const schema = menuItemDraftSchema();
  it('accepts a complete item', () => {
    expect(schema.safeParse(item()).success).toBe(true);
  });
  it('refuses a blank name and a blank price, as an edit would send them', () => {
    expect(errorsOf(schema, item({ name: '   ', price: '' }))).toMatchObject({
      name: 'Enter a name.',
      price: 'Enter a price.',
    });
  });
  it('needs a category', () => {
    expect(errorsOf(schema, item({ categoryId: '' }))).toMatchObject({
      categoryId: 'Choose a category.',
    });
  });
  it('checks HSN/SAC, tax rate, prep time and barcode', () => {
    expect(
      errorsOf(
        schema,
        item({ taxCode: '12a', customTaxRate: '120', preparationTime: '2000', barcode: 'AB C' }),
      ),
    ).toMatchObject({
      taxCode: 'HSN/SAC codes are 4 to 8 digits.',
      customTaxRate: 'Enter a rate from 0 to 100.',
      preparationTime: 'Enter minutes from 0 to 1440.',
      barcode: 'Barcodes use letters, digits and symbols, without spaces.',
    });
  });
  it('a combo needs components, never itself, and no deleted ones (CAT-FR-21)', () => {
    const own = menuItemDraftSchema({ itemId: 'item-1' });
    expect(errorsOf(own, item({ isCombo: true }))).toMatchObject({
      comboComponents: 'Add at least one item to the combo.',
    });
    expect(
      errorsOf(
        own,
        item({
          isCombo: true,
          comboComponents: [
            { menuItemId: 'item-1', name: 'Self', quantity: '1' },
            { menuItemId: 'gone', name: 'Old', quantity: '1', deleted: true },
          ],
        }),
      ),
    ).toMatchObject({
      'comboComponents.0.menuItemId': "A combo can't contain itself.",
      'comboComponents.1.menuItemId': 'This item was deleted. Remove it to save.',
    });
  });
  it('per-item options: price required (0 = free), no duplicates, one default', () => {
    const errors = errorsOf(
      schema,
      item({
        modifiers: {
          sizes: [
            { id: 's1', name: 'Large', price: '', isDefault: true },
            { name: 'large', price: '20', isDefault: true },
          ],
          spiceLevels: [],
          addOns: [],
          removals: [],
        },
      }),
    );
    expect(errors).toMatchObject({
      'modifiers.sizes.0.price': 'Enter a price (0 for free).',
      'modifiers.sizes.1.name': 'This option is listed twice.',
      'modifiers.sizes': 'Choose at most one default.',
    });
  });
  const sized = (...prices: string[]) =>
    item({
      modifiers: {
        sizes: prices.map((price, i) => ({ name: `Size ${i + 1}`, price, isDefault: false })),
        spiceLevels: [],
        addOns: [],
        removals: [],
      },
    });
  it('CQ-1: one size must sit at the item price (extra 0); ties are fine', () => {
    expect(errorsOf(schema, sized('150', '80'))).toMatchObject({
      'modifiers.sizes': expect.stringMatching(/^One size needs an extra price of 0/),
    });
    expect(schema.safeParse(sized('0', '150')).success).toBe(true);
    expect(schema.safeParse(sized('0', '0.00', '50')).success).toBe(true);
    expect(schema.safeParse(item()).success).toBe(true);
  });
  it('CQ-1: a negative size price says so, and the list rule waits for valid prices', () => {
    const errors = errorsOf(schema, sized('-150', '0'));
    expect(errors).toMatchObject({ 'modifiers.sizes.0.price': "Can't be below 0." });
    expect(errorsOf(schema, sized('', '20'))).not.toHaveProperty(['modifiers.sizes']);
  });
});

describe('categoryDraftSchema (CAT-FR-30)', () => {
  it('refuses a blank name on edit', () => {
    const r = categoryDraftSchema.safeParse({
      name: ' ',
      description: '',
      isActive: true,
      requiresKitchen: true,
    });
    expect(r.error?.issues[0]?.message).toBe('Enter a name.');
  });
  it('caps the name at 50', () => {
    const r = categoryDraftSchema.safeParse({
      name: 'x'.repeat(51),
      description: '',
      isActive: true,
      requiresKitchen: true,
    });
    expect(r.error?.issues[0]?.message).toBe('Keep a name to 50 characters.');
  });
});

describe('modifierGroupDraftSchema (CAT-FR-34)', () => {
  const group = (over: Partial<ModifierGroupDraft> = {}): ModifierGroupDraft => ({
    name: 'Extra sauce',
    required: false,
    multiSelect: true,
    minSelections: '0',
    maxSelections: '2',
    options: [
      { id: 'o1', name: 'Mint', price: '0', isDefault: false },
      { id: 'o2', name: 'Tamarind', price: '10', isDefault: false },
    ],
    ...over,
  });
  it('accepts min ≤ max ≤ options', () => {
    expect(modifierGroupDraftSchema.safeParse(group()).success).toBe(true);
  });
  it('refuses min 3 with 2 options', () => {
    expect(errorsOf(modifierGroupDraftSchema, group({ minSelections: '3' }))).toMatchObject({
      minSelections: 'There are only 2 options.',
    });
  });
  it('refuses max above the option count', () => {
    expect(errorsOf(modifierGroupDraftSchema, group({ maxSelections: '5' }))).toMatchObject({
      maxSelections: 'There are only 2 options.',
    });
  });
  it('required implies min ≥ 1', () => {
    expect(errorsOf(modifierGroupDraftSchema, group({ required: true }))).toMatchObject({
      minSelections: 'A required group needs a minimum of at least 1.',
    });
  });
  it('a pick-one group has one default at most', () => {
    expect(
      errorsOf(
        modifierGroupDraftSchema,
        group({
          multiSelect: false,
          options: [
            { id: 'o1', name: 'Mint', price: '0', isDefault: true },
            { id: 'o2', name: 'Tamarind', price: '0', isDefault: true },
          ],
        }),
      ),
    ).toMatchObject({ options: 'A pick-one group can have one default.' });
  });
  it('needs an option', () => {
    expect(errorsOf(modifierGroupDraftSchema, group({ options: [] }))).toMatchObject({
      options: 'Add at least one option.',
    });
  });
});

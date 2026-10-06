import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  BulkAvailabilityDto,
  BulkUpdatePricesDto,
  CreateMenuItemDto,
  CreateModifierGroupDto,
  ListMenuItemsQueryDto,
  MenuImportDto,
  ReorderCategoriesDto,
  SavePOSLayoutDto,
  UpdateCategoryDto,
  UpdateMenuItemDto,
  UpdateModifierGroupDto,
} from './dto';

/**
 * Catalog request validation (PRD 08 CAT-FR-10, G2): no write stores a null,
 * NaN, negative or over-precise price; a blank name never saves; optional
 * fields clear with `null`. Validated as the global pipe does (whitelist).
 */
const errors = async (cls: new () => object, body: unknown) =>
  (
    await validate(plainToInstance(cls, body) as object, {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  ).map((e) => e.property);

const create = {
  name: 'Burger',
  price: 120,
  categoryId: 'cat-1',
};

describe('CreateMenuItemDto', () => {
  it('accepts a minimal item', async () => {
    expect(await errors(CreateMenuItemDto, create)).toEqual([]);
  });

  it.each([
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '120'],
    ['negative', -1],
    ['three decimals', 1.005],
    ['too large', 10_000_000],
  ])('refuses a %s price', async (_label, price) => {
    expect(await errors(CreateMenuItemDto, { ...create, price })).toEqual([
      'price',
    ]);
  });

  it('refuses a blank or whitespace-only name', async () => {
    expect(await errors(CreateMenuItemDto, { ...create, name: '' })).toEqual([
      'name',
    ]);
    expect(await errors(CreateMenuItemDto, { ...create, name: '   ' })).toEqual(
      ['name'],
    );
  });

  it('accepts two-decimal money and refuses a custom tax rate over 100', async () => {
    expect(
      await errors(CreateMenuItemDto, { ...create, price: 108.9 }),
    ).toEqual([]);
    expect(
      await errors(CreateMenuItemDto, { ...create, customTaxRate: 101 }),
    ).toEqual(['customTaxRate']);
  });

  it('validates combo components and modifier prices', async () => {
    expect(
      await errors(CreateMenuItemDto, {
        ...create,
        comboComponents: [{ menuItemId: 'item-2', quantity: 0 }],
      }),
    ).toEqual(['comboComponents']);
    expect(
      await errors(CreateMenuItemDto, {
        ...create,
        modifiers: { addOns: [{ name: 'Bacon', price: -5, sortOrder: 1 }] },
      }),
    ).toEqual(['modifiers']);
    expect(
      await errors(CreateMenuItemDto, {
        ...create,
        modifierGroupIds: ['mg-1', 'mg-1'],
      }),
    ).toEqual(['modifierGroupIds']);
  });

  it('does not accept commission fields (role-gated later, SCH-06)', async () => {
    expect(
      await errors(CreateMenuItemDto, {
        ...create,
        commissionType: 'percentage',
      }),
    ).toEqual(['commissionType']);
  });
});

const BAD_PRICES: [string, unknown][] = [
  ['null', null],
  ['NaN', Number.NaN],
  ['a string', '5'],
  ['negative', -1],
  ['three decimals', 1.005],
  ['exponent notation', 1e-7],
  ['too large', 10_000_000],
];

describe('option prices (item modifiers and modifier groups)', () => {
  it.each(BAD_PRICES)(
    'refuses a %s option price as a 400, never a throw',
    async (_label, price) => {
      expect(
        await errors(CreateMenuItemDto, {
          ...create,
          modifiers: { sizes: [{ name: 'Large', price, sortOrder: 1 }] },
        }),
      ).toEqual(['modifiers']);
      expect(
        await errors(CreateModifierGroupDto, {
          name: 'Sauces',
          options: [{ name: 'Mayo', price }],
        }),
      ).toEqual(['options']);
      expect(
        await errors(MenuImportDto, {
          items: [{ name: 'Tea', price, category: 'Drinks' }],
        }),
      ).toEqual(['items']);
    },
  );

  it('accepts a valid option price', async () => {
    expect(
      await errors(CreateModifierGroupDto, {
        name: 'Sauces',
        options: [{ name: 'Mayo', price: 10.5 }],
      }),
    ).toEqual([]);
  });

  it('refuses an exponent-notation item price instead of throwing', async () => {
    expect(await errors(CreateMenuItemDto, { ...create, price: 1e-7 })).toEqual(
      ['price'],
    );
  });
});

describe('UpdateMenuItemDto', () => {
  it('accepts an empty diff', async () => {
    expect(await errors(UpdateMenuItemDto, {})).toEqual([]);
  });

  it('refuses null or blank for the fields that cannot be cleared', async () => {
    expect(await errors(UpdateMenuItemDto, { price: null })).toEqual(['price']);
    expect(await errors(UpdateMenuItemDto, { name: null })).toEqual(['name']);
    expect(await errors(UpdateMenuItemDto, { name: '  ' })).toEqual(['name']);
    expect(await errors(UpdateMenuItemDto, { categoryId: null })).toEqual([
      'categoryId',
    ]);
    expect(await errors(UpdateMenuItemDto, { isAvailable: null })).toEqual([
      'isAvailable',
    ]);
    expect(await errors(UpdateMenuItemDto, { price: Number.NaN })).toEqual([
      'price',
    ]);
  });

  it('accepts null for every optional field', async () => {
    const body = Object.fromEntries(
      [
        'description',
        'image',
        'isVegetarian',
        'isVegan',
        'isGlutenFree',
        'requiresKitchen',
        'isCombo',
        'comboComponents',
        'preparationTime',
        'modifiers',
        'modifierGroupIds',
        'taxCode',
        'taxCategory',
        'customTaxRate',
        'ingredients',
        'barcode',
        'barcodeFormat',
        'durationMinutes',
        'bufferBeforeMinutes',
        'bufferAfterMinutes',
        'eligibleStaffIds',
        'requiresResource',
        'eligibleResourceIds',
      ].map((k) => [k, null]),
    );
    expect(await errors(UpdateMenuItemDto, body)).toEqual([]);
  });
});

describe('bulk and list DTOs', () => {
  it('BulkUpdatePricesDto: 1-500 rows of valid money', async () => {
    expect(
      await errors(BulkUpdatePricesDto, {
        updates: [{ itemId: 'a', newPrice: 99.5 }],
      }),
    ).toEqual([]);
    expect(await errors(BulkUpdatePricesDto, { updates: [] })).toEqual([
      'updates',
    ]);
    expect(
      await errors(BulkUpdatePricesDto, {
        updates: [{ itemId: 'a', newPrice: null }],
      }),
    ).toEqual(['updates']);
    expect(
      await errors(BulkUpdatePricesDto, {
        updates: [{ itemId: 'a', newPrice: 1.234 }],
      }),
    ).toEqual(['updates']);
  });

  it('BulkAvailabilityDto: non-empty unique ids and a boolean', async () => {
    expect(
      await errors(BulkAvailabilityDto, { itemIds: ['a'], isAvailable: false }),
    ).toEqual([]);
    expect(
      await errors(BulkAvailabilityDto, { itemIds: [], isAvailable: false }),
    ).toEqual(['itemIds']);
    expect(
      await errors(BulkAvailabilityDto, {
        itemIds: ['a', 'a'],
        isAvailable: 1,
      }),
    ).toEqual(['itemIds', 'isAvailable']);
  });

  it('ListMenuItemsQueryDto parses query strings', async () => {
    const dto = plainToInstance(ListMenuItemsQueryDto, {
      q: ' paneer ',
      isAvailable: 'false',
      page: '2',
      limit: '25',
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto).toMatchObject({
      q: 'paneer',
      isAvailable: false,
      page: 2,
      limit: 25,
    });
    expect(await errors(ListMenuItemsQueryDto, { limit: '500' })).toEqual([
      'limit',
    ]);
    expect(await errors(ListMenuItemsQueryDto, { page: '0' })).toEqual([
      'page',
    ]);
  });
});

describe('category, modifier group and layout DTOs', () => {
  it('UpdateCategoryDto: blank name refused, null description allowed', async () => {
    expect(await errors(UpdateCategoryDto, { name: ' ' })).toEqual(['name']);
    expect(await errors(UpdateCategoryDto, { description: null })).toEqual([]);
  });

  it('ReorderCategoriesDto: non-empty, unique', async () => {
    expect(await errors(ReorderCategoriesDto, { categoryIds: [] })).toEqual([
      'categoryIds',
    ]);
    expect(
      await errors(ReorderCategoriesDto, { categoryIds: ['a', 'a'] }),
    ).toEqual(['categoryIds']);
  });

  it('UpdateModifierGroupDto: blank name and null options refused', async () => {
    expect(await errors(UpdateModifierGroupDto, { name: '' })).toEqual([
      'name',
    ]);
    expect(await errors(UpdateModifierGroupDto, { options: null })).toEqual([
      'options',
    ]);
    expect(
      await errors(UpdateModifierGroupDto, { maxSelections: null }),
    ).toEqual([]);
  });

  it('SavePOSLayoutDto: tabs are validated', async () => {
    expect(
      await errors(SavePOSLayoutDto, {
        tabs: [{ id: 't', type: 'category', referenceId: 'c', sortOrder: 1 }],
      }),
    ).toEqual([]);
    expect(
      await errors(SavePOSLayoutDto, {
        tabs: [{ id: 't', type: 'shelf', referenceId: 'c', sortOrder: 1 }],
      }),
    ).toEqual(['tabs']);
  });
});

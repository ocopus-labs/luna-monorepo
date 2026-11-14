import { sizesMissingBase } from '@ocopus/domain';
import * as z from 'zod';
import { moneyIssue } from './money-issue';

/**
 * Catalog form schemas (PRD 08 CAT-FR-10, -30, -34; GAPS-41). One schema per
 * DTO, used by create **and** edit, so an edit can never save what a create
 * would refuse (a blank name, a blank or `NaN` price).
 *
 * The schemas validate the editor's draft, where money is a decimal string
 * exactly as typed (`'120'`, `'120.50'`). A price never passes through a float
 * on its way here; the request builders in `@ocopus/client-core` convert the
 * validated string once, at the boundary, because the API DTO types price as a
 * JSON number. Limits mirror the API DTOs (`menu-item.dto.ts`,
 * `category.dto.ts`, `modifier-group.dto.ts`).
 */

export const CATALOG_LIMITS = {
  itemName: 100,
  itemDescription: 500,
  categoryName: 50,
  categoryDescription: 200,
  groupName: 100,
  optionName: 100,
  taxCode: 20,
  taxCategory: 50,
  barcode: 100,
  /** RX-13: item SKU and style code (the API's limits). */
  sku: 64,
  styleCode: 40,
  /** Minutes; the kitchen never needs a whole day for one dish. */
  preparationTime: 1440,
  /** Options per modifier list or group (the API allows 100). */
  options: 100,
  /** Linked modifier groups per item. */
  linkedGroups: 50,
  /** The largest price the API stores. */
  maxPrice: '9999999.99',
} as const;

const DECIMAL = /^\d+(?:\.\d+)?$/;

/**
 * A money amount typed into a `MoneyInput`: a non-negative decimal string
 * with at most the currency's minor digits (2 for INR; 0 for JPY, since the
 * code stays currency-generic). Blank is refused unless `optional`. A minus
 * is refused with its own message (CQ-1: the field keeps what was typed).
 */
export function moneyString(
  options: { minorDigits?: number; optional?: boolean; label?: string } = {},
) {
  const digits = options.minorDigits ?? 2;
  const label = options.label ?? 'a price';
  return z
    .string()
    .trim()
    .superRefine((value, ctx) => {
      const message =
        value === ''
          ? options.optional
            ? null
            : `Enter ${label}.`
          : moneyIssue({ value, digits });
      if (message) ctx.addIssue({ code: 'custom', message });
    });
}

/** A whole number typed as text; blank allowed when optional. */
function wholeString(min: number, max: number, message: string) {
  return z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max), {
      message,
    });
}

/** A percentage 0–100 with up to 2 decimal places, typed as text. */
const percentString = z
  .string()
  .trim()
  .refine(
    (v) => v === '' || (/^\d+(?:\.\d{1,2})?$/.test(v) && Number(v) >= 0 && Number(v) <= 100),
    { message: 'Enter a rate from 0 to 100.' },
  );

const name = (max: number, what: string) =>
  z
    .string()
    .trim()
    .min(1, `Enter ${what}.`)
    .max(max, `Keep ${what} to ${max} characters.`);

// ── Names in other languages (i18n PR 4) ───────────────────────────────

/** A translated name or description: optional (blank = the stored English shows), capped. */
const translated = (max: number, what: string) =>
  z.string().trim().max(max, `Keep ${what} to ${max} characters.`);

/** `{ hi: { name, description }, mr: { … } }` on items and categories; blanks are fine. */
export const menuTextTranslationsDraftSchema = (nameMax: number, descriptionMax: number) =>
  z
    .object({
      hi: z.object({ name: translated(nameMax, 'the name'), description: translated(descriptionMax, 'the description') }),
      mr: z.object({ name: translated(nameMax, 'the name'), description: translated(descriptionMax, 'the description') }),
    })
    .partial();
export type MenuTextTranslationsDraft = z.input<ReturnType<typeof menuTextTranslationsDraftSchema>>;

/** `{ hi, mr }` names on modifier groups and options. */
export const menuNameTranslationsDraftSchema = z
  .object({
    hi: translated(CATALOG_LIMITS.optionName, 'the name'),
    mr: translated(CATALOG_LIMITS.optionName, 'the name'),
  })
  .partial();
export type MenuNameTranslationsDraft = z.input<typeof menuNameTranslationsDraftSchema>;

// ── Item modifiers (per item) ───────────────────────────────────────────

export const optionDraftSchema = z.object({
  /** Present for an option the server already knows; never minted client-side (CAT-FR-15). */
  id: z.string().min(1).optional(),
  name: name(CATALOG_LIMITS.optionName, 'an option name'),
  price: moneyString({ label: 'a price (0 for free)' }),
  isDefault: z.boolean(),
  /** i18n PR 4: the option's name in Hindi / Marathi. */
  translations: menuNameTranslationsDraftSchema.optional(),
});
export type OptionDraft = z.input<typeof optionDraftSchema>;

const optionList = z
  .array(optionDraftSchema)
  .max(CATALOG_LIMITS.options, `Keep it to ${CATALOG_LIMITS.options} options.`)
  .superRefine((options, ctx) => {
    const seen = new Set<string>();
    options.forEach((o, i) => {
      const key = o.name.trim().toLowerCase();
      if (key && seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: [i, 'name'], message: 'This option is listed twice.' });
      }
      seen.add(key);
    });
    if (options.filter((o) => o.isDefault).length > 1) {
      ctx.addIssue({ code: 'custom', message: 'Choose at most one default.' });
    }
  });

/**
 * CQ-1: sizes are extras on top of the item's price, so one size must have
 * an extra of 0 (the API's `MENU_SIZE_BASE_MISSING`). Checked once every
 * price is a valid amount; a bad price shows its own error first.
 */
const sizeList = optionList.superRefine((sizes, ctx) => {
  if (!sizes.every((o) => DECIMAL.test(o.price.trim()))) return;
  if (sizesMissingBase(sizes)) {
    ctx.addIssue({
      code: 'custom',
      message:
        "One size needs an extra price of 0: the item's price is that size's price. Or turn on Price for each size.",
    });
  }
});

export const itemModifiersDraftSchema = z.object({
  sizes: sizeList,
  spiceLevels: optionList,
  addOns: optionList,
  removals: z.array(z.string().trim().min(1).max(CATALOG_LIMITS.optionName)).max(50),
});
export type ItemModifiersDraft = z.input<typeof itemModifiersDraftSchema>;

// ── Item ────────────────────────────────────────────────────────────────

/** How the item is marked on the menu (Indian veg / non-veg symbol). */
export const FOOD_TYPES = ['veg', 'non_veg', 'unmarked'] as const;
export type FoodType = (typeof FOOD_TYPES)[number];

/**
 * Ready to serve (no kitchen), per item: inherit the category's setting, or
 * override it (`ready` = skips the kitchen, `prep` = needs the kitchen).
 * Mirrors `@ocopus/domain` `KitchenOverride`.
 */
export const KITCHEN_OVERRIDES = ['inherit', 'ready', 'prep'] as const;

export const comboComponentDraftSchema = z.object({
  menuItemId: z.string().min(1),
  name: z.string(),
  quantity: wholeString(1, 99, 'Enter a quantity from 1 to 99.'),
  /** The component no longer exists in the catalog (CAT-FR-21). */
  deleted: z.boolean().optional(),
});

export function menuItemDraftSchema(options: { minorDigits?: number; itemId?: string } = {}) {
  return z
    .object({
      name: name(CATALOG_LIMITS.itemName, 'a name'),
      description: z
        .string()
        .trim()
        .max(CATALOG_LIMITS.itemDescription, 'Keep the description to 500 characters.'),
      categoryId: z.string().min(1, 'Choose a category.'),
      price: moneyString({ minorDigits: options.minorDigits }),
      foodType: z.enum(FOOD_TYPES),
      isVegan: z.boolean(),
      isGlutenFree: z.boolean(),
      isAvailable: z.boolean(),
      kitchen: z.enum(KITCHEN_OVERRIDES),
      preparationTime: wholeString(
        0,
        CATALOG_LIMITS.preparationTime,
        'Enter minutes from 0 to 1440.',
      ),
      image: z.url({ protocol: /^https$/, message: 'Upload the image again.' }).nullable(),
      /** Who to credit for a photo from a public product database; absent = not edited here. */
      imageCredit: z.string().trim().max(200).nullable().optional(),
      taxCode: z
        .string()
        .trim()
        .refine((v) => v === '' || /^\d{4,8}$/.test(v), {
          message: 'HSN/SAC codes are 4 to 8 digits.',
        }),
      taxCategory: z.string().trim().max(CATALOG_LIMITS.taxCategory),
      customTaxRate: percentString,
      barcode: z
        .string()
        .trim()
        .max(CATALOG_LIMITS.barcode, 'Keep the barcode to 100 characters.')
        .refine((v) => v === '' || /^[\x21-\x7E]+$/.test(v), {
          message: 'Barcodes use letters, digits and symbols, without spaces.',
        }),
      /** RX-13: the item's own SKU (retail); absent = not edited here. */
      sku: z
        .string()
        .trim()
        .max(CATALOG_LIMITS.sku, 'Keep the SKU to 64 characters.')
        .refine((v) => v === '' || /^[!-~]+$/.test(v), {
          message: 'SKUs use letters, digits and symbols, without spaces.',
        })
        .optional(),
      /** RX-13: the style code a style's variants share (`DJ-24`). */
      styleCode: z
        .string()
        .trim()
        .max(CATALOG_LIMITS.styleCode, 'Keep the style code to 40 characters.')
        .optional(),
      isCombo: z.boolean(),
      comboComponents: z.array(comboComponentDraftSchema),
      modifiers: itemModifiersDraftSchema,
      modifierGroupIds: z
        .array(z.string().min(1))
        .max(CATALOG_LIMITS.linkedGroups, 'Link at most 50 groups.'),
      /** i18n PR 4: the name and description in Hindi / Marathi. */
      translations: menuTextTranslationsDraftSchema(
        CATALOG_LIMITS.itemName,
        CATALOG_LIMITS.itemDescription,
      ).optional(),
    })
    .superRefine((item, ctx) => {
      if (!item.isCombo) return;
      if (item.comboComponents.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['comboComponents'],
          message: 'Add at least one item to the combo.',
        });
      }
      item.comboComponents.forEach((c, i) => {
        if (options.itemId && c.menuItemId === options.itemId) {
          ctx.addIssue({
            code: 'custom',
            path: ['comboComponents', i, 'menuItemId'],
            message: "A combo can't contain itself.",
          });
        }
        if (c.deleted) {
          ctx.addIssue({
            code: 'custom',
            path: ['comboComponents', i, 'menuItemId'],
            message: 'This item was deleted. Remove it to save.',
          });
        }
      });
    });
}
export type MenuItemDraft = z.input<ReturnType<typeof menuItemDraftSchema>>;

// ── Category ────────────────────────────────────────────────────────────

export const categoryDraftSchema = z.object({
  name: name(CATALOG_LIMITS.categoryName, 'a name'),
  description: z
    .string()
    .trim()
    .max(CATALOG_LIMITS.categoryDescription, 'Keep the description to 200 characters.'),
  isActive: z.boolean(),
  requiresKitchen: z.boolean(),
  /** i18n PR 4: the name and description in Hindi / Marathi. */
  translations: menuTextTranslationsDraftSchema(
    CATALOG_LIMITS.categoryName,
    CATALOG_LIMITS.categoryDescription,
  ).optional(),
});
export type CategoryDraft = z.input<typeof categoryDraftSchema>;

// ── Modifier group (library) ────────────────────────────────────────────

export const modifierGroupDraftSchema = z
  .object({
    name: name(CATALOG_LIMITS.groupName, 'a name'),
    required: z.boolean(),
    multiSelect: z.boolean(),
    minSelections: wholeString(0, CATALOG_LIMITS.options, 'Enter a whole number.'),
    maxSelections: wholeString(0, CATALOG_LIMITS.options, 'Enter a whole number.'),
    options: z
      .array(optionDraftSchema)
      .min(1, 'Add at least one option.')
      .max(CATALOG_LIMITS.options),
    /** i18n PR 4: the group's name in Hindi / Marathi. */
    translations: menuNameTranslationsDraftSchema.optional(),
  })
  .superRefine((g, ctx) => {
    const count = g.options.length;
    const min = g.minSelections.trim() === '' ? 0 : Number(g.minSelections);
    const max = g.maxSelections.trim() === '' ? null : Number(g.maxSelections);
    if (g.multiSelect) {
      if (max !== null && max > count) {
        ctx.addIssue({
          code: 'custom',
          path: ['maxSelections'],
          message: `There ${count === 1 ? 'is' : 'are'} only ${count} option${count === 1 ? '' : 's'}.`,
        });
      }
      if (max !== null && max < 1) {
        ctx.addIssue({ code: 'custom', path: ['maxSelections'], message: 'Allow at least 1.' });
      }
      if (min > (max ?? count)) {
        ctx.addIssue({
          code: 'custom',
          path: ['minSelections'],
          message:
            max !== null && max < count
              ? "The minimum can't be more than the maximum."
              : `There ${count === 1 ? 'is' : 'are'} only ${count} option${count === 1 ? '' : 's'}.`,
        });
      }
      if (g.required && min < 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['minSelections'],
          message: 'A required group needs a minimum of at least 1.',
        });
      }
    } else if (g.options.filter((o) => o.isDefault).length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'A pick-one group can have one default.',
      });
    }
    const seen = new Set<string>();
    g.options.forEach((o, i) => {
      const key = o.name.trim().toLowerCase();
      if (key && seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['options', i, 'name'],
          message: 'This option is listed twice.',
        });
      }
      seen.add(key);
    });
  });
export type ModifierGroupDraft = z.input<typeof modifierGroupDraftSchema>;

/** The first message per field path (`'price'`, `'options.2.name'`), for the form. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_form';
    out[key] ??= issue.message;
  }
  return out;
}

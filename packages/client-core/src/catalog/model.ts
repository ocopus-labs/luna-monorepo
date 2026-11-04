/**
 * Catalog view models (PRD 08 §6). The menu API stores the catalog as one
 * JSON document and its responses aren't typed in the contract yet
 * (`content?: never`), so every response goes through a parser here. When
 * the catalog API batch (`feat/catalog-api`) types them, these parsers become
 * thin adapters over the generated types; screens only ever see these shapes.
 *
 * Money stays a decimal string (`'240.00'`), never a float the UI could do
 * arithmetic on (PRD 00 §12).
 */

import {
  menuNameTranslations,
  normaliseMenuTranslations,
  type MenuNameTranslations,
  type MenuTextTranslations,
} from '@ocopus/domain/browser';

export interface CatalogOption {
  readonly id: string;
  readonly name: string;
  /** Decimal string, e.g. `'20.00'`. */
  readonly price: string;
  readonly isDefault: boolean;
  readonly sortOrder: number;
  /** `false` = the option is off right now (the POS can't sell it). Absent = available. */
  readonly isAvailable?: boolean;
  /** i18n PR 4: the option's name in Hindi / Marathi. Absent = none. */
  readonly translations?: MenuNameTranslations;
}

export interface CatalogItemModifiers {
  readonly sizes: readonly CatalogOption[];
  readonly spiceLevels: readonly CatalogOption[];
  readonly addOns: readonly CatalogOption[];
  readonly removals: readonly string[];
}

export interface ComboComponent {
  readonly menuItemId: string;
  readonly name: string;
  readonly quantity: number;
}

/** CAT-9: one axis of an item's variants. */
export interface CatalogVariantAxis {
  readonly key: string;
  readonly label: string;
}

/** CAT-9: a variant (SKU) of an item; money as decimal strings like `price`. */
export interface CatalogVariant {
  readonly id: string;
  readonly values: Readonly<Record<string, string>>;
  readonly sku: string | null;
  readonly barcode: string | null;
  readonly barcodeFormat: string | null;
  /** `null` = the item's price. */
  readonly price: string | null;
  /** `null` = the item's MRP. */
  readonly mrp: string | null;
  readonly isAvailable: boolean;
  readonly sortOrder: number;
  readonly version?: number;
}

export interface CatalogItem {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** i18n PR 4: the name and description in Hindi / Marathi. Absent = none. */
  readonly translations?: MenuTextTranslations;
  readonly price: string;
  readonly image: string | null;
  /** Who to credit for the photo ("Open Food Facts contributors, CC BY-SA"); null = our own. */
  readonly imageCredit?: string | null;
  readonly categoryId: string;
  readonly isAvailable: boolean;
  /** `true` veg, `false` non-veg, `null` not marked. */
  readonly isVegetarian: boolean | null;
  readonly isVegan: boolean;
  readonly isGlutenFree: boolean;
  readonly isCombo: boolean;
  readonly comboComponents: readonly ComboComponent[];
  readonly preparationTime: number | null;
  /**
   * The item's own kitchen setting: `false` = ready to serve, `true` = needs
   * the kitchen, `null` = the category's.
   */
  readonly requiresKitchen: boolean | null;
  readonly sortOrder: number;
  readonly modifiers: CatalogItemModifiers;
  /** Linked library groups, in order (BE-43). Empty until the API returns them. */
  readonly modifierGroupIds: readonly string[];
  readonly taxCode: string | null;
  readonly taxCategory: string | null;
  readonly customTaxRate: number | null;
  readonly barcode: string | null;
  readonly barcodeFormat: string | null;
  readonly foodCost: string | null;
  /** TAX-2: per-unit MRP; `null` = none. */
  readonly mrp: string | null;
  readonly sku: string | null;
  /** RX-19: the style code a shop searches by (`DJ-24`); absent/null = none. */
  readonly styleCode?: string | null;
  /** CAT-9: the variant axes, in order; empty = no variants. */
  readonly variantAxes: readonly CatalogVariantAxis[];
  /** CAT-9: the item's variants; non-empty = sold only by variant. */
  readonly variants: readonly CatalogVariant[];
  readonly updatedAt: string | null;
  /**
   * CAT-3: the row's optimistic-concurrency version (send it back as
   * `expectedVersion`). Absent from servers before CAT-3.
   */
  readonly version?: number;
}

export interface CatalogItemPage {
  readonly items: readonly CatalogItem[];
  readonly total: number;
}

export interface CatalogCategory {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** i18n PR 4: the name and description in Hindi / Marathi. Absent = none. */
  readonly translations?: MenuTextTranslations;
  readonly image: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly requiresKitchen: boolean;
  /** Items in the category when the API says (not yet); `null` = unknown. */
  readonly itemCount: number | null;
  /**
   * CAT-3: the row's optimistic-concurrency version (send it back as
   * `expectedVersion`). Absent from servers before CAT-3.
   */
  readonly version?: number;
}

export interface ModifierGroup {
  readonly id: string;
  readonly name: string;
  /** i18n PR 4: the group's name in Hindi / Marathi. Absent = none. */
  readonly translations?: MenuNameTranslations;
  readonly required: boolean;
  readonly multiSelect: boolean;
  readonly minSelections: number;
  /** `null` = no maximum. */
  readonly maxSelections: number | null;
  readonly options: readonly CatalogOption[];
  readonly sortOrder: number;
  /**
   * CAT-3: the row's optimistic-concurrency version (send it back as
   * `expectedVersion`). Absent from servers before CAT-3.
   */
  readonly version?: number;
}

export interface QuickGroup {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
  readonly isActive: boolean;
  readonly itemIds: readonly string[];
  readonly sortOrder: number;
  /**
   * CAT-3: the row's optimistic-concurrency version (send it back as
   * `expectedVersion`). Absent from servers before CAT-3.
   */
  readonly version?: number;
}

export type PosTabType = 'category' | 'group';

export interface PosTab {
  readonly id: string;
  readonly type: PosTabType;
  readonly referenceId: string;
  readonly sortOrder: number;
}

// ── parsing helpers ─────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const textTranslations = (v: unknown): { translations?: MenuTextTranslations } => {
  const t = normaliseMenuTranslations(v, { description: true });
  return t ? { translations: t } : {};
};
const nameTranslations = (v: unknown): { translations?: MenuNameTranslations } => {
  const t = menuNameTranslations(v);
  return t ? { translations: t } : {};
};
const list = (raw: unknown, key: string): unknown[] => {
  if (Array.isArray(raw)) return raw;
  return isRecord(raw) && Array.isArray(raw[key]) ? (raw[key] as unknown[]) : [];
};

/**
 * A JSON money value as a decimal string with the currency's minor digits
 * (`240` → `'240.00'`). The API sends JSON numbers that were typed as
 * decimals; `toFixed` on such a number is exact at 2 digits.
 */
export function moneyFromApi(v: unknown, minorDigits = 2): string | null {
  if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(minorDigits) : null;
  }
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(minorDigits) : null;
}

function parseOption(raw: unknown, index: number): CatalogOption | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  return {
    id: raw.id,
    name: str(raw.name),
    price: moneyFromApi(raw.price) ?? '0.00',
    isDefault: bool(raw.isDefault),
    sortOrder: num(raw.sortOrder, index),
    ...(raw.isAvailable === false ? { isAvailable: false } : {}),
    ...nameTranslations(raw.translations),
  };
}

const options = (v: unknown): CatalogOption[] =>
  (Array.isArray(v) ? v : [])
    .map(parseOption)
    .filter((o): o is CatalogOption => o !== null)
    .sort((a, b) => a.sortOrder - b.sortOrder);

/** CAT-3: `{ version }` when the server sent a positive integer, else `{}`. */
const versionOf = (r: Record<string, unknown>): { version?: number } =>
  typeof r.version === 'number' && Number.isInteger(r.version) && r.version > 0
    ? { version: r.version }
    : {};

export function parseCatalogItem(raw: unknown): CatalogItem {
  const r = isRecord(raw) && isRecord(raw.item) ? raw.item : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Menu item: missing id');
  const m = isRecord(r.modifiers) ? r.modifiers : {};
  return {
    id: r.id,
    name: str(r.name),
    description: strOrNull(r.description),
    ...textTranslations(r.translations),
    price: moneyFromApi(r.price) ?? '0.00',
    image: strOrNull(r.image),
    imageCredit: strOrNull(r.imageCredit),
    categoryId: str(r.categoryId),
    isAvailable: bool(r.isAvailable, true),
    isVegetarian: typeof r.isVegetarian === 'boolean' ? r.isVegetarian : null,
    isVegan: bool(r.isVegan),
    isGlutenFree: bool(r.isGlutenFree),
    isCombo: bool(r.isCombo),
    comboComponents: (Array.isArray(r.comboComponents) ? r.comboComponents : []).flatMap((c) =>
      isRecord(c) && typeof c.menuItemId === 'string'
        ? [{ menuItemId: c.menuItemId, name: str(c.name), quantity: num(c.quantity, 1) }]
        : [],
    ),
    preparationTime: numOrNull(r.preparationTime),
    requiresKitchen: typeof r.requiresKitchen === 'boolean' ? r.requiresKitchen : null,
    sortOrder: num(r.sortOrder),
    modifiers: {
      sizes: options(m.sizes),
      spiceLevels: options(m.spiceLevels),
      addOns: options(m.addOns),
      removals: strings(m.removals),
    },
    modifierGroupIds: strings(r.modifierGroupIds),
    taxCode: strOrNull(r.taxCode),
    taxCategory: strOrNull(r.taxCategory),
    customTaxRate: numOrNull(r.customTaxRate),
    barcode: strOrNull(r.barcode),
    barcodeFormat: strOrNull(r.barcodeFormat),
    foodCost: moneyFromApi(r.foodCost),
    mrp: moneyFromApi(r.mrp),
    sku: strOrNull(r.sku),
    styleCode: strOrNull(r.styleCode),
    variantAxes: (Array.isArray(r.variantAxes) ? r.variantAxes : []).flatMap((a) =>
      isRecord(a) && typeof a.key === 'string'
        ? [{ key: a.key, label: typeof a.label === 'string' ? a.label : a.key }]
        : [],
    ),
    variants: (Array.isArray(r.variants) ? r.variants : []).flatMap((v): CatalogVariant[] => {
      if (!isRecord(v) || typeof v.id !== 'string') return [];
      const values: Record<string, string> = {};
      if (isRecord(v.values)) {
        for (const [k, x] of Object.entries(v.values)) if (typeof x === 'string') values[k] = x;
      }
      return [
        {
          id: v.id,
          values,
          sku: strOrNull(v.sku),
          barcode: strOrNull(v.barcode),
          barcodeFormat: strOrNull(v.barcodeFormat),
          price: moneyFromApi(v.price),
          mrp: moneyFromApi(v.mrp),
          isAvailable: bool(v.isAvailable, true),
          sortOrder: num(v.sortOrder),
          ...versionOf(v),
        },
      ];
    }),
    updatedAt: strOrNull(r.updatedAt),
    ...versionOf(r),
  };
}

/** `{ items, total }` from `GET items` (paged). */
export function parseCatalogItemPage(raw: unknown): CatalogItemPage {
  const items = list(raw, 'items').flatMap((i) => {
    try {
      return [parseCatalogItem(i)];
    } catch {
      return [];
    }
  });
  const total = isRecord(raw) ? num(raw.total, items.length) : items.length;
  return { items, total };
}

export function parseCatalogItems(raw: unknown): CatalogItem[] {
  return parseCatalogItemPage(raw).items as CatalogItem[];
}

export function parseCatalogCategory(raw: unknown): CatalogCategory {
  const r = isRecord(raw) && isRecord(raw.category) ? raw.category : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Category: missing id');
  return {
    id: r.id,
    name: str(r.name),
    description: strOrNull(r.description),
    ...textTranslations(r.translations),
    image: strOrNull(r.image),
    sortOrder: num(r.sortOrder),
    isActive: bool(r.isActive, true),
    requiresKitchen: bool(r.requiresKitchen, true),
    itemCount: numOrNull(r.itemCount),
    ...versionOf(r),
  };
}

export function parseCatalogCategories(raw: unknown): CatalogCategory[] {
  return list(raw, 'categories')
    .flatMap((c) => {
      try {
        return [parseCatalogCategory(c)];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function parseModifierGroup(raw: unknown): ModifierGroup {
  const r = isRecord(raw) && isRecord(raw.modifierGroup) ? raw.modifierGroup : raw;
  if (!isRecord(r) || typeof r.id !== 'string') throw new TypeError('Modifier group: missing id');
  return {
    id: r.id,
    name: str(r.name),
    ...nameTranslations(r.translations),
    required: bool(r.required),
    multiSelect: bool(r.multiSelect),
    minSelections: num(r.minSelections),
    maxSelections: numOrNull(r.maxSelections),
    options: options(r.options),
    sortOrder: num(r.sortOrder),
    ...versionOf(r),
  };
}

export function parseModifierGroups(raw: unknown): ModifierGroup[] {
  return list(raw, 'modifierGroups')
    .flatMap((g) => {
      try {
        return [parseModifierGroup(g)];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function parseQuickGroups(raw: unknown): QuickGroup[] {
  return list(raw, 'groups')
    .flatMap((g) =>
      isRecord(g) && typeof g.id === 'string'
        ? [
            {
              id: g.id,
              name: str(g.name),
              color: strOrNull(g.color),
              isActive: bool(g.isActive, true),
              itemIds: strings(g.itemIds),
              sortOrder: num(g.sortOrder),
              ...versionOf(g),
            },
          ]
        : [],
    )
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function parsePosLayout(raw: unknown): PosTab[] {
  const r = isRecord(raw) && isRecord(raw.layout) ? raw.layout : raw;
  return list(r, 'tabs')
    .flatMap((t): PosTab[] =>
      isRecord(t) &&
      typeof t.id === 'string' &&
      typeof t.referenceId === 'string' &&
      (t.type === 'category' || t.type === 'group')
        ? [
            {
              id: t.id,
              type: t.type as PosTabType,
              referenceId: t.referenceId,
              sortOrder: num(t.sortOrder),
            },
          ]
        : [],
    )
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

import type { Schema } from '@ocopus/contract';
import { kitchenOverrideOf, requiresKitchenOf } from '@ocopus/domain/browser';
import type {
  CategoryDraft,
  FoodType,
  MenuItemDraft,
  MenuNameTranslationsDraft,
  MenuTextTranslationsDraft,
  ModifierGroupDraft,
  OptionDraft,
} from '@ocopus/validation';
import type { MenuNameTranslations, MenuTextTranslations } from '@ocopus/domain/browser';
import { fromMinorUnits, toMinorUnits } from '../format/money';
import type {
  CatalogCategory,
  CatalogItem,
  CatalogOption,
  ModifierGroup,
} from './model';

/**
 * Request builders for catalog writes (PRD 08 CAT-FR-10..15, -25). Drafts are
 * validated by the shared schemas in `@ocopus/validation` first; these only
 * shape the body:
 *
 * - **create** sends every field the editor holds a value for;
 * - **edit** sends a diff: untouched fields are absent, a cleared optional
 *   field is `null` (CAT-FR-12);
 * - option ids are never minted here: an existing option keeps its id, a new
 *   one goes without and the server assigns it (CAT-FR-15/16).
 */

/** A PATCH body: every optional key may also be `null` to clear it. */
export type Patch<T> = { -readonly [K in keyof T]?: T[K] | null };

export type CreateMenuItemRequest = Schema<'CreateMenuItemDto'>;
export type UpdateMenuItemRequest = Schema<'UpdateMenuItemDto'>;
export type CategoryRequest = Schema<'CreateCategoryDto'>;
export type ModifierGroupRequest = Schema<'CreateModifierGroupDto'>;

// ── Drafts from server data ─────────────────────────────────────────────

// ── Names in other languages (i18n PR 4) ───────────────────────────────

type TextTranslationsBody = {
  hi?: { name: string; description?: string };
  mr?: { name: string; description?: string };
};
type NameTranslationsBody = { hi?: { name: string }; mr?: { name: string } };

/** The editor's fields for a name and description in Hindi and Marathi (blank = none). */
export function textTranslationsDraft(t: MenuTextTranslations | undefined) {
  return {
    hi: { name: t?.hi?.name ?? '', description: t?.hi?.description ?? '' },
    mr: { name: t?.mr?.name ?? '', description: t?.mr?.description ?? '' },
  };
}

export function nameTranslationsDraft(t: MenuNameTranslations | undefined) {
  return { hi: t?.hi?.name ?? '', mr: t?.mr?.name ?? '' };
}

/** The request's `translations`: only languages with a name; `undefined` when none. */
export function textTranslationsBody(
  d: MenuTextTranslationsDraft | undefined,
): TextTranslationsBody | undefined {
  const out: TextTranslationsBody = {};
  for (const locale of ['hi', 'mr'] as const) {
    const name = d?.[locale]?.name?.trim() ?? '';
    const description = d?.[locale]?.description?.trim() ?? '';
    if (name) out[locale] = description ? { name, description } : { name };
  }
  return Object.keys(out).length ? out : undefined;
}

export function nameTranslationsBody(
  d: MenuNameTranslationsDraft | undefined,
): NameTranslationsBody | undefined {
  const out: NameTranslationsBody = {};
  for (const locale of ['hi', 'mr'] as const) {
    const name = d?.[locale]?.trim() ?? '';
    if (name) out[locale] = { name };
  }
  return Object.keys(out).length ? out : undefined;
}

const optionDraft = (o: CatalogOption): OptionDraft => ({
  id: o.id,
  name: o.name,
  price: o.price,
  isDefault: o.isDefault,
  translations: nameTranslationsDraft(o.translations),
});

function foodType(isVegetarian: boolean | null): FoodType {
  return isVegetarian === true ? 'veg' : isVegetarian === false ? 'non_veg' : 'unmarked';
}

export function emptyItemDraft(categoryId = ''): MenuItemDraft {
  return {
    name: '',
    description: '',
    categoryId,
    price: '',
    foodType: 'unmarked',
    isVegan: false,
    isGlutenFree: false,
    isAvailable: true,
    kitchen: 'inherit',
    preparationTime: '',
    image: null,
    imageCredit: null,
    taxCode: '',
    taxCategory: '',
    customTaxRate: '',
    barcode: '',
    sku: '',
    styleCode: '',
    isCombo: false,
    comboComponents: [],
    modifiers: { sizes: [], spiceLevels: [], addOns: [], removals: [] },
    modifierGroupIds: [],
    translations: textTranslationsDraft(undefined),
  };
}

/**
 * The editor's draft for an item. `knownItemIds` marks combo components that
 * no longer exist (CAT-FR-21); pass `null` when the list isn't loaded.
 */
export function itemDraft(
  item: CatalogItem,
  knownItemIds: ReadonlySet<string> | null = null,
): MenuItemDraft {
  return {
    name: item.name,
    description: item.description ?? '',
    categoryId: item.categoryId,
    price: item.price,
    foodType: foodType(item.isVegetarian),
    isVegan: item.isVegan,
    isGlutenFree: item.isGlutenFree,
    isAvailable: item.isAvailable,
    kitchen: kitchenOverrideOf(item.requiresKitchen),
    preparationTime: item.preparationTime === null ? '' : String(item.preparationTime),
    image: item.image,
    imageCredit: item.imageCredit ?? null,
    taxCode: item.taxCode ?? '',
    taxCategory: item.taxCategory ?? '',
    customTaxRate: item.customTaxRate === null ? '' : String(item.customTaxRate),
    barcode: item.barcode ?? '',
    sku: item.sku ?? '',
    styleCode: item.styleCode ?? '',
    isCombo: item.isCombo,
    comboComponents: item.comboComponents.map((c) => ({
      menuItemId: c.menuItemId,
      name: c.name,
      quantity: String(c.quantity),
      ...(knownItemIds && !knownItemIds.has(c.menuItemId) ? { deleted: true } : {}),
    })),
    modifiers: {
      sizes: item.modifiers.sizes.map(optionDraft),
      spiceLevels: item.modifiers.spiceLevels.map(optionDraft),
      addOns: item.modifiers.addOns.map(optionDraft),
      removals: [...item.modifiers.removals],
    },
    modifierGroupIds: [...item.modifierGroupIds],
    translations: textTranslationsDraft(item.translations),
  };
}

/** Duplicate (CAT-FR-14): everything but the id, " (Copy)", no barcode, new option ids. */
export function duplicateDraft(item: CatalogItem): MenuItemDraft {
  const draft = itemDraft(item);
  const fresh = (o: OptionDraft): OptionDraft => ({
    name: o.name,
    price: o.price,
    isDefault: o.isDefault,
    ...(o.translations && { translations: { ...o.translations } }),
  });
  return {
    ...draft,
    name: `${item.name} (Copy)`.slice(0, 100),
    barcode: '',
    sku: '',
    modifiers: {
      sizes: draft.modifiers.sizes.map(fresh),
      spiceLevels: draft.modifiers.spiceLevels.map(fresh),
      addOns: draft.modifiers.addOns.map(fresh),
      removals: [...draft.modifiers.removals],
    },
  };
}

/**
 * The category editor's draft. A new category's kitchen setting starts from
 * `defaults.requiresKitchen` (the business type's default, CAT-3: food
 * businesses true, others false; `requiresKitchenByDefault`), else true.
 */
export function categoryDraft(
  category: CatalogCategory | null,
  defaults: { requiresKitchen?: boolean } = {},
): CategoryDraft {
  return {
    name: category?.name ?? '',
    description: category?.description ?? '',
    isActive: category?.isActive ?? true,
    requiresKitchen: category?.requiresKitchen ?? defaults.requiresKitchen ?? true,
    translations: textTranslationsDraft(category?.translations),
  };
}

export function modifierGroupDraft(group: ModifierGroup | null): ModifierGroupDraft {
  return {
    name: group?.name ?? '',
    required: group?.required ?? false,
    multiSelect: group?.multiSelect ?? false,
    minSelections: String(group?.minSelections ?? 0),
    maxSelections: group?.maxSelections === null || !group ? '' : String(group.maxSelections),
    options: group?.options.map(optionDraft) ?? [{ name: '', price: '0', isDefault: false }],
    translations: nameTranslationsDraft(group?.translations),
  };
}

// ── Bodies ──────────────────────────────────────────────────────────────

/** A validated decimal string as the JSON number the DTO wants (one conversion, no arithmetic). */
const money = (value: string): number => Number(value.trim());
const trimmed = (v: string): string => v.trim();

function optionBody(o: OptionDraft, index: number) {
  return {
    ...(o.id ? { id: o.id } : {}),
    name: o.name.trim(),
    price: money(o.price),
    isDefault: o.isDefault,
    sortOrder: index,
    ...(() => {
      const translations = nameTranslationsBody(o.translations);
      return translations ? { translations } : {};
    })(),
  };
}

function modifiersBody(draft: MenuItemDraft): NonNullable<CreateMenuItemRequest['modifiers']> {
  return {
    sizes: draft.modifiers.sizes.map(optionBody),
    spiceLevels: draft.modifiers.spiceLevels.map(optionBody),
    addOns: draft.modifiers.addOns.map(optionBody),
    removals: draft.modifiers.removals.map(trimmed).filter(Boolean),
  };
}

const hasModifiers = (d: MenuItemDraft) =>
  d.modifiers.sizes.length +
    d.modifiers.spiceLevels.length +
    d.modifiers.addOns.length +
    d.modifiers.removals.length >
  0;

/** Every field the editor sends, as values (`undefined` = not set). */
function fields(draft: MenuItemDraft, options: { modifierGroups: boolean }) {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || undefined,
    categoryId: draft.categoryId,
    price: money(draft.price),
    isVegetarian: draft.foodType === 'unmarked' ? undefined : draft.foodType === 'veg',
    isVegan: draft.isVegan,
    isGlutenFree: draft.isGlutenFree,
    isAvailable: draft.isAvailable,
    // `inherit` sends nothing on create and `null` on an edit (the diff turns
    // undefined into null), which clears the override on the server.
    requiresKitchen: requiresKitchenOf(draft.kitchen) ?? undefined,
    preparationTime:
      draft.preparationTime.trim() === '' ? undefined : Number(draft.preparationTime),
    image: draft.image ?? undefined,
    // Scan product suggestion: the photo's credit travels with the photo.
    imageCredit:
      draft.imageCredit === undefined ? undefined : draft.imageCredit?.trim() || undefined,
    taxCode: draft.taxCode.trim() || undefined,
    taxCategory: draft.taxCategory.trim() || undefined,
    customTaxRate: draft.customTaxRate.trim() === '' ? undefined : Number(draft.customTaxRate),
    barcode: draft.barcode.trim() || undefined,
    // RX-13: a draft without the field (older callers) leaves it alone.
    sku: draft.sku === undefined ? undefined : draft.sku.trim() || undefined,
    styleCode:
      draft.styleCode === undefined ? undefined : draft.styleCode.trim() || undefined,
    isCombo: draft.isCombo,
    comboComponents: draft.isCombo
      ? draft.comboComponents.map((c) => ({
          menuItemId: c.menuItemId,
          name: c.name,
          quantity: Number(c.quantity),
        }))
      : undefined,
    modifiers: hasModifiers(draft) ? modifiersBody(draft) : undefined,
    modifierGroupIds: options.modifierGroups ? [...draft.modifierGroupIds] : undefined,
    // i18n PR 4: an edit that empties every translation sends `null` (removed).
    translations: textTranslationsBody(draft.translations),
  } satisfies { [K in keyof CreateMenuItemRequest]?: unknown };
}

type ItemFields = ReturnType<typeof fields>;

export function createItemBody(
  draft: MenuItemDraft,
  options: { modifierGroups: boolean } = { modifierGroups: false },
): CreateMenuItemRequest {
  const all = fields(draft, options);
  return Object.fromEntries(
    Object.entries(all).filter(([, v]) => v !== undefined),
  ) as CreateMenuItemRequest;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The edit diff (CAT-FR-12): keys whose value changed between the draft the
 * editor opened with and the current one. A field that had a value and is
 * now empty is sent as `null`; an untouched field is absent.
 */
export function updateItemPatch(
  original: MenuItemDraft,
  draft: MenuItemDraft,
  options: { modifierGroups: boolean } = { modifierGroups: false },
): UpdateMenuItemRequest {
  const before = fields(original, options);
  const after = fields(draft, options);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof ItemFields)[]) {
    if (same(before[key], after[key])) continue;
    patch[key] = after[key] === undefined ? null : after[key];
  }
  // A combo switched off clears its components with it.
  if ('isCombo' in patch && !draft.isCombo && original.comboComponents.length > 0) {
    patch.comboComponents = null;
  }
  // Clearing every option sends an empty modifiers object, not null, so the
  // server drops the lists instead of rejecting a null nested DTO.
  if ('modifiers' in patch && patch.modifiers === null) {
    patch.modifiers = { sizes: [], spiceLevels: [], addOns: [], removals: [] };
  }
  return patch as UpdateMenuItemRequest;
}

/**
 * Fields the editor sent that the response didn't keep (CAT-FR-11, GAPS-42):
 * shown as an error ("Saved, but these weren't stored: …"), never as success.
 */
export function droppedFields(sent: UpdateMenuItemRequest, saved: CatalogItem): string[] {
  const missing: string[] = [];
  const check = (key: keyof UpdateMenuItemRequest, label: string, kept: boolean) => {
    const value = sent[key];
    if (value === undefined || value === null) return;
    if (!kept) missing.push(label);
  };
  check('isCombo', 'combo', saved.isCombo === sent.isCombo);
  check(
    'comboComponents',
    'combo items',
    saved.comboComponents.length === (sent.comboComponents?.length ?? 0),
  );
  check('taxCode', 'HSN/SAC code', saved.taxCode === sent.taxCode);
  check('taxCategory', 'tax category', saved.taxCategory === sent.taxCategory);
  check('customTaxRate', 'tax rate', saved.customTaxRate === sent.customTaxRate);
  check('barcode', 'barcode', saved.barcode === sent.barcode);
  check('sku', 'SKU', saved.sku === sent.sku);
  check('styleCode', 'style code', (saved.styleCode ?? null) === sent.styleCode);
  check('isVegan', 'vegan', saved.isVegan === sent.isVegan);
  check('isGlutenFree', 'gluten-free', saved.isGlutenFree === sent.isGlutenFree);
  check('preparationTime', 'preparation time', saved.preparationTime === sent.preparationTime);
  check('requiresKitchen', 'kitchen setting', saved.requiresKitchen === sent.requiresKitchen);
  check(
    'isVegetarian',
    'veg / non-veg',
    saved.isVegetarian === (sent.isVegetarian as boolean | undefined),
  );
  if (sent.modifiers) {
    const m = sent.modifiers;
    const kept =
      saved.modifiers.sizes.length === (m.sizes?.length ?? 0) &&
      saved.modifiers.spiceLevels.length === (m.spiceLevels?.length ?? 0) &&
      saved.modifiers.addOns.length === (m.addOns?.length ?? 0) &&
      saved.modifiers.removals.length === (m.removals?.length ?? 0);
    if (!kept) missing.push('options');
  }
  if (sent.modifierGroupIds && !same(saved.modifierGroupIds, sent.modifierGroupIds)) {
    missing.push('modifier groups');
  }
  return missing;
}

export function categoryBody(draft: CategoryDraft): CategoryRequest {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || undefined,
    isActive: draft.isActive,
    requiresKitchen: draft.requiresKitchen,
    translations: textTranslationsBody(draft.translations),
  };
}

export function categoryPatch(
  original: CategoryDraft,
  draft: CategoryDraft,
): Patch<CategoryRequest> {
  const before = categoryBody(original);
  const after = categoryBody(draft);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof CategoryRequest)[]) {
    if (!same(before[key], after[key])) patch[key] = after[key] ?? null;
  }
  if (original.description.trim() && !draft.description.trim()) patch.description = null;
  return patch as Patch<CategoryRequest>;
}

export function modifierGroupBody(draft: ModifierGroupDraft): ModifierGroupRequest {
  const max = draft.maxSelections.trim();
  return {
    name: draft.name.trim(),
    required: draft.required,
    multiSelect: draft.multiSelect,
    minSelections: draft.multiSelect ? Number(draft.minSelections || 0) : draft.required ? 1 : 0,
    ...(draft.multiSelect && max !== '' ? { maxSelections: Number(max) } : {}),
    ...(!draft.multiSelect ? { maxSelections: 1 } : {}),
    options: draft.options.map(optionBody),
    // A group's names are replaced as a whole; `null` clears them on an edit.
    translations: nameTranslationsBody(draft.translations) ?? null,
  };
}

// ── Concurrent edits (CAT-3) ────────────────────────────────────────────

/** The API's code for an edit of a row someone else saved first. */
export const CATALOG_VERSION_CONFLICT = 'CATALOG_VERSION_CONFLICT';

/**
 * The edit body with the row version the editor opened (`expectedVersion`),
 * so a save over someone else's newer save is a 409 instead of silently
 * replacing it. A row without a version (a server before CAT-3) sends none:
 * last writer wins, as before. An empty patch stays empty (nothing to save).
 */
export function withExpectedVersion<T extends object>(
  patch: T,
  version: number | null | undefined,
): T & { expectedVersion?: number } {
  if (Object.keys(patch).length === 0 || version === null || version === undefined) return patch;
  return { ...patch, expectedVersion: version };
}

/** True for the 409 `CATALOG_VERSION_CONFLICT` (someone else saved this row first). */
export function isCatalogVersionConflict(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === CATALOG_VERSION_CONFLICT
  );
}

/**
 * The row's current version from a conflict (`details.currentVersion`): send
 * it to save this edit over theirs on purpose ("keep my edit"). `null` when
 * the server didn't say (then save without `expectedVersion`).
 */
export function conflictVersion(error: unknown): number | null {
  if (!isCatalogVersionConflict(error)) return null;
  const details = (error as { details?: unknown }).details;
  const v =
    details && typeof details === 'object'
      ? (details as { currentVersion?: unknown }).currentVersion
      : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
}

// ── Bulk price (CAT-FR-25) ──────────────────────────────────────────────

export type BulkPriceChange =
  | { readonly kind: 'percent'; readonly percent: string }
  | { readonly kind: 'set'; readonly price: string };

/**
 * The new price for one row, in decimal-safe minor units: a percentage is
 * applied with bigint arithmetic and rounded half-up to the currency's minor
 * unit, floored at 0. `10` % on ₹99 → `'108.90'`; the same on ¥99 → `'109'`.
 */
export function applyBulkPrice(price: string, change: BulkPriceChange, currency: string): string {
  if (change.kind === 'set') return fromMinorUnits(toMinorUnits(change.price, currency), currency);
  const old = toMinorUnits(price, currency);
  // Percent with up to 2 decimals, as basis points (12.5 % → 1250).
  const bps = toMinorUnits(change.percent, 'USD');
  const scaled = old * (10_000n + bps);
  const rounded = scaled >= 0n ? (scaled + 5_000n) / 10_000n : (scaled - 5_000n) / 10_000n;
  return fromMinorUnits(rounded < 0n ? 0n : rounded, currency);
}

/** Only rows whose price actually changes go in the request. */
export function bulkPriceUpdates(
  rows: readonly { id: string; price: string }[],
  change: BulkPriceChange,
  currency: string,
): { itemId: string; oldPrice: string; newPrice: string }[] {
  return rows.flatMap((row) => {
    const next = applyBulkPrice(row.price, change, currency);
    return toMinorUnits(next, currency) === toMinorUnits(row.price, currency)
      ? []
      : [{ itemId: row.id, oldPrice: row.price, newPrice: next }];
  });
}

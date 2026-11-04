/**
 * OpenAPI response classes for the catalog (`business/:businessId/menu`).
 * They `implements` the interfaces in `../interfaces/menu.interface.ts`, so a
 * field change there fails to compile here. Names carry a `Catalog`/`Menu`
 * prefix because OpenAPI keys schemas by class name across the whole API.
 */
import { ApiProperty } from '@nestjs/swagger';
import type {
  ComboComponent,
  MenuCategory,
  MenuGroup,
  MenuItem,
  MenuItemIngredient,
  MenuItemModifier,
  MenuItemModifiers,
  MenuItemVariant,
  MenuItemVariantAxis,
  MenuResponse,
  ModifierGroup,
  ModifierGroupOption,
  POSLayout,
  POSTab,
} from '../interfaces';
import {
  MenuNameTranslationsDto,
  MenuTextTranslationsDto,
} from './menu-translations.dto';

// ── Entities ────────────────────────────────────────────────────────────

/** A priced option on an item (size, spice level, add-on). Ids are stable. */
export class CatalogItemModifierOption implements MenuItemModifier {
  id: string;
  name: string;
  /** i18n PR 4: the name in Hindi / Marathi; absent = none. */
  translations?: MenuNameTranslationsDto;
  price: number;
  isDefault?: boolean;
  isAvailable?: boolean;
  sortOrder: number;
}

export class CatalogItemModifiers implements MenuItemModifiers {
  sizes?: CatalogItemModifierOption[];
  spiceLevels?: CatalogItemModifierOption[];
  preparation?: string[];
  addOns?: CatalogItemModifierOption[];
  removals?: string[];
}

export class CatalogItemIngredient implements MenuItemIngredient {
  inventoryItemId: string;
  inventoryItemName: string;
  quantityUsed: number;
  unit: string;
  costPerUnit: number;
}

export class CatalogComboComponent implements ComboComponent {
  menuItemId: string;
  name: string;
  quantity: number;
}

/** CAT-9: one axis an item's variants are told apart by. */
export class CatalogVariantAxis implements MenuItemVariantAxis {
  /** Stable key (`size`, `colour`). */
  key: string;
  label: string;
}

/** CAT-9: a variant (SKU) of an item. */
export class CatalogVariant implements MenuItemVariant {
  id: string;
  /** Axis key → value, e.g. `{ "size": "M", "colour": "Navy" }`. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  values: Record<string, string>;
  sku?: string;
  barcode?: string;
  barcodeFormat?: string;
  /** Absent = the item's price. */
  price?: number;
  /** Absent = the item's MRP. */
  mrp?: number;
  /** Absent = available. */
  isAvailable?: boolean;
  sortOrder: number;
  /** Row version; send back as `expectedVersion`. */
  version?: number;
}

/**
 * A catalog item. Optional fields that were never set, or were cleared with
 * `null`, are absent.
 */
export class CatalogItem implements MenuItem {
  id: string;
  name: string;
  description?: string;
  /** i18n PR 4: the name and description in Hindi / Marathi; absent = none. */
  translations?: MenuTextTranslationsDto;
  price: number;
  image?: string;
  /** Photo credit ("Open Food Facts contributors, CC BY-SA"); absent = our own photo. */
  imageCredit?: string;
  categoryId: string;
  isAvailable: boolean;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  /** Absent or null = inherit the category's setting. */
  @ApiProperty({ type: Boolean, required: false, nullable: true })
  requiresKitchen?: boolean | null;
  isCombo?: boolean;
  comboComponents?: CatalogComboComponent[];
  /** Minutes. */
  preparationTime?: number;
  sortOrder: number;
  modifiers?: CatalogItemModifiers;
  /** Attached library modifier groups, in display order (BE-43). */
  modifierGroupIds?: string[];
  /**
   * @deprecated No longer stored (inventory phase A): recipes are
   * `GET …/menu/items/:itemId/recipe`, food cost `…/costing` and
   * `…/menu/recipes/summary`. Absent on every item.
   */
  @ApiProperty({
    deprecated: true,
    required: false,
    type: () => [CatalogItemIngredient],
  })
  ingredients?: CatalogItemIngredient[];
  /** @deprecated Computed on read now: `…/menu/items/:itemId/costing`. Absent. */
  @ApiProperty({ deprecated: true, required: false })
  foodCost?: number;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  barcode?: string;
  barcodeFormat?: string;
  sku?: string;
  /** RX-19: the style code (one style, many variants); the till searches by it. */
  styleCode?: string;
  /** TAX-2: per-unit MRP. */
  mrp?: number;
  /** CAT-9: the variant axes, in display order. Absent = no variants. */
  variantAxes?: CatalogVariantAxis[];
  /**
   * CAT-9: the item's variants. Present = sold only by variant (an order
   * line must name one: `variantId`).
   */
  variants?: CatalogVariant[];
  durationMinutes?: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  eligibleStaffIds?: string[];
  @ApiProperty({ enum: ['percentage', 'flat'], required: false })
  commissionType?: 'percentage' | 'flat';
  commissionValue?: number;
  requiresResource?: boolean;
  eligibleResourceIds?: string[];
  /** ISO timestamp. */
  createdAt: string;
  /** ISO timestamp. */
  updatedAt: string;
  /** CAT-3: optimistic-concurrency version; send back as `expectedVersion`. */
  version?: number;
}

export class CatalogCategory implements MenuCategory {
  id: string;
  name: string;
  description?: string;
  /** i18n PR 4: the name and description in Hindi / Marathi; absent = none. */
  translations?: MenuTextTranslationsDto;
  image?: string;
  sortOrder: number;
  isActive: boolean;
  requiresKitchen?: boolean;
  createdAt: string;
  updatedAt: string;
  /** CAT-3: optimistic-concurrency version; send back as `expectedVersion`. */
  version?: number;
}

export class CatalogModifierGroupOption implements ModifierGroupOption {
  id: string;
  name: string;
  /** i18n PR 4: the name in Hindi / Marathi; absent = none. */
  translations?: MenuNameTranslationsDto;
  price: number;
  isDefault?: boolean;
  isAvailable?: boolean;
  sortOrder: number;
}

export class CatalogModifierGroup implements ModifierGroup {
  id: string;
  name: string;
  /** i18n PR 4: the name in Hindi / Marathi; absent = none. */
  translations?: MenuNameTranslationsDto;
  required: boolean;
  multiSelect: boolean;
  minSelections?: number;
  maxSelections?: number;
  options: CatalogModifierGroupOption[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** CAT-3: optimistic-concurrency version; send back as `expectedVersion`. */
  version?: number;
}

/** A POS quick group (a hand-picked set of items shown as a POS tab). */
export class CatalogQuickGroup implements MenuGroup {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  itemIds: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /** CAT-3: optimistic-concurrency version; send back as `expectedVersion`. */
  version?: number;
}

export class CatalogPosTab implements POSTab {
  id: string;
  @ApiProperty({ enum: ['category', 'group'] })
  type: 'category' | 'group';
  referenceId: string;
  sortOrder: number;
}

export class CatalogPosLayout implements POSLayout {
  tabs: CatalogPosTab[];
}

export class CatalogFavorite {
  id: string;
  userId: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  menuItemId: string;
  createdAt: Date;
}

// ── Envelopes ───────────────────────────────────────────────────────────

export class CatalogMessageResponseDto {
  message: string;
}

/** `GET …/menu`: the whole menu (POS and storefront only, not pickers). */
export class MenuResponseDto implements MenuResponse {
  categories: CatalogCategory[];
  items: CatalogItem[];
  modifierGroups: CatalogModifierGroup[];
  groups?: CatalogQuickGroup[];
  posLayout?: CatalogPosLayout;
  totalCategories: number;
  totalItems: number;
  totalModifierGroups: number;
  menuVersion: number;
  /**
   * Catalog revision (BE-READ-02): bumped in the same transaction as every
   * catalog write. `catalog:changed` carries the new value; a client skips a
   * refetch when its copy is already at or past it.
   */
  revision: number;
  /** ISO timestamp of the last publish. */
  lastPublished?: string;
  /**
   * RX-18 (foundations Q10): the projection this copy was served under (the
   * caller's wire level and role class, `@ocopus/domain` `menuProjection`).
   * Opaque; a device folds a `GET …/menu/changes` answer into its copy only
   * when both name the same projection, else it refetches the menu.
   */
  projection?: string;
}

/**
 * RX-17 (CAT-10a): `GET …/menu/changes?since=` — what changed since a
 * revision (`@ocopus/domain` `CatalogDelta`, applied with
 * `applyCatalogDelta`). `full: true` = can't tell: refetch `GET …/menu`
 * (only `since` and `revision` are set). Otherwise the changed items whole
 * (as `GET …/menu` serves them), the ids that left the menu, the small
 * collections in full and the head's numbers.
 */
export class MenuChangesResponseDto {
  full: boolean;
  since: number;
  revision: number;
  menuVersion?: number;
  lastPublished?: string;
  items?: CatalogItem[];
  removedItemIds?: string[];
  categories?: CatalogCategory[];
  modifierGroups?: CatalogModifierGroup[];
  groups?: CatalogQuickGroup[];
  posLayout?: CatalogPosLayout;
  /** RX-18: the projection the changes were served under (see `MenuResponseDto.projection`). */
  projection?: string;
}

export class MenuPublishResponseDto {
  message: string;
  menu: MenuResponseDto;
}

export class CategoryListResponseDto {
  categories: CatalogCategory[];
}

export class CategoryResponseDto {
  category: CatalogCategory;
}

export class CategoryMutationResponseDto {
  message: string;
  category: CatalogCategory;
}

/** Reorder and seed: the full category list after the write. */
export class CategoriesMutationResponseDto {
  message: string;
  categories: CatalogCategory[];
}

export class ModifierGroupListResponseDto {
  modifierGroups: CatalogModifierGroup[];
}

export class ModifierGroupResponseDto {
  modifierGroup: CatalogModifierGroup;
}

export class ModifierGroupMutationResponseDto {
  message: string;
  modifierGroup: CatalogModifierGroup;
}

export class QuickGroupListResponseDto {
  groups: CatalogQuickGroup[];
}

export class QuickGroupMutationResponseDto {
  message: string;
  group: CatalogQuickGroup;
}

export class PosLayoutResponseDto {
  /** `null` until a layout is saved: the POS shows categories in order. */
  @ApiProperty({ type: CatalogPosLayout, nullable: true })
  posLayout: CatalogPosLayout | null;
}

export class PosLayoutSaveResponseDto {
  message: string;
  layout: CatalogPosLayout;
}

export class FavoritesResponseDto {
  /** Menu item ids, oldest first. */
  favorites: string[];
}

export class FavoriteAddResponseDto {
  message: string;
  favorite: CatalogFavorite;
}

/** `GET …/menu/items`: one page, filtered and sorted in the database. */
export class MenuItemListResponseDto {
  items: CatalogItem[];
  /** Matches across all pages. */
  total: number;
  /** 1-based page of `offset` / `limit`. */
  page: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export class MenuItemResponseDto {
  item: CatalogItem;
}

/** CAT-9: `GET …/catalog/lookup?code=`. */
export class CatalogLookupResponseDto {
  item: CatalogItem;
  /** The variant the code belongs to; absent = the item's own code. */
  variantId?: string;
}

export class MenuItemMutationResponseDto {
  message: string;
  item: CatalogItem;
}

/** RX-13 `POST …/variants/generate`. */
export class GenerateVariantsResponseDto {
  message: string;
  item: CatalogItem;
  /** Ids of the variants this call added (combinations the item lacked). */
  addedIds: string[];
  /** Variants given a stock item + link by this call. */
  stockLinked: number;
}

/** RX-13: one variant's stock, as the matrix grid shows it (read-only). */
export class VariantStockDto {
  variantId: string;
  inventoryItemId: string;
  /** On hand in the stock item's base unit (pieces), as a decimal string. */
  onHand: string;
  /** The stock item's display unit (`piece`). */
  unit: string;
}

/** RX-13 `GET …/menu/items/:itemId/variants/stock`. */
export class VariantStockResponseDto {
  /** Linked variants only; a variant without a stock link is absent. */
  variants: VariantStockDto[];
}

/**
 * UI-4b `GET …/menu/stock-summary?ids=`: one item's stock as the Products
 * list shows it ("81 pcs · 3 of 20 sold out"), from the till's stock state.
 * Quantities only, never cost or value, so every member reads it (as
 * `variants/stock`).
 */
export class ItemStockSummaryDto {
  menuItemId: string;
  /** The item's current variants (0 for a plain item). */
  variants: number;
  /** Current variants (or, for a plain item, the item itself: 0/1) the till tracks stock for. */
  linked: number;
  /**
   * Σ sellable quantity (the till's portions, `catalog_stock_state`):
   * pieces for a shop's sizes, portions for a kitchen's dishes. Decimal string.
   */
  onHand: string;
  /** Of `linked`, how many the till sees as out of stock. */
  soldOut: number;
}

export class ItemStockSummaryResponseDto {
  /** Only items with at least one stock link. */
  items: ItemStockSummaryDto[];
}

/** UI-4b: one variant's pieces sold in the window. */
export class VariantSalesDto {
  /** '' for lines sold without a variant. */
  variantId: string;
  quantity: string;
}

/** UI-4b: net sales of one item in one currency (money roles only). */
export class ItemSalesCurrencyDto {
  currency: string;
  /** Line value less line discounts, excl. tax, decimal string. */
  net: string;
}

/**
 * UI-4b `GET …/menu/items/:itemId/variants/sales`: what one item sold over
 * the last `days` business days (invoices, cancelled lines excluded; returns
 * not netted), per variant, for the product page and its size × colour grid.
 */
export class ItemSalesResponseDto {
  days: number;
  /** Inclusive `YYYY-MM-DD` business days. */
  from: string;
  to: string;
  /** Σ quantity, decimal string. */
  quantity: string;
  variants: VariantSalesDto[];
  /** MANAGER+ and ACCOUNTANT only; absent for STAFF. Never summed across currencies. */
  currencies?: ItemSalesCurrencyDto[];
}

/** Bulk availability and bulk price: the items that changed. */
export class MenuItemBulkResponseDto {
  message: string;
  updatedCount: number;
  items: CatalogItem[];
}

/** `GET …/items/:itemId/modifier-groups` (BE-43). */
export class ItemModifierGroupsDto {
  item: CatalogItem;
  /** The attached groups, resolved, in the item's order. */
  modifierGroups: CatalogModifierGroup[];
}

/** Item ↔ modifier-group link writes (BE-43). */
export class ItemModifierGroupsResponseDto extends ItemModifierGroupsDto {
  message: string;
}

export class MenuSeedResponseDto {
  message: string;
  categoriesCreated: number;
  itemsCreated: number;
}

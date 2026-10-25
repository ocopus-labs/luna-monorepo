import { UnprocessableEntityException } from '@nestjs/common';
import { PURCHASE_HSN_PATTERN, variantLabel } from '@ocopus/domain';

/**
 * Catalog-variant lines of a purchase order (RX-03). A retail PO is entered
 * by style × size × colour; stock lives on the outlet's own stock item per
 * variant, linked by an option recipe (CAT-9: `Recipe{ ownerType:
 * 'catalog_option', menuItemId: item, optionId: variant }`, one line, as the
 * till consumes it). An item without variants links through its base recipe
 * (`ownerType: 'catalog_item'`, `optionId: null`). A link is usable only
 * when the recipe has exactly one line: the PO has to know which one stock
 * item the delivery goes to. Pure; the service loads the rows.
 */

export interface CatalogLineRef {
  catalogItemId: string;
  variantId?: string | null;
}

/** A catalog item as the menu read serves it (only what a PO needs). */
export interface PoCatalogItem {
  id: string;
  name: string;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  styleCode?: string;
  variantAxes?: Array<{ key: string; label: string }>;
  variants?: Array<{
    id: string;
    values: Record<string, string>;
    sku?: string;
  }>;
}

export interface StockLinkRecipe {
  ownerType: string;
  menuItemId: string | null;
  optionId: string | null;
  lines: Array<{ inventoryItemId: string }>;
}

export interface ResolvedCatalogLine {
  catalogItemId: string;
  variantId: string | null;
  inventoryItemId: string;
  /** "Linen kurta · Navy / M". */
  description: string;
  /** The item's HSN when it is a valid 4/6/8-digit code, else null. */
  hsn: string | null;
  taxCategory: string | null;
  customTaxRate: number | null;
}

/** The single stock item a recipe links to, or null when it isn't exactly one. */
export function stockLinkOf(
  recipe: StockLinkRecipe | undefined,
): string | null {
  if (!recipe) return null;
  const ids = [...new Set(recipe.lines.map((l) => l.inventoryItemId))];
  const [only] = ids;
  return ids.length === 1 && only ? only : null;
}

/** The recipe that links (item, variant) to stock, if any. */
export function findStockRecipe(
  recipes: readonly StockLinkRecipe[],
  itemId: string,
  variantId: string | null,
): StockLinkRecipe | undefined {
  return variantId
    ? recipes.find(
        (r) =>
          r.ownerType === 'catalog_option' &&
          r.menuItemId === itemId &&
          r.optionId === variantId,
      )
    : recipes.find(
        (r) =>
          r.ownerType === 'catalog_item' &&
          r.menuItemId === itemId &&
          r.optionId === null,
      );
}

export function hsnOf(code: string | null | undefined): string | null {
  const digits = (code ?? '').replace(/\s/g, '');
  return PURCHASE_HSN_PATTERN.test(digits) ? digits : null;
}

export function catalogLineDescription(
  item: Pick<PoCatalogItem, 'name' | 'variantAxes'>,
  variant: { id: string; values: Record<string, string> } | null,
): string {
  return variant ? `${item.name} · ${variantLabel(item, variant)}` : item.name;
}

/**
 * Resolve each catalog line to its stock item. `index` in an error is the
 * line's position in the request body.
 */
export function resolveCatalogLines(
  refs: ReadonlyArray<CatalogLineRef & { index: number }>,
  items: ReadonlyMap<string, PoCatalogItem>,
  recipes: readonly StockLinkRecipe[],
): Map<number, ResolvedCatalogLine> {
  const out = new Map<number, ResolvedCatalogLine>();
  for (const ref of refs) {
    const item = items.get(ref.catalogItemId);
    const fail = (reason: string) =>
      new UnprocessableEntityException({
        code: 'PO_CATALOG_ITEM_INVALID',
        message:
          reason === 'variant_required'
            ? 'This item comes in sizes or colours. Pick the variants to order.'
            : 'A line names a product that is not in your catalog any more. Pick it again.',
        details: { index: ref.index, reason },
      });
    if (!item) throw fail('unknown');
    const variants = item.variants ?? [];
    let variant: { id: string; values: Record<string, string> } | null = null;
    if (ref.variantId) {
      variant = variants.find((v) => v.id === ref.variantId) ?? null;
      if (!variant) throw fail('variant_unknown');
    } else if (variants.length) {
      throw fail('variant_required');
    }
    const variantId = variant?.id ?? null;
    const inventoryItemId = stockLinkOf(
      findStockRecipe(recipes, item.id, variantId),
    );
    const description = catalogLineDescription(item, variant);
    if (!inventoryItemId) {
      throw new UnprocessableEntityException({
        code: 'PO_VARIANT_NO_STOCK_LINK',
        message: `${description} isn’t linked to one stock item here. Link it to its stock item first.`,
        details: {
          index: ref.index,
          catalogItemId: item.id,
          variantId,
          item: description,
        },
      });
    }
    out.set(ref.index, {
      catalogItemId: item.id,
      variantId,
      inventoryItemId,
      description,
      hsn: hsnOf(item.taxCode),
      taxCategory: item.taxCategory ?? null,
      customTaxRate:
        typeof item.customTaxRate === 'number' ? item.customTaxRate : null,
    });
  }
  return out;
}

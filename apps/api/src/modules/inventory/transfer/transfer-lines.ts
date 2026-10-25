import { UnprocessableEntityException } from '@nestjs/common';
import { variantLabel } from '@ocopus/domain';

/**
 * Which stock item a transfer line moves, at each end (RX-09). Pure; the
 * service loads the rows.
 *
 * A retail transfer is entered by catalog variant, as a PO is (RX-03): stock
 * lives on the outlet's own stock item per variant, linked by an option
 * recipe (CAT-9 `Recipe{ ownerType: 'catalog_option', menuItemId, optionId:
 * variant }`), or by the item's base recipe when it has no variants. The link
 * is usable only when that recipe has exactly one line. A line may also name
 * the source's stock item directly (a warehouse carton, a restaurant's
 * ingredient).
 *
 * At the destination the same variant id resolves through its own recipes
 * (outlets of one brand share the brand catalog's ids); when it can't (a
 * local item, no link there), the stock item with the same SKU is used.
 */

export interface StockLinkRecipe {
  ownerType: string;
  menuItemId: string | null;
  optionId: string | null;
  lines: Array<{ inventoryItemId: string }>;
}

export interface TransferCatalogItem {
  id: string;
  name: string;
  taxCode?: string;
  variantAxes?: Array<{ key: string; label: string }>;
  variants?: Array<{
    id: string;
    values: Record<string, string>;
    sku?: string;
  }>;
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

const HSN = /^(\d{4}|\d{6}|\d{8})$/;

export function hsnOf(code: string | null | undefined): string | null {
  const digits = (code ?? '').replace(/\s/g, '');
  return HSN.test(digits) ? digits : null;
}

export interface CatalogLineRef {
  index: number;
  catalogItemId: string;
  variantId?: string | null;
}

export interface ResolvedCatalogLine {
  catalogItemId: string;
  variantId: string | null;
  inventoryItemId: string;
  /** "Linen kurta · Navy / M". */
  description: string;
  hsn: string | null;
}

function lineInvalid(index: number, reason: string, message: string) {
  return new UnprocessableEntityException({
    code: 'TRANSFER_LINE_INVALID',
    message,
    details: { index, reason },
  });
}

/** Catalog lines → the source's stock items (422 when a link is missing). */
export function resolveCatalogLines(
  refs: readonly CatalogLineRef[],
  items: ReadonlyMap<string, TransferCatalogItem>,
  recipes: readonly StockLinkRecipe[],
): Map<number, ResolvedCatalogLine> {
  const out = new Map<number, ResolvedCatalogLine>();
  for (const ref of refs) {
    const item = items.get(ref.catalogItemId);
    if (!item) {
      throw lineInvalid(
        ref.index,
        'unknown',
        'A line names a product that is not in the catalog any more. Pick it again.',
      );
    }
    const variants = item.variants ?? [];
    let variant: { id: string; values: Record<string, string> } | null = null;
    if (ref.variantId) {
      variant = variants.find((v) => v.id === ref.variantId) ?? null;
      if (!variant) {
        throw lineInvalid(
          ref.index,
          'variant_unknown',
          'A line names a size or colour that is not in the catalog any more. Pick it again.',
        );
      }
    } else if (variants.length) {
      throw lineInvalid(
        ref.index,
        'variant_required',
        'This product comes in sizes or colours. Pick the variants to send.',
      );
    }
    const variantId = variant?.id ?? null;
    const description = variant
      ? `${item.name} · ${variantLabel(item, variant)}`
      : item.name;
    const inventoryItemId = stockLinkOf(
      findStockRecipe(recipes, item.id, variantId),
    );
    if (!inventoryItemId) {
      throw new UnprocessableEntityException({
        code: 'TRANSFER_LINE_NO_STOCK_LINK',
        message: `${description} isn’t linked to one stock item at the sending outlet. Link it first.`,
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
    });
  }
  return out;
}

/** What the destination knows, to place one line. */
export interface DestinationLineRef {
  lineId: string;
  sku: string;
  name: string;
  catalogItemId: string | null;
  variantId: string | null;
  /** Set by an earlier receive: kept, never re-resolved. */
  toItemId: string | null;
}

export interface DestinationStockItem {
  id: string;
  sku: string;
  baseUnit: string;
  isActive: boolean;
  trackStock: boolean;
}

/**
 * The destination's stock item for each line: an earlier receive's choice;
 * else the variant's stock link there; else the active stock item with the
 * same SKU (case-insensitive). Null when none: the caller refuses with
 * `TRANSFER_LINE_NO_STOCK_LINK`.
 */
export function placeAtDestination(
  lines: readonly DestinationLineRef[],
  recipes: readonly StockLinkRecipe[],
  items: readonly DestinationStockItem[],
): Map<string, string | null> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const bySku = new Map<string, DestinationStockItem>();
  for (const i of items) {
    if (!i.isActive) continue;
    const key = i.sku.trim().toLowerCase();
    if (key && !bySku.has(key)) bySku.set(key, i);
  }
  const out = new Map<string, string | null>();
  for (const l of lines) {
    if (l.toItemId) {
      out.set(l.lineId, l.toItemId);
      continue;
    }
    let id: string | null = null;
    if (l.catalogItemId) {
      const linked = stockLinkOf(
        findStockRecipe(recipes, l.catalogItemId, l.variantId),
      );
      if (linked && byId.get(linked)?.isActive) id = linked;
    }
    if (!id) id = bySku.get(l.sku.trim().toLowerCase())?.id ?? null;
    out.set(l.lineId, id);
  }
  return out;
}

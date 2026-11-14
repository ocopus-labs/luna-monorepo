import { UnprocessableEntityException } from '@nestjs/common';
import {
  findStockRecipe,
  stockLinkOf,
  variantLabel,
  type StockLinkRecipe,
} from '@ocopus/domain';

// Placement is pure and shared with the web (CQ-24 `transferReadiness`).
export {
  findStockRecipe,
  placeAtDestination,
  stockLinkOf,
  type DestinationLineRef,
  type DestinationStockItem,
  type StockLinkRecipe,
} from '@ocopus/domain';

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

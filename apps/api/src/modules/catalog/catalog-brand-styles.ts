import { Prisma } from '@prisma/client';
import { variantLabel } from '@ocopus/domain';
import type { RawDb } from './catalog-rows.store';

/** One brand catalog item (a style) with its variants, for HQ stock (RX-37). */
export interface BrandStyle {
  id: string;
  name: string;
  sku: string | null;
  styleCode: string | null;
  /** In the item's sort order; `label` = values in axis order ("M / Navy"). */
  variants: Array<{ id: string; label: string; sku: string | null }>;
}

export interface BrandStylesPage {
  /** False when the franchise has no brand catalog yet. */
  brandCatalog: boolean;
  /** The brand catalog's id (null without one). */
  catalogId: string | null;
  styles: BrandStyle[];
  /** More styles after the last one. */
  more: boolean;
}

/**
 * RX-37: SQL predicate "the recipe `alias` is a stock link of a brand style"
 * (CAT-9, the rule transfers and POs use, `findStockRecipe`): an option
 * recipe whose option is one of the brand item's **variants** (never a
 * modifier option), or the base recipe of a brand item that has **no**
 * variants. Single-line is checked by the caller. `catalogId` is the brand
 * catalog the caller resolved by its franchise.
 */
export function brandStockLinkSql(
  catalogId: string,
  alias: string,
): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error('bad alias');
  const r = Prisma.raw(alias);
  return Prisma.sql`(
    (${r}.owner_type = 'catalog_option' AND EXISTS (
       SELECT 1 FROM catalog_variants bv
        WHERE bv.catalog_id = ${catalogId}
          AND bv.item_id = ${r}.menu_item_id AND bv.id = ${r}.option_id))
    OR (${r}.owner_type = 'catalog_item' AND ${r}.option_id IS NULL
        AND EXISTS (
          SELECT 1 FROM catalog_items bi
           WHERE bi.catalog_id = ${catalogId} AND bi.id = ${r}.menu_item_id)
        AND NOT EXISTS (
          SELECT 1 FROM catalog_variants bv
           WHERE bv.catalog_id = ${catalogId} AND bv.item_id = ${r}.menu_item_id))
  )`;
}

/**
 * RX-37: a page of the brand catalog's live items (styles), ordered by name
 * then id, after the item `after` (its id; an id that isn't in the brand
 * catalog gives an empty page), optionally filtered by name / SKU / style
 * code (`text`, contains, case-insensitive). Read-only, by `franchiseId`
 * only (brand rows belong to no outlet); the caller has checked HQ access
 * (`hqScope`). Two statements whatever the page size.
 */
export async function brandStylesPage(
  db: RawDb,
  franchiseId: string,
  opts: { after?: string | null; text?: string | null; limit: number },
): Promise<BrandStylesPage> {
  const [brand] = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM catalogs WHERE franchise_id = ${franchiseId}`;
  if (!brand) {
    return { brandCatalog: false, catalogId: null, styles: [], more: false };
  }
  const like = opts.text
    ? `%${opts.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    : null;
  const rows = await db.$queryRaw<
    Array<{
      id: string;
      name: string;
      sku: string | null;
      style_code: string | null;
      axes: Array<{ key: string; label: string }> | null;
      variants: Array<{
        id: string;
        sku: string | null;
        values: Record<string, string> | null;
      }> | null;
    }>
  >(Prisma.sql`
    SELECT ci.id, ci.name, ci.sku, ci.style_code,
           (SELECT json_agg(json_build_object('key', a.key, 'label', a.label)
                            ORDER BY a.position, a.key)
              FROM catalog_item_axes a
             WHERE a.catalog_id = ci.catalog_id AND a.item_id = ci.id) AS axes,
           (SELECT json_agg(json_build_object(
                     'id', v.id, 'sku', v.sku,
                     'values', (SELECT json_object_agg(vv.axis_key, vv.value)
                                  FROM catalog_variant_values vv
                                 WHERE vv.catalog_id = v.catalog_id
                                   AND vv.variant_id = v.id))
                   ORDER BY v.sort_order, v.id)
              FROM catalog_variants v
             WHERE v.catalog_id = ci.catalog_id AND v.item_id = ci.id) AS variants
      FROM catalog_items ci
     WHERE ci.catalog_id = ${brand.id}
       AND ci.archived_at IS NULL
       ${
         opts.after
           ? Prisma.sql`AND (ci.name, ci.id) > (
               SELECT c.name, c.id FROM catalog_items c
                WHERE c.catalog_id = ${brand.id} AND c.id = ${opts.after})`
           : Prisma.empty
       }
       ${
         like
           ? Prisma.sql`AND (ci.name ILIKE ${like} OR ci.sku ILIKE ${like}
                         OR ci.style_code ILIKE ${like})`
           : Prisma.empty
       }
     ORDER BY ci.name, ci.id
     LIMIT ${opts.limit + 1}`);
  return {
    brandCatalog: true,
    catalogId: brand.id,
    more: rows.length > opts.limit,
    styles: rows.slice(0, opts.limit).map((r) => {
      const variantAxes = r.axes ?? [];
      return {
        id: r.id,
        name: r.name,
        sku: r.sku,
        styleCode: r.style_code,
        variants: (r.variants ?? []).map((v) => ({
          id: v.id,
          sku: v.sku,
          label: variantLabel(
            { variantAxes },
            { id: v.id, values: v.values ?? {} },
          ),
        })),
      };
    }),
  };
}

import { Prisma } from '@prisma/client';
import type { PromotionTarget } from '@ocopus/domain';
import {
  brandOwner,
  withCatalogScope,
  withCatalogWriteScope,
} from 'src/modules/catalog';

/**
 * RX-22: names for what a scheme targets (categories, items or styles,
 * variants), so the editors show a scheme's picks without loading the whole
 * catalog. Read from the catalog rows inside the catalog scope:
 *   - an outlet's scheme: the catalogs the outlet may read (its own and its
 *     brand's, `catalog_scope`);
 *   - a brand scheme: the brand catalog only (`catalog_write_scope` for the
 *     franchise, built only after `validateFranchiseAccess`).
 * An id the scope doesn't hold (deleted, or never this business's) has no
 * label; the editor says it is no longer in the catalog. One statement for
 * every scheme of a list, none when nothing is targeted.
 */

export type TargetLabelKind = 'category' | 'item' | 'variant';

export interface TargetLabel {
  kind: TargetLabelKind;
  id: string;
  name: string;
  /** Items: the style code; variants: the SKU. */
  hint?: string;
}

/** `kind:id` → label. */
export type TargetLabelMap = Map<string, TargetLabel>;

const key = (kind: TargetLabelKind, id: string) => `${kind}:${id}`;

/** Every id `targets` name, by kind (deduplicated, at most 2,000 of each). */
export function targetIds(targets: readonly (PromotionTarget | undefined)[]) {
  const cats = new Set<string>();
  const items = new Set<string>();
  const variants = new Set<string>();
  for (const t of targets) {
    for (const id of t?.categoryIds ?? []) cats.add(id);
    for (const id of t?.menuItemIds ?? []) items.add(id);
    for (const id of t?.variantIds ?? []) variants.add(id);
  }
  const cap = (s: Set<string>) => [...s].slice(0, 2000);
  return { cats: cap(cats), items: cap(items), variants: cap(variants) };
}

/** The statement body over a scope CTE called `scope` (`catalog_scope` or `catalog_write_scope`). */
function labelsBody(
  scope: Prisma.Sql,
  ids: ReturnType<typeof targetIds>,
): Prisma.Sql {
  return Prisma.sql`
    SELECT 'category'::text AS kind, t.id, t.name, NULL::text AS hint
      FROM catalog_categories t JOIN ${scope} s ON s.id = t.catalog_id
     WHERE t.id = ANY(${ids.cats}::text[])
    UNION ALL
    SELECT 'item'::text, t.id, t.name, NULLIF(t.style_code, '')
      FROM catalog_items t JOIN ${scope} s ON s.id = t.catalog_id
     WHERE t.id = ANY(${ids.items}::text[]) AND t.archived_at IS NULL
    UNION ALL
    SELECT 'variant'::text, v.id,
           i.name || COALESCE(' · ' || (
             SELECT string_agg(vv.value, ' / ' ORDER BY ax.position, vv.axis_key)
               FROM catalog_variant_values vv
               LEFT JOIN catalog_item_axes ax
                 ON ax.catalog_id = v.catalog_id AND ax.item_id = v.item_id
                AND ax.key = vv.axis_key
              WHERE vv.catalog_id = v.catalog_id AND vv.variant_id = v.id
           ), ''),
           NULLIF(v.sku, '')
      FROM catalog_variants v JOIN ${scope} s ON s.id = v.catalog_id
      JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
     WHERE v.id = ANY(${ids.variants}::text[]) AND i.archived_at IS NULL`;
}

/** An outlet's labels: inside the catalogs it may read (own + brand). */
export function outletTargetLabelsSql(
  businessId: string,
  ids: ReturnType<typeof targetIds>,
): Prisma.Sql {
  return withCatalogScope(
    businessId,
    labelsBody(Prisma.raw('catalog_scope'), ids),
  );
}

/** A brand's labels: its brand catalog only. Call after HQ access is checked. */
export function brandTargetLabelsSql(
  franchiseId: string,
  ids: ReturnType<typeof targetIds>,
): Prisma.Sql {
  return withCatalogWriteScope(
    brandOwner(franchiseId),
    labelsBody(Prisma.raw('catalog_write_scope'), ids),
  );
}

type Raw = { $queryRaw: <T>(sql: Prisma.Sql) => Promise<T> };

/** Run a labels statement; an empty map when nothing is targeted. */
export async function readTargetLabels(
  db: Raw,
  ids: ReturnType<typeof targetIds>,
  sql: () => Prisma.Sql,
): Promise<TargetLabelMap> {
  const map: TargetLabelMap = new Map();
  if (!ids.cats.length && !ids.items.length && !ids.variants.length) return map;
  const rows =
    await db.$queryRaw<
      { kind: TargetLabelKind; id: string; name: string; hint: string | null }[]
    >(sql());
  for (const r of rows) {
    if (!r.name) continue;
    map.set(key(r.kind, r.id), {
      kind: r.kind,
      id: r.id,
      name: r.name,
      ...(r.hint && { hint: r.hint }),
    });
  }
  return map;
}

/** A scheme's picks with their names, in the target's order (unknown ids left out). */
export function labelsFor(
  target: PromotionTarget | undefined,
  map: TargetLabelMap,
): TargetLabel[] {
  if (!target) return [];
  const out: TargetLabel[] = [];
  const add = (
    kind: TargetLabelKind,
    ids: readonly string[] | null | undefined,
  ) => {
    for (const id of ids ?? []) {
      const l = map.get(key(kind, id));
      if (l) out.push(l);
    }
  };
  add('category', target.categoryIds);
  add('item', target.menuItemIds);
  add('variant', target.variantIds);
  return out;
}

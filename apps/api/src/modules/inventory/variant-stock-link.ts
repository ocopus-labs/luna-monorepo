import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { BUSINESS_TYPE_VERTICALS, variantLabel } from '@ocopus/domain';
import { ZERO } from 'src/lib/inventory';
import { withCatalogScope } from 'src/modules/catalog';
import { InventoryService } from './inventory.service';

/**
 * A variant's own stock item + its 1 pc `replace` option recipe (CAT-9: how
 * the till, POs and transfers resolve a variant's stock, `Recipe{ownerType:
 * 'catalog_option', menuItemId: item, optionId: variant}`).
 *
 * - RX-13: the outlet's variant generator links its own variants
 *   (`unusable: 'throw'`, 409 `VARIANT_GEN_STOCK_SKU_TAKEN`).
 * - RX-39: a **brand** variant gets its stock item at each retail outlet
 *   lazily, in the outlet's transaction, on the first stock touch there (a
 *   sale, a PO or goods receipt write, a transfer the outlet creates or
 *   receives); RX-40's per-outlet publish will call the same
 *   `ensureBrandVariantStockInTx`. Never refuses the touch: a SKU held by a
 *   stock item that can't be a variant's (`unusable: 'skip'`) leaves that
 *   variant unlinked, as it was, and a concurrent writer of the same SKU or
 *   recipe is absorbed (`skipDuplicates` + re-read), never a failed sale.
 */

/** The item a variant set belongs to (only what a stock item is named from). */
export interface VariantStockItem {
  id: string;
  name: string;
  styleCode?: string | null;
  variantAxes?: Array<{ key: string; label: string }>;
}

export interface VariantStockVariant {
  id: string;
  values: Record<string, string>;
  sku?: string | null;
  barcode?: string | null;
  barcodeFormat?: string | null;
}

export interface VariantStockTarget {
  item: VariantStockItem;
  variants: readonly VariantStockVariant[];
  /** The stock item's category (the catalog category's name). */
  category: string;
}

export interface VariantStockLinkResult {
  /** Variants linked by this call. */
  linked: number;
  /** The stock items those links point at (new or reused). */
  inventoryItemIds: string[];
  /** The catalog items those variants belong to. */
  menuItemIds: string[];
}

const NONE: VariantStockLinkResult = {
  linked: 0,
  inventoryItemIds: [],
  menuItemIds: [],
};

const ITEM_FIELDS = {
  id: true,
  sku: true,
  isActive: true,
  baseUnit: true,
  kind: true,
} as const;

/** Only an active, piece-counted retail item can be a variant's stock. */
const usable = (f: { isActive: boolean; baseUnit: string; kind: string }) =>
  f.isActive && f.baseUnit === 'pc' && f.kind === 'retail';

/** One SKU token: upper case, `A–Z 0–9` only (the generator's rule). */
function skuToken(value: string): string {
  return value
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Give every variant of `targets` without a stock link its own stock item
 * (an active, piece-counted retail item already carrying the SKU is reused,
 * never duplicated) and a 1 pc `replace` option recipe. Set-based: one read
 * of the links, one of the SKUs, then `createMany` for items, recipes and
 * lines, whatever the number of items and variants.
 */
export async function linkVariantStockInTx(
  tx: Prisma.TransactionClient,
  businessId: string,
  targets: readonly VariantStockTarget[],
  userId: string | null,
  opts: {
    unusable: 'throw' | 'skip';
    /** The caller read under its lock that none of these has a link. */
    unlinked?: boolean;
  },
): Promise<VariantStockLinkResult> {
  const wanted = targets.flatMap((t) =>
    t.variants.map((v) => ({ target: t, variant: v })),
  );
  if (!wanted.length) return NONE;
  const linked = opts.unlinked
    ? []
    : await tx.recipe.findMany({
        where: {
          businessId,
          ownerType: 'catalog_option',
          menuItemId: { in: [...new Set(targets.map((t) => t.item.id))] },
          optionId: { in: wanted.map((w) => w.variant.id) },
        },
        select: { menuItemId: true, optionId: true },
      });
  const has = new Set(linked.map((r) => `${r.menuItemId}\u0000${r.optionId}`));
  let todo = wanted.filter(
    (w) => !has.has(`${w.target.item.id}\u0000${w.variant.id}`),
  );
  if (!todo.length) return NONE;

  const skuOf = (w: (typeof todo)[number]) =>
    w.variant.sku ??
    `${skuToken(w.target.item.styleCode ?? '') || 'VAR'}-${w.variant.id
      .replace(/-/g, '')
      .slice(0, 10)
      .toUpperCase()}`;
  // RX-39 (lazy, `skip`): a stock item whose SKU differs only in case is
  // the same stock (transfers match SKUs case-insensitively too).
  const lazy = opts.unusable === 'skip';
  const key = (sku: string) => (lazy ? sku.toLowerCase() : sku);
  const skus = [...new Set(todo.map(skuOf))];
  const found = await tx.inventoryItem.findMany({
    where: lazy
      ? {
          businessId,
          OR: skus.map((sku) => ({
            sku: { equals: sku, mode: 'insensitive' as const },
          })),
        }
      : { businessId, sku: { in: skus } },
    select: ITEM_FIELDS,
  });
  const bySku = new Map(found.map((f) => [key(f.sku), f]));
  // Only an active, piece-counted retail item can be a variant's stock.
  const unusable = found.filter((f) => !usable(f));
  if (unusable.length) {
    if (!lazy) {
      throw new ConflictException({
        code: 'VARIANT_GEN_STOCK_SKU_TAKEN',
        message: `A stock item that is archived, not counted in pieces or not a retail item already has the SKU ${unusable
          .slice(0, 3)
          .map((u) => u.sku)
          .join(', ')}. Rename it in Inventory, or change the variant’s SKU.`,
        details: { skus: unusable.slice(0, 20).map((u) => u.sku) },
      });
    }
    const skip = new Set(unusable.map((u) => key(u.sku)));
    todo = todo.filter((w) => !skip.has(key(skuOf(w))));
    if (!todo.length) return NONE;
  }

  const legacy = InventoryService.legacyColumns({
    stockBase: ZERO,
    parBase: ZERO,
    avgCostBase: ZERO,
    displayUnit: 'piece',
    isActive: true,
  });
  const created: Prisma.InventoryItemCreateManyInput[] = [];
  let links = todo.map((w) => {
    const sku = skuOf(w);
    const { item, category } = w.target;
    const v = w.variant;
    let inventoryItemId = bySku.get(key(sku))?.id;
    if (!inventoryItemId) {
      inventoryItemId = uuidv4();
      created.push({
        id: inventoryItemId,
        businessId,
        name: `${item.name} · ${variantLabel(
          { variantAxes: item.variantAxes ?? [] },
          { id: v.id, values: v.values },
        )}`.slice(0, 200),
        sku,
        barcode: v.barcode ?? null,
        barcodeFormat: v.barcode ? (v.barcodeFormat ?? null) : null,
        category: category || 'Retail',
        kind: 'retail',
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: '0',
        parBase: '0',
        avgCostBase: '0',
        trackStock: true,
        gatesAvailability: true,
        restockOnReturn: true,
        isActive: true,
        ...legacy,
        transactions: [],
        linkedMenuItems: [],
        alerts: [],
      });
      bySku.set(key(sku), {
        id: inventoryItemId,
        sku,
        isActive: true,
        baseUnit: 'pc',
        kind: 'retail',
      });
    }
    return {
      menuItemId: item.id,
      variantId: v.id,
      sku,
      recipeId: uuidv4(),
      inventoryItemId,
    };
  });
  if (created.length) {
    if (!lazy) {
      await tx.inventoryItem.createMany({ data: created });
    } else {
      // Lazy links run inside a sale: a writer that doesn't take the
      // per-outlet lock (Inventory › Add item, an import) may have taken a
      // SKU meanwhile. Never fail the sale for it: skip the duplicate and
      // link to whatever now holds the SKU (when it can be a variant's).
      const made = await tx.inventoryItem.createMany({
        data: created,
        skipDuplicates: true,
      });
      if (made.count < created.length) {
        const ours = new Set(created.map((c) => c.id));
        const now = await tx.inventoryItem.findMany({
          where: {
            businessId,
            OR: created.map((c) => ({
              sku: { equals: c.sku, mode: 'insensitive' as const },
            })),
          },
          select: ITEM_FIELDS,
        });
        const held = new Map(now.map((f) => [key(f.sku), f]));
        links = links.flatMap((l) => {
          if (!ours.has(l.inventoryItemId)) return [l];
          const f = held.get(key(l.sku));
          if (!f || !usable(f)) return [];
          return [{ ...l, inventoryItemId: f.id }];
        });
      }
    }
  }
  if (!links.length) return NONE;
  const recipeRows = links.map((l) => ({
    id: l.recipeId,
    businessId,
    ownerType: 'catalog_option',
    menuItemId: l.menuItemId,
    optionId: l.variantId,
    mode: 'replace',
    updatedBy: userId,
  }));
  if (!lazy) {
    await tx.recipe.createMany({ data: recipeRows });
  } else {
    // Same for the recipe (the recipe editor doesn't take the lock): a
    // variant linked meanwhile keeps that link; only our new recipes get
    // their line.
    const made = await tx.recipe.createMany({
      data: recipeRows,
      skipDuplicates: true,
    });
    if (made.count < recipeRows.length) {
      const kept = await tx.recipe.findMany({
        where: { businessId, id: { in: recipeRows.map((r) => r.id) } },
        select: { id: true },
      });
      const ids = new Set(kept.map((r) => r.id));
      links = links.filter((l) => ids.has(l.recipeId));
      if (!links.length) return NONE;
    }
  }
  await tx.recipeLine.createMany({
    data: links.map((l) => ({
      businessId,
      recipeId: l.recipeId,
      inventoryItemId: l.inventoryItemId,
      qty: '1.000',
      unit: 'pc',
      qtyBase: '1.000',
      sortOrder: 0,
    })),
  });
  return {
    linked: links.length,
    inventoryItemIds: [...new Set(links.map((l) => l.inventoryItemId))],
    menuItemIds: [...new Set(links.map((l) => l.menuItemId))],
  };
}

/**
 * The business types that get lazy brand-variant stock links: the retail
 * vertical. A variant is a retail SKU (restaurant sizes are modifiers); a
 * food brand that uses variants anyway never has its items sold out by a
 * stock item it didn't ask for.
 */
const LAZY_LINK_TYPES = Object.entries(BUSINESS_TYPE_VERTICALS)
  .filter(([, v]) => v === 'retail')
  .map(([t]) => t);

/** One (catalog item, variant) a stock touch names. */
export interface VariantRef {
  itemId: string;
  variantId: string;
}

interface BrandVariantRow {
  variantId: string;
  itemId: string;
  sku: string | null;
  barcode: string | null;
  barcodeFormat: string | null;
  itemName: string;
  styleCode: string | null;
  category: string | null;
  axes: Array<{ key: string; label: string }> | null;
  values: Record<string, string> | null;
}

/**
 * The brand variants among `refs` that the outlet reads (its brand catalog,
 * LOC-1 read scope; a live brand item) and has no stock link for, at a
 * retail outlet. One statement. An own variant, another brand's, an
 * archived item's, an already-linked one, or one whose SKU an unusable
 * stock item holds is absent.
 */
async function unlinkedBrandVariants(
  tx: Prisma.TransactionClient,
  businessId: string,
  refs: readonly VariantRef[],
): Promise<BrandVariantRow[]> {
  return tx.$queryRaw<BrandVariantRow[]>(
    withCatalogScope(
      businessId,
      Prisma.sql`
      SELECT v.id AS "variantId", v.item_id AS "itemId", v.sku, v.barcode,
             v.barcode_format AS "barcodeFormat", i.name AS "itemName",
             i.style_code AS "styleCode", cc.name AS category,
             (SELECT json_agg(json_build_object('key', a.key, 'label', a.label)
                              ORDER BY a.position, a.key)
                FROM catalog_item_axes a
               WHERE a.catalog_id = v.catalog_id AND a.item_id = v.item_id) AS axes,
             (SELECT json_object_agg(vv.axis_key, vv.value)
                FROM catalog_variant_values vv
               WHERE vv.catalog_id = v.catalog_id AND vv.variant_id = v.id) AS "values"
        FROM catalog_variants v
        JOIN catalog_scope s ON s.id = v.catalog_id
        JOIN catalogs c ON c.id = v.catalog_id AND c.franchise_id IS NOT NULL
        JOIN businesses biz ON biz.id = ${businessId}
                           AND biz.type = ANY(${LAZY_LINK_TYPES}::text[])
        JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
                            AND i.archived_at IS NULL
        LEFT JOIN catalog_categories cc ON cc.catalog_id = i.catalog_id
                                       AND cc.id = i.category_id
       WHERE (v.item_id, v.id) IN (SELECT * FROM unnest(
               ${refs.map((r) => r.itemId)}::text[],
               ${refs.map((r) => r.variantId)}::text[]))
         AND NOT EXISTS (
               SELECT 1 FROM recipes r
                WHERE r.business_id = ${businessId}
                  AND r.owner_type = 'catalog_option'
                  AND r.menu_item_id = v.item_id AND r.option_id = v.id)
         -- A SKU an unusable stock item holds would never link: leaving it
         -- out keeps every later sale of it off the outlet lock.
         AND NOT EXISTS (
               SELECT 1 FROM inventory_items ii
                WHERE ii.business_id = ${businessId} AND v.sku IS NOT NULL
                  AND lower(ii.sku) = lower(v.sku)
                  AND NOT (ii.is_active AND ii.base_unit = 'pc' AND ii.kind = 'retail'))
       ORDER BY v.item_id, v.sort_order, v.id`,
    ),
  );
}

/**
 * RX-39: give the brand variants among `refs` that have no stock link at
 * this outlet their own stock item + 1 pc recipe here, in the caller's
 * (outlet) transaction. Idempotent: an already-linked variant, an own
 * variant or one outside the outlet's brand catalog is left alone, and two
 * transactions linking the same outlet serialise on a per-outlet advisory
 * lock and re-check after it. A variant whose SKU an unusable stock item
 * holds stays unlinked (the touch goes on as before). Statements: one when
 * nothing needs a link; otherwise the lock, the re-check and a handful of
 * set-based writes.
 *
 * The new stock item starts at 0 pcs and gates availability like every
 * stock item (RX-13's decision): a sale before any stock is received
 * deducts it below zero and sells the variant out until stock arrives.
 */
export async function ensureBrandVariantStockInTx(
  tx: Prisma.TransactionClient,
  businessId: string,
  refs: readonly VariantRef[],
  userId: string | null,
): Promise<VariantStockLinkResult> {
  const unique = [
    ...new Map(
      refs
        .filter((r) => r.itemId && r.variantId)
        .map((r) => [`${r.itemId}\u0000${r.variantId}`, r]),
    ).values(),
  ];
  if (!unique.length) return NONE;
  if (!(await unlinkedBrandVariants(tx, businessId, unique)).length) {
    return NONE;
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`brand_variant_stock:${businessId}`}))`;
  // Re-read after the lock: a concurrent touch may have linked some.
  const rows = await unlinkedBrandVariants(tx, businessId, unique);
  if (!rows.length) return NONE;
  const byItem = new Map<
    string,
    VariantStockTarget & { variants: VariantStockVariant[] }
  >();
  for (const r of rows) {
    let t = byItem.get(r.itemId);
    if (!t) {
      t = {
        item: {
          id: r.itemId,
          name: r.itemName,
          styleCode: r.styleCode,
          variantAxes: r.axes ?? [],
        },
        variants: [],
        category: r.category ?? '',
      };
      byItem.set(r.itemId, t);
    }
    t.variants.push({
      id: r.variantId,
      values: r.values ?? {},
      sku: r.sku,
      barcode: r.barcode,
      barcodeFormat: r.barcodeFormat,
    });
  }
  return linkVariantStockInTx(tx, businessId, [...byItem.values()], userId, {
    unusable: 'skip',
    unlinked: true,
  });
}

/**
 * CQ-24: the `(item, variant)` refs RX-39 would link at `businessId` on its
 * first stock touch (`ensureBrandVariantStockInTx` links exactly these).
 * Read only; a transfer's source calls it, under `runCrossTenant`, for the
 * destination, to know a brand variant will land there.
 */
export async function linkableBrandVariants(
  db: Prisma.TransactionClient,
  businessId: string,
  refs: readonly VariantRef[],
): Promise<VariantRef[]> {
  if (!refs.length) return [];
  const rows = await unlinkedBrandVariants(db, businessId, refs);
  return rows.map((r) => ({ itemId: r.itemId, variantId: r.variantId }));
}

/** A client that can open a transaction (the service's), or a transaction. */
type StockLinkDb =
  | Prisma.TransactionClient
  | (Prisma.TransactionClient & {
      $transaction<T>(
        fn: (tx: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T>;
    });

/**
 * `ensureBrandVariantStockInTx` for a caller that may not be in a
 * transaction yet (a goods receipt scan, a transfer's line check): run it in
 * its own short outlet transaction, else in the caller's.
 */
export async function ensureBrandVariantStock(
  db: StockLinkDb,
  businessId: string,
  refs: readonly VariantRef[],
  userId: string | null,
): Promise<VariantStockLinkResult> {
  if (!refs.length) return NONE;
  if ('$transaction' in db && typeof db.$transaction === 'function') {
    return db.$transaction((tx) =>
      ensureBrandVariantStockInTx(tx, businessId, refs, userId),
    );
  }
  return ensureBrandVariantStockInTx(db, businessId, refs, userId);
}

/**
 * The (item, variant) refs whose variant has no option recipe among
 * `recipes` (what a stock touch would refuse as "no stock link").
 */
export function refsWithoutLink(
  refs: ReadonlyArray<{ catalogItemId: string; variantId?: string | null }>,
  recipes: ReadonlyArray<{
    ownerType: string;
    menuItemId: string | null;
    optionId: string | null;
  }>,
): VariantRef[] {
  return refs.flatMap((r) =>
    r.variantId &&
    !recipes.some(
      (x) =>
        x.ownerType === 'catalog_option' &&
        x.menuItemId === r.catalogItemId &&
        x.optionId === r.variantId,
    )
      ? [{ itemId: r.catalogItemId, variantId: r.variantId }]
      : [],
  );
}

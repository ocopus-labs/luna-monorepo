import { Prisma } from '@prisma/client';
import { policyOf, priceBand, type BrandPolicy } from './catalog-policy';
import type { RawDb } from './catalog-rows.store';
import { withCatalogScope } from './catalog-scope';

/**
 * RX-40 (franchise-plan F8): what an outlet's menu screens need to mark brand
 * items and offer overrides within the brand policy. Read-only, one
 * statement each, always through the outlet's catalog scope (its own catalog
 * ∪ its franchise's brand catalog in the same currency, LOC-1): another
 * brand's rows, another currency's or another outlet's overrides are never
 * reachable. The override write path (`writeOutletOverride`) stays the only
 * place the policy is enforced; this only lets the screen say so first.
 */

/** A brand item the outlet hid (absent from its menu, so listed here). */
export interface BrandHiddenItem {
  id: string;
  name: string;
}

export interface OutletBrandView {
  franchiseId: string;
  brandName: string;
  currency: string;
  policy: BrandPolicy;
  /**
   * Live brand items this outlet reads (an own twin wins and is left out),
   * hidden ones included (they are also in `hidden`).
   */
  itemIds: string[];
  /** Live brand items this outlet hid. */
  hidden: BrandHiddenItem[];
}

/** The brand price, the band around it and the outlet's override of one target. */
export interface BrandTargetView {
  id: string;
  /** Decimal string: the brand's price (a variant's own, else its item's). */
  brandPrice: string;
  /** Decimal string; null = no MRP (a variant: its own, else its item's). */
  mrp: string | null;
  /** The outlet's price override; null = the brand price. */
  price: string | null;
  /** The outlet's availability override; null = the brand's. */
  isAvailable: boolean | null;
  hidden: boolean;
  /** `band` only: the inclusive range an override must sit in (decimal strings). */
  band: { min: string; max: string } | null;
}

export interface BrandVariantView extends BrandTargetView {
  values: Record<string, string>;
  sku: string | null;
  barcode: string | null;
}

export interface OutletBrandItemView extends BrandTargetView {
  name: string;
  sku: string | null;
  barcode: string | null;
  policy: BrandPolicy;
  variants: BrandVariantView[];
}

const dec = (v: string | null | undefined): string | null =>
  v == null ? null : new Prisma.Decimal(v).toString();

function bandOf(
  policy: BrandPolicy,
  brandPrice: string,
): { min: string; max: string } | null {
  if (policy.pricePolicy !== 'band' || policy.lockedFields.includes('price')) {
    return null;
  }
  const { min, max } = priceBand(brandPrice, policy.priceBandPct ?? '0');
  return { min: min.toString(), max: max.toString() };
}

/** An own row with the same id wins over the brand one (LOC-1). */
const NO_OWN_TWIN = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM catalog_items t JOIN catalog_scope s2 ON s2.id = t.catalog_id
   WHERE t.catalog_id <> c.id AND t.id = i.id)`;

/**
 * The outlet's brand catalog (policy, brand name) and the ids of the live
 * brand items it reads; null when it has none (not a member, no brand
 * catalog, another currency).
 */
export async function readOutletBrandView(
  db: RawDb,
  businessId: string,
): Promise<OutletBrandView | null> {
  const [row] = await db.$queryRaw<
    Array<{
      franchiseId: string;
      brandName: string;
      currency: string;
      pricePolicy: string;
      priceBandPct: string | null;
      lockedFields: string[] | null;
      itemIds: string[] | null;
      hidden: BrandHiddenItem[] | null;
    }>
  >(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT c.franchise_id AS "franchiseId", f.name AS "brandName",
             c.currency, c.price_policy AS "pricePolicy",
             c.price_band_pct::text AS "priceBandPct", c.locked_fields AS "lockedFields",
             (SELECT array_agg(i.id ORDER BY i.id) FROM catalog_items i
               WHERE i.catalog_id = c.id AND i.archived_at IS NULL AND ${NO_OWN_TWIN}
             ) AS "itemIds",
             (SELECT json_agg(json_build_object('id', i.id, 'name', i.name) ORDER BY i.name, i.id)
                FROM catalog_items i
                JOIN catalog_outlet_overrides o
                  ON o.business_id = ${businessId} AND o.catalog_id = i.catalog_id
                 AND o.target_kind = 'item' AND o.target_id = i.id AND o.hidden
               WHERE i.catalog_id = c.id AND i.archived_at IS NULL AND ${NO_OWN_TWIN}
             ) AS hidden
        FROM catalogs c
        JOIN catalog_scope s ON s.id = c.id
        JOIN franchises f ON f.id = c.franchise_id
       WHERE c.franchise_id IS NOT NULL`,
    ),
  );
  if (!row) return null;
  return {
    franchiseId: row.franchiseId,
    brandName: row.brandName,
    currency: row.currency,
    policy: policyOf(row),
    itemIds: row.itemIds ?? [],
    hidden: row.hidden ?? [],
  };
}

interface TargetRow {
  brandPrice: string;
  mrp: string | null;
  ovPrice: string | null;
  ovAvailable: boolean | null;
  ovHidden: boolean | null;
}

function targetOf(
  id: string,
  policy: BrandPolicy,
  r: TargetRow,
): BrandTargetView {
  const brandPrice = dec(r.brandPrice) ?? '0';
  const mrp = dec(r.mrp);
  return {
    id,
    brandPrice,
    mrp: mrp !== null && new Prisma.Decimal(mrp).gt(0) ? mrp : null,
    price: dec(r.ovPrice),
    isAvailable: r.ovAvailable ?? null,
    hidden: r.ovHidden ?? false,
    band: bandOf(policy, brandPrice),
  };
}

/**
 * RX-39: a variant override above its MRP is refused, so the band a variant
 * offers stops at the MRP.
 */
function capAtMrp(t: BrandTargetView): BrandTargetView {
  if (!t.band || t.mrp === null) return t;
  const cap = new Prisma.Decimal(t.mrp);
  if (!new Prisma.Decimal(t.band.max).gt(cap)) return t;
  // An MRP below the band's floor leaves no price to offer (the server
  // refuses each one and says why): no range rather than min > max.
  if (new Prisma.Decimal(t.band.min).gt(cap)) return { ...t, band: null };
  return { ...t, band: { min: t.band.min, max: cap.toString() } };
}

/**
 * One live brand item at this outlet: its brand price and MRP, each
 * variant's (own, else the item's), the outlet's overrides of each and the
 * band they must sit in. null when the id isn't a live brand item the
 * outlet reads (own items, other brands, archived items).
 */
export async function readOutletBrandItem(
  db: RawDb,
  businessId: string,
  itemId: string,
): Promise<OutletBrandItemView | null> {
  const [row] = await db.$queryRaw<
    Array<
      TargetRow & {
        name: string;
        sku: string | null;
        barcode: string | null;
        pricePolicy: string;
        priceBandPct: string | null;
        lockedFields: string[] | null;
        variants: Array<
          TargetRow & {
            id: string;
            sku: string | null;
            barcode: string | null;
            values: Record<string, string> | null;
          }
        > | null;
      }
    >
  >(
    withCatalogScope(
      businessId,
      Prisma.sql`SELECT i.name, i.sku, i.barcode, i.price::text AS "brandPrice",
             NULLIF(i.mrp, 0)::text AS mrp,
             o.price::text AS "ovPrice", o.is_available AS "ovAvailable", o.hidden AS "ovHidden",
             c.price_policy AS "pricePolicy", c.price_band_pct::text AS "priceBandPct",
             c.locked_fields AS "lockedFields",
             (SELECT json_agg(json_build_object(
                       'id', v.id, 'sku', v.sku, 'barcode', v.barcode,
                       'brandPrice', COALESCE(v.price, i.price)::text,
                       'mrp', NULLIF(COALESCE(NULLIF(v.mrp, 0), i.mrp), 0)::text,
                       'ovPrice', vo.price::text, 'ovAvailable', vo.is_available,
                       'ovHidden', vo.hidden,
                       'values', (SELECT json_object_agg(vv.axis_key, vv.value)
                                    FROM catalog_variant_values vv
                                   WHERE vv.catalog_id = v.catalog_id AND vv.variant_id = v.id))
                     ORDER BY v.sort_order, v.id)
                FROM catalog_variants v
                LEFT JOIN catalog_outlet_overrides vo
                  ON vo.business_id = ${businessId} AND vo.catalog_id = v.catalog_id
                 AND vo.target_kind = 'variant' AND vo.target_id = v.id
               WHERE v.catalog_id = i.catalog_id AND v.item_id = i.id) AS variants
        FROM catalogs c
        JOIN catalog_scope s ON s.id = c.id
        JOIN catalog_items i ON i.catalog_id = c.id AND i.id = ${itemId}
                            AND i.archived_at IS NULL
        LEFT JOIN catalog_outlet_overrides o
          ON o.business_id = ${businessId} AND o.catalog_id = c.id
         AND o.target_kind = 'item' AND o.target_id = i.id
       WHERE c.franchise_id IS NOT NULL AND ${NO_OWN_TWIN}`,
    ),
  );
  if (!row) return null;
  const policy = policyOf(row);
  return {
    ...targetOf(itemId, policy, row),
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    policy,
    variants: (row.variants ?? []).map((v) => ({
      ...capAtMrp(targetOf(v.id, policy, v)),
      values: v.values ?? {},
      sku: v.sku,
      barcode: v.barcode,
    })),
  };
}

import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { catalogCodeTaken, leftoverCodes } from './catalog-code-taken';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import type { MenuData, MenuResponse } from 'src/modules/menu';
import { stableStringify } from './catalog-normalise';
import { changedItemIds } from './catalog-delta';
import {
  assertOverrideAllowed,
  DEFAULT_LOCKED_FIELDS,
  mergePolicy,
  policyOf,
  type BrandPolicy,
  type OverrideFields,
} from './catalog-policy';
import {
  applyRowDiff,
  CatalogRowVersionError,
  loadBrandCatalogRows,
  type RawDb,
} from './catalog-rows.store';
import { brandOwner, withCatalogScope } from './catalog-scope';
import {
  assembleMenu,
  explodeMenu,
  liveCodes,
  variantCodes,
  type CatalogHeadInfo,
  type RowSet,
} from './catalog-shape';
import { planRowWrite } from './catalog-writer';
import {
  canonicaliseMoney,
  checkExpectedVersions,
  CatalogRepository,
  NO_BRAND_CONTEXT,
  type CatalogMutation,
  menuDataOf,
  NO_CATALOG_CHANGE,
  priceDrift,
  type CatalogWriteResult,
  type ExpectedVersion,
} from './catalog.repository';

/**
 * A brand catalog has no head row of its own (each member outlet's head
 * carries its revision); its assembled menu reports this neutral head.
 */
const BRAND_HEAD: CatalogHeadInfo = { revision: 0, menuVersion: 1 };

/**
 * A brand write bumps every member outlet (a menu read and a price book
 * each, §3.5): a wider budget than one outlet's write (~50 outlets).
 */
const BRAND_TX = { timeout: 120_000, maxWait: 10_000 } as const;
const OVERRIDE_TX = { timeout: 30_000, maxWait: 10_000 } as const;

/** One member outlet whose revision a brand change moved. */
export interface MemberBump {
  businessId: string;
  revision: number;
}

export interface BrandCatalogInfo extends BrandPolicy {
  id: string;
  franchiseId: string;
  currency: string;
}

export interface BrandWriteResult<T> extends CatalogWriteResult<T> {
  /** The member outlets bumped (emit `catalog:changed` for each after commit). */
  members: MemberBump[];
}

interface BrandLock extends BrandCatalogInfo {
  pricePolicy: BrandPolicy['pricePolicy'];
}

/** Sqlstate of a raw-SQL error (Prisma puts it in meta). */
function isUniqueViolation(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta: Record<string, unknown> | undefined = e.meta;
    const code =
      meta?.code ??
      (meta?.driverAdapterError as { cause?: { originalCode?: string } })?.cause
        ?.originalCode;
    return code === '23505' || /\b23505\b|unique constraint/i.test(e.message);
  }
  return false;
}

/**
 * CAT-8 (foundations plan §3.2, §3.5; replaces franchise-plan F7's push):
 * the franchise's **brand catalog**, written as rows shared by every member
 * outlet, and the outlets' policy-checked overrides of it.
 *
 * Tenant isolation (§3.4): every brand method takes a `franchiseId` that an
 * HQ route has already checked with `validateFranchiseAccess` (franchise
 * owner); nothing here reads it from a body or an outlet route. Brand rows
 * are written only through the brand write scope (`catalogs.franchise_id`),
 * never through an outlet's. Override methods take the outlet's
 * `businessId` from a business route (guarded MANAGER+) and only ever reach
 * targets in that outlet's read scope.
 *
 * Lock order everywhere (§3.5): the brand `catalogs` row, then outlet heads
 * in business-id order. A brand write takes the brand row `FOR UPDATE`; an
 * override write takes it `FOR SHARE` (so a policy or brand-price change
 * can't slip between its check and its write) and then its own head.
 */
@Injectable()
export class BrandCatalogRepository {
  private readonly logger = new Logger(BrandCatalogRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogRepository,
  ) {}

  // ── HQ: the brand catalog ─────────────────────────────────────────────

  /** The brand catalog's row (policy, currency), or null when none yet. */
  async findBrandCatalog(
    franchiseId: string,
    db: RawDb = this.prisma,
    opts: { lock?: 'update' | 'share' } = {},
  ): Promise<BrandCatalogInfo | null> {
    const lock =
      opts.lock === 'update'
        ? Prisma.sql`FOR UPDATE`
        : opts.lock === 'share'
          ? Prisma.sql`FOR SHARE`
          : Prisma.empty;
    const [row] = await db.$queryRaw<
      Array<{
        id: string;
        franchiseId: string;
        currency: string;
        pricePolicy: string;
        priceBandPct: string | null;
        lockedFields: string[] | null;
      }>
    >`
      SELECT id, franchise_id AS "franchiseId", currency,
             price_policy AS "pricePolicy", price_band_pct::text AS "priceBandPct",
             locked_fields AS "lockedFields"
        FROM catalogs WHERE franchise_id = ${franchiseId}
       ${lock}`;
    if (!row) return null;
    return {
      id: row.id,
      franchiseId: row.franchiseId,
      currency: row.currency,
      ...policyOf(row),
    };
  }

  private async lockBrand(tx: RawDb, franchiseId: string): Promise<BrandLock> {
    const found = await this.findBrandCatalog(franchiseId, tx, {
      lock: 'update',
    });
    if (!found) {
      throw new NotFoundException(
        'This brand has no menu yet. Create the brand menu first.',
      );
    }
    return found;
  }

  /**
   * Create the franchise's brand catalog in `currency` (ISO 4217). Its
   * prices apply only at member outlets in the same currency (LOC-1 read
   * scope). Default policy (§9 Q7): free prices, brand identity fields
   * locked. Empty, so no outlet's effective catalog changes yet.
   */
  async createBrandCatalog(
    franchiseId: string,
    currency: string,
  ): Promise<BrandCatalogInfo> {
    const cur = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) {
      throw new BadRequestException(
        'currency must be a 3-letter ISO 4217 code',
      );
    }
    const n = await this.createBrandCatalogInTx(this.prisma, {
      franchiseId,
      currency: cur,
    });
    if (n !== 1) {
      throw new ConflictException('This brand already has a menu.');
    }
    return this.findBrandCatalog(franchiseId);
  }

  /**
   * The brand catalog row in `currency` (default policy), inside the
   * caller's transaction; 0 when the brand already has one. ML-5: a first
   * share starts the brand catalog in the source outlet's currency.
   */
  async createBrandCatalogInTx(
    db: RawDb,
    brand: { franchiseId: string; currency: string },
  ): Promise<number> {
    return db.$executeRaw`
      INSERT INTO catalogs (id, franchise_id, currency, price_policy, locked_fields, updated_at)
      VALUES (${randomUUID()}, ${brand.franchiseId}, ${brand.currency.toUpperCase()}, 'free',
              ${[...DEFAULT_LOCKED_FIELDS]}::text[], (now() AT TIME ZONE 'UTC'))
      ON CONFLICT (franchise_id) DO NOTHING`;
  }

  /** The brand catalog and its menu (rows with versions), for HQ. */
  async readBrandCatalog(
    franchiseId: string,
  ): Promise<{ catalog: BrandCatalogInfo; menu: MenuResponse }> {
    const catalog = await this.findBrandCatalog(franchiseId);
    if (!catalog) {
      throw new NotFoundException('This brand has no menu yet.');
    }
    const rows = await loadBrandCatalogRows(
      this.prisma,
      franchiseId,
      BRAND_HEAD,
    );
    return { catalog, menu: assembleMenu(rows) };
  }

  /**
   * §3.5 brand write, one transaction: lock the brand catalog row, read its
   * rows (versions checked against `expect`), apply `mutate` to the menu
   * assembled from them and write only the rows that changed (the CAT-3
   * writer's diff, bound to the brand write scope), re-apply the policy to
   * the outlets' overrides (a brand price change can move an override out
   * of the band), then lock every member outlet's head in id order and bump
   * each (revision, change feed, price book of its effective menu). Ids are
   * kept (rows are shared; nothing is copied). A removed item is archived,
   * never deleted, exactly as at an outlet.
   *
   * Outlet-only fields can't live on brand rows: a POS layout and
   * staff/resource eligibility are refused upstream and stripped here.
   */
  async writeBrand<T>(
    franchiseId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] } = {},
  ): Promise<BrandWriteResult<T>> {
    try {
      return await this.prisma.$transaction(
        (tx) => this.writeBrandInTx(tx, franchiseId, mutate, opts),
        BRAND_TX,
      );
    } catch (e) {
      if (e instanceof CatalogRowVersionError) {
        throw new ConflictException({
          code: 'CATALOG_VERSION_CONFLICT',
          message: 'This was changed by someone else. Reload it and try again.',
        });
      }
      if (isUniqueViolation(e)) throw catalogCodeTaken();
      throw e;
    }
  }

  /**
   * ML-5: `writeBrand` inside the caller's transaction (share: the outlets'
   * items are archived first in the same transaction, so their codes are
   * free when the brand rows take them). The caller locked the brand row
   * first (§3.5), maps errors with `catalogWriteError` and emits
   * `catalog:changed` for `members` after commit.
   */
  async writeBrandInExistingTx<T>(
    tx: Prisma.TransactionClient,
    franchiseId: string,
    mutate: CatalogMutation<T>,
  ): Promise<BrandWriteResult<T>> {
    return this.writeBrandInTx(tx, franchiseId, mutate, {});
  }

  private async writeBrandInTx<T>(
    tx: Prisma.TransactionClient,
    franchiseId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] },
  ): Promise<BrandWriteResult<T>> {
    const now = new Date().toISOString();
    const brand = await this.lockBrand(tx, franchiseId);
    const before = await loadBrandCatalogRows(tx, franchiseId, BRAND_HEAD);
    const current = assembleMenu(before);
    checkExpectedVersions(current, opts.expect ?? []);
    const draft = structuredClone(menuDataOf(current));
    const result = mutate(draft, NO_BRAND_CONTEXT);
    const unchanged = (): BrandWriteResult<T> => ({
      result: result as T,
      written: false,
      revision: 0,
      menu: current,
      changes: 0,
      members: [],
    });
    if (result === NO_CATALOG_CHANGE) {
      return { ...unchanged(), result: undefined as unknown as T };
    }

    stripOutletFields(draft);
    canonicaliseMoney(draft);
    const ex = explodeMenu(draft, {
      businessId: franchiseId,
      catalogId: brand.id,
      head: BRAND_HEAD,
      now,
      scopeKey: `f:${franchiseId}`,
    });
    if (ex.blocked) {
      throw new Error('brand catalog write produced a blocked row set');
    }
    if (ex.leftovers.length) {
      if (ex.leftovers.every((l) => l.reason === 'G4-duplicate-code')) {
        throw catalogCodeTaken(leftoverCodes(ex.leftovers));
      }
      throw new BadRequestException(
        `These values can't be stored: ${ex.leftovers
          .map((l) => l.path)
          .slice(0, 5)
          .join(', ')}`,
      );
    }
    const plan = planRowWrite(before, ex.rows, now);
    if (plan.changes === 0) return unchanged();

    await applyRowDiff(tx, brandOwner(franchiseId), brand.id, plan.diff);

    const menu = assembleMenu(plan.rows);
    // Backstop (money path): what the rows will charge is what the edit
    // said. Never expected to fire; a mismatch rolls the write back.
    const drift = priceDrift(draft, menuDataOf(menu));
    if (drift.length) {
      this.logger.error(
        `brand catalog write for ${franchiseId} would change prices: ${drift
          .slice(0, 3)
          .map((d) => d.path)
          .join(', ')}`,
      );
      throw new Error('brand catalog write would change prices');
    }
    const policyHit = await this.enforcePolicyInTx(tx, brand.id);
    await tx.$executeRaw`
      UPDATE catalogs SET updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${brand.id}`;

    // RX-39: a brand variant's codes are brand codes too (one namespace
    // with items, CAT-9): a member outlet's own item or variant carrying
    // one refuses the brand write.
    const oldCodes = liveBrandCodes(before);
    const newCodes = [...liveBrandCodes(plan.rows)].filter(
      (c) => !oldCodes.has(c),
    );
    const members = await this.catalog.bumpFranchiseMembersInTx(
      tx,
      franchiseId,
      {
        newIds: {
          items: plan.diff.items.insert.map((r) => r.id),
          categories: plan.diff.categories.insert.map((r) => r.id),
          modifierGroups: plan.diff.optionGroups.insert
            .filter((g) => !g.ownerItemId)
            .map((r) => r.id),
          groups: plan.diff.groups.insert.map((r) => r.id),
        },
        newCodes,
        // Catalog-write scale: when only items moved on the brand menu, each
        // member records them and patches its price book with them.
        itemIds: brandItemsOnlyChange(current, menu),
        fullFor: new Set(policyHit),
      },
    );
    return {
      result,
      written: true,
      revision: 0,
      menu,
      changes: plan.changes,
      members,
    };
  }

  /**
   * Update the brand's override policy, then bring every outlet override of
   * the brand catalog in line with it in the same transaction (a price now
   * locked or out of the band is cleared back to the brand price, a locked
   * hidden flag / sort order is cleared) and bump each outlet whose
   * overrides changed. Nothing else moves: an outlet's effective catalog
   * changes only where its overrides did.
   */
  async setBrandPolicy(
    franchiseId: string,
    patch: {
      pricePolicy?: string;
      priceBandPct?: number | null;
      lockedFields?: string[];
    },
  ): Promise<{ catalog: BrandCatalogInfo; members: MemberBump[] }> {
    return this.prisma.$transaction(async (tx) => {
      const brand = await this.lockBrand(tx, franchiseId);
      const next = mergePolicy(brand, patch);
      await tx.$executeRaw`
        UPDATE catalogs
           SET price_policy = ${next.pricePolicy},
               price_band_pct = ${next.priceBandPct}::numeric,
               locked_fields = ${next.lockedFields}::text[],
               updated_at = (now() AT TIME ZONE 'UTC')
         WHERE id = ${brand.id}`;
      const affected = await this.enforcePolicyInTx(tx, brand.id);
      const members: MemberBump[] = [];
      // Brand row held; heads in business-id order (§3.5).
      for (const businessId of affected) {
        members.push({
          businessId,
          revision: await this.catalog.bumpRevisionInTx(tx, businessId),
        });
      }
      return { catalog: { ...brand, ...next }, members };
    }, BRAND_TX);
  }

  /**
   * Clear every override field of the brand catalog `catalogId` that its
   * current policy refuses (one statement): a price under `locked` (or with
   * `price` locked) or outside the band around the brand price (or whose
   * target is gone), a `hidden` flag with `hidden` locked, a sort order with
   * `sortOrder` locked. Returns the outlets whose overrides changed, in id
   * order; the caller bumps them (a brand write bumps every member anyway).
   *
   * Franchise-wide by design: `catalogId` is the brand catalog an HQ route
   * locked; only its overrides are touched.
   */
  async enforcePolicyInTx(tx: RawDb, catalogId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ businessId: string }[]>`
      WITH pol AS (
        SELECT c.id, c.price_policy, c.price_band_pct, c.locked_fields
          FROM catalogs c
         WHERE c.id = ${catalogId} AND c.franchise_id IS NOT NULL
      ),
      ov AS (
        SELECT o.business_id, o.catalog_id, o.target_kind, o.target_id,
               o.price IS NOT NULL AND (
                 pol.price_policy = 'locked'
                 OR 'price' = ANY(pol.locked_fields)
                 OR (pol.price_policy = 'band' AND (
                   b.price IS NULL
                   OR o.price < b.price * (1 - pol.price_band_pct / 100)
                   OR o.price > b.price * (1 + pol.price_band_pct / 100)))
               ) OR COALESCE(o.price IS NOT NULL AND o.target_kind = 'variant'
                             AND b.mrp > 0 AND o.price > b.mrp, false) AS bad_price,
               o.hidden AND 'hidden' = ANY(pol.locked_fields) AS bad_hidden,
               o.sort_order IS NOT NULL AND 'sortOrder' = ANY(pol.locked_fields) AS bad_sort
          FROM catalog_outlet_overrides o
          JOIN pol ON pol.id = o.catalog_id
          CROSS JOIN LATERAL (
            SELECT CASE o.target_kind
                     WHEN 'item' THEN (SELECT i.price FROM catalog_items i
                                        WHERE i.catalog_id = o.catalog_id AND i.id = o.target_id
                                          AND i.archived_at IS NULL)
                     WHEN 'option' THEN (SELECT p.price FROM catalog_options p
                                          WHERE p.catalog_id = o.catalog_id AND p.id = o.target_id)
                     -- RX-39: a variant's brand price is its own, else its
                     -- (live) item's, as resolveTarget checks it.
                     WHEN 'variant' THEN (SELECT COALESCE(v.price, i.price)
                                            FROM catalog_variants v
                                            JOIN catalog_items i ON i.catalog_id = v.catalog_id
                                                                AND i.id = v.item_id
                                                                AND i.archived_at IS NULL
                                           WHERE v.catalog_id = o.catalog_id AND v.id = o.target_id)
                   END AS price,
                   -- RX-39: a variant override above its MRP (its own, else
                   -- its item's) can't be sold at (TAX-2): cleared too.
                   CASE o.target_kind
                     WHEN 'variant' THEN (SELECT COALESCE(NULLIF(v.mrp, 0), i.mrp)
                                            FROM catalog_variants v
                                            JOIN catalog_items i ON i.catalog_id = v.catalog_id
                                                                AND i.id = v.item_id
                                           WHERE v.catalog_id = o.catalog_id AND v.id = o.target_id)
                   END AS mrp
          ) b
      )
      UPDATE catalog_outlet_overrides o
         SET price = CASE WHEN ov.bad_price THEN NULL ELSE o.price END,
             hidden = CASE WHEN ov.bad_hidden THEN false ELSE o.hidden END,
             sort_order = CASE WHEN ov.bad_sort THEN NULL ELSE o.sort_order END,
             version = o.version + 1,
             updated_at = (now() AT TIME ZONE 'UTC')
        FROM ov
       WHERE o.business_id = ov.business_id AND o.catalog_id = ov.catalog_id
         AND o.target_kind = ov.target_kind AND o.target_id = ov.target_id
         AND (ov.bad_price OR ov.bad_hidden OR ov.bad_sort)
      RETURNING o.business_id AS "businessId"`;
    return [...new Set(rows.map((r) => r.businessId))].sort();
  }

  // ── Outlet: overrides of brand rows ───────────────────────────────────

  /**
   * The brand target `targetId` (an item or option) in the outlet's read
   * scope, with the brand policy, the brand catalog row share-locked. 404
   * when the outlet has no brand catalog (not a member, another currency)
   * or the brand catalog has no such live target; 400 when the id is the
   * outlet's own item/option (edit it directly; an own row also wins over a
   * brand twin on the wire).
   */
  private async resolveTarget(
    tx: RawDb,
    businessId: string,
    targetKind: 'item' | 'option' | 'variant',
    targetId: string,
    /** false: an archived brand item still resolves (removing its override). */
    requireLive = true,
  ): Promise<{
    catalogId: string;
    policy: BrandPolicy;
    brandPrice: string;
    /** RX-39: a variant's effective MRP (its own, else its item's); null = none. */
    mrp: string | null;
  }> {
    const table = Prisma.raw(
      targetKind === 'item'
        ? 'catalog_items'
        : targetKind === 'variant'
          ? 'catalog_variants'
          : 'catalog_options',
    );
    // CAT-9: a variant's brand price is its own, else its (live) item's.
    const brandPriceSql =
      targetKind === 'variant'
        ? Prisma.sql`(SELECT COALESCE(t.price, i.price)::text FROM catalog_variants t
             JOIN catalog_items i ON i.catalog_id = t.catalog_id AND i.id = t.item_id
                                 AND (i.archived_at IS NULL OR ${!requireLive})
            WHERE t.catalog_id = c.id AND t.id = ${targetId})`
        : null;
    // RX-39: a variant's MRP is its own (0 = none of its own), else its
    // item's; only a positive one is a ceiling.
    const mrpSql =
      targetKind === 'variant'
        ? Prisma.sql`(SELECT NULLIF(COALESCE(NULLIF(t.mrp, 0), i.mrp), 0)::text
             FROM catalog_variants t
             JOIN catalog_items i ON i.catalog_id = t.catalog_id AND i.id = t.item_id
            WHERE t.catalog_id = c.id AND t.id = ${targetId})`
        : Prisma.sql`NULL::text`;
    const live =
      targetKind === 'item' && requireLive
        ? Prisma.sql` AND t.archived_at IS NULL`
        : Prisma.empty;
    // Two statements on purpose. A row lock re-checks only the locked row
    // after waiting: in one statement, a subquery's brand price would come
    // from the snapshot taken *before* a concurrent brand write committed,
    // and an out-of-band override could pass. So: lock the brand row first
    // (waiting out any brand write), then read the policy and the target in
    // a second statement, whose snapshot sees that write.
    await tx.$queryRaw(
      withCatalogScope(
        businessId,
        Prisma.sql`SELECT c.id FROM catalogs c JOIN catalog_scope s ON s.id = c.id
         WHERE c.franchise_id IS NOT NULL
           FOR SHARE OF c`,
      ),
    );
    const [row] = await tx.$queryRaw<
      Array<{
        catalogId: string;
        pricePolicy: string;
        priceBandPct: string | null;
        lockedFields: string[] | null;
        brandPrice: string | null;
        mrp: string | null;
        ownTwin: boolean;
      }>
    >(
      withCatalogScope(
        businessId,
        Prisma.sql`SELECT c.id AS "catalogId", c.price_policy AS "pricePolicy",
               c.price_band_pct::text AS "priceBandPct", c.locked_fields AS "lockedFields",
               ${
                 brandPriceSql ??
                 Prisma.sql`(SELECT t.price::text FROM ${table} t
                 WHERE t.catalog_id = c.id AND t.id = ${targetId}${live})`
               } AS "brandPrice",
               ${mrpSql} AS mrp,
               EXISTS (SELECT 1 FROM ${table} t JOIN catalog_scope s2 ON s2.id = t.catalog_id
                        WHERE t.catalog_id <> c.id AND t.id = ${targetId}) AS "ownTwin"
          FROM catalogs c JOIN catalog_scope s ON s.id = c.id
         WHERE c.franchise_id IS NOT NULL`,
      ),
    );
    if (row?.ownTwin) {
      throw new BadRequestException(
        targetKind === 'option'
          ? 'This is your own option, not a brand option. Edit it directly.'
          : `This is your own ${targetKind}, not a brand ${targetKind}. Edit it directly.`,
      );
    }
    if (!row || row.brandPrice === null) {
      throw new NotFoundException(`No such brand ${targetKind} at this outlet`);
    }
    return {
      catalogId: row.catalogId,
      policy: policyOf(row),
      // numeric(14,4) text ("200.0000") as its canonical decimal ("200").
      brandPrice: new Prisma.Decimal(row.brandPrice).toString(),
      mrp: row.mrp == null ? null : new Prisma.Decimal(row.mrp).toString(),
    };
  }

  /**
   * Set the outlet's override of a brand item or option (price,
   * availability, hidden, sort order; a partial write keeps what it doesn't
   * name, `null` clears), checked against the brand policy under the brand
   * row's share lock, and bump the outlet's revision in the same
   * transaction (`writeOverrideInTx`).
   */
  async writeOutletOverride(
    businessId: string,
    targetKind: 'item' | 'option' | 'variant',
    targetId: string,
    fields: OverrideFields,
    updatedBy: string | null,
  ): Promise<{ revision: number; catalogId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.resolveTarget(tx, businessId, targetKind, targetId);
      assertOverrideAllowed(t.policy, t.brandPrice, fields);
      assertWithinMrp(t.mrp, fields);
      const revision = await this.catalog.writeOverrideInTx(tx, businessId, {
        catalogId: t.catalogId,
        targetKind,
        targetId,
        ...fields,
        updatedBy,
      });
      return { revision, catalogId: t.catalogId };
    }, OVERRIDE_TX);
  }

  /**
   * Remove the outlet's override of a brand item or option (back to the
   * brand's values; always allowed). `revision` undefined = there was none.
   */
  async deleteOutletOverride(
    businessId: string,
    targetKind: 'item' | 'option' | 'variant',
    targetId: string,
  ): Promise<{ revision: number | undefined }> {
    return this.prisma.$transaction(async (tx) => {
      const t = await this.resolveTarget(
        tx,
        businessId,
        targetKind,
        targetId,
        false,
      );
      const revision = await this.catalog.deleteOverrideInTx(tx, businessId, {
        catalogId: t.catalogId,
        targetKind,
        targetId,
      });
      return { revision };
    }, OVERRIDE_TX);
  }
}

/**
 * The barcode / SKU keys (`codesOf`) live on brand rows: live items' and
 * (RX-39) the variants of live items.
 */
export function liveBrandCodes(
  rows: Pick<RowSet, 'items' | 'variants'>,
): Set<string> {
  const live = new Set(
    rows.items.filter((i) => i.archivedAt === undefined).map((i) => i.id),
  );
  return new Set([
    ...liveCodes(rows.items),
    ...variantCodes(rows.variants.filter((v) => live.has(v.itemId))),
  ]);
}

/**
 * RX-39: a variant override price above the variant's MRP (its own, else
 * its item's) is refused: an MRP is a ceiling (TAX-2) and the till would
 * refuse every tax-inclusive sale at that price. Clearing is always allowed.
 */
function assertWithinMrp(mrp: string | null, fields: OverrideFields): void {
  if (mrp === null || fields.price === undefined || fields.price === null) {
    return;
  }
  const cap = new Prisma.Decimal(mrp);
  if (cap.gt(0) && new Prisma.Decimal(fields.price).gt(cap)) {
    throw new BadRequestException({
      code: 'CATALOG_PRICE_ABOVE_MRP',
      message: `This price is above the MRP of ${cap.toString()}. Enter the MRP or less.`,
      details: { mrp: cap.toString() },
    });
  }
}

/** Outlet-only data never lands on brand rows (backstop; refused upstream). */
function stripOutletFields(draft: MenuData): void {
  delete draft.posLayout;
  for (const item of draft.items) {
    const r = item as unknown as Record<string, unknown>;
    delete r.eligibleStaffIds;
    delete r.eligibleResourceIds;
  }
}

/**
 * Catalog-write scale: the brand items whose wire a brand write changed
 * (`changedItemIds` of the brand menu before and after), or `undefined`
 * when something beyond items moved (a category, a library or quick group)
 * or too many items changed: the members then take the full bump.
 */
export function brandItemsOnlyChange(
  before: MenuResponse,
  after: MenuResponse,
): string[] | undefined {
  const small = (m: MenuResponse) =>
    stableStringify([m.categories, m.modifierGroups, m.groups ?? []]);
  if (small(before) !== small(after)) return undefined;
  return changedItemIds(before, after) ?? undefined;
}

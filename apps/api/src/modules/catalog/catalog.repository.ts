import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { recordChange, recordMenuRevision } from 'src/lib/sync';
import { priceBookOf } from 'src/lib/sync/price-book';
import { PrismaService } from 'src/modules/prisma';
import type { MenuData, MenuResponse } from 'src/modules/menu';
import { planBusiness } from './catalog-backfill';
import { canonicalMenu, diffValues } from './catalog-normalise';
import { catalogReadSource, readMenu } from './catalog-reader';
import {
  applyRowDiff,
  CatalogRowVersionError,
  insertLeftovers,
  loadWritableCatalog,
  syncBrandPosTabsInTx,
  type RawDb,
  type RowDiff,
  type WritableCatalog,
} from './catalog-rows.store';
import { withCatalogScope } from './catalog-scope';
import {
  assembleMenu,
  catalogIdCollisions,
  codesOf,
  liveCodes,
  explodeMenu,
  hasCatalogIdCollisions,
  mergeRowSets,
  type CatalogHeadInfo,
  type CatalogIdCollisions,
  type PosTabRow,
  type RowSet,
} from './catalog-shape';
import { planRowWrite } from './catalog-writer';

/** The kinds of row an edit can name with `expectedVersion`. */
export type CatalogVersionedKind =
  'item' | 'category' | 'modifierGroup' | 'group';

export interface ExpectedVersion {
  kind: CatalogVersionedKind;
  id: string;
  /** Absent = no check (older clients): last writer wins for this row. */
  version?: number;
}

/** Returned by a mutation that decided nothing changes (no revision bump). */
export const NO_CATALOG_CHANGE: unique symbol = Symbol('NO_CATALOG_CHANGE');

/**
 * What a catalog mutation may need besides its draft (CAT-8b). The draft is
 * the writer's own catalog; the brand catalog's categories and quick groups
 * an outlet may lay out as POS tabs are here (empty outside a franchise and
 * on brand writes). Computed on first use.
 */
export interface CatalogMutationContext {
  readonly brandCategoryIds: ReadonlySet<string>;
  readonly brandGroupIds: ReadonlySet<string>;
}

/** A catalog edit: changes the draft in place, or says nothing changes. */
export type CatalogMutation<T> = (
  menu: MenuData,
  ctx: CatalogMutationContext,
) => T | typeof NO_CATALOG_CHANGE;

/** The context of a write with no brand catalog (brand writes, tests). */
export const NO_BRAND_CONTEXT: CatalogMutationContext = Object.freeze({
  brandCategoryIds: new Set<string>(),
  brandGroupIds: new Set<string>(),
});

export interface CatalogWriteResult<T> {
  /** What the mutation returned. */
  result: T;
  /** True when rows were written and the revision moved. */
  written: boolean;
  /** The revision after the write (unchanged when nothing was written). */
  revision: number;
  /** The menu as `GET …/menu` will now return it, with row versions. */
  menu: MenuResponse;
  /** Row statements' rows changed (for logs and tests). */
  changes: number;
  /** True when the rows were rebuilt from the JSON first (§3.5 step 2). */
  healed: boolean;
}

interface HeadLock {
  id: string;
  revision: number;
  rowsRevision: number | null;
  catalogId: string | null;
  ownCatalogId: string | null;
  menuVersion: string;
  lastPublished: string | null;
  /** The compat copy holds no entity at all (a head never written to). */
  emptyCopy: boolean | null;
}

/** Prisma surfaces a Postgres error from raw SQL with its SQLSTATE in meta. */
function sqlState(e: unknown): string | undefined {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta: Record<string, unknown> | undefined = e.meta;
    const code =
      meta?.code ??
      (meta?.driverAdapterError as { cause?: { originalCode?: string } })?.cause
        ?.originalCode;
    if (typeof code === 'string') return code;
    if (/\b23505\b|unique constraint/i.test(e.message)) return '23505';
  }
  return undefined;
}

const CATALOG_TX = { timeout: 30_000, maxWait: 10_000 } as const;

/**
 * The HTTP error a failed catalog write surfaces as: a row version moved
 * without the head lock (it can't through this repository) is a conflict,
 * never a 500; a duplicate barcode/SKU is a 409. Anything else as is.
 */
export function catalogWriteError(e: unknown): unknown {
  if (e instanceof CatalogRowVersionError) {
    return new ConflictException({
      code: 'CATALOG_VERSION_CONFLICT',
      message: 'This was changed by someone else. Reload it and try again.',
    });
  }
  if (sqlState(e) === '23505') {
    return new ConflictException(
      'A barcode or SKU in this change is already used by another item',
    );
  }
  return e;
}

/**
 * CAT-3 (foundations plan §3.5): every catalog write of a business, as rows.
 * One transaction per write:
 *
 * 1. lock the business's head row (`menu_items`, oldest, `FOR UPDATE`): it
 *    serialises catalog writes per business;
 * 2. self-heal: when the rows are behind the head (`rows_revision <
 *    revision`, i.e. a legacy JSON-only writer ran during a rolling deploy or
 *    after a rollback) or missing, re-explode the JSON compat copy into rows;
 * 3. read the business's own rows (one statement, local write scope) and
 *    check `expectedVersion` (409 `CATALOG_VERSION_CONFLICT`);
 * 4. apply the mutation to the menu assembled from those rows, explode it
 *    and write only the rows that changed, each versioned UPDATE checked at
 *    its read version;
 * 5. bump `revision`, set `rows_revision = revision` and the compat copy
 *    `menu_items.categories = assembleMenu(rows)` in one statement;
 * 6. `recordChange(menu)` and the price book of the new revision, built from
 *    the assembled menu.
 *
 * The caller emits `catalog:changed` after commit (unchanged). Image
 * uploads happen before (never inside the transaction).
 *
 * Only the business's **own** catalog is ever written: the brand catalog is
 * outside the write scope, so a member outlet can't edit it through an
 * outlet route (brand writes are CAT-8, HQ only). The compat copy is the own
 * catalog's rows (what a pre-CAT-3 build reads). LOC-1: the writer also reads
 * (same statement) the brand rows and the outlet overrides, builds the price
 * book of the new revision from the **effective** menu (own ∪ brand,
 * overrides applied: what `GET …/menu` serves) and refuses a new own row
 * whose wire id a brand row uses (409 `CATALOG_ID_COLLISION`).
 *
 * LOC-1 revision rules (the menu caches and the price book follow the head's
 * revision, so anything that changes an outlet's effective catalog must move
 * it, in the transaction that made the change): a catalog write bumps its
 * business; an override write bumps its outlet (`writeOverrideInTx`); a brand
 * write bumps every member outlet (`bumpFranchiseMembersInTx`); a franchise
 * join or leave bumps the outlet (`lockBrandCatalogsInTx` +
 * `bumpRevisionInTx`).
 */
@Injectable()
export class CatalogRepository {
  private readonly logger = new Logger(CatalogRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async write<T>(
    businessId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] } = {},
  ): Promise<CatalogWriteResult<T>> {
    try {
      return await this.prisma.$transaction(
        (tx) => this.writeInTx(tx, businessId, mutate, opts),
        CATALOG_TX,
      );
    } catch (e) {
      throw catalogWriteError(e);
    }
  }

  /**
   * `write` inside the caller's transaction (CAT-8b adopt: the item archive,
   * the recipe re-point and the alias commit together). The caller maps
   * errors with `catalogWriteError` and emits `catalog:changed` after commit.
   */
  async writeInExistingTx<T>(
    tx: Prisma.TransactionClient,
    businessId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] } = {},
  ): Promise<CatalogWriteResult<T>> {
    return this.writeInTx(tx, businessId, mutate, opts);
  }

  /** The head row of the business, locked (`FOR UPDATE`); created when missing. */
  async lockHeadInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
  ): Promise<{ revision: number; rowsCurrent: boolean }> {
    const head = await this.lockHead(tx, businessId);
    return {
      revision: head.revision,
      rowsCurrent:
        head.catalogId !== null &&
        head.catalogId === head.ownCatalogId &&
        head.rowsRevision === head.revision,
    };
  }

  private async writeInTx<T>(
    tx: Prisma.TransactionClient,
    businessId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] },
  ): Promise<CatalogWriteResult<T>> {
    const now = new Date().toISOString();
    const head = await this.lockHead(tx, businessId);
    const catalogId =
      head.ownCatalogId ?? (await this.createCatalog(tx, businessId));
    const info: CatalogHeadInfo = {
      revision: head.revision,
      menuVersion: Number(head.menuVersion),
      ...(head.lastPublished && { lastPublished: head.lastPublished }),
    };

    const loaded = await loadWritableCatalog(tx, businessId, info);
    let before = loaded.rows;
    let healed = false;
    let changes = 0;
    // §3.5 step 2. A head naming another catalog than the business's own is
    // never trusted: the rows are rebuilt into the own catalog.
    if (
      head.catalogId !== catalogId ||
      head.rowsRevision === null ||
      head.rowsRevision < head.revision
    ) {
      const plan = await this.heal(
        tx,
        businessId,
        catalogId,
        head,
        info,
        before,
        now,
      );
      before = plan.rows;
      changes += plan.changes;
      healed = true;
    }

    const current = assembleMenu(before);
    checkExpectedVersions(current, opts.expect ?? []);
    const draft = structuredClone(menuDataOf(current));
    // CAT-8b: the outlet's POS tabs naming brand categories / quick groups
    // are part of its layout; the mutation sees the whole layout.
    const layout = brandLayout(before, loaded, catalogId);
    withBrandTabs(draft, loaded.brand.posTabs);
    const result = mutate(draft, layout.ctx);

    if (result === NO_CATALOG_CHANGE) {
      if (healed) await this.markRowsCurrent(tx, businessId, head, catalogId);
      return {
        result: undefined as unknown as T,
        written: false,
        revision: head.revision,
        menu: current,
        changes,
        healed,
      };
    }

    // CAT-8b: brand tabs leave the draft (the own rows can't hold them) and
    // are written beside the own diff, validated against the brand rows read
    // under the lock.
    const brandTabs = splitBrandTabs(
      draft,
      businessId,
      loaded.brand.posTabs,
      layout,
    );
    // Float noise from a client's arithmetic (3.4499999999999997) is the
    // 4-decimal value it stands for; anything still unstorable is refused.
    canonicaliseMoney(draft);
    const ex = explodeMenu(draft, {
      businessId,
      catalogId,
      head: info,
      now,
    });
    if (ex.blocked) {
      // A mutation can't create duplicate option ids (menu-option-ids
      // reconciles them); this is a bug, never user input.
      throw new Error('catalog write produced a blocked row set');
    }
    // The rows are the truth now: a value they can't hold (a price beyond
    // numeric(14,4), a duplicate code) is refused, never dropped or stored
    // as 0. The menu read from rows has none, so it came from this edit.
    if (ex.leftovers.length) {
      if (ex.leftovers.every((l) => l.reason === 'G4-duplicate-code')) {
        throw new ConflictException(
          'A barcode or SKU in this change is already used by another item',
        );
      }
      throw new BadRequestException(
        `These values can't be stored: ${ex.leftovers
          .map((l) => l.path)
          .slice(0, 5)
          .join(', ')}`,
      );
    }
    const plan = planRowWrite(before, ex.rows, now);
    const tabChanges = brandTabChanges(loaded.brand.posTabs, brandTabs);
    if (plan.changes === 0 && tabChanges === 0) {
      if (healed) await this.markRowsCurrent(tx, businessId, head, catalogId);
      return {
        result,
        written: false,
        revision: head.revision,
        menu: current,
        changes,
        healed,
      };
    }
    // LOC-1: a new own row must not take a wire id the brand catalog uses
    // (the wire carries no catalog; reads would drop the brand row).
    assertNoNewIdCollisions(plan.diff, loaded.brand, before);
    await this.assertNoAdoptedRevived(tx, businessId, plan.diff, before);
    await syncBrandPosTabsInTx(
      tx,
      businessId,
      loaded.brand.posTabs,
      brandTabs,
      'delete',
    );
    await applyRowDiff(tx, businessId, catalogId, plan.diff);
    await syncBrandPosTabsInTx(
      tx,
      businessId,
      loaded.brand.posTabs,
      brandTabs,
      'upsert',
    );
    changes += plan.changes + tabChanges;

    const revision = head.revision + 1;
    plan.rows.head = { ...info, revision };
    const menu = assembleMenu(plan.rows);
    const compat = menuDataOf(menu);
    // Backstop (money path): what the rows will charge is what the edit
    // said. Never expected to fire; a mismatch rolls the write back.
    const drift = diffValues(
      canonicalMenu(priceBookOf(draft)),
      canonicalMenu(priceBookOf(compat)),
    );
    if (drift.length) {
      this.logger.error(
        `catalog write for ${businessId} would change prices: ${drift
          .slice(0, 3)
          .map((d) => d.path)
          .join(', ')}`,
      );
      throw new Error('catalog write would change prices');
    }
    await tx.$executeRaw`
      UPDATE menu_items
         SET categories = ${JSON.stringify(compat)}::jsonb,
             revision = ${revision},
             rows_revision = ${revision},
             catalog_id = ${catalogId},
             updated_at = (now() AT TIME ZONE 'UTC')
       WHERE id = ${head.id} AND business_id = ${businessId}`;
    // OFF-02a: the change feed row and the price book of this revision
    // commit with it (offline-write-brief §4.1, §5.2). LOC-1: the price book
    // is the effective menu's (own ∪ brand, overrides applied), exactly what
    // `GET …/menu` serves at this revision; for a business with no brand
    // catalog and no overrides that is the compat copy itself.
    await recordChange(tx, {
      businessId,
      entity: 'menu',
      entityId: head.id,
      op: 'upsert',
      version: revision,
    });
    await recordMenuRevision(
      tx,
      businessId,
      revision,
      // Under the CATALOG_READS=json kill switch reads serve the compat
      // copy, so the price book must be that too.
      catalogReadSource() === 'json'
        ? compat
        : effectiveMenuData(
            plan.rows,
            { ...loaded, brand: { ...loaded.brand, posTabs: brandTabs } },
            catalogId,
            compat,
          ),
    );
    return { result, written: true, revision, menu, changes, healed };
  }

  // ── LOC-1: revisions moved by the effective catalog ───────────────────

  /**
   * Bump the business's catalog revision without changing its own rows,
   * because its **effective** catalog changed: a brand-catalog write
   * reaching it (`bumpFranchiseMembersInTx`), an override write
   * (`writeOverrideInTx`), or a franchise join / leave (`lockBrandCatalogsInTx`
   * first, then the membership update, then this, in one transaction).
   *
   * Under the head lock: `revision + 1` (and `rows_revision` with it when the
   * rows were current, so reads stay on the rows), the change-feed row, and
   * the price book of the new revision built from what `GET …/menu` now
   * serves (one `readMenu` inside the transaction). The head's stamp moves
   * with the revision, so every per-process menu cache refetches. A business
   * without a head gets one (empty, on fresh empty rows), so a new outlet
   * joining a brand sees the brand items at once.
   *
   * It never heals stale rows (a legacy JSON-only write behind the rows):
   * those keep serving the compat copy, and the price book is the copy's,
   * until the next catalog write rebuilds them. So a membership change can't
   * be refused by `CATALOG_REPAIR_REQUIRED`.
   *
   * The caller emits `catalog:changed` after commit (`emitCatalogChanged`
   * with every scope).
   */
  async bumpRevisionInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
  ): Promise<number> {
    const head = await this.lockHead(tx, businessId);
    const catalogId =
      head.ownCatalogId ?? (await this.createCatalog(tx, businessId));
    const revision = head.revision + 1;
    // Fresh = the rows reflect the head; an empty head never written by the
    // catalog writer (just created, or created by publish) is fresh too: its
    // rows (none) equal its copy (empty).
    const fresh =
      (head.catalogId === catalogId && head.rowsRevision === head.revision) ||
      (head.catalogId === null && head.emptyCopy === true);
    await tx.$executeRaw`
      UPDATE menu_items
         SET revision = ${revision},
             rows_revision = CASE WHEN ${fresh} THEN ${revision} ELSE rows_revision END,
             catalog_id = CASE WHEN ${fresh} THEN ${catalogId} ELSE catalog_id END,
             updated_at = (now() AT TIME ZONE 'UTC')
       WHERE id = ${head.id} AND business_id = ${businessId}`;
    await recordChange(tx, {
      businessId,
      entity: 'menu',
      entityId: head.id,
      op: 'upsert',
      version: revision,
    });
    // What the reads serve now (rows or, when stale, the copy): one statement.
    const menu = await readMenu(tx, businessId, {
      source: catalogReadSource(),
    });
    await recordMenuRevision(tx, businessId, revision, menuDataOf(menu));
    return revision;
  }

  /** `bumpRevisionInTx` in its own transaction; returns the new revision. */
  async bumpRevision(businessId: string): Promise<number> {
    return this.prisma.$transaction(
      (tx) => this.bumpRevisionInTx(tx, businessId),
      CATALOG_TX,
    );
  }

  /**
   * Lock the brand catalog rows of these franchises (`FOR UPDATE`, id order;
   * franchises without one lock nothing). Brand writes and franchise
   * joins/leaves take it **before** any outlet head (§3.5 lock order: brand
   * catalog, then heads in id order), so a join can't miss a concurrent
   * brand write's revision bump, and nothing deadlocks.
   */
  async lockBrandCatalogsInTx(
    tx: Prisma.TransactionClient,
    franchiseIds: readonly (string | null | undefined)[],
  ): Promise<string[]> {
    const ids = [
      ...new Set(franchiseIds.filter((f): f is string => !!f)),
    ].sort();
    if (!ids.length) return [];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogs
       WHERE franchise_id = ANY(${ids}::text[])
       ORDER BY id
       FOR UPDATE`;
    return rows.map((r) => r.id);
  }

  /**
   * §3.5 brand writes (CAT-8 calls this in the transaction that wrote the
   * brand rows): lock the brand catalog, then bump every member outlet's
   * revision in business-id order, each with its own change-feed row and
   * price book. Returns what to emit `catalog:changed` for after commit.
   */
  async bumpFranchiseMembersInTx(
    tx: Prisma.TransactionClient,
    franchiseId: string,
    opts: {
      /**
       * Wire ids the brand write just created: refused (409
       * `CATALOG_ID_COLLISION`, rolling the brand write back) when a member
       * outlet's own catalog uses one. Checked after every member head is
       * locked, so an outlet write racing the brand write has either
       * committed (and is seen here) or waits and then sees the brand row in
       * its own read (its own check refuses it).
       */
      newIds?: Parameters<CatalogRepository['brandIdCollisionsInTx']>[2];
      /**
       * CAT-8: barcodes / SKUs newly live on brand items, as `codesOf`
       * keys (`b:<barcode>`, `s:<sku>`): refused (409,
       * rolling the brand write back) when a member outlet's own live item
       * carries one (local would win and hide the brand item). Checked under
       * the same locks as `newIds`.
       */
      newCodes?: readonly string[];
    } = {},
  ): Promise<Array<{ businessId: string; revision: number }>> {
    await this.lockBrandCatalogsInTx(tx, [franchiseId]);
    const members = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM businesses WHERE franchise_id = ${franchiseId} ORDER BY id`;
    if (members.length) {
      // Every member head, in business-id order (§3.5 lock order).
      await tx.$queryRaw`
        SELECT h.id FROM menu_items h
         WHERE h.business_id = ANY(${members.map((m) => m.id)}::text[])
         ORDER BY h.business_id, h.created_at, h.id
           FOR UPDATE`;
    }
    if (opts.newIds) {
      const hit = await this.brandIdCollisionsInTx(
        tx,
        franchiseId,
        opts.newIds,
      );
      if (hasCatalogIdCollisions(hit)) {
        throw new ConflictException({
          code: 'CATALOG_ID_COLLISION',
          message:
            'This id is already used by an item of one of your outlets. Use another id.',
          details: hit,
        });
      }
    }
    if (opts.newCodes?.length) {
      const clash = await tx.$queryRaw<{ code: string }[]>`
        SELECT DISTINCT k.code FROM catalog_codes k
          JOIN catalogs c ON c.id = k.catalog_id
          JOIN businesses b ON b.id = c.business_id
          JOIN catalogs f ON f.franchise_id = b.franchise_id AND f.currency = b.currency
         WHERE b.franchise_id = ${franchiseId}
           AND (CASE k.kind WHEN 'barcode' THEN 'b:' ELSE 's:' END) || k.code
               = ANY(${[...new Set(opts.newCodes)]}::text[])
         ORDER BY 1`;
      if (clash.length) {
        throw new ConflictException({
          code: 'CATALOG_ID_COLLISION',
          message:
            'A barcode or SKU in this change is already used by an item of one of your outlets.',
          details: { codes: clash.map((c) => c.code) },
        });
      }
    }
    const out: Array<{ businessId: string; revision: number }> = [];
    for (const { id } of members) {
      out.push({
        businessId: id,
        revision: await this.bumpRevisionInTx(tx, id),
      });
    }
    return out;
  }

  /**
   * An outlet override (price, availability, hidden, sort order) of an item
   * or option of a catalog in the business's **read** scope (its own or its
   * brand's), written and the outlet's revision bumped in the same
   * transaction, so the price book, the change feed and every menu cache
   * follow it. The target must exist in that catalog. The policy checks
   * (band, locked fields) and the HTTP route are CAT-8's; this is the one
   * write path, so the revision can't be forgotten.
   *
   * A partial write keeps what it doesn't name: an absent field (undefined)
   * leaves the stored override as it is (a price-only write never un-hides
   * an item); `null` clears it back to the row's value.
   */
  async writeOverrideInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    o: {
      catalogId: string;
      targetKind: 'item' | 'option';
      targetId: string;
      price?: string | null;
      isAvailable?: boolean | null;
      hidden?: boolean;
      sortOrder?: number | null;
      updatedBy?: string | null;
    },
  ): Promise<number> {
    if (o.price !== undefined && o.price !== null) {
      if (!/^\d{1,10}(\.\d{1,4})?$/.test(o.price)) {
        throw new BadRequestException(
          'An override price must be a non-negative amount with at most 4 decimals',
        );
      }
    }
    // Head first (the per-business catalog lock), then the override.
    await this.lockHead(tx, businessId);
    const table = Prisma.raw(
      o.targetKind === 'item' ? 'catalog_items' : 'catalog_options',
    );
    const n = await tx.$executeRaw(
      withCatalogScope(
        businessId,
        Prisma.sql`INSERT INTO catalog_outlet_overrides
            (business_id, catalog_id, target_kind, target_id, price, is_available,
             hidden, sort_order, version, updated_at, updated_by)
          SELECT ${businessId}, t.catalog_id, ${o.targetKind}, t.id,
                 ${o.price ?? null}::numeric, ${o.isAvailable ?? null}::boolean,
                 ${o.hidden ?? false}, ${o.sortOrder ?? null}::int, 1,
                 (now() AT TIME ZONE 'UTC'), ${o.updatedBy ?? null}
            FROM ${table} t JOIN catalog_scope s ON s.id = t.catalog_id
           WHERE t.catalog_id = ${o.catalogId} AND t.id = ${o.targetId}
          ON CONFLICT (business_id, catalog_id, target_kind, target_id) DO UPDATE
             SET price = CASE WHEN ${o.price !== undefined} THEN EXCLUDED.price
                              ELSE catalog_outlet_overrides.price END,
                 is_available = CASE WHEN ${o.isAvailable !== undefined} THEN EXCLUDED.is_available
                                     ELSE catalog_outlet_overrides.is_available END,
                 hidden = CASE WHEN ${o.hidden !== undefined} THEN EXCLUDED.hidden
                               ELSE catalog_outlet_overrides.hidden END,
                 sort_order = CASE WHEN ${o.sortOrder !== undefined} THEN EXCLUDED.sort_order
                                   ELSE catalog_outlet_overrides.sort_order END,
                 version = catalog_outlet_overrides.version + 1,
                 updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
      ),
    );
    if (n !== 1) {
      throw new NotFoundException('No such item or option in this catalog');
    }
    return this.bumpRevisionInTx(tx, businessId);
  }

  /**
   * CAT-8: remove the business's override of one brand target (back to the
   * brand's values), under the head lock, and bump the outlet's revision in
   * the same transaction. Returns `undefined` (nothing written, no bump) when
   * there was no override. The caller resolved `catalogId` from the
   * business's read scope.
   */
  async deleteOverrideInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    o: { catalogId: string; targetKind: 'item' | 'option'; targetId: string },
  ): Promise<number | undefined> {
    await this.lockHead(tx, businessId);
    const n = await tx.$executeRaw`
      DELETE FROM catalog_outlet_overrides
       WHERE business_id = ${businessId} AND catalog_id = ${o.catalogId}
         AND target_kind = ${o.targetKind} AND target_id = ${o.targetId}`;
    if (n === 0) return undefined;
    return this.bumpRevisionInTx(tx, businessId);
  }

  /**
   * LOC-1: an outlet left the franchise (or it was deleted): its overrides
   * of that franchise's brand catalog go with it, so a later rejoin starts
   * from the brand's prices, never from a months-old outlet price. CAT-8b:
   * its POS tabs naming that brand's categories / quick groups go too (they
   * would name nothing on its menu; a rejoin lays them out again).
   */
  async clearBrandOverridesInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    franchiseId: string,
  ): Promise<number> {
    const tabs = await tx.$executeRaw`
      DELETE FROM catalog_pos_tabs t
       USING catalogs c
       WHERE t.business_id = ${businessId} AND t.catalog_id = c.id
         AND c.franchise_id = ${franchiseId}`;
    const overrides = await tx.$executeRaw`
      DELETE FROM catalog_outlet_overrides o
       USING catalogs c
       WHERE o.business_id = ${businessId} AND o.catalog_id = c.id
         AND c.franchise_id = ${franchiseId}`;
    return tabs + overrides;
  }

  /**
   * CAT-8's guard for brand writes (the reverse of the outlet writer's
   * check): the wire ids a new brand row would take, which a member outlet's
   * own catalog already uses. Refuse the brand write when it isn't empty.
   *
   * Franchise-wide by design (no business scope): it answers only for the
   * ids the caller supplies. Callers must take `franchiseId` from an HQ
   * route already checked with `validateFranchiseAccess`, never from an
   * outlet route or a body field. The same holds for
   * `bumpFranchiseMembersInTx` and `lockBrandCatalogsInTx`.
   */
  async brandIdCollisionsInTx(
    tx: Prisma.TransactionClient,
    franchiseId: string,
    ids: {
      items?: readonly string[];
      categories?: readonly string[];
      modifierGroups?: readonly string[];
      groups?: readonly string[];
    },
  ): Promise<CatalogIdCollisions> {
    const arr = (v?: readonly string[]) => [...new Set(v ?? [])];
    const [row] = await tx.$queryRaw<CatalogIdCollisions[]>`
      WITH members AS (
        SELECT c.id FROM catalogs c
          JOIN businesses b ON b.id = c.business_id
         WHERE b.franchise_id = ${franchiseId}
      )
      SELECT
        ARRAY(SELECT DISTINCT t.id FROM catalog_items t JOIN members m ON m.id = t.catalog_id
               WHERE t.id = ANY(${arr(ids.items)}::text[]) ORDER BY 1) AS items,
        ARRAY(SELECT DISTINCT t.id FROM catalog_categories t JOIN members m ON m.id = t.catalog_id
               WHERE t.id = ANY(${arr(ids.categories)}::text[]) ORDER BY 1) AS categories,
        ARRAY(SELECT DISTINCT t.id FROM catalog_option_groups t JOIN members m ON m.id = t.catalog_id
               WHERE t.owner_item_id IS NULL
                 AND t.id = ANY(${arr(ids.modifierGroups)}::text[]) ORDER BY 1) AS "modifierGroups",
        ARRAY(SELECT DISTINCT t.id FROM catalog_groups t JOIN members m ON m.id = t.catalog_id
               WHERE t.id = ANY(${arr(ids.groups)}::text[]) ORDER BY 1) AS groups`;
    return row;
  }

  /**
   * The business's head row (oldest, as `getMenu` picks it), locked, plus
   * its own catalog's id. Creates the head when the business has none.
   */
  private async lockHead(tx: RawDb, businessId: string): Promise<HeadLock> {
    const select = () => tx.$queryRaw<HeadLock[]>`
      SELECT h.id, h.revision, h.rows_revision AS "rowsRevision",
             h.catalog_id AS "catalogId",
             (SELECT c.id FROM catalogs c WHERE c.business_id = ${businessId}) AS "ownCatalogId",
             h.menu_version::text AS "menuVersion",
             to_char(h.last_published, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastPublished",
             (SELECT bool_and(CASE WHEN jsonb_typeof(h.categories -> k) = 'array'
                                   THEN jsonb_array_length(h.categories -> k) = 0
                                   ELSE h.categories -> k IS NULL END)
                FROM unnest(ARRAY['categories', 'items', 'modifierGroups', 'groups']) k)
               AND (h.categories -> 'posLayout') IS NULL AS "emptyCopy"
        FROM menu_items h
       WHERE h.business_id = ${businessId}
       ORDER BY h.created_at ASC, h.id ASC
       LIMIT 1
       FOR UPDATE OF h`;
    let [head] = await select();
    if (!head) {
      await tx.$executeRaw`
        INSERT INTO menu_items (id, business_id, categories, menu_version, revision, updated_at)
        VALUES (${randomUUID()}, ${businessId},
                ${JSON.stringify({ categories: [], items: [], modifierGroups: [], groups: [] })}::jsonb,
                1.0, 0, (now() AT TIME ZONE 'UTC'))`;
      [head] = await select();
    }
    return { ...head, revision: Number(head.revision ?? 0) };
  }

  /** The business's own (local) catalog, created on its first write. */
  private async createCatalog(tx: RawDb, businessId: string): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO catalogs (id, business_id, updated_at)
      VALUES (${randomUUID()}, ${businessId}, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT (business_id) DO NOTHING`;
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogs WHERE business_id = ${businessId}`;
    return row.id;
  }

  /**
   * §3.5 step 2: rebuild the rows from the JSON compat copy (the legacy
   * writer's truth) as a row diff, so versions move only on rows that
   * actually differ. Refused when the JSON can't be exploded faithfully (a
   * blocked backfill gate): nothing is written.
   */
  private async heal(
    tx: RawDb,
    businessId: string,
    catalogId: string,
    head: HeadLock,
    info: CatalogHeadInfo,
    before: RowSet,
    now: string,
  ) {
    const [row] = await tx.$queryRaw<
      {
        categories: unknown;
        staff: string[] | null;
        resources: string[] | null;
      }[]
    >`
      SELECT h.categories,
             (SELECT array_agg(u.id) FROM business_users u WHERE u.business_id = ${businessId}) AS staff,
             (SELECT array_agg(r.id) FROM resources r WHERE r.business_id = ${businessId}) AS resources
        FROM menu_items h WHERE h.id = ${head.id} AND h.business_id = ${businessId}`;
    const { ex, blockedBy } = planBusiness(row?.categories, {
      businessId,
      catalogId,
      head: info,
      now,
      knownStaffIds: new Set(row?.staff ?? []),
      knownResourceIds: new Set(row?.resources ?? []),
    });
    if (blockedBy.length) {
      this.logger.error(
        `catalog rows for ${businessId} can't be rebuilt from the menu JSON (${blockedBy.join(',')})`,
      );
      throw new ConflictException({
        code: 'CATALOG_REPAIR_REQUIRED',
        message:
          'This menu needs a repair before it can be edited. Contact support.',
      });
    }
    const plan = planRowWrite(before, ex.rows, now);
    await applyRowDiff(tx, businessId, catalogId, plan.diff);
    if (ex.leftovers.length)
      await insertLeftovers(tx, businessId, ex.leftovers);
    this.logger.log(
      `catalog rows for ${businessId} rebuilt from the menu JSON (rows r${head.rowsRevision ?? '-'} → r${head.revision}, ${plan.changes} row change(s))`,
    );
    return plan;
  }

  /**
   * CAT-8b: an item adopted into the brand (archived, with an alias) can't
   * come back as a live own item: reports group its id under the brand item,
   * so its new sales would be credited there. One statement, only when the
   * edit revives an archived item (rare).
   */
  private async assertNoAdoptedRevived(
    tx: RawDb,
    businessId: string,
    diff: RowDiff,
    before: RowSet,
  ): Promise<void> {
    const archived = new Set(
      before.items.filter((i) => i.archivedAt !== undefined).map((i) => i.id),
    );
    const revived = diff.items.update
      .map((u) => u.row)
      .filter((r) => r.archivedAt === undefined && archived.has(r.id))
      .map((r) => r.id);
    if (!revived.length) return;
    const hit = await tx.$queryRaw<{ id: string }[]>`
      SELECT alias_id AS id FROM catalog_item_aliases
       WHERE business_id = ${businessId} AND alias_id = ANY(${revived}::text[])`;
    if (hit.length) {
      throw new ConflictException({
        code: 'CATALOG_ID_COLLISION',
        message:
          'This item was moved to your brand menu and can’t be brought back. Add a new item instead.',
        details: { items: hit.map((h) => h.id) },
      });
    }
  }

  private async markRowsCurrent(
    tx: RawDb,
    businessId: string,
    head: HeadLock,
    catalogId: string,
  ) {
    await tx.$executeRaw`
      UPDATE menu_items SET rows_revision = revision, catalog_id = ${catalogId}
       WHERE id = ${head.id} AND business_id = ${businessId}`;
  }
}

/**
 * 409 `CATALOG_VERSION_CONFLICT` when an edit names a row by a version older
 * than the stored one (a missing row is left to the mutation's own 404).
 */
export function checkExpectedVersions(
  menu: MenuResponse,
  expect: readonly ExpectedVersion[],
): void {
  for (const e of expect) {
    if (e.version === undefined) continue;
    const list: Array<{ id: string; version?: number }> =
      e.kind === 'item'
        ? menu.items
        : e.kind === 'category'
          ? menu.categories
          : e.kind === 'modifierGroup'
            ? menu.modifierGroups
            : (menu.groups ?? []);
    const row = list.find((r) => r.id === e.id);
    if (!row) continue;
    const current = row.version ?? 1;
    if (current !== e.version) {
      throw new ConflictException({
        code: 'CATALOG_VERSION_CONFLICT',
        message:
          'This was changed by someone else since you opened it. Reload to see their changes.',
        details: { kind: e.kind, id: e.id, currentVersion: current },
      });
    }
  }
}

const MONEY_KEYS = [
  'price',
  'mrp',
  'foodCost',
  'customTaxRate',
  'commissionValue',
] as const;

/** `v` as the 4-decimal number it stands for, when it is only float noise away. */
function noiseless(v: unknown): unknown {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  const r = Number(v.toFixed(4));
  return Math.abs(v - r) <= 1e-9 * Math.max(1, Math.abs(v)) ? r : v;
}

/**
 * Money fields of a menu draft with float noise removed
 * (`0.1 + 0.2` → 0.3), in place. A value further from 4 decimals than noise
 * is left alone, so explode refuses it (never stored as 0).
 */
export function canonicaliseMoney(menu: MenuData): void {
  const fix = (o: Record<string, unknown>) => {
    for (const k of MONEY_KEYS) if (k in o) o[k] = noiseless(o[k]);
  };
  const options = (list: unknown) => {
    if (Array.isArray(list)) {
      for (const o of list) if (o && typeof o === 'object') fix(o as never);
    }
  };
  for (const item of menu.items ?? []) {
    fix(item as unknown as Record<string, unknown>);
    const m = item.modifiers as Record<string, unknown> | undefined;
    if (m)
      for (const slot of ['sizes', 'spiceLevels', 'addOns']) options(m[slot]);
  }
  for (const g of menu.modifierGroups ?? []) options(g.options);
}

/** The JSON sections of a menu response (the compat copy's shape). */
export function menuDataOf(menu: MenuResponse): MenuData {
  return {
    categories: menu.categories,
    items: menu.items,
    modifierGroups: menu.modifierGroups,
    groups: menu.groups ?? [],
    ...(menu.posLayout && { posLayout: menu.posLayout }),
  };
}

/**
 * LOC-1: 409 `CATALOG_ID_COLLISION` when a row this write inserts takes a
 * wire id (item, category, library option group, quick group) the brand
 * catalog already uses. Existing collisions (none can be created any more)
 * don't block edits; reads resolve them with the local row winning.
 */
export function assertNoNewIdCollisions(
  diff: RowDiff,
  brand: RowSet,
  before?: RowSet,
): void {
  if (
    !brand.items.length &&
    !brand.categories.length &&
    !brand.optionGroups.length &&
    !brand.groups.length
  ) {
    return;
  }
  // A barcode / SKU a live brand item carries, newly put on an own item
  // (the `b:` / `f:` catalog_codes scopes don't see each other).
  const brandCodes = liveCodes(brand.items);
  const had = new Map(
    (before?.items ?? []).map((i) => [i.id, new Set(codesOf(i))]),
  );
  const changed = [
    ...diff.items.insert,
    ...diff.items.update.map((u) => u.row),
  ].filter((i) => i.archivedAt === undefined);
  for (const i of changed) {
    const old = had.get(i.id);
    if (codesOf(i).some((c) => brandCodes.has(c) && !old?.has(c))) {
      throw new ConflictException(
        'A barcode or SKU in this change is already used by an item of your brand menu',
      );
    }
  }
  const hit: CatalogIdCollisions = catalogIdCollisions(
    {
      items: diff.items.insert,
      categories: diff.categories.insert,
      optionGroups: diff.optionGroups.insert,
      groups: diff.groups.insert,
    },
    brand,
  );
  if (hasCatalogIdCollisions(hit)) {
    throw new ConflictException({
      code: 'CATALOG_ID_COLLISION',
      message:
        'This id is already used by an item of your brand menu. Use another id.',
      details: hit,
    });
  }
}

/**
 * The menu data the price book of a new revision is built from: the
 * effective menu (own rows `own` ∪ the brand rows read with them, the
 * outlet's overrides applied, local winning id collisions), or `compat`
 * itself when there is nothing beyond the own rows (every single-outlet
 * business: byte-identical to before LOC-1).
 */
export function effectiveMenuData(
  own: RowSet,
  loaded: Pick<WritableCatalog, 'brand' | 'overrides'>,
  ownCatalogId: string,
  compat: MenuData,
): MenuData {
  const b = loaded.brand;
  const brandRows =
    b.items.length +
    b.categories.length +
    b.optionGroups.length +
    b.options.length +
    b.groups.length;
  if (brandRows === 0 && loaded.overrides.length === 0) return compat;
  return menuDataOf(
    assembleMenu(mergeRowSets(own, b), loaded.overrides, {
      localCatalogId: ownCatalogId,
    }),
  );
}

// ── CAT-8b: brand POS tabs at an outlet ──────────────────────────────────

interface BrandLayout {
  ctx: CatalogMutationContext;
  /** Brand category / quick-group id → the brand catalog it lives in. */
  catalogOf: (type: 'category' | 'group', id: string) => string | undefined;
}

/**
 * The brand categories and quick groups an outlet may lay out: those on its
 * effective menu (own ∪ brand with its overrides, local winning id
 * collisions, so a brand id an own row uses is the own row's), computed on
 * first use. Empty outside a franchise.
 */
function brandLayout(
  own: RowSet,
  loaded: Pick<WritableCatalog, 'brand' | 'overrides'>,
  ownCatalogId: string,
): BrandLayout {
  const b = loaded.brand;
  let targets: { categories: Set<string>; groups: Set<string> } | undefined;
  const get = () => {
    if (targets) return targets;
    if (!b.categories.length && !b.groups.length) {
      targets = { categories: new Set(), groups: new Set() };
      return targets;
    }
    const eff = assembleMenu(mergeRowSets(own, b), loaded.overrides, {
      localCatalogId: ownCatalogId,
    });
    const ownCats = new Set(own.categories.map((c) => c.id));
    const ownGroups = new Set(own.groups.map((g) => g.id));
    targets = {
      categories: new Set(
        eff.categories.map((c) => c.id).filter((id) => !ownCats.has(id)),
      ),
      groups: new Set(
        (eff.groups ?? []).map((g) => g.id).filter((id) => !ownGroups.has(id)),
      ),
    };
    return targets;
  };
  const cat = new Map(b.categories.map((c) => [c.id, c.catalogId]));
  const grp = new Map(b.groups.map((g) => [g.id, g.catalogId]));
  return {
    ctx: {
      get brandCategoryIds() {
        return get().categories;
      },
      get brandGroupIds() {
        return get().groups;
      },
    },
    catalogOf: (type, id) => (type === 'category' ? cat : grp).get(id),
  };
}

const byTabOrder = (
  a: { id: string; sortOrder: number },
  b: { id: string; sortOrder: number },
) =>
  a.sortOrder !== b.sortOrder
    ? a.sortOrder - b.sortOrder
    : a.id < b.id
      ? -1
      : a.id > b.id
        ? 1
        : 0;

/** The outlet's brand POS tabs added to the draft's layout (wire order). */
function withBrandTabs(draft: MenuData, tabs: readonly PosTabRow[]): void {
  if (!tabs.length) return;
  const all = [
    ...(draft.posLayout?.tabs ?? []),
    ...tabs.map((t) => ({
      id: t.id,
      type: t.type,
      referenceId: t.referenceId,
      sortOrder: t.sortOrder,
    })),
  ].sort(byTabOrder);
  draft.posLayout = { tabs: all };
}

/**
 * Take the brand tabs out of the edited draft, as rows. A tab whose target
 * is an own category / quick group stays in the draft (an own row); one
 * naming a brand target on the outlet's effective menu, or one that was a
 * brand tab already and still names the same target (since archived or
 * hidden: kept as it was, as an own dangling tab is), becomes a brand row in
 * that target's catalog. Anything else stays an own row, exactly as before
 * CAT-8b.
 */
function splitBrandTabs(
  draft: MenuData,
  businessId: string,
  existing: readonly PosTabRow[],
  layout: BrandLayout,
): PosTabRow[] {
  const tabs = draft.posLayout?.tabs;
  if (!Array.isArray(tabs) || !tabs.length) return [];
  const ownCats = new Set(draft.categories.map((c) => c.id));
  const ownGroups = new Set((draft.groups ?? []).map((g) => g.id));
  const had = new Map(existing.map((t) => [t.id, t]));
  const own: typeof tabs = [];
  const brand: PosTabRow[] = [];
  for (const t of tabs) {
    const isOwn =
      t.type === 'category'
        ? ownCats.has(t.referenceId)
        : ownGroups.has(t.referenceId);
    const onMenu =
      !isOwn &&
      (t.type === 'category'
        ? layout.ctx.brandCategoryIds.has(t.referenceId)
        : layout.ctx.brandGroupIds.has(t.referenceId));
    const prev = had.get(t.id);
    const catalogId = isOwn
      ? undefined
      : onMenu
        ? layout.catalogOf(t.type, t.referenceId)
        : prev && prev.type === t.type && prev.referenceId === t.referenceId
          ? prev.catalogId
          : undefined;
    if (!catalogId) {
      own.push(t);
      continue;
    }
    brand.push({
      businessId,
      id: t.id,
      catalogId,
      type: t.type,
      referenceId: t.referenceId,
      sortOrder: Number.isInteger(t.sortOrder) ? t.sortOrder : 0,
    });
  }
  draft.posLayout = { tabs: own };
  return brand;
}

/** How many brand tab rows the edit inserts, changes or removes. */
function brandTabChanges(
  existing: readonly PosTabRow[],
  desired: readonly PosTabRow[],
): number {
  const want = new Map(desired.map((t) => [t.id, t]));
  let n = 0;
  for (const t of existing) {
    const w = want.get(t.id);
    if (
      !w ||
      w.catalogId !== t.catalogId ||
      w.type !== t.type ||
      w.referenceId !== t.referenceId ||
      w.sortOrder !== t.sortOrder
    ) {
      n += 1;
    }
    want.delete(t.id);
  }
  return n + want.size;
}

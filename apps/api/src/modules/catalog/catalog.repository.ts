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
import { recordChange, recordMenuRevision } from 'src/lib/sync';
import { priceBookOf, recordMenuRevisionPatch } from 'src/lib/sync/price-book';
import { PrismaService } from 'src/modules/prisma';
import type { MenuData, MenuResponse } from 'src/modules/menu';
import {
  canonicalMenu,
  diffValues,
  stableStringify,
} from './catalog-normalise';
import { changedItemIds } from './catalog-delta';
import { readMenu, readPricingMenu } from './catalog-reader';
import {
  applyRowDiff,
  CatalogRowVersionError,
  loadBrandCollisionRows,
  loadWritableCatalog,
  loadWritableItems,
  syncBrandPosTabsInTx,
  type RawDb,
  type RowDiff,
  type WritableCatalog,
} from './catalog-rows.store';
import { withCatalogScope, withCatalogWriteScope } from './catalog-scope';
import {
  assembleMenu,
  catalogIdCollisions,
  codesOf,
  liveCodes,
  variantCodes,
  explodeMenu,
  hasCatalogIdCollisions,
  isPlaceholderCategory,
  mergeRowSets,
  type CatalogHeadInfo,
  type CatalogIdCollisions,
  type PosTabRow,
  type RowSet,
} from './catalog-shape';
import { planRowWrite } from './catalog-writer';

/** The kinds of row an edit can name with `expectedVersion`. */
export type CatalogVersionedKind =
  'item' | 'category' | 'modifierGroup' | 'group' | 'variant';

/**
 * Catalog-write scale (after RX-17): the items an edit touches. A write
 * that names them is planned from those items' rows only (plus categories
 * and library option groups), so its cost follows the edit, not the
 * catalog. The mutation then sees a draft holding only these items (and no
 * quick groups or POS layout); it must not need any other item. Anything
 * the narrowed plan can't prove equal to a full write (a combo, a code or
 * id another item may hold, a change beyond these items) makes the
 * repository run the full write instead, in the same transaction, before
 * anything is written (the mutation runs again on the full draft).
 */
export interface CatalogWriteScope {
  items: readonly string[];
}

/** Options of `CatalogRepository.write`. */
export interface CatalogWriteOptions {
  expect?: ExpectedVersion[];
  scope?: CatalogWriteScope;
}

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
  /**
   * The menu as `GET …/menu` will now return it, with row versions. A
   * narrowed write (`scope`) returns only the scoped items (with every
   * category and library group, no quick groups): callers read their own
   * items from it, never the whole menu.
   */
  menu: MenuResponse;
  /** Row statements' rows changed (for logs and tests). */
  changes: number;
}

interface HeadLock {
  id: string;
  revision: number;
  rowsRevision: number | null;
  catalogId: string | null;
  ownCatalogId: string | null;
  menuVersion: string;
  lastPublished: string | null;
  /**
   * With a narrowed write's scope: one of the scoped items is a combo with
   * components or a component of an own combo (those writes plan in full).
   */
  comboLinked?: boolean;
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

/** The head points at the business's own catalog and the rows reflect it. */
function headCurrent(head: HeadLock, ownCatalogId: string): boolean {
  return head.catalogId === ownCatalogId && head.rowsRevision === head.revision;
}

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
  if (sqlState(e) === '23505') return catalogCodeTaken();
  return e;
}

/**
 * CAT-3 (foundations plan §3.5): every catalog write of a business, as rows.
 * One transaction per write:
 *
 * 1. lock the business's head row (`menu_items`, one per business,
 *    `FOR UPDATE`): it serialises catalog writes per business;
 * 2. the rows are the only source of truth (CAT-7a): a business without a
 *    catalog gets an empty one created; nothing is ever rebuilt from JSON;
 * 3. read the business's own rows (one statement, local write scope) and
 *    check `expectedVersion` (409 `CATALOG_VERSION_CONFLICT`);
 * 4. apply the mutation to the menu assembled from those rows, explode it
 *    and write only the rows that changed, each versioned UPDATE checked at
 *    its read version;
 * 5. bump `revision` and set `rows_revision = revision` in one statement;
 * 6. `recordChange(menu)` and the price book of the new revision, built from
 *    the assembled menu.
 *
 * The caller emits `catalog:changed` after commit (unchanged). Image
 * uploads happen before (never inside the transaction).
 *
 * Only the business's **own** catalog is ever written: the brand catalog is
 * outside the write scope, so a member outlet can't edit it through an
 * outlet route (brand writes are CAT-8, HQ only). LOC-1: the writer also reads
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
    opts: CatalogWriteOptions = {},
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
    opts: CatalogWriteOptions = {},
  ): Promise<CatalogWriteResult<T>> {
    return this.writeInTx(tx, businessId, mutate, opts);
  }

  /** The head row of the business, locked (`FOR UPDATE`); created when missing. */
  async lockHeadInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
  ): Promise<{ revision: number }> {
    const head = await this.lockHead(tx, businessId);
    return { revision: head.revision };
  }

  private async writeInTx<T>(
    tx: Prisma.TransactionClient,
    businessId: string,
    mutate: CatalogMutation<T>,
    opts: CatalogWriteOptions,
  ): Promise<CatalogWriteResult<T>> {
    const now = new Date().toISOString();
    const scoped =
      opts.scope && narrowWritesEnabled()
        ? (opts as CatalogWriteOptions & { scope: CatalogWriteScope })
        : undefined;
    // Catalog-write scale: an edit of a few items plans without the head
    // lock first; if the head moved meanwhile, again under the lock.
    let relock = false;
    if (scoped) {
      const fast = await this.writeItemsInTx(
        tx,
        businessId,
        { optimistic: true },
        now,
        mutate,
        scoped,
      );
      if (fast === NARROW_RELOCK) {
        relock = true;
        catalogWriteStats.relocks += 1;
      } else if (fast !== NARROW_FALLBACK) return fast;
    }
    const head = await this.lockHead(
      tx,
      businessId,
      relock ? scoped.scope.items : undefined,
    );
    const catalogId =
      head.ownCatalogId ?? (await this.createCatalog(tx, businessId));
    const info: CatalogHeadInfo = {
      revision: head.revision,
      menuVersion: Number(head.menuVersion),
      ...(head.lastPublished && { lastPublished: head.lastPublished }),
    };

    if (relock && headCurrent(head, catalogId)) {
      const narrowed = await this.writeItemsInTx(
        tx,
        businessId,
        { locked: head },
        now,
        mutate,
        scoped,
      );
      if (narrowed !== NARROW_FALLBACK && narrowed !== NARROW_RELOCK) {
        return narrowed;
      }
    }

    const loaded = await loadWritableCatalog(tx, businessId, info);
    const before = loaded.rows;
    let changes = 0;
    // CAT-7a: the rows are the truth. A head not pointing at them yet (a
    // business's first catalog write) is pointed at them; one claiming the
    // rows are behind can only be a pre-CAT-3 writer, which no longer
    // exists: logged, never "healed" from anywhere.
    const repoint = !headCurrent(head, catalogId);
    if (
      head.rowsRevision !== null &&
      head.rowsRevision < head.revision &&
      head.catalogId === catalogId
    ) {
      this.logger.warn(
        `catalog head of ${businessId} said rows r${head.rowsRevision} < r${head.revision}; the rows are the truth`,
      );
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
      if (repoint) await this.markRowsCurrent(tx, businessId, head, catalogId);
      return {
        result: undefined as unknown as T,
        written: false,
        revision: head.revision,
        menu: current,
        changes,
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
    const tabChanges = brandTabChanges(loaded.brand.posTabs, brandTabs);
    if (plan.changes === 0 && tabChanges === 0) {
      if (repoint) await this.markRowsCurrent(tx, businessId, head, catalogId);
      return {
        result,
        written: false,
        revision: head.revision,
        menu: current,
        changes,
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
    const own = menuDataOf(menu);
    // Backstop (money path): what the rows will charge is what the edit
    // said. Never expected to fire; a mismatch rolls the write back.
    const drift = priceDrift(draft, own);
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
         SET revision = ${revision},
             rows_revision = ${revision},
             catalog_id = ${catalogId},
             updated_at = (now() AT TIME ZONE 'UTC')
       WHERE id = ${head.id} AND business_id = ${businessId}`;
    // OFF-02a: the change feed row and the price book of this revision
    // commit with it (offline-write-brief §4.1, §5.2). LOC-1: the price book
    // is the effective menu's (own ∪ brand, overrides applied), exactly what
    // `GET …/menu` serves at this revision; for a business with no brand
    // catalog and no overrides that is the own menu itself.
    await recordChange(tx, {
      businessId,
      entity: 'menu',
      entityId: head.id,
      op: 'upsert',
      version: revision,
    });
    const effectiveAfter = effectiveMenuData(
      plan.rows,
      { ...loaded, brand: { ...loaded.brand, posTabs: brandTabs } },
      catalogId,
      own,
    );
    // RX-17: the items this revision changed on the effective menu (own
    // edits, and brand items a new own id or code now hides, LOC-1), for
    // the delta catalog sync.
    const effectiveBefore = effectiveMenuData(
      before,
      loaded,
      catalogId,
      menuDataOf(current),
    );
    await recordFullWriteRevision(tx, businessId, {
      previous: head.revision,
      revision,
      before: effectiveBefore,
      after: effectiveAfter,
      changed: changedItemIds(effectiveBefore, effectiveAfter),
      // The rows were behind the head (or another catalog): the previous
      // book may not be what they give, so nothing is carried over from it.
      full: repoint,
    });
    return { result, written: true, revision, menu, changes };
  }

  /**
   * Catalog-write scale (after RX-17): `writeInTx` for an edit of the items
   * in `opts.scope`, planned from their rows only. Same transaction, same
   * row writes, revision bump, change feed, price book and change set as
   * the full write gives for that edit; the cost follows the scoped items.
   *
   * Two modes:
   * - `locked` (the head row already locked by the caller): plan, then
   *   write, as `writeInTx` does;
   * - optimistic (no lock yet): read the head without locking it, plan from
   *   that snapshot and (no brand rows or overrides) write the new price
   *   book under a temporary revision number, all without the lock; then
   *   lock the head and check nothing moved since the snapshot (every
   *   catalog change moves the head's revision in its own transaction), so
   *   the head lock is held only for the row writes, the bump and the
   *   book's renumbering. If it moved, `NARROW_RELOCK`: the caller locks
   *   and plans again.
   *
   * Returns `NARROW_FALLBACK`, before anything is written, whenever the
   * narrowed plan can't be proven equal to the full one; the caller then
   * runs the full write (the mutation runs again).
   */
  private async writeItemsInTx<T>(
    tx: Prisma.TransactionClient,
    businessId: string,
    mode: { locked: HeadLock } | { optimistic: true },
    now: string,
    mutate: CatalogMutation<T>,
    opts: CatalogWriteOptions & { scope: CatalogWriteScope },
  ): Promise<
    CatalogWriteResult<T> | typeof NARROW_FALLBACK | typeof NARROW_RELOCK
  > {
    const scope = [
      ...new Set(opts.scope.items.filter((id) => typeof id === 'string')),
    ];
    if (scope.length === 0 || scope.length > NARROW_MAX_ITEMS) {
      return this.narrowFallback(businessId, 'scope');
    }
    const locked = 'locked' in mode;
    let head: HeadLock | undefined;
    let loaded: Awaited<ReturnType<typeof loadWritableItems>>;
    if (locked) {
      head = mode.locked;
      loaded = await loadWritableItems(tx, businessId, headInfoOf(head), scope);
    } else {
      // The head (not locked) read with the rows: one snapshot.
      loaded = await loadWritableItems(tx, businessId, headInfoOf(), scope, {
        snapshot: Prisma.sql`SELECT row_to_json(x) FROM (
            ${headSelectSql(businessId, scope)}) x`,
      });
      head = headLockOf(loaded.snapshot);
    }
    // No head or a head not on the own rows yet: the locked write sets it.
    if (!head) return NARROW_RELOCK;
    const catalogId = head.ownCatalogId;
    if (!catalogId || !headCurrent(head, catalogId)) {
      return locked ? NARROW_FALLBACK : NARROW_RELOCK;
    }
    const info = headInfoOf(head);
    loaded.rows.head = info;
    // A combo, or an item a combo uses (answered with the head): its links
    // reach items outside the scope (explode would name them; the variant
    // rules read the combos).
    if (head.comboLinked !== false) {
      return this.narrowFallback(businessId, 'combo');
    }
    const before = loaded.rows;
    const current = assembleMenu(before);
    const expect = opts.expect ?? [];
    if (!expectsCovered(current, scope, expect)) {
      return this.narrowFallback(businessId, 'expect');
    }
    checkExpectedVersions(current, expect);
    const draft = structuredClone(menuDataOf(current));
    draft.groups = [];
    delete draft.posLayout;
    const liveIds = draft.items.map((i) => i.id);
    const small = smallCollectionsKey(draft);
    let result: T | typeof NO_CATALOG_CHANGE;
    try {
      result = mutate(draft, NARROW_CONTEXT);
    } catch (e) {
      if (e instanceof NarrowScopeError) {
        return this.narrowFallback(businessId, 'context');
      }
      throw e;
    }
    const unchanged = (r?: T): CatalogWriteResult<T> => ({
      result: r,
      written: false,
      revision: head.revision,
      menu: current,
      changes: 0,
    });
    if (result === NO_CATALOG_CHANGE) {
      return unchanged();
    }
    // The edit stayed on the scoped items: none added or dropped; the
    // categories, library groups, quick groups and layout untouched.
    if (
      draft.posLayout !== undefined ||
      (draft.groups?.length ?? 0) > 0 ||
      !sameIds(
        draft.items.map((i) => i.id),
        liveIds,
      ) ||
      smallCollectionsKey(draft) !== small
    ) {
      return this.narrowFallback(businessId, 'beyond-scope');
    }
    canonicaliseMoney(draft);
    const ex = explodeMenu(draft, {
      businessId,
      catalogId,
      head: info,
      now,
    });
    if (ex.blocked) {
      throw new Error('catalog write produced a blocked row set');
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
    // Explode made a placeholder for an item outside the draft: a link
    // reaches past the scope.
    const inDraft = new Set(liveIds);
    if (ex.rows.items.some((i) => !inDraft.has(i.id))) {
      return this.narrowFallback(businessId, 'placeholder');
    }
    // Hidden placeholder categories that other (archived) items still hold
    // stay as they are: only a full write prunes them.
    const exCategories = new Set(ex.rows.categories.map((c) => c.id));
    ex.rows.categories = [
      ...ex.rows.categories,
      ...before.categories.filter(
        (c) => isPlaceholderCategory(c) && !exCategories.has(c.id),
      ),
    ];
    const plan = planRowWrite(before, ex.rows, now);
    const library = new Set(
      before.optionGroups
        .filter((g) => g.ownerItemId === undefined)
        .map((g) => g.id),
    );
    if (touchesSmallCollections(plan.diff, library)) {
      return this.narrowFallback(businessId, 'small-collections');
    }
    if (plan.changes === 0) return unchanged(result);
    // A code new on these items that another item of the catalog carries:
    // the full write names the clash (or refuses it) exactly as before.
    if (await this.codesTakenInTx(tx, businessId, plan.diff.codes.insert)) {
      return this.narrowFallback(businessId, 'code-taken');
    }
    // LOC-1, narrowed: brand rows matter only when the edit inserts a row
    // whose id a brand row may hold or changes the scoped items' codes (a
    // brand item may share one: the collision check refuses a new one, and
    // one an own item gives up shows the brand item again). Outside a
    // franchise, never.
    const codesBefore = scopeCodes(before);
    const codesAfter = scopeCodes(plan.rows);
    // Any code row written (a code added, dropped, moved between items or
    // variants, or between barcode and SKU: LOC-1 matches by kind).
    const c = plan.diff.codes;
    const codesMoved =
      c.insert.length + c.update.length + c.upsert.length + c.delete.length > 0;
    let brandTwins: string[] = [];
    if (
      loaded.hasBrand &&
      (codesMoved ||
        plan.diff.items.insert.length > 0 ||
        plan.diff.optionGroups.insert.length > 0)
    ) {
      const brand = await loadBrandCollisionRows(tx, businessId, info, {
        itemIds: plan.diff.items.insert.map((i) => i.id),
        groupIds: plan.diff.optionGroups.insert.map((g) => g.id),
        codes: [...new Set([...codesBefore, ...codesAfter])],
      });
      assertNoNewIdCollisions(plan.diff, brand, before);
      // Brand items carrying one of those codes themselves or on a variant.
      brandTwins = [
        ...brand.items.map((i) => i.id),
        ...brand.variants.map((v) => v.itemId),
      ];
    }
    await this.assertNoAdoptedRevived(tx, businessId, plan.diff, before);

    const revision = head.revision + 1;
    plan.rows.head = { ...info, revision };
    const menu = assembleMenu(plan.rows);
    // Backstop (money path), as the full write: what the rows will charge
    // is what the edit said.
    const drift = priceDrift(draft, menuDataOf(menu));
    if (drift.length) {
      this.logger.error(
        `catalog write for ${businessId} would change prices: ${drift
          .slice(0, 3)
          .map((d) => d.path)
          .join(', ')}`,
      );
      throw new Error('catalog write would change prices');
    }
    // The items whose effective wire this edit can change: the scoped ones
    // and (LOC-1) brand items sharing one of their codes (on the item or a
    // variant). Brand items sharing a scoped item's id stay hidden (local
    // wins), so the scoped items' effective wire is their own rows with
    // the outlet's overrides, assembled here; with brand twins, the
    // narrowed reads (`readPricingMenu`) resolve it in the database.
    const candidates = [...new Set([...scope, ...brandTwins])];
    const twins = brandTwins.length > 0;
    const effective = (rows: RowSet, own: MenuResponse) =>
      loaded.overrides.length
        ? assembleMenu(rows, loaded.overrides, { localCatalogId: catalogId })
        : own;
    const effectiveBefore = twins
      ? await readPricingMenu(tx, businessId, candidates, 0)
      : effective(before, current);

    // Every PRICE_BOOK_REBUILD_EVERY revisions the book is rebuilt from the
    // whole effective menu (after the rows are written, under the lock), so
    // nothing a patch carried over from an older book outlives that.
    const rebuild = revision % PRICE_BOOK_REBUILD_EVERY === 0;
    // Optimistic: the new price book now, under a temporary (negative)
    // revision no reader ever sees.
    let staged: number | undefined;
    if (!locked && !twins && !rebuild) {
      const r = revisionPayload(
        candidates,
        effectiveBefore,
        effective(plan.rows, menu),
      );
      const tmp = -1 - Math.floor(Math.random() * 2_000_000_000);
      const ok = await recordMenuRevisionPatch(
        tx,
        businessId,
        tmp,
        head.revision,
        r.patchIds,
        r.entries,
        r.changed,
      );
      if (ok) staged = tmp;
    }
    if (!locked) {
      // The head lock, then: nothing moved since the snapshot?
      const now2 = await this.lockHead(tx, businessId);
      if (
        now2.revision !== head.revision ||
        now2.rowsRevision !== head.rowsRevision ||
        now2.catalogId !== head.catalogId ||
        now2.id !== head.id
      ) {
        if (staged !== undefined) {
          await tx.$executeRaw`
            DELETE FROM menu_revisions
             WHERE business_id = ${businessId} AND revision = ${staged}`;
        }
        return NARROW_RELOCK;
      }
    }

    await applyRowDiff(tx, businessId, catalogId, plan.diff);
    if (staged !== undefined) {
      // One statement: the bump, the change-feed row (`recordChange`'s
      // insert) and the staged book renumbered to this revision (the first
      // row written for a revision is kept, as `recordMenuRevision` does).
      const n = await tx.$executeRaw`
        WITH bump AS (
          UPDATE menu_items
             SET revision = ${revision},
                 rows_revision = ${revision},
                 catalog_id = ${catalogId},
                 updated_at = (now() AT TIME ZONE 'UTC')
           WHERE id = ${head.id} AND business_id = ${businessId}
          RETURNING 1
        ), feed AS (
          -- Same row as recordChange (lib/sync/change-log.ts); keep in step.
          INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
          VALUES (${businessId}, 'menu', ${head.id}, 'upsert', ${BigInt(revision)})
          RETURNING 1
        )
        UPDATE menu_revisions SET revision = ${revision}
         WHERE business_id = ${businessId} AND revision = ${staged}
           AND NOT EXISTS (SELECT 1 FROM menu_revisions x
                            WHERE x.business_id = ${businessId}
                              AND x.revision = ${revision})`;
      if (n !== 1) {
        await tx.$executeRaw`
          DELETE FROM menu_revisions
           WHERE business_id = ${businessId} AND revision = ${staged}`;
      }
    } else {
      await tx.$executeRaw`
        UPDATE menu_items
           SET revision = ${revision},
               rows_revision = ${revision},
               catalog_id = ${catalogId},
               updated_at = (now() AT TIME ZONE 'UTC')
         WHERE id = ${head.id} AND business_id = ${businessId}`;
      await recordChange(tx, {
        businessId,
        entity: 'menu',
        entityId: head.id,
        op: 'upsert',
        version: revision,
      });
      const effectiveAfter = twins
        ? await readPricingMenu(tx, businessId, candidates, 0)
        : effective(plan.rows, menu);
      await this.recordItemsRevisionInTx(tx, businessId, {
        previous: head.revision,
        revision,
        candidates,
        before: effectiveBefore,
        after: effectiveAfter,
        full: rebuild,
      });
    }
    catalogWriteStats.narrowed += 1;
    return { result, written: true, revision, menu, changes: plan.changes };
  }

  /**
   * A code new on a narrowed write's items is already in the own catalog's
   * code space (`b:<business>`), as a barcode or a SKU (one namespace for
   * the item edits' clash rules, RX-13; the full write decides): primary-key
   * probes per code (LATERAL keeps the codes outer, never a scan of the
   * catalog's codes per code). Conservative: a code the same item already
   * holds in the other kind also counts (then the full write runs).
   */
  private async codesTakenInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    codes: ReadonlyArray<{ kind: string; code: string }>,
  ): Promise<boolean> {
    if (!codes.length) return false;
    const taken = await tx.$queryRaw<{ code: string }[]>(
      withCatalogWriteScope(
        businessId,
        Prisma.sql`SELECT x.code
            FROM unnest(${codes.map((c) => c.kind)}::text[],
                        ${codes.map((c) => c.code)}::text[]) AS n(kind, code)
           CROSS JOIN LATERAL (
             SELECT t.code FROM catalog_codes t
              WHERE t.scope_key = ${`b:${businessId}`}
                AND t.kind IN ('barcode', 'sku') AND t.code = n.code
                AND t.catalog_id IN (SELECT id FROM catalog_write_scope)) x
           LIMIT 1`,
      ),
    );
    return taken.length > 0;
  }

  /** A narrowed write that runs in full instead (counted, logged at debug). */
  private narrowFallback(
    businessId: string,
    reason: string,
  ): typeof NARROW_FALLBACK {
    catalogWriteStats.fallbacks += 1;
    this.logger.debug(
      `narrowed catalog write of ${businessId} runs in full (${reason})`,
    );
    return NARROW_FALLBACK;
  }

  /**
   * The price book and change set of `revision` when only `candidates` can
   * have changed on the effective menu (`before` / `after`: the effective
   * menu read for at least those items): the change set is the candidates
   * whose effective wire differs (`changedItemIds`); the book is the
   * previous one with those entries replaced (`recordMenuRevisionPatch`),
   * or, without a previous book row, the full book from one `readMenu`.
   */
  private async recordItemsRevisionInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    r: {
      previous: number;
      revision: number;
      candidates: readonly string[];
      before: Pick<MenuResponse, 'items'>;
      after: Pick<MenuResponse, 'items'>;
      /** Write the full book (a periodic rebuild) instead of a patch. */
      full?: boolean;
    },
  ): Promise<void> {
    const p = revisionPayload(r.candidates, r.before, r.after);
    const patched =
      !r.full &&
      (await recordMenuRevisionPatch(
        tx,
        businessId,
        r.revision,
        r.previous,
        p.patchIds,
        p.entries,
        p.changed,
      ));
    if (!patched) {
      const full = await readMenu(tx, businessId);
      await recordMenuRevision(
        tx,
        businessId,
        r.revision,
        menuDataOf(full),
        p.changed,
      );
    }
  }

  // ── LOC-1: revisions moved by the effective catalog ───────────────────

  /**
   * Bump the business's catalog revision without changing its own rows,
   * because its **effective** catalog changed: a brand-catalog write
   * reaching it (`bumpFranchiseMembersInTx`), an override write
   * (`writeOverrideInTx`), or a franchise join / leave (`lockBrandCatalogsInTx`
   * first, then the membership update, then this, in one transaction).
   *
   * Under the head lock: `revision + 1` (and `rows_revision` with it), the
   * change-feed row, and the price book of the new revision built from what
   * `GET …/menu` now serves (one `readMenu` inside the transaction). The
   * head's stamp moves with the revision, so every per-process menu cache
   * refetches. A business without a head gets one (and an empty catalog),
   * so a new outlet joining a brand sees the brand items at once.
   *
   * The caller emits `catalog:changed` after commit (`emitCatalogChanged`
   * with every scope).
   */
  async bumpRevisionInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    /**
     * RX-17: the item wire ids the change reaches (override writes know
     * them). Absent = not recorded: devices asking for a delta across this
     * revision refetch the menu (franchise joins and leaves, brand writes).
     */
    changedItemIds?: readonly string[],
    opts: {
      /**
       * Catalog-write scale: only these items' entries can differ on the
       * effective menu (no category or library group moved), so the price
       * book is the previous one with them re-read (one narrowed read and
       * one patch statement) instead of a full `readMenu`.
       */
      itemsOnly?: boolean;
    } = {},
  ): Promise<number> {
    const head = await this.lockHead(tx, businessId);
    const catalogId =
      head.ownCatalogId ?? (await this.createCatalog(tx, businessId));
    const revision = head.revision + 1;
    await tx.$executeRaw`
      UPDATE menu_items
         SET revision = ${revision},
             rows_revision = ${revision},
             catalog_id = ${catalogId},
             updated_at = (now() AT TIME ZONE 'UTC')
       WHERE id = ${head.id} AND business_id = ${businessId}`;
    await recordChange(tx, {
      businessId,
      entity: 'menu',
      entityId: head.id,
      op: 'upsert',
      version: revision,
    });
    if (
      opts.itemsOnly &&
      changedItemIds?.length &&
      revision % PRICE_BOOK_REBUILD_EVERY !== 0
    ) {
      const ids = [...new Set(changedItemIds)];
      const keep = new Set(ids);
      const now = await readPricingMenu(tx, businessId, ids, 0);
      const patched = await recordMenuRevisionPatch(
        tx,
        businessId,
        revision,
        head.revision,
        ids,
        priceBookOf({ items: now.items.filter((i) => keep.has(i.id)) }).items,
        changedItemIds,
      );
      if (patched) return revision;
    }
    // What the reads serve now: one statement.
    const menu = await readMenu(tx, businessId);
    await recordMenuRevision(
      tx,
      businessId,
      revision,
      menuDataOf(menu),
      changedItemIds,
    );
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
      /**
       * Catalog-write scale: the brand items whose wire this brand write
       * changed, when nothing else on the brand menu moved (categories,
       * library and quick groups unchanged). Each member then records them
       * as its change set and patches its price book with them, instead of
       * reading its whole effective menu. Absent = the full bump.
       */
      itemIds?: readonly string[];
      /** Members bumped in full anyway (the policy just cleared some of their overrides). */
      fullFor?: ReadonlySet<string>;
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
      const narrow = opts.itemIds !== undefined && !opts.fullFor?.has(id);
      out.push({
        businessId: id,
        revision: narrow
          ? await this.bumpRevisionInTx(tx, id, opts.itemIds, {
              itemsOnly: true,
            })
          : await this.bumpRevisionInTx(tx, id),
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
      targetKind: 'item' | 'option' | 'variant';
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
      o.targetKind === 'item'
        ? 'catalog_items'
        : o.targetKind === 'variant'
          ? 'catalog_variants'
          : 'catalog_options',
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
      throw new NotFoundException(
        'No such item, option or variant in this catalog',
      );
    }
    const ids = await this.overrideItemIdsInTx(tx, businessId, o);
    return this.bumpRevisionInTx(tx, businessId, ids, {
      itemsOnly: ids.length > 0,
    });
  }

  /**
   * RX-17: the item wire ids an override of this target shows on: the item
   * itself, a variant's item, an inline option's owner item. A library
   * option's override shows in `modifierGroups`, which every delta carries
   * whole, so it names no item.
   */
  private async overrideItemIdsInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    o: { catalogId: string; targetKind: string; targetId: string },
  ): Promise<string[]> {
    if (o.targetKind === 'item') return [o.targetId];
    const rows = await tx.$queryRaw<{ id: string | null }[]>(
      withCatalogScope(
        businessId,
        o.targetKind === 'variant'
          ? Prisma.sql`SELECT v.item_id AS id FROM catalog_variants v
               JOIN catalog_scope s ON s.id = v.catalog_id
              WHERE v.catalog_id = ${o.catalogId} AND v.id = ${o.targetId}`
          : Prisma.sql`SELECT g.owner_item_id AS id FROM catalog_options x
               JOIN catalog_scope s ON s.id = x.catalog_id
               JOIN catalog_option_groups g
                 ON g.catalog_id = x.catalog_id AND g.id = x.group_id
              WHERE x.catalog_id = ${o.catalogId} AND x.id = ${o.targetId}`,
      ),
    );
    return rows.flatMap((r) => (r.id ? [r.id] : []));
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
    o: {
      catalogId: string;
      targetKind: 'item' | 'option' | 'variant';
      targetId: string;
    },
  ): Promise<number | undefined> {
    await this.lockHead(tx, businessId);
    const n = await tx.$executeRaw`
      DELETE FROM catalog_outlet_overrides
       WHERE business_id = ${businessId} AND catalog_id = ${o.catalogId}
         AND target_kind = ${o.targetKind} AND target_id = ${o.targetId}`;
    if (n === 0) return undefined;
    const ids = await this.overrideItemIdsInTx(tx, businessId, o);
    return this.bumpRevisionInTx(tx, businessId, ids, {
      itemsOnly: ids.length > 0,
    });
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
   * The business's head row (one per business: UNIQUE(business_id), CAT-7a),
   * locked, plus its own catalog's id. Creates the head when the business
   * has none (`ON CONFLICT DO NOTHING`: two first writes racing both end up
   * locking the one head).
   */
  private async lockHead(
    tx: RawDb,
    businessId: string,
    /** A narrowed write's items: also answer `comboLinked` (same statement). */
    scopeIds?: readonly string[],
  ): Promise<HeadLock> {
    const select = () =>
      tx.$queryRaw<HeadLock[]>`${headSelectSql(businessId, scopeIds)}
       FOR UPDATE OF h`;
    let [head] = await select();
    if (!head) {
      await tx.$executeRaw`
        INSERT INTO menu_items (id, business_id, menu_version, revision, updated_at)
        VALUES (${randomUUID()}, ${businessId}, 1.0, 0, (now() AT TIME ZONE 'UTC'))
        ON CONFLICT (business_id) DO NOTHING`;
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
      e.kind === 'variant'
        ? menu.items.flatMap((i) => i.variants ?? [])
        : e.kind === 'item'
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
    options(item.variants);
  }
  for (const g of menu.modifierGroups ?? []) options(g.options);
}

/** The `MenuData` sections of a menu response (what the price book reads). */
export function menuDataOf(menu: MenuResponse): MenuData {
  return {
    categories: menu.categories,
    items: menu.items,
    modifierGroups: menu.modifierGroups,
    groups: menu.groups ?? [],
    ...(menu.posLayout && { posLayout: menu.posLayout }),
  };
}

/** The codes a row gains that the brand menu already carries. */
function newlyTakenCodes(
  codes: readonly string[],
  brandCodes: ReadonlySet<string>,
  had: ReadonlySet<string> | undefined,
): string[] {
  return codes.filter((c) => brandCodes.has(c) && !had?.has(c));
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
    !brand.variants.length &&
    !brand.categories.length &&
    !brand.optionGroups.length &&
    !brand.groups.length
  ) {
    return;
  }
  // A barcode / SKU a live brand item or (CAT-9) a brand variant carries,
  // newly put on an own item or variant (the `b:` / `f:` catalog_codes
  // scopes don't see each other).
  const brandCodes = new Set([
    ...liveCodes(brand.items),
    ...variantCodes(brand.variants),
  ]);
  const had = new Map<string, Set<string>>([
    ...(before?.items ?? []).map(
      (i) => [`i:${i.id}`, new Set(codesOf(i))] as const,
    ),
    ...(before?.variants ?? []).map(
      (v) => [`v:${v.id}`, new Set(codesOf(v))] as const,
    ),
  ]);
  const changed = [
    ...[...diff.items.insert, ...diff.items.update.map((u) => u.row)]
      .filter((i) => i.archivedAt === undefined)
      .map((i) => ({ key: `i:${i.id}`, codes: codesOf(i) })),
    ...[...diff.variants.insert, ...diff.variants.update.map((u) => u.row)].map(
      (v) => ({ key: `v:${v.id}`, codes: codesOf(v) }),
    ),
  ];
  const taken = changed.flatMap(({ key, codes }) =>
    newlyTakenCodes(codes, brandCodes, had.get(key)),
  );
  if (taken.length) {
    throw catalogCodeTaken(
      taken,
      'A barcode or SKU in this change is already used by an item of your brand menu',
    );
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
 * outlet's overrides applied, local winning id collisions), or `ownMenu`
 * (the own rows assembled) itself when there is nothing beyond the own
 * rows (every single-outlet business: byte-identical to before LOC-1).
 */
export function effectiveMenuData(
  own: RowSet,
  loaded: Pick<WritableCatalog, 'brand' | 'overrides'>,
  ownCatalogId: string,
  ownMenu: MenuData,
): MenuData {
  const b = loaded.brand;
  const brandRows =
    b.items.length +
    b.categories.length +
    b.optionGroups.length +
    b.options.length +
    b.groups.length;
  if (brandRows === 0 && loaded.overrides.length === 0) return ownMenu;
  return menuDataOf(
    assembleMenu(mergeRowSets(own, b), loaded.overrides, {
      localCatalogId: ownCatalogId,
    }),
  );
}

// ── Catalog-write scale: item-narrowed writes ────────────────────────────

/**
 * The business's head row (oldest; one per business since CAT-7a) and its
 * own catalog's id; with a narrowed write's items, also `comboLinked`: one
 * of them is a combo with components or a component of an own combo. The
 * caller adds `FOR UPDATE OF h` to lock it.
 */
function headSelectSql(
  businessId: string,
  scopeIds?: readonly string[],
): Prisma.Sql {
  const combo = scopeIds
    ? Prisma.sql`,
           EXISTS (SELECT 1 FROM catalog_combo_components cc
                     JOIN catalogs k ON k.id = cc.catalog_id
                    WHERE k.business_id = ${businessId}
                      AND (cc.component_item_id = ANY(${[...scopeIds]}::text[])
                        OR cc.combo_item_id = ANY(${[...scopeIds]}::text[]))) AS "comboLinked"`
    : Prisma.empty;
  return Prisma.sql`
    SELECT h.id, h.revision, h.rows_revision AS "rowsRevision",
           h.catalog_id AS "catalogId",
           (SELECT c.id FROM catalogs c WHERE c.business_id = ${businessId}) AS "ownCatalogId",
           h.menu_version::text AS "menuVersion",
           to_char(h.last_published, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastPublished"${combo}
      FROM menu_items h
     WHERE h.business_id = ${businessId}
     ORDER BY h.created_at ASC, h.id ASC
     LIMIT 1`;
}

/** A head row read as JSON (`row_to_json` of `headSelectSql`). */
function headLockOf(
  raw: Record<string, unknown> | null | undefined,
): HeadLock | undefined {
  if (!raw || typeof raw.id !== 'string') return undefined;
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: raw.id,
    revision: Number(raw.revision ?? 0),
    rowsRevision: n(raw.rowsRevision),
    catalogId: (raw.catalogId as string | null) ?? null,
    ownCatalogId: (raw.ownCatalogId as string | null) ?? null,
    menuVersion:
      typeof raw.menuVersion === 'string'
        ? raw.menuVersion
        : JSON.stringify(raw.menuVersion ?? 1),
    lastPublished: (raw.lastPublished as string | null) ?? null,
    ...(typeof raw.comboLinked === 'boolean' && {
      comboLinked: raw.comboLinked,
    }),
  };
}

/** The head info rows are assembled with (revision 0 until the head is known). */
function headInfoOf(head?: HeadLock): CatalogHeadInfo {
  if (!head) return { revision: 0, menuVersion: 1 };
  return {
    revision: head.revision,
    menuVersion: Number(head.menuVersion),
    ...(head.lastPublished && { lastPublished: head.lastPublished }),
  };
}

/** `writeItemsInTx` couldn't prove the narrowed plan; run the full write. */
const NARROW_FALLBACK: unique symbol = Symbol('NARROW_FALLBACK');

/** The optimistic narrowed write saw the head move: plan again under the lock. */
const NARROW_RELOCK: unique symbol = Symbol('NARROW_RELOCK');

/**
 * The change set and price-book entries of a revision where only
 * `candidates` can have changed (`before` / `after`: effective menus read
 * for at least those items): changed = the candidates whose wire differs;
 * the book entries to replace are those (or every candidate when too many
 * changed to record).
 */
function revisionPayload(
  candidates: readonly string[],
  before: Pick<MenuResponse, 'items'>,
  after: Pick<MenuResponse, 'items'>,
) {
  const keep = new Set(candidates);
  const pick = (m: Pick<MenuResponse, 'items'>) => ({
    items: m.items.filter((i) => keep.has(i.id)),
  });
  const now = pick(after);
  const changed = changedItemIds(pick(before), now);
  return {
    changed,
    patchIds: changed ?? [...keep],
    entries: priceBookOf(now).items,
  };
}

/**
 * RX-17b: the price book of a full catalog write. The write has both whole
 * effective menus in hand, so when only items changed in the book (its
 * library groups and category kitchen flags are the same), the change set
 * is recorded and the head was current (its book is the rows' own), the
 * book is a v3 delta with the changed items' entries
 * (`recordMenuRevisionPatch`: no full book built or stored); else, on a
 * periodic rebuild revision, or when the patch can't be written, the full
 * book of `after`. Like a narrowed write's patch, an entry an older book
 * got wrong is carried over until the next periodic rebuild
 * (`PRICE_BOOK_REBUILD_EVERY`).
 */
async function recordFullWriteRevision(
  tx: Prisma.TransactionClient,
  businessId: string,
  r: {
    previous: number;
    revision: number;
    before: MenuData;
    after: MenuData;
    changed: string[] | null;
    /** Write the full book (the head wasn't current). */
    full?: boolean;
  },
): Promise<void> {
  if (
    !r.full &&
    r.changed !== null &&
    r.revision % PRICE_BOOK_REBUILD_EVERY !== 0 &&
    sameBookShared(r.before, r.after)
  ) {
    const keep = new Set(r.changed);
    const entries = priceBookOf({
      items: (r.after.items ?? []).filter((i) => keep.has(i.id)),
    }).items;
    const patched = await recordMenuRevisionPatch(
      tx,
      businessId,
      r.revision,
      r.previous,
      r.changed,
      entries,
      r.changed,
    );
    if (patched) return;
  }
  await recordMenuRevision(tx, businessId, r.revision, r.after, r.changed);
}

/** The book's library groups and category flags are the same in both menus. */
function sameBookShared(before: MenuData, after: MenuData): boolean {
  const shared = (m: MenuData) => {
    const b = priceBookOf({
      modifierGroups: m.modifierGroups,
      categories: m.categories,
    });
    return JSON.stringify([b.modifierGroups, b.categories]);
  };
  return shared(before) === shared(after);
}

/**
 * Narrowed writes written, fallen back to the full write and planned again
 * under the head lock (the head moved after the unlocked snapshot), since
 * the process started (tests and benchmarks read it).
 */
export const catalogWriteStats = { narrowed: 0, fallbacks: 0, relocks: 0 };

/**
 * A patched price book copies every untouched entry from the previous one;
 * one revision in this many is rebuilt from the whole effective menu
 * instead (a narrowed write, an override, a brand fan-out, or, RX-17b, a
 * full write whose book only changed items), so an entry
 * an older book got wrong (written before LOC-1, a pre-existing row kept
 * by `ON CONFLICT DO NOTHING`) never outlives it for long.
 */
export const PRICE_BOOK_REBUILD_EVERY = 64;

/** A scope this large is a bulk edit of the catalog: the full write plans it. */
export const NARROW_MAX_ITEMS = 500;

/**
 * Kill switch: `CATALOG_NARROW_WRITES=off` plans every write from the full
 * catalog, as before.
 */
export function narrowWritesEnabled(): boolean {
  return (process.env.CATALOG_NARROW_WRITES ?? '').toLowerCase() !== 'off';
}

/** A narrowed mutation asked for something only the full draft has. */
class NarrowScopeError extends Error {}

/**
 * The mutation context of a narrowed write: the brand layout targets are
 * POS-layout facts a scoped edit never needs; asking falls back to the full
 * write.
 */
const NARROW_CONTEXT: CatalogMutationContext = Object.freeze({
  get brandCategoryIds(): ReadonlySet<string> {
    throw new NarrowScopeError('brandCategoryIds');
  },
  get brandGroupIds(): ReadonlySet<string> {
    throw new NarrowScopeError('brandGroupIds');
  },
});

/**
 * Every versioned `expect` names a row the narrowed read holds (a scoped
 * item, one of its variants, a category or library group), so
 * `checkExpectedVersions` checks it exactly as the full write would.
 */
export function expectsCovered(
  menu: MenuResponse,
  scope: readonly string[],
  expect: readonly ExpectedVersion[],
): boolean {
  const items = new Set(scope);
  const variants = new Set(
    menu.items.flatMap((i) => (i.variants ?? []).map((v) => v.id)),
  );
  return expect.every((e) => {
    if (e.version === undefined) return true;
    switch (e.kind) {
      case 'item':
        return items.has(e.id);
      case 'variant':
        return variants.has(e.id);
      case 'category':
      case 'modifierGroup':
        return true;
      default:
        return false;
    }
  });
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((id, k) => id === y[k]);
}

/** The categories and library groups of a draft, as one comparable string. */
function smallCollectionsKey(menu: MenuData): string {
  return stableStringify([menu.categories ?? [], menu.modifierGroups ?? []]);
}

/**
 * The diff writes a row of a table a narrowed write keeps whole
 * (categories, library option groups and their options, quick groups and
 * their items, POS tabs).
 */
export function touchesSmallCollections(
  diff: RowDiff,
  libraryGroupIds: ReadonlySet<string>,
): boolean {
  const rows = <R>(d: {
    insert: R[];
    update: { row: R }[];
    upsert: R[];
    delete: R[];
  }): R[] => [
    ...d.insert,
    ...d.update.map((u) => u.row),
    ...d.upsert,
    ...d.delete,
  ];
  if (rows(diff.categories).length || rows(diff.groups).length) return true;
  if (rows(diff.groupItems).length || rows(diff.posTabs).length) return true;
  if (rows(diff.optionGroups).some((g) => g.ownerItemId === undefined)) {
    return true;
  }
  return rows(diff.options).some((o) => libraryGroupIds.has(o.groupId));
}

/** The raw barcodes / SKUs the items and variants of a row set carry (live items). */
function scopeCodes(rows: RowSet): string[] {
  const out = new Set<string>();
  for (const i of rows.items) {
    if (i.archivedAt !== undefined) continue;
    if (i.barcode) out.add(i.barcode);
    if (i.sku) out.add(i.sku);
  }
  for (const v of rows.variants) {
    if (v.barcode) out.add(v.barcode);
    if (v.sku) out.add(v.sku);
  }
  return [...out];
}

/**
 * The money backstop of a write: where the price book of the edited draft
 * and of the rows written differ ([] = none). One canonical comparison;
 * the per-path diff only when they differ (for the log).
 */
export function priceDrift(draft: MenuData, own: MenuData) {
  const a = canonicalMenu(priceBookOf(draft));
  const b = canonicalMenu(priceBookOf(own));
  if (stableStringify(a) === stableStringify(b)) return [];
  return diffValues(a, b);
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

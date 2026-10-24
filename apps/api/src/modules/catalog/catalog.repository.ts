import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { recordChange, recordMenuRevision } from 'src/lib/sync';
import { priceBookOf } from 'src/lib/sync/price-book';
import { PrismaService } from 'src/modules/prisma';
import type { MenuData, MenuResponse } from 'src/modules/menu';
import { planBusiness } from './catalog-backfill';
import { canonicalMenu, diffValues } from './catalog-normalise';
import {
  applyRowDiff,
  CatalogRowVersionError,
  insertLeftovers,
  loadWritableCatalogRows,
  type RawDb,
} from './catalog-rows.store';
import {
  assembleMenu,
  explodeMenu,
  type CatalogHeadInfo,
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
 * Only the business's **own** catalog is ever read for writing or written:
 * the brand catalog (LOC-1/CAT-8) is outside the write scope, so a member
 * outlet can't edit it through an outlet route. The compat copy and the
 * price book are the own catalog's (brand rows and overrides join them in
 * LOC-1).
 */
@Injectable()
export class CatalogRepository {
  private readonly logger = new Logger(CatalogRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async write<T>(
    businessId: string,
    mutate: (menu: MenuData) => T | typeof NO_CATALOG_CHANGE,
    opts: { expect?: ExpectedVersion[] } = {},
  ): Promise<CatalogWriteResult<T>> {
    try {
      return await this.prisma.$transaction(
        (tx) => this.writeInTx(tx, businessId, mutate, opts),
        CATALOG_TX,
      );
    } catch (e) {
      if (e instanceof CatalogRowVersionError) {
        // Only reachable if a row moved without the head lock (it can't
        // through this repository): treat it as a conflict, never a 500.
        throw new ConflictException({
          code: 'CATALOG_VERSION_CONFLICT',
          message: 'This was changed by someone else. Reload it and try again.',
        });
      }
      if (sqlState(e) === '23505') {
        throw new ConflictException(
          'A barcode or SKU in this change is already used by another item',
        );
      }
      throw e;
    }
  }

  private async writeInTx<T>(
    tx: Prisma.TransactionClient,
    businessId: string,
    mutate: (menu: MenuData) => T | typeof NO_CATALOG_CHANGE,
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

    let before = await loadWritableCatalogRows(tx, businessId, info);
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
    const result = mutate(draft);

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
    if (plan.changes === 0) {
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
    await applyRowDiff(tx, businessId, catalogId, plan.diff);
    changes += plan.changes;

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
    // commit with it (offline-write-brief §4.1, §5.2).
    await recordChange(tx, {
      businessId,
      entity: 'menu',
      entityId: head.id,
      op: 'upsert',
      version: revision,
    });
    await recordMenuRevision(tx, businessId, revision, compat);
    return { result, written: true, revision, menu, changes, healed };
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
             to_char(h.last_published, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastPublished"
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

import {
  assembleMenu,
  checkExpectedVersions,
  explodeMenu,
  menuDataOf,
  NO_BRAND_CONTEXT,
  NO_CATALOG_CHANGE,
  planRowWrite,
  type CatalogMutation,
  type CatalogWriteResult,
  type ExpectedVersion,
  type RowSet,
} from 'src/modules/catalog';
import type { MenuData } from 'src/modules/menu/interfaces';

/**
 * An in-memory `CatalogRepository` for MenuService unit specs (CAT-3). It
 * runs the same pure pipeline as the real one (assemble the rows → check
 * `expectedVersion` → mutate → explode → plan the row diff with versions →
 * assemble the compat copy) over rows kept in memory, and hands the compat
 * copy and the new revision to `save` (the spec's stored menu row), so the
 * spec's `getMenu` reads what a real write would leave.
 *
 * The rows start from `load()` (the spec's stored blob) the first time, and
 * again whenever the blob changed behind the repository's back (the
 * self-heal of a legacy write).
 */
export class FakeCatalogRepository {
  rows?: RowSet;
  private lastSaved?: string;
  readonly writes: Array<{ businessId: string; revision: number }> = [];

  constructor(
    private readonly load: () => { blob: unknown; revision: number },
    private readonly save: (blob: MenuData, revision: number) => void,
    private readonly ids = { businessId: 'r-1', catalogId: 'cat-r-1' },
  ) {}

  private now() {
    return new Date().toISOString();
  }

  private current(): { rows: RowSet; revision: number } {
    const { blob, revision } = this.load();
    const key = JSON.stringify(blob);
    if (!this.rows || key !== this.lastSaved) {
      const ex = explodeMenu(blob, {
        businessId: this.ids.businessId,
        catalogId: this.ids.catalogId,
        head: { revision, menuVersion: 1 },
        now: this.now(),
      });
      // Heal as a diff so versions of unchanged rows survive.
      this.rows = this.rows
        ? planRowWrite(this.rows, ex.rows, this.now()).rows
        : planRowWrite({ ...ex.rows, ...emptyLists() }, ex.rows, this.now())
            .rows;
    }
    this.rows.head = { revision, menuVersion: 1 };
    return { rows: this.rows, revision };
  }

  write<T>(
    businessId: string,
    mutate: CatalogMutation<T>,
    opts: { expect?: ExpectedVersion[] } = {},
  ): Promise<CatalogWriteResult<T>> {
    try {
      const { rows, revision } = this.current();
      const menu = assembleMenu(rows);
      checkExpectedVersions(menu, opts.expect ?? []);
      const draft = structuredClone(menuDataOf(menu));
      const result = mutate(draft, NO_BRAND_CONTEXT);
      if (result === NO_CATALOG_CHANGE) {
        return Promise.resolve({
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- no result on a no-op
          result: undefined as unknown as T,
          written: false,
          revision,
          menu,
          changes: 0,
        });
      }
      const ex = explodeMenu(draft, {
        businessId: this.ids.businessId,
        catalogId: this.ids.catalogId,
        head: rows.head,
        now: this.now(),
      });
      const plan = planRowWrite(rows, ex.rows, this.now());
      const next = revision + 1;
      plan.rows.head = { revision: next, menuVersion: 1 };
      this.rows = plan.rows;
      const after = assembleMenu(plan.rows);
      const compat = menuDataOf(after);
      this.lastSaved = JSON.stringify(compat);
      this.save(structuredClone(compat), next);
      this.writes.push({ businessId, revision: next });
      return Promise.resolve({
        result,
        written: true,
        revision: next,
        menu: after,
        changes: plan.changes,
      });
    } catch (e) {
      return Promise.reject(e as Error);
    }
  }
}

function emptyLists(): Omit<RowSet, 'head'> {
  return {
    categories: [],
    items: [],
    food: [],
    service: [],
    serviceStaff: [],
    serviceResources: [],
    comboComponents: [],
    optionGroups: [],
    options: [],
    itemOptionGroups: [],
    groups: [],
    groupItems: [],
    itemAxes: [],
    variants: [],
    variantValues: [],
    posTabs: [],
    codes: [],
  };
}

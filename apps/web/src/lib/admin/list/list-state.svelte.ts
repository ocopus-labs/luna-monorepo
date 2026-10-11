import { page } from '$app/state';
import { setUrlParams } from '../url';
import {
  apiParams,
  filterSignature,
  readList,
  resetFilters,
  sortChange,
  toUrl,
  type ListSpec,
  type ListView,
  type SortOrder,
} from './list-url';

/**
 * One admin list's URL state, bound to `page.url` (admin-tables brief).
 * Pages read `list.view` for the controls and `list.params` for the query;
 * `remember(asOf)` keeps the snapshot of the first page read, so page 2+
 * asks the server for rows as of that instant and never repeats or skips a
 * row while new ones arrive. Changing a filter or the sort drops it.
 */
export class AdminList {
  readonly spec: ListSpec;
  #snap = $state<{ sig: string; asOf: string } | null>(null);

  constructor(spec: ListSpec) {
    this.spec = spec;
  }

  get view(): ListView {
    return readList(page.url, this.spec);
  }

  /** The snapshot for the current filters, if one has been read. */
  get asOf(): string | null {
    const snap = this.#snap;
    return snap && snap.sig === filterSignature(this.view) ? snap.asOf : null;
  }

  /** Filters, search, dates and sort as the API takes them. */
  get filterParams(): Record<string, string | number> {
    return apiParams(this.view);
  }

  /** The query for an offset list: filters + page + the snapshot past page 1. */
  get params(): Record<string, string | number> {
    const view = this.view;
    const out = apiParams(view);
    out.page = view.page;
    const asOf = this.asOf;
    if (view.page > 1 && asOf) out.asOf = asOf;
    return out;
  }

  /** Keep the first snapshot the server reports for these filters. */
  remember(asOf: string | Date | null | undefined): void {
    if (!asOf) return;
    const sig = filterSignature(this.view);
    if (this.#snap?.sig === sig) return;
    this.#snap = { sig, asOf: typeof asOf === 'string' ? asOf : asOf.toISOString() };
  }

  /** Forget the snapshot: the next read is of the latest rows. */
  release(): void {
    this.#snap = null;
  }

  /** Set list parameters by their plain names; the page goes back to 1. */
  set(next: Record<string, string | null>, keepPage = false): void {
    setUrlParams(
      page.url,
      toUrl(this.spec, keepPage ? next : { ...next, page: null }),
      true,
    );
  }

  setPage(n: number): void {
    setUrlParams(page.url, toUrl(this.spec, { page: n > 1 ? String(n) : null }), true);
  }

  sort(key: string, first: SortOrder): void {
    setUrlParams(page.url, sortChange(this.view, this.spec, key, first), true);
  }

  reset(): void {
    this.#snap = null;
    setUrlParams(page.url, resetFilters(this.spec), true);
  }
}

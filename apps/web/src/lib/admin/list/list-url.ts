/**
 * Admin list state in the URL (admin-tables brief): every table's filters,
 * search, IST date range, sort and page are query parameters, so a view is
 * shareable and survives a reload. This module is pure (no Svelte) so the
 * parsing and the reset rules are unit-tested; `list-state.svelte.ts` binds
 * it to `page.url`.
 *
 * URL keys: one per facet (its API name), `q` (search), `from` / `to`
 * (`YYYY-MM-DD`, IST), `sort`, `order`, `page`. A list embedded in another
 * page sets `prefix` so its keys (`drift_q`, `drift_page`) don't collide.
 */

export type SortOrder = 'asc' | 'desc';

export interface ListSpec {
  /**
   * Facet URL keys and what they accept: an allowlist of values, a pattern
   * mirroring the API DTO's `@Matches`, or `null` for an id token.
   */
  readonly facets: Readonly<Record<string, readonly string[] | RegExp | null>>;
  /** Server sort allowlist; the first sort a header click gives is per key. */
  readonly sortKeys: readonly string[];
  readonly defaultSort: string;
  /** The server's default sort when it depends on a facet (resolved drift). */
  readonly defaultSortFor?: (facets: Readonly<Record<string, string | null>>) => string;
  readonly defaultOrder?: SortOrder;
  /** The list has a `from`/`to` date range. */
  readonly dates?: boolean;
  /** The list has a free-text search (`q`). */
  readonly search?: boolean;
  /** URL key prefix for a list that shares its page with others. */
  readonly prefix?: string;
}

/** The URL key of a list parameter (`q`, `page`, a facet), with the prefix. */
export const urlKey = (spec: Pick<ListSpec, 'prefix'>, name: string) =>
  spec.prefix ? `${spec.prefix}_${name}` : name;

export interface ListView {
  readonly facets: Readonly<Record<string, string | null>>;
  readonly search: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly sortBy: string;
  readonly sortOrder: SortOrder;
  /** The sort differs from the default. */
  readonly customSort: boolean;
  readonly page: number;
  /** Facets, search and dates in force (sort and page don't count). */
  readonly activeFilters: number;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Row ids, as the API's `ID_TOKEN`. */
export const ID_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
/** Event types and similar, as the API's `SLUG_TOKEN`. */
export const SLUG_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;

/** A real `YYYY-MM-DD` calendar day (2026-02-31 is not). */
export function isDayKey(v: string | null | undefined): v is string {
  const m = v ? DAY.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

const accepts = (rule: readonly string[] | RegExp | null, v: string) =>
  rule instanceof RegExp ? rule.test(v) : rule ? rule.includes(v) : ID_TOKEN.test(v);

/** Read a list's state from a URL, dropping anything the server would 400. */
export function readList(url: URL, spec: ListSpec): ListView {
  const q = url.searchParams;
  const get = (name: string) => q.get(urlKey(spec, name));
  const facets: Record<string, string | null> = {};
  let active = 0;
  for (const [key, allowed] of Object.entries(spec.facets)) {
    const raw = get(key)?.trim() || null;
    const ok = raw !== null && accepts(allowed, raw);
    facets[key] = ok ? raw : null;
    if (ok) active += 1;
  }
  const rawSearch = spec.search ? get('q')?.trim().slice(0, 100) || null : null;
  if (rawSearch) active += 1;

  let from = spec.dates && isDayKey(get('from')) ? get('from') : null;
  let to = spec.dates && isDayKey(get('to')) ? get('to') : null;
  if (from && to && from > to) [from, to] = [null, null];
  if (from || to) active += 1;

  const rawSort = get('sort');
  const defaultSort = spec.defaultSortFor?.(facets) ?? spec.defaultSort;
  const sortBy = rawSort && spec.sortKeys.includes(rawSort) ? rawSort : defaultSort;
  const rawOrder = get('order');
  const defaultOrder = spec.defaultOrder ?? 'desc';
  const sortOrder: SortOrder = rawOrder === 'asc' || rawOrder === 'desc' ? rawOrder : defaultOrder;
  const page = Math.min(10_000, Math.max(1, Math.floor(Number(get('page') ?? '1')) || 1));

  return {
    facets,
    search: rawSearch,
    from,
    to,
    sortBy,
    sortOrder,
    customSort: sortBy !== defaultSort || sortOrder !== defaultOrder,
    page,
    activeFilters: active,
  };
}

/**
 * The API query for a view: facets by name, then search and dates; the
 * sort only when it isn't the default, so the server's own default
 * (newest first) applies otherwise.
 */
export function apiParams(view: ListView): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(view.facets)) if (v) out[k] = v;
  if (view.search) out.search = view.search;
  if (view.from) out.from = view.from;
  if (view.to) out.to = view.to;
  if (view.customSort) {
    out.sortBy = view.sortBy;
    out.sortOrder = view.sortOrder;
  }
  return out;
}

/** Plain parameter names to this list's URL keys. */
export function toUrl(
  spec: Pick<ListSpec, 'prefix'>,
  next: Record<string, string | null>,
): Record<string, string | null> {
  if (!spec.prefix) return next;
  return Object.fromEntries(Object.entries(next).map(([k, v]) => [urlKey(spec, k), v]));
}

/** URL changes that clear every filter (sort is kept; page goes back to 1). */
export function resetFilters(spec: ListSpec): Record<string, null> {
  const out: Record<string, null> = { q: null, from: null, to: null, page: null };
  for (const k of Object.keys(spec.facets)) out[k] = null;
  return toUrl(spec, out) as Record<string, null>;
}

/**
 * The URL change for a header click: the same column flips direction, a
 * new column starts at `first` (newest / largest first for times and
 * amounts, A→Z for names). Back to the default sort clears the keys.
 */
export function sortChange(
  view: ListView,
  spec: ListSpec,
  key: string,
  first: SortOrder,
): Record<string, string | null> {
  const order: SortOrder =
    view.sortBy === key ? (view.sortOrder === 'asc' ? 'desc' : 'asc') : first;
  const defaultSort = spec.defaultSortFor?.(view.facets) ?? spec.defaultSort;
  const isDefault = key === defaultSort && order === (spec.defaultOrder ?? 'desc');
  return toUrl(
    spec,
    isDefault ? { sort: null, order: null, page: null } : { sort: key, order, page: null },
  );
}

/** The URL change for an explicit sort (a `DataTable` header); the default clears the keys. */
export function sortTo(
  spec: ListSpec,
  facets: Readonly<Record<string, string | null>>,
  key: string,
  order: SortOrder,
): Record<string, string | null> {
  const defaultSort = spec.defaultSortFor?.(facets) ?? spec.defaultSort;
  const isDefault = key === defaultSort && order === (spec.defaultOrder ?? 'desc');
  return toUrl(
    spec,
    isDefault ? { sort: null, order: null, page: null } : { sort: key, order, page: null },
  );
}

/** A stable signature of everything but the page (snapshot ownership). */
export function filterSignature(view: ListView): string {
  return JSON.stringify([
    view.facets,
    view.search,
    view.from,
    view.to,
    view.sortBy,
    view.sortOrder,
  ]);
}

import type {
  ColumnFiltersState,
  SortingState,
  TableState,
  VisibilityState,
} from '@tanstack/table-core';
import type { ColumnFilterKind } from './types';

/**
 * Table state ⇄ URL search params, so reload and back/forward keep a view
 * (PRD 00 FND-FR-38, PRD 08 CAT-FR-07). Pure functions; defaults are left
 * out of the URL, so a fresh view has a clean address.
 *
 * Keys (with the optional `prefix`, for two tables on one page):
 * - `q` global search · `sort` `name,-price` · `page` 1-based · `size`
 * - `hide` hidden column ids · `f.<columnId>` a column filter, or the name
 *   from `filterKeys` (e.g. `{ categoryId: 'categoryId' }` → `?categoryId=`)
 *
 * Filter encodings: text/select as is; multi-select `a,b` (each part URI-
 * encoded); ranges `min..max` with either side optional; boolean `true`/`false`.
 */
export interface TableUrlOptions {
  readonly prefix?: string;
  /** The filter kind per filterable column; columns not listed aren't read or written. */
  readonly filters?: Readonly<Record<string, ColumnFilterKind>>;
  /** Param name per filter column (default `f.<columnId>`). */
  readonly filterKeys?: Readonly<Record<string, string>>;
  /** The page size that is left out of the URL. */
  readonly defaultPageSize?: number;
  /** Override the base key names. */
  readonly keys?: Partial<Record<'global' | 'sort' | 'page' | 'size' | 'hide', string>>;
}

export type TableUrlState = Pick<
  TableState,
  'sorting' | 'columnFilters' | 'globalFilter' | 'pagination' | 'columnVisibility'
>;

function names(options: TableUrlOptions) {
  const p = options.prefix ?? '';
  const k = options.keys ?? {};
  return {
    global: p + (k.global ?? 'q'),
    sort: p + (k.sort ?? 'sort'),
    page: p + (k.page ?? 'page'),
    size: p + (k.size ?? 'size'),
    hide: p + (k.hide ?? 'hide'),
    filter: (id: string) => p + (options.filterKeys?.[id] ?? `f.${id}`),
  };
}

function encodeFilter(kind: ColumnFilterKind, value: unknown): string | null {
  switch (kind) {
    case 'text':
    case 'select':
      return typeof value === 'string' && value !== '' ? value : null;
    case 'multi-select':
      return Array.isArray(value) && value.length
        ? value.map((v) => encodeURIComponent(String(v))).join(',')
        : null;
    case 'number-range':
    case 'date-range': {
      if (!Array.isArray(value)) return null;
      const [a, b] = value as unknown[];
      const s = (v: unknown) => (v === undefined || v === null || v === '' ? '' : String(v));
      return s(a) || s(b) ? `${s(a)}..${s(b)}` : null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? String(value) : null;
  }
}

function decodeFilter(kind: ColumnFilterKind, raw: string): unknown {
  switch (kind) {
    case 'text':
    case 'select':
      return raw || undefined;
    case 'multi-select': {
      const list = raw.split(',').filter(Boolean).map(decodeURIComponent);
      return list.length ? list : undefined;
    }
    case 'number-range': {
      const [a = '', b = ''] = raw.split('..');
      const n = (v: string) => (v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
      const range = [n(a), n(b)];
      return range.some((v) => v !== undefined) ? range : undefined;
    }
    case 'date-range': {
      const [a = '', b = ''] = raw.split('..');
      const d = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
      const range = [d(a), d(b)];
      return range.some((v) => v !== undefined) ? range : undefined;
    }
    case 'boolean':
      return raw === 'true' ? true : raw === 'false' ? false : undefined;
  }
}

/** Write the table's view into `params` (a copy), leaving unrelated params alone. */
export function tableStateToSearchParams(
  state: Partial<TableUrlState>,
  options: TableUrlOptions = {},
  base: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const params = new URLSearchParams(base);
  const n = names(options);
  const set = (key: string, value: string | null) => {
    if (value === null || value === '') params.delete(key);
    else params.set(key, value);
  };

  if (state.globalFilter !== undefined) {
    set(n.global, String(state.globalFilter ?? '').trim() || null);
  }
  if (state.sorting !== undefined) {
    set(n.sort, state.sorting.map((s) => `${s.desc ? '-' : ''}${s.id}`).join(',') || null);
  }
  if (state.pagination !== undefined) {
    const { pageIndex, pageSize } = state.pagination;
    set(n.page, pageIndex > 0 ? String(pageIndex + 1) : null);
    set(
      n.size,
      options.defaultPageSize !== undefined && pageSize !== options.defaultPageSize
        ? String(pageSize)
        : null,
    );
  }
  if (state.columnVisibility !== undefined) {
    const hidden = Object.entries(state.columnVisibility)
      .filter(([, visible]) => visible === false)
      .map(([id]) => id)
      .sort();
    set(n.hide, hidden.join(',') || null);
  }
  if (state.columnFilters !== undefined) {
    for (const [id, kind] of Object.entries(options.filters ?? {})) {
      const value = state.columnFilters.find((f) => f.id === id)?.value;
      set(n.filter(id), value === undefined ? null : encodeFilter(kind, value));
    }
  }
  return params;
}

/** Read a view back from the URL; anything missing or malformed is left at its default. */
export function searchParamsToTableState(
  params: URLSearchParams,
  options: TableUrlOptions = {},
): TableUrlState {
  const n = names(options);
  const sorting: SortingState = (params.get(n.sort) ?? '')
    .split(',')
    .filter(Boolean)
    .map((part) => ({ id: part.replace(/^-/, ''), desc: part.startsWith('-') }));
  const page = Math.max(1, Math.floor(Number(params.get(n.page))) || 1);
  const size = Math.floor(Number(params.get(n.size)));
  const columnVisibility: VisibilityState = Object.fromEntries(
    (params.get(n.hide) ?? '')
      .split(',')
      .filter(Boolean)
      .map((id) => [id, false]),
  );
  const columnFilters: ColumnFiltersState = [];
  for (const [id, kind] of Object.entries(options.filters ?? {})) {
    const raw = params.get(n.filter(id));
    if (raw === null) continue;
    const value = decodeFilter(kind, raw);
    if (value !== undefined) columnFilters.push({ id, value });
  }
  return {
    globalFilter: params.get(n.global) ?? '',
    sorting,
    pagination: {
      pageIndex: page - 1,
      pageSize: size > 0 ? size : (options.defaultPageSize ?? 50),
    },
    columnVisibility,
    columnFilters,
  };
}

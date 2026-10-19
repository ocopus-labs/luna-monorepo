import {
  getCoreRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type ColumnDef,
  type FilterFn,
  type Row,
  type RowData,
  type Table,
  type TableState,
  type Updater,
} from '@tanstack/table-core';
import { m } from '@ocopus/i18n/messages';
import { createTable } from '../table/create-table.svelte';
import './types';
import type { ColumnFilterKind } from './types';

/**
 * The shared data table's state model (PRD 00 §13.1 Table): TanStack
 * table-core under runes, with every feature off until a page turns it on.
 * `<DataTable model={…}>` renders it with our `Table` markup.
 *
 * Two modes:
 * - `client` (default): the table sorts, filters and pages `data` itself.
 * - `server`: `data` is one page from the API; sorting, filters and paging
 *   are manual, `rowCount` is the server total, and `onStateChange` tells the
 *   page what to fetch (sync it to the URL with `tableStateToSearchParams`).
 *
 * Row ids come from `getRowId`, so a selection survives paging and refetches.
 */

export interface DataTableFeatures {
  sorting?: boolean | { readonly multi?: boolean };
  /** Per-column filters (columns opt in with `meta.filter`). */
  columnFilters?: boolean;
  /** One search box across the table (`globalFilter`). */
  globalFilter?: boolean | { readonly placeholder?: string; readonly debounceMs?: number };
  pagination?: boolean | { readonly pageSizes?: readonly number[] };
  selection?: boolean;
  columnVisibility?: boolean;
  pinning?: boolean;
  resizing?: boolean;
  reordering?: boolean;
  /** Expandable rows: sub-rows (`getSubRows`) or a detail panel (`detail` snippet). */
  expanding?: boolean;
  /** Group by a column, with each column's `aggregationFn`. */
  grouping?: boolean;
}

export interface DataTableOptions<T extends RowData> {
  /** Pass through a getter so the table follows it: `get data() { return rows }`. */
  readonly data: readonly T[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly columns: readonly ColumnDef<T, any>[];
  readonly getRowId: (row: T, index: number) => string;
  readonly mode?: 'client' | 'server';
  /** Server mode: the total number of rows matching the current filters. */
  readonly rowCount?: number;
  readonly features?: DataTableFeatures;
  /** Starting state for keys the page doesn't control (e.g. parsed from the URL). */
  readonly initialState?: Partial<TableState>;
  /** Keys the page controls, as getters (they win over internal state). */
  readonly state?: Partial<TableState>;
  /** Every change, with the full next state; update controlled keys here. */
  readonly onStateChange?: (next: TableState, previous: TableState) => void;
  readonly getSubRows?: (row: T) => T[] | undefined;
  readonly getRowCanExpand?: (row: Row<T>) => boolean;
  /** Server mode: ids of every row matching the filters, for "select all N". */
  readonly selectAllMatching?: () => Promise<readonly string[]>;
}

export interface DataTableModel<T extends RowData> {
  readonly table: Table<T>;
  readonly mode: 'client' | 'server';
  readonly features: Readonly<Required<Record<keyof DataTableFeatures, boolean>>>;
  readonly multiSort: boolean;
  readonly pageSizes: readonly number[];
  readonly searchPlaceholder: string;
  readonly searchDebounceMs: number;
  /** Rows matching the filters (server: `rowCount`). */
  readonly total: number;
  readonly selectedIds: string[];
  /** Selected rows the table has seen (other pages included, in server mode). */
  readonly selectedRows: T[];
  readonly selectedCount: number;
  readonly filtersActive: boolean;
  /** Polite announcement of the last sort / filter / page change. */
  readonly announcement: string;
  readonly canSelectAllMatching: boolean;
  selectAllMatching(): Promise<void>;
  clearSelection(): void;
  resetFilters(): void;
}

export const SELECT_COLUMN_ID = '__select';
export const EXPAND_COLUMN_ID = '__expand';
export const DEFAULT_PAGE_SIZES = [25, 50, 100] as const;

const STATE_KEYS = [
  'sorting',
  'columnFilters',
  'globalFilter',
  'pagination',
  'rowSelection',
  'columnVisibility',
  'columnOrder',
  'columnPinning',
  'columnSizing',
  'columnSizingInfo',
  'expanded',
  'grouping',
  'rowPinning',
] as const satisfies readonly (keyof TableState)[];

function defaultState(pageSize: number): TableState {
  return {
    sorting: [],
    columnFilters: [],
    globalFilter: '',
    pagination: { pageIndex: 0, pageSize },
    rowSelection: {},
    columnVisibility: {},
    columnOrder: [],
    columnPinning: { left: [], right: [] },
    columnSizing: {},
    columnSizingInfo: {
      startOffset: null,
      startSize: null,
      deltaOffset: null,
      deltaPercentage: null,
      isResizingColumn: false,
      columnSizingStart: [],
    },
    expanded: {},
    grouping: [],
    rowPinning: { top: [], bottom: [] },
  };
}

/** Client-mode filter functions for each `meta.filter` kind. */
export const FILTER_FNS: Record<ColumnFilterKind, FilterFn<RowData>> = {
  text: (row, id, value: string) =>
    String(row.getValue(id) ?? '')
      .toLowerCase()
      .includes(String(value ?? '').toLowerCase()),
  select: (row, id, value: string) => String(row.getValue(id) ?? '') === value,
  'multi-select': (row, id, value: string[]) =>
    !value?.length || value.includes(String(row.getValue(id) ?? '')),
  'number-range': (row, id, value: [number | undefined, number | undefined]) => {
    const n = Number(row.getValue(id));
    const [min, max] = value ?? [];
    return (min === undefined || n >= min) && (max === undefined || n <= max);
  },
  'date-range': (row, id, value: [string | undefined, string | undefined]) => {
    const d = String(row.getValue(id) ?? '').slice(0, 10);
    const [from, to] = value ?? [];
    return (!from || d >= from) && (!to || d <= to);
  },
  boolean: (row, id, value: boolean) => Boolean(row.getValue(id)) === value,
};

function on(feature: boolean | object | undefined): boolean {
  return feature !== undefined && feature !== false;
}

function label(table: Table<RowData>, id: string): string {
  const column = table.getColumn(id);
  const meta = column?.columnDef.meta?.label;
  const header = column?.columnDef.header;
  return meta ?? (typeof header === 'string' ? header : id);
}

export function createDataTable<T extends RowData>(
  options: DataTableOptions<T>,
): DataTableModel<T> {
  const f = options.features ?? {};
  const mode = options.mode ?? 'client';
  const server = mode === 'server';
  const pageSizes =
    typeof f.pagination === 'object' && f.pagination.pageSizes?.length
      ? f.pagination.pageSizes
      : DEFAULT_PAGE_SIZES;
  const features = {
    sorting: on(f.sorting),
    columnFilters: on(f.columnFilters),
    globalFilter: on(f.globalFilter),
    pagination: on(f.pagination),
    selection: on(f.selection),
    columnVisibility: on(f.columnVisibility),
    pinning: on(f.pinning),
    resizing: on(f.resizing),
    reordering: on(f.reordering),
    expanding: on(f.expanding),
    grouping: on(f.grouping),
  };
  const multiSort = typeof f.sorting === 'object' && !!f.sorting.multi;

  let internal = $state<TableState>({
    ...defaultState(pageSizes[0] ?? 50),
    ...options.initialState,
  });
  let announcement = $state('');
  // Rows seen on any page, so a selection made on page 1 still has its rows on page 3.
  // Deliberately not reactive: it is written while the table reads `data`
  // (inside a derivation), and readers re-run on `rowSelection` anyway.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const seen = new Map<string, T>();

  const utility: ColumnDef<T>[] = [];
  if (features.selection) {
    utility.push({
      id: SELECT_COLUMN_ID,
      size: 44,
      enableSorting: false,
      enableHiding: false,
      enableResizing: false,
      enableColumnFilter: false,
      enableGlobalFilter: false,
      enableGrouping: false,
      meta: { exportValue: false },
    });
  }
  if (features.expanding || features.grouping) {
    utility.push({
      id: EXPAND_COLUMN_ID,
      size: 44,
      enableSorting: false,
      enableHiding: false,
      enableResizing: false,
      enableColumnFilter: false,
      enableGlobalFilter: false,
      enableGrouping: false,
      meta: { exportValue: false },
    });
  }
  const columns: ColumnDef<T>[] = [
    ...utility,
    ...options.columns.map((column) => {
      const kind = column.meta?.filter?.type;
      return kind && !column.filterFn && !server
        ? { ...column, filterFn: FILTER_FNS[kind] as FilterFn<T> }
        : column;
    }),
  ];

  const state = {} as TableState;
  for (const key of STATE_KEYS) {
    Object.defineProperty(state, key, {
      enumerable: true,
      get: () => {
        const controlled = options.state as Record<string, unknown> | undefined;
        return controlled && key in controlled ? controlled[key] : internal[key];
      },
    });
  }

  const table: Table<T> = createTable<T>({
    get data() {
      const rows = options.data as T[];
      rows.forEach((row, i) => seen.set(options.getRowId(row, i), row));
      return rows;
    },
    columns,
    getRowId: (row, index) => options.getRowId(row, index),
    getSubRows: options.getSubRows,
    getRowCanExpand: options.getRowCanExpand,
    getCoreRowModel: getCoreRowModel(),
    ...(!server && features.sorting ? { getSortedRowModel: getSortedRowModel() } : {}),
    ...(!server && (features.columnFilters || features.globalFilter)
      ? { getFilteredRowModel: getFilteredRowModel() }
      : {}),
    ...(!server && features.pagination ? { getPaginationRowModel: getPaginationRowModel() } : {}),
    ...(features.expanding || features.grouping
      ? { getExpandedRowModel: getExpandedRowModel() }
      : {}),
    ...(features.grouping ? { getGroupedRowModel: getGroupedRowModel() } : {}),
    manualPagination: server,
    manualSorting: server,
    manualFiltering: server,
    get rowCount() {
      return server ? (options.rowCount ?? 0) : undefined;
    },
    enableSorting: features.sorting,
    enableMultiSort: multiSort,
    enableColumnFilters: features.columnFilters,
    enableGlobalFilter: features.globalFilter,
    enableRowSelection: features.selection,
    enableHiding: features.columnVisibility,
    enableColumnPinning: features.pinning,
    enableRowPinning: false,
    enableColumnResizing: features.resizing,
    columnResizeMode: 'onChange',
    enableExpanding: features.expanding || features.grouping,
    enableGrouping: features.grouping,
    autoResetPageIndex: false,
    state,
    onStateChange: (updater: Updater<TableState>) => {
      const previous = { ...table.getState() };
      const next = typeof updater === 'function' ? updater(previous) : updater;
      internal = { ...internal, ...next };
      announcement = describeChange(table as Table<RowData>, previous, next) ?? announcement;
      options.onStateChange?.(next, previous);
    },
  });

  const selectedIds = () =>
    Object.entries(table.getState().rowSelection)
      .filter(([, v]) => v)
      .map(([id]) => id);

  return {
    table,
    mode,
    features,
    multiSort,
    pageSizes,
    // A getter, so a caller's message (`get globalFilter()`) follows a language change.
    get searchPlaceholder() {
      const g = options.features?.globalFilter;
      return typeof g === 'object' && g.placeholder ? g.placeholder : m.ui_datatable_search();
    },
    searchDebounceMs:
      typeof f.globalFilter === 'object' && f.globalFilter.debounceMs !== undefined
        ? f.globalFilter.debounceMs
        : 300,
    get total() {
      return server ? (options.rowCount ?? 0) : table.getFilteredRowModel().rows.length;
    },
    get selectedIds() {
      return selectedIds();
    },
    get selectedRows() {
      return selectedIds()
        .map((id) => seen.get(id))
        .filter((r): r is T => r !== undefined);
    },
    get selectedCount() {
      return selectedIds().length;
    },
    get filtersActive() {
      const s = table.getState();
      return s.columnFilters.length > 0 || String(s.globalFilter ?? '').trim() !== '';
    },
    get announcement() {
      return announcement;
    },
    get canSelectAllMatching() {
      return features.selection && (!server || !!options.selectAllMatching);
    },
    async selectAllMatching() {
      if (!server) {
        table.toggleAllRowsSelected(true);
        return;
      }
      const ids = (await options.selectAllMatching?.()) ?? [];
      table.setRowSelection(Object.fromEntries(ids.map((id) => [id, true])));
    },
    clearSelection() {
      table.resetRowSelection(true);
    },
    resetFilters() {
      table.setColumnFilters([]);
      table.setGlobalFilter('');
    },
  };
}

/** One sentence for the live region, or null when nothing users track changed. */
export function describeChange(
  table: Table<RowData>,
  previous: TableState,
  next: TableState,
): string | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(previous.sorting, next.sorting)) {
    if (next.sorting.length === 0) return m.ui_datatable_sorting_cleared();
    return m.ui_datatable_sorted_by({
      columns: next.sorting
        .map((s) =>
          s.desc
            ? m.ui_datatable_sort_part_desc({ label: label(table, s.id) })
            : m.ui_datatable_sort_part_asc({ label: label(table, s.id) }),
        )
        .join(m.ui_datatable_sort_then()),
    });
  }
  if (
    !same(previous.columnFilters, next.columnFilters) ||
    previous.globalFilter !== next.globalFilter
  ) {
    return next.columnFilters.length === 0 && !String(next.globalFilter ?? '').trim()
      ? m.ui_datatable_filters_cleared()
      : m.ui_datatable_filters_updated();
  }
  if (!same(previous.pagination, next.pagination)) {
    if (previous.pagination.pageSize !== next.pagination.pageSize) {
      return m.ui_datatable_showing_per_page({ count: next.pagination.pageSize });
    }
    const count = table.getPageCount();
    const page = next.pagination.pageIndex + 1;
    return count > 0
      ? m.ui_datatable_page_announce({ page, pages: count })
      : m.ui_datatable_page_announce_only({ page });
  }
  return null;
}

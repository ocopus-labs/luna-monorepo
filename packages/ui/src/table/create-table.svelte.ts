import {
  createTable as createCoreTable,
  type RowData,
  type Table,
  type TableOptions,
  type TableOptionsResolved,
  type TableState,
  type Updater,
} from '@tanstack/table-core';

/**
 * TanStack Table (table-core) with Svelte 5 runes: the state and logic layer
 * under `Table` (selection, pagination, filters, row ids), while the markup,
 * tokens, keyboard navigation and a11y stay in our components. The same
 * approach as shadcn-svelte's data-table helper, written here.
 *
 * Pass options as an object with **getters** for anything reactive
 * (`get data() { return rows }`), so the table follows them. State the caller
 * controls (`state.rowSelection`, `state.pagination`) is read through the
 * getters too; state it doesn't control lives in a rune inside the helper.
 *
 * For server-driven lists set `manualPagination`, `manualSorting`,
 * `manualFiltering` and `rowCount`, and give `getRowId` so a selection keyed
 * by id survives paging.
 */
export function createTable<TData extends RowData>(options: TableOptions<TData>): Table<TData> {
  const resolved: TableOptionsResolved<TData> = mergeObjects(
    {
      state: {},
      onStateChange() {},
      renderFallbackValue: null,
      mergeOptions: (defaults: TableOptions<TData>, next: Partial<TableOptions<TData>>) =>
        mergeObjects(defaults, next),
    },
    options,
  );
  const table = createCoreTable(resolved);
  let state = $state<Partial<TableState>>(table.initialState);

  function updateOptions() {
    table.setOptions((previous) =>
      mergeObjects(previous, options, {
        state: mergeObjects(state, options.state ?? {}),
        onStateChange: (updater: Updater<TableState>) => {
          state = updater instanceof Function ? updater(state as TableState) : updater;
          options.onStateChange?.(updater);
        },
      }),
    );
  }

  updateOptions();
  $effect.pre(() => {
    updateOptions();
  });
  return table;
}

type Source = object | (() => object);

/**
 * Merge objects without reading their properties: each key becomes a getter
 * that resolves to the last source defining it, so a source's getters stay
 * live (reactive) in the result. A function source is called lazily.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mergeObjects<T = any>(...sources: Source[]): T {
  const target = {} as Record<PropertyKey, unknown>;
  const resolve = (source: Source): object =>
    typeof source === 'function' ? (source as () => object)() : source;
  for (let i = 0; i < sources.length; i++) {
    const source = resolve(sources[i]!);
    for (const key of Reflect.ownKeys(source)) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      if (descriptor && !descriptor.configurable) continue;
      Object.defineProperty(target, key, {
        enumerable: true,
        configurable: true,
        get() {
          for (let j = sources.length - 1; j >= 0; j--) {
            const candidate = resolve(sources[j]!) as Record<PropertyKey, unknown>;
            if (key in candidate) return candidate[key];
          }
          return undefined;
        },
      });
    }
  }
  return target as T;
}

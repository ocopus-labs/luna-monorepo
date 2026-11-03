<script lang="ts" generics="T">
  import { DataTable, createDataTable, type ColumnDef } from '@ocopus/ui';

  /**
   * A Reports › Retail table on the shared `DataTable` (UI-4h, the #423
   * follow-up). The columns are read once (the shared model builds them at
   * creation), so the page keys this component on the report and on any
   * column that comes and goes ("Received" only when something was). Rows
   * stay reactive. Totals are not a table row: the page states them in its
   * summary and footnote.
   */
  interface Props {
    rows: readonly T[];
    columns: ColumnDef<T>[];
    getRowId: (row: T) => string;
    label: string;
    sortBy?: string | null;
  }
  let { rows, columns, getRowId, label, sortBy = null }: Props = $props();

  // svelte-ignore state_referenced_locally
  const model = createDataTable<T>({
    get data() {
      return rows as T[];
    },
    getRowId: (r) => getRowId(r),
    features: { sorting: true },
    columns,
    initialState: sortBy ? { sorting: [{ id: sortBy, desc: true }] } : undefined,
  });
</script>

<DataTable {model} {label} stickyFirstColumn />

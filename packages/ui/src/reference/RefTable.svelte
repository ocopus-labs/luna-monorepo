<script lang="ts" generics="T">
  import type { ColumnDef } from '@tanstack/table-core';
  import { DataTable, createDataTable, type DataTableFeatures } from '../data-table';

  /**
   * Storybook only: a shared `DataTable` over fixed rows, for the smaller
   * tables on the reference pages (columns and cells come from the story).
   */
  interface Props {
    rows: readonly T[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns: ColumnDef<T, any>[];
    getRowId: (row: T) => string;
    label: string;
    features?: DataTableFeatures;
    stickyFirstColumn?: boolean;
    rowHref?: (row: T) => string;
  }

  let {
    rows,
    columns,
    getRowId,
    label,
    features = {},
    stickyFirstColumn = false,
    rowHref,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  const model = createDataTable<T>({
    get data() {
      return rows;
    },
    columns,
    getRowId,
    features,
  });
</script>

<DataTable {model} {label} {stickyFirstColumn} {rowHref} />

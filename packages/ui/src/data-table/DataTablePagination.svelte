<script lang="ts" generics="T">
  import { m } from '@ocopus/i18n/messages';
  import type { DataTableModel } from './create-data-table.svelte';
  import { Field } from '../field';
  import IconButton from '../icon-button/IconButton.svelte';
  import Select from '../select/Select.svelte';

  /** "1–50 of 312", rows per page, and first / previous / next / last. */
  let { model }: { model: DataTableModel<T> } = $props();
  const table = $derived(model.table);
  const p = $derived(table.getState().pagination);
  const total = $derived(model.total);
  const start = $derived(total === 0 ? 0 : p.pageIndex * p.pageSize + 1);
  const end = $derived(Math.min(total, (p.pageIndex + 1) * p.pageSize));
  const pages = $derived(Math.max(1, table.getPageCount()));
</script>

<div
  class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-muted-foreground"
>
  <p class="tabular-nums" data-table-range>
    {m.ui_datatable_range({ start, end, total })}
  </p>
  <div class="flex flex-wrap items-center gap-x-5 gap-y-3">
    <Field.Root orientation="horizontal" class="items-center gap-2">
      <Field.Label class="text-sm font-normal whitespace-nowrap text-muted-foreground"
        >{m.ui_datatable_rows_per_page()}</Field.Label
      >
      <Select
        class="h-10 w-20"
        options={model.pageSizes.map((n) => ({ value: String(n), label: String(n) }))}
        value={String(p.pageSize)}
        onValueChange={(v) => table.setPagination({ pageIndex: 0, pageSize: Number(v) })}
      />
    </Field.Root>
    <span class="tabular-nums">{m.ui_datatable_page_of({ page: p.pageIndex + 1, pages })}</span>
    <div class="flex items-center gap-1">
      <IconButton
        icon="chevrons-left"
        label={m.ui_datatable_first_page()}
        variant="outline"
        size="md"
        disabled={!table.getCanPreviousPage()}
        onclick={() => table.firstPage()}
      />
      <IconButton
        icon="chevron-left"
        label={m.ui_datatable_previous_page()}
        variant="outline"
        size="md"
        disabled={!table.getCanPreviousPage()}
        onclick={() => table.previousPage()}
      />
      <IconButton
        icon="chevron-right"
        label={m.ui_datatable_next_page()}
        variant="outline"
        size="md"
        disabled={!table.getCanNextPage()}
        onclick={() => table.nextPage()}
      />
      <IconButton
        icon="chevrons-right"
        label={m.ui_datatable_last_page()}
        variant="outline"
        size="md"
        disabled={!table.getCanNextPage()}
        onclick={() => table.lastPage()}
      />
    </div>
  </div>
</div>

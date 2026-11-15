<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import { DropdownMenu } from '../dropdown-menu';
  import { Field } from '../field';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import { columnLabel } from './column-label';
  import type { DataTableModel } from './create-data-table.svelte';
  import { EXPAND_COLUMN_ID, SELECT_COLUMN_ID } from './create-data-table.svelte';
  import DataTableFilter from './DataTableFilter.svelte';
  import { downloadCsv, exportTableCsv } from './export-csv';

  /**
   * Above the table: the global search (debounced), each filterable column's
   * control, Clear filters when any is set, the column menu and export, and
   * whatever the page adds at the end (its primary action).
   */
  interface Props {
    model: DataTableModel<T>;
    exportFilename?: string | null;
    end?: Snippet;
  }

  let { model, exportFilename = null, end }: Props = $props();
  const table = $derived(model.table);
  const filterable = $derived(
    model.features.columnFilters
      ? table.getAllLeafColumns().filter((c) => c.columnDef.meta?.filter && c.getCanFilter())
      : [],
  );
  const hideable = $derived(
    model.features.columnVisibility
      ? table
          .getAllLeafColumns()
          .filter((c) => c.getCanHide() && c.id !== SELECT_COLUMN_ID && c.id !== EXPAND_COLUMN_ID)
      : [],
  );

  let search = $derived(String(table.getState().globalFilter ?? ''));
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch() {
    clearTimeout(timer);
    timer = setTimeout(() => table.setGlobalFilter(search.trim()), model.searchDebounceMs);
  }

  function exportView(selection: boolean) {
    if (!exportFilename) return;
    downloadCsv(
      exportFilename,
      exportTableCsv(table, selection ? { rows: model.selectedRows } : {}),
    );
  }
</script>

<div class="flex flex-wrap items-center gap-3" data-table-toolbar>
  {#if model.features.globalFilter}
    <Field.Root class="relative w-full sm:w-72">
      <Field.Label class="sr-only">{model.searchPlaceholder}</Field.Label>
      <Icon
        name="search"
        size={16}
        class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        class="pl-9"
        placeholder={model.searchPlaceholder}
        bind:value={search}
        oninput={onSearch}
        autocomplete="off"
      />
    </Field.Root>
  {/if}
  {#if filterable.length > 0}
    <!-- Two-up on a phone, inline from sm. -->
    <div class="grid w-full grid-cols-2 gap-3 sm:flex sm:w-auto sm:flex-wrap" data-table-filters>
      {#each filterable as column (column.id)}
        <DataTableFilter
          {column}
          config={column.columnDef.meta!.filter!}
          label={columnLabel(column)}
        />
      {/each}
    </div>
  {/if}
  {#if model.filtersActive && (filterable.length > 0 || model.features.globalFilter)}
    <Button variant="ghost" size="sm" onclick={() => model.resetFilters()}
      >{m.ui_datatable_clear_filters()}</Button
    >
  {/if}

  <div class="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:ml-auto">
    {#if hideable.length > 0}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant="outline"
              ><Icon name="columns" size={16} />
              {m.ui_datatable_columns()}</Button
            >
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Group>
            <DropdownMenu.GroupHeading>{m.ui_datatable_show_columns()}</DropdownMenu.GroupHeading>
            {#each hideable as column (column.id)}
              <DropdownMenu.CheckboxItem
                checked={column.getIsVisible()}
                onCheckedChange={(on) => column.toggleVisibility(on)}
                closeOnSelect={false}
              >
                {columnLabel(column)}
              </DropdownMenu.CheckboxItem>
            {/each}
          </DropdownMenu.Group>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => table.resetColumnVisibility(true)}
            >{m.ui_datatable_show_all()}</DropdownMenu.Item
          >
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
    {#if exportFilename}
      {#if model.features.selection && model.selectedCount > 0}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button {...props} variant="outline"
                ><Icon name="download" size={16} /> {m.ui_datatable_export()}</Button
              >
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item onSelect={() => exportView(false)}
              >{m.ui_datatable_export_view()}</DropdownMenu.Item
            >
            <DropdownMenu.Item onSelect={() => exportView(true)}
              >{m.ui_datatable_export_selected({ count: model.selectedCount })}</DropdownMenu.Item
            >
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {:else}
        <Button variant="outline" onclick={() => exportView(false)}
          ><Icon name="download" size={16} /> {m.ui_datatable_export_csv()}</Button
        >
      {/if}
    {/if}
    {@render end?.()}
  </div>
</div>

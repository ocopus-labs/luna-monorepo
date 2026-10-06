<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DataTableDemo from './DataTableDemo.svelte';

  /**
   * The shared data table: one story per feature, plus everything at once.
   * Every feature is off by default; each story turns on exactly one.
   */
  const { Story } = defineMeta({ title: 'Data/DataTable', tags: ['autodocs'] });
</script>

<Story name="Kitchen sink">
  {#snippet template()}
    <DataTableDemo
      count={120}
      features={{
        sorting: { multi: true },
        columnFilters: true,
        globalFilter: { placeholder: 'Search items' },
        pagination: { pageSizes: [10, 25, 50] },
        selection: true,
        columnVisibility: true,
        pinning: true,
        resizing: true,
        reordering: true,
        expanding: true,
      }}
      href
      actions
      detail
      exportable
      initialState={{
        pagination: { pageIndex: 0, pageSize: 10 },
        columnPinning: { left: ['name'], right: [] },
      }}
    />
  {/snippet}
</Story>

<Story name="Plain (no features)">
  {#snippet template()}<DataTableDemo count={6} />{/snippet}
</Story>

<Story name="Server mode (search + pages)">
  {#snippet template()}
    <DataTableDemo
      count={312}
      mode="server"
      features={{ globalFilter: true, pagination: true, selection: true }}
    />
  {/snippet}
</Story>

<Story name="Sorting (multi with Shift)">
  {#snippet template()}<DataTableDemo features={{ sorting: { multi: true } }} />{/snippet}
</Story>

<Story name="Global search">
  {#snippet template()}<DataTableDemo features={{ globalFilter: true }} />{/snippet}
</Story>

<Story name="Column filters (every kind)">
  {#snippet template()}<DataTableDemo count={30} features={{ columnFilters: true }} />{/snippet}
</Story>

<Story name="Pagination">
  {#snippet template()}<DataTableDemo
      count={80}
      features={{ pagination: { pageSizes: [10, 25] } }}
      initialState={{ pagination: { pageIndex: 0, pageSize: 10 } }}
    />{/snippet}
</Story>

<Story name="Row selection and bulk bar">
  {#snippet template()}<DataTableDemo
      count={40}
      features={{ selection: true, pagination: true }}
    />{/snippet}
</Story>

<Story name="Column visibility">
  {#snippet template()}<DataTableDemo features={{ columnVisibility: true }} />{/snippet}
</Story>

<Story name="Pinned columns">
  {#snippet template()}
    <div class="max-w-xl">
      <DataTableDemo
        features={{ pinning: true }}
        initialState={{ columnPinning: { left: ['name'], right: ['available'] } }}
      />
    </div>
  {/snippet}
</Story>

<Story name="Resizing">
  {#snippet template()}<DataTableDemo features={{ resizing: true }} />{/snippet}
</Story>

<Story name="Reordering">
  {#snippet template()}<DataTableDemo features={{ reordering: true }} />{/snippet}
</Story>

<Story name="Expandable detail">
  {#snippet template()}<DataTableDemo features={{ expanding: true }} detail />{/snippet}
</Story>

<Story name="Grouping with aggregation">
  {#snippet template()}
    <DataTableDemo
      count={30}
      features={{ grouping: true }}
      initialState={{ grouping: ['category'] }}
    />
  {/snippet}
</Story>

<Story name="Row links and actions">
  {#snippet template()}<DataTableDemo href actions />{/snippet}
</Story>

<Story name="Virtual rows (2,000)">
  {#snippet template()}
    <DataTableDemo
      count={2000}
      virtual
      features={{ sorting: true, pinning: true }}
      initialState={{ columnPinning: { left: ['name'], right: [] } }}
    />
  {/snippet}
</Story>

<Story name="Compact, sticky header">
  {#snippet template()}<DataTableDemo count={60} density="compact" stickyHeader />{/snippet}
</Story>

<Story name="Stacked rows below sm">
  {#snippet template()}<DataTableDemo cards />{/snippet}
</Story>

<Story name="Export CSV">
  {#snippet template()}<DataTableDemo exportable features={{ selection: true }} />{/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}<DataTableDemo
      status="loading"
      features={{ selection: true }}
      actions
    />{/snippet}
</Story>

<Story name="Error">
  {#snippet template()}<DataTableDemo status="error" />{/snippet}
</Story>

<Story name="Empty">
  {#snippet template()}<DataTableDemo count={0} />{/snippet}
</Story>

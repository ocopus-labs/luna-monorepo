<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import type { ComponentProps } from 'svelte';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import PageTabs from '../page-tabs/PageTabs.svelte';
  import { PageHeader, countText } from '../page';
  import RefShell from './RefShell.svelte';
  import ProductsTable from './ProductsTable.svelte';
  import { OWNER, STAFF, STORE_BUSINESS, storeNav } from './shell-data';
  import { PRODUCT_ROWS, PRODUCTS_TOTAL, VARIANTS_TOTAL } from './products-data';

  /**
   * List archetype: Products (UI-0 score 2), on the shared DataTable. See
   * docs/frontend/design/archetypes.md §1 List.
   */
  const { Story } = defineMeta({
    title: 'Reference/List (Products)',
    parameters: { layout: 'fullscreen' },
  });

  const TABS = [
    { href: '#items', label: 'Products', current: true },
    { href: '#categories', label: 'Categories', count: 4 },
    { href: '#layout', label: 'POS layout' },
  ];
</script>

{#snippet page(
  props: ComponentProps<typeof ProductsTable>,
  opts: { staff?: boolean; firstRun?: boolean } = {},
)}
  <RefShell
    business={STORE_BUSINESS}
    nav={storeNav('Products')}
    navLabel="Store"
    user={opts.staff ? STAFF : OWNER}
  >
    <div class="flex flex-col gap-6">
      <PageHeader title="Products">
        {#snippet meta()}
          {#if !opts.firstRun}
            <span>{countText(PRODUCTS_TOTAL)} products</span><span aria-hidden="true">·</span>
            <span>{countText(VARIANTS_TOTAL)} sizes and colours</span>
          {/if}
        {/snippet}
        {#snippet actions()}
          {#if !opts.staff}
            <Button variant="outline"><Icon name="upload" size={16} />Import</Button>
            <Button variant="outline"><Icon name="export" size={16} />Export</Button>
            <Button><Icon name="plus" size={16} />Add product</Button>
          {/if}
        {/snippet}
        {#snippet tabs()}<PageTabs label="Products" tabs={TABS} />{/snippet}
      </PageHeader>
      <ProductsTable {...props} />
    </div>
  </RefShell>
{/snippet}

<Story name="Loaded (350 products)">
  {#snippet template()}{@render page({ rows: PRODUCT_ROWS, rowCount: PRODUCTS_TOTAL })}{/snippet}
</Story>

<Story name="Rows selected">
  {#snippet template()}
    {@render page({
      rows: PRODUCT_ROWS,
      rowCount: PRODUCTS_TOTAL,
      initialState: { rowSelection: { 'item-1': true, 'item-3': true, 'item-6': true } },
    })}
  {/snippet}
</Story>

<Story name="Staff (no stock figures)">
  {#snippet template()}{@render page(
      { rows: PRODUCT_ROWS, rowCount: PRODUCTS_TOTAL, staff: true },
      { staff: true },
    )}{/snippet}
</Story>

<Story name="First run">
  {#snippet template()}{@render page({ rows: [], status: 'empty' }, { firstRun: true })}{/snippet}
</Story>

<Story name="Filtered empty">
  {#snippet template()}
    {@render page({
      rows: [],
      rowCount: 0,
      initialState: { globalFilter: 'silk', columnFilters: [{ id: 'category', value: 'c-kids' }] },
    })}
  {/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}{@render page({ rows: [], status: 'loading' })}{/snippet}
</Story>

<Story name="Error">
  {#snippet template()}{@render page({ rows: [], status: 'error' })}{/snippet}
</Story>

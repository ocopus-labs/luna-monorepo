<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Badge from '../badge/Badge.svelte';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import Switch from '../switch/Switch.svelte';
  import ActionList from './ActionList.svelte';
  import FactList from './FactList.svelte';
  import FilterBar from './FilterBar.svelte';
  import FormFooter from './FormFooter.svelte';
  import FormSkeleton from './FormSkeleton.svelte';
  import ListSkeleton from './ListSkeleton.svelte';
  import PageEmpty from './PageEmpty.svelte';
  import PageHeader from './PageHeader.svelte';
  import Section from './Section.svelte';
  import SettingRow from './SettingRow.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import TableSkeleton from './TableSkeleton.svelte';

  /**
   * Every page part except the summary and the table (see "Page/KpiGrid and
   * Kpi" and "Page/DataTable v2"), in every state, light and dark. The API
   * is in docs/frontend/design/archetypes.md, "How to build a page".
   */
  const { Story } = defineMeta({ title: 'Page/Parts', tags: ['autodocs'] });

  const facts = [
    { id: 'p', label: 'Price', value: '₹2,499', sub: '₹2,999 for XL' },
    { id: 'v', label: 'Sizes and colours', value: '6 × 4', sub: '22 sold' },
    {
      id: 's',
      label: 'In stock',
      value: '52 pcs',
      sub: '3 of 24 sold out',
      tone: 'warning' as const,
    },
    { id: 'm', label: 'Sold in 30 days', value: '₹1.2L', exact: '₹1,20,450.00' },
  ];
  const needs = [
    {
      id: 'stock',
      icon: 'inventory' as const,
      title: '48 products are out of stock',
      detail: 'No reorder levels are set, so nothing is reordered on its own.',
      tone: 'attention' as const,
      href: '#stock',
      action: 'Set reorder levels',
    },
    {
      id: 'team',
      icon: 'team' as const,
      title: 'Nobody has clocked in',
      detail: 'The shift started at 10:00.',
      href: '#team',
      action: 'Open the roster',
    },
    {
      id: 'sync',
      icon: 'check' as const,
      title: 'Every till is up to date',
      tone: 'calm' as const,
    },
  ];
</script>

{#snippet header(back = false)}
  <PageHeader
    title={back ? 'Anarkali kurta' : 'Purchasing'}
    description={back
      ? undefined
      : 'What every outlet owes suppliers and has on order, across the brand.'}
    back={back ? { href: '#products', label: 'Products' } : null}
  >
    {#snippet status()}{#if back}<Badge tone="success">On sale</Badge>{/if}{/snippet}
    {#snippet meta()}9 outlets · Updated 10:42{/snippet}
    {#snippet actions()}
      <Button variant="outline"><Icon name="download" size={16} />Export</Button>
      <Button><Icon name="plus" size={16} />New purchase order</Button>
    {/snippet}
  </PageHeader>
{/snippet}

<Story name="PageHeader">
  {#snippet template()}{@render header()}{/snippet}
</Story>
<Story name="PageHeader, detail, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render header(true)}{/snippet}
</Story>

{#snippet section(
  state: 'data' | 'loading' | 'error' | 'empty' | 'filtered' | 'locked' | 'restricted',
)}
  <Section
    title="By outlet"
    count={state === 'data' ? 3 : null}
    description="Open purchasing at each outlet."
    loading={state === 'loading'}
    error={state === 'error'
      ? { message: 'The outlets didn’t load. The summary above is current.', onRetry: () => {} }
      : null}
  >
    {#snippet actions()}<Button variant="outline" size="sm">View all</Button>{/snippet}
    {#if state === 'loading'}
      <TableSkeleton
        columns={[{}, { numeric: true }, { numeric: true }, { numeric: true }]}
        rows={3}
      />
    {:else if state === 'empty'}
      <PageEmpty
        kind="first-run"
        title="No purchase orders yet"
        description="When outlets order from suppliers, what they owe and have on order shows here."
        action={{ label: 'New purchase order', href: '#new', icon: 'plus' }}
        secondary={{ label: 'Add a supplier', href: '#supplier' }}
      />
    {:else if state === 'filtered'}
      <PageEmpty kind="filtered" title="No outlets match “Pune”" onClear={() => {}} />
    {:else if state === 'locked'}
      <PageEmpty
        kind="locked"
        title="Purchasing is on Growth"
        description="Send purchase orders, receive stock and pay suppliers from one place."
        action={{ label: 'See plans', href: '#plans' }}
      />
    {:else if state === 'restricted'}
      <PageEmpty kind="restricted" title="Supplier balances are shown to owners and accountants." />
    {:else}
      <p class="text-sm">Andheri · Bandra · Colaba</p>
    {/if}
    {#snippet footnote()}Nothing open at 6 outlets: Dadar, Powai, Thane and 3 more.{/snippet}
  </Section>
{/snippet}

<Story name="Section">
  {#snippet template()}{@render section('data')}{/snippet}
</Story>
<Story name="Section, loading">
  {#snippet template()}{@render section('loading')}{/snippet}
</Story>
<Story name="Section, partial error">
  {#snippet template()}{@render section('error')}{/snippet}
</Story>
<Story name="Section, partial error, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render section('error')}{/snippet}
</Story>
<Story name="PageEmpty, first run">
  {#snippet template()}{@render section('empty')}{/snippet}
</Story>
<Story name="PageEmpty, first run, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render section('empty')}{/snippet}
</Story>
<Story name="PageEmpty, filtered">
  {#snippet template()}{@render section('filtered')}{/snippet}
</Story>
<Story name="PageEmpty, plan locked">
  {#snippet template()}{@render section('locked')}{/snippet}
</Story>
<Story name="PageEmpty, plan locked, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render section('locked')}{/snippet}
</Story>
<Story name="PageEmpty, restricted">
  {#snippet template()}{@render section('restricted')}{/snippet}
</Story>

<Story name="FactList">
  {#snippet template()}<FactList label="Product facts" {facts} />{/snippet}
</Story>
<Story name="FactList, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}<FactList label="Product facts" {facts} />{/snippet}
</Story>
<Story name="FactList, loading">
  {#snippet template()}<FactList label="Product facts" {facts} loading />{/snippet}
</Story>

<Story name="ActionList">
  {#snippet template()}<div class="max-w-[19rem]">
      <ActionList label="Needs you" items={needs} />
    </div>{/snippet}
</Story>
<Story name="ActionList, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}<div class="max-w-[19rem]">
      <ActionList label="Needs you" items={needs} />
    </div>{/snippet}
</Story>
<Story name="ActionList, loading and calm">
  {#snippet template()}
    <div class="grid max-w-2xl gap-8 sm:grid-cols-2">
      <ActionList label="Needs you" items={needs} loading />
      <ActionList label="Needs you" items={[]} empty="Nothing needs you right now" />
    </div>
  {/snippet}
</Story>

{#snippet filterBar(selected: number)}
  <FilterBar count="350 products" {selected} onClearSelection={() => {}}>
    {#snippet search()}<Input
        type="search"
        placeholder="Search products"
        aria-label="Search products"
      />{/snippet}
    {#snippet filters()}<Button variant="outline" size="sm">Category</Button><Button
        variant="outline"
        size="sm">In stock</Button
      >{/snippet}
    {#snippet end()}<Button variant="ghost" size="sm">Columns</Button>{/snippet}
    {#snippet bulk()}
      <Button variant="ghost" size="sm">Print tags</Button>
      <Button variant="ghost" size="sm">Mark sold out</Button>
      <Button variant="ghost" size="sm">Move to category</Button>
    {/snippet}
  </FilterBar>
{/snippet}

<Story name="FilterBar">
  {#snippet template()}{@render filterBar(0)}{/snippet}
</Story>
<Story name="FilterBar, rows selected (bulk bar)">
  {#snippet template()}{@render filterBar(3)}{/snippet}
</Story>
<Story name="FilterBar, rows selected, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render filterBar(3)}{/snippet}
</Story>

{#snippet settings(changes: number, error: string | null = null)}
  <div class="max-w-3xl">
    <SettingsGroup title="Stock on each sale" description="What a sale does to this store’s stock.">
      <SettingRow
        label="Take stock on each sale"
        description="Sizes and colours sold come out of stock."
      >
        {#snippet control()}<Switch checked aria-label="Take stock on each sale" />{/snippet}
      </SettingRow>
      <SettingRow
        indent
        label="Show as low at"
        description="The till shows “3 left” from this many pieces down."
        error={error ? 'Enter a whole number from 0 to 999.' : null}
      >
        {#snippet control()}<Input
            inputmode="numeric"
            value={error ? '-2' : '3'}
            class="w-20 text-right"
          />{/snippet}
      </SettingRow>
      <SettingRow label="Sell when out of stock" disabled description="Turn on stock-taking first.">
        {#snippet control()}<Switch disabled aria-label="Sell when out of stock" />{/snippet}
      </SettingRow>
      {#snippet footnote()}Buying rules are set by Trendz Fashion HQ.{/snippet}
    </SettingsGroup>
    <FormFooter {changes} {error} onSave={() => {}} onDiscard={() => {}} />
  </div>
{/snippet}

<Story name="Settings group, saved">
  {#snippet template()}{@render settings(0)}{/snippet}
</Story>
<Story name="Settings group, editing">
  {#snippet template()}{@render settings(2)}{/snippet}
</Story>
<Story name="Settings group, save failed, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render settings(
      2,
      'Couldn’t save. Your changes are kept; try again.',
    )}{/snippet}
</Story>

<Story name="Skeletons">
  {#snippet template()}
    <div class="flex max-w-3xl flex-col gap-10">
      <TableSkeleton
        label="Loading businesses"
        headers={['Business', 'Plan', 'Outlets', 'Created']}
        rows={4}
      />
      <ListSkeleton rows={3} />
      <ListSkeleton rows={2} mark="round" />
      <FormSkeleton rows={2} />
      <FormSkeleton rows={2} toggles />
    </div>
  {/snippet}
</Story>
<Story name="Skeletons, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}
    <div class="flex max-w-3xl flex-col gap-10">
      <TableSkeleton
        columns={[{}, { numeric: true }, { numeric: true }]}
        rows={3}
        density="compact"
      />
      <ListSkeleton rows={3} plain />
      <FormSkeleton rows={3} toggles />
    </div>
  {/snippet}
</Story>

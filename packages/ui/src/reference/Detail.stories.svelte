<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import SegmentedControl from '../segmented-control/SegmentedControl.svelte';
  import StatusBadge from '../badge/StatusBadge.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';
  import RowActions from '../data-table/RowActions.svelte';
  import { renderSnippet } from '../data-table';
  import type { ColumnDef } from '@tanstack/table-core';
  import RefTable from './RefTable.svelte';
  import { cn } from '../utils';
  import {
    FactList,
    PageEmpty,
    PageHeader,
    Section,
    countText,
    moneyText,
    type Fact,
  } from '../page';
  import RefShell from './RefShell.svelte';
  import { OWNER, STAFF, STORE_BUSINESS, storeNav } from './shell-data';
  import {
    AXES,
    CHAIN_STOCK,
    ELSEWHERE,
    PRODUCT,
    SALES_30D,
    STOCK,
    type VariantStock,
  } from './product-data';
  import type { CatalogVariant } from './products-data';

  /**
   * Detail archetype: Product detail (UI-0 score 2). See
   * docs/frontend/design/archetypes.md §1 Detail.
   */
  const { Story } = defineMeta({
    title: 'Reference/Detail (Product)',
    parameters: { layout: 'fullscreen' },
  });

  interface SizeRow {
    size: string;
    view: View;
    stock: VariantStock[];
  }
  interface View {
    status?: 'data' | 'loading' | 'error';
    scope?: 'store' | 'chain';
    /** Staff: prices and availability only, no stock (the API's 403). */
    staff?: boolean;
    noVariants?: boolean;
    filter?: 'all' | 'out';
    selected?: string | null;
  }

  const rupees = (v: number) => moneyText(v, 'INR', { compactFrom: Infinity })?.short ?? '';
  const variantAt = (size: string, colour: string) =>
    PRODUCT.variants.find((v) => v.values.size === size && v.values.colour === colour)!;
  const qty = (stock: VariantStock[], v: CatalogVariant) =>
    Number(stock.find((s) => s.variantId === v.id)?.onHand ?? 0);
</script>

<script lang="ts">
  function matrixColumns(view: View): ColumnDef<SizeRow>[] {
    return [
      {
        accessorKey: 'size',
        header: 'Size',
        meta: { primary: true, label: 'Size', cellClass: 'w-16 font-semibold' },
      },
      ...AXES.colours.map((colour): ColumnDef<SizeRow> => ({
        id: colour,
        header: colour,
        enableSorting: false,
        meta: { label: colour, cellClass: 'px-1 first:pl-0' },
        cell: ({ row }) => renderSnippet(variantCell, { r: row.original, colour }),
      })),
      ...(view.staff
        ? []
        : [
            {
              id: 'total',
              header: 'Total',
              meta: { numeric: true, label: 'Total', cellClass: 'text-muted-foreground' },
              cell: ({ row }: { row: { original: SizeRow } }) =>
                String(
                  AXES.colours.reduce(
                    (s, c) => s + qty(row.original.stock, variantAt(row.original.size, c)),
                    0,
                  ),
                ),
            } satisfies ColumnDef<SizeRow>,
          ]),
    ];
  }
</script>

{#snippet variantCell({ r, colour }: { r: SizeRow; colour: string })}
  {@const view = r.view}
  {@const v = variantAt(r.size, colour)}
  {@const q = qty(r.stock, v)}
  {@const off = v.isAvailable === false}
  {@const sel = view.selected === v.id}
  <a
    href="#variant"
    aria-current={sel ? 'true' : undefined}
    aria-label={`${colour} ${r.size}: ${off ? 'not sold' : view.staff ? rupees(v.price ?? PRODUCT.price) : q === 0 ? 'sold out' : `${q} in stock`}`}
    class={cn(
      'flex h-12 min-w-24 flex-col justify-center rounded-lg px-3 ring-inset hover:ring-1 hover:ring-border focus-visible:outline-2 focus-visible:outline-ring',
      off ? 'hatch text-border' : q === 0 && !view.staff ? 'bg-destructive-soft' : 'bg-muted/60',
      sel && 'ring-2 ring-primary hover:ring-2 hover:ring-primary',
    )}
  >
    {#if off}
      <span class="text-xs font-medium text-muted-foreground">Not sold</span>
    {:else if view.staff}
      <span class="text-sm font-medium text-foreground tabular-nums"
        >{rupees(v.price ?? PRODUCT.price)}</span
      >
    {:else}
      <span
        class={cn(
          'text-base leading-5 font-semibold tabular-nums',
          q === 0 ? 'text-sm text-destructive-soft-foreground' : 'text-foreground',
        )}>{q === 0 ? 'Sold out' : q}</span
      >
      {#if v.price && v.price !== PRODUCT.price}
        <span class="text-xs leading-4 text-muted-foreground tabular-nums">{rupees(v.price)}</span>
      {/if}
    {/if}
  </a>
{/snippet}

{#snippet header(view: View)}
  <PageHeader title={PRODUCT.name} back={{ href: '#products', label: 'Products' }}>
    {#snippet status()}<StatusBadge tone="success" label="On sale" />{/snippet}
    {#snippet meta()}
      <span>{PRODUCT.styleCode}</span><span aria-hidden="true">·</span>
      <span>{PRODUCT.category}</span><span aria-hidden="true">·</span>
      <span>HSN {PRODUCT.taxCode}, {PRODUCT.customTaxRate}% GST</span><span aria-hidden="true"
        >·</span
      >
      <span>Changed yesterday, 18:20</span>
    {/snippet}
    {#snippet actions()}
      {#if !view.staff}
        <Button variant="outline"><Icon name="tag" size={16} />Print tags</Button>
        <Button><Icon name="edit" size={16} />Edit</Button>
        <RowActions
          label={PRODUCT.name}
          actions={[
            { label: 'Duplicate', icon: 'copy', onSelect: () => {} },
            { label: 'Hide from the POS', icon: 'eye-off', onSelect: () => {} },
            {
              label: 'Delete product',
              icon: 'trash',
              variant: 'destructive',
              separatorBefore: true,
              onSelect: () => {},
            },
          ]}
        />
      {:else}
        <Button variant="outline"><Icon name="tag" size={16} />Print tags</Button>
      {/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#snippet facts(view: View)}
  {@const stock = view.scope === 'chain' ? CHAIN_STOCK : STOCK}
  {@const total = PRODUCT.variants.reduce((s, v) => s + qty(stock, v), 0)}
  {@const out = PRODUCT.variants.filter(
    (v) => v.isAvailable !== false && qty(stock, v) === 0,
  ).length}
  {@const list: Fact[] = [
    { id: 'price', label: 'Price', value: '₹2,499–2,699', sub: 'MRP the same · XL costs more' },
    {
      id: 'variants',
      label: 'Sizes and colours',
      value: countText(PRODUCT.variants.length),
      sub: `${AXES.sizes.length} sizes × ${AXES.colours.length} colours`,
    },
    ...(view.staff
      ? []
      : [
          {
            id: 'stock',
            label: view.scope === 'chain' ? 'In stock, all outlets' : 'In stock here',
            value: `${countText(total)} pcs`,
            sub: out ? `${out} sold out` : 'Every size in stock',
            tone: out ? ('warning' as const) : ('default' as const),
          },
          {
            id: 'sold',
            label: 'Sold, last 30 days',
            value: `${SALES_30D.pieces} pcs`,
            sub: moneyText(SALES_30D.amount, 'INR')?.short,
          },
        ]),
  ]}
  <FactList label="Product facts" facts={list} />
{/snippet}

{#snippet matrix(view: View)}
  {@const stock = view.scope === 'chain' ? CHAIN_STOCK : STOCK}
  {@const onlyOut = view.filter === 'out'}
  {@const rows = AXES.sizes.filter(
    (s) =>
      !onlyOut ||
      AXES.colours.some((c) => {
        const v = variantAt(s, c);
        return v.isAvailable !== false && qty(stock, v) === 0;
      }),
  )}
  <Section
    id="variants"
    title={view.staff ? 'Prices by size and colour' : 'Stock by size and colour'}
    description={view.staff
      ? undefined
      : 'Pick a cell to see its barcode, price and where else it is in stock.'}
  >
    {#snippet actions()}
      {#if !view.staff}
        <SegmentedControl
          aria-label="Stock at"
          value={view.scope ?? 'store'}
          options={[
            { value: 'store', label: 'This store' },
            { value: 'chain', label: 'All outlets' },
          ]}
        />
        <SegmentedControl
          aria-label="Show"
          value={view.filter ?? 'all'}
          options={[
            { value: 'all', label: 'All' },
            { value: 'out', label: 'Sold out' },
          ]}
        />
      {/if}
    {/snippet}
    {#if rows.length === 0}
      <PageEmpty
        kind="filtered"
        title="Nothing is sold out at any outlet"
        description="Every size and colour of the Anarkali Kurta is in stock somewhere in the chain."
        onClear={() => {}}
      />
    {:else}
      <RefTable
        label="Stock by size and colour"
        rows={rows.map((size) => ({ size, view, stock }))}
        getRowId={(r) => r.size}
        columns={matrixColumns(view)}
        stickyFirstColumn
      />
      {#if view.selected}
        {@const v = PRODUCT.variants.find((x) => x.id === view.selected)!}
        <!-- R17: the cell expands in place; no dialog, no new page. -->
        <div
          class="@container mt-3 grid gap-6 rounded-xl border bg-card p-5 md:grid-cols-[1fr_1fr_auto]"
        >
          <div class="flex flex-col gap-3">
            <div class="flex items-baseline gap-2">
              <h3 class="text-base font-semibold">{v.values.colour}, {v.values.size}</h3>
              <span class="text-sm text-muted-foreground tabular-nums">{qty(STOCK, v)} here</span>
            </div>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[0.8125rem]">
              <dt class="text-muted-foreground">SKU</dt>
              <dd class="font-mono text-xs leading-5">{v.sku}</dd>
              <dt class="text-muted-foreground">Barcode</dt>
              <dd class="font-mono text-xs leading-5">{v.barcode}</dd>
              <dt class="text-muted-foreground">Price</dt>
              <dd class="tabular-nums">{rupees(v.price ?? PRODUCT.price)}, MRP the same</dd>
            </dl>
          </div>
          <div class="flex flex-col gap-2">
            <h4 class="text-xs font-medium text-muted-foreground">Also in stock at</h4>
            <ul class="flex flex-col gap-1 text-[0.8125rem]">
              {#each ELSEWHERE as e (e.name)}
                <li class="flex justify-between gap-4 tabular-nums">
                  <span>{e.name}</span><span class="font-medium">{e.onHand}</span>
                </li>
              {/each}
            </ul>
          </div>
          <div class="flex flex-col gap-2 md:items-end">
            <Button variant="outline" size="sm"><Icon name="edit" size={16} />Edit this one</Button>
            <Button variant="outline" size="sm"
              ><Icon name="transfer" size={16} />Ask DC for more</Button
            >
          </div>
        </div>
      {/if}
    {/if}
    {#snippet footnote()}
      {#if view.staff}
        <span class="inline-flex items-center gap-1.5"
          ><Icon name="eye-off" size={16} />Stock counts are shown to managers and owners.</span
        >
      {:else}
        <span class="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          <span class="inline-flex items-center gap-1.5"
            ><span class="size-3 rounded-[3px] bg-destructive-soft"></span>Sold out</span
          >
          <span class="inline-flex items-center gap-1.5"
            ><span class="size-3 rounded-[3px] hatch text-border"></span>Not sold in this size</span
          >
          <span>XL is ₹200 more</span>
        </span>
      {/if}
    {/snippet}
  </Section>
{/snippet}

{#snippet about()}
  <Section id="about" title="About this product">
    <dl class="@container grid gap-x-10 gap-y-4 text-sm sm:grid-cols-2">
      <div class="flex flex-col gap-1 border-b pb-3">
        <dt class="text-xs text-muted-foreground">Description on the bill and online</dt>
        <dd class="text-pretty">{PRODUCT.description}</dd>
      </div>
      <div class="flex flex-col gap-1 border-b pb-3">
        <dt class="text-xs text-muted-foreground">Hindi and Marathi names</dt>
        <dd>अनारकली कुर्ता · अनारकली कुर्ता</dd>
      </div>
      <div class="flex flex-col gap-1 border-b pb-3">
        <dt class="text-xs text-muted-foreground">Stock</dt>
        <dd>Each size and colour is counted on its own</dd>
      </div>
      <div class="flex flex-col gap-1 border-b pb-3">
        <dt class="text-xs text-muted-foreground">Tax</dt>
        <dd>HSN 6204 · 5% GST under ₹2,500, 12% above (the XL)</dd>
      </div>
    </dl>
  </Section>
{/snippet}

{#snippet page(view: View)}
  <RefShell
    business={STORE_BUSINESS}
    nav={storeNav('Products')}
    navLabel="Store"
    user={view.staff ? STAFF : OWNER}
    contentClass="max-w-5xl"
  >
    <div class="flex flex-col gap-8">
      {@render header(view)}
      {#if view.status === 'loading'}
        <div aria-busy="true" class="flex flex-col gap-8">
          <div class="grid grid-cols-4 gap-5 border-y py-4">
            {#each [0, 1, 2, 3] as i (i)}<div class="flex flex-col gap-2">
                <Skeleton class="h-3 w-20" /><Skeleton class="h-5 w-24" />
              </div>{/each}
          </div>
          <div class="grid grid-cols-5 gap-1">
            {#each Array.from({ length: 25 }, (_, i) => i) as i (i)}<Skeleton
                class="h-14 rounded-lg"
              />{/each}
          </div>
        </div>
      {:else if view.status === 'error'}
        <ErrorState
          title="Couldn’t load this product"
          message="The server didn’t answer. The product is still on sale at the till; try again in a moment."
          onRetry={() => {}}
        />
      {:else}
        {@render facts(view)}
        {#if view.noVariants}
          <Section id="variants" title="Sizes and colours">
            <PageEmpty
              kind="first-run"
              icon="layers"
              title="Sold in one size and colour"
              description="Add sizes and colours to give each its own barcode, price and stock. The till then asks which one is being sold."
            >
              {#snippet actions()}
                <Button><Icon name="plus" size={16} />Add sizes and colours</Button>
              {/snippet}
              {#snippet preview()}
                <div class="grid grid-cols-4 gap-1">
                  {#each Array.from({ length: 12 }, (_, i) => i) as i (i)}
                    <span class="block h-12 rounded-lg hatch text-border"></span>
                  {/each}
                </div>
              {/snippet}
            </PageEmpty>
          </Section>
        {:else}
          {@render matrix(view)}
        {/if}
        {@render about()}
      {/if}
    </div>
  </RefShell>
{/snippet}

<Story name="Loaded (variant selected)">
  {#snippet template()}{@render page({ selected: 'v-M-Teal' })}{/snippet}
</Story>

<Story name="HQ multi-outlet (all outlets)">
  {#snippet template()}{@render page({ scope: 'chain' })}{/snippet}
</Story>

<Story name="Staff (no stock)">
  {#snippet template()}{@render page({ staff: true })}{/snippet}
</Story>

<Story name="First run (no sizes yet)">
  {#snippet template()}{@render page({ noVariants: true })}{/snippet}
</Story>

<Story name="Filtered empty">
  {#snippet template()}{@render page({ scope: 'chain', filter: 'out' })}{/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}{@render page({ status: 'loading' })}{/snippet}
</Story>

<Story name="Error">
  {#snippet template()}{@render page({ status: 'error' })}{/snippet}
</Story>

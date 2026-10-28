<script lang="ts">
  import { formatMoney, isBrandOwner, type CatalogItem } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    DataTable,
    PageEmpty,
    createDataTable,
    renderSnippet,
    type ColumnDef,
  } from '@ocopus/ui';
  import BulkActions from '$lib/catalog/BulkActions.svelte';
  import { brandCatalogHost } from '$lib/catalog/host';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import { publicEnv } from '$lib/env';
  import { hqCatalogPage } from '$lib/hq/catalog';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Items (RX-40; List archetype, UI-4a): every live brand item, searchable and
   * filterable by category, with its price, MRP and sizes. Owners select
   * rows to change prices in bulk (the same preview as an outlet's); a row
   * opens the shared item editor writing to the brand catalog.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const query = brandCatalogQuery(() => brand?.id ?? null);
  const loaded = $derived(query.data ?? null);
  const page = $derived(
    brand && loaded
      ? hqCatalogPage(brand, loaded, { owner, writable: coverage?.writable ?? false })
      : null,
  );
  const host = $derived(
    brand && loaded
      ? brandCatalogHost(client, queryClient, {
          id: brand.id,
          slug: brand.slug,
          currency: loaded.catalog.currency,
        })
      : null,
  );
  const categoryName = $derived(
    new Map((loaded?.categories ?? []).map((c) => [c.id, c.name] as const)),
  );
  const items = $derived((loaded?.items ?? []) as CatalogItem[]);
  const currency = $derived(loaded?.catalog.currency ?? 'INR');

  const columns = $derived<ColumnDef<CatalogItem>[]>([
    {
      id: 'name',
      accessorKey: 'name',
      header: m.catalog_col_item(),
      meta: { primary: true, label: m.catalog_col_item() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'categoryId',
      accessorKey: 'categoryId',
      header: m.catalog_col_category(),
      meta: {
        label: m.catalog_col_category(),
        headerClass: 'max-lg:hidden',
        cellClass: 'max-lg:hidden text-muted-foreground',
        filter: {
          type: 'select' as const,
          allLabel: m.catalog_all_categories(),
          get options() {
            return (loaded?.categories ?? []).map((c) => ({ value: c.id, label: c.name }));
          },
        },
      },
      cell: ({ row }) => categoryName.get(row.original.categoryId) ?? '—',
    },
    {
      id: 'price',
      accessorKey: 'price',
      header: m.catalog_price(),
      meta: { numeric: true, label: m.catalog_price() },
      cell: ({ row }) => formatMoney(row.original.price, currency),
    },
    {
      id: 'mrp',
      accessorKey: 'mrp',
      header: m.catalog_variants_mrp(),
      meta: {
        numeric: true,
        label: m.catalog_variants_mrp(),
        headerClass: 'max-md:hidden',
        cellClass: 'max-md:hidden',
      },
      cell: ({ row }) => (row.original.mrp ? formatMoney(row.original.mrp, currency) : '—'),
    },
  ]);

  const model = createDataTable<CatalogItem>({
    get data() {
      return items;
    },
    get columns() {
      return columns;
    },
    getRowId: (i) => i.id,
    mode: 'client',
    get features() {
      return {
        globalFilter: { placeholder: m.catalog_search_items() },
        columnFilters: true,
        sorting: true,
        pagination: { pageSizes: [25, 50, 100] },
        selection: !!page?.access.bulkPrice,
      };
    },
  });
</script>

{#snippet nameCell(item: CatalogItem)}
  <span class="flex min-w-0 items-center gap-3">
    {#if item.image}<ItemThumb name={item.name} src={item.image} />{/if}
    <span class="flex min-w-0 flex-col">
      <span class="flex min-w-0 items-center gap-1.5">
        <span class="truncate font-medium">{item.name}</span>
        {#if item.variants.length > 0}<Badge tone="outline" class="h-5 px-1.5"
            >{m.hq_cat_sizes({ count: String(item.variants.length) })}</Badge
          >{/if}
        {#if !item.isAvailable}<Badge tone="warning" class="h-5 px-1.5"
            >{m.catalog_sold_out()}</Badge
          >{/if}
      </span>
      <span class="truncate font-mono text-xs text-muted-foreground"
        >{item.styleCode ?? item.sku ?? ''}</span
      >
    </span>
  </span>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_title(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_title()}</title
  ></svelte:head
>

{#if page && host && brand}
  <DataTable
    {model}
    label={m.hq_cat_items_label()}
    status={items.length === 0 ? 'empty' : 'data'}
    rowHref={(i) => `${host.itemsBase}/${i.id}`}
    rowLabel={(i) => i.name}
    stickyFirstColumn="mobile"
  >
    {#snippet selectionBar({ rows })}
      <BulkActions catalog={page} selected={rows} {host} />
    {/snippet}
    {#snippet empty()}
      <PageEmpty
        kind="first-run"
        icon="menu"
        title={m.hq_cat_items_empty()}
        description={page.access.editItems ? m.hq_cat_items_empty_owner() : undefined}
        action={page.access.editItems
          ? {
              label: loaded?.categories.length ? m.hq_cat_new_item() : m.catalog_add_a_category(),
              href: loaded?.categories.length ? `${host.itemsBase}/new` : `${page.base}/categories`,
              icon: 'plus',
            }
          : null}
      />
    {/snippet}
  </DataTable>
{/if}

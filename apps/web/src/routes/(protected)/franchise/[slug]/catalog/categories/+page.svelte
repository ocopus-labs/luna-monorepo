<script lang="ts">
  import {
    brandCatalogKeys,
    deleteBrandCategory,
    isBrandOwner,
    toPresentedError,
    type CatalogCategory,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    actionsColumn,
    countColumn,
    createDataTable,
    textColumn,
    toast,
    type ColumnDef,
    type RowAction,
  } from '@ocopus/ui';
  import CategorySheet from '$lib/catalog/CategorySheet.svelte';
  import { brandCatalogHost } from '$lib/catalog/host';
  import { publicEnv } from '$lib/env';
  import { hqCatalogPage } from '$lib/hq/catalog';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Categories (RX-40; List archetype, UI-4a): the brand's
   * categories in their order,
   * with how many brand items each holds. Owners add, rename and remove them
   * in the shared category sheet (no kitchen stations at HQ: those are each
   * outlet's).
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
  const catalogPage = $derived(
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
  const counts = $derived(
    (loaded?.items ?? []).reduce<Record<string, number>>((acc, i) => {
      acc[i.categoryId] = (acc[i.categoryId] ?? 0) + 1;
      return acc;
    }, {}),
  );

  let sheetOpen = $state(false);
  let editing = $state<CatalogCategory | null>(null);
  let removing = $state<CatalogCategory | null>(null);
  let removeOpen = $state(false);
  let busy = $state(false);

  function edit(c: CatalogCategory | null) {
    editing = c;
    sheetOpen = true;
  }

  async function remove() {
    if (!brand || !removing) return;
    busy = true;
    try {
      await deleteBrandCategory(client, brand.id, removing.id);
      toast.success(m.hq_cat_cat_removed({ name: removing.name }));
      await queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brand.id) });
      removeOpen = false;
      removing = null;
    } catch (e) {
      toast.error(m.hq_cat_cat_remove_failed(), { description: toPresentedError(e).message });
    } finally {
      busy = false;
    }
  }

  function categoryActions(c: CatalogCategory): RowAction[] {
    if (!catalogPage?.access.editCategories) return [];
    const empty = (counts[c.id] ?? 0) === 0;
    return [
      { label: m.common_edit(), icon: 'edit', onSelect: () => edit(c) },
      ...(empty
        ? [
            {
              label: m.hq_cat_cat_delete_named({ name: c.name }),
              icon: 'trash' as const,
              variant: 'destructive' as const,
              separatorBefore: true,
              onSelect: () => {
                removing = c;
                removeOpen = true;
              },
            },
          ]
        : []),
    ];
  }

  const columns = $derived<ColumnDef<CatalogCategory>[]>([
    textColumn<CatalogCategory>({
      id: 'name',
      header: m.hq_cat_cat_col_name(),
      primary: true,
      value: (c) => c.name,
      tag: (c) => (c.isActive ? null : m.catalog_hidden_from_pos()),
    }),
    countColumn<CatalogCategory>({
      id: 'items',
      header: m.hq_cat_cat_col_items(),
      count: (c) => counts[c.id] ?? 0,
    }),
    actionsColumn<CatalogCategory>({ label: (c) => c.name, actions: categoryActions }),
  ]);
  const model = createDataTable<CatalogCategory>({
    get data() {
      return loaded?.categories ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (c) => c.id,
  });
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_tab_categories(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_tab_categories()}</title
  ></svelte:head
>

{#if catalogPage && host && loaded}
  {#if loaded.categories.length === 0}
    <PageEmpty
      kind="first-run"
      icon="layers"
      title={m.hq_cat_cat_empty_title()}
      description={m.hq_cat_cat_empty_body()}
    >
      {#snippet actions()}
        {#if catalogPage.access.editCategories}
          <Button onclick={() => edit(null)} data-testid="hq-cat-new-category"
            ><Icon name="plus" /> {m.hq_cat_new_category()}</Button
          >
        {/if}
      {/snippet}
    </PageEmpty>
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-[0.8125rem] text-muted-foreground">
        {catalogPage.access.editCategories ? m.hq_cat_cat_delete_note() : ''}
      </p>
      {#if catalogPage.access.editCategories}
        <Button variant="outline" onclick={() => edit(null)} data-testid="hq-cat-new-category"
          ><Icon name="plus" /> {m.hq_cat_new_category()}</Button
        >
      {/if}
    </div>
    <DataTable {model} label={m.hq_cat_tab_categories()} stickyFirstColumn />
  {/if}

  <CategorySheet catalog={catalogPage} bind:open={sheetOpen} category={editing} {host} />
  <ConfirmDialog
    bind:open={removeOpen}
    tone="destructive"
    title={m.catalog_delete_named_q({ name: removing?.name ?? '' })}
    description={m.hq_cat_cat_remove_body()}
    confirmLabel={m.common_delete()}
    {busy}
    onConfirm={remove}
    onCancel={() => (removing = null)}
  />
{/if}

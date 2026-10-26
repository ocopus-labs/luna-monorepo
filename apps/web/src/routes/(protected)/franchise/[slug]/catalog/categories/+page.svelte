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
  import { Badge, Button, ConfirmDialog, Icon, toast } from '@ocopus/ui';
  import CategorySheet from '$lib/catalog/CategorySheet.svelte';
  import { brandCatalogHost } from '$lib/catalog/host';
  import { publicEnv } from '$lib/env';
  import { hqCatalogPage } from '$lib/hq/catalog';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Categories (RX-40): the brand's categories in their order,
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
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_tab_categories(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_tab_categories()}</title
  ></svelte:head
>

{#if catalogPage && host && loaded}
  {#if catalogPage.access.editCategories}
    <div>
      <Button variant="outline" onclick={() => edit(null)} data-testid="hq-cat-new-category"
        ><Icon name="plus" /> {m.hq_cat_new_category()}</Button
      >
    </div>
  {/if}
  {#if loaded.categories.length === 0}
    <p class="text-sm text-muted-foreground">{m.hq_cat_no_categories()}</p>
  {:else}
    <ul class="flex flex-col divide-y border-y" aria-label={m.hq_cat_tab_categories()}>
      {#each loaded.categories as c (c.id)}
        <li class="flex min-h-14 items-center gap-3 py-2">
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="flex items-center gap-2">
              <span class="truncate text-sm font-medium text-foreground">{c.name}</span>
              {#if !c.isActive}<Badge tone="neutral">{m.catalog_hidden_from_pos()}</Badge>{/if}
            </span>
            <span class="text-xs text-muted-foreground"
              >{m.hq_cat_cat_items({ count: String(counts[c.id] ?? 0) })}</span
            >
          </div>
          {#if catalogPage.access.editCategories}
            <Button
              size="sm"
              variant="ghost"
              onclick={() => edit(c)}
              aria-label={m.catalog_edit_named({ name: c.name })}>{m.common_edit()}</Button
            >
            <Button
              size="sm"
              variant="ghost"
              disabled={(counts[c.id] ?? 0) > 0}
              onclick={() => {
                removing = c;
                removeOpen = true;
              }}
              aria-label={m.hq_cat_cat_delete_named({ name: c.name })}>{m.common_delete()}</Button
            >
            {#if (counts[c.id] ?? 0) > 0}<span class="sr-only">{m.hq_cat_cat_remove_body()}</span
              >{/if}
          {/if}
        </li>
      {/each}
    </ul>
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

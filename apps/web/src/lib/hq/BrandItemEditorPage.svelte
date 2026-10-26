<script lang="ts">
  import {
    emptyItemDraft,
    itemDraft,
    isBrandOwner,
    type BrandCoverageSummary,
    type BrandSummary,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { Button } from '@ocopus/ui';
  import EditorHeader from '$lib/catalog/EditorHeader.svelte';
  import EditorSkeleton from '$lib/catalog/EditorSkeleton.svelte';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import { brandCatalogHost } from '$lib/catalog/host';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { hqCatalogPage } from './catalog';
  import { brandCatalogQuery } from './catalog-query.svelte';

  /**
   * RX-40: one brand item in the shared item editor (create when `itemId`
   * is null), writing to the brand catalog: name, category, price and MRP,
   * tax, SKU, style code and barcode, photo, translations, and the sizes ×
   * colours grid with its generator. Outlets see the change at once; their
   * stock for new sizes is set up on publish (or their first sale).
   */
  interface Props {
    brand: BrandSummary;
    coverage: BrandCoverageSummary | null;
    itemId: string | null;
  }
  let { brand, coverage, itemId }: Props = $props();
  const owner = $derived(isBrandOwner(brand.role));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const query = brandCatalogQuery(() => brand.id);
  const loaded = $derived(query.data ?? null);
  const catalog = $derived(
    loaded ? hqCatalogPage(brand, loaded, { owner, writable: coverage?.writable ?? false }) : null,
  );
  const host = $derived(
    loaded
      ? brandCatalogHost(client, queryClient, {
          id: brand.id,
          slug: brand.slug,
          currency: loaded.catalog.currency,
        })
      : null,
  );
  const item = $derived(itemId ? (loaded?.items.find((i) => i.id === itemId) ?? null) : null);
  const listHref = $derived(`/franchise/${encodeURIComponent(brand.slug)}/catalog`);
  const missing = $derived(!!itemId && !!loaded && !item);

  // One form per item version: a save or a reload rebuilds it from the server.
  const form = $derived.by(() => {
    if (!loaded) return null;
    if (itemId) {
      return item
        ? new DraftForm<MenuItemDraft>(itemDraft(item), menuItemDraftSchema({ itemId }))
        : null;
    }
    return new DraftForm<MenuItemDraft>(emptyItemDraft(), menuItemDraftSchema());
  });
  const title = $derived(item?.name ?? (itemId ? m.catalog_item() : m.catalog_new_item()));
</script>

<svelte:head
  ><title>{m.hq_head({ page: title, brand: brand.name, app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<EditorHeader
  {title}
  backHref={listHref}
  backLabel={m.hq_cat_title()}
  lead={m.hq_cat_editor_lead()}
/>

{#if query.isError}
  <StateNotice icon="error" title={m.hq_cat_load_failed()} body={m.catalog_editor_needs()}>
    {#snippet actions()}
      <Button variant="outline" onclick={() => query.refetch()}>{m.common_retry()}</Button>
    {/snippet}
  </StateNotice>
{:else if missing || (loaded === null && query.isSuccess)}
  <StateNotice
    icon="not-found"
    title={m.catalog_item_gone_title()}
    body={m.catalog_item_gone_body()}
    href={listHref}
    action={m.hq_cat_back()}
  />
{:else if catalog && host && loaded && !itemId && !catalog.access.editItems}
  <StateNotice
    icon="forbidden"
    title={m.catalog_new_forbidden_title()}
    body={m.hq_cat_owner_only()}
    href={listHref}
    action={m.hq_cat_back()}
  />
{:else if catalog && host && loaded && !itemId && loaded.categories.length === 0}
  <StateNotice
    icon="layers"
    title={m.catalog_add_category_first()}
    body={m.hq_cat_category_first()}
    href="{listHref}/categories"
    action={m.catalog_add_a_category()}
  />
{:else if catalog && host && loaded && form}
  {#key item?.version ?? item?.id ?? 'new'}
    <ItemEditor
      {catalog}
      {form}
      {item}
      {host}
      categories={loaded.categories}
      modifierGroups={null}
      defaultTaxRate={null}
    />
  {/key}
{:else}
  <EditorSkeleton />
{/if}

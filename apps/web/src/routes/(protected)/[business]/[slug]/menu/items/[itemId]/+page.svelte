<script lang="ts">
  import { browser } from '$app/environment';
  import {
    brandOverrideKeys,
    catalogKeys,
    fetchOutletBrandCatalog,
    fetchOutletBrandItem,
    fetchCatalogCategories,
    fetchCatalogItem,
    fetchCatalogItems,
    fetchModifierGroups,
    fetchTaxSettings,
    itemDraft,
    toSectionState,
    type CatalogItem,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { Button, Icon } from '@ocopus/ui';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import BrandItemPanel from '$lib/catalog/BrandItemPanel.svelte';
  import EditorHeader from '$lib/catalog/EditorHeader.svelte';
  import EditorSkeleton from '$lib/catalog/EditorSkeleton.svelte';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /** Edit one item (PRD 08 §5.3). Readers see the same page with every field read-only. */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const businessId = $derived(catalog.businessId);
  const itemId = $derived(page.params.itemId ?? '');
  const client = browserStaffClient();

  const item = createQuery(() => ({
    queryKey: catalogKeys.item(businessId, itemId),
    queryFn: () => fetchCatalogItem(client, businessId, itemId),
    // An open editor is never overwritten by a background refetch (FND-FR-33).
    refetchOnWindowFocus: false,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const groups = createQuery(() => ({
    queryKey: catalogKeys.modifierGroups(businessId),
    queryFn: () => fetchModifierGroups(client, businessId),
    enabled: browser && catalog.access.linkModifierGroups,
  }));
  const tax = createQuery(() => ({
    queryKey: ['biz', businessId, 'tax-settings'] as const,
    queryFn: () => fetchTaxSettings(client, businessId),
    enabled: browser && catalog.access.editItems,
    retry: false,
  }));
  // Combo parts deleted elsewhere are flagged (CAT-FR-21).
  const known = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, { limit: 500, offset: 0 }),
    queryFn: () => fetchCatalogItems(client, businessId, { limit: 500, offset: 0 }),
    enabled: browser && item.data?.isCombo === true,
  }));

  // RX-40: a brand item opens the outlet's override panel, not the editor
  // (its rows are the brand's; the outlet sets price, availability, hidden).
  const brand = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(businessId),
    queryFn: () => fetchOutletBrandCatalog(client, businessId),
  }));
  const isBrandItem = $derived(!!brand.data?.itemIds.includes(itemId));
  const brandItem = createQuery(() => ({
    queryKey: brandOverrideKeys.item(businessId, itemId),
    queryFn: () => fetchOutletBrandItem(client, businessId, itemId),
    enabled: browser && isBrandItem,
    refetchOnWindowFocus: false,
  }));
  // Until the brand view answers, the editor waits (it would offer edits the API refuses).
  const brandPending = $derived(brand.isPending || (isBrandItem && brandItem.isPending));

  const section = $derived(toSectionState(item, { isEmpty: () => false }));
  const notFound = $derived(item.isError && (item.error as { status?: number })?.status === 404);
  const form = $derived(
    item.data
      ? new DraftForm<MenuItemDraft>(itemDraft(item.data), menuItemDraftSchema({ itemId }))
      : null,
  );
  const dropped = $derived((page.url.searchParams.get('dropped') ?? '').split(',').filter(Boolean));
  const recipeUnsaved = $derived(page.url.searchParams.get('recipe'));
  const variantsUnsaved = $derived(page.url.searchParams.get('variants'));
</script>

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: item.data?.name ?? m.catalog_item(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<EditorHeader
  title={item.data?.name ?? m.catalog_item()}
  backHref="{catalog.base}/items"
  backLabel={m.catalog_tab_items()}
>
  {#snippet actions()}
    {#if item.data && catalog.access.editItems && !isBrandItem && !brandPending && !brand.isError}
      <Button variant="outline" href="{catalog.base}/items/new?from={item.data.id}">
        <Icon name="copy" />
        {m.catalog_duplicate()}
      </Button>
    {/if}
  {/snippet}
</EditorHeader>

{#if notFound}
  <StateNotice
    icon="not-found"
    title={m.catalog_item_gone_title()}
    body={m.catalog_item_gone_body()}
    href="{catalog.base}/items"
    action={m.catalog_back_to_items()}
  />
{:else}
  <SectionView
    state={section}
    noun={m.catalog_noun_this_item()}
    onRetry={() => item.refetch()}
    retrying={item.isFetching}
  >
    {#snippet loading()}<EditorSkeleton />{/snippet}
    {#snippet empty()}{/snippet}
    {#snippet data(loaded: CatalogItem)}
      {#if brandPending}
        <EditorSkeleton />
      {:else if brand.isError}
        <StateNotice
          icon="error"
          title={m.catalog_brand_load_failed()}
          body={m.catalog_editor_needs()}
        >
          {#snippet actions()}
            <Button variant="outline" onclick={() => brand.refetch()}>{m.common_retry()}</Button>
          {/snippet}
        </StateNotice>
      {:else if isBrandItem && brandItem.data && brand.data}
        <!-- Keyed on the item, not on each refetch: the panel takes the
             stored values back itself and keeps a refusal on screen. -->
        {#key brandItem.data.id}
          <BrandItemPanel
            {catalog}
            item={brandItem.data}
            brandName={brand.data.brandName}
            canEdit={catalog.access.editItems}
          />
        {/key}
      {:else if form && categories.isSuccess}
        <ItemEditor
          {catalog}
          {form}
          item={loaded}
          categories={categories.data}
          modifierGroups={catalog.access.linkModifierGroups ? (groups.data ?? []) : null}
          defaultTaxRate={tax.data?.enabled ? tax.data.defaultTaxRate : null}
          knownItemIds={known.data ? new Set(known.data.items.map((i) => i.id)) : null}
          {dropped}
          {recipeUnsaved}
          {variantsUnsaved}
        />
      {:else if categories.isError}
        <StateNotice
          icon="error"
          title={m.catalog_categories_failed()}
          body={m.catalog_editor_needs()}
        >
          {#snippet actions()}
            <Button variant="outline" onclick={() => categories.refetch()}
              >{m.common_retry()}</Button
            >
          {/snippet}
        </StateNotice>
      {:else}
        <EditorSkeleton />
      {/if}
    {/snippet}
  </SectionView>
{/if}

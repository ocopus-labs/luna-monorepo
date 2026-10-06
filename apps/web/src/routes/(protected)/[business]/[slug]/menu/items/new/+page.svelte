<script lang="ts">
  import { browser } from '$app/environment';
  import {
    catalogKeys,
    duplicateDraft,
    emptyItemDraft,
    fetchCatalogCategories,
    fetchCatalogItem,
    fetchModifierGroups,
    fetchTaxSettings,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
  import { Button } from '@ocopus/ui';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import EditorHeader from '$lib/catalog/EditorHeader.svelte';
  import EditorSkeleton from '$lib/catalog/EditorSkeleton.svelte';
  import { DraftForm } from '$lib/catalog/form.svelte';
  import ItemEditor from '$lib/catalog/ItemEditor.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Add an item, empty or as a copy of another (`?from=<id>`, CAT-FR-14).
   * Only managers and owners reach a working form (CAT-FR-08).
   */
  let { data }: PageProps = $props();
  const catalog = $derived(catalogPage(data)!);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const fromId = $derived(page.url.searchParams.get('from'));
  const presetCategory = $derived(page.url.searchParams.get('categoryId') ?? '');

  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
    enabled: browser && catalog.access.editItems,
  }));
  const source = createQuery(() => ({
    queryKey: catalogKeys.item(businessId, fromId ?? ''),
    queryFn: () => fetchCatalogItem(client, businessId, fromId ?? ''),
    enabled: browser && !!fromId && catalog.access.editItems,
    refetchOnWindowFocus: false,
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

  // Created once per source, never from an effect (FND-FR-33).
  const form = $derived.by(() => {
    if (fromId) {
      return source.data
        ? new DraftForm<MenuItemDraft>(duplicateDraft(source.data), menuItemDraftSchema())
        : null;
    }
    return new DraftForm<MenuItemDraft>(emptyItemDraft(presetCategory), menuItemDraftSchema());
  });
  const title = $derived(fromId && source.data ? `Copy of ${source.data.name}` : 'New item');
</script>

<svelte:head><title>{title} · Menu · {catalog.businessName}</title></svelte:head>

<EditorHeader {title} backHref="{catalog.base}/items" backLabel="Items" />

{#if !catalog.access.editItems}
  <StateNotice
    icon="forbidden"
    title="Only managers and owners add items"
    body="Your role can view the menu. Ask a manager to add this item."
    href="{catalog.base}/items"
    action="Back to items"
  />
{:else if categories.isError || source.isError}
  <StateNotice
    icon="error"
    title={source.isError ? "Couldn't load the item to copy" : "Couldn't load your categories"}
    body="The editor needs them before it can save. Try again."
  >
    {#snippet actions()}
      <Button
        variant="outline"
        onclick={() => (source.isError ? source.refetch() : categories.refetch())}>Retry</Button
      >
    {/snippet}
  </StateNotice>
{:else if categories.isSuccess && categories.data.length === 0}
  <StateNotice
    icon="layers"
    title="Add a category first"
    body="Every item sits in a category, such as Starters or Drinks."
    href="{catalog.base}/categories?new=1"
    action="Add a category"
  />
{:else if form && categories.isSuccess}
  <ItemEditor
    {catalog}
    {form}
    item={null}
    categories={categories.data}
    modifierGroups={catalog.access.linkModifierGroups ? (groups.data ?? []) : null}
    defaultTaxRate={tax.data?.enabled ? tax.data.defaultTaxRate : null}
  />
{:else}
  <EditorSkeleton />
{/if}
